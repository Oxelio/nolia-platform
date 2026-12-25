import { type Hint, IntentAttempt } from "./analysis";
import { type Change, Observations } from "./observations";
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
  #observations = new Observations();
  #facts: TaskFacts | null = null;
  get panels() {
    return this.#observations.panels;
  }
  #attempt: IntentAttempt | null = null;
  get attempted() {
    return this.#attempt !== null;
  }
  get pending() {
    return this.#attempt?.pending ?? false;
  }
  get recheckAt(): number | null {
    const next = Math.min(
      this.result?.decision.recheckAt ?? Infinity,
      this.#attempt?.expiresAt ?? Infinity,
      this.#observations.deadline,
    );
    return Number.isFinite(next) ? next : null;
  }
  result: Result | null = null;
  invalidate() {
    this.#attempt?.cancel();
    this.#attempt = null;
    this.#observations = new Observations();
    this.#facts = null;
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
    const sameRequest =
      this.current(inputs) &&
      this.result?.original === original &&
      JSON.stringify(this.#facts) === JSON.stringify(facts);
    if (!sameRequest) {
      this.invalidate();
    } else {
      this.#attempt?.cancel();
      this.#attempt = null;
    }
    this.#assessRevision(this.#revision, original, facts, inputs);
  }
  #assessRevision(
    ticket: number,
    original: string,
    facts: TaskFacts,
    inputs: RoutingInputs,
  ) {
    const catalogue = readCatalogue(inputs);
    let decision: Advice;
    try {
      const local = this.#observations.evidence;
      decision = assessTask(
        facts,
        local.length
          ? { ...catalogue, evidence: [...catalogue.evidence, ...local] }
          : catalogue,
        inputs.now(),
      );
      this.#observations.offer(decision, catalogue);
    } catch {
      decision = { kind: "unavailable", recheckAt: null };
    }
    this.accept(ticket, decision, catalogue, original);
    this.#facts = facts;
  }
  observe(id: string, change: Change, inputs: RoutingInputs) {
    if (!this.current(inputs) || !this.result || !this.#facts) {
      return;
    }
    if (
      this.#observations.apply(
        id,
        change,
        this.#facts,
        this.#revision,
        inputs.now(),
      )
    ) {
      this.#assessRevision(
        this.#revision,
        this.result.original,
        this.#facts,
        inputs,
      );
    }
  }
  interpret(
    selectedText: string,
    original: string,
    facts: TaskFacts,
    inputs: RoutingInputs,
  ) {
    if (
      this.#attempt ||
      !inputs.interpreter ||
      !selectedText.trim() ||
      !original.trim()
    ) {
      return null;
    }
    const ticket = this.invalidate();
    const attempt = new IntentAttempt(inputs.interpreter, inputs.now());
    this.#attempt = attempt;
    return attempt.read(selectedText).then((hint) => {
      if (ticket !== this.#revision) {
        return "discarded" as const;
      }
      if (this.withdrawObsolete(inputs)) {
        return "expired" as const;
      }
      if (hint !== "unavailable") {
        this.#assessRevision(ticket, original, withHint(facts, hint), inputs);
      }
      return hint;
    });
  }
  withdrawObsolete(inputs: RoutingInputs): boolean {
    const result = this.result;
    if (
      inputs.now() >= this.#observations.deadline ||
      (this.#attempt &&
        !this.#attempt.current(inputs.interpreter, inputs.now())) ||
      (result &&
        (result.basis !== stamp(readCatalogue(inputs)) ||
          (result.decision.recheckAt !== null &&
            inputs.now() >= result.decision.recheckAt)))
    ) {
      this.invalidate();
      return true;
    }
    return false;
  }
  current(inputs: RoutingInputs) {
    return !this.withdrawObsolete(inputs) && this.result !== null;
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

/** A hint fills only missing intent. Eligibility and authority remain with assessment. */
function withHint(
  facts: TaskFacts,
  hint: Exclude<Hint, "unavailable">,
): TaskFacts {
  if (facts.intent !== null || hint === "ambiguous") {
    return facts;
  }
  return { ...facts, intent: hint };
}
