import type { GatePhase } from "./sender-gate.ts";
import { unfilled } from "./shell-policy.ts";
import { safeObservation } from "./surfaces.ts";

export interface Phase extends GatePhase {
  serial: number;
  events: string[];
  doc: string | null;
}
export function newPhase(tab: string, serial = 0): Phase {
  return {
    tab,
    serial,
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
  private readonly waiting = new Set<Promise<void>>();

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

  /** Reserve before network delivery, not only after a response event has arrived. */
  beginCheck(s: Phase) {
    let finish!: () => void;
    const done = new Promise<void>((complete) => {
      finish = complete;
    });
    this.waiting.add(done);
    return (error?: string) => {
      if (!this.waiting.delete(done)) {
        return;
      }
      if (error) {
        this.fail(s, error);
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
          while (this.waiting.size) {
            await Promise.all([...this.waiting]);
          }
        })(),
      ]);
    } catch {
      this.fail(s, "observer-not-settled");
    } finally {
      clearTimeout(timer);
    }
  }

  async close(s: Phase, flush: () => Promise<void>) {
    if (!s.armed) {
      this.fail(s, "unarmed-report");
      return;
    }
    await this.settle(s, flush);
    for (const path of unfilled(s)) {
      this.fail(s, "budget:" + path);
    }
    s.armed = false;
  }
}
