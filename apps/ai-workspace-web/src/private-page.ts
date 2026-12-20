import type { Catalogue } from "@nolia/agent-routing";
import { assessRouting } from "@nolia/agent-routing";

import { createControls, node } from "./controls.js";
import { button, renderDecision } from "./present.js";
import { AdviceSession } from "./session.js";

export interface CatalogueSource {
  read(): Catalogue;
  subscribe?(onChange: () => void): () => void;
}
function serializeCatalogue(data: Catalogue) {
  try {
    return JSON.stringify(data);
  } catch {
    return "";
  }
}
/** No external execution destination is opened by this client. */
export function mountPrivatePage(host: HTMLElement, source: CatalogueSource) {
  const session = new AdviceSession();
  const editor = node("textarea");
  editor.id = "original";
  editor.rows = 6;
  editor.spellcheck = false;
  editor.autocomplete = "off";
  const intro = node("header");
  intro.append(
    node("small", "NOLIA / AI WORKSPACE"),
    node("h1", "Private routing"),
    node(
      "p",
      "Describe what you need. Get advice here. The app does not send your request or start an agent.",
    ),
  );
  const draftLabel = node("label", "Your original request");
  draftLabel.htmlFor = editor.id;
  function snapshot(): Catalogue {
    try {
      return source.read();
    } catch {
      return { revision: "", profiles: [], evidence: [] };
    }
  }
  const controls = createControls(snapshot());
  const result = node("section");
  result.id = "advice";
  result.setAttribute("aria-live", "polite");
  result.tabIndex = -1;
  const handoff = node("section");
  let captured = "",
    timer: ReturnType<typeof setTimeout> | undefined;
  function clear(message = "") {
    session.invalidate();
    captured = "";
    clearTimeout(timer);
    result.replaceChildren();
    if (message) {
      result.append(node("p", message));
    }
    handoff.replaceChildren();
  }
  function changed() {
    const shown = session.current !== null;
    clear(
      shown
        ? "Advice withdrawn. Recheck the task details before asking again."
        : "",
    );
  }
  function current() {
    const c = session.current;
    if (!c) {
      return false;
    }
    if (
      c.catalogue !== serializeCatalogue(snapshot()) ||
      (c.decision.recheckAt !== null && Date.now() >= c.decision.recheckAt)
    ) {
      clear("Advice expired or evidence changed. Assess again.");
      return false;
    }
    return true;
  }
  function schedule() {
    clearTimeout(timer);
    const deadline = session.current?.decision.recheckAt;
    if (deadline === undefined || deadline === null) {
      return;
    }
    timer = setTimeout(
      () => {
        if (current()) {
          schedule();
        }
      },
      Math.min(2147483647, Math.max(1, deadline - Date.now())),
    );
  }
  function draw() {
    const c = session.current;
    if (!c) {
      return;
    }
    renderDecision(result, c.decision, choose, c.selected, showOriginal);
  }
  function choose(id: string) {
    if (current() && session.choose(id)) {
      handoff.replaceChildren();
      draw();
      result.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }
  }
  function showOriginal() {
    if (!current() || !session.handoffAllowed()) {
      return;
    }
    handoff.replaceChildren();
    const original = node("textarea");
    original.readOnly = true;
    original.spellcheck = false;
    original.id = "handoff";
    original.rows = 6;
    original.value = captured;
    const l = node("label", "Original for manual handoff");
    l.htmlFor = original.id;
    handoff.append(
      l,
      node(
        "p",
        "Open your own destination. Select and copy the original yourself; nothing has been sent.",
      ),
      original,
    );
    original.focus();
  }
  function assess() {
    clear();
    if (!editor.value.trim()) {
      result.append(
        node("p", "Describe your request before asking for advice."),
      );
      editor.focus();
      return;
    }
    const answers = controls.read();
    if (
      !answers.resource.trim() ||
      !answers.action.trim() ||
      !answers.purpose.trim()
    ) {
      result.append(
        node(
          "p",
          "Name the resource, action and purpose before assessing access.",
        ),
      );
      return;
    }
    const data = snapshot(),
      ticket = session.begin();
    let r;
    try {
      r = assessRouting({ answers, catalogue: data, at: Date.now() });
    } catch {
      r = { kind: "unavailable", recheckAt: null } as const;
    }
    if (!session.accept(ticket, r, serializeCatalogue(data))) {
      return;
    }
    captured = editor.value;
    draw();
    schedule();
    if (r.kind === "clarify") {
      controls[r.question].focus();
    } else {
      result.focus();
    }
  }
  const checkReturn = () => {
    current();
  };
  const visible = () => {
    if (!document.hidden) {
      current();
    }
  };
  const guard = (e: Event) => {
    if (!current()) {
      e.preventDefault();
    }
  };
  editor.addEventListener("input", changed);
  controls.panel.addEventListener("input", changed);
  controls.panel.addEventListener("change", changed);
  for (const type of ["keydown", "pointerdown", "copy", "focusin"]) {
    handoff.addEventListener(type, guard);
  }
  const stop = source.subscribe?.(() => {
    clear("Catalogue or evidence changed. Assess again.");
    controls.setDestinations(snapshot());
  });
  window.addEventListener("focus", checkReturn);
  window.addEventListener("pageshow", checkReturn);
  document.addEventListener("visibilitychange", visible);
  host.replaceChildren(
    intro,
    draftLabel,
    editor,
    controls.panel,
    button("Get private advice", assess),
    result,
    handoff,
  );
  return () => {
    clear();
    stop?.();
    window.removeEventListener("focus", checkReturn);
    window.removeEventListener("pageshow", checkReturn);
    document.removeEventListener("visibilitychange", visible);
    host.replaceChildren();
  };
}
