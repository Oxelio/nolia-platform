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

const sinkNames = new Set<string>([
  ...surfaces,
  "error",
  "rejection",
  "blocked-policy",
  "observer-error",
  "storage-property",
]);

/** Accept labels/booleans/counts only. Never copy an unrecognized page value to a report. */
export function safeObservation(event: string) {
  if (
    /^(?:pageshow|first-frame):persisted=(?:true|false):old=(?:true|false)$/u.test(
      event,
    ) ||
    /^shell-response:\/v1\/(?:iam\/me|notifications\/unread-count):[1-5]\d{2}:(?:true|false)$/u.test(
      event,
    )
  ) {
    return true;
  }
  const [kind, name, ...rest] = event.split(":");
  return (
    rest.length === 0 &&
    !!name &&
    !!kind &&
    ["sink", "marked", "unexpected-contact"].includes(kind) &&
    sinkNames.has(name)
  );
}
