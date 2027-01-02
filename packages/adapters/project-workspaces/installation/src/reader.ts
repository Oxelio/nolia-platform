import {
  type ContextReference,
  gitSha,
  parseRead,
  ProjectError,
  readerLimits,
  type ReadQuery,
  repositoryPath,
  type RepositoryRead,
  type TreeItem,
  uuid,
} from "@nolia/project-workspaces";
import { type QueryExecutorProvider, sql } from "kysely";

import { OrdinaryRepository, ProviderUncertain, repoName } from "./forgejo.js";
import { assertReadStamp } from "./reader-admission.js";
import type { CredentialVault } from "./vault.js";

type ObjectValue = Record<string, unknown>;
function obj(x: unknown): ObjectValue {
  if (!x || typeof x !== "object" || Array.isArray(x)) {
    throw new ProviderUncertain();
  }
  return x as ObjectValue;
}
function sha(x: unknown) {
  try {
    return gitSha(x);
  } catch {
    throw new ProviderUncertain();
  }
}
function num(x: unknown): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < 0) {
    throw new ProviderUncertain();
  }
  return x;
}
function normalizedType(entry: ObjectValue): TreeItem["kind"] {
  if (entry.type === "tree" && entry.mode === "040000") {
    return "directory";
  }
  if (
    entry.type === "blob" &&
    (entry.mode === "100644" || entry.mode === "100755")
  ) {
    return "file";
  }
  return "unsupported";
}
interface Item extends TreeItem {
  sha: string;
  size: number;
}
function items(
  data: unknown,
  id: string,
  page: number,
): { entries: Item[]; more: boolean } {
  const x = obj(data),
    total = num(x.total_count);
  const offset = (page - 1) * readerLimits.page;
  const expected = Math.min(readerLimits.page, Math.max(0, total - offset));
  // Forgejo 15.0.15 sets truncated on ALL nonempty pages when total > per_page,
  // and returns a null tree for a page beyond the total. Count and page are authoritative.
  if (
    x.sha !== id ||
    x.page !== page ||
    typeof x.truncated !== "boolean" ||
    (x.tree !== null && !Array.isArray(x.tree))
  ) {
    throw new ProviderUncertain();
  }
  const entries = x.tree ?? [];
  if (entries.length !== expected) {
    throw new ProviderUncertain();
  }
  return {
    entries: entries.map((raw: unknown) => {
      const e = obj(raw),
        name = repositoryPath(e.path);
      if (!name || name.includes("/")) {
        throw new ProviderUncertain();
      }
      const kind = normalizedType(e);
      return {
        kind,
        name,
        sha: sha(e.sha),
        size: kind === "file" ? num(e.size ?? 0) : 0,
      };
    }),
    more: offset + expected < total,
  };
}
function dimensions(bytes: Buffer): {
  mime: "image/png" | "image/jpeg" | "image/gif";
  width: number;
  height: number;
} | null {
  if (
    bytes.length >= 24 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString("ascii", 12, 16) === "IHDR"
  ) {
    return {
      mime: "image/png",
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  }
  if (
    bytes.length >= 10 &&
    ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))
  ) {
    return {
      mime: "image/gif",
      width: bytes.readUInt16LE(6),
      height: bytes.readUInt16LE(8),
    };
  }
  // Only bounded baseline/progressive JPEG frame headers. Every segment is checked before reading.
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let i = 2; i + 4 < bytes.length;) {
      if (bytes[i] !== 0xff) {
        return null;
      }
      const marker = bytes[i + 1],
        length = bytes.readUInt16BE(i + 2);
      if (length < 2 || i + 2 + length > bytes.length) {
        return null;
      }
      if (marker === 0xc0 || marker === 0xc2) {
        if (length < 8) {
          return null;
        }
        return {
          mime: "image/jpeg",
          width: bytes.readUInt16BE(i + 7),
          height: bytes.readUInt16BE(i + 5),
        };
      }
      i += length + 2;
    }
  }
  return null;
}
function preview(
  reference: ContextReference,
  data: unknown,
  item: Item,
): RepositoryRead {
  const x = obj(data);
  if (
    x.sha !== item.sha ||
    x.encoding !== "base64" ||
    typeof x.content !== "string" ||
    num(x.size) !== item.size
  ) {
    throw new ProviderUncertain();
  }
  const encoded = x.content.replace(/\s/gu, "");
  if (
    encoded.length > Math.ceil(readerLimits.image / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)
  ) {
    return { kind: "oversized", reference };
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== item.size || bytes.toString("base64") !== encoded) {
    throw new ProviderUncertain();
  }
  const image = dimensions(bytes);
  if (image) {
    if (
      !image.width ||
      !image.height ||
      image.width * image.height > readerLimits.pixels
    ) {
      return { kind: "oversized", reference };
    }
    return { kind: "image", reference, mime: image.mime, base64: encoded };
  }
  if (bytes.length > readerLimits.text) {
    return { kind: "oversized", reference };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (
      [...text].some(
        (c) => /\p{Cc}/u.test(c) && !["\r", "\n", "\t"].includes(c),
      )
    ) {
      return { kind: "unsupported", reference };
    }
    return { kind: "text", reference, text };
  } catch {
    return { kind: "unsupported", reference };
  }
}
type Fetcher = typeof fetch;
export class RepositoryObjects {
  private calls = 0;
  private readonly repository: OrdinaryRepository;
  constructor(
    token: string,
    private readonly project: string,
    private readonly repo: string,
    private readonly org: string,
    private readonly marker: string,
    private readonly orgId: string,
    fetcher: Fetcher = fetch,
  ) {
    const signal = AbortSignal.timeout(readerLimits.deadline - 800);
    this.repository = new OrdinaryRepository(token, (input, init) => {
      if (++this.calls > 40) {
        throw new ProviderUncertain();
      }
      return fetcher(input, {
        ...init,
        signal: AbortSignal.any([
          signal,
          ...(init?.signal ? [init.signal] : []),
        ]),
      });
    });
  }
  private read(suffix: string) {
    return this.repository.readObject(this.org, repoName(this.project), suffix);
  }
  private async tree(id: string, page: number) {
    const result = await this.read(
      "git/trees/" +
        id +
        "?recursive=false&per_page=" +
        readerLimits.page +
        "&page=" +
        page,
    );
    if (result === null) {
      throw new ProviderUncertain();
    }
    return items(result, id, page);
  }
  private async find(id: string, name: string) {
    for (let page = 1; page <= readerLimits.pages; page++) {
      if (this.calls >= 35) {
        return "incomplete";
      }
      const r = await this.tree(id, page),
        match = r.entries.find((e) => e.name === name);
      if (match) {
        return match;
      }
      if (!r.more) {
        return "missing";
      }
    }
    return "incomplete";
  }
  private async path(root: string, path: string) {
    let item: Item = { kind: "directory", name: "", sha: root, size: 0 };
    for (const segment of path ? path.split("/") : []) {
      if (item.kind !== "directory") {
        return "unsupported";
      }
      const next = await this.find(item.sha, segment);
      if (typeof next === "string") {
        return next;
      }
      item = next;
    }
    return item;
  }
  private reference(commit: string, path = ""): ContextReference {
    return { project: this.project, repository: this.repo, commit, path };
  }
  async execute(query: ReadQuery): Promise<RepositoryRead> {
    await this.verifyBinding();
    const head = await this.managedHead();
    if (query.kind !== "open") {
      if (query.repository !== this.repo) {
        throw new ProjectError("not_found");
      }
      await this.assertReachable(query.commit, head);
    }
    const result = await this.observe(query, head);
    await this.verifyBinding();
    const latest = await this.managedHead();
    if (latest !== head) {
      // A force-replaced line must not make an in-flight response eligible.
      await this.assertReachable(result.reference.commit, latest);
    }
    return result;
  }
  private async verifyBinding() {
    await this.repository.verifyBinding(
      this.org,
      repoName(this.project),
      this.repo,
      this.marker,
      this.orgId,
    );
  }
  private async managedHead() {
    const branch = obj(await this.read("branches/main"));
    return sha(obj(branch.commit).id);
  }
  private async assertReachable(selected: string, head: string) {
    if (selected === head) {
      return;
    }
    // Forgejo 15.0.15 commits?sha=A&not=B lists commits reachable from A but not B.
    // The difference is empty precisely when A is an ancestor of B. The returned
    // commit data is never exposed; an absent or outside commit yields one refusal.
    const difference = await this.read(
      "commits?sha=" +
        selected +
        "&not=" +
        head +
        "&page=1&limit=1&stat=false&verification=false&files=false",
    );
    if (!Array.isArray(difference) || difference.length !== 0) {
      throw new ProjectError("not_found");
    }
  }
  private async observe(
    query: ReadQuery,
    head: string,
  ): Promise<RepositoryRead> {
    if (query.kind === "open") {
      return { kind: "open", reference: this.reference(head) };
    }
    const reference = this.reference(query.commit, query.path);
    const selected = await this.read(
      "git/commits/" +
        query.commit +
        "?stat=false&verification=false&files=false",
    );
    if (selected === null) {
      throw new ProjectError("not_found");
    }
    const commit = obj(selected);
    if (commit.sha !== query.commit) {
      throw new ProjectError("not_found");
    }
    if (query.kind === "history") {
      return this.history(query, reference);
    }
    const root = sha(obj(obj(commit.commit).tree).sha);
    const selectedPath = await this.path(root, query.path);
    if (typeof selectedPath === "string") {
      return { kind: selectedPath, reference };
    }
    if (
      query.kind === "tree" ||
      (query.kind === "resolve" && selectedPath.kind === "directory")
    ) {
      if (selectedPath.kind !== "directory") {
        return { kind: "unsupported", reference };
      }
      const page = query.kind === "tree" ? query.page : 1;
      const { entries, more } = await this.tree(selectedPath.sha, page);
      if (more && page === readerLimits.pages) {
        return { kind: "incomplete", reference };
      }
      return {
        kind: "tree",
        reference,
        entries: entries.map(({ name, kind }) => ({ name, kind })),
        next: more ? page + 1 : null,
      };
    }
    if (selectedPath.kind !== "file") {
      return { kind: "unsupported", reference };
    }
    if (selectedPath.size > readerLimits.image) {
      return { kind: "oversized", reference };
    }
    const blob = await this.read("git/blobs/" + selectedPath.sha);
    if (blob === null) {
      return { kind: "missing", reference };
    }
    return preview(reference, blob, selectedPath);
  }
  private async history(
    query: Extract<ReadQuery, { kind: "history" | "tree" }>,
    reference: ContextReference,
  ): Promise<RepositoryRead> {
    // Forgejo's commit endpoint is anchored to the explicitly selected revision, not the current branch.
    const data = await this.read(
      "commits?sha=" +
        query.commit +
        "&limit=" +
        readerLimits.page +
        "&page=" +
        query.page +
        "&stat=false&verification=false&files=false",
    );
    if (data === null) {
      return { kind: "missing", reference };
    }
    if (!Array.isArray(data) || data.length > readerLimits.page) {
      throw new ProviderUncertain();
    }
    const commits = data.map((raw) => {
      const c = obj(raw),
        message = obj(c.commit).message;
      if (typeof message !== "string") {
        throw new ProviderUncertain();
      }
      return {
        commit: sha(c.sha),
        message: message.length > 512 ? message.slice(0, 512) + "…" : message,
      };
    });
    if (query.page === 1 && commits[0]?.commit !== query.commit) {
      throw new ProviderUncertain();
    }
    const more = commits.length === readerLimits.page;
    if (more && query.page === readerLimits.pages) {
      return { kind: "incomplete", reference };
    }
    return {
      kind: "history",
      reference,
      commits,
      next: more ? query.page + 1 : null,
    };
  }
}
export class PrivateRepositoryReader {
  constructor(
    private readonly db: QueryExecutorProvider,
    private readonly vault: CredentialVault,
    private readonly binding: { marker: string; orgId: string },
    private readonly fetcher: Fetcher = fetch,
  ) {}
  async run(
    subject: string,
    project: string,
    stamp: string,
    input: unknown,
  ): Promise<RepositoryRead> {
    subject = uuid(subject);
    project = uuid(project);
    const query = parseRead(input);
    const admitted = await assertReadStamp(this.db, subject, project, stamp);
    if (
      admitted.installation !== this.binding.marker ||
      admitted.org_id !== this.binding.orgId
    ) {
      throw new ProjectError("unavailable");
    }
    const credential = (
      await sql<{ sealed: string }>`select sealed from nw_read_secrets
      where subject=${subject} and project_id=${project} and epoch=${admitted.epoch}`.execute(
        this.db,
      )
    ).rows[0];
    if (!credential) {
      throw new ProjectError("not_found");
    }
    let result: RepositoryRead;
    try {
      const token = this.vault.open(
        "read:" +
          admitted.installation +
          ":" +
          admitted.repo +
          ":" +
          admitted.mirror +
          ":" +
          admitted.epoch,
        credential.sealed,
      );
      result = await new RepositoryObjects(
        token,
        project,
        admitted.repo,
        "nolia-projects",
        admitted.project_marker,
        admitted.org_id,
        this.fetcher,
      ).execute(query);
    } catch (error) {
      // A revoked ordinary token may first manifest as a provider error.
      await assertReadStamp(this.db, subject, project, stamp);
      if (error instanceof ProjectError) {
        throw error;
      }
      throw new ProjectError("unavailable");
    }
    await assertReadStamp(this.db, subject, project, stamp);
    return result;
  }
}
