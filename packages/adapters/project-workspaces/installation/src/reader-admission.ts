import { ProjectError } from "@nolia/project-workspaces";
import { type QueryExecutorProvider, sql } from "kysely";

export interface ReadAdmission {
  installation: string;
  org_id: string;
  repo: string;
  project_marker: string;
  mirror: string;
  mirror_marker: string;
  epoch: number;
}
export async function readAdmission(
  db: QueryExecutorProvider,
  subject: string,
  project: string,
) {
  const row = (
    await sql<ReadAdmission>`select i.marker as installation, i.org_id, p.provider_id as repo,
       p.marker as project_marker, u.provider_id as mirror, u.marker as mirror_marker, m.epoch
    from nw_projects p join nw_members m on m.project_id=p.id
    join nw_mirrors u on u.subject=m.subject join iam_users a on a.id=u.subject
    cross join nw_installation i
    where p.id=${project} and m.subject=${subject}
    and p.state='available' and p.provider_id is not null
    and a.status='active' and u.provider_id is not null and u.active and not u.needs_check and not u.failure
    and m.desired and m.epoch=m.applied
    and i.admitted and i.verified_until>clock_timestamp()`.execute(db)
  ).rows[0];
  if (!row) {
    throw new ProjectError("not_found");
  }
  return row;
}
export function readStamp(a: ReadAdmission): string {
  return JSON.stringify([
    a.installation,
    a.org_id,
    a.repo,
    a.project_marker,
    a.mirror,
    a.mirror_marker,
    a.epoch,
  ]);
}
export async function assertReadStamp(
  db: QueryExecutorProvider,
  subject: string,
  project: string,
  stamp: string,
) {
  const admission = await readAdmission(db, subject, project);
  if (readStamp(admission) !== stamp) {
    throw new ProjectError("not_found");
  }
  return admission;
}
