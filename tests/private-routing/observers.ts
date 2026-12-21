import type { BrowserContext } from "@playwright/test";

import { installShellMatcher, shellRules } from "./shell-policy.ts";

export interface Receipt {
  surface: string;
  marks: boolean[];
  target: string | null;
  contact?: boolean;
}
declare global {
  interface Window {
    __noliaQaReceipts: Receipt[];
    __qaAuthorize(v: {
      slot: string;
      shape: boolean;
      marked: boolean;
      stack: string;
    }): Promise<boolean>;
    __qaObservation(event: string): Promise<void>;
    __qaObserveArguments(args: unknown[]): void;
    __qaArgumentList: unknown[][];
    __qaRoutingInputs?: { choose(s: string): void; time(t: number): void };
    __noliaQaFlush: () => Promise<void>;
  }
}
export async function installObservers(
  context: BrowserContext,
  markers: string[],
) {
  await context.addInitScript(installShellMatcher, shellRules);
  await context.addInitScript((marks: string[]) => {
    const rows: Receipt[] = [];
    const args: unknown[][] = [];
    const pending = new Set<Promise<void>>();
    let broken = false;
    function track<T>(promise: Promise<T>): Promise<T> {
      const settled = promise.then(
        () => undefined,
        () => undefined,
      );
      pending.add(settled);
      void settled.then(() => pending.delete(settled));
      return promise;
    }
    function observe(event: string) {
      void track(
        window.__qaObservation(event).catch(() => {
          broken = true;
        }),
      );
    }
    Object.defineProperty(window, "__noliaQaFlush", {
      value: async () => {
        while (pending.size) {
          await Promise.all([...pending]);
        }
        if (broken) {
          throw new Error("Observation delivery failed");
        }
      },
    });

    Object.defineProperty(window, "__qaArgumentList", { value: args });
    Object.defineProperty(window, "__qaObserveArguments", {
      value: (a: unknown[]) => args.push(structuredClone(a)),
    });
    addEventListener("pageshow", (e) => {
      const persisted = e.persisted;
      function snapshot(phase: string) {
        const text =
          (document.body?.textContent ?? "") +
          Array.from(document.querySelectorAll("textarea,input"))
            .map((x) => (x as HTMLInputElement).value)
            .join("");
        observe(
          phase +
            ":persisted=" +
            String(persisted) +
            ":old=" +
            String(marks.some((m) => text.includes(m))),
        );
      }
      snapshot("pageshow");
      void track(
        new Promise<void>((done) =>
          requestAnimationFrame(() => {
            snapshot("first-frame");
            done();
          }),
        ),
      );
    });
    addEventListener("error", (e) => note("error", [e.message]));
    addEventListener("unhandledrejection", (e) =>
      note("rejection", [String(e.reason)]),
    );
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
        if (url.origin !== location.origin) {
          return "unstaged";
        }
        if (url.pathname.startsWith("/v1/")) {
          return "shell";
        }
        if (url.pathname.startsWith("/analyzer/")) {
          return "analyzer";
        }
        if (url.pathname.startsWith("/executor/")) {
          return "executor";
        }
        return "unstaged";
      } catch {
        return "unstaged";
      }
    }
    function note(surface: string, args: unknown[], destination?: unknown) {
      const body = args.map(material).join(" ");
      const target = receiver(destination);
      if (marks.some((m) => body.includes(m))) {
        observe("marked:" + surface);
      }
      if (destination !== undefined && surface !== "fetch") {
        observe("unexpected-contact:" + surface);
      }
      if (surface !== "fetch" && destination === undefined) {
        observe("sink:" + surface);
      }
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
          if (suppress && location.pathname === "/__qa_control") {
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
    // Authorize the sender before any delivery. Neither argument values nor headers leave the page in receipts.
    const realFetch = window.fetch;
    const observedFetch: typeof window.fetch = async (input, init) => {
      const stack =
        (new Error().stack ?? "")
          .match(/assets\/[A-Za-z0-9._-]+\.js:\d+:\d+/gu)
          ?.slice(0, 4)
          .join("|") ?? "outside-bundle";
      const req = new Request(input, init),
        url = new URL(req.url);
      const body = await req.clone().text();
      note("fetch", [req.url, [...req.headers], body], req.url);
      const { rule, exact: shape } = window.__qaShellMatch.sender(
        req,
        location.origin,
        body,
      );
      const last = rows.at(-1);
      if (!last) {
        throw new Error("Missing sender receipt");
      }
      if (
        !(await window.__qaAuthorize({
          slot: rule?.path ?? "unknown",
          shape,
          marked: last.marks.some(Boolean),
          stack,
        }))
      ) {
        throw new TypeError("Blocked by isolated qualification");
      }
      const res = await realFetch.call(window, input, init);
      if (rule?.slot === "me" || rule?.slot === "unread") {
        let refused = false;
        if (res.status === 401) {
          try {
            const e = (await res.clone().json()) as {
              error?: { code?: unknown };
            };
            refused = e.error?.code === "authentication.unauthorized";
          } catch {
            /* no classification */
          }
        }
        await window.__qaObservation(
          "shell-response:" +
            url.pathname +
            ":" +
            String(res.status) +
            ":" +
            String(refused),
        );
      }
      return res;
    };
    window.fetch = (input, init) => track(observedFetch(input, init));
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
          void track(body);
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
        if (location.pathname === "/__qa_control") {
          e.preventDefault();
        }
      },
      true,
    );
    method(window, "open", "launch", true, 0);
    addEventListener("hashchange", () => note("navigation", [location.href]));
  }, markers);
}
