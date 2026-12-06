import { expect, it } from "vitest";

import {
  parseAccessTokenKeys,
  parseOAuthIssuer,
} from "./access-token.config.js";

const active = Buffer.alloc(32, 1);
const previous = Buffer.alloc(32, 2);

it("accepts only canonical HTTPS issuer origins", () => {
  expect(parseOAuthIssuer(undefined)).toBeUndefined();
  expect(parseOAuthIssuer("https://issuer.example.test:5443")).toBe(
    "https://issuer.example.test:5443",
  );
  for (const raw of [
    "http://issuer.example.test",
    "https://issuer.example.test/",
    "https://issuer.example.test/path",
    "https://issuer.example.test/?query=secret",
    "https://user:secret@issuer.example.test",
  ]) {
    expect(() => parseOAuthIssuer(raw)).toThrow(
      "Invalid delegated OAuth issuer",
    );
  }
});

it("decodes a distinct active and optional previous key", () => {
  const activeKey = active.toString("base64url");
  const previousKey = previous.toString("base64url");
  expect(parseAccessTokenKeys(JSON.stringify([activeKey]))).toEqual([active]);
  expect(
    parseAccessTokenKeys(JSON.stringify([activeKey, previousKey])),
  ).toEqual([active, previous]);
  for (const keys of [
    undefined,
    JSON.stringify([]),
    JSON.stringify([activeKey, activeKey]),
    JSON.stringify([activeKey, previousKey, activeKey]),
    JSON.stringify([activeKey + "="]),
    JSON.stringify([activeKey.slice(0, -1) + "F"]),
  ]) {
    expect(() => parseAccessTokenKeys(keys)).toThrow(
      "Invalid delegated OAuth access-token keys",
    );
  }
});
