/** A port, not a provider. The installed page supplies one only for an explicitly qualified local installation. */
export interface IntentInterpreter {
  /** Replace the descriptor when the desired model/configuration changes. */
  readonly descriptor: string;
  /** Absolute deadline of the current preview, captured before interpret consumes it. */
  readonly previewExpiresAt?: number | null;
  interpret(selectedText: string, signal: AbortSignal): Promise<unknown>;
}

export type Hint = "plan" | "explore" | "ambiguous" | "other" | "unavailable";

function parseHint(value: unknown): Hint {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== 1 ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    return "unavailable";
  }
  switch (Object.getOwnPropertyDescriptor(value, "intent")?.value) {
    case "planifier":
      return "plan";
    case "explorer":
      return "explore";
    case "ambigu":
      return "ambiguous";
    case "autre":
      return "other";
    default:
      return "unavailable";
  }
}

/** One request in one interaction. Do not retain the selected text or raw reply. */
export class IntentAttempt {
  readonly #port: IntentInterpreter;
  readonly #descriptor: string;
  readonly #controller = new AbortController();
  readonly expiresAt: number;
  pending = true;

  constructor(port: IntentInterpreter, at: number) {
    this.#port = port;
    this.#descriptor = port.descriptor;
    this.expiresAt = Math.min(
      at + 30_000,
      port.previewExpiresAt ?? Number.POSITIVE_INFINITY,
    );
  }

  current(port: IntentInterpreter | undefined, at: number): boolean {
    return (
      port === this.#port &&
      port.descriptor === this.#descriptor &&
      at < this.expiresAt
    );
  }

  cancel() {
    this.#controller.abort();
  }

  async read(text: string): Promise<Hint> {
    const signal = this.#controller.signal;
    let onAbort: (() => void) | undefined;
    try {
      // Detach the awaiting interaction even if a provider ignores cancellation.
      const cancelled = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      return parseHint(
        await Promise.race([this.#port.interpret(text, signal), cancelled]),
      );
    } catch {
      return "unavailable";
    } finally {
      if (onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
      this.pending = false;
    }
  }
}
