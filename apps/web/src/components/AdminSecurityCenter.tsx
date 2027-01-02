import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { apiErrorKey, errorMessage } from "#app/lib/error-feedback";
import {
  getSecurityConfig,
  listAdminSecurityEvents,
  previewSecurityConfig,
  publishSecurityConfig,
  rollbackSecurityConfig,
  type SecurityConfigCenter,
} from "#services/api";

type CatalogEntry = SecurityConfigCenter["catalog"][number];
type Draft = Record<string, unknown>;

const CATEGORY_ORDER = [
  "accounts",
  "authentication",
  "passwords",
  "sessions",
  "recovery",
  "audit",
] as const;

const PREVIEW_WARNING_KEYS: Record<string, string> = {
  "Disabling MFA availability does not erase existing encrypted MFA settings.":
    "securityConfig.previewWarnings.mfaAvailability",
  "The next maintenance run may purge older audit events.":
    "securityConfig.previewWarnings.auditRetention",
};

type ConfigurationTarget =
  | { values: Draft; expectedVersion: number }
  | {
      revision: SecurityConfigCenter["revisions"][number];
      expectedVersion: number;
    };

type Preview = Awaited<ReturnType<typeof previewSecurityConfig>>;

const confirmationInputClass =
  "w-full rounded-xl border border-slate-600 bg-slate-950 px-3 py-2.5 text-base text-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 disabled:opacity-60";

const secondaryActionClass =
  "min-h-11 rounded-xl border border-slate-600 px-4 py-2 text-sm font-medium text-slate-200 transition enabled:hover:border-sky-400/70 enabled:hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 disabled:cursor-not-allowed disabled:opacity-50";

