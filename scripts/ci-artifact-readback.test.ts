import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile } from "node:fs/promises";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import {
  type ReadbackClock,
  type ReadbackOptions,
  verifyReadback,
} from "./ci-artifact-readback.ts";
import {
  type ArtifactReader,
  isolatedReader,
  type Outcome,
  readUpload,
  uploadIdentity,
} from "./ci-artifact-reader.ts";

const digest = "f".repeat(64),
  wanted = uploadIdentity("72", digest, "2");
const found = { id: 72, name: "sonar-coverage-2", digest: `sha256:${digest}` };
const source = "TN:x\nSF:private.ts\nDA:1,1\nend_of_record\n";
class ExactNotFound extends Error {}
const typed = (e: unknown) => e instanceof ExactNotFound;
const inventory = (...artifacts: unknown[]) => ({ artifacts });
function fakeSdk(
  list: () => Promise<unknown>,
  download?: ArtifactReader["downloadArtifact"],
): ArtifactReader {
  return {
    listArtifacts: list,
    downloadArtifact:
      download ??
      (async () => {
        throw Error("Unexpected download");
      }),
  };
}
function simulation() {
  let n = 200;
  const calls: number[] = [];
  const stop = new AbortController();
  const clock: ReadbackClock = {
    now: () => n,
    timeout: (ms) => {
      assert.equal(ms, 60_000);
      return stop.signal;
    },
    sleep: async (ms, signal) => {
      signal.throwIfAborted();
      calls.push(ms);
      n += ms;
    },
  };
  return {
    clock,
    calls,
    advance: (ms: number) => {
      n += ms;
    },
    stop: () => stop.abort(new Error("Timed out")),
  };
}
async function fixture(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), "nolia-lcov-test-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const reference = join(temp, "expected.info"),
    output = join(temp, "coverage-roundtrip");
  await writeFile(reference, source);
  const logs: string[] = [];
  const time = simulation();
  const run = (
    read: ReadbackOptions["read"],
    override: Partial<ReadbackOptions> = {},
  ) =>
    verifyReadback({
      reference,
      output,
      read,
      clock: time.clock,
      log: (s) => logs.push(s),
      ...override,
    });
  const noOutput = async () => {
    assert.equal(await lstat(output).catch(() => null), null);
    assert.deepEqual(
      (await readdir(temp)).filter((n) => n.startsWith(".lcov-readback-")),
      [],
    );
  };
  return { temp, reference, output, run, time, logs, noOutput };
}
async function downloaded(dir: string): Promise<Outcome> {
  await writeFile(join(dir, "lcov.info"), source);
  return "downloaded";
}
test("validates the immutable upload ID, digest and attempt before any lookup", () => {
  assert.deepEqual(wanted, { id: 72, name: "sonar-coverage-2", digest });
  assert.deepEqual(uploadIdentity("72", `sha256:${digest}`, "2"), wanted);
  for (const [id, d, a] of [
    ["0", digest, "2"],
    ["9007199254740992", digest, "2"],
    ["72", "bad", "2"],
    ["72", digest, "01"],
    ["72", digest, "1e2"],
    ["72", digest, undefined],
  ]) {
    assert.throws(() => uploadIdentity(id, d, a));
  }
});
test("first list and exact download succeed with the uploaded hash, without any delay", async (t) => {
  const f = await fixture(t);
  let lists = 0;
  await f.run((dir) =>
    readUpload(
      fakeSdk(
        async () => {
          lists++;
          return inventory({ id: 42, name: "old" }, found);
        },
        async (id, options) => {
          assert.equal(id, wanted.id);
          assert.deepEqual(options, {
            path: dir,
            expectedHash: "sha256:" + digest,
          });
          await downloaded(dir);
          return { downloadPath: dir, digestMismatch: false };
        },
      ),
      typed,
      wanted,
      dir,
    ),
  );
  assert.equal(lists, 1);
  assert.deepEqual(f.time.calls, []);
  assert.equal(await readFile(join(f.output, "lcov.info"), "utf8"), source);
  assert.match(f.logs[0] ?? "", /1\/4/u);
});
for (const missing of ["inventory-absent", "download-absent"] as const) {
  test(
    missing +
      " retries only this ID, discards a partial and accepts later complete bytes",
    async (t) => {
      const f = await fixture(t);
      let tries = 0;
      const dirs: string[] = [];
      await f.run(async (dir) => {
        dirs.push(dir);
        tries++;
        assert.deepEqual(await readdir(dir), []);
        if (tries === 1) {
          await writeFile(join(dir, "partial"), "discard me");
        }
        const areas =
          missing === "inventory-absent" && tries === 1 ? [] : [found];
        return readUpload(
          fakeSdk(
            async () => inventory(...areas),
            async (id) => {
              assert.equal(id, 72);
              if (tries === 1) {
                throw new ExactNotFound();
              }
              await downloaded(dir);
              return { downloadPath: dir, digestMismatch: false };
            },
          ),
          typed,
          wanted,
          dir,
        );
      });
      assert.equal(tries, 2);
      assert.notEqual(dirs[0], dirs[1]);
      assert.deepEqual(f.time.calls, [1000]);
      assert.deepEqual(await readdir(f.output), ["lcov.info"]);
      const first = dirs[0];
      assert.ok(first);
      assert.equal(await lstat(first).catch(() => null), null);
    },
  );
}
test("permanent absence stops after four attempts and backoffs of 1, 2 and 4 seconds", async (t) => {
  const f = await fixture(t);
  let tries = 0;
  await assert.rejects(
    f.run(async () => {
      tries++;
      return "inventory-absent";
    }),
    /still absent/u,
  );
  assert.equal(tries, 4);
  assert.deepEqual(f.time.calls, [1000, 2000, 4000]);
  await f.noOutput();
});
test("one total deadline includes work done by each reader; never accept an expired success", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.run(async (dir) => {
      f.time.advance(60_000);
      return downloaded(dir);
    }),
    /deadline/u,
  );
  assert.deepEqual(f.time.calls, []);
  await f.noOutput();
});
test("no delay or second lookup if the next wait reaches the deadline", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.run(async () => {
      f.time.advance(59_000);
      return "download-absent";
    }),
    /deadline/u,
  );
  assert.deepEqual(f.time.calls, []);
  await f.noOutput();
});
const badLists: Record<string, unknown> = {
  "wrong ID with same name": inventory({ ...found, id: 70 }),
  "ID reappears with older attempt": inventory({
    ...found,
    name: "sonar-coverage-1",
  }),
  "wrong digest": inventory({ ...found, digest: "a".repeat(64) }),
  "missing digest": inventory({ id: 72, name: found.name }),
  "duplicate exact ID": inventory(found, found),
  "conflicting row after correct row": inventory(found, { ...found, id: 133 }),
  "malformed result": null,
  "malformed collection": { artifacts: {} },
  "malformed artifact": inventory({ id: "72", name: found.name }),
};
for (const [name, items] of Object.entries(badLists)) {
  test(name + " is fatal (no new controller attempt)", async (t) => {
    const f = await fixture(t);
    let reads = 0;
    await assert.rejects(
      f.run((dir) =>
        readUpload(
          fakeSdk(async () => {
            reads++;
            return items;
          }),
          typed,
          wanted,
          dir,
        ),
      ),
      /inventory|identity/iu,
    );
    assert.equal(reads, 1);
    assert.deepEqual(f.time.calls, []);
    await f.noOutput();
  });
}
for (const phase of ["list", "download"] as const) {
  for (const status of [401, 403, 404, 500]) {
    test(`${phase}: a generic HTTP ${status} is not evidence that the ID is absent`, async (t) => {
      const f = await fixture(t);
      let reads = 0;
      const failure = Object.assign(
        new Error("do not log signed URLs or credentials"),
        { status },
      );
      await assert.rejects(
        f.run((dir) => {
          reads++;
          return readUpload(
            fakeSdk(
              async () => {
                if (phase === "list") {
                  throw failure;
                }
                return inventory(found);
              },
              async () => {
                throw failure;
              },
            ),
            typed,
            wanted,
            dir,
          );
        }),
        /inventory failed|download failed/iu,
      );
      assert.equal(reads, 1);
      assert.deepEqual(f.time.calls, []);
      assert.equal(f.logs.join("").includes("signed"), false);
      await f.noOutput();
    });
  }
}
test("a typed not-found from the listing itself is not a successful missing inventory", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.run((dir) =>
      readUpload(
        fakeSdk(async () => {
          throw new ExactNotFound();
        }),
        typed,
        wanted,
        dir,
      ),
    ),
    /inventory failed/iu,
  );
  assert.deepEqual(f.time.calls, []);
});
for (const mode of [
  "mismatch",
  "no flag",
  "wrong path",
  "missing result",
] as const) {
  test("rejects download verification: " + mode, async (t) => {
    const f = await fixture(t);
    await assert.rejects(
      f.run((dir) =>
        readUpload(
          fakeSdk(
            async () => inventory(found),
            async () => {
              if (mode === "missing result") {
                return undefined;
              }
              if (mode === "no flag") {
                return { downloadPath: dir };
              }
              return {
                downloadPath: mode === "wrong path" ? join(dir, "other") : dir,
                digestMismatch: mode === "mismatch",
              };
            },
          ),
          typed,
          wanted,
          dir,
        ),
      ),
      /not verified/u,
    );
    assert.deepEqual(f.time.calls, []);
    await f.noOutput();
  });
}
for (const invalid of [
  "different bytes",
  "missing",
  "extra file",
  "symlink",
  "directory",
] as const) {
  test(
    "no output on invalid extraction: " + invalid,
    {
      skip:
        invalid === "symlink" && process.platform === "win32"
          ? "Symlink creation may require Windows developer privileges"
          : false,
    },
    async (t) => {
      const f = await fixture(t);
      await assert.rejects(
        f.run(async (dir) => {
          const file = join(dir, "lcov.info");
          if (invalid === "different bytes") {
            await writeFile(file, source + "x");
          }
          if (invalid === "extra file") {
            await writeFile(file, source);
            await writeFile(join(dir, "surprise"), "x");
          }
          if (invalid === "symlink") {
            await symlink(f.reference, file);
          }
          if (invalid === "directory") {
            await mkdir(file);
          }
          return "downloaded";
        }),
        /regular|differ/u,
      );
      assert.deepEqual(f.time.calls, []);
      await f.noOutput();
    },
  );
}
test("refuses an older output without touching it", async (t) => {
  const f = await fixture(t);
  await mkdir(f.output);
  await writeFile(join(f.output, "old"), "old");
  await assert.rejects(f.run(downloaded), /already exists/u);
  assert.deepEqual(await readdir(f.output), ["old"]);
});
test("an unknown reader result is fatal", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.run(async () => "?" as Outcome),
    /Unclassified/u,
  );
  await f.noOutput();
});
test("an abort before spawn never starts a reader", async (t) => {
  const f = await fixture(t);
  const ctl = new AbortController();
  ctl.abort(new Error("cancelled"));
  await assert.rejects(f.run(downloaded, { signal: ctl.signal }), /cancelled/u);
  assert.throws(
    () => isolatedReader(pathToFileURL("missing"), [], ctl.signal),
    /cancelled/u,
  );
  await f.noOutput();
});
test("a timed-out SDK reader is killed and reaped before removing its partial file", async (t) => {
  const f = await fixture(t);
  const script = join(f.temp, "hung.mjs"),
    marker = join(f.temp, "ready");
  await writeFile(
    script,
    'import {writeFileSync} from "node:fs"; import {join} from "node:path";const [dir,mark]=process.argv.slice(2); writeFileSync(join(dir,"partial"),"x");writeFileSync(mark,String(process.pid));setInterval(()=>writeFileSync(join(dir,"late"),"x"),10);',
  );
  const controller = f.run((dir, signal) =>
    isolatedReader(pathToFileURL(script), [dir, marker], signal),
  );
  const result = assert.rejects(controller, /Timed out/u);
  for (let n = 0; n < 1000 && !(await lstat(marker).catch(() => null)); n++) {
    await sleep(5);
  }
  f.time.stop();
  await result;
  const pid = Number(await readFile(marker, "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await f.noOutput();
});
test("reader exit codes are closed: missing stages, stable failures and success only", async (t) => {
  const f = await fixture(t);
  const script = join(f.temp, "result.mjs");
  await writeFile(script, "process.exitCode=Number(process.argv[2]);");
  const signal = new AbortController().signal;
  for (const [code, expected] of [
    [0, "downloaded"],
    [10, "inventory-absent"],
    [11, "download-absent"],
  ] as const) {
    assert.equal(
      await isolatedReader(pathToFileURL(script), [String(code)], signal),
      expected,
    );
  }
  for (const code of [20, 21, 22, 23, 24, 99]) {
    await assert.rejects(
      isolatedReader(pathToFileURL(script), [String(code)], signal),
    );
  }
});

test("staged Node action reads the same-run client, compares and publishes only matching LCOV", async (t) => {
  const f = await fixture(t);
  const staged = join(f.temp, ".nolia-lcov-readback"),
    sdk = join(staged, "node_modules", "@actions", "artifact");
  await mkdir(sdk, { recursive: true });
  await Promise.all(
    [
      "ci-artifact-action.ts",
      "ci-artifact-action-worker.ts",
      "ci-artifact-reader.ts",
      "ci-artifact-readback.ts",
      "ci-run-stamp.ts",
    ].map((file) =>
      copyFile(new URL("./" + file, import.meta.url), join(staged, file)),
    ),
  );
  await writeFile(
    join(staged, "package.json"),
    '{"type":"module","private":true}',
  );
  await writeFile(
    join(sdk, "package.json"),
    '{"name":"@actions/artifact","type":"module","exports":"./index.js"}',
  );
  await writeFile(
    join(sdk, "index.js"),
    'import {writeFile} from "node:fs/promises";import {join} from "node:path";export class ArtifactNotFoundError extends Error{};export default {async listArtifacts(...args){if(args.length)throw Error("unexpected lookup");return {artifacts:[{id:72,name:"sonar-coverage-2",digest:"sha256:"+process.env.LCOV_DIGEST}]}},async downloadArtifact(id,{path,expectedHash}){if(id!==72 || expectedHash!=="sha256:"+process.env.LCOV_DIGEST) throw Error("wrong download"); await writeFile(join(path,"lcov.info"),process.env.TEST_CONTENTS);return {downloadPath:path,digestMismatch:false}}};',
  );
  await mkdir(join(f.temp, "coverage"));
  await copyFile(f.reference, join(f.temp, "coverage", "lcov.info"));
  const invoke = (content: string) =>
    spawnSync(process.execPath, [join(staged, "ci-artifact-action.ts")], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: f.temp,
        RUNNER_TEMP: f.temp,
        GITHUB_RUN_ATTEMPT: "2",
        LCOV_ID: "72",
        LCOV_DIGEST: digest,
        TEST_CONTENTS: content,
      },
      encoding: "utf8",
      timeout: 10000,
    });
  const bad = invoke("different");
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stderr, /Coverage bytes differ/u);
  const good = invoke(source);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /attempt 1\/4/u);
  assert.deepEqual(await readFile(join(f.output, "lcov.info"), "utf8"), source);
});
