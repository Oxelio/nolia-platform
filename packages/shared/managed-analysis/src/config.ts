/** Public, non-secret installation presentation. No URLs or keys are accepted from a receipt. */
export interface Descriptor {
  installation: string;
  origin: string;
  model: string;
  generation: string;
  issuer: string;
  publicKey: string;
  qualifiedUntil: number;
}
export interface ManagedSettings {
  imageDigest: string;
  modelDigest: string;
  backend: "cpu" | "amd" | "nvidia";
  generation: string;
  issuer: string;
  publicKey: string;
  qualification?: {
    installation: string;
    origin: string;
    imageDigest: string;
    model: string;
    modelDigest: string;
    backend: string;
    generation: string;
    issuer: string;
    publicKey: string;
    until: number;
  };
}
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function fields(
  value: unknown,
  names: readonly string[],
): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length === names.length &&
    names.every((k) => Object.hasOwn(value, k))
  );
}
export function id(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)
  );
}
export function moment(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
const digest = (v: unknown) =>
  typeof v === "string" && /^sha256:[0-9a-f]{64}$/u.test(v);
const key = (v: unknown) =>
  typeof v === "string" && /^[A-Za-z0-9_-]{43}$/u.test(v);
const backend = (v: unknown) => v === "cpu" || v === "amd" || v === "nvidia";
function secureOrigin(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 300) {
    return false;
  }
  try {
    const url = new URL(v);
    return url.protocol === "https:" && url.origin === v;
  } catch {
    return false;
  }
}
const qFields = [
  "installation",
  "origin",
  "imageDigest",
  "model",
  "modelDigest",
  "backend",
  "generation",
  "issuer",
  "publicKey",
  "until",
];
function validQualification(v: unknown): boolean {
  return (
    fields(v, qFields) &&
    id(v["installation"]) &&
    secureOrigin(v["origin"]) &&
    digest(v["imageDigest"]) &&
    id(v["model"]) &&
    digest(v["modelDigest"]) &&
    backend(v["backend"]) &&
    id(v["generation"]) &&
    id(v["issuer"]) &&
    key(v["publicKey"]) &&
    moment(v["until"])
  );
}
export function validSetup(v: unknown): v is ManagedSettings {
  if (!record(v)) {
    return false;
  }
  const keys = [
    "imageDigest",
    "modelDigest",
    "backend",
    "generation",
    "issuer",
    "publicKey",
  ];
  if (Object.hasOwn(v, "qualification")) {
    if (!validQualification(v["qualification"])) {
      return false;
    }
    keys.push("qualification");
  }
  return (
    fields(v, keys) &&
    digest(v["imageDigest"]) &&
    digest(v["modelDigest"]) &&
    backend(v["backend"]) &&
    id(v["generation"]) &&
    id(v["issuer"]) &&
    key(v["publicKey"])
  );
}
export function describe(
  s: ManagedSettings | undefined,
  installation: string,
  origin: string,
  model: string | undefined,
): Descriptor | null {
  const q = s?.qualification;
  if (
    !s ||
    !q ||
    !model ||
    q.installation !== installation ||
    q.origin !== origin ||
    q.model !== model
  ) {
    return null;
  }
  if (
    q.imageDigest !== s.imageDigest ||
    q.modelDigest !== s.modelDigest ||
    q.backend !== s.backend ||
    q.generation !== s.generation ||
    q.issuer !== s.issuer ||
    q.publicKey !== s.publicKey
  ) {
    return null;
  }
  return {
    installation,
    origin,
    model,
    generation: s.generation,
    issuer: s.issuer,
    publicKey: s.publicKey,
    qualifiedUntil: q.until,
  };
}
export function descriptor(v: unknown, origin: string): v is Descriptor {
  return (
    fields(v, [
      "installation",
      "origin",
      "model",
      "generation",
      "issuer",
      "publicKey",
      "qualifiedUntil",
    ]) &&
    id(v["installation"]) &&
    secureOrigin(origin) &&
    v["origin"] === origin &&
    id(v["model"]) &&
    id(v["generation"]) &&
    id(v["issuer"]) &&
    key(v["publicKey"]) &&
    moment(v["qualifiedUntil"])
  );
}
