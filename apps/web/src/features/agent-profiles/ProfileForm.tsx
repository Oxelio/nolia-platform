import {
  activities,
  capabilities,
  type Definition,
} from "@nolia/agent-profiles";
import { useTranslation } from "react-i18next";
interface Props {
  d: Definition;
  set(d: Definition): void;
  invalid: readonly string[];
}
export function ProfileForm({ d, set, invalid }: Readonly<Props>) {
  const { t } = useTranslation();
  const f = (key: string) => t("profiles." + key);
  const update = <K extends keyof Definition>(key: K, value: Definition[K]) =>
    set({ ...d, [key]: value });
  const mark = (key: string) => invalid.includes(key);
  const text = (
    key: "name" | "harness" | "destination" | "model" | "variant" | "persona",
  ) => (
    <label key={key}>
      {f(key)}
      <input
        value={d[key]}
        aria-invalid={mark(key)}
        className="block rounded bg-slate-950 p-2"
        onChange={(e) => update(key, e.target.value)}
      />
    </label>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {text("name")}
      <label>
        {f("activity")}
        <select
          value={d.activity ?? ""}
          aria-invalid={mark("activity")}
          onChange={(e) =>
            update(
              "activity",
              (e.target.value || null) as Definition["activity"],
            )
          }
        >
          <option value="">{f("choose")}</option>
          {activities.map((a) => (
            <option key={a} value={a}>
              {t("router.options." + a)}
            </option>
          ))}
        </select>
      </label>
      {text("harness")}
      {text("destination")}
      <label>
        {f("location")}
        <select
          value={d.location ?? ""}
          aria-invalid={mark("location")}
          onChange={(e) =>
            update(
              "location",
              (e.target.value || null) as Definition["location"],
            )
          }
        >
          <option value="">{f("choose")}</option>
          {["local", "remote"].map((x) => (
            <option key={x} value={x}>
              {f(x)}
            </option>
          ))}
        </select>
      </label>
      {text("model")}
      {text("variant")}
      <label>
        {f("reasoning")}
        <select
          value={d.reasoning?.kind ?? ""}
          aria-invalid={mark("reasoning")}
          onChange={(e) =>
            update(
              "reasoning",
              e.target.value === "fixed"
                ? { kind: "fixed", value: "" }
                : e.target.value === "not-configurable"
                  ? { kind: "not-configurable" }
                  : null,
            )
          }
        >
          <option value="">{f("choose")}</option>
          <option value="fixed">{f("fixed")}</option>
          <option value="not-configurable">{f("nonconfig")}</option>
        </select>
      </label>
      {d.reasoning?.kind === "fixed" && (
        <label>
          {f("effort")}
          <input
            value={d.reasoning.value}
            aria-invalid={mark("reasoning")}
            onChange={(e) =>
              update("reasoning", { kind: "fixed", value: e.target.value })
            }
          />
        </label>
      )}
      {text("persona")}
      <label>
        {f("instructions")}
        <textarea
          value={d.instructions}
          aria-invalid={mark("instructions")}
          maxLength={4000}
          onChange={(e) => update("instructions", e.target.value)}
        />
      </label>
      <p>{f("instructionHelp")}</p>
      <fieldset>
        <legend>{f("capabilities")}</legend>
        {capabilities.map((c) => (
          <label key={c} className="mr-3">
            <input
              type="checkbox"
              checked={d.capabilities.includes(c)}
              onChange={(e) =>
                update(
                  "capabilities",
                  e.target.checked
                    ? [...d.capabilities, c]
                    : d.capabilities.filter((x) => x !== c),
                )
              }
            />
            {t("router.capabilities." + c)}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
