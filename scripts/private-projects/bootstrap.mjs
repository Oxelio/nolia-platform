import { chmodSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  compose,
  docker,
  fixtureName,
  containerId,
  requireFixtureDirectory,
  readSecret,
} from "./fixture-runtime.mjs";
import { fileURLToPath } from "node:url";
const operator = "nolia-project-operator",
  org = "nolia-projects",
  service = "project-forge";
export function forgeContainer(project) {
  const name = fixtureName(project);
  const id = containerId(compose(name, ["ps", "-q", service]));
  const { Config } = JSON.parse(docker(name, ["inspect", id]))[0];
  if (
    Config.Labels["com.docker.compose.project"] !== project ||
    Config.Labels["com.docker.compose.service"] !== service ||
    !Config.Image.endsWith(
      "@sha256:bdd1a2a2f684d323e865dfcfa0344ce2c84a9b2a0565b7721d18b1ca79080749",
    )
  )
    throw new Error("Private project service identity mismatch");
  return id;
}
export function localFetch(project, id) {
  const name = fixtureName(project),
    validatedId = containerId(id);
  if (validatedId !== forgeContainer(name)) {
    throw new Error("Not the disposable provider");
  }
  return async (url, init = {}) => {
    const u = new URL(String(url));
    if (
      u.origin !== "http://project-forge:3000" ||
      !u.pathname.startsWith("/api/v1/")
    )
      throw new Error("Not an installation-local Forgejo request");
    const quote = (s) => JSON.stringify(s).replaceAll(String.raw`\u0000`, "");
    const config = [
      "silent",
      "max-time = 10",
      "request = " + quote(init.method ?? "GET"),
      "url = " + quote("http://127.0.0.1:3000" + u.pathname + u.search),
    ];
    for (const [k, v] of Object.entries(init.headers ?? {})) {
      if (/[\r\n]/u.test(k + v)) throw new Error("Invalid HTTP header");
      config.push("header = " + quote(k + ": " + v));
    }
    if (init.body) config.push("data-binary = " + quote(String(init.body)));
    const reply = docker(
      name,
      [
        "exec",
        "-i",
        validatedId,
        "curl",
        "--config",
        "-",
        "--write-out",
        String.raw`\n%{http_code}`,
      ],
      { input: config.join("\n") + "\n", preserveWhitespace: true },
    );
    const pos = reply.lastIndexOf("\n"),
      status = Number(reply.slice(pos + 1));
    return new Response(status === 204 ? null : reply.slice(0, pos), {
      status,
    });
  };
}
export async function bootstrap(project) {
  const name = fixtureName(project),
    dir = requireFixtureDirectory(name),
    id = forgeContainer(name);
  const secret = (key, optional = false) => readSecret(name, key, optional);
  const password = secret("provisioner"),
    marker = secret("installation");
  const fetcher = localFetch(name, id),
    base = "http://project-forge:3000/api/v1/",
    headers = {
      Authorization:
        "Basic " + Buffer.from(operator + ":" + password).toString("base64"),
      "Content-Type": "application/json",
    };
  let who = await fetcher(base + "user", { headers });
  const pinPath = join(dir, "org-id"),
    existingPin = secret("org-id", true);
  if (who.status === 401 && existingPin === null) {
    // stdin is private; never print credentials or place them on docker's host-side command line.
    docker(
      name,
      [
        "exec",
        "-i",
        "--user",
        "git",
        "--env",
        "HOME=/data/git",
        id,
        "/bin/sh",
        "-eu",
        "-c",
        'IFS= read -r pw; forgejo --work-path /data/forge --config /data/forge/conf/app.ini admin user create --username nolia-project-operator --password "$pw" --email provisioner@projects.invalid --admin --must-change-password=false >/dev/null',
      ],
      { input: password + "\n" },
    );
    who = await fetcher(base + "user", { headers });
  }
  if (who.status !== 200)
    throw new Error("Existing provisioner cannot be verified");
  const actual = await who.json();
  if (actual.login !== operator || actual.is_admin !== true)
    throw new Error("Not the configured provisioner");
  let response = await fetcher(base + "orgs/" + org, { headers });
  if (response.status === 404 && existingPin === null)
    response = await fetcher(base + "orgs", {
      method: "POST",
      headers,
      body: JSON.stringify({
        username: org,
        visibility: "private",
        description: "nolia-installation:" + marker,
      }),
    });
  if (![200, 201].includes(response.status))
    throw new Error("Installation organization unavailable");
  const item = await response.json();
  if (
    item.username !== org ||
    item.visibility !== "private" ||
    item.description !== "nolia-installation:" + marker ||
    !Number.isSafeInteger(item.id) ||
    item.id < 1
  )
    throw new Error("Installation organization binding mismatch");
  if (existingPin !== null) {
    if (existingPin !== String(item.id))
      throw new Error("Pinned organization ID mismatch");
  } else {
    writeFileSync(pinPath, String(item.id) + "\n", { flag: "wx", mode: 0o400 });
    if (process.platform !== "win32") chmodSync(pinPath, 0o400);
  }
  return { id, marker, orgId: String(item.id) };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await bootstrap(fixtureName(process.argv[2]));
    console.log("Verified private organization; no authorization changed.");
  } catch {
    console.error("Private project fixture bootstrap failed");
    process.exitCode = 1;
  }
}
