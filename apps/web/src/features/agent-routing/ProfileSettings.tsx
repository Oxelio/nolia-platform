import { useTranslation } from "react-i18next";

import { declaredKind, localVariant } from "./declarations";
import type { RoutingProfile } from "./routing-adapter";

export function ProfileSettings({
  profile,
}: {
  readonly profile: RoutingProfile;
}) {
  const { t } = useTranslation();
  const kind = declaredKind(profile);
  return (
    <>
      <h4 className="font-semibold">
        {kind ? profile.harness + " · " + profile.model : profile.id}
      </h4>
      <dl className="my-2 grid grid-cols-2 gap-2">
        {(["harness", "model", "effort", "persona"] as const).map((key) => (
          <div key={key}>
            <dt className="text-sm text-slate-400">
              {t("router.settings." + key)}
            </dt>
            <dd>
              {kind && key === "persona"
                ? t("router.ideaAnalyst")
                : profile[key]}
            </dd>
          </div>
        ))}
      </dl>
      {kind && (
        <p className="text-sm text-slate-300">
          {t("router.profileLimit." + kind, { variant: localVariant })}
        </p>
      )}
    </>
  );
}
