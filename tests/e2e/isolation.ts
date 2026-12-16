import { randomBytes, randomInt } from "node:crypto";

export const apps = ["api", "oauth", "worker", "web"];
export const dependencies = ["postgres", "redis", "mailpit"];
const storage: Record<string, string[]> = {
  postgres: ["/var/lib/postgresql"],
  redis: ["/data"],
  mailpit: ["/tmp"],
  api: ["/tmp"],
  worker: ["/tmp"],
  oauth: ["/tmp"],
  migrate: ["/tmp"],
  web: ["/data", "/config"],
};
const networks = ["default", "web-ingress"];
const gateway = "com.docker.network.bridge.gateway_mode_ipv4";
type Labels = Record<string, string>;
interface Network {
  name: string;
  internal: boolean;
  external?: boolean;
  labels: Labels;
  driver_opts: Labels;
}
interface Service {
  labels: Labels;
  image: string;
  build?: { context: string; dockerfile: string; labels: Labels };
  networks: Record<string, { ipv4_address?: string } | null>;
  tmpfs: string[];
  environment?: Labels;
  logging: { driver: string };
  restart: string;
  read_only?: boolean;
  entrypoint?: string | string[] | null;
  command?: string[];
  depends_on?: Record<string, { condition: string }>;
}
export interface Model {
  name: string;
  services: Record<string, Service>;
  networks: Record<string, Network>;
  volumes?: object;
}
export function check(value: unknown): asserts value {
  if (!value) {
    throw new Error("E2E fixture contract mismatch");
  }
}

export function same(actual: string[], expected: string[]) {
  check([...actual].sort().join("\n") === [...expected].sort().join("\n"));
}

function links(name: string) {
  if (name === "web") {
    return ["web-ingress"];
  }
  return name === "api" || name === "oauth" ? networks : ["default"];
}

export function settings(project: string, port: number) {
  const key = () => randomBytes(32).toString("base64url");
  const subnet = "10." + randomInt(64, 224) + "." + randomInt(256);
  return {
    NOLIA_IMAGE_TAG: project,
    NOLIA_WEB_ADDRESS: subnet + ".2",
    NOLIA_WEB_INGRESS_SUBNET: subnet + ".0/28",
    NOLIA_WEB_PORT: String(port),
    NOLIA_WEB_ORIGIN: "https://localhost:" + port,
    NOLIA_PREPARATION_DATABASE_PASSWORD: key(),
    NOLIA_API_DATABASE_PASSWORD: key(),
    NOLIA_WORKER_DATABASE_PASSWORD: key(),
    NOLIA_OAUTH_DATABASE_PASSWORD: key(),
    NOLIA_MCP_GATEWAY_DATABASE_PASSWORD: key(),
    NOLIA_API_ENCRYPTION_KEY: key(),
    NOLIA_WORKER_SMTP_USERNAME: "fixture",
    NOLIA_WORKER_SMTP_PASSWORD: key(),
    NOLIA_WORKER_SMTP_FROM_ADDRESS: "fixture@example.test",
  };
}

function requireEnv(service: Service | undefined, expected: Labels) {
  check(service?.environment);
  for (const [key, value] of Object.entries(expected)) {
    check(service.environment[key] === value);
  }
}

