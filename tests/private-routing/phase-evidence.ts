import type { GatePhase } from "./sender-gate.ts";
import { unfilled } from "./shell-policy.ts";
import { safeObservation } from "./surfaces.ts";

export interface Phase extends GatePhase {
  readonly serial: number;
  draining: boolean;
  events: string[];
  doc: string | null;
}
export function newPhase(tab: string, serial = 0): Phase {
  return {
    tab,
    serial,
    draining: false,
    name: "",
    mode: "entry",
    armed: false,
    remaining: new Map(),
    seen: new Map(),
    events: [],
    doc: null,
  };
}
export interface Failure {
  tab: string;
  phase: number;
  when: "in-phase" | "outside-phase";
  reason: string;
}

/** Append-only for the complete run. Originating phases are never reused for another window. */
export class RunEvidence {
  readonly failures: Failure[] = [];
  private readonly waiting = new Map<Phase, Set<Promise<void>>>();

  fail(s: Phase | undefined, reason: string) {
    this.failures.push({
      tab: s?.tab ?? "unattached",
      phase: s?.serial ?? 0,
      when: s?.armed ? "in-phase" : "outside-phase",
      reason,
    });
  }

  observe(s: Phase | undefined, event: string) {
    if (!safeObservation(event)) {
      this.fail(s, "unrecognized-observation");
      return;
    }
    if (!s?.armed) {
      this.fail(s, "outside-phase:" + event);
      return;
    }
    s.events.push(event);
    if (
      (s.mode !== "entry" && event.startsWith("sink:")) ||
      /^(?:marked|unexpected-contact):/u.test(event) ||
      event.endsWith("old=true") ||
      event === "sink:observer-error"
    ) {
      this.fail(s, event);
    }
  }

  shellResponse(
    s: Phase,
    slot: "me" | "unread",
    status: number,
    refused: boolean,
  ) {
    if (!s.armed) {
      this.fail(s, "late-fetch-response");
      return;
    }
    if (
      !Number.isInteger(status) ||
      status < 100 ||
      status > 599 ||
      typeof refused !== "boolean" ||
      (refused && status !== 401)
    ) {
      this.fail(s, "invalid-shell-response");
      return;
    }
    const route =
      slot === "me" ? "/v1/iam/me" : "/v1/notifications/unread-count";
    s.events.push(
      "shell-response:" + route + ":" + String(status) + ":" + String(refused),
    );
  }

  /** Reserve against an immutable origin, before request inspection or network delivery. */
  beginCheck(s: Phase | undefined, kind: "fetch" | "wire" = "wire") {
    if (!s?.armed || s.draining) {
      this.fail(
        s,
        (s?.draining ? "request-during-drain:" : "request-outside-phase:") +
          kind,
      );
      return null;
    }
    let finish!: () => void;
    const done = new Promise<void>((complete) => {
      finish = complete;
    });
    const waiting = this.waiting.get(s) ?? new Set<Promise<void>>();
    this.waiting.set(s, waiting);
    waiting.add(done);
    return (error?: string) => {
      if (!waiting.delete(done)) {
        return;
      }
      if (!waiting.size) {
        this.waiting.delete(s);
      }
      if (error || !s.armed) {
        this.fail(s, error ?? "late-terminal:" + kind);
      }
      finish();
    };
  }

  async settle(
    s: Phase | undefined,
    flush: () => Promise<void>,
    timeoutMs = 15000,
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let released = false;
    const deadline = new Promise<void>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Observer deadline")),
        timeoutMs,
      );
    });
    try {
      await Promise.race([
        deadline,
        (async () => {
          await flush();
          const pending = s && this.waiting.get(s);
          if (pending?.size) {
            await Promise.all([...pending]);
            // Catch queued sender bindings without starting a stale flush after a timeout.
            if (!released) {
              await flush();
            }
          }
        })(),
      ]);
    } catch {
      this.fail(s, "observer-not-settled");
    } finally {
      released = true;
      clearTimeout(timer);
    }
  }

  async close(s: Phase, flush: () => Promise<void>, timeoutMs?: number) {
    if (!s.armed || s.draining) {
      this.fail(s, "unarmed-report");
      return;
    }
    s.draining = true;
    await this.settle(s, flush, timeoutMs);
    for (const path of unfilled(s)) {
      this.fail(s, "budget:" + path);
    }
    s.armed = false;
    s.draining = false;
  }
}
