import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const operator = "nolia-project-operator",
  org = "nolia-projects",
  service = "project-forge";
export function forgeContainer(project, composeFile) {
  if (!/^[a-z][a-z0-9-]{2,62}$/u.test(project))
    throw new Error("Specify an explicit Compose project name");
  const id = execFileSync(
    "docker",
    ["compose", "-p", project, "-f", composeFile, "ps", "-q", service],
    { encoding: "utf8" },
  ).trim();
  if (!/^[0-9a-f]{12,64}$/u.test(id))
    throw new Error("Running private project service not found");
  const { Config } = JSON.parse(
    execFileSync("docker", ["inspect", id], { encoding: "utf8" }),
  )[0];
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
export function localFetch(id) {
  return async (url, init = {}) => {
    const u = new URL(String(url));
    if (
      u.origin !== "http://project-forge:3000" ||
      !u.pathname.startsWith("/api/v1/")
    )
      throw new Error("Not an installation-local Forgejo request");
    const quote = (s) => JSON.stringify(s).replaceAll("\\u0000", "");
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
    const reply = execFileSync(
      "docker",
      [
        "exec",
        "-i",
        id,
        "curl",
        "--config",
        "-",
        "--write-out",
        "\n%{http_code}",
      ],
      {
        input: config.join("\n") + "\n",
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: 3e6,
      },
    );
    const pos = reply.lastIndexOf("\n"),
      status = Number(reply.slice(pos + 1));
    return new Response(status === 204 ? null : reply.slice(0, pos), {
      status,
    });
  };
}
export async function bootstrap(project, dir, composeFile) {
  if (!isAbsolute(dir))
    throw new Error("Use the existing absolute protected directory");
  const id = forgeContainer(project, composeFile);
  const secret = (f) => readFileSync(join(dir, f), "utf8").trim();
  const password = secret("provisioner"),
    marker = secret("installation");
  const fetcher = localFetch(id),
    base = "http://project-forge:3000/api/v1/",
    headers = {
      Authorization:
        "Basic " + Buffer.from(operator + ":" + password).toString("base64"),
      "Content-Type": "application/json",
    };
  let who = await fetcher(base + "user", { headers });
  const pinPath = join(dir, "org-id");
  if (who.status === 401 && !existsSync(pinPath)) {
    // stdin is private; never print credentials or place them on docker's host-side command line.
    execFileSync(
      "docker",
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
      { input: password + "\n", stdio: ["pipe", "pipe", "pipe"] },
    );
    who = await fetcher(base + "user", { headers });
  }
  if (who.status !== 200)
    throw new Error("Existing provisioner cannot be verified");
  const actual = await who.json();
  if (actual.login !== operator || actual.is_admin !== true)
    throw new Error("Not the configured provisioner");
  let response = await fetcher(base + "orgs/" + org, { headers });
  if (response.status === 404 && !existsSync(pinPath))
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
  if (existsSync(pinPath)) {
    if (secret("org-id") !== String(item.id))
      throw new Error("Pinned organization ID mismatch");
  } else {
    writeFileSync(pinPath, String(item.id) + "\n", { flag: "wx", mode: 0o444 });
    if (process.platform !== "win32") chmodSync(pinPath, 0o444);
  }
  return { id, marker, orgId: String(item.id) };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { marker, orgId } = await bootstrap(
    process.argv[2],
    process.argv[3],
    process.argv[4] ?? "deployment/private-projects/compose.yml",
  );
  console.log(
    "Verified private organization. Fresh installation marker=" +
      marker +
      " organization_id=" +
      orgId +
      ". No Nolia authorization was changed.",
  );
}
