import assert from "node:assert/strict";

import type { Browser } from "@playwright/test";

import { collectTraffic, installObservers } from "./observers.ts";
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
        "ws://" + location.host + "/_synthetic/closed",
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
      const w = new WebSocket("ws://" + location.host + url);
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
    case "cache": {
      const cache = await caches.open("probe");
      await cache.put(url, new Response(m));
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
export async function positiveControls(
  browser: Browser,
  origin: string,
  marks: string[],
) {
  for (const surface of surfaces) {
    const c = await browser.newContext({ serviceWorkers: "block" });
    try {
      await installObservers(c, marks);
      const p = await c.newPage();
      await c.route("**/*", (route) => {
        const u = new URL(route.request().url());
        return u.origin === origin &&
          ["/controls", "/test-worker.js"].includes(u.pathname)
          ? route.continue()
          : route.abort();
      });
      await p.goto(origin + "/controls");
      const hasPayload = !["form", "legacy-clipboard"].includes(surface);
      for (const [index, mark] of marks.entries()) {
        const before = await p.evaluate(() => window.__noliaQaReceipts.length);
        await p.evaluate(sendControl, { surface, mark });
        const rows = await p.evaluate(
          (start) => window.__noliaQaReceipts.slice(start),
          before,
        );
        assert.ok(
          rows.some(
            (r) => r.surface === surface && (!hasPayload || r.marks[index]),
          ),
          "Missing positive control: " + surface + "/" + index,
        );
      }
      console.log("PASS control " + surface);
    } finally {
      await c.close();
    }
  }
  const c = await browser.newContext();
  try {
    await installObservers(c, marks);
    const p = await c.newPage();
    const traffic = await collectTraffic(p, origin, marks);
    const blocked = new Set<string>();
    await c.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.origin === origin && u.pathname === "/controls") {
        return r.continue();
      }
      blocked.add(u.pathname);
      return r.abort();
    });
    await p.goto(origin + "/controls");
    for (const mark of marks) {
      await p.evaluate((m) => {
        localStorage["property"] = m;
        sessionStorage["property"] = m;
      }, mark);
    }
    // Round-trip across the page and CDP before checking the sensitive value writes.
    await p.evaluate(
      () =>
        new Promise<void>((ok) =>
          requestAnimationFrame(() => requestAnimationFrame(() => ok())),
        ),
    );
    for (const scope of [
      "local-storage-property",
      "session-storage-property",
    ]) {
      for (const [i] of marks.entries()) {
        assert.ok(
          traffic.attempts.some((r) => r.surface === scope && r.marks[i]),
          "Storage property witness missing: " + scope + "/" + i,
        );
      }
      console.log("PASS control " + scope);
    }
    for (const target of ["core", "analyzer", "executor"]) {
      await p.evaluate(async (t) => {
        await fetch("/_target/" + t, { method: "POST" }).catch(() => undefined);
      }, target);
      const observed = await p.evaluate(
        (t) =>
          window.__noliaQaReceipts.some(
            (r) =>
              r.surface === "fetch" && r.target === t && !r.marks.some(Boolean),
          ),
        target,
      );
      assert.ok(
        observed && blocked.has("/_target/" + target),
        "Unmarked contact not seen/blocked: " + target,
      );
      console.log("PASS empty blocked contact: " + target);
    }
  } finally {
    await c.close();
  }
}
