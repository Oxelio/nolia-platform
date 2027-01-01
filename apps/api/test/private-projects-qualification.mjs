import { runQualification } from "./private-projects-qualification.test.mjs";
import { fixtureName } from "../../../scripts/private-projects/fixture-runtime.mjs";
try {
  await runQualification(fixtureName(process.argv[2]));
} catch {
  console.error("Private project qualification failed");
  process.exitCode = 1;
}
