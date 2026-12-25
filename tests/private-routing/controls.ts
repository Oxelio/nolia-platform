import assert from "node:assert/strict";

import type {
  Browser,
  BrowserContext,
  Frame,
  Page,
  Request as WireRequest,
} from "@playwright/test";

import { installObservers } from "./observers.ts";
import {
  type Denial,
  type GatePhase,
  type Sender,
  ShellGate,
} from "./sender-gate.ts";
import { type Mode, phaseBudget, unfilled } from "./shell-policy.ts";
import { surfaces } from "./surfaces.ts";
type Surface = (typeof surfaces)[number];
async function sendControl({
  surface: s,
  mark: m,
}: {
  surface: Surface;
  mark: string;
}) {
  const url = "/_synthetic/" + m;
  switch (s) {
    case "fetch":
      await fetch(url).catch(() => undefined);
      return;
    case "xhr": {
      const x = new XMLHttpRequest();
      x.open("GET", url);
      x.send();
      return;
    }
    case "beacon":
      navigator.sendBeacon(url, m);
      return;
    case "element-url": {
      const image = document.createElement("img");
      image.src = url;
      document.body.append(image);
      return;
    }
    case "websocket-send": {
      const socket = new WebSocket(
        "wss://" + location.host + "/_synthetic/closed",
      );
      socket.onerror = () => undefined;
      try {
        socket.send(m);
      } catch {
        /* sending before open is a real blocked attempt */
      } finally {
        socket.close();
      }
      return;
    }
    case "websocket": {
      const w = new WebSocket("wss://" + location.host + url);
      w.onerror = () => undefined;
      w.close();
      return;
    }
    case "eventsource": {
      const stream = new EventSource(url);
      stream.close();
      return;
    }
    case "history":
      history.replaceState({ probe: m }, "", "#history");
      return;
    case "navigation": {
      const done = new Promise<void>((ok) =>
        addEventListener("hashchange", () => ok(), { once: true }),
      );
      location.hash = m;
      await done;
      return;
    }
    case "console":
      console.info(m);
      return;
    case "performance":
      performance.mark(m);
      return;
    case "web-storage":
      localStorage.setItem("probe", m);
      sessionStorage.setItem("probe", m);
      return;
    case "cookie":
      document.cookie = "probe=" + m + "; SameSite=Strict";
      return;
    case "indexed-db":
    case "indexed-db-value": {
      const db = await new Promise<IDBDatabase>((ok, fail) => {
        const r = indexedDB.open(s === "indexed-db" ? m : "data", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("probe");
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
      if (s === "indexed-db-value") {
        const tx = db.transaction("probe", "readwrite");
        tx.objectStore("probe").put(m, "item");
        await new Promise<void>((ok, fail) => {
          tx.oncomplete = () => ok();
          tx.onerror = () => fail(tx.error);
        });
      }
      db.close();
      return;
    }
    case "cache-namespace":
      await caches.open(m);
      return;
    case "cache":
    case "cache-response-body": {
      const cache = await caches.open("probe");
      const bodyOnly = s === "cache-response-body";
      await cache.put(
        bodyOnly ? "/neutral-key" : url,
        new Response(bodyOnly ? m : "neutral body"),
      );
      return;
    }
    case "window-message":
      window.postMessage(m, location.origin);
      return;
    case "port-message": {
      const ch = new MessageChannel();
      ch.port1.postMessage(m);
      ch.port1.close();
      ch.port2.close();
      return;
    }
    case "broadcast": {
      const ch = new BroadcastChannel("private-routing-control");
      ch.postMessage(m);
      ch.close();
      return;
    }
    case "worker-message": {
      const w = new Worker("/test-worker.js");
      w.postMessage(m);
      w.terminate();
      return;
    }
    case "clipboard":
      await navigator.clipboard.writeText(m);
      return;
    case "legacy-clipboard":
      document.execCommand("copy");
      return;
    case "form":
      document.createElement("form").requestSubmit();
      return;
    case "launch":
      window.open(url, "_blank");
      return;
  }
}
interface ControlGate {
  sender(p: Page, frame: Frame, v: Sender): boolean;
  wire(req: WireRequest): boolean;
}
async function isolated<T>(
  browser: Browser,
  origin: string,
  markers: string[],
  action: (p: Page, rows: Sender[], ctx: BrowserContext) => Promise<T>,
  gate?: ControlGate,
) {
  const context = await browser.newContext({ serviceWorkers: "block" }),
    rows: Sender[] = [];
  try {
    await context.exposeBinding("__qaObservation", () => undefined);
    let tickets = 0;
    await context.exposeBinding("__qaBeginFetch", () => ++tickets);
    await context.exposeBinding("__qaFinishFetch", () => undefined);
    await context.exposeBinding(
      "__qaAuthorize",
      ({ page, frame }, _ticket: number, v: Sender) => {
        rows.push(v);
        return gate?.sender(page, frame, v) ?? false;
      },
    );
    // Install the sealed receiver before wrapping the browser-facing WebSocket constructor.
    await context.routeWebSocket("**/*", (route) => route.close());
    await installObservers(context, markers);
    await context.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (
        u.origin === origin &&
        u.pathname === "/__qa_control" &&
        route.request().method() === "GET"
      ) {
        await route.fulfill({
          contentType: "text/html",
          body:
            "<!doctype html><title>Qualification controls</title>" +
            (gate ? '<script src="/assets/qa-budget.js"></script>' : ""),
        });
      } else if (
        gate &&
        u.href === origin + "/assets/qa-budget.js" &&
        route.request().method() === "GET"
      ) {
        await route.fulfill({
          contentType: "application/javascript",
          body: budgetScript,
        });
      } else if (
        gate &&
        route.request().resourceType() === "fetch" &&
        gate.wire(route.request())
      ) {
        // A test-owned receiver: even the permitted example is never forwarded to IAM.
        await route.fulfill({ json: { data: { count: 0 } } });
      } else if (u.origin === origin && u.pathname === "/test-worker.js") {
        await route.fulfill({
          contentType: "application/javascript",
          body: "/* isolated receiver */",
        });
      } else {
        await route.abort();
      }
    });
    const page = await context.newPage();
    await page.goto(origin + "/__qa_control");
    return await action(page, rows, context);
  } finally {
    await context.close();
  }
}
export async function controls(
  browser: Browser,
  origin: string,
  markers: string[],
) {
  await checkBudgetControl(browser, origin, markers);
  for (const [index, marker] of markers.entries()) {
    for (const surface of surfaces) {
      await isolated(browser, origin, markers, async (page) => {
        await page.evaluate(sendControl, { surface, mark: marker });
        const witnessed = await page.evaluate(
          async ({ surface, index }) => {
            await window.__noliaQaFlush();
            return window.__noliaQaReceipts.some(
              (r) =>
                r.surface === surface &&
                (["form", "legacy-clipboard"].includes(surface) ||
                  r.marks.every((v, i) => v === (i === index))),
            );
          },
          { surface, index },
        );
        assert.ok(
          witnessed,
          "Missing isolated sender control: " + surface + " at marker " + index,
        );
      });
    }
  }
  await isolated(browser, origin, markers, async (page, rows) => {
    // Classify a normal request, altered shapes and unknown targets independently of surplus accounting.
    const neutral = await page.evaluate(async () => {
      const paths = [
        "/v1/notifications/unread-count",
        "/v1/notifications/unread-count?changed=1",
        "/v1/notifications/unread-count",
        "/v1/notifications/unread-count",
        "/v1/not-a-shell-read",
        "/analyzer/test",
        "/executor/test",
      ];
      for (const [i, p] of paths.entries()) {
        await fetch(p, {
          method: i === 3 ? "POST" : "GET",
          credentials: "include",
          mode: "cors",
          ...(i === 2 ? { headers: { "X-Test": "changed" } } : {}),
          ...(i === 3 ? { body: "test" } : {}),
        }).catch(() => undefined);
      }
      return paths.length;
    });
    const classified = await page.evaluate(() =>
      window.__noliaQaReceipts
        .filter((r) => r.surface === "fetch")
        .slice(-3)
        .map((r) => [r.target, r.marks.some(Boolean)]),
    );
    assert.deepEqual(classified, [
      ["shell", false],
      ["analyzer", false],
      ["executor", false],
    ]);
    assert.equal(neutral, 7);
    assert.deepEqual(
      rows.map((r) => [r.slot, r.shape, r.marked]),
      [
        ["/v1/notifications/unread-count", true, false],
        ["/v1/notifications/unread-count", false, false],
        ["/v1/notifications/unread-count", false, false],
        ["/v1/notifications/unread-count", false, false],
        ["unknown", false, false],
        ["unknown", false, false],
        ["unknown", false, false],
      ],
      "Normal shape, three altered shapes and three unrecognized destinations must each be identified at the sender.",
    );
  });
}

type Operation =
  | "ordinary"
  | "changed-query"
  | "changed-header"
  | "changed-method"
  | "marked"
  | "other-initiator";
const budgetScript = `
const target = "/v1/notifications/unread-count";
const base = {credentials:"include",mode:"cors"};
window.qaOther = () => fetch(target, base);
window.qaBudget = (kind, marker) => {
  if (kind === "other-initiator") return window.qaOther();
  const url = kind === "changed-query" ? target+"?extra=1" : target;
  const options = kind === "changed-header" ? {...base,headers:{"X-Extra":"1"}}
    : kind === "changed-method" ? {...base,method:"POST",body:"test"}
    : kind === "marked" ? {...base,headers:{"X-Marker":marker}} : base;
  return fetch(url,options);
};`;
declare global {
  interface Window {
    qaBudget(kind: Operation, marker: string): Promise<Response>;
  }
}

async function checkBudgetControl(
  browser: Browser,
  origin: string,
  markers: string[],
) {
  const gate = new ShellGate(),
    phases = new Map<Page, GatePhase>(),
    outcomes: (Denial | null)[] = [];
  let delivered = 0;
  const arm = (
    p: Page,
    tab: string,
    mode: Mode,
    name: string,
    slots: string[],
  ) => {
    const s = {
      tab,
      armed: true,
      mode,
      name,
      remaining: phaseBudget(tab, mode, name, slots),
      seen: new Map<string, number>(),
    };
    phases.set(p, s);
    return s;
  };
  const submit = (page: Page, kind: Operation) =>
    page.evaluate(
      async ({ kind, marker }) => {
        try {
          return (await window.qaBudget(kind, marker)).ok;
        } catch {
          return false;
        }
      },
      { kind, marker: markers[0] ?? "" },
    );
  const tabs = new Map<Page, string>();
  const source = (p: Page, frame: Frame) => ({
    tab: tabs.get(p) ?? "unattached",
    main: frame === p.mainFrame(),
    profile: false,
  });
  await isolated(
    browser,
    origin,
    markers,
    async (p, rows, ctx) => {
      tabs.set(p, "A");
      const tryRead = async (
        page: Page,
        operation: Operation,
        expected: Denial | null,
      ) => {
        const first = outcomes.length,
          wire = delivered;
        assert.equal(await submit(page, operation), expected === null);
        assert.deepEqual(outcomes.slice(first), [expected]);
        assert.equal(
          delivered,
          wire + Number(expected === null),
          "Unexpected delivery count at test-owned receiver",
        );
      };
      const learn = arm(p, "A", "learn", "read-window", ["unread=1"]);
      await tryRead(p, "ordinary", null);
      assert.deepEqual(unfilled(learn), []);
      assert.notEqual(rows.at(-1)?.stack, "outside-bundle");
      // Same tab/shape/initiator without a scheduled read, and a different tab, are independent controls.
      arm(p, "A", "entry", "no-read", []);
      await tryRead(p, "ordinary", "excess");
      const b = await ctx.newPage();
      tabs.set(b, "B");
      await b.goto(origin + "/__qa_control");
      await tryRead(b, "ordinary", "inactive-or-wrong-tab");
      const compare = arm(p, "A", "compare", "read-window", ["unread=1"]);
      for (const change of [
        "changed-query",
        "changed-header",
        "changed-method",
      ] as const) {
        await tryRead(p, change, "shape");
      }
      await tryRead(p, "marked", "marker");
      await tryRead(p, "other-initiator", "initiator");
      await tryRead(p, "ordinary", null);
      await tryRead(p, "ordinary", "excess");
      assert.deepEqual(
        rows.at(-1),
        rows.at(-2),
        "Surplus witness differed from the ordinary sender",
      );
      assert.deepEqual(unfilled(compare), []);
      assert.equal(
        delivered,
        2,
        "Only the baseline and its permitted replay reach the synthetic receiver",
      );
    },
    {
      sender(p, frame, v) {
        const reason = gate.authorize(phases.get(p), source(p, frame), v);
        outcomes.push(reason);
        return reason === null;
      },
      wire(req) {
        const frame = req.frame(),
          page = frame.page();
        if (
          !gate.deliver(
            phases.get(page),
            source(page, frame),
            new URL(req.url()),
            origin,
            req.method(),
          )
        ) {
          return false;
        }
        delivered++;
        return true;
      },
    },
  );
}
