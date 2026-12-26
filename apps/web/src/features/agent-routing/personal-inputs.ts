import type { CatalogueLease } from "../profile-presentation/personal";
import { admittedCatalogue, verifiers } from "./declarations";
import type { RoutingProfile } from "./routing-adapter";
import type { RoutingInputs } from "./routing-inputs";
const members = new WeakSet<RoutingProfile>();
export const admittedPersonal = (profile: RoutingProfile) =>
  members.has(profile);
export function withPersonalCatalogue(
  base: RoutingInputs,
  lease: CatalogueLease,
): RoutingInputs {
  const profiles = lease.profiles.map((d) => {
    const p: RoutingProfile = Object.freeze({
      id: "personal:" + d.id,
      name: d.name,
      origin: "personal",
      materialRevision: d.revision,
      activity: d.activity,
      harness: d.harness,
      model: d.model,
      variant: d.variant,
      effort: d.effort,
      persona: d.persona,
      location: d.location,
      account: "request-personal-context:" + d.id,
      destination: d.destination,
      capabilities: d.capabilities,
      verifiers: d.checkable ? verifiers : {},
    });
    members.add(p);
    return p;
  });
  const catalogue = {
    revision: "personal-catalogue:" + lease.start.wall,
    profiles: [...admittedCatalogue.profiles, ...profiles],
    evidence: [],
  };
  return {
    ...base,
    read: () =>
      lease.valid() ? catalogue : { revision: "", profiles: [], evidence: [] },
    subscribe(fn) {
      const unbase = base.subscribe?.(fn),
        unlease = lease.subscribe(fn);
      return () => {
        unbase?.();
        unlease();
      };
    },
  };
}
