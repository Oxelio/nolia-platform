import { z } from "zod";

const port = z.coerce.number().int().min(1).max(65_535);
const nonempty = z.string().min(1);
const channelsSchema = z.array(z.enum(["email", "slack", "sms"]));
const webhook = z.url({ protocol: /^https?$/ });
const email = z.email();
const mailbox = nonempty.refine((value) => {
  if (/[\r\n]/.test(value)) {
    return false;
  }
  const address = value.trim();
  const named = /^(?:"(?:[^"\\]|\\.)*"\s*|[^<>,;:"]+)<([^<>]+)>$/.exec(address);
  return email.safeParse(named?.[1]?.trim() ?? address).success;
});
const configSchema = z.object({
  database: z.object({
    host: nonempty,
    port,
    database: nonempty,
    user: nonempty,
    password: nonempty,
  }),
  smtp: z.object({
    host: nonempty,
    port,
    user: nonempty,
    password: nonempty,
    from: mailbox,
  }),
  channels: channelsSchema,
  slack: webhook.optional(),
  sms: webhook.optional(),
});

export type WorkerConfig = z.infer<typeof configSchema>;

export function loadWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): WorkerConfig {
  const result = configSchema.safeParse({
    database: {
      host: env["WORKER_DATABASE_HOST"],
      port: env["WORKER_DATABASE_PORT"],
      database: env["WORKER_DATABASE_NAME"],
      user: env["WORKER_DATABASE_USER"],
      password: env["WORKER_DATABASE_PASSWORD"],
    },
    smtp: {
      host: env["WORKER_SMTP_HOST"],
      port: env["WORKER_SMTP_PORT"],
      user: env["WORKER_SMTP_USERNAME"],
      password: env["WORKER_SMTP_PASSWORD"],
      from: env["WORKER_SMTP_FROM_ADDRESS"],
    },
    channels: env["WORKER_NOTIFICATION_CHANNELS"]
      ?.split(",")
      .map((channel) => channel.trim()),
    slack: env["WORKER_SLACK_WEBHOOK_URL"] || undefined,
    sms: env["WORKER_SMS_WEBHOOK_URL"] || undefined,
  });
  if (!result.success) {
    throw new Error("Invalid Worker configuration");
  }
  const { channels, slack, sms } = result.data;
  if (
    !channels.includes("email") ||
    new Set(channels).size !== channels.length ||
    channels.includes("slack") !== Boolean(slack) ||
    channels.includes("sms") !== Boolean(sms)
  ) {
    throw new Error("Invalid Worker notification channels");
  }
  return result.data;
}
