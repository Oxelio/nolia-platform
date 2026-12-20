import type {
  Attestation,
  Catalogue,
  Facet,
  Profile,
} from "@nolia/agent-routing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountPrivatePage } from "./private-page.js";
import { AdviceSession } from "./session.js";

const scope = {
  resource: "pasted text",
  action: "advise",
  purpose: "private advice",
};
const profile: Profile = {
  id: "Profile A",
  harness: "Demo web",
  model: "alpha@1",
  effort: "low",
  persona: "verifier",
  destination: "Team A",
  account: "demo",
  location: "remote",
  capabilities: ["text"],
  verifiers: { resource: "Owner A" },
};
const facets: Facet[] = [
  "harness",
  "availability",
  "resource",
  "authority",
  "disclosure",
];
function catalogue(profiles: Profile[]): Catalogue {
  return {
    revision: "unit",
    profiles,
    evidence: profiles.flatMap((p) =>
      facets.map((facet): Attestation => ({
        ...scope,
        account: p.account,
        profileId: p.id,
        destination: p.destination,
        facet,
        decision: "confirmed",
        source: "fixture",
        reference: "synthetic",
        observedAt: 100,
        expiresAt: 200,
      })),
    ),
  };
}
function click(t: string) {
  const b = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === t,
  );
  if (!b) {
    throw Error("Missing button: " + t);
  }
  b.click();
}
function field<T extends HTMLInputElement | HTMLSelectElement>(
  label: string,
): T {
  const wrapper = [...document.querySelectorAll("label")].find(
    (l) => l.firstChild?.textContent === label || l.textContent === label,
  );
  const el = wrapper?.querySelector<T>("select,input");
  if (!el) {
    throw Error("Missing field: " + label);
  }
  return el;
}
function area(id: string) {
  return document.querySelector<HTMLTextAreaElement>("#" + id);
}
function edit(value: string) {
  const e = area("original");
  if (!e) {
    throw Error("Missing editor");
  }
  e.value = value;
  e.dispatchEvent(new Event("input", { bubbles: true }));
}
function allow() {
  for (const b of document.querySelectorAll<HTMLInputElement>(
    "fieldset input[type=checkbox]",
  )) {
    if (b.value.startsWith("Team")) {
      b.click();
    }
  }
}
const choose = (v: string) => {
  field<HTMLSelectElement>("Intended activity").value = v;
};
let dispose: (() => void) | undefined;
function start(data: Catalogue) {
  document.body.replaceChildren();
  let snapshot = data,
    notify: () => void = () => undefined;
  dispose = mountPrivatePage(document.body, {
    read: () => snapshot,
    subscribe: (fn) => {
      notify = fn;
      return () => undefined;
    },
  });
  return (next: Catalogue, silent = false) => {
    snapshot = next;
    if (!silent) {
      notify();
    }
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(150);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});
describe("private editor and handoff", () => {
  it("does not mistake an unanswered destination for denial or consent", () => {
    start(catalogue([profile]));
    edit("request");
    click("Get private advice");
    expect(document.querySelector("h2")?.textContent).toBe(
      "Where may the original go?",
    );
    field<HTMLInputElement>("Do not disclose to any destination").click();
    click("Get private advice");
    expect(document.body.textContent).toContain("not permitted");
  });
  it("does not claim a fictional entry at normal startup; an empty editor remains a labelled question", () => {
    start(catalogue([]));
    click("Get private advice");
    expect(document.activeElement).toBe(area("original"));
    edit("Draft");
    click("Get private advice");
    expect(document.body.textContent).toContain(
      "No profiles have been admitted",
    );
    expect(area("handoff")).toBeNull();
  });
  it("shows all fixed settings, keeps the browser-captured original, and withdraws on edit including undo", () => {
    start(catalogue([profile]));
    allow();
    edit("  résumé\r\n\tline  \n\nfin\n");
    click("Get private advice");
    for (const value of [
      profile.harness,
      profile.model,
      profile.effort,
      profile.persona,
    ]) {
      expect(document.querySelector("article")?.textContent).toContain(value);
    }
    click("Show original for manual handoff");
    const original = area("original")?.value ?? "";
    expect(area("handoff")?.value).toBe(original);
    edit(original + "!");
    edit(original);
    expect(area("handoff")).toBeNull();
    expect(document.querySelector("article")).toBeNull();
  });
  it("withdraws on a timer or immediately before an offer, even with no edit", () => {
    start(catalogue([profile]));
    allow();
    edit("x");
    click("Get private advice");
    vi.advanceTimersByTime(51);
    expect(document.body.textContent).toContain("expired");
    vi.setSystemTime(150);
    click("Get private advice");
    vi.setSystemTime(200);
    click("Show original for manual handoff");
    expect(area("handoff")).toBeNull();
  });
  it("rechecks the evidence itself before handoff, even when the revision is unchanged", () => {
    const data = catalogue([profile]);
    const update = start(data);
    allow();
    edit("request");
    click("Get private advice");
    update(
      {
        ...data,
        evidence: data.evidence.filter((e) => e.facet !== "disclosure"),
      },
      true,
    );
    click("Show original for manual handoff");
    expect(document.body.textContent).toContain("evidence changed");
    expect(area("handoff")).toBeNull();
  });
  it("keeps a tie unselected and checks a new snapshot at choice and return", () => {
    const q = { ...profile, id: "Profile B", destination: "Team B" };
    const c = catalogue([profile, q]),
      update = start(c);
    edit("x");
    allow();
    choose("other");
    click("Get private advice");
    expect(document.body.textContent).toContain("Equally suitable");
    expect(document.body.textContent).not.toContain("Show original");
    click("Choose Profile B");
    click("Show original for manual handoff");
    expect(area("handoff")?.value).toBe("x");
    update({ ...c, revision: "2" }, true);
    window.dispatchEvent(new Event("focus"));
    expect(area("handoff")).toBeNull();
    click("Get private advice");
    update({ ...c, revision: "3" }, true);
    click("Choose Profile A");
    expect(document.querySelector("article")).toBeNull();
  });
  it("differentiates incomplete facts, competing priorities, unknowns, no verified match and malformed data", () => {
    const fixer = { ...profile, id: "F", persona: "fixer" },
      architect = {
        ...profile,
        id: "R",
        persona: "architect",
        destination: "Team R",
        capabilities: ["text", "read-only"] as const,
      };
    const c = catalogue([fixer, architect]);
    const update = start(c);
    allow();
    edit("x");
    click("Get private advice");
    expect(document.body.textContent).toContain("What do you want to do?");
    choose("fix");
    field<HTMLInputElement>("Prefer a read-only environment").click();
    click("Get private advice");
    expect(document.body.textContent).toContain(
      "Which preference matters more?",
    );
    field<HTMLSelectElement>("If preferences compete").value = "persona";
    click("Get private advice");
    expect(document.querySelector("article")?.textContent).toContain("fixer");
    const one = catalogue([profile]);
    update({
      ...one,
      evidence: one.evidence.filter((e) => e.facet !== "resource"),
    });
    allow();
    field<HTMLInputElement>("Named resource").value = "";
    click("Get private advice");
    expect(document.body.textContent).toContain("Name the resource");
    field<HTMLInputElement>("Named resource").value = "pasted text";
    const dest = document.querySelector<HTMLInputElement>(
      'input[value="Team A"]',
    );
    if (dest && !dest.checked) {
      dest.click();
    }
    click("Get private advice");
    expect(document.body.textContent).toContain("Needs confirmation");
    update({ ...c, profiles: [{ ...profile, verifiers: {} }], evidence: [] });
    click("Get private advice");
    expect(document.body.textContent).toContain("No verified match");
    update({ ...c, profiles: [{ ...profile, model: "" }] });
    click("Get private advice");
    expect(document.body.textContent).toContain("Assessment unavailable");
  });
  it("a stale ticket cannot resurrect advice after changing the draft back", () => {
    const s = new AdviceSession();
    const first = s.begin();
    s.invalidate();
    const current = s.begin();
    expect(s.accept(first, { kind: "unavailable", recheckAt: null }, "a")).toBe(
      false,
    );
    expect(
      s.accept(
        current,
        { kind: "no-match", reason: "empty", recheckAt: null },
        "b",
      ),
    ).toBe(true);
    expect(s.choose("bad")).toBe(false);
    expect(s.handoffAllowed()).toBe(false);
  });
});

