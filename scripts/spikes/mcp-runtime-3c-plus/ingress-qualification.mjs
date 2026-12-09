import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [webImage, nodeImage = "node:26.8.1-alpine3.24"] = process.argv.slice(2);
assert.ok(webImage, "Pass the Web image built from apps/web/Dockerfile");
const prefix = `work254-${process.pid}`;
const peers = [`${prefix}-a`, `${prefix}-b`];
const web = `${prefix}-web`;
const candidate = `${prefix}-candidate`;
const marker = "SYNTHETIC_254_INGRESS";
const metadata = "/.well-known/oauth-protected-resource/mcp";
const dock = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
const port = (name, containerPort) =>
  Number(dock("port", name, `${containerPort}/tcp`).match(/:(\d+)$/)[1]);
const scratch = await mkdtemp(join(tmpdir(), "work254-ingress-"));
const logs = [];

async function counts() {
  const values = await Promise.all(
    peers.map(async (name) =>
      (await fetch(`http://127.0.0.1:${port(name, 3000)}/counts`)).json(),
    ),
  );
  return {
    received: values.reduce((total, value) => total + value.received, 0),
    admissions: values.reduce((total, value) => total + value.admissions, 0),
    last: values.map((value) => value.last),
  };
}

function request(target, path, headers, method = "GET") {
  return new Promise((resolve, reject) => {
    const socket = connect(target, "127.0.0.1", () => {
      socket.write(
        [
          `${method} ${path} HTTP/1.1`,
          "Host: issuer.example.test",
          "Connection: close",
          ...headers,
          "",
          "",
        ].join("\r\n"),
      );
    });
    let response = "";
    socket.setTimeout(5000, () =>
      socket.destroy(new Error("Fixture request timed out")),
    );
    socket.setEncoding("utf8").on("data", (chunk) => {
      response += chunk;
    });
    socket.on("error", reject);
    socket.on("end", () => {
      const top = response.split("\r\n\r\n")[0];
      resolve({
        status: Number(/^HTTP\/1\.[01] (\d+)/.exec(top)?.[1]),
        challenge: /\r\nwww-authenticate: ([^\r]+)/i.exec(top)?.[1],
      });
    });
  });
}

async function waitForWeb(name) {
  const target = port(name, 8080);
  for (let attempt = 0; attempt < 30; attempt++) {
    if ((await request(target, "/", []).catch(() => null))?.status === 200)
      return target;
    await delay(200);
  }
  throw new Error("Web readiness timed out");
}

async function probe(
  label,
  target,
  path,
  headers,
  expected,
  received,
  admissions,
  disposition,
  method,
) {
  const before = await counts();
  const result = await request(target, path, headers, method);
  const after = await counts();
  assert.equal(result.status, expected, label);
  assert.equal(after.received - before.received, received, label);
  assert.equal(after.admissions - before.admissions, admissions, label);
  assert.equal(
    result.challenge,
    disposition === "missing"
      ? "Bearer"
      : disposition === "unusable"
        ? 'Bearer error="invalid_token"'
        : undefined,
    label,
  );
  if (disposition) assert.ok(after.last.includes(disposition), label);
  console.log(
    `PASS ${label}: HTTP ${expected}, upstream=${received}, admission=${admissions}`,
  );
}

