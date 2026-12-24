import type { Descriptor, Intent, RequestBody } from "@nolia/managed-analysis";
import { allowed, isRequest, LIMITS } from "@nolia/managed-analysis";
export interface Actor {
  subject: string;
  session: string;
}
export type Outcome =
  | { ok: true; intent: Intent }
  | { ok: false; status: 400 | 403 | 409 | 429 | 503 };
export interface Ports {
  readonly describe: () => Descriptor | null;
  readonly grant: (
    body: RequestBody,
    d: Descriptor,
    signal: AbortSignal,
  ) => Promise<boolean>;
  readonly claim: (
    attempt: string,
    session: string,
    signal: AbortSignal,
  ) => Promise<"ok" | "capacity" | "unavailable" | "duplicate">;
  readonly release: (attempt: string, session: string) => Promise<void>;
  readonly provider: (
    d: Descriptor,
    text: string,
    signal: AbortSignal,
  ) => Promise<{ intent: Intent } | null>;
  readonly now: () => number;
}
const denied: Outcome = { ok: false, status: 403 };
const unavailable: Outcome = { ok: false, status: 503 };
function current(
  d: Descriptor | null,
  b: RequestBody,
  at: number,
): d is Descriptor {
  return (
    d !== null &&
    d.generation === b.configVersion &&
    d.qualifiedUntil > at &&
    b.authority.expiresAt > at &&
    b.expiresAt > at &&
    b.expiresAt <= at + LIMITS.lifetime
  );
}
function sameDescriptor(a: Descriptor | null, b: Descriptor) {
  return (
    a !== null &&
    a.generation === b.generation &&
    a.origin === b.origin &&
    a.installation === b.installation &&
    a.model === b.model &&
    a.publicKey === b.publicKey &&
    a.issuer === b.issuer &&
    a.qualifiedUntil === b.qualifiedUntil
  );
}
export class ManagedDecision {
  constructor(private readonly ports: Ports) {}
  async run(
    raw: unknown,
    actor: Actor,
    live: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<Outcome> {
    if (!isRequest(raw)) {
      return { ok: false, status: 400 };
    }
    const p = this.ports,
      d = p.describe();
    if (
      !current(d, raw, p.now()) ||
      !(await allowed(d, raw.authority, raw.text, actor.subject, p.now()))
    ) {
      return denied;
    }
    signal.throwIfAborted();
    const reservation = await p.claim(raw.attemptId, actor.session, signal);
    if (reservation === "capacity") {
      return { ok: false, status: 429 };
    }
    if (reservation === "duplicate") {
      return { ok: false, status: 409 };
    }
    if (reservation !== "ok") {
      return unavailable;
    }
    try {
      // Neither a valid signature nor first-hop acceptance means the grant is still live.
      if (!(await live()) || !(await p.grant(raw, d, signal))) {
        return denied;
      }
      signal.throwIfAborted();
      if (!sameDescriptor(p.describe(), d) || !current(d, raw, p.now())) {
        return denied;
      }
      const result = await p.provider(d, raw.text, signal);
      return result && !signal.aborted
        ? { ok: true, intent: result.intent }
        : unavailable;
    } finally {
      void p.release(raw.attemptId, actor.session).catch(() => undefined);
    }
  }
}