describe("time-bound negative advice", () => {
  const data = catalogue([profile]);
  it.each(["timer", "focus", "pageshow", "visibilitychange"])(
    "withdraws a dated denial on %s and offers no stale handoff",
    (event) => {
      start({
        ...data,
        evidence: data.evidence.map((e) =>
          e.facet === "resource"
            ? { ...e, decision: "denied", expiresAt: 170 }
            : e,
        ),
      });
      allow();
      edit("synthetic");
      click("Get private advice");
      vi.advanceTimersByTime(19);
      expect(document.querySelector("h2")?.textContent).toBe("No match");
      if (event === "timer") {
        vi.advanceTimersByTime(1);
      } else {
        vi.setSystemTime(170);
        (event === "visibilitychange" ? document : window).dispatchEvent(
          new Event(event),
        );
      }
      expect(document.querySelector("h2")).toBeNull();
      expect(document.body.textContent).toContain("Advice expired");
      expect(area("handoff")).toBeNull();
      click("Get private advice");
      expect(document.querySelector("h2")?.textContent).toBe(
        "Needs confirmation",
      );
      expect(document.body.textContent).toContain(
        "resource must be checked by Owner A",
      );
      expect(document.body.textContent).not.toContain(
        "Show original for manual handoff",
      );
    },
  );
  it("shows both known and unowned checks, then withdraws confirmation at its next change", () => {
    start({
      ...data,
      evidence: data.evidence
        .filter((e) => e.facet !== "authority")
        .map((e) => (e.facet === "resource" ? { ...e, observedAt: 170 } : e)),
    });
    allow();
    edit("synthetic");
    click("Get private advice");
    const result = document.querySelector("#advice");
    expect(result?.textContent).toContain(
      "resource must be checked by Owner A",
    );
    expect(result?.textContent).toContain(
      "authority remains unknown; no verifier",
    );
    expect(result?.querySelector("article,button")).toBeNull();
    vi.advanceTimersByTime(20);
    expect(document.body.textContent).toContain("Advice expired");
    click("Get private advice");
    expect(result?.textContent).toContain("No verified match");
    expect(result?.textContent).toContain("authority remains unknown");
    vi.advanceTimersByTime(30);
    expect(result?.textContent).toContain("Advice expired");
    expect(area("handoff")).toBeNull();
  });
});
