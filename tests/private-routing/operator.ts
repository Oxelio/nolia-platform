import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";

import { chromium, type Page } from "@playwright/test";

import { requireIsolatedBrowserHost } from "./confinement.ts";
import { controls } from "./controls.ts";
import {
  factMarker,
  fixture,
  originTime,
  type Scenario,
} from "./fixtures/controlled-inputs.ts";
import { installObservers } from "./observers.ts";
import { checkRevision } from "./revision.ts";
import { paths, type Slot } from "./shell-policy.ts";

const [lane, candidate, base, head, origin, assets] = process.argv.slice(2);
assert.ok(lane === "installed" || lane === "controlled");
assert.ok(origin && /^https:\/\/localhost(?::\d+)?$/u.test(origin));
assert.ok(assets);
checkRevision(candidate, base, head, lane === "controlled");
requireIsolatedBrowserHost();
const marks: [string, string] = ["PrivateDraft342", factMarker];
const files = (dir: string, prefix = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory()
      ? files(join(dir, f.name), prefix + f.name + "/")
      : [prefix + f.name],
  );
const inventory = new Map(
  files(assets).map((name) => {
    const bytes = readFileSync(join(assets, name));
    if (lane === "installed") {
      assert.ok(
        ![
          ...marks,
          "QA-MODEL-342",
          "__qaRoutingInputs",
          "__qaObserveArguments",
        ].some((m) => bytes.includes(m)),
        "Controlled material in installed assets",
      );
    }
    return ["/" + name, createHash("sha256").update(bytes).digest("hex")];
  }),
);
assert.ok(inventory.has("/index.html"));
assert.ok([...inventory.keys()].some((n) => /\/RouterPage-.*\.js$/u.test(n)));
const browser = await chromium.launch({
  channel: "chromium",
  chromiumSandbox: true,
  headless: false,
  ignoreDefaultArgs: ["--disable-back-forward-cache"],
});
const io = createInterface({ input: process.stdin, output: process.stdout });
type Budget = Map<string, number>;
interface Phase {
  name: string;
  remaining: Budget;
  seen: Budget;
  errors: string[];
  mode: "learn" | "compare" | "entry";
  events: string[];
  doc: string | null;
  armed: boolean;
}
const fresh = (): Phase => ({
  name: "",
  remaining: new Map(),
  seen: new Map(),
  errors: [],
  mode: "entry",
  events: [],
  doc: null,
  armed: false,
});
try {
  const sandbox = await browser.newPage();
  const cdp = await sandbox.context().newCDPSession(sandbox);
  const flags = (await cdp.send("Browser.getBrowserCommandLine")).arguments;
  assert.ok(
    !flags.some((f) =>
      [
        "--no-sandbox",
        "--disable-seccomp-filter-sandbox",
        "--single-process",
        "--disable-back-forward-cache",
      ].includes(f),
    ),
  );
  await sandbox.goto("chrome://sandbox");
  const rows = await sandbox.locator("tr").allInnerTexts();
  assert.ok(
    rows.some((x) => /seccomp-bpf sandbox\s+yes/iu.test(x)) &&
      rows.some((x) =>
        /(?:pid namespaces|namespace sandbox|suid sandbox)\s+yes|layer 1 sandbox\s+(?:namespace|suid)/iu.test(
          x,
        ),
      ),
    "Chromium sandbox not demonstrated",
  );
  await sandbox.close();
  const context = await browser.newContext({
      locale: "en",
      serviceWorkers: "block",
    }),
    pages = new Map<string, Page>(),
    phases = new Map<Page, Phase>();
  const stacks = new Map<string, Set<string>>(),
    fixed = new Map<string, Map<string, number>>();
  const phaseFor = (p: Page | null) => p && phases.get(p);
  await context.exposeBinding("__qaObservation", ({ page }, event: string) => {
    const s = phaseFor(page);
    if (!s) {
      return;
    }
    s.events.push(event);
    if (s.mode !== "entry" && event.startsWith("sink:")) {
      s.errors.push(event);
    }
    if (
      /^(?:marked|unexpected-contact):/u.test(event) ||
      event.endsWith("old=true")
    ) {
      s.errors.push(event);
    }
  });
  await context.exposeBinding(
    "__qaAuthorize",
    (
      { page },
      v: { slot: string; shape: boolean; marked: boolean; stack: string },
    ) => {
      const s = phaseFor(page);
      if (!s) {
        return false;
      }
      const remain = s.remaining.get(v.slot) ?? 0;
      const key =
        (Array.from(pages).find(([, p]) => p === page)?.[0] ?? "unknown") +
        ":" +
        s.name +
        ":" +
        v.slot;
      let reason = "";
      if (!s.armed || !remain) {
        reason = "excess";
      } else if (!v.shape || v.marked) {
        reason = "shape-or-marker";
      } else if (s.mode === "compare" && !stacks.get(key)?.has(v.stack)) {
        reason = "initiator";
      }
      if (reason) {
        s.errors.push(
          "fetch:" +
            reason +
            ":" +
            (v.shape ? "normal" : "altered") +
            ":" +
            v.slot,
        );
        return false;
      }
      if (s.mode === "learn") {
        const set = stacks.get(key) ?? new Set<string>();
        set.add(v.stack);
        stacks.set(key, set);
      }
      s.remaining.set(v.slot, remain - 1);
      s.seen.set(v.slot, (s.seen.get(v.slot) ?? 0) + 1);
      return true;
    },
  );
  await installObservers(context, marks);
  await context.routeWebSocket("**/*", (route) => route.close());
  await context.route("**/*", async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    const p = req.frame().page(),
      s = phases.get(p);
    const deny = async () => {
      if (s) {
        s.errors.push("blocked-egress");
      }
      await route.abort();
    };
    if (!s || u.origin !== origin || marks.some((m) => req.url().includes(m))) {
      await deny();
      return;
    }
    if (req.isNavigationRequest()) {
      if (s.doc !== u.pathname + u.search || req.method() !== "GET") {
        await deny();
        return;
      }
      s.doc = null;
      if (["/__qa_history", "/__qa_history2"].includes(u.pathname)) {
        await route.fulfill({
          contentType: "text/html",
          headers: { "cache-control": "private, max-age=600" },
          body: "<!doctype html><title>Local history witness</title>",
        });
        return;
      }
      await route.continue();
      return;
    }
    if (
      !u.search &&
      req.method() === "GET" &&
      inventory.has(u.pathname) &&
      s.mode === "entry"
    ) {
      s.events.push("asset:" + u.pathname);
      await route.continue();
      return;
    }
    if (
      req.resourceType() === "fetch" &&
      !u.search &&
      Object.values(paths).includes(u.pathname) &&
      s.armed &&
      (s.seen.get(u.pathname) ?? 0) > 0
    ) {
      // A separate credit is consumed at the network layer. A previous allowance never admits a second matching request.
      const wire = "wire:" + u.pathname,
        n = s.seen.get(wire) ?? 0;
      if (n < (s.seen.get(u.pathname) ?? 0)) {
        s.seen.set(wire, n + 1);
        await route.continue();
        return;
      }
    }
    await deny();
  });
  const attach = async (label: string) => {
    const p = await context.newPage();
    pages.set(label, p);
    phases.set(p, fresh());
    const c = await context.newCDPSession(p);
    await c.send("DOMStorage.enable");
    const checkStorage = (e: { key: string; newValue: string }) => {
      if (marks.some((m) => (e.key + e.newValue).includes(m))) {
        const s = phases.get(p);
        assert.ok(s);
        s.events.push("marked:storage-property");
        s.errors.push("marked:storage-property");
      }
    };
    c.on("DOMStorage.domStorageItemAdded", checkStorage);
    c.on("DOMStorage.domStorageItemUpdated", checkStorage);
    p.on("popup", () => phases.get(p)?.errors.push("popup"));
    p.on("pageerror", () => phases.get(p)?.errors.push("page-error"));
    p.on("response", async (res) => {
      const u = new URL(res.url());
      const f = inventory.get(u.pathname);
      if (u.origin !== origin || !f) {
        return;
      }
      try {
        if (
          createHash("sha256")
            .update(await res.body())
            .digest("hex") !== f
        ) {
          phases.get(p)?.errors.push("asset-digest");
        }
      } catch {
        phases.get(p)?.errors.push("asset-unreadable");
      }
    });
    return p;
  };
  await attach("A");
  await attach("B");
  const commands =
    "phase <A|B> <entry|learn|compare> <label> [me=1 unread=1 ...]; open <tab> <path>; back <tab> <expected-path>; report <tab>; scenario A verified|tie|confirm|empty|expired|broken; tick A; args A; controls; quit";
  console.log(
    "Sandbox/confinement checked; " +
      browser.version() +
      "; candidate " +
      candidate +
      "; " +
      lane +
      "; assets " +
      inventory.size +
      ". No browser trial has passed yet.\n" +
      commands,
  );
  for (;;) {
    const line = await io.question("qualification> "),
      [cmd, id, ...rest] = line.trim().split(/\s+/u);
    if (cmd === "quit") {
      break;
    }
    if (cmd === "controls") {
      await controls(browser, origin, marks);
      console.log(
        "Both independent marker controls and unmarked controls observed in fresh contexts; no unknown target delivered.",
      );
      continue;
    }
    const p = pages.get(id ?? "");
    if (!p) {
      console.log(commands);
      continue;
    }
    const s = phases.get(p);
    assert.ok(s);
    if (cmd === "phase") {
      assert.ok(!s.armed, "Report previous phase before arming another");
      const [mode, label, ...values] = rest;
      assert.ok(mode === "entry" || mode === "learn" || mode === "compare");
      assert.ok(label);
      const budget = new Map<string, number>();
      for (const v of values) {
        const [k, n] = v.split("=");
        assert.ok(k && Object.hasOwn(paths, k) && n && /^\d+$/u.test(n));
        budget.set(paths[k as Slot], Number(n));
      }
      if (mode === "compare") {
        assert.ok(
          isDeepStrictEqual(budget, fixed.get(id + ":" + label)),
          "Replay requires the exact recorded baseline budget, in the same lane",
        );
      }
      Object.assign(s, fresh(), {
        name: label,
        mode,
        remaining: budget,
        doc: budget.get(paths.signout) === 1 ? "/signin" : null,
        armed: true,
      });
      continue;
    }
    if (cmd === "open" || cmd === "back") {
      const path = rest[0];
      assert.ok(
        path &&
          [
            "/",
            "/profile",
            "/ai/router",
            "/signin",
            "/__qa_history",
            "/__qa_history2",
            "/__qa_control",
          ].includes(path),
      );
      s.doc = path;
      if (cmd === "back") {
        await p.goBack({ waitUntil: "commit" });
      } else {
        await p.goto(origin + path, { waitUntil: "commit" });
      }
      await p.bringToFront();
      continue;
    }
    if (cmd === "report") {
      await p.evaluate(async () => window.__noliaQaFlush());
      s.armed = false;
      for (const [k, n] of s.remaining) {
        if (n || s.seen.get(k) !== s.seen.get("wire:" + k)) {
          s.errors.push("budget:" + k);
        }
      }
      console.log(
        id,
        s.name,
        JSON.stringify({ results: s.errors, events: s.events }),
      );
      assert.equal(s.errors.length, 0, "Phase not demonstrated");
      if (s.mode === "learn") {
        fixed.set(
          id + ":" + s.name,
          new Map([...s.seen].filter(([k]) => !k.startsWith("wire:"))),
        );
      }
      continue;
    }
    if (cmd === "scenario") {
      const scenario = rest[0];
      assert.ok(
        lane === "controlled" &&
          scenario &&
          ["verified", "tie", "confirm", "empty", "expired", "broken"].includes(
            scenario,
          ),
      );
      await p.evaluate((s) => {
        if (!window.__qaRoutingInputs) {
          throw new Error("No controlled inputs");
        }
        window.__qaRoutingInputs.choose(s);
      }, scenario);
      continue;
    }
    if (cmd === "tick") {
      assert.equal(lane, "controlled");
      await p.evaluate((t) => {
        if (!window.__qaRoutingInputs) {
          throw new Error("No controlled clock");
        }
        window.__qaRoutingInputs.time(t);
      }, originTime + 1400);
      continue;
    }
    if (cmd === "args") {
      assert.equal(lane, "controlled");
      const sample = await p.evaluate(() => window.__qaArgumentList.slice(-3));
      const expected = (preferReadOnly: boolean) => [
        {
          catalogue: fixture("verified" as Scenario),
          at: originTime,
          answers: {
            resource: factMarker,
            action: "advise",
            purpose: "private advice",
            intent: "explore",
            required: ["text"],
            allowedDestinations: ["QA desk"],
            priority: null,
            preferReadOnly,
          },
        },
      ];
      assert.ok(
        isDeepStrictEqual(sample, [
          expected(false),
          expected(false),
          expected(true),
        ]),
        "Full real call argument comparison not demonstrated",
      );
      console.log(
        "Exact three argument lists confirmed; no raw values retained in the report.",
      );
      continue;
    }
    console.log(commands);
  }
} finally {
  io.close();
  await browser.close();
}
