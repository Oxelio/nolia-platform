// @vitest-environment jsdom
import { webcrypto } from "node:crypto";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import i18n from "#app/i18n";

import {
  cases,
  fixture,
} from "../../../../../tests/managed-analysis/fixtures.js";
import { beginLoad, CatalogueLease } from "../profile-presentation/personal";
import { initialFacts } from "./interaction";
import { ManagedInterpreter } from "./managed-interpreter";
import RouterPage from "./RouterPage";
import type { RoutingCatalogue } from "./routing-adapter";
import { type RoutingInputs, routingInputs } from "./routing-inputs";

let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const get = <T extends HTMLElement>(sel: string) => {
  const e = host.querySelector<T>(sel);
  if (!e) {
    throw new Error("Absent control: " + sel);
  }
  return e;
};
async function input(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(el),
    "value",
  )?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
}
async function press(el: HTMLElement | null | undefined) {
  if (!el) {
    throw new Error("Missing test control");
  }
  await act(async () => el.click());
}
const btn = (label: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent === label,
  );
const edit = (s: string) => input(get("textarea#routing-editor"), s);
const advice = (label: string) =>
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain(
    label,
  );
const sample = () => {
  const { resource, action, purpose } = initialFacts();
  const profiles = ["one", "two"].map((id, i) => ({
    id,
    harness: "Fixture shell",
    model: "Fixture model",
    effort: "measured",
    persona: i ? "project-planner" : "idea-analyst",
    account: "synthetic",
    destination: "fixture",
    location: "local" as const,
    capabilities: ["text" as const],
    verifiers: { availability: "fixture steward" },
  }));
  const evidence = profiles.flatMap(({ id }) =>
    (
      [
        "harness",
        "availability",
        "resource",
        "authority",
        "disclosure",
      ] as const
    ).map((facet) => ({
      profileId: id,
      account: "synthetic",
      destination: "fixture",
      facet,
      resource,
      action,
      purpose,
      observedAt: 100,
      expiresAt: 200,
      decision: "confirmed" as const,
      source: "fixture steward",
      reference: "synthetic",
    })),
  );
  return { profiles, evidence, revision: "test" } satisfies RoutingCatalogue;
};
async function mount(inputs?: RoutingInputs, lifetime = "first") {
  await act(async () =>
    root.render(<RouterPage key={lifetime} inputs={inputs} />),
  );
}
it("does not assess or infer a permitted destination on entry; the localized editor asks first", async () => {
  await mount();
  expect(get<HTMLTextAreaElement>("textarea").value).toBe("");
  expect(host.querySelector("#routing-brief")).toBeNull();
  expect(btn("Interpret selected text")).toBeUndefined();
  expect(host.querySelector("[aria-live]")?.textContent).toBe("");
  await edit("private");
  await press(btn("Assess this request"));
  advice("Where may the original go?");
  expect(host.querySelector("article")).toBeNull();
  expect(host.querySelector("#routing-original")).toBeNull();
  await act(async () => {
    await i18n.changeLanguage("fr");
  });
  expect(host.querySelector("h2")?.textContent).toBe("Routeur IA");
});
it.each(["resource", "action", "purpose"] as const)(
  "does not ask for a cleared %s when there are no admitted profiles",
  async (field) => {
    await mount({
      read: () => ({ revision: "empty", profiles: [], evidence: [] }),
      now: () => 150,
    });
    await edit("private request");
    await input(get("#routing-" + field), "   ");
    await press(btn("Assess this request"));
    advice("No verified match: no profiles have been admitted");
    expect(document.activeElement).toBe(get('[aria-live="polite"]'));
    expect(btn("Show original for manual handoff")).toBeUndefined();
    expect(host.querySelector("#routing-original")).toBeNull();
  },
);
it("focuses a missing scope detail when it could change the choice", async () => {
  await mount({ read: sample, now: () => 150 });
  await edit("private request");
  await input(get("#routing-purpose"), "");
  await press(btn("Assess this request"));
  advice("What is the purpose of this request?");
  expect(document.activeElement?.id).toBe("routing-purpose");
  expect(btn("Show original for manual handoff")).toBeUndefined();
  await input(get("#routing-purpose"), initialFacts().purpose);
  await press(btn("Assess this request"));
  advice("Where may the original go?");
});
it.each([
  ["malformed", () => ({ revision: "", profiles: [], evidence: [] })],
  [
    "unreadable",
    () => {
      throw new Error("unavailable test catalogue");
    },
  ],
] as const)(
  "reports the %s catalogue as unavailable even with a cleared purpose",
  async (_reason, read) => {
    await mount({ read, now: () => 150 });
    await edit("private request");
    await input(get("#routing-purpose"), "");
    await press(btn("Assess this request"));
    advice("Assessment unavailable");
    expect(btn("Show original for manual handoff")).toBeUndefined();
  },
);
it("asks a material question, requires a deliberate tie choice, shows four settings and preserves the exact textarea only until an edit, even after undo", async () => {
  const catalog = sample(),
    inputs = { read: () => catalog, now: () => 150 };
  await mount(inputs);
  const text = "  Écriture\tA  \n\nligne\n";
  await edit(text);
  await press(btn("Assess this request"));
  advice("Where may");
  expect(document.activeElement?.id).toBe("routing-destination");
  const dest = Array.from(host.querySelectorAll("label"))
    .find((l) => l.textContent?.trim() === "fixture")
    ?.querySelector("input");
  expect(dest).toBeTruthy();
  await press(dest);
  await press(btn("Assess this request"));
  advice("What do you want");
  expect(document.activeElement?.id).toBe("routing-intent");
  await input(get("#routing-intent"), "other");
  await press(btn("Assess this request"));
  advice("Equally suitable");
  expect(btn("Show original for manual handoff")).toBeUndefined();
  await press(btn("Choose two"));
  await press(btn("Show original for manual handoff"));
  expect(
    Array.from(host.querySelectorAll("article"))[1]?.querySelectorAll("dd")
      .length,
  ).toBe(4);
  expect(get<HTMLTextAreaElement>("#routing-original").value).toBe(text);
  expect(document.activeElement?.id).toBe("routing-original");
  await edit(text + "x");
  expect(host.querySelector("#routing-original")).toBeNull();
  expect(host.querySelector("article")).toBeNull();
  await edit(text);
  expect(host.querySelector("#routing-original")).toBeNull();
  expect(host.querySelector("article")).toBeNull();
});
it.each([
  ["focus", () => new FocusEvent("focusin", { bubbles: true })],
  [
    "keyboard",
    () =>
      new KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
  ],
  [
    "touch",
    () =>
      new PointerEvent("pointerdown", {
        pointerType: "touch",
        bubbles: true,
        cancelable: true,
      }),
  ],
  [
    "mouse",
    () =>
      new PointerEvent("pointerdown", {
        pointerType: "mouse",
        bubbles: true,
        cancelable: true,
      }),
  ],
  ["copy", () => new Event("copy", { bubbles: true, cancelable: true })],
] as const)(
  "keeps native %s interaction available until handoff expires",
  async (_input, event) => {
    let time = 150;
    await mount({ read: sample, now: () => time });
    await edit("original");
    const destination = Array.from(host.querySelectorAll("label"))
      .find((l) => l.textContent?.trim() === "fixture")
      ?.querySelector("input");
    await press(destination);
    await input(get("#routing-intent"), "other");
    await press(btn("Assess this request"));
    await press(btn("Choose two"));
    await press(btn("Show original for manual handoff"));
    const original = get<HTMLTextAreaElement>("textarea#routing-original");
    expect(original.readOnly).toBe(true);
    expect(original.labels?.length).toBe(1);
    expect(original.getAttribute("aria-describedby")).toBe("routing-manual");
    expect(document.activeElement).toBe(original);
    const currentEvent = event();
    await act(async () => {
      original.dispatchEvent(currentEvent);
    });
    expect(currentEvent.defaultPrevented).toBe(false);
    expect(original.isConnected).toBe(true);
    time = 200;
    const staleEvent = event();
    await act(async () => {
      original.dispatchEvent(staleEvent);
    });
    expect(staleEvent.defaultPrevented).toBe(staleEvent.cancelable);
    expect(original.isConnected).toBe(false);
    advice("no longer current");
  },
);
it("withdraws a current refusal on focus at the exact boundary and observes named and ownerless unknowns", async () => {
  let time = 150;
  const c = sample();
  const only = c.profiles.slice(0, 1);
  const inputs = {
    read: () => ({
      ...c,
      profiles: only,
      evidence: c.evidence.map((e) =>
        e.facet === "availability" ? { ...e, decision: "denied" as const } : e,
      ),
    }),
    now: () => time,
  };
  await mount(inputs);
  await edit("draft");
  await press(btn("Assess this request"));
  advice("known to be unavailable");
  time = 200;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  advice("no longer current");
  const dest = Array.from(host.querySelectorAll("label"))
    .find((l) => l.textContent?.trim() === "fixture")
    ?.querySelector("input");
  expect(dest).toBeTruthy();
  await press(dest);
  await press(btn("Assess this request"));
  advice("Confirmation needed");
  advice("fixture steward");
  advice("no verifier");
  expect(host.querySelector("#routing-original")).toBeNull();
});

