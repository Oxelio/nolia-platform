/** Process-local lifecycle only; database claims coordinate different processes. */
export function startBackgroundPolling(
  work: () => Promise<unknown>,
  onError: (error: unknown) => void,
  intervalMs = 1_000,
  runImmediately = false,
): () => Promise<void> {
  let active: Promise<void> | undefined;
  function tick() {
    if (active) {
      return;
    }
    active = Promise.resolve()
      .then(work)
      .then(() => undefined)
      .catch(onError)
      .finally(() => {
        active = undefined;
      });
  }
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  if (runImmediately) {
    tick();
  }
  return async () => {
    clearInterval(timer);
    await active;
  };
}
