import type {
  ProjectCommand,
  ProjectDetail,
  ProjectIdentityState,
  ProjectStore,
  ProjectSummary,
} from "@nolia/project-workspaces";
import { ProjectError } from "@nolia/project-workspaces";
import { type Kysely, type QueryExecutorProvider, sql } from "kysely";

type DB = QueryExecutorProvider;
interface Row {
  id: string;
  name: string;
  purpose: string;
  owner_id: string;
  state: ProjectSummary["state"];
  offered_to: string | null;
  created_by: string | null;
  request_key: string;
}
type Audit<Schema> = (
  trx: Kysely<Schema>,
  actor: string,
  project: string,
  action: string,
) => Promise<void>;
function summary(row: Row, subject: string): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    owner: row.owner_id === subject,
    state: row.state,
  };
}
async function subjects(trx: DB, ids: string[]) {
  const rows = await sql<{
    id: string;
    status: string;
  }>`select id,status from iam_users where id=any(${[...new Set(ids)].sort((a, b) => a.localeCompare(b, "en"))}::uuid[]) order by id for update`.execute(
    trx,
  );
  return new Set(
    rows.rows.filter((r) => r.status === "active").map((r) => r.id),
  );
}
async function guarded(trx: DB, subject: string) {
  if (!(await subjects(trx, [subject])).has(subject)) {
    throw new ProjectError("inactive");
  }
  await checkAdmission(trx);
}
async function checkAdmission(trx: DB) {
  if (
    !(
      await sql`select from nw_installation where admitted and verified_until>clock_timestamp()`.execute(
        trx,
      )
    ).rows.length
  ) {
    throw new ProjectError("unavailable");
  }
}
async function enroll(trx: DB, subject: string) {
  await sql`insert into nw_mirrors(subject) values(${subject}) on conflict(subject) do nothing`.execute(
    trx,
  );
}
async function mirrorState(
  trx: DB,
  subject: string,
): Promise<ProjectIdentityState> {
  const x = (
    await sql<{
      active: boolean;
      needs_check: boolean;
      failure: boolean;
      provider_id: string | null;
    }>`select active,needs_check,failure,provider_id from nw_mirrors where subject=${subject}`.execute(
      trx,
    )
  ).rows[0];
  if (!x || x.failure) {
    return "unavailable";
  }
  if (x.provider_id && x.active && !x.needs_check) {
    return "available";
  }
  return "pending";
}
async function needMirror(trx: DB, subject: string) {
  if ((await mirrorState(trx, subject)) !== "available") {
    throw new ProjectError("unavailable");
  }
}
async function visible(trx: DB, id: string, subject: string) {
  const result = await sql<Row>`select p.* from nw_projects p
 where p.id=${id} and (p.owner_id=${subject} or (p.state='available' and exists(
 select from nw_members m join nw_mirrors u on u.subject=m.subject
 where m.project_id=p.id and m.subject=${subject} and m.desired and m.epoch=m.applied and u.active and not u.needs_check)))`.execute(
    trx,
  );
  if (!result.rows[0]) {
    throw new ProjectError("not_found");
  }
  return result.rows[0];
}
/** Human-side repository. No Forgejo transport or credential is accessible here. */
export class PostgresProjects<Schema> implements ProjectStore {
  constructor(
    private readonly db: Kysely<Schema>,
    private readonly audit: Audit<Schema>,
  ) {}
  async identity(subject: string) {
    return this.db.transaction().execute(async (trx) => {
      await guarded(trx, subject);
      await enroll(trx, subject);
      return mirrorState(trx, subject);
    });
  }
  async list(subject: string) {
    return this.db.transaction().execute(async (trx) => {
      await guarded(trx, subject);
      await enroll(trx, subject);
      if ((await mirrorState(trx, subject)) !== "available") {
        return [];
      }
      const rows =
        await sql<Row>`select p.* from nw_projects p where p.owner_id=${subject} or
   (p.state='available' and exists (select from nw_members m join nw_mirrors u on u.subject=m.subject
   where m.project_id=p.id and m.subject=${subject} and m.desired and m.epoch=m.applied and u.active and not u.needs_check))
   order by p.name,p.id`.execute(trx);
      return rows.rows.map((r) => summary(r, subject));
    });
  }
  async create(subject: string, key: string, name: string, purpose: string) {
    // Commit first-use enrollment separately even if the request must wait for provisioning.
    if ((await this.identity(subject)) !== "available") {
      throw new ProjectError("unavailable");
    }
    return this.db.transaction().execute(async (trx) => {
      await guarded(trx, subject);
      await needMirror(trx, subject);
      const inserted =
        await sql<Row>`insert into nw_projects(created_by,request_key,owner_id,name,purpose)
   values(${subject},${key},${subject},${name},${purpose}) on conflict(created_by,request_key) do nothing returning *`.execute(
          trx,
        );
      const row =
        inserted.rows[0] ??
        (
          await sql<Row>`select * from nw_projects where created_by=${subject} and request_key=${key}`.execute(
            trx,
          )
        ).rows[0];
      if (
        row?.owner_id !== subject ||
        row.name !== name ||
        row.purpose !== purpose
      ) {
        throw new ProjectError("conflict");
      }
      if (inserted.rows.length) {
        await sql`insert into nw_members(project_id,subject) values(${row.id},${subject})`.execute(
          trx,
        );
        await this.audit(trx, subject, row.id, "created");
      }
      return summary(row, subject);
    });
  }
  async detail(subject: string, id: string): Promise<ProjectDetail> {
    return this.db.transaction().execute(async (trx) => {
      await guarded(trx, subject);
      await needMirror(trx, subject);
      const row = await visible(trx, id, subject);
      const members =
        row.owner_id === subject
          ? (
              await sql<{
                subject: string;
                state: "pending" | "active";
              }>`select subject,
   case when applied=epoch then 'active' else 'pending' end as state from nw_members where project_id=${id} and desired order by subject`.execute(
                trx,
              )
            ).rows
          : [];
      return {
        ...summary(row, subject),
        members,
        offeredToMe: row.offered_to === subject,
      };
    });
  }
  async change(subject: string, id: string, command: ProjectCommand) {
    await this.db.transaction().execute(async (trx) => {
      const { p, eligible } = await loadChange(trx, subject, id, command);
      if (command.kind === "accept-transfer") {
        await acceptTransfer(trx, p, subject, eligible);
      } else {
        await changeOwnedProject(trx, p, subject, command, eligible);
      }
      await this.audit(trx, subject, id, command.kind);
    });
  }
}
async function loadChange(
  trx: DB,
  subject: string,
  id: string,
  command: ProjectCommand,
) {
  const snapshot = (
    await sql<Row>`select * from nw_projects where id=${id} and (owner_id=${subject} or offered_to=${subject})`.execute(
      trx,
    )
  ).rows[0];
  if (!snapshot) {
    throw new ProjectError("not_found");
  }
  const extra = "subject" in command ? [command.subject] : [];
  const eligible = await subjects(
    trx,
    [subject, snapshot.owner_id, ...extra].sort((a, b) =>
      a.localeCompare(b, "en"),
    ),
  );
  if (!eligible.has(subject)) {
    throw new ProjectError("inactive");
  }
  await checkAdmission(trx);
  await needMirror(trx, subject);
  const p = (
    await sql<Row>`select * from nw_projects where id=${id} for update`.execute(
      trx,
    )
  ).rows[0];
  if (snapshot.owner_id !== p?.owner_id) {
    throw new ProjectError("not_found");
  }
  return { p, eligible };
}
async function acceptTransfer(
  trx: DB,
  p: Row,
  subject: string,
  eligible: Set<string>,
) {
  if (
    p.offered_to !== subject ||
    p.owner_id === subject ||
    p.state !== "available" ||
    !eligible.has(p.owner_id)
  ) {
    throw new ProjectError("not_found");
  }
  await visible(trx, p.id, subject);
  await sql`update nw_projects set owner_id=${subject},offered_to=null where id=${p.id}`.execute(
    trx,
  );
}
async function changeOwnedProject(
  trx: DB,
  p: Row,
  subject: string,
  command: Exclude<ProjectCommand, { kind: "accept-transfer" }>,
  eligible: Set<string>,
) {
  if (p.owner_id !== subject) {
    throw new ProjectError("not_found");
  }
  if (p.state === "removing") {
    throw new ProjectError("conflict");
  }
  const id = p.id;
  switch (command.kind) {
    case "remove":
      if (command.confirmation !== id) {
        throw new ProjectError("invalid");
      }
      await sql`update nw_projects set state='removing',next_run=now(),offered_to=null where id=${id}`.execute(
        trx,
      );
      await sql`update nw_members set desired=false,epoch=epoch+1,next_run=now() where project_id=${id} and desired`.execute(
        trx,
      );
      break;
    case "offer-transfer":
      if (
        !eligible.has(command.subject) ||
        command.subject === subject ||
        p.state !== "available"
      ) {
        throw new ProjectError("invalid");
      }
      await visible(trx, id, command.subject);
      await sql`update nw_projects set offered_to=${command.subject} where id=${id}`.execute(
        trx,
      );
      break;
    case "grant":
      if (!eligible.has(command.subject)) {
        throw new ProjectError("invalid");
      }
      await enroll(trx, command.subject);
      await sql`insert into nw_members(project_id,subject) values(${id},${command.subject}) on conflict(project_id,subject)
      do update set desired=true,epoch=nw_members.epoch+1,next_run=now() where not nw_members.desired`.execute(
        trx,
      );
      break;
    case "withdraw":
      if (command.subject === subject) {
        throw new ProjectError("invalid");
      }
      await sql`update nw_members set desired=false,epoch=epoch+1,next_run=now() where project_id=${id} and subject=${command.subject} and desired`.execute(
        trx,
      );
      await sql`update nw_projects set offered_to=null where id=${id} and offered_to=${command.subject}`.execute(
        trx,
      );
      break;
  }
}
