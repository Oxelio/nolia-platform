import { expect, it } from "vitest";

import { Sha256AuditPseudonymizerAdapter } from "./sha256-audit-pseudonymizer.adapter.js";

it("preserves the SHA-256 reference of the original identifier bytes", () => {
  expect(
    new Sha256AuditPseudonymizerAdapter().reference(
      "00000000-0000-4000-8000-000000000001",
    ),
  ).toBe("11e594f481958c10e3015d0bf0447a22f068a8a647f475df15ce2c7ab4b8f3f1");
});
