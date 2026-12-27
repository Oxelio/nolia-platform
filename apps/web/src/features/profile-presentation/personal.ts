import {
  type Activity,
  blankDefinition,
  type Capability,
  compatibility,
  parseDefinition,
  requireActiveFields,
  shape,
} from "@nolia/agent-profiles";
export interface PersonalDeclaration {
  readonly id: string;
  readonly name: string;
  readonly revision: number;
  readonly activity: Activity;
  readonly harness: string;
  readonly destination: string;
  readonly location: "local" | "remote";
  readonly model: string;
  readonly variant: string;
  readonly effort: string;
  readonly configurable: boolean;
  readonly persona: string;
  readonly capabilities: readonly Capability[];
  readonly checkable: boolean;
}
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu;
function version(x: unknown): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x > 0;
}
const fields = Object.keys(blankDefinition()).filter(
  (k) => k !== "instructions",
);
function project(value: unknown): PersonalDeclaration {
  if (
    !shape(value, ["id", "materialRevision", "writeVersion", "definition"]) ||
    typeof value.id !== "string" ||
    !uuid.test(value.id) ||
    !version(value.materialRevision) ||
    !version(value.writeVersion) ||
    value.writeVersion < value.materialRevision ||
    !shape(value.definition, fields)
  ) {
    throw new Error("invalid_catalogue");
  }
  // Instructions are intentionally absent in the routing projection; never infer facts from them.
  const d = parseDefinition({
    ...value.definition,
    instructions: "omitted from active projection",
  });
  requireActiveFields(d);
  if (!d.activity || !d.location || !d.reasoning) {
    throw new Error("invalid_catalogue");
  }
  return Object.freeze({
    id: value.id,
    name: d.name,
    revision: value.materialRevision,
    activity: d.activity,
    harness: d.harness,
    destination: d.destination,
    location: d.location,
    model: d.model,
    variant: d.variant,
    effort:
      d.reasoning.kind === "fixed" ? d.reasoning.value : "not-configurable",
    configurable: d.reasoning.kind === "fixed",
    persona: d.persona,
    capabilities: Object.freeze([...d.capabilities]),
    checkable: compatibility(d) !== "uncheckable",
  });
}
export interface SnapshotClock {
  wall(): number;
  mono(): number;
}
const clock: SnapshotClock = {
  wall: () => Date.now(),
  mono: () => performance.now(),
};
export const snapshotLifetime = 15 * 60_000;
export function beginLoad(now: SnapshotClock = clock) {
  return { wall: now.wall(), mono: now.mono() };
}
export class CatalogueLease {
  #closed = false;
  readonly #listeners = new Set<() => void>();
  readonly profiles: readonly PersonalDeclaration[];
  readonly owner: string;
  readonly sessionKey: string;
  readonly start: ReturnType<typeof beginLoad>;
  private readonly now: SnapshotClock;
  constructor(
    input: unknown,
    owner: string,
    sessionKey: string,
    start: ReturnType<typeof beginLoad>,
    now: SnapshotClock = clock,
  ) {
    this.owner = owner;
    this.sessionKey = sessionKey;
    this.start = start;
    this.now = now;
    if (
      !shape(input, ["owner", "count", "profiles"]) ||
      input.owner !== owner ||
      !Array.isArray(input.profiles) ||
      input.count !== input.profiles.length
    ) {
      throw new Error("invalid_catalogue");
    }
    const records = input.profiles.map(project);
    if (new Set(records.map((p) => p.id)).size !== records.length) {
      throw new Error("invalid_catalogue");
    }
    this.profiles = Object.freeze(records);
    if (!this.valid()) {
      throw new Error("expired_catalogue");
    }
  }
  private remaining() {
    return (
      snapshotLifetime -
      Math.max(
        this.now.wall() - this.start.wall,
        this.now.mono() - this.start.mono,
        0,
      )
    );
  }
  valid() {
    if (this.remaining() <= 0) {
      this.#closed = true;
    }
    return !this.#closed;
  }
  invalidate() {
    this.#closed = true;
    for (const listener of this.#listeners) {
      listener();
    }
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    let timer: ReturnType<typeof setTimeout>;
    const recheck = () => {
      clearTimeout(timer);
      if (!this.valid()) {
        listener();
        return;
      }
      timer = setTimeout(recheck, Math.max(1, this.remaining()));
    };
    recheck();
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("pageshow", recheck);
    window.addEventListener("focus", recheck);
    return () => {
      clearTimeout(timer);
      this.#listeners.delete(listener);
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("pageshow", recheck);
      window.removeEventListener("focus", recheck);
    };
  }
}
/** Kept in the authenticated shell only; never in navigation state, storage or a URL. */
export class CatalogueHandoff {
  #reading: { owner: string } | null = null;
  #pending: CatalogueLease | null = null;
  beginRead(owner: string, sessionKey: string) {
    const token = { owner },
      start = beginLoad();
    this.#reading = token;
    const cancel = () => {
      if (this.#reading === token) {
        this.#reading = null;
      }
    };
    return {
      finish: (input: unknown) => {
        if (this.#reading !== token) {
          throw new Error("changed_catalogue");
        }
        cancel();
        return new CatalogueLease(input, owner, sessionKey, start);
      },
      cancel,
    };
  }
  #active: { key: string; lease: CatalogueLease } | null = null;
  stage(lease: CatalogueLease) {
    this.clear();
    this.#pending = lease;
  }
  forRouter(key: string, owner: string, sessionKey: string, pushed: boolean) {
    if (
      this.#active?.key === key &&
      this.#active.lease.owner === owner &&
      this.#active.lease.sessionKey === sessionKey
    ) {
      return this.#active.lease;
    }
    const lease = this.#pending;
    this.#pending = null;
    this.#active = null;
    if (!pushed || lease?.owner !== owner || lease.sessionKey !== sessionKey) {
      return null;
    }
    this.#active = { key, lease };
    return lease;
  }
  clear() {
    this.#reading = null;
    this.#pending = null;
    this.#active = null;
  }
  notify(owner: string, id: string) {
    // While reading we cannot know which IDs the server snapshot contains.
    if (this.#reading?.owner === owner) {
      this.#reading = null;
    }
    for (const lease of [this.#active?.lease, this.#pending]) {
      if (lease?.owner === owner && lease.profiles.some((p) => p.id === id)) {
        lease.invalidate();
      }
    }
  }
}
