export interface ShellRule {
  readonly slot: string;
  readonly path: string;
  readonly query: string;
  readonly method: "GET" | "POST";
  readonly scope: "shell" | "profile";
  readonly body: "none" | "signin" | "mfa";
}
const get = (
  slot: string,
  path: string,
  scope: ShellRule["scope"] = "shell",
  query = "",
): ShellRule => ({ slot, path, query, method: "GET", scope, body: "none" });
const post = (
  slot: string,
  path: string,
  body: ShellRule["body"],
): ShellRule => ({
  slot,
  path,
  query: "",
  method: "POST",
  scope: "shell",
  body,
});

/** Only these static identifiers, never supplied URLs or field values, may enter receipts. */
export const shellRules: readonly ShellRule[] = [
  get("me", "/v1/iam/me"),
  get("unread", "/v1/notifications/unread-count"),
  get("capabilities", "/v1/iam/capabilities"),
  post("signin", "/v1/iam/signin", "signin"),
  post("mfa", "/v1/iam/mfa/challenge/verify", "mfa"),
  post("signout", "/v1/iam/signout", "none"),
  get("sessions", "/v1/iam/me/sessions", "profile"),
  get("password-policy", "/v1/iam/password-policy", "profile"),
  get("mfa-status", "/v1/iam/me/mfa", "profile"),
  get("exports", "/v1/iam/me/exports", "profile"),
  get(
    "security-events",
    "/v1/iam/me/security-events",
    "profile",
    "?page=1&pageSize=25",
  ),
];

interface Match {
  rule: ShellRule | undefined;
  exact: boolean;
}
type Matcher = (url: URL, origin: string, method: string) => Match;
interface Classifier {
  target: Matcher;
  sender(req: Request, origin: string, body: string): Match;
}
declare global {
  interface Window {
    __qaShellMatch: Classifier;
  }
}
/** Self-contained Playwright init script. Node exercises the same sender and wire classifiers. */
export function installShellMatcher(table: readonly ShellRule[]): Classifier {
  const target: Matcher = (url, origin, method) => {
    const rule = table.find((r) => r.path === url.pathname);
    // Compare the entire normalized address, including a stray ? or # delimiter.
    return {
      rule,
      exact:
        !!rule &&
        url.href === origin + rule.path + rule.query &&
        method === rule.method,
    };
  };
  function jsonFields(rule: ShellRule, body: string) {
    const keys = (
      value: unknown,
      want: string,
    ): value is Record<string, unknown> =>
      value !== null &&
      typeof value === "object" &&
      Object.keys(value).sort().join(",") === want;
    try {
      const value: unknown = JSON.parse(body);
      if (rule.body === "signin") {
        return (
          keys(value, "login,password") &&
          keys(value["login"], "kind,value") &&
          (value["login"]["kind"] === "username" ||
            value["login"]["kind"] === "email") &&
          typeof value["login"]["value"] === "string" &&
          typeof value["password"] === "string"
        );
      }
      return (
        rule.body === "mfa" &&
        keys(value, "challengeId,code") &&
        typeof value["code"] === "string" &&
        typeof value["challengeId"] === "string"
      );
    } catch {
      return false;
    }
  }
  function sender(req: Request, origin: string, body: string): Match {
    const match = target(new URL(req.url), origin, req.method);
    const { rule } = match;
    if (
      !match.exact ||
      !rule ||
      req.credentials !== "include" ||
      req.mode !== "cors"
    ) {
      return { rule, exact: false };
    }
    const headers = [...req.headers];
    const exact =
      rule.body === "none"
        ? req.body === null && headers.length === 0
        : req.body !== null &&
          headers.length === 1 &&
          req.headers.get("content-type") === "application/json" &&
          jsonFields(rule, body);
    return { rule, exact };
  }
  const policy = { target, sender };
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "__qaShellMatch", { value: policy });
  }
  return policy;
}
export const { target: matchShell, sender: matchSender } =
  installShellMatcher(shellRules);

export type Mode = "entry" | "learn" | "compare";
export function isProfileEntry(tab: string, mode: Mode, label: string) {
  return tab === "B" && mode === "entry" && label === "profile-entry";
}
export function permitsSource(
  rule: ShellRule,
  tab: string,
  mode: Mode,
  label: string,
  isProfile: boolean,
) {
  return (
    rule.scope !== "profile" || (isProfileEntry(tab, mode, label) && isProfile)
  );
}

/** The five Profile queries are a fixed cold-mount contract, not operator-selected allowances. */
export function phaseBudget(
  tab: string,
  mode: Mode,
  label: string,
  extra: readonly string[],
) {
  const profile = isProfileEntry(tab, mode, label);
  if (!profile && label === "profile-entry") {
    throw new Error("Profile entry requires tab B in entry mode");
  }
  const budget = new Map<string, number>();
  if (profile) {
    for (const r of shellRules.filter((r) => r.scope === "profile")) {
      budget.set(r.path, 1);
    }
  }
  for (const field of extra) {
    const pair = /^([a-z-]+)=(0|[1-9]\d*)$/u.exec(field);
    const r = shellRules.find((candidate) => candidate.slot === pair?.[1]);
    const n = Number(pair?.[2]);
    if (
      !r ||
      r.scope === "profile" ||
      !Number.isSafeInteger(n) ||
      budget.has(r.path) ||
      (mode !== "entry" && !["me", "unread"].includes(r.slot)) ||
      (profile && (n !== 1 || !["me", "unread"].includes(r.slot)))
    ) {
      throw new Error("Unexpected or duplicate phase allowance");
    }
    budget.set(r.path, n);
  }
  return budget;
}

export interface Credits {
  remaining: Map<string, number>;
  seen: Map<string, number>;
}
export function takeSenderCredit(s: Credits, path: string) {
  const left = s.remaining.get(path) ?? 0;
  if (left < 1) {
    return false;
  }
  s.remaining.set(path, left - 1);
  s.seen.set(path, (s.seen.get(path) ?? 0) + 1);
  return true;
}
export function takeWireCredit(s: Credits, path: string) {
  const key = "wire:" + path;
  const n = s.seen.get(key) ?? 0;
  if (n >= (s.seen.get(path) ?? 0)) {
    return false;
  }
  s.seen.set(key, n + 1);
  return true;
}
export function unfilled(s: Credits) {
  return [...s.remaining]
    .filter(([p, n]) => n !== 0 || s.seen.get(p) !== s.seen.get("wire:" + p))
    .map(([p]) => p);
}
