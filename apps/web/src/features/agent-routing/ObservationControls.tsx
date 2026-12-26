import { useTranslation } from "react-i18next";

import {
  type Answer,
  type Change,
  type Context,
  observationFacets,
  type ObservationPanel,
} from "./observations";
import { profileLabel } from "./profile-label";
import type { TaskFacts } from "./routing-adapter";
import { controlStyle } from "./TaskDetails";

export function ObservationControls({
  panels,
  facts,
  change,
}: {
  readonly panels: readonly ObservationPanel[];
  readonly facts: TaskFacts;
  readonly change: (id: string, value: Change) => void;
}) {
  const { t } = useTranslation();
  if (!panels.length) {
    return null;
  }
  return (
    <section aria-labelledby="routing-observations" className="space-y-3">
      <h3 id="routing-observations" className="text-lg font-semibold">
        {t("router.observationsTitle")}
      </h3>
      <p>{t("router.observationsHint")}</p>
      <p>
        {t("router.observationScope", {
          resource: facts.resource,
          action: facts.action,
          purpose: facts.purpose,
        })}
      </p>
      {panels.map(({ profile, context, records }) => (
        <fieldset
          key={profile.id}
          className="rounded-xl border border-slate-700 p-3"
        >
          <legend>
            {t("router.observeProfile", { name: profileLabel(profile, t) })}
          </legend>
          <label>
            {t("router.environmentContext")}
            <select
              className={controlStyle}
              value={context}
              onChange={(e) =>
                change(profile.id, { context: e.target.value as Context })
              }
            >
              <option value="">{t("router.notIdentified")}</option>
              <option value="current">
                {t("router.currentContext." + profile.location)}
              </option>
              <option value="alternate">
                {t("router.otherContext." + profile.location)}
              </option>
            </select>
          </label>
          {context && (
            <>
              <p className="my-2 text-sm text-slate-300">
                {t("router.contextHint")}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {observationFacets.map((facet) => (
                  <label key={facet}>
                    {t("router.observedFacts." + facet, {
                      model: profile.model,
                      effort: profile.effort,
                    })}
                    <select
                      className={controlStyle}
                      value={records.get(facet)?.decision ?? "unknown"}
                      onChange={(e) =>
                        change(profile.id, {
                          facet,
                          answer: e.target.value as Answer,
                        })
                      }
                    >
                      {(["unknown", "confirmed", "denied"] as const).map(
                        (v) => (
                          <option key={v} value={v}>
                            {t("router.factAnswer." + v)}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                ))}
              </div>
            </>
          )}
        </fieldset>
      ))}
    </section>
  );
}
