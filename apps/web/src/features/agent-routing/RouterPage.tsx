import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import type { CatalogueLease } from "../profile-presentation/personal";
import { AdvicePanel, buttonStyle } from "./AdvicePanel";
import { initialFacts, Interaction, readCatalogue } from "./interaction";
import { InterpretationControls } from "./InterpretationControls";
import { installedInputs, ManagedInterpreter } from "./managed-interpreter";
import { ManagedControls } from "./ManagedControls";
import { ObservationControls } from "./ObservationControls";
import { withPersonalCatalogue } from "./personal-inputs";
import type { TaskFacts } from "./routing-adapter";
import { type RoutingInputs, routingInputs } from "./routing-inputs";
import { controlStyle, TaskDetails } from "./TaskDetails";
import { useQualifiedInputs } from "./use-qualified-inputs";

const emptyView = {
  result: null as Interaction["result"],
  panels: [] as Interaction["panels"],
  pending: false,
  attempted: false,
  recheckAt: null as number | null,
};

/** Instances are mounted only for a confirmed IAM session, keyed by its lifetime. */
export default function RouterPage({
  inputs: provided,
  subject,
  lease,
  manage,
}: {
  readonly lease?: CatalogueLease | null;
  readonly manage?: () => void;
  readonly inputs?: RoutingInputs;
  readonly subject?: string;
}) {
  const [installed] = useState(() =>
    subject ? installedInputs(subject) : routingInputs,
  );
  const ordinary = useQualifiedInputs(provided ?? installed);
  const inputs = useMemo(
    () => (lease ? withPersonalCatalogue(ordinary, lease) : ordinary),
    [ordinary, lease],
  );
  const [leaving, setLeaving] = useState(false);
  const { t, i18n } = useTranslation();
  const [interaction] = useState(() => new Interaction());
  const [catalogue, setCatalogue] = useState(() => readCatalogue(inputs));
  const [draft, setDraft] = useState(""),
    [facts, setFacts] = useState(() =>
      initialFacts(i18n.language.startsWith("fr") ? "fr" : "en"),
    );
  const [notice, setNotice] = useState("");
  const [view, setView] = useState(emptyView);
  const redraw = useCallback(
    () =>
      setView({
        result: interaction.result ? { ...interaction.result } : null,
        panels: interaction.panels,
        pending: interaction.pending,
        attempted: interaction.attempted,
        recheckAt: interaction.recheckAt,
      }),
    [interaction],
  );
  const editor = useRef<HTMLTextAreaElement>(null),
    original = useRef<HTMLTextAreaElement>(null),
    result = useRef<HTMLElement>(null),
    details = useRef<HTMLDetailsElement>(null);
  const focus = useRef<string | null>(null);
  const currentLease = !lease || lease.valid();
  const r = currentLease ? view.result : null;
  const interpreter = inputs.interpreter;
  const descriptor = interpreter?.descriptor;
  const [binding, setBinding] = useState({ inputs, interpreter, descriptor });
  if (
    binding.inputs !== inputs ||
    binding.interpreter !== interpreter ||
    binding.descriptor !== descriptor
  ) {
    // Drop the old presentation before rendering this composition. Keep the person's original.
    setBinding({ inputs, interpreter, descriptor });
    setCatalogue(readCatalogue(inputs));
    setNotice("");
    setView(emptyView);
  }
  useLayoutEffect(
    () => () => {
      interaction.invalidate();
      if (interpreter instanceof ManagedInterpreter) {
        interpreter.invalidate();
      }
    },
    [inputs, interpreter, descriptor, interaction],
  );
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
      if (inputs.interpreter instanceof ManagedInterpreter) {
        inputs.interpreter.invalidate();
      }
      interaction.invalidate();
      setNotice("expired");
      redraw();
    }
    function recheck() {
      if (interaction.withdrawObsolete(inputs)) {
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
    };
  }, [inputs, interaction, redraw]);
  useEffect(() => {
    const at = view.recheckAt;
    if (at === null || at === undefined) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          if (interaction.withdrawObsolete(inputs)) {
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
  }, [inputs, interaction, view, redraw]);
  function changed() {
    const shown = Boolean(interaction.result);
    if (interpreter instanceof ManagedInterpreter) {
      interpreter.invalidate();
    }
    interaction.invalidate();
    setNotice(shown ? "withdrawn" : "");
    redraw();
  }
  function showAssessment() {
    const decision = interaction.result?.decision;
    focus.current = decision?.kind === "clarify" ? decision.question : "result";
    redraw();
  }
  function interpret(selectedText: string) {
    const request = interaction.interpret(selectedText, draft, facts, inputs);
    if (request === null) {
      return;
    }
    setNotice("");
    redraw();
    void request.then((hint) => {
      if (hint === "discarded") {
        return;
      }
      if (hint === "unavailable") {
        setNotice("interpretationUnavailable");
      } else if (hint === "expired") {
        setNotice("expired");
      } else {
        setNotice("");
      }
      showAssessment();
    });
  }
  function assess() {
    if (interpreter instanceof ManagedInterpreter) {
      interpreter.invalidate();
    }
    setNotice("");
    if (!draft.trim()) {
      editor.current?.focus();
      return;
    }
    interaction.assess(draft, facts, inputs);
    showAssessment();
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
        <p className="mt-2 text-slate-300">
          {t(
            interpreter instanceof ManagedInterpreter
              ? "router.managedIntro"
              : "router.intro",
          )}
        </p>
      </header>
      {lease && (
        <p>
          {currentLease
            ? t("profiles.loaded", {
                count: lease.profiles.length,
                time: new Date(lease.start.wall).toLocaleTimeString(
                  i18n.language,
                ),
              })
            : t("profiles.expired")}
        </p>
      )}
      {manage && (
        <div>
          {leaving ? (
            <fieldset>
              <legend className="sr-only">{t("profiles.manage")}</legend>
              <p>{t("profiles.discard")}</p>
              <button
                type="button"
                className={buttonStyle}
                onClick={() => setLeaving(false)}
              >
                {t("profiles.stay")}
              </button>{" "}
              <button type="button" className={buttonStyle} onClick={manage}>
                {t("profiles.leave")}
              </button>
            </fieldset>
          ) : (
            <button
              type="button"
              className={buttonStyle}
              onClick={() => {
                if (draft || view.result) {
                  setLeaving(true);
                } else {
                  manage();
                }
              }}
            >
              {t("profiles.manage")}
            </button>
          )}
        </div>
      )}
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
      {interpreter instanceof ManagedInterpreter ? (
        <ManagedControls
          key={descriptor}
          port={interpreter}
          available={Boolean(draft.trim()) && !view.attempted}
          pending={view.pending}
          changed={changed}
          request={interpret}
          cancel={() => {
            changed();
            setNotice("interpretationCancelled");
          }}
        />
      ) : (
        interpreter && (
          <InterpretationControls
            key={descriptor}
            available={Boolean(draft.trim()) && !view.attempted}
            pending={view.pending}
            changed={changed}
            request={interpret}
            cancel={() => {
              changed();
              setNotice("interpretationCancelled");
            }}
          />
        )
      )}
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
        disabled={!draft.trim() || !currentLease}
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
            catalogue={catalogue}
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
      {r && (
        <ObservationControls
          facts={facts}
          panels={view.panels}
          change={(id, value) =>
            checkAction(() => interaction.observe(id, value, inputs))
          }
        />
      )}
      {r?.visible && (
        <div>
          <label htmlFor="routing-original">{t("router.original")}</label>
          <p id="routing-manual" className="text-sm text-slate-300">
            {t("router.manual")}
          </p>
          <textarea
            id="routing-original"
            ref={original}
            aria-describedby="routing-manual"
            onFocus={guard}
            onKeyDown={guard}
            onPointerDown={guard}
            onCopy={guard}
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
