import type { IntentInterpreter } from "./analysis";
import { admittedCatalogue } from "./declarations";
import type { RoutingCatalogue } from "./routing-adapter";

export interface RoutingInputs {
  readonly interpreter?: IntentInterpreter;
  read(): RoutingCatalogue;
  now(): number;
  /** Notify on each change to catalogue or interpreter, including a change back. */
  subscribe?(invalidate: () => void): () => void;
}
export const routingInputs: RoutingInputs = {
  read: () => admittedCatalogue,
  now: () => Date.now(),
};
