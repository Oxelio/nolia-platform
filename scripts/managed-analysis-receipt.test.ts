import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { allowed } from "../packages/shared/managed-analysis/dist/index.js";
import { issueOffline } from "./managed-analysis-receipt.ts";
test("offline issuer signs only the exact independently granted bytes, rejects a different issuer, and never overwrites output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nolia-offline-")),
    now = Date.now(),
    text = "  Extrait fictif.\n";
  try {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const d = {
      installation: "fixture",
      origin: "https://fixture.invalid",
      model: "fictional:fixture",
      generation: "g1",
      issuer: "fixture-issuer",
      publicKey: publicKey.export({ format: "jwk" }).x ?? "",
      qualifiedUntil: now + 60000,
    };
    const r = {
      ref: randomUUID(),
      subject: "fictional-owner",
      scope: "fictitious-material",
      issuer: d.issuer,
      issuedAt: now - 1000,
      expiresAt: now + 59000,
    };
    const paths = [
      join(dir, "descriptor"),
      join(dir, "record"),
      join(dir, "text"),
      join(dir, "key"),
      join(dir, "receipt"),
    ] as const;
    for (const [i, src] of [
      JSON.stringify(d),
      JSON.stringify(r),
      text,
      privateKey.export({ type: "pkcs8", format: "pem" }),
    ].entries()) {
      const path = paths[i];
      assert.ok(path);
      writeFileSync(path, src, { mode: 0o600 });
    }
    issueOffline(paths, now);
    const result = JSON.parse(readFileSync(paths[4], "utf8"));
    assert.equal(await allowed(d, result, text, r.subject, now), true);
    assert.equal(await allowed(d, result, text.trim(), r.subject, now), false);
    assert.equal(readFileSync(paths[4], "utf8").includes("Extrait"), false);
    if (process.platform !== "win32") {
      assert.equal(statSync(paths[4]).mode & 0o777, 0o600);
    }
    assert.throws(() => issueOffline(paths, now), /EXIST/);
    rmSync(paths[4]);

    const plain = "extrait";
    const marked = "\uFEFF" + plain;
    const exactBytes = Buffer.from(marked, "utf8");
    writeFileSync(paths[2], exactBytes);
    issueOffline(paths, now);
    const markedReceipt = JSON.parse(readFileSync(paths[4], "utf8"));
    assert.equal(await allowed(d, markedReceipt, marked, r.subject, now), true);
    assert.equal(await allowed(d, markedReceipt, plain, r.subject, now), false);
    assert.deepEqual(readFileSync(paths[2]), exactBytes);
    rmSync(paths[4]);
    writeFileSync(paths[2], Buffer.from([0xc3, 0x28]));
    assert.throws(() => issueOffline(paths, now), {
      code: "ERR_ENCODING_INVALID_ENCODED_DATA",
    });
    assert.equal(existsSync(paths[4]), false);

    writeFileSync(paths[2], text);
    assert.throws(() => issueOffline(paths, now + 60001));
    writeFileSync(paths[1], JSON.stringify({ ...r, extra: "unexpected" }));
    assert.throws(() => issueOffline(paths, now), /OWNER_RECORD/);
    writeFileSync(paths[1], JSON.stringify(r));
    writeFileSync(
      paths[3],
      generateKeyPairSync("ed25519").privateKey.export({
        type: "pkcs8",
        format: "pem",
      }),
    );
    assert.throws(() => issueOffline(paths, now), /KEY_MISMATCH/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
