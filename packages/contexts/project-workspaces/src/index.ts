/** Project is the authority for private membership. Neither a Nolia role nor a profile grants access. */
export type ProjectCommand =
  | { kind: "grant" | "withdraw" | "offer-transfer"; subject: string }
  | { kind: "accept-transfer" }
  | { kind: "remove"; confirmation: string };
export type ProjectIdentityState = "pending" | "available" | "unavailable";
export type ProjectState = "pending" | "available" | "unavailable" | "removing";
export interface ProjectSummary {
  id: string;
  name: string;
  purpose: string;
  owner: boolean;
  state: ProjectState;
}
export interface ProjectDetail extends ProjectSummary {
  members: readonly { subject: string; state: "pending" | "active" }[];
  offeredToMe: boolean;
}
export type ProjectErrorCode =
  "invalid" | "inactive" | "not_found" | "conflict" | "unavailable";
export class ProjectError extends Error {
  constructor(public readonly code: ProjectErrorCode) {
    super("project." + code);
  }
}
export function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(value)
  ) {
    throw new ProjectError("invalid");
  }
  return value.toLowerCase();
}
export function projectLabel(
  value: unknown,
  limit: number,
  optional = false,
): string {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) {
    throw new ProjectError("invalid");
  }
  const text = value.trim();
  if ((!text && !optional) || [...text].length > limit) {
    throw new ProjectError("invalid");
  }
  return text;
}
export interface ProjectStore {
  identity(subject: string): Promise<ProjectIdentityState>;
  list(subject: string): Promise<ProjectSummary[]>;
  create(
    subject: string,
    key: string,
    name: string,
    purpose: string,
  ): Promise<ProjectSummary>;
  detail(subject: string, id: string): Promise<ProjectDetail>;
  change(subject: string, id: string, command: ProjectCommand): Promise<void>;
}
export class PrivateProjects {
  constructor(private readonly store: ProjectStore) {}
  identity(subject: string) {
    return this.store.identity(uuid(subject));
  }
  list(subject: string) {
    return this.store.list(uuid(subject));
  }
  create(subject: string, key: string, name: string, purpose = "") {
    return this.store.create(
      uuid(subject),
      uuid(key),
      projectLabel(name, 100),
      projectLabel(purpose, 500, true),
    );
  }
  detail(subject: string, id: string) {
    return this.store.detail(uuid(subject), uuid(id));
  }
  change(subject: string, id: string, command: ProjectCommand) {
    if ("subject" in command) {
      return this.store.change(uuid(subject), uuid(id), {
        ...command,
        subject: uuid(command.subject),
      });
    }
    if (command.kind === "remove" && command.confirmation !== uuid(id)) {
      throw new ProjectError("invalid");
    }
    return this.store.change(uuid(subject), uuid(id), command);
  }
}

export * from "./reader.js";
