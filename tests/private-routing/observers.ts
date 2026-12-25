import type { BrowserContext } from "@playwright/test";

import type { FetchTerminal } from "./fetch-evidence.ts";
import { installShellMatcher, shellRules } from "./shell-policy.ts";

export interface Receipt {
  surface: string;
  marks: boolean[];
  target: string | null;
  contact?: boolean;
  schedulerTick?: true;
}
declare global {
  interface Window {
    __noliaQaReceipts: Receipt[];
    __qaBeginFetch(): Promise<number | null>;
    __qaAuthorize(
      ticket: number,
      v: {
        slot: string;
        shape: boolean;
        marked: boolean;
        stack: string;
      },
    ): Promise<boolean>;
    __qaFinishFetch(ticket: number, terminal: FetchTerminal): Promise<void>;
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
      if (surface !== "fetch" && marks.some((m) => body.includes(m))) {
        observe("marked:" + surface);
      }
      if (destination !== undefined && surface !== "fetch") {
        observe("unexpected-contact:" + surface);
      }
      if (surface !== "fetch" && destination === undefined) {
        observe("sink:" + surface);
      }
      const receipt: Receipt = {
        surface,
        marks: marks.map((m) => body.includes(m)),
        target,
        contact: destination !== undefined,
      };
      rows.push(receipt);
      return receipt;
    }
    // React's bundled scheduler posts only null to port 2 of its own same-realm channel.
    // Identify both creation and send sites; a message on any other port remains observable.
    const schedulerPorts = new WeakSet<MessagePort>();
    function fromVendorBundle() {
      const firstAsset = new Error().stack?.match(
        /\/assets\/([\w.-]+)\.js:\d+:\d+/u,
      )?.[1];
      return Boolean(firstAsset && /^vendor-[\w-]+$/u.test(firstAsset));
    }
    window.MessageChannel = new Proxy(MessageChannel, {
      construct(target, args, newTarget) {
        const channel = Reflect.construct(
          target,
          args,
          newTarget,
        ) as MessageChannel;
        if (fromVendorBundle()) {
          schedulerPorts.add(channel.port2);
        }
        return channel;
      },
    });
    function isSchedulerTick(port: unknown, args: unknown[]) {
      return (
        port instanceof MessagePort &&
        schedulerPorts.has(port) &&
        args.length === 1 &&
        args[0] === null &&
        fromVendorBundle()
      );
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
          const receipt = note(
            surface,
            args,
            destinationIndex === undefined ? undefined : args[destinationIndex],
          );
          if (surface === "port-message" && isSchedulerTick(this, args)) {
            receipt.schedulerTick = true;
          }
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
      // Capture the origin before the first asynchronous body read. Only a ticket
      // and the redacted terminal outcome cross the binding.
      const ticket = await window.__qaBeginFetch().catch(() => {
        broken = true;
        throw new Error("Could not register the qualification sender");
      });
      if (ticket === null) {
        throw new TypeError("Qualification phase is not accepting senders");
      }
      let terminal: FetchTerminal = { kind: "observer-error" };
      try {
        const req = new Request(input, init);
        const body = await req.clone().text();
        const receipt = note(
          "fetch",
          [req.url, [...req.headers], body],
          req.url,
        );
        const { rule, exact: shape } = window.__qaShellMatch.sender(
          req,
          location.origin,
          body,
        );
        if (
          !(await window.__qaAuthorize(ticket, {
            slot: rule?.path ?? "unknown",
            shape,
            marked: receipt.marks.some(Boolean),
            stack,
          }))
        ) {
          terminal = { kind: "denied" };
          throw new TypeError("Blocked by isolated qualification");
        }
        terminal = { kind: "network-error" };
        const res = await realFetch.call(window, input, init);
        terminal = { kind: "observer-error" };
        let refused = false;
        if (
          (rule?.slot === "me" || rule?.slot === "unread") &&
          res.status === 401
        ) {
          try {
            const e = (await res.clone().json()) as {
              error?: { code?: unknown };
            };
            refused = e.error?.code === "authentication.unauthorized";
          } catch {
            /* No structured refusal. */
          }
        }
        terminal = { kind: "response", status: res.status, refused };
        return res;
      } finally {
        await window.__qaFinishFetch(ticket, terminal).catch(() => {
          broken = true;
        });
      }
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
