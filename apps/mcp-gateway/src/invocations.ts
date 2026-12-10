import { randomBytes } from "node:crypto";

import { maximumExchanges } from "@architecture/mcp-execution-contract";

import type { Intent } from "./binding.js";

interface Invocation {
  readonly intent: Intent;
  readonly credential: string | undefined;
  readonly origin: string;
  readonly peer: string;
  readonly deadline: number;
  readonly signal: AbortSignal;
}

interface Slot {
  readonly invocation: Invocation;
  readonly release: () => void;
  consumed: boolean;
}

export class Invocations {
  private readonly slots = new Map<string, Slot>();
  private active = 0;

  constructor(
    private readonly origin: string,
    private readonly executionLimit = 4,
  ) {}

  reserve(input: Omit<Invocation, "origin">) {
    if (
      this.slots.size >= maximumExchanges ||
      input.signal.aborted ||
      input.deadline <= performance.now()
    ) {
      return;
    }
    const reference = randomBytes(32).toString("hex");
    const invocation = Object.freeze({ ...input, origin: this.origin });
    const release = () => {
      this.slots.delete(reference);
      clearTimeout(timer);
      input.signal.removeEventListener("abort", release);
    };
    const timer = setTimeout(
      release,
      Math.ceil(input.deadline - performance.now()),
    ).unref();
    input.signal.addEventListener("abort", release, { once: true });
    this.slots.set(reference, { invocation, release, consumed: false });
    return { reference, release };
  }

  claim(reference: string, peer: string) {
    const slot = this.slots.get(reference);
    if (
      !slot ||
      slot.consumed ||
      slot.invocation.origin !== this.origin ||
      slot.invocation.peer !== peer ||
      slot.invocation.signal.aborted ||
      slot.invocation.deadline <= performance.now()
    ) {
      return { kind: "inactive" } as const;
    }
    slot.consumed = true;
    if (this.active >= this.executionLimit) {
      return { kind: "overloaded" } as const;
    }
    this.active++;
    let active = true;
    return {
      kind: "claimed",
      invocation: slot.invocation,
      settle: () => {
        if (active) {
          active = false;
          this.active--;
        }
      },
    } as const;
  }

  clear() {
    for (const slot of this.slots.values()) {
      slot.release();
    }
  }
}