const marker =
  "  Nous perdons nos décisions de réunion.\nUn journal partagé pourrait-il nous aider ?  ";
function destination(name: string) {
  return Array.from(host.querySelectorAll("label"))
    .find((l) => l.textContent?.trim() === name)
    ?.querySelector("input");
}
const analystCloud = "Idea Analyst · ChatGPT Web";
const analystLocal = "Idea Analyst · Ollama";
const plannerLocal = "Project Planner · Ollama";
function fields(label: string) {
  const box = Array.from(host.querySelectorAll("fieldset")).find((f) =>
    f
      .querySelector("legend")
      ?.textContent?.startsWith("Observations: " + label + " · "),
  );
  if (!box) {
    throw new Error("Missing observation form: " + label);
  }
  return Array.from(box.querySelectorAll("select"));
}
async function setFact(label: string, index: number, value: string) {
  const select = fields(label)[index];
  if (!select) {
    throw new Error("Unidentified environment or missing fact");
  }
  await input(select, value);
}
async function attest(label: string) {
  await setFact(label, 0, "current");
  for (let i = 1; i <= 5; i++) {
    await setFact(label, i, "confirmed");
  }
}
it("walks the shipped private route from conditional declarations to a human tie, then withdraws editor and evidence together", async () => {
  await mount();
  await edit(marker);
  await input(get("#routing-intent"), "explore");
  await press(destination("ChatGPT Web"));
  await press(destination("Ollama (local)"));
  await press(btn("Assess this request"));
  advice("Confirmation needed");
  advice("Possible configuration, not a verified recommendation");
  expect(host.querySelectorAll("article")).toHaveLength(4);
  expect(
    Array.from(host.querySelectorAll("article dd"), (e) => e.textContent),
  ).toEqual([
    "ChatGPT Web",
    "GPT-6.2 Sol",
    "Medium",
    "Idea Analyst",
    "Ollama",
    "Qwen3 Abliterated 8B",
    "Thinking on",
    "Idea Analyst",
    "ChatGPT Web",
    "GPT-6.2 Sol",
    "Medium",
    "Project Planner",
    "Ollama",
    "Qwen3 Abliterated 8B",
    "Thinking on",
    "Project Planner",
  ]);
  expect(btn("Show original for manual handoff")).toBeUndefined();
  await attest(analystCloud);
  advice("Recommended profile");
  expect(host.querySelectorAll("article")).toHaveLength(1);
  await attest(analystLocal);
  advice("Equally suitable profiles");
  expect(btn("Show original for manual handoff")).toBeUndefined();
  await press(btn("Choose " + analystLocal));
  await press(btn("Show original for manual handoff"));
  expect(get<HTMLTextAreaElement>("#routing-original").value).toBe(marker);
  await setFact(analystLocal, 1, "unknown");
  expect(host.querySelector("#routing-original")).toBeNull();
  advice("GPT-6.2 Sol");
  await edit(marker + "!");
  await edit(marker);
  await press(btn("Assess this request"));
  advice("Confirmation needed");
  expect(fields(analystLocal)[0]?.value).toBe("");
  expect(host.querySelector("#routing-original")).toBeNull();
});
it("never substitutes a cloud profile when local Thinking cannot be confirmed and clears observations on identity change", async () => {
  await mount();
  await edit(marker);
  await press(destination("Ollama (local)"));
  await press(btn("Assess this request"));
  expect(host.querySelectorAll("article")).toHaveLength(2);
  advice("Ollama");
  expect(host.querySelector("article")?.textContent).not.toContain(
    "GPT-6.2 Sol",
  );
  await attest(analystLocal);
  await press(btn("Show original for manual handoff"));
  await setFact(analystLocal, 1, "denied");
  advice("Confirmation needed");
  expect(host.querySelectorAll("article")).toHaveLength(1);
  advice(plannerLocal);
  await setFact(plannerLocal, 0, "current");
  await setFact(plannerLocal, 1, "denied");
  expect(host.querySelector("article")).toBeNull();
  expect(host.querySelector("#routing-original")).toBeNull();
  expect(btn("Show original for manual handoff")).toBeUndefined();
  await setFact(analystLocal, 1, "unknown");
  advice("Confirmation needed");
  await setFact(analystLocal, 0, "alternate");
  expect(
    fields(analystLocal)
      .slice(1)
      .every((s) => s.value === "unknown"),
  ).toBe(true);
  await mount(undefined, "another-identity");
  expect(get<HTMLTextAreaElement>("#routing-editor").value).toBe("");
  expect(host.querySelector("#routing-observations")).toBeNull();
});

