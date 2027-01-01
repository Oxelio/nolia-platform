import type {
  ProjectCommand,
  ProjectDetail,
  ProjectIdentityState,
  ProjectSummary,
} from "@nolia/project-workspaces";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
type Props = Readonly<{ sessionView: string; subject: string }>;
export default function PrivateProjectsPage({ sessionView, subject }: Props) {
  const { i18n } = useTranslation();
  const fr = i18n.language.startsWith("fr");
  const word = (a: string, b: string) => (fr ? a : b);
  const [rows, setRows] = useState<ProjectSummary[]>([]),
    [detail, setDetail] = useState<ProjectDetail | null>(null),
    [id, setId] = useState(""),
    [name, setName] = useState(""),
    [purpose, setPurpose] = useState(""),
    [member, setMember] = useState(""),
    [confirm, setConfirm] = useState(""),
    [identity, setIdentity] = useState<ProjectIdentityState>("pending"),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, refresh] = useState(0);
  const key = useRef(""),
    active = useRef<AbortController | null>(null);
  const api = useCallback(
    async function api<T>(
      url: string,
      signal: AbortSignal,
      body?: object,
    ): Promise<T> {
      const r = await fetch("/v1/me/projects" + url, {
        method: body ? "POST" : "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          "x-nolia-session-view": sessionView,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        signal,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!r.ok) {
        throw new Error(String(r.status));
      }
      return ((await r.json()) as { data: T }).data;
    },
    [sessionView],
  );
  useEffect(() => {
    const ac = new AbortController();
    active.current = ac;
    async function load() {
      try {
        const state = await api<ProjectIdentityState>("/identity", ac.signal);
        const list =
          state === "available"
            ? await api<ProjectSummary[]>("/", ac.signal)
            : [];
        const d =
          state === "available" && id
            ? await api<ProjectDetail>("/" + id, ac.signal)
            : null;
        if (!ac.signal.aborted) {
          setIdentity(state);
          setRows(list);
          setDetail(d);
          setNotice("");
        }
      } catch {
        if (!ac.signal.aborted) {
          setIdentity("unavailable");
          setRows([]);
          setDetail(null);
          setNotice("unavailable");
        }
      }
    }
    void load();
    return () => {
      ac.abort();
    };
    // api uses only the authenticated view; switch account or project retires all pending responses.
  }, [api, id, revision]);
  async function mutate(fn: (signal: AbortSignal) => Promise<void>) {
    const ac = active.current;
    if (!ac || ac.signal.aborted || busy) {
      return;
    }
    setBusy(true);
    try {
      await fn(ac.signal);
      if (!ac.signal.aborted) {
        setNotice("");
        refresh((n) => n + 1);
      }
    } catch {
      if (!ac.signal.aborted) {
        setNotice("unavailable");
      }
    } finally {
      if (!ac.signal.aborted) {
        setBusy(false);
      }
    }
  }
  const change = (command: ProjectCommand) =>
    mutate(async (signal) => {
      await api<null>("/" + id + "/changes", signal, command);
      setConfirm("");
      setMember("");
    });
  const status = (s: string) =>
    ({
      pending: word("En préparation", "Pending"),
      available: word("Disponible", "Available"),
      unavailable: word("Indisponible", "Unavailable"),
      removing: word("Suppression en cours", "Removal pending"),
      active: word("Actif", "Active"),
    })[s] ?? s;
  return (
    <section className="space-y-4">
      <h1>{word("Mes projets privés", "My private projects")}</h1>
      <p>
        {word("Mon identifiant de membre : ", "My membership identifier: ")}
        <code>{subject}</code>
      </p>
      <p role="status">
        {word("Accès à mes projets : ", "Private project access: ")}
        {status(identity)}
      </p>
      <button onClick={() => refresh((n) => n + 1)}>
        {word("Actualiser", "Refresh")}
      </button>
      {notice && (
        <p role="status">
          {word(
            "Projet indisponible ou accès retiré. Réessayez sans changer de compte.",
            "Project unavailable or access withdrawn. Retry using the same account.",
          )}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void mutate(async (signal) => {
            key.current ||= crypto.randomUUID();
            const p = await api<ProjectSummary>("/", signal, {
              key: key.current,
              name,
              purpose,
            });
            key.current = "";
            setName("");
            setPurpose("");
            setId(p.id);
          });
        }}
      >
        <label>
          {word("Nom du projet", "Project name")}{" "}
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => {
              key.current = "";
              setName(e.target.value);
            }}
          />
        </label>
        <label>
          {word("Objectif (facultatif)", "Purpose (optional)")}{" "}
          <input
            maxLength={500}
            value={purpose}
            onChange={(e) => {
              key.current = "";
              setPurpose(e.target.value);
            }}
          />
        </label>
        <button disabled={busy || identity !== "available"}>
          {word("Créer un projet privé", "Create private project")}
        </button>
      </form>
      <ul>
        {rows.map((p) => (
          <li key={p.id}>
            <button
              onClick={() => {
                setDetail(null);
                setId(p.id);
                setConfirm("");
              }}
            >
              {p.name}
            </button>{" "}
            · {status(p.state)}
          </li>
        ))}
      </ul>
      {detail?.id === id && detail && (
        <article>
          <h2>{detail.name}</h2>
          <p>{detail.purpose}</p>
          <p>{status(detail.state)}</p>
          {detail.offeredToMe && (
            <button
              disabled={busy}
              onClick={() => void change({ kind: "accept-transfer" })}
            >
              {word("Accepter la propriété", "Accept ownership")}
            </button>
          )}
          {detail.owner && (
            <>
              <h3>{word("Membres", "Members")}</h3>
              <ul>
                {detail.members.map((m) => (
                  <li key={m.subject}>
                    <code>{m.subject}</code> · {status(m.state)}
                    {m.subject !== subject && (
                      <>
                        <button
                          disabled={busy}
                          onClick={() =>
                            void change({
                              kind: "withdraw",
                              subject: m.subject,
                            })
                          }
                        >
                          {word("Retirer l’accès", "Withdraw access")}
                        </button>
                        <button
                          disabled={busy || m.state !== "active"}
                          onClick={() =>
                            void change({
                              kind: "offer-transfer",
                              subject: m.subject,
                            })
                          }
                        >
                          {word(
                            "Proposer le transfert",
                            "Offer ownership transfer",
                          )}
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void change({ kind: "grant", subject: member });
                }}
              >
                <label>
                  {word(
                    "Identifiant Nolia du membre",
                    "Member's Nolia identifier",
                  )}{" "}
                  <input
                    required
                    value={member}
                    onChange={(e) => setMember(e.target.value)}
                  />
                </label>
                <button disabled={busy}>
                  {word("Accorder la lecture", "Grant read access")}
                </button>
              </form>
              <details>
                <summary>
                  {word(
                    "Supprimer le projet et son historique Git",
                    "Remove project and its Git history",
                  )}
                </summary>
                <p>
                  {word(
                    "Opération définitive. Recopiez cet identifiant : ",
                    "Permanent operation. Enter this identifier: ",
                  )}
                  <code>{id}</code>
                </p>
                <input
                  aria-label={word(
                    "Confirmation de suppression",
                    "Removal confirmation",
                  )}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
                <button
                  disabled={busy || confirm !== id}
                  onClick={() =>
                    void change({ kind: "remove", confirmation: confirm })
                  }
                >
                  {word(
                    "Confirmer la suppression",
                    "Confirm permanent removal",
                  )}
                </button>
              </details>
            </>
          )}
        </article>
      )}
    </section>
  );
}
