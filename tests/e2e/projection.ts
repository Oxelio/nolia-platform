import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  newSettings,
  projectEnvironment,
  rawEnvironment,
  type Secrets,
} from "../../scripts/installation-config.ts";
import { webDynamicRange } from "../../scripts/installation-network.ts";
import type { settings } from "./isolation.ts";

// Use the installation contract without opening or creating a host installation.
// Only interpolation metadata goes to Compose; credentials travel in raw files.
export function projectFixture(home: string, env: ReturnType<typeof settings>) {
  const installation = newSettings(env.NOLIA_IMAGE_TAG, "default");
  installation.ports.web = Number(env.NOLIA_WEB_PORT);
  installation.network.webSubnet = env.NOLIA_WEB_INGRESS_SUBNET;
  installation.network.webAddress = env.NOLIA_WEB_ADDRESS;
  const smtp = {
    username: env.NOLIA_WORKER_SMTP_USERNAME,
    password: env.NOLIA_WORKER_SMTP_PASSWORD,
    from: env.NOLIA_WORKER_SMTP_FROM_ADDRESS,
  };
  const secrets: Secrets = {
    version: 1,
    passwords: {
      owner: env.NOLIA_PREPARATION_DATABASE_PASSWORD,
      api: env.NOLIA_API_DATABASE_PASSWORD,
      worker: env.NOLIA_WORKER_DATABASE_PASSWORD,
      oauth: env.NOLIA_OAUTH_DATABASE_PASSWORD,
      gateway: env.NOLIA_MCP_GATEWAY_DATABASE_PASSWORD,
    },
    encryptionKey: env.NOLIA_API_ENCRYPTION_KEY,
    smtp,
    workerSmtp: smtp,
  };
  const directory = join(home, "generation");
  const services = projectEnvironment(installation, secrets);
  mkdirSync(directory, { mode: 0o700 });
  for (const [service, variables] of Object.entries(services)) {
    writeFileSync(
      join(directory, service + ".env"),
      rawEnvironment(variables),
      {
        mode: 0o600,
        flag: "wx",
      },
    );
  }
  return {
    NOLIA_GENERATION_DIR: directory,
    NOLIA_IMAGE_TAG: installation.project,
    NOLIA_WEB_ADDRESS: installation.network.webAddress,
    NOLIA_WEB_INGRESS_SUBNET: installation.network.webSubnet,
    NOLIA_WEB_DYNAMIC_RANGE: webDynamicRange(installation.network),
    NOLIA_WEB_PORT: env.NOLIA_WEB_PORT,
    NOLIA_POSTGRES_VOLUME: installation.volumes.postgres,
    NOLIA_REDIS_VOLUME: installation.volumes.redis,
    NOLIA_CADDY_VOLUME: installation.volumes.caddy,
    // Compose interpolates disabled profiles too. No workload keys are created.
    NOLIA_MCP_GATEWAY_TLS_DIR: join(directory, "disabled-gateway"),
    NOLIA_MCP_PROTOCOL_TLS_DIR: join(directory, "disabled-protocol"),
    NOLIA_CREDENTIAL_UID: String(process.getuid?.() || 65532),
    NOLIA_CREDENTIAL_GID: String(process.getgid?.() || 65532),
  };
}
