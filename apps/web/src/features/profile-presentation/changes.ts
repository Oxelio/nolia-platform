/** Same-origin, optional invalidation only: never transmit a task or definition. Other devices remain bounded by the lease. */
export function profileChanges(owner: string, changed: (id: string) => void) {
  const bus =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel("nolia.profile-changes." + owner)
      : null;
  if (bus) {
    bus.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (
        typeof data === "string" &&
        /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(data)
      ) {
        changed(data);
      }
    };
  }
  return {
    publish(id: string) {
      changed(id);
      bus?.postMessage(id);
    },
    close() {
      bus?.close();
    },
  };
}
