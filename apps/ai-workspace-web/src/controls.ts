import type {
  Answers,
  Capability,
  Catalogue,
  Intent,
  Preference,
} from "@nolia/agent-routing";

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function label<T extends HTMLElement>(name: string, control: T) {
  const l = node("label", name);
  l.append(control);
  return l;
}
function select<T extends string>(choices: readonly (readonly [T, string])[]) {
  const e = node("select");
  for (const [v, title] of choices) {
    const o = node("option", title);
    o.value = v;
    e.append(o);
  }
  return e;
}
function check(name: string, value: string) {
  const e = node("input");
  e.type = "checkbox";
  e.value = value;
  const l = label(name, e);
  l.className = "check";
  l.prepend(e);
  return { e, l };
}
function textField(value: string) {
  const e = node("input");
  e.type = "text";
  e.value = value;
  e.autocomplete = "off";
  e.spellcheck = false;
  return e;
}
const capabilityLabels: Record<Capability, string> = {
  text: "Pasted text",
  hosted: "Read a named repository",
  edit: "Make edits",
  unit: "Run unit tests",
  "read-only": "Guaranteed read-only environment",
  simulator: "iOS simulator",
};
export function createControls(catalogue: Catalogue) {
  const panel = node("fieldset");
  panel.append(node("legend", "Task details"));
  const intent = select<Intent | "">([
    ["", "Not specified"],
    ["explore", "Explore a problem"],
    ["plan", "Plan an agreed outcome"],
    ["design", "Compare designs"],
    ["verify", "Verify a result"],
    ["fix", "Fix a problem"],
    ["other", "Something else"],
  ]);
  const resource = textField("pasted text"),
    action = textField("advise"),
    purpose = textField("private advice");
  panel.append(
    label("Intended activity", intent),
    label("Named resource", resource),
    label("Intended action", action),
    label("Purpose", purpose),
  );
  const needs = node("fieldset");
  needs.append(node("legend", "Hard requirements"));
  const capabilities = Object.entries(capabilityLabels).map(([v, n]) =>
    check(n, v),
  );
  capabilities[0]?.e.setAttribute("checked", "");
  needs.append(...capabilities.map((c) => c.l));
  panel.append(needs);
  const places = node("fieldset");
  places.append(
    node("legend", "Where may the original go?"),
    node(
      "p",
      "Your choice narrows the destinations. It does not grant access or verify permission.",
    ),
  );
  const destinations: ReturnType<typeof check>[] = [];
  const none = check("Do not disclose to any destination", "none");
  places.append(none.l);
  none.e.addEventListener("change", () => {
    if (none.e.checked) {
      for (const item of destinations) {
        item.e.checked = false;
      }
    }
  });
  function setDestinations(data: Catalogue) {
    const checked = new Set(
      destinations.filter((d) => d.e.checked).map((d) => d.e.value),
    );
    for (const d of destinations) {
      d.l.remove();
    }
    destinations.length = 0;
    // An unreliable catalogue is handled by the assessor, not interpreted as authorisation.
    const entries = Array.isArray(data?.profiles) ? data.profiles : [];
    for (const p of entries) {
      if (
        !p ||
        typeof p.destination !== "string" ||
        destinations.some((d) => d.e.value === p.destination)
      ) {
        continue;
      }
      const item = check(
        p.destination + " (" + p.location + ")",
        p.destination,
      );
      item.e.checked = checked.has(p.destination);
      item.e.addEventListener("change", () => {
        if (item.e.checked) {
          none.e.checked = false;
        }
      });
      destinations.push(item);
      places.append(item.l);
    }
  }
  setDestinations(catalogue);
  panel.append(places);
  const ro = check("Prefer a read-only environment", "read-only");
  const priority = select<Preference | "">([
    ["", "No stated priority"],
    ["persona", "Role fit first"],
    ["read-only", "Read-only preference first"],
  ]);
  panel.append(ro.l, label("If preferences compete", priority));
  function readAllowedDestinations(): Answers["allowedDestinations"] {
    if (none.e.checked) {
      return [];
    }
    const selected = destinations
      .filter((c) => c.e.checked)
      .map((c) => c.e.value);
    return selected.length > 0 ? selected : null;
  }
  function read(): Answers {
    return {
      intent: (intent.value || null) as Intent | null,
      resource: resource.value,
      action: action.value,
      purpose: purpose.value,
      required: capabilities
        .filter((c) => c.e.checked)
        .map((c) => c.e.value as Capability),
      allowedDestinations: readAllowedDestinations(),
      preferReadOnly: ro.e.checked,
      priority: (priority.value || null) as Preference | null,
    };
  }
  return {
    panel,
    read,
    intent,
    priority,
    destination: none.e,
    setDestinations,
  };
}
