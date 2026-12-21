import type { Phase, RunEvidence } from "./phase-evidence.ts";
import type { Sender, ShellGate, Source } from "./sender-gate.ts";

export type FetchTerminal =
  | { kind: "observer-error" | "denied" | "network-error" }
  | { kind: "response"; status: number; refused: boolean };

interface FetchWork<Owner> {
  readonly phase: Phase;
  readonly owner: Owner;
  readonly complete: (error?: string) => void;
  state: "started" | "admitted" | "denied" | "finished";
  witness?: "me" | "unread";
}

/** Browser receipts get an opaque ticket before any asynchronous request inspection. */
export class FetchEvidence<Owner extends object> {
  private readonly run: RunEvidence;
  private readonly gate: ShellGate;
  private readonly work = new Map<number, FetchWork<Owner>>();
  private serial = 0;

  constructor(run: RunEvidence, gate: ShellGate) {
    this.run = run;
    this.gate = gate;
  }

  begin(phase: Phase | undefined, owner: Owner) {
    const complete = this.run.beginCheck(phase, "fetch");
    if (!complete || !phase) {
      return null;
    }
    const ticket = ++this.serial;
    this.work.set(ticket, { phase, owner, complete, state: "started" });
    return ticket;
  }

  authorize(
    phase: Phase | undefined,
    owner: Owner,
    source: Source,
    ticket: number,
    request: Sender,
  ) {
    const item = this.lookup(phase, owner, ticket);
    if (!item) {
      return false;
    }
    if (item.state !== "started") {
      this.run.fail(item.phase, "fetch-duplicate-authorization");
      return false;
    }
    const reason =
      item.phase !== phase || !phase.armed
        ? "late-authorization"
        : phase.draining
          ? "authorization-during-drain"
          : this.gate.authorize(item.phase, source, request);
    if (reason) {
      item.state = "denied";
      this.run.fail(item.phase, "fetch:" + reason);
      return false;
    }
    item.state = "admitted";
    if (request.slot === "/v1/iam/me") {
      item.witness = "me";
    }
    if (request.slot === "/v1/notifications/unread-count") {
      item.witness = "unread";
    }
    return true;
  }

  finish(
    phase: Phase | undefined,
    owner: Owner,
    ticket: number,
    terminal: FetchTerminal,
  ) {
    const item = this.lookup(phase, owner, ticket);
    if (!item) {
      return;
    }
    const state = item.state;
    if (state === "finished") {
      this.run.fail(item.phase, "fetch-duplicate-terminal");
      return;
    }
    item.state = "finished";
    let error: string | undefined;
    const kind = terminal?.kind;
    if (
      kind !== "response" &&
      kind !== "network-error" &&
      kind !== "observer-error" &&
      kind !== "denied"
    ) {
      error = "invalid-fetch-terminal";
    } else if (!item.phase.armed) {
      error = "late-fetch:" + kind;
    } else if (
      terminal.kind === "network-error" ||
      terminal.kind === "observer-error"
    ) {
      error = "fetch:" + terminal.kind;
    } else if (terminal.kind === "response" && state === "admitted") {
      if (item.witness) {
        this.run.shellResponse(
          item.phase,
          item.witness,
          terminal.status,
          terminal.refused,
        );
      }
    } else if (terminal.kind !== "denied" || state !== "denied") {
      error = "fetch-terminal-mismatch";
    }
    item.complete(error);
  }

  private lookup(phase: Phase | undefined, owner: Owner, ticket: number) {
    const item = this.work.get(ticket);
    if (!item || item.owner !== owner) {
      this.run.fail(item?.phase ?? phase, "fetch-unmatched-ticket");
      return undefined;
    }
    return item;
  }
}
