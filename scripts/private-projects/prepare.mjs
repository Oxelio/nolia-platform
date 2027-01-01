import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
/** Fresh private directory only; never rotate/replace a key on a restart. */
export function preparePrivateProjects(raw) {
  if (!raw || !isAbsolute(raw))
    throw new Error("Provide an absolute path for a new protected directory");
  const dir = resolve(raw);
  if (
    realpathSync(dirname(dir)) !== dirname(dir) ||
    lstatSync(dirname(dir)).isSymbolicLink()
  )
    throw new Error("Use a real private parent directory");
  mkdirSync(dir, { mode: 0o700 });
  if (process.platform === "win32") {
    const me = execFileSync("whoami", [], { encoding: "utf8" }).trim();
    execFileSync(
      "icacls",
      [
        dir,
        "/inheritance:r",
        "/grant:r",
        me + ":(OI)(CI)(F)",
        "*S-1-5-18:(OI)(CI)(F)",
      ],
      { stdio: "pipe" },
    );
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
  for (const [file, value] of Object.entries(material))
    writeFileSync(join(dir, file), value + "\n", { flag: "wx", mode: 0o600 });
  return dir;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  preparePrivateProjects(process.argv[2]);