it.each([
  [
    1,
    "No profile meets the hard requirements.",
    "Aucun profil ne satisfait les exigences impératives.",
  ],
  [
    2,
    "A compatible profile is known to be unavailable.",
    "Un profil compatible est indisponible.",
  ],
  [
    3,
    "The destination, resource or action is not permitted.",
    "La destination, la ressource ou l’action n’est pas autorisée.",
  ],
  [
    4,
    "The destination, resource or action is not permitted.",
    "La destination, la ressource ou l’action n’est pas autorisée.",
  ],
  [
    5,
    "The destination, resource or action is not permitted.",
    "La destination, la ressource ou l’action n’est pas autorisée.",
  ],
] as const)(
  "displays the actual denial of local observation %i without admitting cloud",
  async (facet, en, fr) => {
    await mount();
    await edit(marker);
    await press(destination("Ollama (local)"));
    await press(btn("Assess this request"));
    await attest(analystLocal);
    await press(btn("Show original for manual handoff"));
    await setFact(analystLocal, facet, "denied");
    await setFact(plannerLocal, 0, "current");
    await setFact(plannerLocal, facet, "denied");
    advice(en);
    expect(host.querySelector("article")).toBeNull();
    expect(host.querySelector("#routing-original")).toBeNull();
    expect(btn("Show original for manual handoff")).toBeUndefined();
    await act(async () => {
      await i18n.changeLanguage("fr");
    });
    advice(fr);
    expect(host.querySelector("#routing-original")).toBeNull();
  },
);