export function AdminSecurityCenter() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const config = useQuery({
    queryKey: ["admin-security-config"],
    queryFn: getSecurityConfig,
  });
  const events = useQuery({
    queryKey: ["admin-security-events"],
    queryFn: listAdminSecurityEvents,
  });
  const [view, setView] = useState<"configuration" | "history" | "audit">(
    "configuration",
  );
  const [draft, setDraft] = useState<{
    values: Draft;
    base: Draft;
    version: number;
  } | null>(null);
  const [justification, setJustification] = useState("");
  const [confirmedCritical, setConfirmedCritical] = useState(false);
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [pending, setPending] = useState(false);
  const [operationError, setOperationError] = useState<unknown>();
  const [completed, setCompleted] = useState<{
    kind: "publication" | "restoration";
    version: number;
  }>();
  const submitting = useRef(false);

  const effectiveDraft = draft?.values ?? config.data?.effective ?? null;
  const version = currentVersion(config.data);
  const draftStale = draft !== null && draft.version !== version;
  const changed =
    effectiveDraft !== null &&
    config.data !== undefined &&
    JSON.stringify(effectiveDraft) !== JSON.stringify(config.data.effective);

  const preview = useMutation({
    mutationFn: async (target: ConfigurationTarget) => ({
      target,
      details: await previewSecurityConfig(
        "revision" in target
          ? { revisionId: target.revision.id }
          : { values: target.values },
      ),
    }),
  });
  const reviewed = preview.data;
  const stale =
    reviewed !== undefined &&
    (version !== reviewed.target.expectedVersion ||
      reviewed.details.expectedVersion !== reviewed.target.expectedVersion);
  const critical = reviewed?.details.impact === "critical";
  const revisionConflict =
    operationError !== undefined &&
    apiErrorKey(operationError, "securityConfig") ===
      "securityConfig.versionConflict";

  function clearConfirmation() {
    setPassword("");
    setMfaCode("");
    setConfirmedCritical(false);
  }

  function invalidatePreview() {
    preview.reset();
    setOperationError(undefined);
    setCompleted(undefined);
    clearConfirmation();
  }

  function requestPreview(target: ConfigurationTarget) {
    if (submitting.current) {
      return;
    }
    invalidatePreview();
    preview.mutate(target);
  }

  function previewDraftAgainstLatest() {
    if (!draft || !draftStale || !config.data) {
      return;
    }
    const base = config.data.effective;
    let values = base;
    for (const { key } of config.data.catalog) {
      const intended = getValue(draft.values, key);
      if (
        JSON.stringify(intended) !== JSON.stringify(getValue(draft.base, key))
      ) {
        values = setValue(values, key, intended);
      }
    }
    setDraft({ values, base, version });
    requestPreview({ values, expectedVersion: version });
  }

  const [previousVersion, setPreviousVersion] = useState(version);
  if (previousVersion !== version) {
    setPreviousVersion(version);
    clearConfirmation();
  }

  const confirmationTitleId = useId();
  const confirmationPanel = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (reviewed && !stale) {
      confirmationPanel.current?.focus();
    }
  }, [reviewed, stale]);

  function confirmationBlocked() {
    return (
      !reviewed ||
      stale ||
      revisionConflict ||
      !justification.trim() ||
      (critical && (!confirmedCritical || !password))
    );
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      submitting.current ||
      !reviewed ||
      preview.isError ||
      confirmationBlocked()
    ) {
      return;
    }
    const { target } = reviewed;
    const proof = critical ? { password, mfaCode } : undefined;
    const reason = justification.trim();
    submitting.current = true;
    setPending(true);
    setOperationError(undefined);
    setCompleted(undefined);
    try {
      if ("revision" in target) {
        const revision = await rollbackSecurityConfig(target.revision.id, {
          expectedVersion: target.expectedVersion,
          justification: reason,
          confirmedCritical,
          ...proof,
        });
        setCompleted({ kind: "restoration", version: revision.version });
      } else {
        const revision = await publishSecurityConfig(
          target.values,
          target.expectedVersion,
          reason,
          confirmedCritical,
          proof,
        );
        setCompleted({ kind: "publication", version: revision.version });
        setDraft(null);
      }
      setJustification("");
      preview.reset();
      await client.invalidateQueries({ queryKey: ["admin-security-config"] });
    } catch (error) {
      setOperationError(error);
    } finally {
      clearConfirmation();
      submitting.current = false;
      setPending(false);
    }
  }

  function confirmationErrorKey() {
    if (preview.isError || operationError !== undefined) {
      return apiErrorKey(preview.error ?? operationError, "securityConfig");
    }
    if (stale || (view === "configuration" && draftStale)) {
      return "securityConfig.versionConflict";
    }
    return undefined;
  }

  const errorKey = confirmationErrorKey();

  const confirmation = (
    <form
      onSubmit={(event) => void submit(event)}
      className="min-w-0 rounded-[2rem] border border-slate-800 bg-slate-900/90 p-4 has-[fieldset:focus-visible]:outline-2 has-[fieldset:focus-visible]:outline-offset-2 has-[fieldset:focus-visible]:outline-sky-400 sm:p-6"
    >
      <h2
        id={confirmationTitleId}
        className="mb-5 text-xl font-semibold text-white"
      >
        {t("securityConfig.stepUp")}
      </h2>
      <fieldset
        ref={confirmationPanel}
        tabIndex={-1}
        disabled={pending}
        aria-busy={pending}
        aria-labelledby={confirmationTitleId}
        className="min-w-0 space-y-5 focus-visible:outline-none"
      >
        {reviewed && !stale && (
          <>
            <p className="text-sm font-medium text-slate-300">
              {t("securityConfig.confirmAgainstVersion", {
                version: reviewed.target.expectedVersion,
              })}
              {"revision" in reviewed.target &&
                " · " +
                  t("securityConfig.restoreTarget", {
                    version: reviewed.target.revision.version,
                  })}
            </p>
            <ConfigurationPreview preview={reviewed.details} />
          </>
        )}
        <label className="block space-y-2">
          <span className="block text-sm font-medium text-slate-200">
            {t("securityConfig.justification")}
          </span>
          <textarea
            value={justification}
            onChange={(event) => {
              setJustification(event.target.value);
              clearConfirmation();
            }}
            className={confirmationInputClass}
            rows={3}
          />
        </label>
        {reviewed && !stale && critical && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block min-w-0 space-y-2">
                <span className="block text-sm font-medium text-slate-200">
                  {t("securityConfig.password")}
                </span>
                <input
                  className={confirmationInputClass}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <label className="block min-w-0 space-y-2">
                <span className="block text-sm font-medium text-slate-200">
                  {t("securityConfig.mfaCode")}
                </span>
                <input
                  className={confirmationInputClass}
                  type="password"
                  autoComplete="one-time-code"
                  value={mfaCode}
                  onChange={(event) => setMfaCode(event.target.value)}
                />
              </label>
            </div>
            <label className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 text-sm leading-6 text-amber-100">
              <input
                className="mt-1 size-4 shrink-0 accent-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                type="checkbox"
                checked={confirmedCritical}
                onChange={(event) => setConfirmedCritical(event.target.checked)}
              />
              <span>{t("securityConfig.confirmCritical")}</span>
            </label>
          </div>
        )}
        {view === "configuration" && (
          <div className="flex flex-col flex-wrap gap-2 sm:flex-row">
            <button
              type="button"
              className={secondaryActionClass}
              disabled={!changed && !draftStale}
              onClick={() => {
                setDraft(null);
                invalidatePreview();
              }}
            >
              {t("securityConfig.reset")}
            </button>
            <button
              type="button"
              className={secondaryActionClass}
              disabled={
                !effectiveDraft || !changed || draftStale || preview.isPending
              }
              onClick={() => {
                if (effectiveDraft) {
                  requestPreview({
                    values: effectiveDraft,
                    expectedVersion: draft?.version ?? version,
                  });
                }
              }}
            >
              {t("securityConfig.preview")}
            </button>
            {draftStale && (
              <button
                type="button"
                className={secondaryActionClass}
                disabled={config.isFetching || preview.isPending}
                onClick={previewDraftAgainstLatest}
              >
                {t("securityConfig.previewAgainstLatest")}
              </button>
            )}
          </div>
        )}
        {(view === "configuration" || reviewed) && (
          <button
            type="submit"
            disabled={confirmationBlocked()}
            className="min-h-11 w-full rounded-xl bg-sky-500 px-5 py-2.5 font-semibold text-slate-950 transition enabled:hover:bg-sky-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-300 sm:w-auto"
          >
            {t(
              view === "configuration"
                ? "securityConfig.publish"
                : "securityConfig.applyRestoration",
            )}
          </button>
        )}
      </fieldset>
      {errorKey && (
        <p
          role="alert"
          className="mt-3 rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-sm leading-6 text-rose-200"
        >
          {errorMessage(t, errorKey)}
        </p>
      )}
      {(errorKey === "securityConfig.versionConflict" ||
        errorKey === "securityConfig.error") && (
        <button
          type="button"
          className={`mt-3 ${secondaryActionClass}`}
          disabled={pending || config.isFetching}
          onClick={() => {
            invalidatePreview();
            void client.invalidateQueries({
              queryKey: ["admin-security-config"],
            });
          }}
        >
          {t("securityConfig.refreshRevision")}
        </button>
      )}
      {(pending || preview.isPending) && (
        <output className="mt-3 block rounded-xl border border-sky-500/30 bg-sky-950/30 p-3 text-sm text-sky-100">
          {t(
            pending
              ? "securityConfig.applying"
              : "securityConfig.previewPending",
          )}
        </output>
      )}
      {completed && !pending && (
        <output className="mt-3 block rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-3 text-sm text-emerald-100">
          {t(`securityConfig.completed.${completed.kind}`, {
            version: completed.version,
          })}
        </output>
      )}
    </form>
  );

  return (
    <section className="mt-7 space-y-5">
      <nav
        className="flex flex-wrap gap-2"
        aria-label={t("securityConfig.navigation")}
      >
        {(["configuration", "history", "audit"] as const).map((item) => (
          <button
            key={item}
            type="button"
            disabled={pending}
            aria-current={view === item ? "page" : undefined}
            onClick={() => {
              if (!submitting.current && view !== item) {
                setView(item);
                invalidatePreview();
              }
            }}
            className={`rounded-xl px-4 py-2 text-sm font-semibold ${
              view === item
                ? "bg-sky-500 text-white"
                : "border border-slate-700 text-slate-300"
            }`}
          >
            {t(`securityConfig.tabs.${item}`)}
          </button>
        ))}
      </nav>

      {view === "configuration" && (
        <ConfigurationEditor
          catalog={config.data?.catalog ?? []}
          draft={effectiveDraft}
          disabled={pending}
          onChange={(key, value) => {
            invalidatePreview();
            setDraft((current) => ({
              values: setPolicyValue(
                current?.values ?? effectiveDraft ?? {},
                key,
                value,
              ),
              base: current?.base ?? config.data?.effective ?? {},
              version: current?.version ?? version,
            }));
          }}
          confirmation={confirmation}
        />
      )}

      {view === "history" && (
        <>
          <History
            revisions={config.data?.revisions ?? []}
            currentVersion={version}
            pending={pending || preview.isPending}
            onRollback={(revision) =>
              requestPreview({ revision, expectedVersion: version })
            }
          />
          {confirmation}
        </>
      )}

      {view === "audit" && <Audit events={events.data ?? []} />}
    </section>
  );
}