try {
  console.log(
    dock(
      "image",
      "inspect",
      webImage,
      "--format",
      "{{.Id}} {{.Os}}/{{.Architecture}}",
    ),
  );
  const version = execFileSync(
    "docker",
    ["run", "--rm", "--entrypoint", "sh", webImage, "-c", "nginx -v 2>&1"],
    { encoding: "utf8" },
  ).trim();
  assert.equal(version, "nginx version: nginx/1.31.3");
  console.log(version);
  dock("network", "create", prefix);
  for (const name of peers) {
    dock(
      "create",
      "--name",
      name,
      "--network",
      prefix,
      "--network-alias",
      "api",
      "--publish",
      "127.0.0.1::3000",
      nodeImage,
      "node",
      "/ingress-upstream.mjs",
    );
    dock(
      "cp",
      fileURLToPath(new URL("./ingress-upstream.mjs", import.meta.url)),
      `${name}:/ingress-upstream.mjs`,
    );
    dock("start", name);
  }
  console.log(dock("exec", peers[0], "node", "--version"));
  dock(
    "run",
    "-d",
    "--name",
    web,
    "--network",
    prefix,
    "--publish",
    "127.0.0.1::8080",
    webImage,
  );
  const target = await waitForWeb(web);
  const valid = `Authorization: Bearer ${marker}_VALID`;
  const other = `Bearer ${marker}_OTHER`;
  await probe("single valid", target, "/mcp", [valid], 204, 1, 1, "valid");
  await probe("missing", target, "/mcp", [], 401, 1, 1, "missing");
  await probe(
    "single malformed",
    target,
    "/mcp",
    [`Authorization: ${marker}`],
    401,
    1,
    1,
    "unusable",
  );
  await probe(
    "comma-combined single",
    target,
    "/mcp",
    [`${valid}, ${other}`],
    401,
    1,
    1,
    "unusable",
  );
  await probe(
    "different duplicate",
    target,
    "/mcp",
    [valid, `Authorization: ${other}`],
    400,
    0,
    0,
  );
  await probe("identical duplicate", target, "/mcp", [valid, valid], 400, 0, 0);
  const mixed = valid.replace("Authorization", "aUthOriZAtIOn");
  await probe(
    "mixed casing duplicate",
    target,
    "/mcp",
    [valid, mixed],
    400,
    0,
    0,
  );
  await probe(
    "empty before credential",
    target,
    "/mcp",
    ["Authorization:", valid],
    400,
    0,
    0,
  );
  await probe(
    "public metadata duplicate",
    target,
    metadata,
    [valid, mixed],
    400,
    0,
    0,
  );
  await probe(
    "public metadata without admission",
    target,
    metadata,
    [],
    204,
    1,
    0,
  );
  await probe(
    "direct Node duplicate",
    port(peers[0], 3000),
    "/mcp",
    [valid, mixed],
    400,
    1,
    0,
  );
  for (const header of ["Mcp-Method", "Mcp-Name", "Mcp-Protocol-Version"]) {
    await probe(
      `repeated ${header}`,
      target,
      "/mcp",
      [valid, `${header}: first`, `${header}: second`],
      400,
      1,
      0,
    );
  }
  const retry = [valid, "X-Qualification-Retry: yes"];
  for (const path of ["/mcp", metadata]) {
    await probe(
      `baseline retries upstream disconnect on ${path}`,
      target,
      path,
      retry,
      502,
      2,
      0,
    );
    // Both peers are marked unavailable for Nginx's default fail_timeout.
    if (path === "/mcp") await delay(11_000);
  }
  const config = dock("exec", web, "cat", "/etc/nginx/nginx.conf");
  const location = /(location ~ \^\/\(mcp\|[^\n]+\n)/;
  assert.match(config, location);
  const overlay = config.replace(
    location,
    "$1            proxy_next_upstream off;\n",
  );
  const overlayPath = join(scratch, "candidate.conf");
  await writeFile(overlayPath, overlay);
  dock(
    "create",
    "--name",
    candidate,
    "--network",
    prefix,
    "--publish",
    "127.0.0.1::8080",
    webImage,
    "nginx",
    "-c",
    "/tmp/candidate.conf",
    "-g",
    "daemon off;",
  );
  dock("cp", overlayPath, `${candidate}:/tmp/candidate.conf`);
  dock("start", candidate);
  const candidatePort = await waitForWeb(candidate);
  for (const path of ["/mcp", metadata]) {
    await probe(
      `candidate disables retry on ${path}`,
      candidatePort,
      path,
      retry,
      502,
      1,
      0,
    );
  }
  await delay(11_000);
  await probe(
    "candidate disables retry on POST /mcp",
    candidatePort,
    "/mcp",
    [...retry, "Content-Length: 0"],
    502,
    1,
    0,
    undefined,
    "POST",
  );
  for (const [name, configPath] of [
    [web, "/etc/nginx/nginx.conf"],
    [candidate, "/tmp/candidate.conf"],
  ]) {
    const check = dock(
      "exec",
      name,
      "sh",
      "-c",
      `nginx -t -c ${configPath} 2>&1`,
    );
    dock(
      "exec",
      name,
      "sh",
      "-c",
      "test ! -e /tmp/nginx_access.log && test ! -e /tmp/nginx_error.log",
    );
    logs.push(check);
  }
  for (const name of [web, candidate, ...peers]) {
    const output = spawnSync("docker", ["logs", name], { encoding: "utf8" });
    assert.equal(output.status, 0);
    logs.push(output.stdout, output.stderr);
  }
  assert.equal(
    logs.some((log) => log.includes(marker)),
    false,
  );
  console.log(
    "PASS synthetic credential absent from captured logs and config diagnostics",
  );
} catch (error) {
  // Never emit raw Docker errors, config or request data into captured evidence.
  console.error(
    error instanceof assert.AssertionError
      ? error.message.replaceAll(marker, "[synthetic marker]")
      : "Ingress fixture operation failed",
  );
  process.exitCode = 1;
} finally {
  for (const name of [candidate, web, ...peers]) {
    try {
      dock("rm", "-f", name);
    } catch {
      /* container may not have been created */
    }
  }
  try {
    dock("network", "rm", prefix);
  } catch {
    /* network may not have been created */
  }
  await rm(scratch, { recursive: true, force: true });
}
