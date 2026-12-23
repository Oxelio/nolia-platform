import type { IntentInterpreter } from "./analysis";
import type { RoutingCatalogue } from "./routing-adapter";

export interface RoutingInputs {
  readonly interpreter?: IntentInterpreter;
  read(): RoutingCatalogue;
  now(): number;
  /** Notify on each change to catalogue or interpreter, including a change back. */
  subscribe?(invalidate: () => void): () => void;
}
// Admission is owned by #234. Empty is a valid, honest production catalogue.
const catalogue: RoutingCatalogue = {
  revision: "admitted-0",
  profiles: [],
  evidence: [],
};
export const routingInputs: RoutingInputs = {
  read: () => catalogue,
  now: () => Date.now(),
};
