import { it, vi } from "vitest";
vi.hoisted(() => {
  process.env.NOLIA239_ADAPTER_SUITE = "1";
});
import * as candidate from "./index.ts";
import { runDisposableQualification } from "../../../../../apps/api/test/private-projects-qualification.test.mjs";
it.skipIf(!process.env.IAM_INTEGRATION_DATABASE_URL)(
  "qualifies the real provider and SQL lifecycle, including role-bound credentials and both packaged modes",
  async () => {
    await runDisposableQualification(candidate);
  },
  360_000,
);
