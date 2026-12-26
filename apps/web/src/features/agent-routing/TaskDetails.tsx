import { useTranslation } from "react-i18next";

import type { RoutingCatalogue, TaskFacts } from "./routing-adapter";

const options = {
  intent: ["explore", "plan", "design", "verify", "fix", "other"],
  priority: ["persona", "read-only"],
} as const;
const requirements = [
  "text",
  "hosted",
  "edit",
  "unit",
  "read-only",
  "simulator",
] as const;
const toggle = <T,>(set: readonly T[], item: T) =>
  set.includes(item) ? set.filter((x) => x !== item) : [...set, item];
export const controlStyle =
  "mt-1 block w-full rounded-xl border border-slate-600 bg-slate-950 px-3 py-2 text-slate-100 focus:border-sky-400";
interface Props {
  facts: TaskFacts;
  catalogue: RoutingCatalogue;
  change: (value: TaskFacts) => void;
}
export function TaskDetails({ facts, catalogue, change }: Readonly<Props>) {
  const { t } = useTranslation();
  const set = <K extends keyof TaskFacts>(key: K, value: TaskFacts[K]) =>
    change({ ...facts, [key]: value });
  const destinations = [
    ...new Set(
      (Array.isArray(catalogue?.profiles) ? catalogue.profiles : []).flatMap(
        (p) => (typeof p?.destination === "string" ? [p.destination] : []),
      ),
    ),
  ];
  function chooser(key: keyof typeof options) {
    return (
      <label>
        {t("router." + key)}
        <select
          id={"routing-" + key}
          className={controlStyle}
          value={facts[key] ?? ""}
          onChange={(e) =>
            set(key, (e.target.value || null) as TaskFacts[typeof key])
          }
        >
          <option value="">{t("router.unspecified")}</option>
          {options[key].map((v) => (
            <option key={v} value={v}>
              {t("router.options." + v)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="mt-4 grid gap-5">
      {chooser("intent")}
      <div className="grid gap-3 sm:grid-cols-3">
        {(["resource", "action", "purpose"] as const).map((key) => (
          <label key={key}>
            {t("router." + key)}
            <input
              id={"routing-" + key}
              className={controlStyle}
              autoComplete="off"
              spellCheck={false}
              value={facts[key]}
              onChange={(e) => set(key, e.target.value)}
            />
          </label>
        ))}
      </div>
      <fieldset>
        <legend>{t("router.hard")}</legend>
        <div className="mt-2 flex flex-wrap gap-3">
          {requirements.map((cap) => (
            <label key={cap}>
              <input
                type="checkbox"
                checked={facts.required.includes(cap)}
                onChange={() => set("required", toggle(facts.required, cap))}
              />{" "}
              {t("router.capabilities." + cap)}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        <input
          type="checkbox"
          checked={Boolean(facts.localOnly)}
          onChange={(e) => set("localOnly", e.target.checked)}
        />{" "}
        {t("profiles.localOnly")}
      </label>
      <fieldset>
        <legend>{t("router.destination")}</legend>
        <p className="text-sm text-slate-400">{t("router.destinationHint")}</p>
        <div className="mt-2 grid gap-1">
          <label>
            <input
              id="routing-destination"
              type="checkbox"
              checked={facts.allowedDestinations?.length === 0}
              onChange={(e) =>
                set("allowedDestinations", e.target.checked ? [] : null)
              }
            />{" "}
            {t("router.denyAll")}
          </label>
          {destinations.map((d) => (
            <label key={d}>
              <input
                type="checkbox"
                checked={facts.allowedDestinations?.includes(d) ?? false}
                onChange={() => {
                  const selected = toggle(facts.allowedDestinations ?? [], d);
                  set("allowedDestinations", selected.length ? selected : null);
                }}
              />{" "}
              {d}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        <input
          type="checkbox"
          checked={facts.preferReadOnly}
          onChange={(e) => set("preferReadOnly", e.target.checked)}
        />{" "}
        {t("router.preferReadOnly")}
      </label>
      {chooser("priority")}
    </div>
  );
}
