import type { AssessRoutingOutput } from "@nolia/agent-routing";

/** The monotonic ticket is unrelated to editor contents, even when Undo restores them. */
export class AdviceSession {
  #revision = 0;
  current: {
    ticket: number;
    decision: AssessRoutingOutput;
    catalogue: string;
    selected: string | null;
  } | null = null;
  invalidate() {
    this.current = null;
    this.#revision++;
  }
  begin() {
    this.invalidate();
    return this.#revision;
  }
  accept(ticket: number, decision: AssessRoutingOutput, catalogue: string) {
    if (ticket !== this.#revision) {
      return false;
    }
    this.current = { ticket, decision, catalogue, selected: null };
    return true;
  }
  choose(id: string) {
    const c = this.current;
    if (
      c?.decision.kind !== "recommended" ||
      !c.decision.choices.some((item) => item.profile.id === id)
    ) {
      return false;
    }
    c.selected = id;
    return true;
  }
  handoffAllowed() {
    const c = this.current;
    return (
      c?.decision.kind === "recommended" &&
      (c.decision.choices.length === 1 || c.selected !== null)
    );
  }
}
