import {
  type Advice,
  assessTask,
  type RoutingCatalogue,
  type TaskFacts,
} from "./routing-adapter";
import type { RoutingInputs } from "./routing-inputs";

export const initialFacts = (language = "en"): TaskFacts => ({
  intent: null,
  resource: language === "fr" ? "texte collé" : "pasted text",
  action: language === "fr" ? "conseiller" : "advise",
  purpose: language === "fr" ? "conseil privé" : "private advice",
  required: ["text"],
  preferReadOnly: false,
  priority: null,
  allowedDestinations: null,
});
const unreadable: RoutingCatalogue = {
  revision: "",
  profiles: [],
  evidence: [],
};
export function readCatalogue(inputs: RoutingInputs) {
  try {
    return inputs.read();
  } catch {
    return unreadable;
  }
}
function stamp(catalogue: RoutingCatalogue) {
  try {
    return JSON.stringify(catalogue);
  } catch {
    return "";
  }
}

interface Result {
  decision: Advice;
  basis: string;
  original: string;
  selected: string | null;
  visible: boolean;
}

/** Per mounted interaction. Generation is unrelated to the draft, including undo to identical text. */
export class Interaction {
  #revision = 0;
  result: Result | null = null;
  invalidate() {
    this.result = null;
    return ++this.#revision;
  }
  accept(
    ticket: number,
    decision: Advice,
    catalogue: RoutingCatalogue,
    original: string,
  ) {
    if (ticket !== this.#revision) {
      return;
    }
    this.result = {
      decision,
      basis: stamp(catalogue),
      original,
      selected: null,
      visible: false,
    };
  }
  assess(original: string, facts: TaskFacts, inputs: RoutingInputs) {
    const ticket = this.invalidate(),
      catalogue = readCatalogue(inputs);
    let decision: Advice;
    try {
      decision = assessTask(facts, catalogue, inputs.now());
    } catch {
      decision = { kind: "unavailable", recheckAt: null };
    }
    this.accept(ticket, decision, catalogue, original);
  }
  current(inputs: RoutingInputs) {
    const result = this.result;
    if (!result) {
      return false;
    }
    if (
      result.basis !== stamp(readCatalogue(inputs)) ||
      (result.decision.recheckAt !== null &&
        inputs.now() >= result.decision.recheckAt)
    ) {
      this.invalidate();
      return false;
    }
    return true;
  }
  choose(id: string, inputs: RoutingInputs) {
    if (!this.current(inputs)) {
      return;
    }
    const r = this.result;
    if (
      r?.decision.kind === "recommended" &&
      r.decision.choices.some((c) => c.profile.id === id)
    ) {
      r.selected = id;
      r.visible = false;
    }
  }
  reveal(inputs: RoutingInputs) {
    if (!this.current(inputs)) {
      return;
    }
    const r = this.result;
    if (
      r?.decision.kind === "recommended" &&
      (r.decision.choices.length === 1 || r.selected !== null)
    ) {
      r.visible = true;
    }
  }
}
