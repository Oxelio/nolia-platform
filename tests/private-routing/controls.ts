import assert from "node:assert/strict";

import type { Browser, BrowserContext, Page } from "@playwright/test";

import { installObservers } from "./observers.ts";
export const surfaces = [
  "fetch",
  "xhr",
  "beacon",
  "websocket",
  "websocket-send",
  "element-url",
  "eventsource",
  "history",
  "navigation",
  "console",
  "performance",
  "web-storage",
  "cookie",
  "indexed-db",
  "indexed-db-value",
  "cache-namespace",
  "cache",
  "cache-response-body",
  "window-message",
  "port-message",
  "broadcast",
  "worker-message",
  "clipboard",
  "legacy-clipboard",
  "form",
  "launch",
] as const;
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
interface Sender {
  slot: string;
  shape: boolean;
  marked: boolean;
}
async function isolated<T>(
  browser: Browser,
  origin: string,
  markers: string[],
  action: (p: Page, rows: Sender[], ctx: BrowserContext) => Promise<T>,
) {
  const context = await browser.newContext({ serviceWorkers: "block" }),
    rows: Sender[] = [];
  try {
    await context.exposeBinding("__qaObservation", () => undefined);
    await context.exposeBinding("__qaAuthorize", (_source, v: Sender) => {
      rows.push(v);
      return false;
    });
    await installObservers(context, markers);
    await context.routeWebSocket("**/*", (route) => route.close());
    await context.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (
        u.origin === origin &&
        u.pathname === "/__qa_control" &&
        route.request().method() === "GET"
      ) {
        await route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Qualification controls</title>",
        });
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
        assert.ok(witnessed, "Missing isolated sender control: " + surface);
      });
    }
  }
  await isolated(browser, origin, markers, async (page, rows) => {
    // Exact extra shell read versus altered headers, query, payload or unmarked unknown route.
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
      "Unmarked extra, three altered shapes and three unrecognized destinations must each be identified at the sender.",
    );
  });
}