// Check Compose's merged model, not just our override. The launcher passes no
// inherited dotenv, profiles, Docker context, OAuth or deployment settings.
export function verifyModel(
  model: Model,
  env: ReturnType<typeof settings>,
  root: string,
) {
  const project = env.NOLIA_IMAGE_TAG;
  check(model.name === project && !Object.keys(model.volumes ?? {}).length);
  same(Object.keys(model.networks), networks);
  for (const [name, n] of Object.entries(model.networks)) {
    check(
      n.name === project + "_" + name &&
        n.internal &&
        !n.external &&
        n.driver_opts[gateway] === "isolated" &&
        n.labels["nolia.e2e"] === project,
    );
  }
  const services = model.services;
  same(Object.keys(services), Object.keys(storage));
  for (const [name, s] of Object.entries(services)) {
    check(
      s.labels["nolia.e2e"] === project &&
        s.logging.driver === "none" &&
        s.restart === "no",
    );
    // Compose may emit null for the image default. Empty strings and lists clear it.
    check(!Object.hasOwn(s, "entrypoint") || s.entrypoint === null);
    for (const forbidden of [
      "ports",
      "volumes",
      "volumes_from",
      "network_mode",
      "privileged",
      "devices",
      "cap_add",
      "secrets",
      "configs",
      "extra_hosts",
      "container_name",
      "env_file",
      "pid",
      "ipc",
      "dns",
      "extends",
      "external_links",
    ]) {
      check(!Object.hasOwn(s, forbidden));
    }
    same(Object.keys(s.networks), links(name));
    same(
      s.tmpfs.map((v) => v.split(":")[0] ?? ""),
      storage[name] ?? [],
    );
    const app = name === "migrate" ? "api" : name;
    if (apps.includes(app)) {
      check(s.read_only);
      check(
        s.image === "architecture-web-" + app + ":" + project &&
          s.build?.context === root &&
          s.build.dockerfile === "apps/" + app + "/Dockerfile" &&
          s.build.labels["nolia.e2e"] === project,
      );
      same(Object.keys(s.build), ["context", "dockerfile", "labels"]);
      if (name !== "migrate") {
        check(!s.command);
      }
    } else {
      check(
        !s.build &&
          s.image.startsWith(
            (name === "mailpit" ? "axllent/mailpit" : name) + ":",
          ),
      );
    }
    if (["api", "worker", "oauth"].includes(name)) {
      check(
        s.depends_on?.migrate?.condition === "service_completed_successfully",
      );
      for (const key of Object.keys(s.environment ?? {})) {
        if (/^(?:DELEGATED_|MCP_)|WEBHOOK/u.test(key)) {
          check(!s.environment?.[key]);
        }
      }
    }
  }
  const origin = env.NOLIA_WEB_ORIGIN;
  const smtp = {
    SMTP_HOST: "mailpit",
    SMTP_PORT: "1025",
    SMTP_USERNAME: "fixture",
    SMTP_PASSWORD: env.NOLIA_WORKER_SMTP_PASSWORD,
    SMTP_FROM_ADDRESS: "fixture@example.test",
  };
  requireEnv(services.postgres, {
    POSTGRES_PASSWORD: env.NOLIA_PREPARATION_DATABASE_PASSWORD,
  });
  requireEnv(services.mailpit, {
    MP_SMTP_AUTH_ACCEPT_ANY: "true",
    MP_SMTP_AUTH_ALLOW_INSECURE: "true",
    MP_DATABASE: "/tmp/mailpit.db",
    MP_SMTP_ALLOWED_RECIPIENTS: "@example\\.test\\z",
    MP_DISABLE_VERSION_CHECK: "true",
  });
  same(Object.keys(services.mailpit?.environment ?? {}), [
    "MP_DATABASE",
    "MP_SMTP_ALLOWED_RECIPIENTS",
    "MP_DISABLE_VERSION_CHECK",
    "MP_SMTP_AUTH_ACCEPT_ANY",
    "MP_SMTP_AUTH_ALLOW_INSECURE",
  ]);
  check(services.migrate?.command?.join(" ") === "dist/scripts/migrate-up.mjs");
  requireEnv(services.migrate, {
    DATABASE_HOST: "postgres",
    PREPARATION_DATABASE_USER: "architecture",
    PREPARATION_DATABASE_PASSWORD: env.NOLIA_PREPARATION_DATABASE_PASSWORD,
    MCP_GATEWAY_DATABASE_PASSWORD: env.NOLIA_MCP_GATEWAY_DATABASE_PASSWORD,
  });
  for (const name of ["api", "worker", "oauth"] as const) {
    const prefix = name.toUpperCase() + "_DATABASE_";
    const runtime = name === "api" ? "DATABASE_" : prefix;
    const password = {
      api: env.NOLIA_API_DATABASE_PASSWORD,
      worker: env.NOLIA_WORKER_DATABASE_PASSWORD,
      oauth: env.NOLIA_OAUTH_DATABASE_PASSWORD,
    }[name];
    requireEnv(services[name], {
      [runtime + "HOST"]: "postgres",
      [runtime + "USER"]: "architecture_" + name,
      [runtime + "PASSWORD"]: password,
    });
    requireEnv(services.migrate, {
      [prefix + "USER"]: "architecture_" + name,
      [prefix + "PASSWORD"]: password,
    });
    same(
      Object.keys(services[name]?.environment ?? {}).filter((k) =>
        k.endsWith("DATABASE_PASSWORD"),
      ),
      [runtime + "PASSWORD"],
    );
  }
  requireEnv(services.worker, {
    ...Object.fromEntries(
      Object.entries(smtp).map(([k, v]) => ["WORKER_" + k, v]),
    ),
    WORKER_NOTIFICATION_CHANNELS: "email",
  });
  requireEnv(services.api, {
    ...smtp,
    COOKIE_SECURE: "true",
    REDIS_HOST: "redis",
    TRUSTED_WEB_ADDRESS: env.NOLIA_WEB_ADDRESS,
    WEB_ORIGIN: origin,
    SECURITY_ENCRYPTION_KEY: env.NOLIA_API_ENCRYPTION_KEY,
    SMTP_VERIFY_URL: origin + "/verify",
    SMTP_RECOVERY_URL: origin + "/recovery",
    SMTP_DELETION_CANCELLATION_URL: origin + "/cancel-deletion",
  });
  requireEnv(services.oauth, {
    OAUTH_REDIS_HOST: "redis",
    TRUSTED_WEB_ADDRESS: env.NOLIA_WEB_ADDRESS,
    WEB_ORIGIN: origin,
  });
  requireEnv(services.web, {
    NOLIA_WEB_MODE: "local",
    NOLIA_WEB_ORIGIN: origin,
    NOLIA_WEB_PORT: env.NOLIA_WEB_PORT,
  });
  check(
    services.web?.networks["web-ingress"]?.ipv4_address ===
      env.NOLIA_WEB_ADDRESS,
  );
}

