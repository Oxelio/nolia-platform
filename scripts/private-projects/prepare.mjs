import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureDirectory, fixtureName, runFixed } from "./fixture-runtime.mjs";
/** Fresh private directory only; never rotate/replace a key on a restart. */
export function preparePrivateProjects(project) {
  const dir = fixtureDirectory(fixtureName(project));
  mkdirSync(dir, { mode: 0o700 });
  if (process.platform === "win32") {
    const me = runFixed("whoami", []);
    if (!/^[a-z\d_.-]+\\[a-z\d_. @-]+$/iu.test(me))
      throw new Error("Unable to identify installing account");
    runFixed("icacls", [
      dir,
      "/inheritance:r",
      "/grant:r",
      me + ":(OI)(CI)(F)",
      "*S-1-5-18:(OI)(CI)(F)",
    ]);
  }
  const material = {
    installation: randomUUID(),
    "pg-admin": randomBytes(32).toString("hex"),
    "pg-app": randomBytes(32).toString("hex"),
    "credential-key": randomBytes(32).toString("base64"),
    "forge-secret": randomBytes(48).toString("hex"),
    "forge-internal": randomBytes(64).toString("hex"),
    provisioner: randomBytes(32).toString("base64url") + "aA9!",
  };
  for (const [file, value] of Object.entries(material)) {
    writeFileSync(join(dir, file), value + "\n", { flag: "wx", mode: 0o600 });
  }
  return dir;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    preparePrivateProjects(fixtureName(process.argv[2]));
  } catch {
    console.error("Private project fixture preparation failed");
    process.exitCode = 1;
  }
}