function ConfigurationEditor({
  catalog,
  draft,
  onChange,
  disabled,
  confirmation,
}: Readonly<{
  catalog: SecurityConfigCenter["catalog"];
  draft: Draft | null;
  onChange: (key: string, value: unknown) => void;
  disabled: boolean;
  confirmation: ReactNode;
}>) {
  const { t } = useTranslation();

  return (
    <div className="space-y-5">
      <header className="rounded-[2rem] border border-slate-800 bg-slate-900/90 p-6">
        <h2 className="text-xl font-semibold text-white">
          {t("securityConfig.title")}
        </h2>
        <p className="mt-2 text-sm text-slate-400">
          {t("securityConfig.description")}
        </p>
      </header>
      {CATEGORY_ORDER.map((category) => {
        const entries = catalog.filter((item) => item.category === category);
        return entries.length > 0 ? (
          <fieldset
            key={category}
            disabled={disabled}
            className="rounded-[2rem] border border-slate-800 bg-slate-900/90 p-6"
          >
            <legend className="px-2 text-lg font-semibold text-white">
              {t(`securityConfig.categories.${category}`, {
                defaultValue: category,
              })}
            </legend>
            <div className="mt-2 grid gap-4 lg:grid-cols-2">
              {entries.map((entry) => (
                <ConfigField
                  key={entry.key}
                  entry={entry}
                  value={getValue(draft, entry.key)}
                  onChange={(value) => onChange(entry.key, value)}
                />
              ))}
            </div>
          </fieldset>
        ) : null;
      })}
      {confirmation}
    </div>
  );
}

