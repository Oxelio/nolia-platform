import * as actual from "@nolia/agent-routing";
import { afterEach, expect, it, vi } from "vitest";

import { initialFacts, Interaction, readCatalogue } from "./interaction";
import { assessTask } from "./routing-adapter";
import { routingInputs } from "./routing-inputs";

vi.mock("@nolia/agent-routing", { spy: true });
afterEach(() => vi.clearAllMocks());
it("passes exactly the projected facts to the real use case, independently of draft, and a material answer changes the observed argument", () => {
  const inputs = { read: routingInputs.read, now: () => 7 },
    facts = initialFacts(),
    i = new Interaction();
  for (const draft of ["private-text-one", "another draft"]) {
    i.assess(draft, facts, inputs);
  }
  const altered = {
    ...facts,
    resource: "structured-fact-only",
    extra: "out-of-contract",
  };
  assessTask(altered, inputs.read(), 7);
  expect(vi.mocked(actual.assessRouting).mock.calls).toEqual([
    [{ answers: facts, catalogue: inputs.read(), at: 7 }],
    [{ answers: facts, catalogue: inputs.read(), at: 7 }],
    [
      {
        answers: { ...facts, resource: "structured-fact-only" },
        catalogue: inputs.read(),
        at: 7,
      },
    ],
  ]);
  expect(i.result?.decision).toMatchObject({
    kind: "clarify",
    question: "destination",
  });
});
it("never restores a result for a retired ticket or after input failure, revision changes or known expiry", () => {
  const i = new Interaction(),
    c = routingInputs.read();
  const t = i.invalidate();
  i.invalidate();
  i.accept(t, { kind: "unavailable", recheckAt: null }, c, "old");
  expect(i.result).toBeNull();
  const inputs = { read: () => c, now: () => 10 };
  i.accept(
    i.invalidate(),
    { kind: "no-match", reason: "unverified", recheckAt: 10 },
    c,
    "old",
  );
  expect(i.current(inputs)).toBe(false);
  expect(i.result).toBeNull();
  i.assess("private", initialFacts(), inputs);
  expect(
    i.current({ ...inputs, read: () => ({ ...c, revision: "new" }) }),
  ).toBe(false);
  const broken = {
    ...inputs,
    read: () => {
      throw new Error("not available");
    },
  };
  i.assess("private", initialFacts(), broken);
  expect(readCatalogue(broken).revision).toBe("");
  expect(i.result?.decision.kind).toBe("unavailable");
  i.reveal(broken);
  expect(i.result?.visible).toBe(false);
});
