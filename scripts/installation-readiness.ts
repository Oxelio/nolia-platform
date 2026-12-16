import { X509Certificate } from "node:crypto";
import { join } from "node:path";

import { origin, requireCondition } from "./installation-config.ts";
import type { Run } from "./installation-docker.ts";
import { containers, verifyWorkloads } from "./installation-docker.ts";
import type { Installation } from "./installation-state.ts";

export interface CaddyIdentity {
  certificate: string;
  key: string;
}
export function caddyIdentity(
  run: Run,
  installation: Installation,
  source: string,
): { identity: CaddyIdentity; ca: string } {
  const root = "/data/caddy/pki/authorities/local/";
  // Use Caddy's own image and identity. No signing material leaves its volume.
  const data = run([
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--user",
    "10001:10001",
    "--mount",
    "type=volume,source=" +
      installation.settings.volumes.caddy +
      ",target=/data,readonly",
    "--entrypoint",
    "/bin/sh",
    "architecture-web-web:" + source,
    "-c",
    "test -s " +
      root +
      "root.key && test -s " +
      root +
      "root.crt && test -s " +
      root +
      "intermediate.key && test -s " +
      root +
      "intermediate.crt && sha256sum " +
      root +
      "root.key && cat " +
      root +
      "root.crt",
  ]);
  const newline = data.indexOf("\n");
  const key = data.slice(0, newline).split(" ")[0];
  requireCondition(
    key && /^[a-f0-9]{64}$/u.test(key),
    "CADDY_PERSISTENT_KEY_UNAVAILABLE",
  );
  const ca = data.slice(newline + 1);
  const certificate = new X509Certificate(ca).fingerprint256;
  const expected = installation.identity.caddy;
  requireCondition(
    !expected || (expected.key === key && expected.certificate === certificate),
    "CADDY_IDENTITY_CHANGED_RECOVER_BACKUP",
  );
  return { identity: { certificate, key }, ca };
}
export function verifyCredentialMounts(
  run: Run,
  directory: string,
  installation: Installation,
  source: string,
): void {
  const uid = process.platform === "win32" ? 65532 : process.getuid?.();
  const gid = process.platform === "win32" ? 65532 : process.getgid?.();
  requireCondition(uid && gid, "RUN_INSTALLATION_AS_NONROOT_OPERATOR");
  if (!installation.settings.mcp) {
    return;
  }
  verifyWorkloads(directory);
  for (const [service, name] of [
    ["mcp-gateway", "gateway"],
    ["mcp", "protocol"],
  ]) {
    run([
      "run",
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges:true",
      "--user",
      uid + ":" + gid,
      "--mount",
      "type=bind,source=" +
        join(directory, "workloads", name ?? "") +
        ",target=/run/mcp-tls,readonly",
      "architecture-web-" + service + ":" + source,
      "--eval",
      "const f=require('node:fs'),c=require('node:crypto');const cert=new c.X509Certificate(f.readFileSync('/run/mcp-tls/cert.pem'));if(!cert.checkPrivateKey(c.createPrivateKey(f.readFileSync('/run/mcp-tls/key.pem'))))process.exit(1);f.readFileSync('/run/mcp-tls/ca.pem');",
    ]);
  }
}
const httpsProbe = `
let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',async()=>{
const {ca,origin,paths}=JSON.parse(input);const https=require('node:https');const url=new URL(origin);const deadline=Date.now()+45000;
for(const path of paths){let ready=false;while(Date.now()<deadline&&!ready){ready=await new Promise(resolve=>{const r=https.get({host:'127.0.0.1',port:443,servername:url.hostname,ca,path,headers:{host:url.host},timeout:3000},s=>{s.resume();resolve(s.statusCode===200)});r.on('error',()=>resolve(false));r.on('timeout',()=>r.destroy());});if(!ready)await new Promise(r=>setTimeout(r,500));}if(!ready)process.exit(1);}
});`;
const peerProbe = `
const fs=require('node:fs'),https=require('node:https');const gateway=Boolean(process.env.MCP_GATEWAY_CONFIG);const c=JSON.parse(process.env[gateway?'MCP_GATEWAY_CONFIG':'MCP_PROTOCOL_CONFIG']);const endpoint=gateway?c.peer.endpoint:c.origins[0].endpoint;
const target=new URL(endpoint);if(gateway)target.pathname='/ready';
const r=https.get(target,{ca:fs.readFileSync(c.tls.caFile),cert:fs.readFileSync(c.tls.certFile),key:fs.readFileSync(c.tls.keyFile),timeout:5000},s=>{s.resume();if(gateway?s.statusCode!==204:!s.statusCode||s.statusCode>=500)process.exitCode=1;});r.on('error',()=>process.exit(1));r.on('timeout',()=>{r.destroy();process.exitCode=1});`;
export function runtimeReadiness(
  run: Run,
  installation: Installation,
  source: string,
  since: string,
): CaddyIdentity {
  const current = containers(run, installation.settings.project);
  const web = current.find(
    (c) => c.Config.Labels["com.docker.compose.service"] === "web",
  );
  requireCondition(web?.State.Running, "WEB_RUNTIME_NOT_RUNNING");
  requireCondition(
    web.NetworkSettings?.Networks?.[
      installation.settings.project + "_web-ingress"
    ]?.IPAddress === installation.settings.network.webAddress,
    "WEB_INGRESS_PEER_ADDRESS_CONFLICT",
  );
  let trust: ReturnType<typeof caddyIdentity> | undefined;
  const deadline = Date.now() + 45_000;
  while (!trust && Date.now() < deadline) {
    try {
      trust = caddyIdentity(run, installation, source);
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
  requireCondition(trust, "CADDY_IDENTITY_NOT_READY_VERIFY_PERSISTENT_CA");
  const paths = [
    "/",
    "/v1/iam/capabilities",
    ...(installation.settings.issuer
      ? ["/.well-known/oauth-authorization-server"]
      : []),
    ...(installation.settings.mcp
      ? ["/.well-known/oauth-protected-resource/mcp"]
      : []),
  ];
  run(
    [
      "run",
      "--rm",
      "-i",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges:true",
      "--network",
      "container:" + web.Id,
      "architecture-web-api:" + source,
      "--eval",
      httpsProbe,
    ],
    JSON.stringify({
      ca: trust.ca,
      origin: origin(installation.settings),
      paths,
    }),
  );
  const worker = current.find(
    (c) => c.Config.Labels["com.docker.compose.service"] === "worker",
  );
  requireCondition(worker?.State.Running, "WORKER_RUNTIME_NOT_RUNNING");
  let heartbeat = false;
  let progress = false;
  const workerDeadline = Date.now() + 30_000;
  while (Date.now() < workerDeadline && (!heartbeat || !progress)) {
    const records = run(["logs", "--since", since, "--tail", "200", worker.Id])
      .split("\n")
      .flatMap((line) => {
        try {
          return [
            JSON.parse(line) as {
              event?: string;
              loops?: Record<
                string,
                { lastCompletedAt?: number; consecutiveFailures?: number }
              >;
            },
          ];
        } catch {
          return [];
        }
      });
    heartbeat = records.some(
      (record) =>
        record.event === "worker.heartbeat" &&
        Object.values(record.loops ?? {}).length === 3 &&
        Object.values(record.loops ?? {}).every(
          (loop) => loop.lastCompletedAt && loop.consecutiveFailures === 0,
        ),
    );
    progress = records.some((record) => record.event === "worker.progress");
    if (!heartbeat || !progress) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
  requireCondition(
    heartbeat && progress,
    "WORKER_FRESH_HEARTBEAT_AND_PROGRESS_NOT_ESTABLISHED",
  );
  if (installation.settings.mcp) {
    for (const service of ["mcp-gateway", "mcp"]) {
      const peer = current.find(
        (c) => c.Config.Labels["com.docker.compose.service"] === service,
      );
      requireCondition(peer?.State.Running, "MCP_RUNTIME_NOT_RUNNING");
      run(["exec", peer.Id, "/nodejs/bin/node", "--eval", peerProbe]);
    }
  }
  return trust.identity;
}