interface Container {
  Id: string;
  Config: { Labels: Labels; Image: string; Env: string[] };
  HostConfig: {
    LogConfig: { Type: string };
    PortBindings?: object;
    Privileged: boolean;
    Tmpfs?: object;
  };
  NetworkSettings: { Networks: Record<string, { IPAddress: string }> };
  Mounts: { Type: string; Destination: string }[];
  State: { Status: string; ExitCode: number };
}

export function verifyRuntime(model: Model, containers: Container[]) {
  same(
    containers.map((c) => c.Config.Labels["com.docker.compose.service"] ?? ""),
    Object.keys(storage),
  );
  const ids: Record<string, string> = {};
  for (const c of containers) {
    const labels = c.Config.Labels;
    const name = labels["com.docker.compose.service"] ?? "";
    const s = model.services[name];
    check(s);
    const host = c.HostConfig;
    check(
      /^[0-9a-f]{64}$/u.test(c.Id) &&
        labels["com.docker.compose.project"] === model.name &&
        labels["nolia.e2e"] === model.name &&
        c.Config.Image === s.image,
    );
    check(
      !host.Privileged &&
        host.LogConfig.Type === "none" &&
        !Object.keys(host.PortBindings ?? {}).length,
    );
    check(c.Mounts.every((m) => m.Type === "tmpfs"));
    same(
      [
        ...new Set([
          ...Object.keys(host.Tmpfs ?? {}),
          ...c.Mounts.map((m) => m.Destination),
        ]),
      ],
      storage[name] ?? [],
    );
    for (const [key, value] of Object.entries(s.environment ?? {})) {
      if (value !== null) {
        check(c.Config.Env.includes(key + "=" + value));
      }
    }
    if (name === "migrate") {
      check(c.State.Status === "exited" && c.State.ExitCode === 0);
    } else {
      check(c.State.Status === "running");
      same(
        Object.keys(c.NetworkSettings.Networks),
        links(name).map((n) => model.name + "_" + n),
      );
      if (name === "web") {
        check(
          c.NetworkSettings.Networks[model.name + "_web-ingress"]?.IPAddress ===
            s.networks["web-ingress"]?.ipv4_address,
        );
      }
    }
    ids[name] = c.Id;
  }
  return ids;
}
