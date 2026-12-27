/** Signals retirement only. No subject, credentials, personal data or cross-tab authority. */
const channel = "nolia.private-session-lifetime";
function open() {
  try {
    return typeof BroadcastChannel === "function"
      ? new BroadcastChannel(channel)
      : null;
  } catch {
    // Some browser privacy modes disallow channels. Authenticated API preconditions still apply.
    return null;
  }
}
export function announceSessionChange() {
  const bus = open();
  if (bus) {
    bus.postMessage("changed");
    bus.close();
  }
}
export function onSessionChange(retire: () => void) {
  const bus = open();
  if (bus) {
    bus.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === "changed") {
        retire();
      }
    };
  }
  return () => bus?.close();
}
