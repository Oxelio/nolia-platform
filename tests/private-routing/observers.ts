import type { BrowserContext } from "@playwright/test";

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
  await context.addInitScript((marks: string[]) => {
    const rows: Receipt[] = [];
    const args: unknown[][] = [];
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
        void window.__qaObservation(
          phase +
            ":persisted=" +
            String(persisted) +
            ":old=" +
            String(marks.some((m) => text.includes(m))),
        );
      }
      snapshot("pageshow");
      requestAnimationFrame(() => snapshot("first-frame"));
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
        void window.__qaObservation("marked:" + surface);
      }
      if (destination !== undefined && surface !== "fetch") {
        void window.__qaObservation("unexpected-contact:" + surface);
      }
      if (surface !== "fetch" && destination === undefined) {
        void window.__qaObservation("sink:" + surface);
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
    window.fetch = async (input, init) => {
      const stack =
        (new Error().stack ?? "")
          .match(/assets\/[A-Za-z0-9._-]+\.js:\d+:\d+/gu)
          ?.slice(0, 4)
          .join("|") ?? "outside-bundle";
      const req = new Request(input, init),
        url = new URL(req.url);
      const body = await req.clone().text();
      note("fetch", [req.url, [...req.headers], body], req.url);
      let fields = false;
      try {
        const x = JSON.parse(body) as Record<string, unknown>,
          login = x.login as Record<string, unknown> | null;
        const keys = (v: Record<string, unknown>, want: string) =>
          Object.keys(v).sort().join(",") === want;
        fields =
          url.pathname === "/v1/iam/signin"
            ? keys(x, "login,password") &&
              !!login &&
              keys(login, "kind,value") &&
              ["username", "email"].includes(String(login.kind)) &&
              typeof login.value === "string" &&
              typeof x.password === "string"
            : url.pathname === "/v1/iam/mfa/challenge/verify" &&
              keys(x, "challengeId,code") &&
              typeof x.code === "string" &&
              typeof x.challengeId === "string";
      } catch {
        /* an absent body or invalid JSON is distinguished below */
      }
      const known = [
        "/v1/iam/me",
        "/v1/notifications/unread-count",
        "/v1/iam/capabilities",
        "/v1/iam/signin",
        "/v1/iam/mfa/challenge/verify",
        "/v1/iam/signout",
        "/v1/iam/me/sessions",
        "/v1/iam/password-policy",
      ];
      const hasBody = req.body !== null,
        isBodyRoute = known.slice(3, 5).includes(url.pathname);
      const method = known.slice(3, 6).includes(url.pathname) ? "POST" : "GET";
      const shape =
        known.includes(url.pathname) &&
        url.origin === location.origin &&
        !url.search &&
        !url.hash &&
        req.credentials === "include" &&
        req.mode === "cors" &&
        req.method === method &&
        (isBodyRoute
          ? hasBody &&
            fields &&
            [...req.headers].length === 1 &&
            req.headers.get("content-type") === "application/json"
          : !hasBody && [...req.headers].length === 0);
      const last = rows.at(-1);
      if (!last) {
        throw new Error("Missing sender receipt");
      }
      if (
        !(await window.__qaAuthorize({
          slot: known.includes(url.pathname) ? url.pathname : "unknown",
          shape,
          marked: last.marks.some(Boolean),
          stack,
        }))
      ) {
        throw new TypeError("Blocked by isolated qualification");
      }
      const res = await realFetch.call(window, input, init);
      if (url.pathname === known[0] || url.pathname === known[1]) {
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
