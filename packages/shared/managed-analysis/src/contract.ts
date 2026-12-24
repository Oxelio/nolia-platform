import { type Descriptor, fields, id, moment, record } from "./config.js";
export const LIMITS = {
  excerpt: 4096,
  request: 32768,
  response: 16384,
  lifetime: 30000,
  replay: 60000,
  deadline: 6000,
  grant: 900000,
} as const;
export const path = "/v1/agent-routing/interpret";
export const choice = {
  type: "choice",
  instructions: "Classer uniquement l’intention du texte fourni.",
  criteria: {
    planifier: "Organiser les étapes d’une action.",
    explorer: "Examiner des idées ou des alternatives.",
    ambigu: "L’intention n’est pas assez claire.",
    autre: "Aucune de ces intentions.",
  },
} as const;
export type Intent = keyof typeof choice.criteria;
export const recipient = "installation-managed-ollama";
export const purpose = "classify-intent";
export const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
    v,
  );
export const size = (s: string) => new TextEncoder().encode(s).length;
export function excerpt(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v["length"] <= LIMITS.excerpt &&
    v["trim"]().length > 0 &&
    v["isWellFormed"]() &&
    size(v) <= LIMITS.excerpt
  );
}
export const providerBody = (d: Descriptor, text: string) => ({
  model: d.model,
  state: text,
  questions: { intent: choice },
});
export interface Receipt {
  ref: string;
  subject: string;
  scope: string;
  issuer: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}
export function isReceipt(v: unknown): v is Receipt {
  return (
    fields(v, [
      "ref",
      "subject",
      "scope",
      "issuer",
      "issuedAt",
      "expiresAt",
      "signature",
    ]) &&
    uuid(v["ref"]) &&
    id(v["subject"]) &&
    id(v["scope"]) &&
    id(v["issuer"]) &&
    moment(v["issuedAt"]) &&
    moment(v["expiresAt"]) &&
    v["expiresAt"] > v["issuedAt"] &&
    v["expiresAt"] - v["issuedAt"] <= LIMITS.grant &&
    typeof v["signature"] === "string" &&
    /^[A-Za-z0-9_-]{86}$/u.test(v["signature"])
  );
}
export interface RequestBody {
  attemptId: string;
  expiresAt: number;
  revision: number;
  configVersion: string;
  authority: Receipt;
  text: string;
}
export function isRequest(v: unknown): v is RequestBody {
  return (
    fields(v, [
      "attemptId",
      "expiresAt",
      "revision",
      "configVersion",
      "authority",
      "text",
    ]) &&
    uuid(v["attemptId"]) &&
    moment(v["expiresAt"]) &&
    typeof v["revision"] === "number" &&
    Number.isSafeInteger(v["revision"]) &&
    v["revision"] >= 0 &&
    id(v["configVersion"]) &&
    isReceipt(v["authority"]) &&
    excerpt(v["text"])
  );
}
export function envelope(
  d: Descriptor,
  r: Omit<Receipt, "signature">,
  text: string,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([
      "nolia/managed-intent/1",
      d.installation,
      d.origin,
      d.generation,
      d.issuer,
      d.publicKey,
      purpose,
      [d.origin, recipient, d.model],
      r.ref,
      r.subject,
      r.scope,
      r.issuer,
      r.issuedAt,
      r.expiresAt,
      text,
    ]),
  );
}
function unpack(s: string) {
  return Uint8Array.from(
    atob(s.replaceAll("-", "+").replaceAll("_", "/")),
    // atob produces one Latin-1 code point per byte; iteration never yields an empty string.
    (byte) => byte.codePointAt(0) ?? 0,
  );
}
export async function allowed(
  d: Descriptor,
  r: Receipt,
  text: string,
  subject: string,
  now: number,
) {
  if (
    !excerpt(text) ||
    !isReceipt(r) ||
    r.subject !== subject ||
    r.issuer !== d.issuer ||
    r.issuedAt > now ||
    now >= Math.min(r.expiresAt, d.qualifiedUntil)
  ) {
    return false;
  }
  try {
    const k = await crypto.subtle.importKey(
      "raw",
      unpack(d.publicKey),
      "Ed25519",
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "Ed25519",
      k,
      unpack(r.signature),
      envelope(d, r, text),
    );
  } catch {
    return false;
  }
}
const prob = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const token = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function allowedFields(obj: Record<string, unknown>, keys: string[]) {
  return Object.keys(obj).every((k) => keys.includes(k));
}
function validScores(v: unknown) {
  return (
    record(v) &&
    Object.entries(v).every(
      ([k, n]) => Object.hasOwn(choice.criteria, k) && prob(n),
    )
  );
}
function validAnswer(a: unknown): a is { choice: Intent } {
  if (
    !record(a) ||
    !allowedFields(a, ["type", "choice", "confidence", "probabilities"]) ||
    a["type"] !== "choice" ||
    typeof a["choice"] !== "string" ||
    !Object.hasOwn(choice.criteria, a["choice"])
  ) {
    return false;
  }
  return (
    (!Object.hasOwn(a, "confidence") || prob(a["confidence"])) &&
    (!Object.hasOwn(a, "probabilities") || validScores(a["probabilities"]))
  );
}
export function response(d: Descriptor, v: unknown): { intent: Intent } | null {
  if (
    !record(v) ||
    !allowedFields(v, ["model", "answers", "usage"]) ||
    v["model"] !== d.model ||
    !fields(v["answers"], ["intent"]) ||
    !validAnswer(v["answers"]["intent"])
  ) {
    return null;
  }
  if (
    Object.hasOwn(v, "usage") &&
    (!fields(v["usage"], ["input_tokens", "output_tokens"]) ||
      !token(v["usage"]["input_tokens"]) ||
      !token(v["usage"]["output_tokens"]))
  ) {
    return null;
  }
  return { intent: v["answers"]["intent"].choice };
}
