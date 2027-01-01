import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";
/** A1 creates no identities or repositories in an existing installation. */
export const projectMigrations: Record<string, Migration> = {
  "017_create_private_project_workspaces": {
    async up(db: Kysely<unknown>) {
      await sql`alter table iam_account_deletions add column attempt_id uuid not null default gen_random_uuid();
create table nw_installation (
  singleton boolean primary key default true check(singleton),
  marker uuid not null unique, org_id bigint not null check(org_id > 0),
  admitted boolean not null default false, verified_until timestamptz
);
create table nw_mirrors (
  subject uuid primary key references iam_users(id) on delete restrict,
  marker uuid not null unique default gen_random_uuid(),
  provider_id bigint unique check(provider_id > 0),
  active boolean not null default false,
  needs_check boolean not null default true,
  next_run timestamptz not null default now(), failure boolean not null default false
);
create table nw_projects (
  id uuid primary key default gen_random_uuid(), created_by uuid references iam_users(id) on delete set null,
  request_key uuid not null, marker uuid not null unique default gen_random_uuid(),
  owner_id uuid not null references iam_users(id) on delete restrict, name text not null, purpose text not null,
  state text not null default 'pending' check(state in ('pending','available','unavailable','removing')),
  provider_id bigint unique check(provider_id > 0), initial_sha text, offered_to uuid references iam_users(id) on delete set null,
  next_run timestamptz not null default now(), unique(created_by,request_key)
);
create table nw_members (
  project_id uuid not null references nw_projects(id) on delete cascade, subject uuid not null references nw_mirrors(subject) on delete cascade,
  desired boolean not null default true, epoch integer not null default 1 check(epoch>0),
  applied integer not null default 0 check(applied>=0 and applied<=epoch), next_run timestamptz not null default now(),
  primary key(project_id,subject)
);
create index nw_member_subject on nw_members(subject);
create index nw_project_owner on nw_projects(owner_id);
create table nw_cleanup (
  subject uuid primary key references iam_users(id) on delete cascade, attempt uuid not null unique,
  mirror_marker uuid, provider_id bigint, verified_at timestamptz, proof text check(proof in ('never-managed','removed')),
  next_run timestamptz not null default now(), failure_count integer not null default 0 check(failure_count>=0),
  check((verified_at is null)=(proof is null))
);
create index nw_cleanup_due on nw_cleanup(next_run,subject) where verified_at is null;
create function nw_guard_admission_reopen() returns trigger language plpgsql
set search_path = pg_catalog, public as $admission$
begin
  if new.admitted and not old.admitted and current_user <> pg_get_userbyid((select relowner from pg_class where oid=TG_RELID)) then
    raise exception 'Operator admission required' using errcode='42501';
  end if;
  return new;
end $admission$;
create trigger nw_guard_admission before update of admitted on nw_installation for each row execute function nw_guard_admission_reopen();
create table nw_mirror_secrets (
  subject uuid primary key references nw_mirrors(subject) on delete cascade, sealed text not null
);
create table nw_read_secrets (
  project_id uuid not null, subject uuid not null, epoch integer not null, token_id bigint not null, sealed text not null,
  primary key(project_id,subject),
  foreign key(project_id,subject) references nw_members(project_id,subject) on delete cascade
);
-- Existing deletion requests predate this feature and could never have a managed dependency.
insert into nw_cleanup(subject,attempt,verified_at,proof)
  select user_id,attempt_id,clock_timestamp(),'never-managed'
  from iam_account_deletions where cancelled_at is null and executed_at is null;
create function nw_iam_attempt_fence() returns trigger language plpgsql set search_path=pg_catalog,public as $fn$
begin perform pg_advisory_xact_lock(hashtextextended('nw-cleanup:' || new.user_id::text,0)); return new; end $fn$;
create trigger nw_cleanup_fence before insert or update on iam_account_deletions for each row execute function nw_iam_attempt_fence();
-- A local IAM status change must retire both current and pending authority atomically.
-- Do not restore a prior desired grant on reactivation; require an explicit new grant.
create function nw_iam_status_changed() returns trigger language plpgsql
set search_path = pg_catalog, public as $fn$
begin
  if old.status is distinct from new.status then
    update nw_mirrors set needs_check=true,next_run=now() where subject=new.id;
    if new.status<>'active' then
      update nw_members set desired=false,epoch=epoch+1,next_run=now() where subject=new.id and desired;
      update nw_projects set offered_to=null where offered_to=new.id;
    end if;
  end if;
  return new;
end $fn$;
create trigger nw_iam_status after update of status on iam_users
for each row when (old.status is distinct from new.status) execute function nw_iam_status_changed();`.execute(
        db,
      );
    },
    async down(db: Kysely<unknown>) {
      await sql`do $guard$
    begin
      lock table nw_installation, nw_mirrors, nw_projects, nw_members, nw_cleanup, nw_mirror_secrets, nw_read_secrets in access exclusive mode;
      if exists(select from nw_projects) or exists(select from nw_mirrors) or exists(select from nw_installation)
        or exists(select from nw_cleanup where mirror_marker is not null) then
        raise exception 'Managed project state exists; use a forward migration and coordinated restore.';
      end if;
      drop trigger nw_cleanup_fence on iam_account_deletions;
      drop function nw_iam_attempt_fence();
      alter table iam_account_deletions drop column attempt_id;
      drop trigger nw_iam_status on iam_users;
      drop function nw_iam_status_changed();
      drop table nw_read_secrets, nw_mirror_secrets, nw_cleanup, nw_members, nw_projects, nw_mirrors, nw_installation;
      drop function nw_guard_admission_reopen();
    end $guard$`.execute(db);
    },
  },
};
