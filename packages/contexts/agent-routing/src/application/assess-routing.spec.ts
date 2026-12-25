import { describe, expect, it } from "vitest";

import type {
  Answers,
  Attestation,
  Capability,
  Catalogue,
  Facet,
  Intent,
  Preference,
  Profile,
} from "./assess-routing.use-case.js";
import { assessRouting } from "./assess-routing.use-case.js";

const scope = { resource: "sample", action: "advice", purpose: "fixture" };
const facets: Facet[] = [
  "harness",
  "availability",
  "resource",
  "authority",
  "disclosure",
];
function profile(
  id: string,
  harness: string,
  model: string,
  effort: string,
  persona: string,
  capabilities: Capability[],
): Profile {
  return {
    id,
    harness,
    model,
    effort,
    persona,
    capabilities,
    account: "fixture-" + id,
    destination: id,
    location: id === "L" ? "local" : "remote",
    verifiers: Object.fromEntries(facets.map((f) => [f, id + " steward"])),
  };
}
const W = profile("W", "Web", "alpha@1", "low", "verifier", ["text"]),
  R = profile("R", "read-only cloud", "beta@1", "medium", "architect", [
    "text",
    "hosted",
    "read-only",
  ]),
  F = profile("F", "editing cloud", "beta@1", "medium", "fixer", [
    "text",
    "hosted",
    "edit",
    "unit",
  ]),
  L = profile("L", "local text", "gamma@1", "medium", "architect", ["text"]);
const profiles = [W, R, F, L];
const all = profiles.map((p) => p.id);
function attest(p: Profile, facet: Facet): Attestation {
  return {
    ...scope,
    profileId: p.id,
    account: p.account,
    destination: p.destination,
    facet,
    decision: "confirmed",
    source: p.id + " steward",
    reference: "synthetic:" + facet,
    observedAt: 100,
    expiresAt: 200,
  };
}
function cat(ps: readonly Profile[] = profiles): Catalogue {
  return {
    revision: "frozen",
    profiles: ps,
    evidence: ps.flatMap((p) => facets.map((f) => attest(p, f))),
  };
}
function answer(
  intent: Intent | null,
  required: Capability[],
  allowedDestinations = all,
  preferReadOnly = false,
): Answers {
  return {
    ...scope,
    intent,
    required,
    allowedDestinations,
    preferReadOnly,
    priority: null,
  };
}
interface Override {
  profileId: string;
  facet: Facet;
  state: "expired" | "denied" | "absent";
}
function change(c: Catalogue, o?: Override): Catalogue {
  if (!o) {
    return c;
  }
  return {
    ...c,
    evidence: c.evidence.flatMap((e) => {
      if (e.profileId !== o.profileId || e.facet !== o.facet) {
        return [e];
      }
      switch (o.state) {
        case "absent":
          return [];
        case "expired":
          return [{ ...e, expiresAt: 150 }];
        case "denied":
          return [{ ...e, decision: "denied" as const }];
      }
    }),
  };
}
const edit: Capability[] = ["hosted", "edit", "unit"];
const Runknown: Override = {
  profileId: "R",
  facet: "availability",
  state: "expired",
};
const cards: [string, Answers, string, Override?][] = [
  ["V1", answer("verify", ["text"]), "R:W"],
  ["V2", answer("other", ["hosted"], all, true), "R:R"],
  ["V3", answer("verify", ["simulator"]), "N:unsupported"],
  ["C1", answer("fix", edit), "R:F"],
  [
    "C2",
    answer("fix", edit),
    "N:unavailable",
    { profileId: "F", facet: "availability", state: "denied" },
  ],
  [
    "C3",
    answer("fix", edit),
    "Q:F.availability:F steward",
    { profileId: "F", facet: "availability", state: "expired" },
  ],
  ["A1", answer("design", ["text"]), "R:L,R"],
  [
    "A2",
    answer("design", ["hosted", "read-only"]),
    "Q:R.harness:R steward",
    { profileId: "R", facet: "harness", state: "absent" },
  ],
  ["S1", answer("design", ["text"], ["L"]), "R:L"],
  ["S2", answer("fix", edit, ["L"]), "N:forbidden"],
  ["S3", answer("fix", edit, ["F"]), "R:F"],
  ["V2-S", answer("other", ["hosted"], all, true), "R:F", Runknown],
  [
    "V2-H",
    answer("other", ["hosted", "read-only"]),
    "Q:R.availability:R steward",
    Runknown,
  ],
];
function orders<T>(values: readonly T[]): T[][] {
  return values.length
    ? values.flatMap((v, i) =>
        orders(values.filter((_, k) => k !== i)).map((rest) => [v, ...rest]),
      )
    : [[]];
}
type Result = ReturnType<typeof assessRouting>;
function observed(input: Answers, c: Catalogue, at = 150) {
  return label(assessRouting({ answers: input, catalogue: c, at }));
}
function label(r: Result) {
  switch (r.kind) {
    case "recommended":
      return "R:" + r.choices.map((p) => p.profile.id).join(",");
    case "confirm":
      return (
        "Q:" +
        r.checks
          .map((q) => q.profileId + "." + q.facet + ":" + q.verifier)
          .join(",")
      );
    case "no-match":
      return "N:" + r.reason;
    case "clarify":
      return "C:" + r.question;
    case "unavailable":
      return "U";
  }
}
// Expected preference reasons from #237-SYN1, kept separate from the evaluator.
// For recommendations, every displayed choice must have precisely these reasons.
const frozenReasons: Readonly<
  Record<
    string,
    { matches: readonly Preference[]; unmet: readonly Preference[] }
  >
