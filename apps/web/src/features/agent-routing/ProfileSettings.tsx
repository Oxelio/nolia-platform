import { useTranslation } from "react-i18next";

import { declaredProfile, localVariant } from "./declarations";
import { profileLabel } from "./profile-label";
import type { RoutingProfile } from "./routing-adapter";

export function ProfileSettings({
  profile,
}: {
  readonly profile: RoutingProfile;
}) {
  const { t } = useTranslation();
  const declaration = declaredProfile(profile);
  return (
    <>
      <h4 className="font-semibold">{profileLabel(profile, t)}</h4>
      <dl className="my-2 grid grid-cols-2 gap-2">
        {(["harness", "model", "effort", "persona"] as const).map((key) => (
          <div key={key}>
            <dt className="text-sm text-slate-400">
              {t("router.settings." + key)}
            </dt>
            <dd>
              {declaration && key === "persona"
                ? t("router.personas." + declaration.persona)
                : key === "effort" && profile[key] === "not-configurable"
                  ? t("profiles.nonconfig")
                  : profile[key]}
            </dd>
          </div>
        ))}
      </dl>
      {profile.variant && (
        <p>
          {t("profiles.variant")}: {profile.variant}
        </p>
      )}
      {declaration && (
        <p className="text-sm text-slate-300">
          {t("router.profileFit." + declaration.persona)}{" "}
          {t("router.profileLimit." + declaration.location, {
            variant: localVariant,
          })}
        </p>
      )}
    </>
  );
}
