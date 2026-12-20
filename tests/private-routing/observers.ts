import type { BrowserContext, Page } from "@playwright/test";

export interface Receipt {
  surface: string;
  marks: boolean[];
  target: string | null;
}
declare global {
  interface Window {
    __noliaQaReceipts: Receipt[];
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
    function note(surface: string, args: unknown[]) {
      const body = args.map(material).join(" ");
      const target =
        ["core", "analyzer", "executor"].find((k) =>
          body.includes("/_target/" + k),
        ) ?? null;
      rows.push({ surface, marks: marks.map((m) => body.includes(m)), target });
    }
    // Observe at the sending API, prior to permission checks, network blocking or delivery.
    function method(
      obj: object | undefined,
      key: string,
      surface: string,
      suppress = false,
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
          note(surface, args);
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
          note(surface, args);
          return Reflect.construct(t, args, newTarget) as object;
        },
      });
    }
    function setter(proto: object, key: string, surface: string) {
      const d = Object.getOwnPropertyDescriptor(proto, key);
      if (!d?.set || !d.configurable) {
        return;
      }
      const original = d.set;
      Object.defineProperty(proto, key, {
        ...d,
        set(this: unknown, x: unknown) {
          note(surface, [x]);
          Reflect.apply(original, this, [x]);
        },
      });
    }
    method(window, "fetch", "fetch");
    method(WebSocket.prototype, "send", "websocket-send");
    setter(HTMLImageElement.prototype, "src", "element-url");
    addEventListener("securitypolicyviolation", (e) =>
      note("blocked-policy", [e.blockedURI]),
    );
    method(XMLHttpRequest.prototype, "open", "xhr");
    method(XMLHttpRequest.prototype, "send", "xhr");
    method(Navigator.prototype, "sendBeacon", "beacon");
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
    if (typeof Cache !== "undefined") {
      method(Cache.prototype, "put", "cache");
      method(Cache.prototype, "add", "cache");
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
    method(window, "open", "launch", true);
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
    const target =
      ["core", "analyzer", "executor"].find((k) =>
        url.includes("/_target/" + k),
      ) ?? null;
    attempts.push({
      surface,
      marks: markers.map((m) => s.includes(m)),
      target,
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
