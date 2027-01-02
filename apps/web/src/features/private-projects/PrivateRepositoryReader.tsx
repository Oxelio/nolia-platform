import {
  type ContextReference,
  type ReadQuery,
  type RepositoryRead,
  type TreeItem,
} from "@nolia/project-workspaces";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import RepositoryDocument, { Raster, type Read } from "./RepositoryDocument";

interface View {
  reference: ContextReference;
  kind: "tree" | "file" | "history" | "resolve";
  page: number;
}
class ProjectReadFailure extends Error {
  readonly status: number;
  constructor(status: number) {
    super("project.read");
    this.status = status;
  }
  get authorityLost() {
    return [401, 403, 404, 412].includes(this.status);
  }
}
export default function PrivateRepositoryReader({
  project,
  sessionView,
}: {
  project: string;
  sessionView: string;
}) {
  const { i18n } = useTranslation();
  const fr = i18n.language.startsWith("fr");
  const word = (a: string, b: string) => (fr ? a : b);
  const [view, setView] = useState<View | null>(null);
  const [result, setResult] = useState<RepositoryRead | null>(null);
  const [entry, setEntry] = useState<ContextReference | null>(null);
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [referenceInput, setReferenceInput] = useState("");
  const read = useCallback<Read>(
    async (query, signal) => {
      const response = await fetch("/v1/me/projects/" + project + "/read", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
        headers: {
          "Content-Type": "application/json",
          "x-nolia-session-view": sessionView,
        },
        body: JSON.stringify(query),
      });
      if (!response.ok) {
        throw new ProjectReadFailure(response.status);
      }
      return ((await response.json()) as { data: RepositoryRead }).data;
    },
    [project, sessionView],
  );
  const assetRead = useCallback<Read>(
    (query, signal) =>
      read(query, signal).catch((error) => {
        if (
          !signal.aborted &&
          error instanceof ProjectReadFailure &&
          error.authorityLost
        ) {
          setResult(null);
          setFailure(true);
        }
        throw error;
      }),
    [read],
  );
  function navigate(reference: ContextReference, kind: View["kind"], page = 1) {
    setResult(null);
    setFailure(false);
    setView({ reference, kind, page });
  }
  useEffect(() => {
    if (view) {
      return;
    }
    const controller = new AbortController();
    void read({ kind: "open" }, controller.signal).then(
      (r) => {
        if (controller.signal.aborted || r.kind !== "open") {
          return;
        }
        setEntry(r.reference);
        setView({ reference: r.reference, kind: "tree", page: 1 });
      },
      () => {
        if (!controller.signal.aborted) {
          setFailure(true);
        }
      },
    );
    return () => controller.abort();
  }, [read, view, attempt]);
  useEffect(() => {
    if (!view) {
      return;
    }
    const abort = new AbortController();
    const { repository, commit, path } = view.reference;
    const query: ReadQuery =
      view.kind === "file" || view.kind === "resolve"
        ? { kind: view.kind, repository, commit, path }
        : { kind: view.kind, repository, commit, path, page: view.page };
    void read(query, abort.signal).then(
      (r) => {
        if (!abort.signal.aborted) {
          setResult(r);
        }
      },
      () => {
        if (!abort.signal.aborted) {
          setResult(null);
          setFailure(true);
        }
      },
    );
    return () => abort.abort();
  }, [read, view]);
  // Browser history cache can restore the page after the authority has changed.
  useEffect(() => {
    const invalidate = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setResult(null);
        setEntry(null);
        setView(null);
        setFailure(false);
        setAttempt((n) => n + 1);
      }
    };
    window.addEventListener("pageshow", invalidate);
    return () => window.removeEventListener("pageshow", invalidate);
  }, []);
  const ref = view?.reference;
  const open = (path: string, kind: View["kind"] = "resolve") => {
    if (ref) {
      navigate({ ...ref, path }, kind);
    }
  };
  const item = (item: TreeItem) => {
    const path = [ref?.path, item.name].filter(Boolean).join("/");
    return (
      <li key={item.name}>
        <button
          type="button"
          disabled={item.kind === "unsupported"}
          onClick={() =>
            open(path, item.kind === "directory" ? "tree" : "file")
          }
        >
          {item.name}
          {item.kind === "directory" ? "/" : ""}
        </button>
      </li>
    );
  };
  return (
    <section
      className="space-y-3"
      aria-label={word("Dépôt privé", "Private repository")}
    >
      <h3>{word("Dépôt et documentation", "Repository and documentation")}</h3>
      <button
        type="button"
        onClick={() => {
          setResult(null);
          setView(null);
          setEntry(null);
          setFailure(false);
          setAttempt((n) => n + 1);
        }}
      >
        {word("Dernier commit", "Latest commit")}
      </button>
      {failure && (
        <p role="status">
          {word(
            "Accès retiré ou dépôt indisponible.",
            "Access withdrawn or repository unavailable.",
          )}
        </p>
      )}
      {ref && (
        <>
          <p>
            {word("Révision", "Revision")}: <code>{ref.commit}</code> ·{" "}
            <code>{ref.path || "/"}</code>
          </p>
          <button type="button" onClick={() => open("", "tree")}>
            {word("Arbre du dépôt", "Repository tree")}
          </button>{" "}
          <button type="button" onClick={() => open("docs", "tree")}>
            docs/
          </button>{" "}
          <button type="button" onClick={() => open("docs/README.md")}>
            {word("Documentation", "Documentation")}
          </button>{" "}
          <button
            type="button"
            onClick={() => entry && navigate(entry, "history")}
          >
            {word("Historique", "History")}
          </button>{" "}
          {ref.path && (
            <button type="button" onClick={() => open(ref.path, "tree")}>
              {word("Ouvrir comme dossier", "Open as folder")}
            </button>
          )}{" "}
          {ref.path && (
            <button
              type="button"
              onClick={() =>
                open(ref.path.split("/").slice(0, -1).join("/"), "tree")
              }
            >
              {word("Dossier parent", "Parent folder")}
            </button>
          )}
          <details>
            <summary>{word("Référence stable", "Stable reference")}</summary>
            <textarea
              readOnly
              value={JSON.stringify(ref)}
              aria-label={word("Référence actuelle", "Current reference")}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                try {
                  const value = JSON.parse(referenceInput) as ContextReference;
                  if (
                    value.project !== project ||
                    value.repository !== ref.repository ||
                    typeof value.commit !== "string" ||
                    typeof value.path !== "string"
                  ) {
                    throw Error();
                  }
                  navigate(value, "resolve");
                } catch {
                  setFailure(true);
                  setResult(null);
                }
              }}
            >
              <label>
                {word("Ouvrir une référence", "Open reference")}
                <textarea
                  value={referenceInput}
                  onChange={(e) => setReferenceInput(e.target.value)}
                  maxLength={2048}
                />
              </label>
              <button type="submit">{word("Ouvrir", "Open")}</button>
            </form>
          </details>
          {!result && !failure && (
            <p role="status">{word("Lecture en cours", "Reading")}</p>
          )}
          {result?.kind === "tree" && <ul>{result.entries.map(item)}</ul>}
          {result?.kind === "history" && (
            <ul>
              {result.commits.map((c) => (
                <li key={c.commit}>
                  <button
                    type="button"
                    onClick={() =>
                      navigate({ ...ref, commit: c.commit, path: "" }, "tree")
                    }
                  >
                    <code>{c.commit.slice(0, 12)}</code> {c.message}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {(result?.kind === "tree" || result?.kind === "history") && view && (
            <>
              {view.page > 1 && (
                <button
                  type="button"
                  onClick={() => navigate(ref, result.kind, view.page - 1)}
                >
                  {word("Page précédente", "Previous page")}
                </button>
              )}
              {result.next !== null && (
                <button
                  type="button"
                  onClick={() => navigate(ref, result.kind, result.next ?? 1)}
                >
                  {word("Page suivante", "Next page")}
                </button>
              )}
            </>
          )}
          {result?.kind === "text" &&
            (ref.path.toLowerCase().endsWith(".md") ? (
              <RepositoryDocument
                key={ref.commit + ":" + ref.path}
                reference={ref}
                source={result.text}
                read={assetRead}
                open={(path) => open(path)}
              />
            ) : (
              <pre className="whitespace-pre-wrap break-words">
                {result.text}
              </pre>
            ))}
          {result?.kind === "image" && (
            <Raster
              key={ref.commit + ":" + ref.path}
              value={result}
              alt={ref.path}
            />
          )}
          {result &&
            ["missing", "oversized", "unsupported", "incomplete"].includes(
              result.kind,
            ) && (
              <p role="status">
                {
                  (
                    {
                      missing: word(
                        "Contenu indisponible",
                        "Content unavailable",
                      ),
                      oversized: word(
                        "Contenu trop volumineux",
                        "Content too large",
                      ),
                      unsupported: word(
                        "Format non pris en charge",
                        "Unsupported format",
                      ),
                      incomplete: word(
                        "Limite de lecture atteinte",
                        "Read limit reached",
                      ),
                    } as Record<string, string>
                  )[result.kind]
                }
              </p>
            )}
        </>
      )}
    </section>
  );
}
