import {
  type Credits,
  matchShell,
  type Mode,
  permitsSource,
  shellRules,
  takeSenderCredit,
  takeWireCredit,
} from "./shell-policy.ts";

export interface GatePhase extends Credits {
  tab: string;
  name: string;
  armed: boolean;
  mode: Mode;
}
export interface Source {
  tab: string;
  main: boolean;
  profile: boolean;
}
export interface Sender {
  slot: string;
  shape: boolean;
  marked: boolean;
  stack: string;
}
export type Denial =
  | "inactive-or-wrong-tab"
  | "outside-phase"
  | "shape"
  | "marker"
  | "initiator"
  | "excess";

/** The operator and the isolated positive control use the same sender and delivery gates. */
export class ShellGate {
  private readonly stacks = new Map<string, Set<string>>();

  authorize(
    s: GatePhase | undefined,
    source: Source,
    v: Sender,
  ): Denial | null {
    if (!s?.armed || s.tab !== source.tab || !source.main) {
      return "inactive-or-wrong-tab";
    }
    const rule = shellRules.find((r) => r.path === v.slot);
    if (!rule || !permitsSource(rule, s.tab, s.mode, s.name, source.profile)) {
      return "outside-phase";
    }
    if (v.marked) {
      return "marker";
    }
    if (!v.shape) {
      return "shape";
    }
    const key = [s.tab, s.name, rule.path].join(":");
    if (s.mode === "compare" && !this.stacks.get(key)?.has(v.stack)) {
      return "initiator";
    }
    if (!takeSenderCredit(s, rule.path)) {
      return "excess";
    }
    if (s.mode === "learn") {
      const known = this.stacks.get(key) ?? new Set<string>();
      known.add(v.stack);
      this.stacks.set(key, known);
    }
    return null;
  }

  deliver(
    s: GatePhase | undefined,
    source: Source,
    url: URL,
    origin: string,
    method: string,
  ) {
    if (!s?.armed || s.tab !== source.tab || !source.main) {
      return false;
    }
    const { rule, exact } = matchShell(url, origin, method);
    return (
      !!rule &&
      exact &&
      permitsSource(rule, s.tab, s.mode, s.name, source.profile) &&
      takeWireCredit(s, rule.path)
    );
  }
}
