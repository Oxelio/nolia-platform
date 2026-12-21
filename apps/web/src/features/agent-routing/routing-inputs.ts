import type { RoutingCatalogue } from "./routing-adapter";

export interface RoutingInputs {
  read(): RoutingCatalogue;
  now(): number;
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
