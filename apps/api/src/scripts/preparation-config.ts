import { config } from "dotenv";
import { z } from "zod";

export function loadDatabasePreparationConfig(
  env: NodeJS.ProcessEnv = process.env,
) {
  config({
    path: new URL("../../.env.preparation", import.meta.url),
    quiet: true,
  });
  const result = z
    .object({
      host: z.string().min(1),
      port: z.coerce.number().int().min(1).max(65535),
      database: z.string().min(1),
      user: z.string().min(1),
      password: z.string().min(1),
    })
    .safeParse({
      host: env["DATABASE_HOST"],
      port: env["DATABASE_PORT"],
      database: env["DATABASE_NAME"],
      user: env["PREPARATION_DATABASE_USER"],
      password: env["PREPARATION_DATABASE_PASSWORD"],
    });
  if (!result.success) {
    throw new Error("Invalid database preparation configuration");
  }
  return result.data;
}

export function loadRuntimeLogins(env: NodeJS.ProcessEnv = process.env) {
  const credential = z.object({
    user: z.string().min(1),
    password: z.string().min(1),
  });
  const result = z.object({ api: credential, worker: credential }).safeParse({
    api: {
      user: env["API_DATABASE_USER"],
      password: env["API_DATABASE_PASSWORD"],
    },
    worker: {
      user: env["WORKER_DATABASE_USER"],
      password: env["WORKER_DATABASE_PASSWORD"],
    },
  });
  if (!result.success) {
    throw new Error("Invalid runtime login configuration");
  }
  return result.data;
}
