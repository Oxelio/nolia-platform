import { randomBytes } from "node:crypto";

import { type Kysely, type QueryExecutorProvider, sql } from "kysely";

import { ForgeProvisioner, mirrorLogin, ProviderUncertain } from "./forgejo.js";
import { CredentialVault } from "./vault.js";

type DB = QueryExecutorProvider;
interface Mirror {
  subject: string;
  marker: string;
  provider_id: string | null;
  status: string;
  active: boolean;
}
interface Project {
  id: string;
  marker: string;
  provider_id: string | null;
  state: string;
  initial_sha: string | null;
  owner_id: string;
  status: string;
}
interface Member {
  project_id: string;
  subject: string;
  epoch: number;
  desired: boolean;
  repo: string;
  marker: string;
  provider_id: string;
  user_marker: string;
  initial_sha: string;
  status: string;
  active: boolean;
}
interface Cleanup {
  subject: string;
  attempt: string;
  mirror_marker: string;
  provider_id: string | null;
}
export interface Binding {
  marker: string;
  orgId: string;
}
const retrySeconds = 15;

export class ProjectReconciler<S> {
  constructor(
    private readonly db: Kysely<S>,
    private readonly forge: ForgeProvisioner,
    private readonly vault: CredentialVault,
    private readonly binding: Binding,
  ) {}
  private async password(db: DB, subject: string, marker: string) {
    const aad = "mirror:" + this.binding.marker + ":" + marker,
      created = this.vault.seal(
        aad,
        randomBytes(32).toString("base64url") + "aA9!",
      );
    await sql`insert into nw_mirror_secrets(subject,sealed) values(${subject},${created}) on conflict(subject) do nothing`.execute(
      db,
    );
    const x = (
      await sql<{
        sealed: string;
      }>`select sealed from nw_mirror_secrets where subject=${subject}`.execute(
        db,
      )
    ).rows[0];
    if (!x) {
      throw new ProviderUncertain();
    }
    return this.vault.open(aad, x.sealed);
  }
  private async mirror(db: DB, m: Mirror) {
    const active = m.status === "active";
    const revoked = await sql<{
      id: string;
      marker: string;
      provider_id: string;
    }>`select p.id,p.marker,p.provider_id
   from nw_members g join nw_projects p on p.id=g.project_id where g.subject=${m.subject} and not g.desired and p.provider_id is not null`.execute(
      db,
    );
    if (m.provider_id) {
      for (const p of revoked.rows) {
        await this.forge.assertRepo(
          p.id,
          p.marker,
          this.binding.orgId,
          p.provider_id,
        );
        await this.forge.assertMirror(m.marker, m.provider_id);
        await this.forge.revoke(p.id, mirrorLogin(m.marker));
      }
    }
    const id = await this.forge.identity(
      m.marker,
      m.provider_id,
      await this.password(db, m.subject, m.marker),
      active,
    );
    await sql`update nw_mirrors set provider_id=coalesce(provider_id,${id}),active=${active && id !== null},failure=false,needs_check=false
   where subject=${m.subject} and marker=${m.marker} and exists(select from iam_users u where u.id=${m.subject} and u.status=${m.status})`.execute(
      db,
    );
  }
  private async project(db: DB, p: Project) {
    if (p.state === "removing") {
      await this.forge.removeRepository(
        p.id,
        p.marker,
        this.binding.orgId,
        p.provider_id,
      );
      await sql`delete from nw_projects where id=${p.id} and marker=${p.marker} and state='removing'`.execute(
        db,
      );
      return;
    }
    if (p.status !== "active") {
      return;
    }
    const r = await this.forge.repository(
      p.id,
      p.marker,
      this.binding.orgId,
      p.provider_id,
    );
    await sql`update nw_projects set provider_id=${r.id},initial_sha=${r.sha},state='pending' where id=${p.id} and marker=${p.marker} and state not in ('removing','available')`.execute(
      db,
    );
  }
  private async member(db: DB, m: Member) {
    await this.forge.assertRepo(
      m.project_id,
      m.marker,
      this.binding.orgId,
      m.repo,
    );
    await this.forge.assertMirror(m.user_marker, m.provider_id);
    if (!m.desired) {
      await this.forge.revoke(m.project_id, mirrorLogin(m.user_marker));
      await this.db.transaction().execute(async (trx) => {
        await sql`delete from nw_read_secrets where subject=${m.subject} and project_id=${m.project_id} and epoch<=${m.epoch}`.execute(
          trx,
        );
        await sql`update nw_members set applied=${m.epoch} where project_id=${m.project_id} and subject=${m.subject} and epoch=${m.epoch} and not desired`.execute(
          trx,
        );
      });
      return;
    }
    if (m.status !== "active" || !m.active) {
      return;
    }
    const credential = await this.forge.grant(
      m.project_id,
      {
        name: mirrorLogin(m.user_marker),
        password: await this.password(db, m.subject, m.user_marker),
      },
      m.epoch,
      m.repo,
      m.provider_id,
      m.initial_sha,
    );
    const sealed = this.vault.seal(
      "read:" +
        this.binding.marker +
        ":" +
        m.repo +
        ":" +
        m.provider_id +
        ":" +
        m.epoch,
      credential.token,
    );
    await this.db.transaction().execute(async (trx) => {
      const live =
        await sql`update nw_members g set applied=${m.epoch} where project_id=${m.project_id} and subject=${m.subject} and epoch=${m.epoch}
    and desired and exists(select from iam_users u where u.id=g.subject and u.status='active') returning g.subject`.execute(
          trx,
        );
      if (!live.rows.length) {
        return;
      } // A raced withdrawal wins. The current generation will remove the obsolete provider ACL.
      await sql`insert into nw_read_secrets(project_id,subject,epoch,token_id,sealed) values(${m.project_id},${m.subject},${m.epoch},${credential.id},${sealed})
   on conflict(project_id,subject) do update set epoch=excluded.epoch,token_id=excluded.token_id,sealed=excluded.sealed`.execute(
        trx,
      );
      await sql`update nw_projects set state='available' where id=${m.project_id} and owner_id=${m.subject} and state in ('pending','unavailable')`.execute(
        trx,
      );
    });
  }
  private async cleanup(db: DB, c: Cleanup) {
    // Session-level fence, not a SQL transaction: changes to grace/hold/cancellation take the same key.
    await sql`select pg_advisory_lock(hashtextextended('nw-cleanup:' || ${c.subject}::text,0))`.execute(
      db,
    );
    try {
      const current = await sql<{
        marker: string;
        observed: string | null;
      }>`select m.marker,m.provider_id as observed from nw_cleanup o
    join iam_account_deletions d on d.user_id=o.subject and d.attempt_id=o.attempt
    join iam_users u on u.id=o.subject join nw_mirrors m on m.subject=o.subject
    where o.subject=${c.subject} and o.attempt=${c.attempt} and o.verified_at is null and m.marker=o.mirror_marker
    and d.cancelled_at is null and d.executed_at is null and d.scheduled_for<=now() and d.legal_hold_reason is null
    and u.status='pending_deletion' and not m.needs_check and not m.active`.execute(
        db,
      );
      const live = current.rows[0];
      if (!live) {
        return;
      }
      await this.forge.removeIdentity(
        live.marker,
        live.observed ?? c.provider_id,
      );
      await this.db.transaction().execute(async (trx) => {
        const verified =
          await sql`update nw_cleanup o set verified_at=now(),proof='removed',provider_id=${live.observed ?? c.provider_id}
     where subject=${c.subject} and attempt=${c.attempt} and mirror_marker=${live.marker} and exists(select from iam_account_deletions d
      where d.user_id=o.subject and d.attempt_id=o.attempt and d.cancelled_at is null and d.executed_at is null and d.scheduled_for<=now() and d.legal_hold_reason is null)
      returning subject`.execute(trx);
        if (verified.rows.length) {
          await sql`delete from nw_mirrors where subject=${c.subject} and marker=${live.marker}`.execute(
            trx,
          );
        }
      });
    } finally {
      await sql`select pg_advisory_unlock(hashtextextended('nw-cleanup:' || ${c.subject}::text,0))`.execute(
        db,
      );
    }
  }
  /** One serial drain per installation; provider calls always occur outside a SQL transaction. */
  async run() {
    await this.db.connection().execute(async (conn) => {
      const lock = await sql<{
        ok: boolean;
      }>`select pg_try_advisory_lock(69034123,239) as ok`.execute(conn);
      if (!lock.rows[0]?.ok) {
        return;
      }
      try {
        const i = (
          await sql<{
            marker: string;
            org_id: string;
            admitted: boolean;
          }>`select marker,org_id,admitted from nw_installation where singleton`.execute(
            conn,
          )
        ).rows[0];
        if (!i?.admitted) {
          return;
        }
        if (
          i.marker !== this.binding.marker ||
          i.org_id !== this.binding.orgId
        ) {
          await sql`update nw_installation set admitted=false,verified_until=null where singleton`.execute(
            conn,
          );
          return;
        }
        try {
          await this.forge.binding(i.marker, i.org_id);
        } catch (error) {
          await sql`update nw_installation set verified_until=null where singleton`.execute(
            conn,
          );
          throw error;
        }
        // A stopped Worker cannot leave cached provider health valid indefinitely.
        await sql`update nw_installation set verified_until=clock_timestamp()+interval '30 seconds' where singleton and admitted`.execute(
          conn,
        );
        const mirrors =
          await sql<Mirror>`select m.*,u.status from nw_mirrors m join iam_users u on u.id=m.subject where needs_check and next_run<=now() order by next_run,subject limit 8`.execute(
            conn,
          );
        for (const m of mirrors.rows) {
          try {
            await this.mirror(conn, m);
          } catch {
            await sql`update nw_mirrors set failure=true,next_run=now()+${retrySeconds}*interval '1 second' where subject=${m.subject}`.execute(
              conn,
            );
          }
        }
        const projects =
          await sql<Project>`select p.*,u.status from nw_projects p join iam_users u on u.id=p.owner_id where p.next_run<=now() and (p.state='removing' or(p.initial_sha is null and u.status='active')) order by p.next_run,p.id limit 8`.execute(
            conn,
          );
        for (const p of projects.rows) {
          try {
            await this.project(conn, p);
          } catch {
            await sql`update nw_projects set state=case when state='removing' then state else 'unavailable' end,next_run=now()+${retrySeconds}*interval '1 second' where id=${p.id}`.execute(
              conn,
            );
          }
        }
        const members =
          await sql<Member>`select g.*,p.provider_id as repo,p.marker,p.initial_sha,m.provider_id,m.marker as user_marker,u.status,m.active from nw_members g join nw_projects p on p.id=g.project_id join nw_mirrors m on m.subject=g.subject join iam_users u on u.id=g.subject
  where g.epoch<>g.applied and g.next_run<=now() and p.initial_sha is not null and p.state<>'removing' and m.provider_id is not null and not m.needs_check
  and (not g.desired or(m.active and u.status='active')) order by g.next_run,g.project_id,g.subject limit 16`.execute(
            conn,
          );
        for (const m of members.rows) {
          try {
            await this.member(conn, m);
          } catch {
            await sql`update nw_members set next_run=now()+${retrySeconds}*interval '1 second' where project_id=${m.project_id} and subject=${m.subject} and epoch=${m.epoch}`.execute(
              conn,
            );
          }
        }
        const due =
          await sql<Cleanup>`select o.* from nw_cleanup o join iam_account_deletions d on d.user_id=o.subject and d.attempt_id=o.attempt
   join iam_users u on u.id=o.subject join nw_mirrors m on m.subject=o.subject
   where o.verified_at is null and o.next_run<=now() and d.cancelled_at is null and d.executed_at is null and d.scheduled_for<=now() and d.legal_hold_reason is null
   and u.status='pending_deletion' and m.marker=o.mirror_marker and not m.needs_check and not m.active
   order by o.next_run,d.scheduled_for,o.subject limit 8`.execute(conn);
        for (const c of due.rows) {
          try {
            await this.cleanup(conn, c);
          } catch {
            // Backoff belongs to the exact attempt; stale completions and retry updates cannot touch a new request.
            await sql`update nw_cleanup set failure_count=failure_count+1,
            next_run=now()+least(300,15*power(2,least(failure_count,5)))*interval '1 second'
            where subject=${c.subject} and attempt=${c.attempt} and verified_at is null`.execute(
              conn,
            );
          }
        }
      } finally {
        await sql`select pg_advisory_unlock(69034123,239)`.execute(conn);
      }
    });
  }
}
