import type { BrowserContext, Page } from "@playwright/test";

export interface Receipt {
  surface: string;
  marks: boolean[];
  target: string | null;
  contact?: boolean;
}
declare global {
  interface Window {
    __noliaQaReceipts: Receipt[];
    __noliaQaFlush: () => Promise<void>;
  }
}
export async function installObservers(
  context: BrowserContext,
  markers: string[],
) {
  await context.addInitScript((marks: string[]) => {
    const rows: Receipt[] = [];
    Object.defineProperty(window, "__noliaQaReceipts", { value: rows });
    function material(v: unknown): string {
      if (typeof v === "string") {
        return v;
      }
      if (v instanceof URL || v instanceof URLSearchParams) {
        return v.toString();
      }
      if (v instanceof FormData || v instanceof Headers) {
        return JSON.stringify([...v.entries()]);
      }
      if (v instanceof Request) {
        return v.url;
      }
      try {
        return JSON.stringify(v) ?? "";
      } catch {
        return "";
      }
    }
    // Only the classified destination and marker booleans survive in receipts.
    // Unknown addresses fail closed, including ordinary, unlabelled same-origin paths.
    function receiver(input: unknown): string | null {
      if (input === undefined) {
        return null;
      }
      try {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          location.href,
        );
        if (
          url.host !== location.host ||
          !["http:", "ws:"].includes(url.protocol)
        ) {
          return "unstaged";
        }
        const [first, second] = url.pathname.slice(1).split("/");
        const target = first === "_target" ? second : first;
        // Core Web uses the /v1 API prefix. Other unstaged paths also fail.
        if (["v1", "api", "core", "mcp", "oauth"].includes(target ?? "")) {
          return "core";
        }
        if (target === "analyzer" || target === "executor") {
          return target;
        }
        return [
          "",
          "assets",
          "fixture",
          "controls",
          "clipboard-seed",
          "test-worker.js",
        ].includes(first ?? "")
          ? null
          : "unstaged";
      } catch {
        return "unstaged";
      }
    }
    function note(surface: string, args: unknown[], destination?: unknown) {
      const body = args.map(material).join(" ");
      const target = receiver(destination);
      rows.push({
        surface,
        marks: marks.map((m) => body.includes(m)),
        target,
        contact: destination !== undefined,
      });
    }
    // Observe at the sending API, prior to permission checks, network blocking or delivery.
    function method(
      obj: object | undefined,
      key: string,
      surface: string,
      suppress = false,
      destinationIndex?: number,
    ) {
      if (!obj) {
        return;
      }
      const target = obj as Record<string, unknown>,
        fn = target[key];
      if (typeof fn !== "function") {
        return;
      }
      Object.defineProperty(target, key, {
        configurable: true,
        writable: true,
        value: function (this: unknown, ...args: unknown[]) {
          note(
            surface,
            args,
            destinationIndex === undefined ? undefined : args[destinationIndex],
          );
          if (suppress && location.pathname === "/controls") {
            return;
          }
          return Reflect.apply(fn, this, args);
        },
      });
    }
    function ctor(key: string, surface: string) {
      const w = window as unknown as Record<string, unknown>,
        fn = w[key];
      if (typeof fn !== "function") {
        return;
      }
      w[key] = new Proxy(fn, {
        construct(t, args, newTarget) {
          note(surface, args, args[0]);
          return Reflect.construct(t, args, newTarget) as object;
        },
      });
    }
    function setter(
      proto: object,
      key: string,
      surface: string,
      contact = false,
    ) {
      const d = Object.getOwnPropertyDescriptor(proto, key);
      if (!d?.set || !d.configurable) {
        return;
      }
      const original = d.set;
      Object.defineProperty(proto, key, {
        ...d,
        set(this: unknown, x: unknown) {
          note(surface, [x], contact ? x : undefined);
          Reflect.apply(original, this, [x]);
        },
      });
    }
    method(window, "fetch", "fetch", false, 0);
    method(WebSocket.prototype, "send", "websocket-send");
    setter(HTMLImageElement.prototype, "src", "element-url", true);
    addEventListener("securitypolicyviolation", (e) =>
      note("blocked-policy", [e.blockedURI], e.blockedURI),
    );
    method(XMLHttpRequest.prototype, "open", "xhr", false, 1);
    method(XMLHttpRequest.prototype, "send", "xhr");
    method(Navigator.prototype, "sendBeacon", "beacon", false, 0);
    ctor("WebSocket", "websocket");
    ctor("EventSource", "eventsource");
    method(History.prototype, "pushState", "history");
    method(History.prototype, "replaceState", "history");
    for (const key of [
      "log",
      "info",
      "debug",
      "warn",
      "error",
      "trace",
      "table",
      "dir",
    ]) {
      method(console, key, "console");
    }
    method(Performance.prototype, "mark", "performance");
    method(Performance.prototype, "measure", "performance");
    method(Storage.prototype, "setItem", "web-storage");
    setter(Document.prototype, "cookie", "cookie");
    method(IDBFactory.prototype, "open", "indexed-db");
    method(IDBObjectStore.prototype, "put", "indexed-db-value");
    method(IDBObjectStore.prototype, "add", "indexed-db-value");
    const pending = new Set<Promise<void>>();
    Object.defineProperty(window, "__noliaQaFlush", {
      value: () => Promise.all([...pending]).then(() => undefined),
    });
    if (typeof Cache !== "undefined") {
      const put = Cache.prototype.put;
      Cache.prototype.put = function (request, response) {
        note("cache", [request]);
        try {
          const body = response
            .clone()
            .text()
            .then((text) => note("cache-response-body", [text]))
            .catch(() => note("observer-error", []));
          pending.add(body);
          void body.then(() => pending.delete(body));
        } catch {
          note("observer-error", []);
        }
        return put.call(this, request, response);
      };
      method(Cache.prototype, "add", "cache", false, 0);
      method(CacheStorage.prototype, "open", "cache-namespace");
    }
    method(window, "postMessage", "window-message");
    method(MessagePort.prototype, "postMessage", "port-message");
    if (typeof BroadcastChannel !== "undefined") {
      method(BroadcastChannel.prototype, "postMessage", "broadcast");
    }
    if (typeof Worker !== "undefined") {
      method(Worker.prototype, "postMessage", "worker-message");
    }
    if (typeof Clipboard !== "undefined") {
      method(Clipboard.prototype, "writeText", "clipboard", true);
      method(Clipboard.prototype, "write", "clipboard", true);
    }
    method(Document.prototype, "execCommand", "legacy-clipboard", true);
    method(HTMLFormElement.prototype, "submit", "form", true);
    method(HTMLFormElement.prototype, "requestSubmit", "form", true);
    addEventListener(
      "submit",
      (e) => {
        note("form", []);
        if (location.pathname === "/controls") {
          e.preventDefault();
        }
      },
      true,
    );
    method(window, "open", "launch", true, 0);
    addEventListener("hashchange", () => note("navigation", [location.href]));
  }, markers);
}
export async function collectTraffic(
  page: Page,
  origin: string,
  markers: string[],
) {
  const attempts: Receipt[] = [],
    unexpected: string[] = [];
  let armed = false;
  function add(surface: string, url: string, data: string) {
    const s = url + " " + data;

    attempts.push({
      surface,
      marks: markers.map((m) => s.includes(m)),
      // Network events are checked against the staged allowlist below;
      // blocked attempts have separate sender-side receipts.
      target: null,
    });
  }
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("DOMStorage.enable");
  const storageEdit = (entry: {
    storageId: { isLocalStorage: boolean };
    key: string;
    newValue: string;
  }) =>
    add(
      entry.storageId.isLocalStorage
        ? "local-storage-property"
        : "session-storage-property",
      entry.key,
      entry.newValue,
    );
  devtools.on("DOMStorage.domStorageItemAdded", storageEdit);
  devtools.on("DOMStorage.domStorageItemUpdated", storageEdit);
  page.on("request", (r) => {
    add("request", r.url(), r.postData() ?? "");
    const u = new URL(r.url());
    const staged =
      u.origin === origin &&
      (u.pathname === "/" ||
        u.pathname.startsWith("/assets/") ||
        u.pathname.startsWith("/fixture/"));
    if (!staged || r.method() !== "GET" || armed) {
      unexpected.push(r.method() + " " + u.pathname.split("/")[1]);
    }
  });
  page.on("framenavigated", (frame) => add("navigation", frame.url(), ""));
  page.on("popup", () => add("launch", "", ""));
  return {
    attempts,
    unexpected,
    arm: () => {
      armed = true;
    },
  };
}
