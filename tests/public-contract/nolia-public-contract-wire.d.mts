/** Transport and fixture types only. Each app still owns its business contract. */
export type Op = "signup" | "get" | "put" | "disabled";
export interface Seed {
  userId: string;
  email: string;
  password: string;
  channel: "email";
}
export interface RequestPacket {
  op: Op;
  method: "GET" | "PUT" | "POST";
  path: string;
  media: string | null;
  body: string | null;
}
export interface Wire {
  body: string;
  status: number;
  media: string | null;
}
export interface Entry {
  kind: "captured";
  request: RequestPacket;
  wire: Wire;
}
export interface Rejected {
  kind: "rejected";
  request: RequestPacket;
  status: number;
}
export type Capture = Entry | Rejected;
export const expectedStatus: Record<Op, number>;
export const operations: readonly Op[];
export const controls: readonly (readonly [Op, string, string, string])[];
export class Witness extends Error {
  field: string;
  observed: string | number;
  constructor(field: string, observed?: string | number);
}
export function check(
  value: unknown,
  field: string,
  observed?: string | number,
): asserts value;
export function shape(value: unknown): string;
export function wireBody(bytes: ArrayBuffer | string | Uint8Array): string;
export function raw(body: string): Buffer;
export function matches(left: RequestPacket, right: RequestPacket): boolean;
export function preferenceFor(
  rows: unknown,
  channel: Seed["channel"],
): Record<string, unknown>;
export function changed(
  wire: Wire,
  change: string,
  channel: Seed["channel"],
): Wire;
export function serveDriver<T>(
  run: (packet: T) => Promise<unknown>,
): Promise<void>;
