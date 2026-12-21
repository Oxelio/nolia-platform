import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";

import {
  chromium,
  type Frame,
  type Page,
  type Request as WireRequest,
} from "@playwright/test";

import { requireIsolatedBrowserHost } from "./confinement.ts";
import { controls } from "./controls.ts";
import { FetchEvidence, type FetchTerminal } from "./fetch-evidence.ts";
import {
  factMarker,
  fixture,
  originTime,
  type Scenario,
} from "./fixtures/controlled-inputs.ts";
import { installObservers } from "./observers.ts";
import { newPhase, type Phase, RunEvidence } from "./phase-evidence.ts";
import { checkRevision } from "./revision.ts";
import { type Sender, ShellGate } from "./sender-gate.ts";
import { phaseBudget } from "./shell-policy.ts";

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
const run = new RunEvidence();
let serial = 0;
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
  const gate = new ShellGate(),
    fetches = new FetchEvidence<Frame>(run, gate),
    fixed = new Map<string, Map<string, number>>();
  const wires = new WeakMap<
    WireRequest,
    {
      digest: string | undefined;
      finish: (error?: string) => void;
    }
  >();
  function wireDone(req: WireRequest, error?: string) {
    const tracked = wires.get(req);
    if (!tracked) {
      return;
    }
    wires.delete(req);
    tracked.finish(error);
  }
  const sourceOf = (page: Page, frame: Frame) => ({
    tab: [...pages].find(([, known]) => known === page)?.[0] ?? "unattached",
    main: frame === page.mainFrame(),
    profile: frame.url() === origin + "/profile",
  });
  await context.exposeBinding(
    "__qaObservation",
    ({ page, frame }, event: string) => {
      // Bootstrap of a new, empty tab has no product document or operator phase yet.
      if (
        frame.url() === "about:blank" &&
        /^(?:pageshow|first-frame):persisted=false:old=false$/u.test(event)
      ) {
        return;
      }
      run.observe(phases.get(page), event);
    },
  );
  await context.exposeBinding("__qaBeginFetch", ({ page, frame }) =>
    fetches.begin(phases.get(page), frame),
  );
  await context.exposeBinding(
    "__qaAuthorize",
    ({ page, frame }, ticket: number, v: Sender) =>
      fetches.authorize(
        phases.get(page),
        frame,
        sourceOf(page, frame),
        ticket,
        v,
      ),
  );
  await context.exposeBinding(
    "__qaFinishFetch",
    ({ page, frame }, ticket: number, terminal: FetchTerminal) =>
      fetches.finish(phases.get(page), frame, ticket, terminal),
  );
  await installObservers(context, marks);
  await context.routeWebSocket("**/*", (route) => route.close());
  await context.route("**/*", async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    const p = req.frame().page(),
      s = phases.get(p);
    const deny = async (reason = "blocked-egress") => {
      run.fail(s, reason);
      await route.abort();
    };
    if (
      !s?.armed ||
      u.origin !== origin ||
      marks.some((m) => req.url().includes(m))
    ) {
      await deny();
      return;
    }
    if (s.draining) {
      await deny("request-during-drain:wire");
      return;
    }
    function reserve(digest?: string) {
      const finish = run.beginCheck(s);
      // The boundary has already been checked and no async step can intervene.
      assert.ok(finish);
      wires.set(req, { digest, finish });
    }
    async function deliver() {
      try {
        await route.continue();
      } catch {
        wireDone(req, "wire-continuation-failed");
      }
    }
    if (req.isNavigationRequest()) {
      if (s.doc !== u.pathname + u.search || req.method() !== "GET") {
        await deny();
        return;
      }
      s.doc = null;
      reserve();
      if (["/__qa_history", "/__qa_history2"].includes(u.pathname)) {
        try {
          await route.fulfill({
            contentType: "text/html",
            headers: { "cache-control": "private, max-age=600" },
            body: "<!doctype html><title>Local history witness</title>",
          });
        } catch {
          wireDone(req, "wire-continuation-failed");
        }
        return;
      }
      await deliver();
      return;
    }
    if (
      !u.search &&
      req.method() === "GET" &&
      inventory.has(u.pathname) &&
      s.mode === "entry"
    ) {
      const digest = inventory.get(u.pathname);
      assert.ok(digest);
      s.events.push("asset:" + u.pathname);
      reserve(digest);
      await deliver();
      return;
    }
    if (
      req.resourceType() === "fetch" &&
      gate.deliver(s, sourceOf(p, req.frame()), u, origin, req.method())
    ) {
      reserve();
      await deliver();
      return;
    }
    await deny();
  });
  const attach = async (label: string) => {
    const p = await context.newPage();
    pages.set(label, p);
    phases.set(p, newPhase(label));
    const c = await context.newCDPSession(p);
    await c.send("DOMStorage.enable");
    const checkStorage = (e: { key: string; newValue: string }) => {
      if (marks.some((m) => (e.key + e.newValue).includes(m))) {
        const s = phases.get(p);
        assert.ok(s);
        s.events.push("marked:storage-property");
        run.fail(s, "marked:storage-property");
      }
    };
    c.on("DOMStorage.domStorageItemAdded", checkStorage);
    c.on("DOMStorage.domStorageItemUpdated", checkStorage);
    p.on("popup", () => run.fail(phases.get(p), "popup"));
    p.on("pageerror", () => run.fail(phases.get(p), "page-error"));
    p.on("requestfailed", (req) =>
      wireDone(
        req,
        wires.get(req)?.digest ? "asset-unreadable" : "wire-request-failed",
      ),
    );
    p.on("requestfinished", (req) => {
      if (!wires.get(req)?.digest) {
        wireDone(req);
      }
    });
    p.on("response", async (res) => {
      const req = res.request(),
        expected = wires.get(req)?.digest;
      if (!expected) {
        return;
      }
      try {
        const digest = createHash("sha256")
          .update(await res.body())
          .digest("hex");
        wireDone(req, digest === expected ? undefined : "asset-digest");
      } catch {
        wireDone(req, "asset-unreadable");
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
      for (const [page, s] of phases) {
        if (s.armed) {
          run.fail(s, "unreported-phase");
        }
        if (page.url() !== "about:blank") {
          await run.settle(s, () =>
            page.evaluate(() => window.__noliaQaFlush()),
          );
        }
      }
      await context.close();
      assert.equal(
        run.failures.length,
        0,
        "Run not demonstrated; see the redacted failure ledger",
      );
      console.log(
        "No recorded driver failures. Evaluate the required witnesses separately.",
      );
      break;
    }
    if (cmd === "controls") {
      assert.ok(
        [...pages.values()].every((page) => page.url() === "about:blank") &&
          [...phases.values()].every((s) => !s.armed && s.serial === 0),
        "Run the isolated controls before beginning either product tab",
      );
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
      assert.match(label ?? "", /^[a-z][a-z0-9-]{0,40}$/u);
      assert.ok(label);
      assert.equal(
        run.failures.length,
        0,
        "Previous or between-phase failure; see the run ledger",
      );
      const budget = phaseBudget(s.tab, mode, label, values);
      if (mode === "compare") {
        assert.ok(
          isDeepStrictEqual(budget, fixed.get(id + ":" + label)),
          "Replay requires the exact recorded baseline budget, in the same lane",
        );
      }
      phases.set(p, {
        ...newPhase(s.tab, ++serial),
        name: label,
        mode,
        remaining: budget,
        doc: budget.get("/v1/iam/signout") === 1 ? "/signin" : null,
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
      assert.ok(s.armed, "A document action needs an armed phase");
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
      await run.close(s, () => p.evaluate(() => window.__noliaQaFlush()));
      console.log(
        id,
        s.name,
        JSON.stringify({ results: run.failures, events: s.events }),
      );
      assert.equal(run.failures.length, 0, "Run/phase not demonstrated");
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
  if (run.failures.length) {
    console.log("Redacted run failures:", JSON.stringify(run.failures));
  }
}
