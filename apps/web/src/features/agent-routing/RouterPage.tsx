import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { AdvicePanel, buttonStyle } from "./AdvicePanel";
import { initialFacts, Interaction, readCatalogue } from "./interaction";
import type { TaskFacts } from "./routing-adapter";
import { type RoutingInputs, routingInputs } from "./routing-inputs";
import { controlStyle, TaskDetails } from "./TaskDetails";

/** Instances are mounted only for a confirmed IAM session, keyed by its lifetime. */
export default function RouterPage({
  inputs = routingInputs,
}: {
  readonly inputs?: RoutingInputs;
}) {
  const { t, i18n } = useTranslation();
  const [interaction] = useState(() => new Interaction());
  const [catalogue, setCatalogue] = useState(() => readCatalogue(inputs));
  const [draft, setDraft] = useState(""),
    [facts, setFacts] = useState(() =>
      initialFacts(i18n.language.startsWith("fr") ? "fr" : "en"),
    );
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<{ result: Interaction["result"] }>({
    result: null,
  });
  const redraw = useCallback(
    () =>
      setView({
        result: interaction.result ? { ...interaction.result } : null,
      }),
    [interaction],
  );
  const editor = useRef<HTMLTextAreaElement>(null),
    original = useRef<HTMLTextAreaElement>(null),
    result = useRef<HTMLElement>(null),
    details = useRef<HTMLDetailsElement>(null);
  const focus = useRef<string | null>(null);
  const r = view.result;
  useLayoutEffect(() => {
    if (!focus.current) {
      return;
    }
    const target = focus.current;
    focus.current = null;
    if (target === "original") {
      original.current?.focus();
    } else if (target === "result") {
      result.current?.focus();
    } else {
      if (details.current) {
        details.current.open = true;
      }
      document.getElementById("routing-" + target)?.focus();
    }
  }, [view]);
  useEffect(() => {
    function withdraw() {
      setCatalogue(readCatalogue(inputs));
      interaction.invalidate();
      setNotice("expired");
      redraw();
    }
    function recheck() {
      if (interaction.result && !interaction.current(inputs)) {
        setNotice("expired");
        redraw();
      }
    }
    const stop = inputs.subscribe?.(withdraw);
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      stop?.();
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
      interaction.invalidate();
    };
  }, [inputs, interaction, redraw]);
  useEffect(() => {
    const at = r?.decision.recheckAt;
    if (at === null || at === undefined) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          if (!interaction.current(inputs)) {
            setNotice("expired");
            redraw();
          } else {
            schedule();
          }
        },
        Math.min(2147483647, Math.max(1, at - inputs.now())),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [inputs, interaction, r, redraw]);
  function changed() {
    const shown = Boolean(interaction.result);
    interaction.invalidate();
    setNotice(shown ? "withdrawn" : "");
    redraw();
  }
  function assess() {
    setNotice("");
    if (!draft.trim()) {
      editor.current?.focus();
      return;
    }
    const missing = (["resource", "action", "purpose"] as const).find(
      (k) => !facts[k].trim(),
    );
    if (missing) {
      interaction.invalidate();
      setNotice("missing");
      focus.current = missing;
    } else {
      interaction.assess(draft, facts, inputs);
      const d = interaction.result?.decision;
      focus.current = d?.kind === "clarify" ? d.question : "result";
    }
    redraw();
  }
  function checkAction(fn: () => void) {
    if (!interaction.current(inputs)) {
      setNotice("expired");
      redraw();
      return;
    }
    fn();
    redraw();
  }
  function guard(e: { preventDefault(): void }) {
    if (!interaction.current(inputs)) {
      e.preventDefault();
      setNotice("expired");
      redraw();
    }
  }
  return (
    <section
      aria-labelledby="routing-title"
      className="mx-auto max-w-3xl space-y-5 rounded-3xl border border-slate-800 bg-slate-900 p-6 sm:p-9"
    >
      <header>
        <p className="text-xs font-semibold uppercase tracking-widest text-sky-300">
          AI Workspace
        </p>
        <h2 id="routing-title" className="mt-2 text-3xl font-semibold">
          {t("router.title")}
        </h2>
        <p className="mt-2 text-slate-300">{t("router.intro")}</p>
      </header>
      <label className="block font-medium" htmlFor="routing-editor">
        {t("router.editor")}
      </label>
      <textarea
        id="routing-editor"
        ref={editor}
        rows={6}
        className={controlStyle}
        autoComplete="off"
        spellCheck={false}
        value={draft}
        onChange={(e) => {
          changed();
          setDraft(e.target.value);
        }}
      />
      <details ref={details} className="rounded-xl border border-slate-700 p-4">
        <summary className="cursor-pointer font-medium">
          {t("router.details")}
        </summary>
        <TaskDetails
          facts={facts}
          catalogue={catalogue}
          change={(next: TaskFacts) => {
            changed();
            setFacts(next);
          }}
        />
      </details>
      <button
        type="button"
        className={buttonStyle}
        onClick={assess}
        disabled={!draft.trim()}
      >
        {t("router.assess")}
      </button>
      <section
        ref={result}
        tabIndex={-1}
        aria-live="polite"
        aria-label={t("router.result")}
      >
        {notice && <p>{t("router." + notice)}</p>}
        {r && (
          <AdvicePanel
            advice={r.decision}
            selected={r.selected}
            choose={(id) => checkAction(() => interaction.choose(id, inputs))}
            reveal={() =>
              checkAction(() => {
                interaction.reveal(inputs);
                if (interaction.result?.visible) {
                  focus.current = "original";
                }
              })
            }
          />
        )}
      </section>
      {r?.visible && (
        <div
          onFocus={guard}
          onKeyDown={guard}
          onPointerDown={guard}
          onCopy={guard}
        >
          <label htmlFor="routing-original">{t("router.original")}</label>
          <p className="text-sm text-slate-300">{t("router.manual")}</p>
          <textarea
            id="routing-original"
            ref={original}
            readOnly
            autoComplete="off"
            spellCheck={false}
            rows={6}
            className={controlStyle}
            value={r.original}
          />
        </div>
      )}
    </section>
  );
}
