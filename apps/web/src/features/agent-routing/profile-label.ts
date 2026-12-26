import { declaredProfile } from "./declarations";
import type { RoutingProfile } from "./routing-adapter";

type Translate = (key: string, values?: Record<string, string>) => string;

export function profileLabel(profile: RoutingProfile, t: Translate) {
  if (profile.origin === "personal") {
    return t("profiles.personalLabel", {
      name: profile.name ?? profile.id,
      harness: profile.harness,
    });
  }
  const declaration = declaredProfile(profile);
  return declaration
    ? t("router.profileName", {
        persona: t("router.personas." + declaration.persona),
        harness: declaration.harness,
      })
    : profile.id;
}
