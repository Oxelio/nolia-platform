// Synthetic exchange only. Never print or persist a packet or a thrown application error.
import { createReadStream, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

export const expectedStatus = {
  signup: 201,
  get: 200,
  put: 204,
  disabled: 403,
};
export const operations = Object.keys(expectedStatus);
export const controls = [
  ["signup", "original", "pass", "match"],
  ["get", "original", "pass", "match"],
  ["put", "original", "pass", "match"],
  ["disabled", "original", "pass", "match"],
  ["signup", "add-field", "pass", "match"],
  ["signup", "rename-field", "signup.userId", "undefined"],
  ["get", "shuffled", "pass", "match"],
  ["get", "string-flag", "preferences.enabled", "string"],
  ["get", "empty-get", "preferences.list", "null"],
  ["get", "missing-target", "preferences.channel-count", "missing"],
  ["get", "duplicate-target", "preferences.channel-count", "duplicate"],
];

export class Witness extends Error {
  constructor(field, observed = "mismatch") {
    super(field);
    this.field = field;
    this.observed = observed;
  }
}
export function check(condition, field, observed) {
  if (!condition) throw new Witness(field, observed);
}
export function shape(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
const observations = new Set([
  "unknown",
  "undefined",
  "null",
  "array",
  "object",
  "boolean",
  "number",
  "string",
  "mismatch",
  "match",
  "missing",
  "duplicate",
]);
export function safeObserved(value) {
  return observations.has(value) ||
    (Number.isInteger(value) && value >= 100 && value <= 599)
    ? value
    : "unknown";
}
const replayFields = new Set(
  (
    "pass preferences.channel-count preferences.enabled preferences.list preferences.put-result preferences.put-parse " +
    "signup.userId signup.error-code signup.feedback form.field form.submit form.service-calls " +
    "request.target request.credentials request.match request.discovery request.count request.consumption " +
    "wire.204-bytes service.rejected control.unknown control.fixture-channel"
  ).split(" "),
);
export function safeReplayField(field) {
  return replayFields.has(field) ? field : "driver.execution";
}
export function wireBody(bytes) {
  return Buffer.from(bytes).toString("base64");
}
export function raw(body) {
  return Buffer.from(body, "base64");
}
function comparable(request) {
  if (request.body === null) return null;
  if (
    request.media?.split(";")[0].trim().toLowerCase() === "application/json"
  ) {
    // Preserve the difference between no body and a JSON null body.
    return { json: JSON.parse(raw(request.body).toString("utf8")) };
  }
  return { bytes: request.body };
}
export function matches(left, right) {
  return (
    left.op === right.op &&
    left.method === right.method &&
    left.path === right.path &&
    left.media === right.media &&
    isDeepStrictEqual(comparable(left), comparable(right))
  );
}
export function preferenceFor(rows, channel) {
  check(Array.isArray(rows), "preferences.list", shape(rows));
  const targets = rows.filter(
    (row) => row !== null && typeof row === "object" && row.channel === channel,
  );
  check(
    targets.length === 1,
    "preferences.channel-count",
    targets.length ? "duplicate" : "missing",
  );
  return targets[0];
}
function mutatePreferences(rows, change, channel) {
  check(
    typeof channel === "string" && channel.length > 0,
    "control.fixture-channel",
  );
  const target = preferenceFor(rows, channel);
  switch (change) {
    case "shuffled":
      rows.reverse();
      break;
    case "string-flag":
      target.enabled = "false";
      break;
    case "missing-target":
      rows.splice(rows.indexOf(target), 1);
      break;
    case "duplicate-target":
      rows.push({ ...target });
      break;
    default:
      throw new Witness("control.unknown");
  }
}
export function changed(wire, change, channel) {
  // Ordinary replay never parses or reserializes the producer's response.
  if (change === "original") return wire;
  if (change === "empty-get") return { status: 204, media: null, body: "" };
  const doc = JSON.parse(raw(wire.body).toString("utf8"));
  switch (change) {
    case "add-field":
      doc.data.extraPilotField = true;
      break;
    case "rename-field":
      doc.data.replacement = doc.data.userId;
      delete doc.data.userId;
      break;
    default:
      mutatePreferences(doc.data, change, channel);
  }
  return { ...wire, body: wireBody(JSON.stringify(doc)) };
}
export async function readPacket(stream) {
  const parts = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    check(size <= 128 * 1024, "ipc.size");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
export async function serveDriver(execute) {
  // The explicitly single-worker thread pool shares the Vitest process's two
  // extra, anonymous file descriptors. Neither stdout nor an address is a channel.
  const input = createReadStream(null, { fd: 3, autoClose: false });
  const job = await readPacket(input);
  let response;
  try {
    response = { ok: true, result: await execute(job) };
  } catch (error) {
    response = {
      ok: false,
      field: error instanceof Witness ? error.field : "driver.execution",
      observed:
        error instanceof Witness ? safeObserved(error.observed) : "unknown",
    };
  }
  const bytes = Buffer.from(JSON.stringify(response));
  check(bytes.length <= 128 * 1024, "ipc.size");
  writeFileSync(4, bytes);
}
