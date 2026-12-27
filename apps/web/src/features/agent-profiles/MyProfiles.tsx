import {
  blankDefinition,
  compatibility,
  type Definition,
  type PersonalProfile,
} from "@nolia/agent-profiles";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import {
  type CatalogueHandoff,
  type CatalogueLease,
} from "../profile-presentation/personal";
import { localVariant, starters } from "../profile-presentation/starters";
import * as api from "./client";
import { ProfileForm } from "./ProfileForm";
interface Props {
  owner: string;
  sessionKey: string;
  sessionView: string;
  retire(owner: string, view: string): void;
  handoff: CatalogueHandoff;
  open(catalogue: CatalogueLease | null): void;
  materialChange(id: string): void;
}
const style =
  "mr-2 my-1 rounded border border-slate-600 px-3 py-1 hover:bg-slate-800";
function failureLabel(code?: string) {
  switch (code) {
    case "agent-profiles.conflict":
      return "conflict";
    case "agent-profiles.invalid":
      return "invalid";
    default:
      return "failure";
  }
}
function ActionButton({
  label,
  disabled,
  onClick,
}: Readonly<{ label: string; disabled: boolean; onClick: () => void }>) {
  return (
    <button
      type="button"
      className={style}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
}
type EditorDraft = { p: PersonalProfile | null; d: Definition } | null;

/** Scoped by the shell to this route entry and confirmed session. During identity
 * uncertainty only the unsaved draft remains in memory, not a mounted CRUD client. */
export default function MyProfiles({
  identityNotice = null,
  ...props
}: Readonly<Props & { identityNotice?: ReactElement | null }>) {
  const [editor, setEditor] = useState<EditorDraft>(null);
  return (
    identityNotice ?? (
      <ManagementControls {...props} editor={editor} setEditor={setEditor} />
    )
  );
}

function ManagementControls({
  owner,
  sessionKey,
  sessionView,
  retire,
  handoff,
  open,
  materialChange,
  editor,
  setEditor,
}: Readonly<
  Props & { editor: EditorDraft; setEditor: (value: EditorDraft) => void }
>) {
  const { t } = useTranslation();
  const f = (k: string) => t("profiles." + k);
  const [rows, setRows] = useState<readonly PersonalProfile[]>([]),
    [busy, setBusy] = useState(true),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [invalid, setInvalid] = useState<readonly string[]>([]);
  const [requests] = useState(() => new Set<AbortController>());
  const failure = useCallback(
    (cause: unknown) => {
      if (cause instanceof api.ManagementSessionEnded) {
        for (const request of requests) {
          request.abort();
        }
        setRows([]);
        setEditor(null);
        setLoaded(false);
        setInvalid([]);
        setNotice("");
        setError("sessionChanged");
        retire(owner, sessionView);
        return;
      }
      const error = cause instanceof api.ManagementError ? cause : null;
      setInvalid(error?.fields ?? []);
      setError(failureLabel(error?.code));
    },
    [owner, sessionView, retire, requests, setEditor],
  );
  useLayoutEffect(
    () => () => {
      for (const request of requests) {
        request.abort();
      }
      requests.clear();
    },
    [owner, sessionView, sessionKey, requests],
  );
  useEffect(() => {
    const ctrl = new AbortController();
    requests.add(ctrl);
    void api
      .list({ signal: ctrl.signal, sessionView })
      .then((result) => {
        if (!ctrl.signal.aborted) {
          setRows(result);
          setLoaded(true);
        }
      })
      .catch((cause: unknown) => {
        if (!ctrl.signal.aborted) {
          failure(cause);
        }
      })
      .finally(() => {
        requests.delete(ctrl);
        if (!ctrl.signal.aborted) {
          setBusy(false);
        }
      });
    return () => ctrl.abort();
  }, [owner, sessionKey, sessionView, requests, failure]);
  async function perform(
    task: (request: api.ManagementRequest) => Promise<void>,
  ) {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setInvalid([]);
    const ctrl = new AbortController();
    requests.add(ctrl);
    try {
      await task({ signal: ctrl.signal, sessionView });
    } catch (e) {
      if (!ctrl.signal.aborted) {
        failure(e);
      }
    } finally {
      requests.delete(ctrl);
      if (!ctrl.signal.aborted) {
        setBusy(false);
      }
    }
  }
  function replace(p: PersonalProfile, prior?: PersonalProfile) {
    setRows((old) => [...old.filter((x) => x.id !== p.id), p]);
    setEditor(null);
    setNotice("saved");
    if (prior && prior.materialRevision !== p.materialRevision) {
      materialChange(p.id);
    }
  }
  function edit(p: PersonalProfile | null, d: Definition) {
    setError("");
    setNotice("");
    setInvalid([]);
    setEditor({ p, d });
  }
  function submit() {
    if (!editor) {
      return;
    }
    const { p, d } = editor;
    void perform(async (s) => {
      const next = p ? await api.save(p, d, s) : await api.create(d, s);
      if (!s.signal.aborted) {
        replace(next, p ?? undefined);
      }
    });
  }
  function mutate(
    p: PersonalProfile,
    kind: "activate" | "archive" | "restore" | "copy",
  ) {
    void perform(async (s) => {
      const next =
        kind === "copy"
          ? await api.copyProfile(p, s)
          : await api.transition(p, kind, s);
      if (!s.signal.aborted) {
        replace(next, kind === "copy" ? undefined : p);
      }
    });
  }
  function requestCatalogue() {
    void perform(async (s) => {
      const attempt = handoff.beginRead(owner, sessionKey);
      try {
        const raw = await api.snapshot(s);
        if (!s.signal.aborted) {
          open(attempt.finish(raw));
        }
      } finally {
        attempt.cancel();
      }
    });
  }
  function reload() {
    void perform(async (s) => {
      const next = await api.list(s);
      if (!s.signal.aborted) {
        setRows(next);
        setLoaded(true);
        setEditor(null);
      }
    });
  }
  function copyStarter(p: (typeof starters)[number]) {
    const role = t("router.personas." + p.persona);
    edit(null, {
      ...blankDefinition(),
      name: role,
      persona: role,
      instructions: t("router.profileFit." + p.persona),
      activity: p.persona === "idea-analyst" ? "explore" : "plan",
      harness: p.harness,
      model: p.model,
      destination: p.destination,
      location: p.location,
      variant: p.location === "local" ? localVariant : "",
      reasoning: { kind: "fixed", value: p.effort },
      capabilities: [...p.capabilities],
    });
  }
  const noticeKey = busy ? "working" : notice;
  return (
    <section className="mx-auto max-w-4xl space-y-5 rounded-3xl bg-slate-900 p-6">
      <h2 className="text-3xl font-semibold">{f("title")}</h2>
      <p>{f("intro")}</p>
      {error && (
        <p role="alert">
          {error === "invalid"
            ? t("profiles.invalid", { fields: invalid.map(f).join(", ") })
            : f(error)}
        </p>
      )}
      <output>{noticeKey ? f(noticeKey) : ""}</output>
      <section>
        <h3>{f("starters")}</h3>
        {starters.map((p) => (
          <article key={p.id}>
            <strong>{t("router.personas." + p.persona)}</strong> · {p.harness} ·{" "}
            {p.model} · {p.effort} · {f("common")}{" "}
            <ActionButton
              label={f("copy")}
              disabled={busy}
              onClick={() => copyStarter(p)}
            />
          </article>
        ))}
      </section>
      <ActionButton
        label={f("blank")}
        disabled={busy}
        onClick={() => edit(null, blankDefinition())}
      />
      <ActionButton label={f("reload")} disabled={busy} onClick={reload} />
      {editor && (
        <form
          className="space-y-3 rounded border border-slate-600 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <h3>{f("editor")}</h3>
          {editor.p?.state === "active" && <p>{f("warnEdit")}</p>}
          <ProfileForm
            d={editor.d}
            set={(d) => setEditor({ ...editor, d })}
            invalid={invalid}
          />
          <button type="submit" className={style} disabled={busy}>
            {f("save")}
          </button>
          <ActionButton
            label={f("cancel")}
            disabled={busy}
            onClick={() => setEditor(null)}
          />
        </form>
      )}
      {loaded &&
        (["draft", "active", "archived"] as const).map((state) => (
          <section key={state}>
            <h3 className="font-semibold">{f(state)}</h3>
            {!rows.some((p) => p.state === state) && <p>{f("empty")}</p>}
            {rows
              .filter((p) => p.state === state)
              .map((p) => (
                <article
                  key={p.id}
                  className="my-2 rounded border border-slate-700 p-3"
                >
                  <strong>{p.definition.name || f("draft")}</strong> ·{" "}
                  {f("personal")} · {p.definition.harness} ·{" "}
                  {p.definition.model} · {p.definition.persona}
                  {p.state === "active" &&
                    compatibility(p.definition) !== "known" && (
                      <p>{f("compatibility")}</p>
                    )}
                  <div>
                    <ActionButton
                      label={f("copy")}
                      disabled={busy}
                      onClick={() => mutate(p, "copy")}
                    />
                    {p.state !== "archived" && (
                      <ActionButton
                        label={f("edit")}
                        disabled={busy}
                        onClick={() => edit(p, p.definition)}
                      />
                    )}
                    {p.state === "draft" && (
                      <ActionButton
                        label={f("activate")}
                        disabled={busy}
                        onClick={() => mutate(p, "activate")}
                      />
                    )}
                    {p.state === "archived" ? (
                      <ActionButton
                        label={f("restore")}
                        disabled={busy}
                        onClick={() => mutate(p, "restore")}
                      />
                    ) : (
                      <ActionButton
                        label={f("archive")}
                        disabled={busy}
                        onClick={() => mutate(p, "archive")}
                      />
                    )}
                  </div>
                </article>
              ))}
          </section>
        ))}
      <div>
        <ActionButton
          label={f("load")}
          disabled={busy}
          onClick={requestCatalogue}
        />
        <ActionButton
          label={f("only")}
          disabled={busy}
          onClick={() => open(null)}
        />
      </div>
    </section>
  );
}
