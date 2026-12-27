import {
  type Definition,
  parseDefinition,
  type PersonalProfile,
  ProfileError,
  requireActiveFields,
} from "../domain/definition.js";
import {
  type Change,
  change,
  type Mutation,
  newDraft,
} from "../domain/lifecycle.js";
export interface OwnerRecords {
  list(activeOnly: boolean): Promise<readonly PersonalProfile[]>;
  get(id: string): Promise<PersonalProfile | null>;
  insert(p: PersonalProfile): Promise<void>;
  update(previous: PersonalProfile, next: PersonalProfile): Promise<boolean>;
  event(id: string, action: Mutation): Promise<void>;
}
/** Every operation runs under the trusted session owner. No unfiltered or administrative repository exists. */
export interface OwnerStore {
  withOwner<T>(
    id: string,
    action: (records: OwnerRecords) => Promise<T>,
  ): Promise<T>;
}
export type SnapshotRecord = Omit<
  PersonalProfile,
  "definition" | "createdAt" | "updatedAt" | "state"
> & { readonly definition: Omit<Definition, "instructions"> };
export function snapshotRecord(p: PersonalProfile): SnapshotRecord {
  requireActiveFields(p.definition);
  const { instructions: _private, ...definition } = p.definition;
  return {
    id: p.id,
    writeVersion: p.writeVersion,
    materialRevision: p.materialRevision,
    definition,
  };
}
async function required(records: OwnerRecords, id: string) {
  const p = await records.get(id);
  if (!p) {
    throw new ProfileError("missing");
  }
  return p;
}
export class PrivateProfiles {
  constructor(
    readonly store: OwnerStore,
    private readonly identifier: () => string,
    private readonly now: () => string,
  ) {}
  list(owner: string) {
    return this.store.withOwner(owner, (r) => r.list(false));
  }
  get(owner: string, id: string) {
    return this.store.withOwner(owner, (r) => required(r, id));
  }
  async snapshot(owner: string) {
    const profiles = await this.store.withOwner(owner, (r) => r.list(true));
    return {
      owner,
      count: profiles.length,
      profiles: profiles.map(snapshotRecord),
    };
  }
  create(owner: string, input: unknown) {
    return this.store.withOwner(owner, (r) =>
      this.draft(r, parseDefinition(input), "create"),
    );
  }
  copy(owner: string, id: string) {
    return this.store.withOwner(owner, async (r) =>
      this.draft(r, (await required(r, id)).definition, "copy"),
    );
  }
  private async draft(
    r: OwnerRecords,
    d: Definition,
    action: "create" | "copy",
  ) {
    const p = newDraft(this.identifier(), d, this.now());
    await r.insert(p);
    await r.event(p.id, action);
    return p;
  }
  mutate(
    owner: string,
    id: string,
    expected: number,
    input: { kind: "save"; definition: unknown } | Change,
  ) {
    return this.store.withOwner(owner, async (r) => {
      const old = await required(r, id);
      const request: Change =
        input.kind === "save"
          ? { kind: "save", definition: parseDefinition(input.definition) }
          : input;
      const next = change(old, expected, request, this.now());
      if (!(await r.update(old, next))) {
        throw new ProfileError("conflict");
      }
      await r.event(id, request.kind);
      return next;
    });
  }
}
