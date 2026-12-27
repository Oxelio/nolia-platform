import { declaredProfile } from "./declarations";
import { admittedPersonal } from "./personal-inputs";
import type {
  Advice,
  Observation,
  ObservationFacet,
  RoutingCatalogue,
  RoutingProfile,
  TaskFacts,
} from "./routing-adapter";

export const observationFacets = [
  "harness",
  "availability",
  "resource",
  "authority",
  "disclosure",
] as const satisfies readonly ObservationFacet[];
export type Answer = "unknown" | Observation["decision"];
export type Context = "" | "current" | "alternate";
export type Change =
  { context: Context } | { facet: ObservationFacet; answer: Answer };
export const observationLifetime = 5 * 60_000;

export interface ObservationPanel {
  readonly profile: RoutingProfile;
  readonly context: Context;
  readonly records: ReadonlyMap<ObservationFacet, Observation>;
}

class PrivateProfile implements ObservationPanel {
  readonly profile: RoutingProfile;
  constructor(profile: RoutingProfile) {
    this.profile = profile;
  }
  context: Context = "";
  readonly records = new Map<ObservationFacet, Observation>();
  change(update: Change, scope: TaskFacts, ticket: number, at: number) {
    if ("context" in update) {
      this.records.clear(); // Even switching back means identifying the environment again.
      this.context = update.context;
      return;
    }
    const { facet, answer } = update;
    const owner = this.profile.verifiers?.[facet];
    if (!this.context || !owner) {
      return;
    }
    if (answer === "unknown") {
      this.records.delete(facet);
      return;
    }
    this.records.set(facet, {
      profileId: this.profile.id,
      ...(this.profile.materialRevision === undefined
        ? {}
        : { materialRevision: this.profile.materialRevision }),
      account: this.profile.account,
      destination: this.profile.destination,
      resource: scope.resource,
      action: scope.action,
      purpose: scope.purpose,
      facet,
      decision: answer,
      source: "direct-responsible-person:" + owner,
      reference: `direct-tab:${ticket}:${this.context}`,
      observedAt: at,
      expiresAt: at + observationLifetime,
    });
  }
}

/** Per interaction only. No account/host identifier, secret, original, external source or I/O. */
export class Observations {
  readonly #forms = new Map<string, PrivateProfile>();
  get panels(): readonly ObservationPanel[] {
    return [...this.#forms.values()].map(({ profile, context, records }) => ({
      profile,
      context,
      records: new Map(records),
    }));
  }
  offer(decision: Advice, catalogue: RoutingCatalogue) {
    if (decision.kind !== "confirm") {
      return;
    }
    // Use the policy's surviving actionable candidates, never the unfiltered inventory.
    const ids = new Set(
      decision.checks
        .filter((f) => f.verifier !== null)
        .map((f) => f.profileId),
    );
    for (const p of catalogue.profiles) {
      if (
        ids.has(p?.id) &&
        (declaredProfile(p) || admittedPersonal(p)) &&
        !this.#forms.has(p.id)
      ) {
        this.#forms.set(p.id, new PrivateProfile(p));
      }
    }
  }
  get evidence(): Observation[] {
    return [...this.#forms.values()].flatMap((f) => [...f.records.values()]);
  }
  get deadline() {
    return Math.min(...this.evidence.map((e) => e.expiresAt), Infinity);
  }
  apply(
    id: string,
    change: Change,
    facts: TaskFacts,
    revision: number,
    at: number,
  ) {
    const form = this.#forms.get(id);
    if (!form) {
      return false;
    }
    form.change(change, facts, revision, at);
    return true;
  }
}