it("names the local Planner independently in French on the card, in missing observations and on the confirmed result", async () => {
  await mount();
  await act(async () => {
    await i18n.changeLanguage("fr");
  });
  await edit(
    "  Nous avons choisi un journal.\nPlanifie les étapes de son essai.  ",
  );
  await input(get("#routing-intent"), "plan");
  await press(destination("Ollama (local)"));
  await press(btn("Évaluer la demande"));
  const label = "Planificateur de projet · Ollama";
  const article = Array.from(host.querySelectorAll("article")).find(
    (el) => el.querySelector("h4")?.textContent === label,
  );
  if (!article) {
    throw new Error("Missing French Planner card");
  }
  expect(
    Array.from(article.querySelectorAll("dd")).map((e) => e.textContent),
  ).toEqual([
    "Ollama",
    "Qwen3 Abliterated 8B",
    "Thinking on",
    "Planificateur de projet",
  ]);
  expect(article.textContent).toContain("découper un objectif");
  advice(label + " : environnement à confirmer");
  const area = Array.from(host.querySelectorAll("fieldset")).find((f) =>
    f
      .querySelector("legend")
      ?.textContent?.startsWith("Observations : " + label + " · "),
  );
  const scope = area?.querySelector("select");
  if (!area || !scope) {
    throw new Error("Missing French Planner observation group");
  }
  await input(scope, "current");
  for (const field of Array.from(area.querySelectorAll("select")).slice(1)) {
    await input(field, "confirmed");
  }
  advice("Profil recommandé");
  advice(label);
  expect(host.querySelectorAll("article")).toHaveLength(1);
});

