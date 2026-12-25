import { useTranslation } from "react-i18next";

import { declaredKind } from "./declarations";
import { ProfileSettings } from "./ProfileSettings";
import type { Advice, RoutingCatalogue } from "./routing-adapter";

export const buttonStyle =
  "rounded-full border border-sky-600 px-4 py-2 font-semibold text-sky-200 hover:bg-sky-950 focus-visible:outline focus-visible:outline-sky-400 disabled:opacity-50";
type Recommended = Extract<Advice, { kind: "recommended" }>;
function ProfileCard({
  choice,
}: {
  readonly choice: Recommended["choices"][number];
}) {
  const { t } = useTranslation(),
    { profile, matches, unmet } = choice;
  const names = (items: typeof matches) =>
    items.map((x) => t("router.options." + x)).join(", ");
  return (
    <>
      <ProfileSettings profile={profile} />
      <p>{t("router.destinationName", { value: profile.destination })}</p>
      <p>{t("router.hardVerified")}</p>
      <p>
        {matches.length
          ? t("router.matched", { value: names(matches) })
          : t("router.noPreference")}
      </p>
      <p>
        {unmet.length
          ? t("router.unmet", { value: names(unmet) })
          : t("router.noUnmet")}
      </p>
      <p>
        {t("router.evidence", {
          from: new Date(choice.observedAt).toISOString(),
          to: new Date(choice.expiresAt).toISOString(),
        })}
      </p>
    </>
  );
}
export function AdvicePanel({
  advice,
  catalogue,
  selected,
  choose,
  reveal,
}: {
  readonly advice: Advice;
  readonly catalogue: RoutingCatalogue;
  readonly selected: string | null;
  readonly choose: (id: string) => void;
  readonly reveal: () => void;
}) {
  const { t } = useTranslation();
  if (advice.kind === "recommended") {
    const tie = advice.choices.length > 1;
    return (
      <>
        <h3 className="text-lg font-semibold">
          {t(tie ? "router.tie" : "router.recommended")}
        </h3>
        {tie && <p>{t("router.tieHint")}</p>}
        {advice.choices.map((c) => (
          <article
            className="my-3 rounded-xl border border-slate-700 p-4"
            key={c.profile.id}
          >
            <ProfileCard choice={c} />
            {tie && (
              <button
                type="button"
                className={buttonStyle}
                aria-pressed={selected === c.profile.id}
                onClick={() => choose(c.profile.id)}
              >
                {t("router.choose", {
                  id: declaredKind(c.profile)
                    ? c.profile.harness
                    : c.profile.id,
                })}
              </button>
            )}
          </article>
        ))}
        {(!tie || selected !== null) && (
          <button type="button" className={buttonStyle} onClick={reveal}>
            {t("router.offer")}
          </button>
        )}
      </>
    );
  }
  if (advice.kind === "unavailable") {
    return <h3>{t("router.unavailable")}</h3>;
  }
  if (advice.kind === "clarify") {
    return <h3>{t("router.questions." + advice.question)}</h3>;
  }
  return <UnverifiedAdvice advice={advice} catalogue={catalogue} />;
}

function UnverifiedAdvice({
  advice,
  catalogue,
}: {
  readonly advice: Extract<Advice, { kind: "confirm" | "no-match" }>;
  readonly catalogue: RoutingCatalogue;
}) {
  const { t } = useTranslation();
  return (
    <>
      <h3>
        {advice.kind === "confirm"
          ? t("router.confirm")
          : t("router.refusal." + advice.reason)}
      </h3>
      {advice.kind === "confirm" &&
        catalogue.profiles
          .filter((p) => p && advice.checks.some((c) => c.profileId === p.id))
          .map((profile) => (
            <article
              className="my-3 rounded-xl border border-slate-700 p-4"
              key={profile.id}
            >
              <ProfileSettings profile={profile} />
              <p>{t("router.conditional")}</p>
            </article>
          ))}
      <ul>
        {advice.checks?.map((f) => (
          <li key={f.profileId + ":" + f.facet}>
            {t(f.verifier ? "router.check" : "router.unknown", {
              id:
                catalogue.profiles.find((p) => p?.id === f.profileId)
                  ?.harness ?? f.profileId,
              facet: t("router.facets." + f.facet),
              owner:
                f.verifier &&
                t("router.owners." + f.verifier, { defaultValue: f.verifier }),
            })}
          </li>
        ))}
      </ul>
    </>
  );
}
