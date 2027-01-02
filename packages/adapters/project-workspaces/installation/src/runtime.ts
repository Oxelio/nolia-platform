import { readFileSync } from "node:fs";

import type { Kysely } from "kysely";

import { ForgeProvisioner } from "./forgejo.js";
import { ProjectReconciler } from "./reconciler.js";
import { CredentialVault } from "./vault.js";
function secret(file: string) {
  return readFileSync("/run/nolia-project-secrets/" + file, "utf8").trim();
}
export function bindProjectReconciler<S>(db: Kysely<S>) {
  const marker = secret("project_installation"),
    orgId = secret("project_org_id");
  if (!/^[a-f0-9-]{36}$/u.test(marker) || !/^\d+$/u.test(orgId)) {
    throw new Error("Invalid private project installation binding");
  }
  const forge = new ForgeProvisioner(
    { name: "nolia-project-operator", password: secret("project_admin") },
    "nolia-projects",
  );
  return new ProjectReconciler(
    db,
    forge,
    new CredentialVault(secret("project_key")),
    { marker, orgId },
  );
}

import { PrivateRepositoryReader } from "./reader.js";
export function bindProjectReader<S>(db: Kysely<S>) {
  const marker = secret("project_installation"),
    orgId = secret("project_org_id");
  return new PrivateRepositoryReader(
    db,
    new CredentialVault(secret("project_key")),
    { marker, orgId },
  );
}