const originalText =
  "Nous avons choisi l’exposition « Cerf-volant ».\n\n\tPrépare trois étapes pour son pilote.  \nNote réservée à l’atelier : ORIGINAL-234.\n";
const planBrief = "Planifie le pilote d’une exposition fictive. CHOIX-234-A.";
const exploreBrief = "Compare deux idées d’exposition fictive. CHOIX-234-B.";

function fictionalInterpreter(
  reply: (text: string, signal: AbortSignal) => Promise<unknown>,
) {
  return {
    interpreter: { descriptor: "synthetic:A", interpret: vi.fn(reply) },
    read: sample,
    now: () => 150,
  };
}
async function setUpInterpretation(
  inputs: RoutingInputs,
  brief: string,
  permit = true,
) {
  await mount(inputs);
  await edit(originalText);
  await input(get("#routing-brief"), brief);
  if (permit) {
    await press(
      Array.from(host.querySelectorAll("label"))
        .find((l) => l.textContent?.trim() === "fixture")
        ?.querySelector("input"),
    );
  }
}
function deferred() {
  let complete!: (value: unknown) => void;
  const promise = new Promise<unknown>((resolve) => {
    complete = resolve;
  });
  return { promise, complete };
}

it.each([
  [planBrief, "planifier", "project-planner"],
  [exploreBrief, "explorer", "idea-analyst"],
])(
  "routes the selected brief %s once; only the unchanged original is offered for manual handoff",
  async (brief, intent, persona) => {
    const inputs = fictionalInterpreter(async () => ({ intent }));
    const fetch = vi.fn();
    const open = vi.spyOn(window, "open");
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit");
    const writeText = vi.fn();
    const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    vi.stubGlobal("fetch", fetch);
    try {
      await setUpInterpretation(inputs, brief);
      expect(inputs.interpreter.interpret).not.toHaveBeenCalled();
      await press(btn("Interpret selected text"));
      await press(btn("Interpret selected text"));
      expect(inputs.interpreter.interpret).toHaveBeenCalledTimes(1);
      expect(inputs.interpreter.interpret.mock.calls[0]?.[0]).toBe(brief);
      expect(
        Array.from(get("article").querySelectorAll("dd"), (x) => x.textContent),
      ).toEqual(["Fixture shell", "Fixture model", "measured", persona]);
      advice("Matched preferences: Role fit");
      await press(btn("Show original for manual handoff"));
      expect(get<HTMLTextAreaElement>("#routing-original").value).toBe(
        originalText,
      );
      for (const spy of [fetch, open, submit, writeText]) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      open.mockRestore();
      submit.mockRestore();
      if (descriptor) {
        Object.defineProperty(navigator, "clipboard", descriptor);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  },
);

it("retains explicit intent even when the interpreted hint disagrees", async () => {
  await setUpInterpretation(
    fictionalInterpreter(async () => ({ intent: "planifier" })),
    planBrief,
  );
  await input(get("#routing-intent"), "explore");
  await press(btn("Interpret selected text"));
  advice("idea-analyst");
  expect(host.textContent).not.toContain("project-planner");
});
it.each([
  ["ambigu", "Je ne sais pas encore.", "What do you want"],
  ["autre", "Quelle est la météo ?", "Equally suitable"],
])(
  "distinguishes %s; the policy, not the interpreter, decides whether intent is material",
  async (intent, brief, expected) => {
    await setUpInterpretation(
      fictionalInterpreter(async () => ({ intent })),
      brief,
    );
    await press(btn("Interpret selected text"));
    advice(expected);
    expect(btn("Show original for manual handoff")).toBeUndefined();
  },
);
it.each([
  ["extra field", async () => ({ intent: "planifier", permission: true })],
  ["malformed", async () => ({ intent: "unknown" })],
  [
    "unavailable",
    async () => {
      throw new Error("fictional failure");
    },
  ],
] as const)(
  "gives a separate %s interpretation error, no retry and working manual questions",
  async (_reason, reply) => {
    const inputs = fictionalInterpreter(reply);
    await setUpInterpretation(inputs, planBrief);
    await press(btn("Interpret selected text"));
    advice("Interpretation unavailable");
    expect(host.textContent).not.toContain("No verified match");
    await press(btn("Assess this request"));
    advice("What do you want");
    await input(get("#routing-intent"), "plan");
    await press(btn("Assess this request"));
    advice("project-planner");
    expect(inputs.interpreter.interpret).toHaveBeenCalledTimes(1);
  },
);
it("a hint never admits profiles or supplies missing authority", async () => {
  const fixture = fictionalInterpreter(async () => ({ intent: "planifier" }));
  const catalog = sample();
  const empty = { revision: "empty", profiles: [], evidence: [] };
  const insufficient = {
    ...catalog,
    evidence: catalog.evidence.filter((e) => e.facet !== "authority"),
  };
  await setUpInterpretation(
    { ...fixture, read: () => empty },
    planBrief,
    false,
  );
  await press(btn("Interpret selected text"));
  advice("No verified match: no profiles have been admitted");
  expect(btn("Show original for manual handoff")).toBeUndefined();
  await setUpInterpretation(
    { ...fixture, read: () => insufficient },
    planBrief,
  );
  await press(btn("Interpret selected text"));
  expect(host.querySelector("article")).toBeNull();
  advice(
    "No verified match. The missing evidence cannot currently be confirmed.",
  );
  expect(btn("Show original for manual handoff")).toBeUndefined();
  expect(host.textContent).not.toContain("no profiles have been admitted");
});
it.each([
  "undo",
  "cancel",
  "account",
  "descriptor",
  "expiry",
  "manual",
] as const)(
  "rejects a deferred reply after %s without restoring advice, sending again or exposing handoff",
  async (change) => {
    let now = 150;
    const deferredReply = deferred();
    const port = fictionalInterpreter(() => deferredReply.promise);
    const inputs = { ...port, now: () => now };
    await setUpInterpretation(inputs, planBrief);
    await press(btn("Interpret selected text"));
    expect(btn("Cancel interpretation")).toBeTruthy();
    await press(btn("Interpret selected text"));
    if (change === "undo") {
      await edit(originalText + "x");
      await edit(originalText);
    }
    if (change === "cancel") {
      await press(btn("Cancel interpretation"));
    }
    if (change === "account") {
      await mount(inputs, "second");
    }
    if (change === "descriptor") {
      port.interpreter.descriptor = "synthetic:B";
    }
    if (change === "expiry") {
      now += 30_000;
    }
    if (change === "manual") {
      await press(btn("Assess this request"));
    }
    await act(async () => deferredReply.complete({ intent: "planifier" }));
    expect(host.querySelector("article")).toBeNull();
    expect(btn("Show original for manual handoff")).toBeUndefined();
    expect(port.interpreter.interpret).toHaveBeenCalledTimes(1);
    if (change === "account") {
      expect(get<HTMLTextAreaElement>("#routing-editor").value).toBe("");
    }
  },
);
it("times out even if no reply arrives; late completion cannot replace fallback", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.now();
    const deferredReply = deferred();
    const inputs = {
      ...fictionalInterpreter(() => deferredReply.promise),
      now: () => 150 + Date.now() - start,
    };
    await setUpInterpretation(inputs, planBrief);
    await press(btn("Interpret selected text"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    advice("no longer current");
    expect(btn("Cancel interpretation")).toBeUndefined();
    const signal = inputs.interpreter.interpret.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(true);
    await act(async () => deferredReply.complete({ intent: "planifier" }));
    expect(host.querySelector("article")).toBeNull();
    expect(inputs.interpreter.interpret).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("replacing the interpreter or the configuration withdraws an accepted handoff without losing the original", async () => {
  const first = fictionalInterpreter(async () => ({ intent: "planifier" }));
  await setUpInterpretation(first, planBrief);
  await press(btn("Interpret selected text"));
  await press(btn("Show original for manual handoff"));
  expect(get<HTMLTextAreaElement>("#routing-original").value).toBe(
    originalText,
  );
  await mount(fictionalInterpreter(async () => ({ intent: "explorer" })));
  expect(host.querySelector("#routing-original")).toBeNull();
  expect(host.querySelector("article")).toBeNull();
  expect(get<HTMLTextAreaElement>("#routing-editor").value).toBe(originalText);
});

it("requires a locally trusted exact receipt and a separate affirmative action on the actual page; preserves the original and fixed eligible profile", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const f = fixture(),
    text = cases[0][0];
  const fetch = vi.fn(async () => Response.json({ intent: "planifier" }));
  vi.stubGlobal("fetch", fetch);
  const managed = new ManagedInterpreter(f.d, "fictional-owner");
  const checking = vi.spyOn(managed, "prepare");
  await mount({ read: sample, now: () => 150, interpreter: managed });
  await edit(originalText);
  await input(get("#routing-brief"), text);
  const proof = get<HTMLTextAreaElement>("#routing-proof");
  const preview = () => btn("Verify and preview without sending"),
    confirm = () => btn("Authorize and send these two messages once");
  async function prepare(value: unknown) {
    await input(proof, JSON.stringify(value));
    await press(preview());
    await act(async () => {
      await checking.mock.results.at(-1)?.value;
    });
  }
  await prepare(f.receipt(text + "!"));
  expect(confirm()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  await prepare(f.receipt(text));
  expect(confirm()).toBeDefined();
  expect(host.querySelectorAll("pre")).toHaveLength(2);
  await press(btn("Do not send"));
  expect(fetch).not.toHaveBeenCalled();
  await prepare(f.receipt(text));
  const destination = Array.from(host.querySelectorAll("label"))
    .find((l) => l.textContent?.trim() === "fixture")
    ?.querySelector("input");
  await press(destination);
  expect(confirm()).toBeUndefined();
  await prepare(f.receipt(text));
  const frozen = host.querySelector("pre")?.textContent;
  await act(async () => {
    const button = confirm();
    button?.click();
    button?.click();
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    "/v1/agent-routing/interpret",
    expect.objectContaining({ body: frozen }),
  );
  advice("project-planner");
  advice("Fixture shell");
  advice("Fixture model");
  advice("measured");
  await press(btn("Show original for manual handoff"));
  expect(get<HTMLTextAreaElement>("#routing-original").value).toBe(
    originalText,
  );
});

it("expires a managed preview confirmed just before its deadline without waiting for the reply", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("crypto", webcrypto);
    const f = fixture();
    const text = cases[0][0];
    const managed = new ManagedInterpreter(f.d, "fictional-owner");
    const checking = vi.spyOn(managed, "prepare");
    const pending = deferred();
    const fetch = vi.fn((_url: string, _init: RequestInit) => pending.promise);
    vi.stubGlobal("fetch", fetch);
    await mount({ ...routingInputs, interpreter: managed });
    await edit(originalText);
    await input(get("#routing-brief"), text);
    await input(get("#routing-proof"), JSON.stringify(f.receipt(text)));
    await press(btn("Verify and preview without sending"));
    await act(async () => {
      await checking.mock.results.at(-1)?.value;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(fetch).not.toHaveBeenCalled();
    await press(btn("Authorize and send these two messages once"));
    const signal = fetch.mock.calls[0]?.[1].signal;
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(signal?.aborted).toBe(true);
    advice("no longer current");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      pending.complete(Response.json({ intent: "planifier" }));
    });
    advice("no longer current");
    expect(btn("Show original for manual handoff")).toBeUndefined();
    expect(get<HTMLTextAreaElement>("#routing-editor").value).toBe(
      originalText,
    );
    await press(btn("Assess this request"));
    advice("Where may the original go?");
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("recommends the fifth custom profile for its declared activity, not its name, and permits only manual handoff while this lease and its observations remain valid", async () => {
  const id = "00000000-0000-4000-8000-000000000022";
  const definition = {
    name: "Field writer",
    activity: "design",
    destination: "Review desk",
    location: "remote",
    harness: "ChatGPT Web",
    model: "GPT-6.2 Sol",
    variant: "",
    reasoning: { kind: "fixed", value: "Medium" },
    persona: "Custom architect",
    capabilities: ["text"],
  };
  const lease = new CatalogueLease(
    {
      owner: "A",
      count: 1,
      profiles: [{ id, writeVersion: 3, materialRevision: 2, definition }],
    },
    "A",
    "view-A",
    beginLoad(),
  );
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<RouterPage lease={lease} />));
  expect(host.textContent).toContain("4 common starters + 1 personal");
  await edit(marker);
  await input(get("#routing-intent"), "design");
  await press(destination("Review desk"));
  await press(btn("Assess this request"));
  expect(btn("Show original for manual handoff")).toBeUndefined();
  const label = "Field writer (personal · ChatGPT Web)";
  await attest(label);
  advice("Recommended profile");
  advice("Custom architect");
  await press(btn("Show original for manual handoff"));
  expect(get<HTMLTextAreaElement>("#routing-original").value).toBe(marker);
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => lease.invalidate());
  expect(host.querySelector("#routing-original")).toBeNull();
  expect(btn("Show original for manual handoff")).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["en", "fr"])(
  "identifies each real hosted Ollama recipient and variant before attestation (%s)",
  async (language) => {
    await i18n.changeLanguage(language);
    const french = language === "fr";
    const make = (n: number) => ({
      id: "00000000-0000-4000-8000-00000000000" + n,
      materialRevision: 1,
      writeVersion: 1,
      definition: {
        name: "Twin",
        activity: "design",
        harness: "Ollama",
        model: "Fictional 8B",
        variant: "variant-" + n,
        destination: "Studio " + n,
        location: "remote",
        reasoning: { kind: "fixed", value: "Thinking on" },
        persona: "Architect " + n,
        capabilities: ["text"],
      },
    });
    const lease = new CatalogueLease(
      { owner: "A", count: 2, profiles: [make(1), make(2)] },
      "A",
      "view-A",
      beginLoad(),
    );
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    await act(async () => root.render(<RouterPage lease={lease} />));
    await edit(marker);
    await input(get("#routing-intent"), "design");
    await press(destination("Studio 1"));
    await press(destination("Studio 2"));
    await press(btn(i18n.t("router.assess")));
    const panel = (n: number) => {
      const fieldset = Array.from(host.querySelectorAll("fieldset")).find(
        (el) =>
          el.querySelector("legend")?.textContent?.includes("Studio " + n),
      );
      expect(fieldset?.querySelector("legend")?.textContent).toContain(
        "variant-" + n,
      );
      expect(fieldset?.querySelector("legend")?.textContent).toContain(
        "Architect " + n,
      );
      const selects = Array.from(fieldset?.querySelectorAll("select") ?? []);
      expect(selects[0]?.options[1]?.textContent).toContain(
        french ? "instance distante Ollama" : "hosted Ollama instance",
      );
      expect(selects[0]?.options[1]?.textContent).toContain("Studio " + n);
      expect(selects[0]?.textContent).not.toContain("ChatGPT");
      return selects;
    };
    const b = panel(2)[0];
    if (!b) {
      throw new Error("Missing recipient");
    }
    await input(b, "current");
    const controls = panel(2);
    for (const c of controls.slice(1)) {
      await input(c, "confirmed");
    }
    expect(panel(1)).toHaveLength(1);
    expect(panel(1)[0]?.value).toBe("");
    expect(host.querySelector("article h4")?.textContent).toContain("Twin");
    expect(host.querySelector("article")?.textContent).toContain("Architect 2");
    expect(network).not.toHaveBeenCalled();
  },
);
