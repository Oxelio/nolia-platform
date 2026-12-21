import { useTranslation } from "react-i18next";

import type { Advice } from "./routing-adapter";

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
      <h4 className="font-semibold">{profile.id}</h4>
      <dl className="my-2 grid grid-cols-2">
        {(["harness", "model", "effort", "persona"] as const).map((k) => (
          <div key={k}>
            <dt className="text-sm text-slate-400">
              {t("router.settings." + k)}
            </dt>
            <dd>{profile[k]}</dd>
          </div>
        ))}
      </dl>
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
  selected,
  choose,
  reveal,
}: {
  readonly advice: Advice;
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
                {t("router.choose", { id: c.profile.id })}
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
  return (
    <>
      <h3>
        {advice.kind === "confirm"
          ? t("router.confirm")
          : t("router.refusal." + advice.reason)}
      </h3>
      <ul>
        {advice.checks?.map((f) => (
          <li key={f.profileId + ":" + f.facet}>
            {t(f.verifier ? "router.check" : "router.unknown", {
              id: f.profileId,
              facet: t("router.facets." + f.facet),
              owner: f.verifier,
            })}
          </li>
        ))}
      </ul>
    </>
  );
}