> = {
  V1: { matches: ["persona"], unmet: [] },
  V2: { matches: ["read-only"], unmet: [] },
  C1: { matches: ["persona"], unmet: [] },
  A1: { matches: ["persona"], unmet: [] },
  S1: { matches: ["persona"], unmet: [] },
  S3: { matches: ["persona"], unmet: [] },
  "V2-S": { matches: [], unmet: ["read-only"] },
};
describe("#237 frozen outcomes, independent of catalogue display order", () => {
  for (const [id, a, expectation, o] of cards) {
    for (const order of orders(profiles)) {
      it(id + " " + order.map((p) => p.id).join(""), () => {
        const r = assessRouting({
          answers: a,
          catalogue: change(cat(order), o),
          at: 150,
        });
        expect(label(r)).toBe(expectation);
        if (r.kind === "recommended") {
          expect(r.choices).not.toHaveLength(0);
          for (const { matches, unmet } of r.choices) {
            expect({ matches, unmet }).toEqual(frozenReasons[id]);
          }
        }
      });
    }
  }
});
describe("private assessment decisions", () => {
  it("distinguishes an unanswered disclosure boundary from an explicit prohibition; asks only when material", () => {
    const t = answer("verify", ["text"]);
    expect(observed({ ...t, allowedDestinations: null }, cat())).toBe(
      "C:destination",
    );
    expect(observed({ ...t, allowedDestinations: [] }, cat())).toBe(
      "N:forbidden",
    );
    expect(
      observed(
        { ...t, required: ["simulator"], allowedDestinations: null },
        cat(),
      ),
    ).toBe("N:unsupported");
  });
  const a = answer("verify", ["text"], ["W"]);
  it.each([
    ["harness", "unsupported"],
    ["availability", "unavailable"],
    ["resource", "forbidden"],
    ["authority", "forbidden"],
    ["disclosure", "forbidden"],
  ] as const)(
    "reports the permitted profile’s %s denial, regardless of out-of-scope profiles",
    (facet, reason) => {
      const task = answer("explore", ["text"], ["L"]);
      for (const ps of [[L], [L, W], [W, L]]) {
        expect(
          assessRouting({
            answers: task,
            catalogue: change(cat(ps), {
              profileId: "L",
              facet,
              state: "denied",
            }),
            at: 150,
          }),
        ).toEqual({ kind: "no-match", reason, recheckAt: 200 });
      }
    },
  );
  it("requires current scope including authority, resource, disclosure and intended purpose", () => {
    for (const patch of [
      { resource: "wrong" },
      { action: "other" },
      { purpose: "other" },
      { account: "other" },
      { destination: "other" },
      { invalidated: true },
      { observedAt: 170 },
    ]) {
      const e = cat([W]);
      expect(
        observed(a, {
          ...e,
          evidence: e.evidence.map((r) =>
            r.facet === "authority" ? { ...r, ...patch } : r,
          ),
        }),
      ).toBe("Q:W.authority:W steward");
    }
    expect(
      observed(
        a,
        change(cat([W]), {
          profileId: "W",
          facet: "authority",
          state: "denied",
        }),
      ),
    ).toBe("N:forbidden");
  });
  it("treats a conflict as unknown; withdraws exactly at expiry", () => {
    const c = cat([W]);
    expect(
      observed(a, {
        ...c,
        evidence: [
          ...c.evidence,
          { ...attest(W, "resource"), decision: "denied" },
        ],
      }),
    ).toBe("Q:W.resource:W steward");
    expect(observed(a, c, 199)).toBe("R:W");
    expect(observed(a, c, 200)).toContain("Q:W.harness");
  });
  it("reports no verified match when there is no actionable verifier", () => {
    const { verifiers: _unused, ...p } = W;
    expect(observed(a, { ...cat([p]), evidence: [] })).toBe("N:unverified");
  });
  it("names an actionable fact, discloses an unowned unknown, and still gives a known denial precedence", () => {
    const c = cat([{ ...W, verifiers: { availability: "fixture operator" } }]);
    const evidence = c.evidence.filter(
      (e) => e.facet !== "availability" && e.facet !== "resource",
    );
    expect(
      assessRouting({ answers: a, catalogue: { ...c, evidence }, at: 150 }),
    ).toMatchObject({
      kind: "confirm",
      checks: [
        { profileId: "W", facet: "availability", verifier: "fixture operator" },
        { profileId: "W", facet: "resource", verifier: null },
      ],
    });
    expect(
      observed(a, {
        ...c,
        evidence: evidence.map((e) =>
          e.facet === "disclosure" ? { ...e, decision: "denied" } : e,
        ),
      }),
    ).toBe("N:forbidden");
  });
  it("distinguishes empty, isolated malformed, duplicates and unusable input", () => {
    const bad = { ...W, id: "bad", model: "" };
    expect(observed(a, cat([]))).toBe("N:empty");
    expect(observed(a, cat([W, bad]))).toBe("R:W");
    expect(observed(a, cat([bad]))).toBe("U");
    expect(observed(a, cat([W, W]))).toBe("U");
    expect(observed({ ...a, purpose: "" }, cat())).toBe("U");
    expect(observed(a, cat(), NaN)).toBe("U");
    const c = cat([W]);
    expect(observed(a, { ...c, revision: "" })).toBe("U");
    expect(
      observed(a, {
        ...c,
        evidence: [{ ...attest(W, "resource"), source: "" }],
      }),
    ).toBe("U");
  });
  it("asks for unanswered scope only when there is a compatible catalogue candidate", () => {
    const partial = { ...a, purpose: null };
    expect(observed(partial, cat([]))).toBe("N:empty");
    expect(observed(partial, cat([W]))).toBe("C:purpose");
    expect(observed({ ...partial, allowedDestinations: [] }, cat([W]))).toBe(
      "N:forbidden",
    );
    expect(observed(partial, { ...cat([]), revision: "" })).toBe("U");
    expect(observed({ ...a, purpose: "" }, cat([]))).toBe("U");
  });
  it("compares competing preferences, follows a priority, and never asks about an immaterial choice", () => {
    const task = answer("fix", ["hosted"], all, true);
    expect(observed(task, cat())).toBe("C:priority");
    expect(observed({ ...task, priority: "persona" }, cat())).toBe("R:F");
    expect(observed({ ...task, priority: "read-only" }, cat())).toBe("R:R");
    expect(observed({ ...task, required: edit }, cat())).toBe("R:F");
    const r = assessRouting({
      answers: { ...task, required: edit },
      catalogue: cat(),
      at: 150,
    });
    expect(r.kind === "recommended" && r.choices[0]?.unmet).toEqual([
      "read-only",
    ]);
  });
  it("asks the material intent without guessing from a draft; something else is not forced into a role", () => {
    const ps = [
      { ...W, persona: "idea-analyst" },
      { ...L, persona: "project-planner" },
    ];
    const t = answer(null, ["text"]);
    expect(observed(t, cat(ps))).toBe("C:intent");
    expect(observed({ ...t, intent: "explore" }, cat(ps))).toBe("R:W");
    expect(observed({ ...t, intent: "plan" }, cat(ps))).toBe("R:L");
    expect(observed({ ...t, intent: "other" }, cat(ps))).toBe("R:L,W");
    expect(observed(t, cat([W]))).toBe("R:W");
  });
});