function ConfigurationPreview({ preview }: Readonly<{ preview: Preview }>) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
      <p className="font-semibold">
        {t("securityConfig.previewSummary", {
          count: preview.changedKeys.length,
          impact: t(`securityConfig.impact.${preview.impact}`, {
            defaultValue: preview.impact,
          }),
        })}
      </p>
      <ul className="mt-2 space-y-1">
        {preview.changes.map((change) => (
          <li key={change.key}>
            {t(`securityConfig.fields.${change.key}`, {
              defaultValue: change.key,
            })}{" "}
            <code>{formatValue(change.before)}</code> →{" "}
            <code>{formatValue(change.after)}</code>
          </li>
        ))}
      </ul>
      {preview.warnings.map((warning) => (
        <p key={warning} className="mt-2">
          {PREVIEW_WARNING_KEYS[warning]
            ? t(PREVIEW_WARNING_KEYS[warning])
            : warning}
        </p>
      ))}
    </div>
  );
}

function ConfigField({
  entry,
  value,
  onChange,
}: Readonly<{
  entry: CatalogEntry;
  value: unknown;
  onChange: (value: unknown) => void;
}>) {
  const { t, i18n } = useTranslation();
  const id = `security-${entry.key.replaceAll(".", "-")}`;
  const disabled = !entry.availability.available || entry.availability.readOnly;
  const label = t(`securityConfig.fields.${entry.key}`, {
    defaultValue: entry.key,
  });

  function formatRecommendedValue(recommended: unknown): string {
    if (typeof recommended === "boolean") {
      return t(
        recommended
          ? "securityConfig.booleanValue.enabled"
          : "securityConfig.booleanValue.disabled",
      );
    }
    if (typeof recommended === "string") {
      return t(`securityConfig.choices.${recommended}`, {
        defaultValue: recommended,
      });
    }
    if (Array.isArray(recommended)) {
      return recommended.map(formatRecommendedValue).join(", ") || "—";
    }
    if (typeof recommended === "number") {
      return recommended.toLocaleString(i18n.language);
    }
    return formatValue(recommended);
  }

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <label htmlFor={id} className="font-semibold text-slate-100">
            {label}
          </label>
          <p className="mt-1 text-xs text-slate-400">
            {entry.key === "authentication.recentAuthenticationMinutes"
              ? t("securityConfig.recentAuthenticationDescription")
              : t("securityConfig.fieldDescription", { label })}
          </p>
        </div>
        <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase text-slate-400">
          {t(`securityConfig.impact.${entry.impact}`, {
            defaultValue: entry.impact,
          })}
        </span>
      </div>

      <div className="mt-3">
        {entry.control === "switch" ? (
          <input
            id={id}
            type="checkbox"
            role="switch"
            checked={value === true}
            disabled={disabled}
            onChange={(event) => onChange(event.target.checked)}
            className="h-5 w-10 accent-sky-500"
          />
        ) : null}
        {entry.control === "select" ? (
          <select
            id={id}
            value={formatValue(value ?? "")}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-white"
          >
            {entry.constraints?.choices?.map((choice) => (
              <option key={choice} value={choice}>
                {t(`securityConfig.choices.${choice}`, {
                  defaultValue: choice,
                })}
              </option>
            ))}
          </select>
        ) : null}
        {entry.control === "multi-select" ? (
          <div className="flex flex-wrap gap-3">
            {entry.constraints?.choices?.map((choice) => {
              const values = Array.isArray(value) ? value : [];
              return (
                <label key={choice} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={values.includes(choice)}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...values, choice]
                          : values.filter((item) => item !== choice),
                      )
                    }
                  />
                  {t(`securityConfig.choices.${choice}`, {
                    defaultValue: choice,
                  })}
                </label>
              );
            })}
          </div>
        ) : null}
        {entry.control === "number" || entry.control === "slider-number" ? (
          <div className="flex items-center gap-3">
            {entry.control === "slider-number" ? (
              <input
                aria-label={t("securityConfig.sliderLabel", { label })}
                type="range"
                min={entry.constraints?.min}
                max={entry.constraints?.max}
                step={entry.constraints?.step}
                value={Number(value ?? entry.constraints?.min ?? 0)}
                disabled={disabled}
                onChange={(event) => onChange(Number(event.target.value))}
                className="min-w-0 flex-1 accent-sky-500"
              />
            ) : null}
            <input
              id={id}
              type="number"
              min={entry.constraints?.min}
              max={entry.constraints?.max}
              step={entry.constraints?.step}
              value={Number(value ?? 0)}
              disabled={disabled}
              onChange={(event) => onChange(Number(event.target.value))}
              className="w-28 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-white"
            />
            <span className="text-xs text-slate-400">
              {entry.constraints?.unit
                ? t(`securityConfig.units.${entry.constraints.unit}`, {
                    defaultValue: entry.constraints.unit,
                  })
                : null}
            </span>
          </div>
        ) : null}
      </div>

      <p className="mt-2 text-xs text-slate-500">
        {t("securityConfig.recommended")} :{" "}
        {formatRecommendedValue(entry.recommendedValue)}
      </p>
      {disabled ? (
        <p className="mt-2 text-xs text-amber-300">
          {t("securityConfig.readOnly")}
        </p>
      ) : null}
    </div>
  );
}

