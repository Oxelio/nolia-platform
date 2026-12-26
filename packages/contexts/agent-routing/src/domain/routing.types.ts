export const capabilities = [
  "text",
  "hosted",
  "read-only",
  "edit",
  "unit",
  "simulator",
] as const;
export type Capability = (typeof capabilities)[number];
export const intents = [
  "explore",
  "plan",
  "verify",
  "fix",
  "design",
  "other",
] as const;
export type Intent = (typeof intents)[number];
export type Preference = "persona" | "read-only";
export const facets = [
  "harness",
  "availability",
  "resource",
  "authority",
  "disclosure",
] as const;
export type Facet = (typeof facets)[number];

export interface Profile {
  name?: string;
  origin?: "personal";
  materialRevision?: number;
  activity?: Intent;
  variant?: string;
  id: string;
  harness: string;
  model: string;
  effort: string;
  persona: string;
  account: string;
  destination: string;
  location: "local" | "remote";
  capabilities: readonly Capability[];
  verifiers?: Partial<Record<Facet, string>>;
}
export interface TaskScope<T = string> {
  resource: T;
  action: T;
  purpose: T;
}
export interface Answers extends TaskScope<string | null> {
  intent: Intent | null;
  required: readonly Capability[];
  preferReadOnly: boolean;
  localOnly?: boolean;
  priority: Preference | null;
  allowedDestinations: readonly string[] | null;
}
export interface Attestation extends TaskScope {
  materialRevision?: number;
  profileId: string;
  account: string;
  destination: string;
  facet: Facet;
  decision: "confirmed" | "denied";
  source: string;
  reference: string;
  observedAt: number;
  expiresAt: number;
  invalidated?: boolean;
}
export interface Catalogue {
  revision: string;
  profiles: readonly Profile[];
  evidence: readonly Attestation[];
}
export interface AssessRoutingInput {
  answers: Answers;
  catalogue: Catalogue;
  at: number;
}
export interface MissingFact {
  profileId: string;
  facet: Facet;
  verifier: string | null;
}
export interface Choice {
  profile: Profile;
  matches: readonly Preference[];
  unmet: readonly Preference[];
  observedAt: number;
  expiresAt: number;
}
export type NoMatch =
  "empty" | "unsupported" | "forbidden" | "unavailable" | "unverified";
export type RoutingDecision =
  | { kind: "recommended"; choices: readonly Choice[] }
  | {
      kind: "clarify";
      question: keyof TaskScope | "intent" | "priority" | "destination";
    }
  | { kind: "confirm"; checks: readonly MissingFact[] }
  | { kind: "no-match"; reason: NoMatch; checks?: readonly MissingFact[] }
  | { kind: "unavailable" };

/** Earliest time the displayed decision changes; null for an untimed outcome. */
export type AssessRoutingOutput = RoutingDecision & {
  recheckAt: number | null;
};
