import type { RuntimeDatabase } from "@architecture/postgres-runtime";
import { type Kysely, sql } from "kysely";

interface QueueDiagnostics {
  readonly due: number;
  readonly future: number;
  readonly processing: number;
  readonly expiredClaims: number;
  readonly succeeded: number;
  readonly withheld: number;
  readonly deadLetters: number;
  readonly awaitingRetry: number;
  readonly recordedAttempts: number;
  readonly unresolved: number;
  readonly oldestOutstandingSeconds: number | null;
  readonly oldestActionableSeconds: number | null;
  readonly oldestRetriedSeconds: number | null;
}

function queueDiagnostics(
  source: ReturnType<typeof sql>,
  createdAt: ReturnType<typeof sql>,
  success: string,
  unresolved: ReturnType<typeof sql>,
) {
  const due = sql`status in ('pending', 'failed') and available_at <= clock_timestamp()`;
  const expired = sql`status = 'processing' and claimed_at <= clock_timestamp() - interval '5 minutes'`;
  return sql<QueueDiagnostics>`
    select
      count(*) filter (where ${due})::integer as "due",
      count(*) filter (where status in ('pending', 'failed') and available_at > clock_timestamp())::integer as "future",
      count(*) filter (where status = 'processing')::integer as "processing",
      count(*) filter (where ${expired})::integer as "expiredClaims",
      count(*) filter (where status = ${success})::integer as "succeeded",
      count(*) filter (where status = 'suppressed')::integer as "withheld",
      count(*) filter (where status = 'dead_letter')::integer as "deadLetters",
      count(*) filter (where status = 'failed')::integer as "awaitingRetry",
      coalesce(sum(attempts), 0)::float8 as "recordedAttempts",
      ${unresolved} as "unresolved",
      extract(epoch from clock_timestamp() - min(${createdAt})
        filter (where status in ('pending', 'failed', 'processing')))::float8 as "oldestOutstandingSeconds",
      extract(epoch from clock_timestamp() - min(${createdAt})
        filter (where (${due}) or (${expired})))::float8 as "oldestActionableSeconds",
      extract(epoch from clock_timestamp() - min(${createdAt})
        filter (where status = 'failed'))::float8 as "oldestRetriedSeconds"
    from ${source}
  `;
}

export async function collectProgress(
  db: Kysely<RuntimeDatabase>,
  signal: AbortSignal,
) {
  if (signal.aborted) {
    return;
  }
  const outbox = (
    await queueDiagnostics(
      sql`public.messaging_outbox`,
      sql`occurred_at`,
      "published",
      sql`0`,
    ).execute(db)
  ).rows[0];
  if (signal.aborted) {
    return;
  }
  const notifications = (
    await queueDiagnostics(
      sql`public.notification_deliveries d join public.notifications n on n.id = d.notification_id`,
      sql`n.created_at`,
      "sent",
      sql`coalesce(sum(unresolved_eligibility_checks), 0)::float8`,
    ).execute(db)
  ).rows[0];
  if (!outbox || !notifications) {
    throw new Error("Missing Worker progress data");
  }
  return { outbox, notifications };
}
