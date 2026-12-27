import { starters } from "../profile-presentation/starters";
import type { RoutingCatalogue, RoutingProfile } from "./routing-adapter";

// Verifiers identify who can attest, not that any attestation exists.
export const verifiers = {
  harness: "environment-owner",
  availability: "environment-owner",
  resource: "resource-owner",
  authority: "action-owner",
  disclosure: "disclosure-owner",
} as const;

export {
  cloudId,
  localId,
  localVariant,
  plannerCloudId,
  plannerLocalId,
} from "../profile-presentation/starters";
const profiles = starters.map((p) => Object.freeze({ ...p, verifiers }));
export const admittedCatalogue: RoutingCatalogue = {
  revision: "analysts-and-planners-v1",
  profiles,
  evidence: [],
};

export function declaredProfile(profile: RoutingProfile) {
  return profiles.find(
    (p) =>
      p.id === profile.id &&
      p.persona === profile.persona &&
      p.harness === profile.harness &&
      p.model === profile.model &&
      p.effort === profile.effort &&
      p.location === profile.location &&
      p.destination === profile.destination &&
      p.account === profile.account &&
      profile.capabilities.length === 1 &&
      profile.capabilities[0] === "text",
  );
}