function History({
  revisions,
  currentVersion,
  pending,
  onRollback,
}: Readonly<{
  revisions: SecurityConfigCenter["revisions"];
  currentVersion: number;
  pending: boolean;
  onRollback: (revision: SecurityConfigCenter["revisions"][number]) => void;
}>) {
  const { t, i18n } = useTranslation();
  return (
    <article className="rounded-[2rem] border border-slate-800 bg-slate-900/90 p-6">
      <h2 className="text-xl font-semibold text-white">
        {t("securityConfig.historyTitle")}
      </h2>
      <div className="mt-4 divide-y divide-slate-800">
        {revisions.map((revision) => (
          <div
            key={revision.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
          >
            <div>
              <p className="font-semibold text-slate-200">
                {t("securityConfig.revision", {
                  version: revision.version,
                })}{" "}
                ·{" "}
                {t(`securityConfig.revisionStatus.${revision.status}`, {
                  defaultValue: revision.status,
                })}
              </p>
              <p className="text-xs text-slate-500">
                {revision.created_by} ·{" "}
                {new Date(revision.created_at).toLocaleString(i18n.language)}
              </p>
              <p>
                {revision.justification ??
                  t("securityConfig.notRecorded", {
                    defaultValue: "Not recorded",
                  })}{" "}
                ·{" "}
                {revision.origin
                  ? t(`securityConfig.revisionOrigin.${revision.origin}`, {
                      defaultValue: revision.origin,
                    })
                  : t("securityConfig.notRecorded")}
              </p>
              {revision.changes?.map((change) => (
                <p key={change.key}>
                  {t(`securityConfig.fields.${change.key}`, {
                    defaultValue: change.key,
                  })}
                  : {JSON.stringify(change.before)} →{" "}
                  {JSON.stringify(change.after)}
                </p>
              ))}
            </div>
            {revision.version !== currentVersion ? (
              <button
                type="button"
                disabled={pending}
                onClick={() => onRollback(revision)}
                className={secondaryActionClass}
              >
                {t("securityConfig.restore")}
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </article>
  );
}

function Audit({
  events,
}: Readonly<{
  events: Awaited<ReturnType<typeof listAdminSecurityEvents>>;
}>) {
  const { t, i18n } = useTranslation();
  return (
    <article className="rounded-[2rem] border border-slate-800 bg-slate-900/90 p-6">
      <h2 className="text-xl font-semibold text-white">
        {t("securityConfig.auditTitle")}
      </h2>
      <div className="mt-4 max-h-[38rem] divide-y divide-slate-800 overflow-auto">
        {events.map((event) => (
          <div key={event.id} className="py-3 text-sm">
            <div className="flex justify-between gap-3">
              <span className="font-mono text-slate-200">{event.type}</span>
              <span
                className={
                  event.result === "success"
                    ? "text-emerald-300"
                    : "text-rose-300"
                }
              >
                {t(`securityConfig.eventResult.${event.result}`, {
                  defaultValue: event.result,
                })}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {event.actor_type} ·{" "}
              {new Date(event.occurred_at).toLocaleString(i18n.language)}
            </p>
          </div>
        ))}
      </div>
    </article>
  );
}

function currentVersion(config: SecurityConfigCenter | undefined): number {
  return config?.effectiveRevision.version ?? 0;
}

function getValue(source: Draft | null, key: string): unknown {
  return key.split(".").reduce<unknown>((value, segment) => {
    if (!value || typeof value !== "object") {
      return undefined;
    }
    return (value as Draft)[segment];
  }, source);
}

function setValue(source: Draft, key: string, value: unknown): Draft {
  const result = structuredClone(source);
  const segments = key.split(".");
  let target = result;
  for (const segment of segments.slice(0, -1)) {
    const next = target[segment];
    if (!next || typeof next !== "object") {
      target[segment] = {};
    }
    target = target[segment] as Draft;
  }
  const last = segments.at(-1);
  if (last) {
    target[last] = value;
  }
  return result;
}

function setPolicyValue(source: Draft, key: string, value: unknown): Draft {
  let result = setValue(source, key, value);
  if (
    key === "passwords.standardMinLength" ||
    key === "passwords.standardMinimumStrength"
  ) {
    result = setValue(result, "passwords.standardLevel", "custom");
  }
  if (
    key === "passwords.privilegedMinLength" ||
    key === "passwords.privilegedMinimumStrength"
  ) {
    result = setValue(result, "passwords.privilegedLevel", "custom");
  }
  if (
    (key === "passwords.standardLevel" ||
      key === "passwords.privilegedLevel") &&
    typeof value === "string" &&
    value !== "custom"
  ) {
    const presets = {
      standard: { length: 12, strength: "weak" },
      elevated: { length: 15, strength: "acceptable" },
      critical: { length: 20, strength: "strong" },
    } as const;
    const preset = presets[value as keyof typeof presets];
    if (preset) {
      const privileged = key === "passwords.privilegedLevel";
      result = setValue(
        result,
        privileged
          ? "passwords.privilegedMinLength"
          : "passwords.standardMinLength",
        preset.length,
      );
      result = setValue(
        result,
        privileged
          ? "passwords.privilegedMinimumStrength"
          : "passwords.standardMinimumStrength",
        preset.strength,
      );
    }
  }
  return result;
}

export function formatValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(formatValue).join(", ") || "—";
  }
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "object") {
    return JSON.stringify(value) ?? "—";
  }
  if (typeof value === "string") {
    return value;
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "symbol"
  ) {
    return String(value);
  }
  return "—";
}
