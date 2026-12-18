// Synthetic exchange only. Never print or persist a packet or a thrown application error.
import { isDeepStrictEqual } from "node:util";
import { createReadStream, writeFileSync } from "node:fs";

export const operations = ["signup", "get", "put", "disabled"];
export const controls = [
  ["signup", "original", "pass"],
  ["get", "original", "pass"],
  ["put", "original", "pass"],
  ["disabled", "original", "pass"],
  ["signup", "add-field", "pass"],
  ["signup", "rename-field", "signup.userId"],
  ["get", "string-flag", "preferences.enabled"],
  ["get", "empty-get", "preferences.list"],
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
export function changed(wire, change) {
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
    case "string-flag":
      doc.data.find((item) => item.enabled === false).enabled = "false";
      break;
    default:
      throw new Witness("control.unknown");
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
      observed: error instanceof Witness ? error.observed : "unknown",
    };
  }
  const bytes = Buffer.from(JSON.stringify(response));
  check(bytes.length <= 128 * 1024, "ipc.size");
  writeFileSync(4, bytes);
}
