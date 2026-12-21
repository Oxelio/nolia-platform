// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import i18n from "#app/i18n";

import { initialFacts } from "./interaction";
import RouterPage from "./RouterPage";
import type { RoutingCatalogue } from "./routing-adapter";
import type { RoutingInputs } from "./routing-inputs";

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
async function mount(inputs?: RoutingInputs) {
  await act(async () => root.render(<RouterPage inputs={inputs} />));
}
it("does not assess on entry or invent a profile; localized editor offers only an honest empty result", async () => {
  await mount();
  expect(get<HTMLTextAreaElement>("textarea").value).toBe("");
  expect(host.querySelector("[aria-live]")?.textContent).toBe("");
  await edit("private");
  await press(btn("Assess this request"));
  advice("No verified match");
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
    await mount();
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
