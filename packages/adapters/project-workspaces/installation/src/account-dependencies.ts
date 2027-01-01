import { type QueryExecutorProvider, sql } from "kysely";
type DB = QueryExecutorProvider;
/** Call with the IAM transaction *after* locking the account row. No provider I/O in this contract. */
export const projectDeletionDependencies = {
  async hasOwned(trx: DB, id: string) {
    return (
      (
        await sql`select from nw_projects where owner_id=${id} limit 1`.execute(
          trx,
        )
      ).rows.length > 0
    );
  },
  async record(trx: DB, id: string, attempt: string) {
    await sql`update iam_account_deletions set attempt_id=${attempt} where user_id=${id}`.execute(
      trx,
    );
    // The durable mirror reservation precedes every provider operation. Until first use no provider dependency can exist.
    await sql`insert into nw_cleanup(subject,attempt,mirror_marker,provider_id,verified_at,proof)
  select ${id}::uuid,${attempt}::uuid,m.marker,m.provider_id,case when m.subject is null then now() end,
  case when m.subject is null then 'never-managed' end from (select 1) x left join nw_mirrors m on m.subject=${id}
  on conflict(subject) do update set attempt=excluded.attempt,mirror_marker=excluded.mirror_marker,provider_id=excluded.provider_id,
  verified_at=excluded.verified_at,proof=excluded.proof,next_run=now(),failure_count=0`.execute(
      trx,
    );
  },
  async cancel(trx: DB, id: string) {
    await sql`delete from nw_cleanup where subject=${id}`.execute(trx);
  },
  async complete(trx: DB, id: string) {
    const result =
      await sql`select from nw_cleanup where subject=${id} and attempt=(select attempt_id from iam_account_deletions where user_id=${id}) and verified_at is not null
   and not exists(select from nw_mirrors m where m.subject=${id}) and not exists(select from nw_projects p where p.owner_id=${id})`.execute(
        trx,
      );
    return result.rows.length === 1;
  },
  async exportFor(db: DB, id: string) {
    const identity = (
      await sql<{
        provider_id: string | null;
      }>`select provider_id from nw_mirrors where subject=${id}`.execute(db)
    ).rows[0];
    const memberships = (
      await sql<{
        project_id: string;
        role: string;
        state: string;
      }>`select m.project_id,
    case when p.owner_id=m.subject then 'owner' else 'reader' end as role,
    case when not m.desired then 'withdrawn' when m.epoch=m.applied then 'active' else 'pending' end as state
    from nw_members m join nw_projects p on p.id=m.project_id where m.subject=${id} order by p.id`.execute(
        db,
      )
    ).rows;
    if (!identity && memberships.length === 0) {
      return null;
    }
    return {
      mirror: identity ? { providerId: identity.provider_id } : null,
      memberships,
    };
  },
};