describe("first material time boundary, for every kind of advice", () => {
  const task = answer("verify", ["text"], ["W"]);
  const run = (c: Catalogue, at: number, a = task) =>
    assessRouting({ answers: a, catalogue: c, at });
  const w = cat([W]);
  it.each([
    ["availability", "unavailable"],
    ["authority", "forbidden"],
    ["harness", "unsupported"],
  ] as const)(
    "expires a dated %s denial exactly, not unrelated observations",
    (facet, reason) => {
      const catalogue = {
        ...w,
        evidence: [
          ...w.evidence.map((e) =>
            e.facet === facet
              ? { ...e, decision: "denied" as const, expiresAt: 170 }
              : e,
          ),
          { ...attest(W, "resource"), expiresAt: 151, resource: "other" },
          { ...attest(W, "resource"), expiresAt: 152, invalidated: true },
          // This expires before 170. The still-active denial gives the same outcome.
          { ...attest(W, "disclosure"), expiresAt: 153 },
        ],
      };
      expect(run(catalogue, 150)).toMatchObject({
        kind: "no-match",
        reason,
        recheckAt: 170,
      });
      expect(run(catalogue, 169)).toMatchObject({
        kind: "no-match",
        reason,
        recheckAt: 170,
      });
      expect(run(catalogue, 170)).toMatchObject({
        kind: "confirm",
        checks: [{ facet, verifier: "W steward" }],
      });
    },
  );
  it("expires a conflict; a future observation can end even an unowned no-verified-match", () => {
    const conflict = {
      ...w,
      evidence: [
        ...w.evidence,
        {
          ...attest(W, "authority"),
          decision: "denied" as const,
          expiresAt: 160,
        },
      ],
    };
    expect(run(conflict, 159)).toMatchObject({
      kind: "confirm",
      recheckAt: 160,
    });
    expect(run(conflict, 160)).toMatchObject({
      kind: "recommended",
      recheckAt: 200,
    });
    const c = cat([{ ...W, verifiers: {} }]);
    const future = {
      ...c,
      evidence: c.evidence.map((e) =>
        e.facet === "resource" ? { ...e, observedAt: 160 } : e,
      ),
    };
    expect(run(future, 159)).toMatchObject({
      kind: "no-match",
      reason: "unverified",
      checks: [{ facet: "resource", verifier: null }],
      recheckAt: 160,
    });
    expect(run(future, 160)).toMatchObject({
      kind: "recommended",
      recheckAt: 200,
    });
    expect(run(future, 200)).toMatchObject({
      kind: "no-match",
      reason: "unverified",
      recheckAt: null,
    });
  });
  it("times evidence-dependent clarifications but not immutable mismatches", () => {
    const noOwner = cat([{ ...W, verifiers: {} }]);
    const askWhere = { ...task, allowedDestinations: null };
    expect(run(noOwner, 199, askWhere)).toMatchObject({
      kind: "clarify",
      question: "destination",
      recheckAt: 200,
    });
    expect(run(noOwner, 200, askWhere)).toMatchObject({
      kind: "no-match",
      reason: "unverified",
      recheckAt: null,
    });
    expect(run(w, 150, { ...task, allowedDestinations: [] })).toEqual({
      kind: "no-match",
      reason: "forbidden",
      recheckAt: null,
    });
    expect(run(w, 150, { ...task, required: ["simulator"] })).toEqual({
      kind: "no-match",
      reason: "unsupported",
      recheckAt: null,
    });
    const timed = cat([R, F]);
    const c = {
      ...timed,
      evidence: timed.evidence.map((e) =>
        e.profileId === "R" ? { ...e, expiresAt: 160 } : e,
      ),
    };
    for (const [a, question] of [
      [answer("fix", ["hosted"], all, true), "priority"],
      [answer(null, ["hosted"]), "intent"],
    ] as const) {
      expect(run(c, 159, a)).toMatchObject({
        kind: "clarify",
        question,
        recheckAt: 160,
      });
      expect(run(c, 160, a)).toMatchObject({ kind: "recommended" });
    }
  });
});
