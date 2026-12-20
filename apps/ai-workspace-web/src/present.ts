import type {
  AssessRoutingOutput,
  Choice,
  Preference,
} from "@nolia/agent-routing";

import { node } from "./controls.js";
export function button(text: string, act: () => void) {
  const b = node("button", text);
  b.type = "button";
  b.addEventListener("click", act);
  return b;
}
const preferences: Record<Preference, string> = {
  persona: "role fit",
  "read-only": "read-only environment",
};
const noMatch = {
  empty: "No profiles have been admitted to this catalogue.",
  unsupported: "No profile supports the required capabilities or harness.",
  forbidden: "The destination, resource access or action is not permitted.",
  unavailable: "A capable profile is known to be unavailable.",
  unverified:
    "No verified match; there is no actionable confirmation for the missing evidence.",
};
function describe(c: Choice) {
  const p = c.profile;
  const card = node("article");
  card.append(node("h3", p.id));
  const list = node("dl");
  for (const [k, v] of [
    ["Execution environment", p.harness],
    ["Model", p.model],
    ["Reasoning effort", p.effort],
    ["Persona", p.persona],
  ]) {
    list.append(node("dt", k), node("dd", v));
  }
  card.append(
    list,
    node("p", "All hard requirements and scoped permissions are confirmed."),
    node(
      "p",
      c.matches.length
        ? "Preference matched: " +
            c.matches.map((x) => preferences[x]).join(", ")
        : "No soft preference distinguishes this choice.",
    ),
    node(
      "p",
      "Limits: " +
        (c.unmet.map((p) => preferences[p]).join(", ") ||
          "no stated preference missed") +
        ". Local evidence is not a live account check.",
    ),
    node(
      "p",
      "Evidence observed " +
        new Date(c.observedAt).toISOString() +
        "; valid until " +
        new Date(c.expiresAt).toISOString() +
        ".",
    ),
  );
  return card;
}
export function renderDecision(
  host: HTMLElement,
  r: AssessRoutingOutput,
  choose: (id: string) => void,
  selected: string | null,
  offer: () => void,
) {
  host.replaceChildren();
  if (r.kind === "unavailable") {
    host.append(
      node("h2", "Assessment unavailable"),
      node(
        "p",
        "The inputs cannot be assessed reliably. Check the task details or catalogue.",
      ),
    );
    return;
  }
  if (r.kind === "no-match") {
    host.append(
      node("h2", r.reason === "unverified" ? "No verified match" : "No match"),
      node("p", noMatch[r.reason]),
    );
    return;
  }
  if (r.kind === "clarify") {
    if (r.question === "destination") {
      host.append(
        node("h2", "Where may the original go?"),
        node(
          "p",
          "Choose a permitted destination or explicitly rule out disclosure, then reassess.",
        ),
      );
      return;
    }
    host.append(
      node(
        "h2",
        r.question === "intent"
          ? "What do you want to do?"
          : "Which preference matters more?",
      ),
      node(
        "p",
        r.question === "intent"
          ? "Choose the intended activity, or choose Something else."
          : "Choose a priority between role fit and a read-only environment, then reassess.",
      ),
    );
    return;
  }
  if (r.kind === "confirm") {
    host.append(node("h2", "Needs confirmation"));
    for (const c of r.checks) {
      host.append(
        node(
          "p",
          c.profileId +
            ": " +
            c.facet +
            " must be checked by " +
            c.verifier +
            ".",
        ),
      );
    }
    return;
  }
  host.append(
    node(
      "h2",
      r.choices.length === 1
        ? "Recommended profile"
        : "Equally suitable profiles",
    ),
  );
  if (r.choices.length > 1) {
    host.append(
      node(
        "p",
        "These profiles meet the same hard requirements and are tied on the stated preferences. Display order is not a ranking. Choose one.",
      ),
    );
  }
  for (const c of r.choices) {
    const card = describe(c);
    if (r.choices.length > 1) {
      const select = button("Choose " + c.profile.id, () =>
        choose(c.profile.id),
      );
      select.setAttribute("aria-pressed", String(selected === c.profile.id));
      card.append(select);
    }
    host.append(card);
  }
  if (r.choices.length === 1 || selected !== null) {
    host.append(button("Show original for manual handoff", offer));
  }
}
