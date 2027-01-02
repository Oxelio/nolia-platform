/** Real provider witnesses, using only the already verified disposable fixture. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { requireFixtureDirectory } from "../../../scripts/private-projects/fixture-runtime.mjs";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQaPgPAAJjAaB56d6tAAAAAElFTkSuQmCC";
const title = "Nested guide revision 1";
const doc =
  "# " +
  title +
  "\n\n[Next chapter](next.md)\n\n![Local pixel](../pixel.png)\n\n![Remote blocked](https://outside.invalid/probe.png)\n\n<script>window.fixtureCallback=true</script>\n\n```mermaid\nflowchart LR\n A --> B\n```\n\n```mermaid\nflowchart LR\n click A callback\n```\n";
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
  webFactory,
  hold,
  browser,
}) {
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
      make("docs/nested/guide.md", encode(doc)),
      make("docs/nested/next.md", encode("# Next chapter")),
      make("docs/pixel.png", png),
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
  // A's native Windows qualification is retained; B must be exercised on the Linux packaged boundary.
  if (process.platform !== "linux") {
    console.log(
      "B browser/socket/restore qualification requires Linux; no B claim from the native A run",
    );
    return;
  }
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
    const page1 = await read(A, P.id, query("tree"));
    assert.equal(page1.kind, "tree");
    assert.equal(page1.entries.length, 50);
    assert.equal(page1.next, 2);
    const page2 = await read(A, P.id, query("tree", "", 2));
    assert.equal(page2.kind, "tree");
    assert.ok(page2.entries.length > 0);
    assert.ok(
      page2.entries.every((e) => !page1.entries.some((f) => e.name === f.name)),
    );
    const prior = await read(A, P.id, query("file", "docs/nested/guide.md"));
    assert.equal(prior.kind, "text");
    assert.ok(prior.text.includes(title));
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
      content: encode(doc.replace(title, "Nested guide revision 2")),
    });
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
    const oldPage = await read(A, P.id, query("tree", "", 2));
    assert.deepEqual(oldPage, page2);
    // Keep an actual benign blob response in flight, then change the effective generation.
    const gate = hold("/git/blobs/");
    const inflight = read(B, P.id, query("file", "docs/nested/guide.md"));
    const rejected = assert.rejects(inflight, /not_found/);
    await gate.entered;
    try {
      await service.change(A, P.id, { kind: "withdraw", subject: B });
      await pass();
      await service.change(A, P.id, { kind: "grant", subject: B });
      await untilApplied(P.id, A, B);
    } finally {
      gate.release();
    }
    await rejected;
    const valid = await read(B, P.id, query("file", "docs/nested/guide.md"));
    assert.equal(valid.kind, "text");
    await assert.rejects(
      read(B, P.id, query("history"), () => Promise.resolve(false)),
      /not_found/,
    );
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
    });
    return { first, second };
  } finally {
    await stop();
  }
}
