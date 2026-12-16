import assert from "node:assert/strict";
import { test } from "node:test";

import { type Model, settings, verifyModel } from "./isolation.ts";

const project = "nolia-e2e-" + "a".repeat(24);
const env = settings(project, 5100);
const origin = env.NOLIA_WEB_ORIGIN;
const labels = { "nolia.e2e": project };
const root = "/candidate";
const migrate = { condition: "service_completed_successfully" };
const smtp = {
  SMTP_HOST: "mailpit",
  SMTP_PORT: "1025",
  SMTP_USERNAME: "fixture",
  SMTP_PASSWORD: env.NOLIA_WORKER_SMTP_PASSWORD,
  SMTP_FROM_ADDRESS: "fixture@example.test",
};
const ingress = {
  WEB_ORIGIN: origin,
  TRUSTED_WEB_ADDRESS: env.NOLIA_WEB_ADDRESS,
};
const database = {
  API_DATABASE_USER: "architecture_api",
  API_DATABASE_PASSWORD: env.NOLIA_API_DATABASE_PASSWORD,
  WORKER_DATABASE_USER: "architecture_worker",
  WORKER_DATABASE_PASSWORD: env.NOLIA_WORKER_DATABASE_PASSWORD,
  OAUTH_DATABASE_USER: "architecture_oauth",
  OAUTH_DATABASE_PASSWORD: env.NOLIA_OAUTH_DATABASE_PASSWORD,
};
function effective() {
  const base = {
    labels,
    logging: { driver: "none" },
    restart: "no",
    networks: { default: null },
    tmpfs: ["/tmp"],
  };
  const app = (name: string) => ({
    ...base,
    read_only: true,
    image: "architecture-web-" + name + ":" + project,
    build: {
      context: root,
      dockerfile: "apps/" + name + "/Dockerfile",
      labels,
    },
  });
  const runtime = (name: string) => ({ ...app(name), depends_on: { migrate } });
  const network = {
    internal: true,
    labels,
    driver_opts: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
  };
  const links = { default: null, "web-ingress": null };
  const model = {
    name: project,
    networks: {
      default: { ...network, name: project + "_default" },
      "web-ingress": { ...network, name: project + "_web-ingress" },
    },
    services: {
      postgres: {
        ...base,
        image: "postgres:18",
        tmpfs: ["/var/lib/postgresql"],
        environment: {
          POSTGRES_PASSWORD: env.NOLIA_PREPARATION_DATABASE_PASSWORD,
        },
      },
      redis: { ...base, image: "redis:8", tmpfs: ["/data"] },
      mailpit: {
        ...base,
        image: "axllent/mailpit:v1",
        environment: {
          MP_SMTP_AUTH_ACCEPT_ANY: "true",
          MP_SMTP_AUTH_ALLOW_INSECURE: "true",
          MP_DATABASE: "/tmp/mailpit.db",
          MP_SMTP_ALLOWED_RECIPIENTS: "@example\\.test\\z",
          MP_DISABLE_VERSION_CHECK: "true",
        },
      },
      migrate: {
        ...app("api"),
        command: ["dist/scripts/migrate-up.mjs"],
        environment: {
          ...database,
          DATABASE_HOST: "postgres",
          PREPARATION_DATABASE_USER: "architecture",
          PREPARATION_DATABASE_PASSWORD:
            env.NOLIA_PREPARATION_DATABASE_PASSWORD,
          MCP_GATEWAY_DATABASE_PASSWORD:
            env.NOLIA_MCP_GATEWAY_DATABASE_PASSWORD,
        },
      },
      web: {
        ...app("web"),
        tmpfs: ["/data", "/config"],
        networks: { "web-ingress": { ipv4_address: env.NOLIA_WEB_ADDRESS } },
        environment: {
          NOLIA_WEB_MODE: "local",
          NOLIA_WEB_ORIGIN: origin,
          NOLIA_WEB_PORT: env.NOLIA_WEB_PORT,
        },
      },
      api: {
        ...runtime("api"),
        networks: links,
        environment: {
          ...ingress,
          ...smtp,
          DATABASE_HOST: "postgres",
          DATABASE_USER: database.API_DATABASE_USER,
          DATABASE_PASSWORD: database.API_DATABASE_PASSWORD,
          REDIS_HOST: "redis",
          COOKIE_SECURE: "true",
          SECURITY_ENCRYPTION_KEY: env.NOLIA_API_ENCRYPTION_KEY,
          SMTP_VERIFY_URL: origin + "/verify",
          SMTP_RECOVERY_URL: origin + "/recovery",
          SMTP_DELETION_CANCELLATION_URL: origin + "/cancel-deletion",
        },
      },
      worker: {
        ...runtime("worker"),
        environment: {
          WORKER_DATABASE_HOST: "postgres",
          WORKER_DATABASE_USER: database.WORKER_DATABASE_USER,
          WORKER_DATABASE_PASSWORD: database.WORKER_DATABASE_PASSWORD,
          ...Object.fromEntries(
            Object.entries(smtp).map(([k, v]) => ["WORKER_" + k, v]),
          ),
          WORKER_NOTIFICATION_CHANNELS: "email",
        },
      },
      oauth: {
        ...runtime("oauth"),
        networks: links,
        environment: {
          ...ingress,
          OAUTH_DATABASE_HOST: "postgres",
          OAUTH_DATABASE_USER: database.OAUTH_DATABASE_USER,
          OAUTH_DATABASE_PASSWORD: database.OAUTH_DATABASE_PASSWORD,
          OAUTH_REDIS_HOST: "redis",
        },
      },
    },
  } satisfies Model;
  return structuredClone(model);
}
const changes: Record<string, (m: ReturnType<typeof effective>) => void> = {
  "project mismatch": (m) => {
    m.name = "other";
  },
  "persistent volume": (m) => Object.assign(m, { volumes: { old: {} } }),
  "published port": (m) => Object.assign(m.services.redis, { ports: [{}] }),
  "bind mount": (m) => Object.assign(m.services.api, { volumes: [{}] }),
  "empty entrypoint string": (m) =>
    Object.assign(m.services.api, { entrypoint: "" }),
  "empty entrypoint list": (m) =>
    Object.assign(m.services.web, { entrypoint: [] }),
  "entrypoint string override": (m) =>
    Object.assign(m.services.migrate, { entrypoint: "custom" }),
  "entrypoint list override": (m) =>
    Object.assign(m.services.redis, { entrypoint: ["custom"] }),
  "unrelated null field": (m) =>
    Object.assign(m.services.worker, { entrypoint: null, ports: null }),
  "external network": (m) => {
    m.networks.default.internal = false;
  },
  "unowned build": (m) => {
    m.services.web.build.labels = { "nolia.e2e": "other" };
  },
  "wrong trusted peer": (m) => {
    m.services.api.environment.TRUSTED_WEB_ADDRESS = "10.0.0.1";
  },
  "wrong ingress address": (m) => {
    m.services.web.networks["web-ingress"].ipv4_address = "10.0.0.1";
  },
  "wrong OAuth origin": (m) => {
    m.services.oauth.environment.WEB_ORIGIN = "https://localhost:4999";
  },
  "insecure session": (m) => {
    m.services.api.environment.COOKIE_SECURE = "false";
  },
  "unrestricted recipients": (m) => {
    m.services.mailpit.environment.MP_SMTP_ALLOWED_RECIPIENTS = "";
  },
  "mail relay": (m) =>
    Object.assign(m.services.worker.environment, { WORKER_SMTP_HOST: "other" }),
  "extra worker channel": (m) => {
    m.services.worker.environment.WORKER_NOTIFICATION_CHANNELS = "email,sms";
  },
  "preparation identity": (m) => {
    m.services.api.environment.DATABASE_USER = "architecture";
  },
  "foreign runtime credential": (m) =>
    Object.assign(m.services.api.environment, {
      WORKER_DATABASE_PASSWORD: database.WORKER_DATABASE_PASSWORD,
    }),
  "missing migration gate": (m) => {
    m.services.api.depends_on = { migrate: { condition: "service_started" } };
  },
  "unexpected profile": (m) =>
    Object.assign(m.services, { extra: m.services.api }),
  "unexpected MCP configuration": (m) =>
    Object.assign(m.services.oauth.environment, { MCP_CONFIG: "enabled" }),
};
test("synthetic merged fixture model accepts the isolated control", () =>
  verifyModel(effective(), env, root));
test("merged model accepts null entrypoints on all services", () => {
  const model = effective();
  for (const service of Object.values(model.services)) {
    Object.assign(service, { entrypoint: null });
  }
  verifyModel(model, env, root);
});
for (const [name, mutate] of Object.entries(changes)) {
  test("merged model rejects " + name, () => {
    const model = effective();
    mutate(model);
    assert.throws(() => verifyModel(model, env, root), /mismatch/u);
  });
}
