import {
  allowed,
  choice,
  type Descriptor,
  descriptor as validDescriptor,
  excerpt,
  fields,
  isReceipt,
  LIMITS,
  path,
  providerBody,
  type RequestBody,
  size,
} from "@nolia/managed-analysis";

import type { IntentInterpreter } from "./analysis";
import { type RoutingInputs, routingInputs } from "./routing-inputs";
interface Preview {
  readonly browser: string;
  readonly provider: string;
  readonly text: string;
  readonly until: number;
}
/** Trust comes only from the same-origin HTTPS document, never from receipt contents. */
export function installedInputs(subject: string): RoutingInputs {
  try {
    const encoded = document.querySelector<HTMLMetaElement>(
      'meta[name="nolia-managed-analysis"]',
    )?.content;
    if (!encoded || encoded.length > 4096) {
      return routingInputs;
    }
    const value: unknown = JSON.parse(
      atob(encoded.replaceAll("-", "+").replaceAll("_", "/")),
    );
    if (
      !validDescriptor(value, location.origin) ||
      value.qualifiedUntil <= Date.now()
    ) {
      return routingInputs;
    }
    return {
      ...routingInputs,
      interpreter: new ManagedInterpreter(value, subject),
    };
  } catch {
    return routingInputs;
  }
}
export class ManagedInterpreter implements IntentInterpreter {
  readonly descriptor: string;
  #revision = 0;
  #preview: Preview | null = null;
  readonly config: Descriptor;
  readonly #subject: string;
  constructor(config: Descriptor, subject: string) {
    this.config = config;
    this.#subject = subject;
    this.descriptor = config.generation;
  }
  invalidate() {
    this.#revision++;
    this.#preview = null;
  }
  get preview() {
    return this.#preview;
  }
  get previewExpiresAt(): number | null {
    return this.#preview?.until ?? null;
  }
  async prepare(text: string, proof: string): Promise<boolean> {
    this.invalidate();
    const ticket = this.#revision;
    if (!excerpt(text) || proof.length > LIMITS.request) {
      return false;
    }
    try {
      const receipt: unknown = JSON.parse(proof);
      if (
        !isReceipt(receipt) ||
        !(await allowed(
          this.config,
          receipt,
          text,
          this.#subject,
          Date.now(),
        )) ||
        ticket !== this.#revision
      ) {
        return false;
      }
      const until = Math.min(
        Date.now() + LIMITS.lifetime,
        receipt.expiresAt,
        this.config.qualifiedUntil,
      );
      if (until <= Date.now()) {
        return false;
      }
      const body: RequestBody = {
        attemptId: crypto.randomUUID(),
        expiresAt: until,
        revision: ticket,
        configVersion: this.config.generation,
        authority: receipt,
        text,
      };
      const browser = JSON.stringify(body),
        provider = JSON.stringify(providerBody(this.config, text));
      if (size(browser) > LIMITS.request || size(provider) > LIMITS.request) {
        return false;
      }
      this.#preview = Object.freeze({ browser, provider, text, until });
      return true;
    } catch {
      return false;
    }
  }
  async interpret(selectedText: string, signal: AbortSignal): Promise<unknown> {
    // Consumption before the first await: two clicks can never produce two POSTs.
    const preview = this.#preview;
    const revision = this.#revision;
    this.#preview = null;
    if (
      preview?.text !== selectedText ||
      preview.until <= Date.now() ||
      signal.aborted
    ) {
      return null;
    }
    const result = await fetch(path, {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: preview.browser,
      signal,
    });
    if (
      !result.ok ||
      !result.headers.get("content-type")?.startsWith("application/json")
    ) {
      return null;
    }
    const data: unknown = await result.json();
    if (
      Date.now() >= preview.until ||
      signal.aborted ||
      revision !== this.#revision
    ) {
      return null;
    }
    return fields(data, ["intent"]) &&
      typeof data["intent"] === "string" &&
      Object.hasOwn(choice.criteria, data["intent"])
      ? { intent: data["intent"] }
      : null;
  }
}
