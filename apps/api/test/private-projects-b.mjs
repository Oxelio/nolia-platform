/** Real provider witnesses, using only the already verified disposable fixture. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { requireFixtureDirectory } from "../../../scripts/private-projects/fixture-runtime.mjs";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQaPgPAAJjAaB56d6tAAAAAElFTkSuQmCC";
const title = "Nested guide revision 1";
const extraImages = Array.from(
  { length: 6 },
  (_, i) => "![Pixel " + i + "](../pixel-" + i + ".png)",
).join("\n\n");
const doc =
  "# " +
  title +
  "\n\n[Next chapter](next.md)\n\n![Local pixel](../pixel.png)\n\n![Remote blocked](https://outside.invalid/probe.png)\n\n<script>window.fixtureCallback=true</script>\n\n```mermaid\nflowchart LR\n A --> B\n```\n\n```mermaid\nflowchart LR\n click A callback\n```\n";
const multiDoc =
  doc +
  "\n" +
  extraImages +
  "\n\n![Repeated pixel](../pixel-0.png)\n\n![Temporary image](../transient.png)\n";
const encode = (s) => Buffer.from(s).toString("base64");
export async function witnessReadB({
  adapter,
  fixture,
  api,
  worker,
  vault,
  pin,
  rawFetch,
  observed,
  service,
  pass,
  untilApplied,
  sessions,
  A,
  B,
  admin,
  P,
  Q,
  p,
  q,
  repoName,
  secret,
  sessionView,
  webFactory,
  hold,
  browser,
}) {
  // A's native Windows qualification is retained; B must be exercised on the Linux packaged boundary.
  if (process.platform !== "linux") {
    console.log(
      "B browser/socket/restore qualification requires Linux; no B claim from the native A run",
    );
    return;
  }
  const org = "nolia-projects",
    base =
      "http://project-forge:3000/api/v1/repos/" + org + "/" + repoName(P.id);
  const headers = {
    Authorization:
      "Basic " + encode("nolia-project-operator:" + secret("provisioner")),
    "Content-Type": "application/json",
  };
  const put = async (path, method, payload) => {
    const response = await rawFetch(base + path, {
      method,
      headers,
      body: JSON.stringify(payload),
    });
    assert.ok(
      response.status === 200 || response.status === 201,
      "Synthetic commit operation succeeds",
    );
    return response.json();
  };
  const make = (path, content) => ({ operation: "create", path, content });
  await put("/contents", "POST", {
    branch: "main",
    message: "Synthetic read fixture",
    files: [
      make("docs/nested/guide.md", encode(multiDoc)),
      make("docs/nested/next.md", encode("# Next chapter")),
      make("docs/pixel.png", png),
      make("docs/transient.png", png),
      ...Array.from({ length: 6 }, (_, i) =>
        make("docs/pixel-" + i + ".png", png),
      ),
      make("docs/large.txt", encode("x".repeat(262145))),
      ...Array.from({ length: 53 }, (_, i) =>
        make(
          "fixture-" + String(i).padStart(3, "0") + ".txt",
          encode("local fixture"),
        ),
      ),
    ],
  });
  const reader = new adapter.PrivateRepositoryReader(
    worker,
    vault,
    pin,
    observed,
  );
  const socket = join(requireFixtureDirectory(fixture), "r.sock");
  const stop = await adapter.serveRepositoryReads(reader, socket),
    client = new adapter.RepositoryReaderClient(api, socket);
  const read = (
    subject,
    id,
    query,
    live = () => Promise.resolve(sessions.has(subject)),
  ) => client.read(subject, id, query, live);
  try {
    console.log("B phase: managed entry");
    const open = await read(A, P.id, { kind: "open" }),
      first = open.reference.commit;
    assert.notEqual(first, p.sha);
    const query = (kind, path = "", page = 1, commit = first) => ({
      kind,
      repository: p.rid,
      commit,
      path,
      ...(kind === "file" ? {} : { page }),
    });
    console.log("B phase: paginated tree");
    const page1 = await read(A, P.id, query("tree"));
    assert.equal(page1.kind, "tree");
    assert.equal(page1.entries.length, 50);
    assert.equal(page1.next, 2);
    const page2 = await read(A, P.id, query("tree", "", 2));
    assert.equal(page2.kind, "tree");
    assert.ok(page2.entries.length > 0);
    assert.equal(page2.next, null);
    assert.ok(
      page2.entries.every((e) => !page1.entries.some((f) => e.name === f.name)),
    );
    await pass();
    console.log("B phase: nested preview and resolve");
    const prior = await read(A, P.id, query("file", "docs/nested/guide.md"));
    assert.equal(prior.kind, "text");
    assert.ok(prior.text.includes(title));
    assert.equal(
      (
        await read(A, P.id, {
          kind: "resolve",
          repository: p.rid,
          commit: first,
          path: "docs/nested",
        })
      ).kind,
      "tree",
    );
    assert.equal(
      (
        await read(A, P.id, {
          kind: "resolve",
          repository: p.rid,
          commit: first,
          path: "docs/nested/guide.md",
        })
      ).kind,
      "text",
    );
    assert.equal(
      (await read(B, P.id, query("file", "docs/pixel.png"))).kind,
      "image",
    );
    assert.equal(
      (await read(B, P.id, query("file", "docs/large.txt"))).kind,
      "oversized",
    );
    await assert.rejects(read(admin, P.id, query("history")), /not_found/);
    await assert.rejects(read(B, Q.id, query("history")), /not_found/);
    await assert.rejects(
      read(B, P.id, { ...query("history"), repository: q.rid }),
      /not_found/,
    );
    console.log("B phase: missing resource after last page");
    const unauthorized = await read(B, P.id, query("file", "does-not-exist"));
    assert.equal(unauthorized.kind, "missing");
    const info = await (
      await rawFetch(base + "/contents/docs/nested/guide.md?ref=" + first, {
        headers,
      })
    ).json();
    await put("/contents/docs/nested/guide.md", "PUT", {
      branch: "main",
      sha: info.sha,
      message: "Second fixture revision",
      content: encode(multiDoc.replace(title, "Nested guide revision 2")),
    });
    await pass();
    console.log("B phase: fast-forward and managed ancestry");
    const second = (await read(A, P.id, { kind: "open" })).reference.commit;
    assert.notEqual(second, first);
    assert.ok(
      (
        await read(A, P.id, query("file", "docs/nested/guide.md"))
      ).text.includes(title),
    );
    assert.ok(
      (
        await read(A, P.id, query("file", "docs/nested/guide.md", 1, second))
      ).text.includes("revision 2"),
    );
    const history = await read(A, P.id, query("history", "", 1, second));
    assert.deepEqual(
      history.commits.slice(0, 3).map((c) => c.commit),
      [second, first, p.sha],
    );
    await put("/branches", "POST", {
      new_branch_name: "outside-managed",
      old_branch_name: "main",
    });
    await put("/contents/outside.txt", "POST", {
      branch: "outside-managed",
      message: "Synthetic revision outside managed main",
      content: encode("outside"),
    });
    const excluded = (
      await (
        await rawFetch(base + "/branches/outside-managed", { headers })
      ).json()
    ).commit.id;
    assert.notEqual(excluded, second);
    for (const kind of ["tree", "file", "history"]) {
      await assert.rejects(
        read(
          B,
          P.id,
          query(kind, kind === "file" ? "outside.txt" : "", 1, excluded),
        ),
        /not_found/,
      );
    }
    await assert.rejects(
      read(B, P.id, query("file", "outside.txt", 1, "f".repeat(40))),
      /not_found/,
    );
    const oldPage = await read(A, P.id, query("tree", "", 2));
    assert.deepEqual(oldPage, page2);
    // Keep an actual benign blob response in flight, then change the effective generation.
    console.log("B phase: held provider response, membership regrant");
    const gate = hold("/git/blobs/");
    const started = Date.now();
    let settled = false;
    const inflight = read(B, P.id, query("file", "docs/nested/guide.md"));
    void inflight.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    const rejected = assert.rejects(inflight, /not_found/);
    try {
      await entered(gate);
      await service.change(A, P.id, { kind: "withdraw", subject: B });
      await pass();
      await service.change(A, P.id, { kind: "grant", subject: B });
      await untilApplied(P.id, A, B);
      assert.equal(settled, false);
    } finally {
      gate.release();
    }
    await rejected;
    assert.ok(
      Date.now() - started < 6500,
      "Membership fence, not reader timeout",
    );
    const valid = await read(B, P.id, query("file", "docs/nested/guide.md"));
    assert.equal(valid.kind, "text");
    // Run the production HTTP completion resolver with a retired and replacement
    // session for the SAME eligible user and unchanged membership epoch.
    console.log(
      "B phase: held provider response, same-member replacement session",
    );
    const oldSession = randomUUID(),
      newSession = randomUUID();
    assert.notEqual(oldSession, B);
    assert.notEqual(newSession, oldSession);
    const bindings = new Map([[oldSession, B]]),
      app = Fastify();
    const origin = "https://nolia.test";
    try {
      await webFactory(app, origin, client, bindings);
      const projectRead = (sessionId) =>
        app.inject({
          method: "POST",
          url: "/v1/me/projects/" + P.id + "/read",
          headers: {
            cookie: "sid=" + sessionId,
            origin,
            "x-nolia-session-view": sessionView({ userId: B, sessionId }),
          },
          payload: query("file", "docs/nested/guide.md"),
        });
      const sessionGate = hold("/git/blobs/"),
        start = Date.now();
      let done = false;
      const previous = projectRead(oldSession);
      void previous.then(
        () => {
          done = true;
        },
        () => {
          done = true;
        },
      );
      try {
        await entered(sessionGate);
        bindings.delete(oldSession);
        bindings.set(newSession, B);
        assert.equal(done, false);
      } finally {
        sessionGate.release();
      }
      const refused = await previous;
      assert.equal(refused.statusCode, 404);
      assert.deepEqual(refused.json(), {
        error: { code: "project.not_found" },
      });
      assert.ok(
        Date.now() - start < 6500,
        "Completion session fence, not reader timeout",
      );
      const replacement = await projectRead(newSession);
      assert.equal(replacement.statusCode, 200);
      assert.equal(replacement.json().data.kind, "text");
      assert.equal((await projectRead(oldSession)).statusCode, 401);
      console.log(
        "PASS B HTTP: originating session retired and replaced for same eligible member while actual provider response held; old bytes withheld and new session reads",
      );
    } finally {
      await app.close();
    }
    console.log(
      "PASS B actual provider: two revisions, tree pagination, scoped image/history, oversized and missing distinction, cross-project and generation-fenced read",
    );
    await browser({
      client,
      P,
      A,
      B,
      admin,
      first,
      second,
      title,
      webFactory,
      heartbeat: pass,
      withdraw: async () => {
        await service.change(A, P.id, { kind: "withdraw", subject: B });
        await pass();
      },
      restoreGrant: async () => {
        await service.change(A, P.id, { kind: "grant", subject: B });
        await untilApplied(P.id, A, B);
      },
    });
    return { first, second };
  } finally {
    await stop();
  }
}

async function entered(gate) {
  let timer;
  try {
    await Promise.race([
      gate.entered,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(Error("Expected held provider response was not observed")),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
