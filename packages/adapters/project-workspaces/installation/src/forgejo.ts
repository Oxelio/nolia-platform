/** Only this adapter knows Forgejo transport vocabulary. Object reads use OrdinaryRepository, never provisioner auth. */
export interface Credentials {
  name: string;
  password: string;
}
const endpoint = "http://project-forge:3000/api/v1/";
type ObjectValue = Record<string, unknown>;
export class ProviderUncertain extends Error {
  constructor() {
    super("Private project provider state could not be verified");
  }
}
function object(x: unknown): ObjectValue {
  if (!x || typeof x !== "object" || Array.isArray(x)) {
    throw new ProviderUncertain();
  }
  return x as ObjectValue;
}
function numberId(x: unknown): string {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < 1) {
    throw new ProviderUncertain();
  }
  return String(x);
}
function auth(c: Credentials) {
  return "Basic " + Buffer.from(c.name + ":" + c.password).toString("base64");
}
function slug(x: string) {
  return encodeURIComponent(x);
}
async function call(
  fetcher: typeof fetch,
  authorization: string,
  method: string,
  path: string,
  allowed: readonly number[],
  body?: object,
) {
  const response = await fetcher(endpoint + path, {
    method,
    headers: {
      Authorization: authorization,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!allowed.includes(response.status)) {
    await response.body?.cancel();
    throw new ProviderUncertain();
  }
  if (
    response.status === 204 ||
    response.status === 404 ||
    response.status === 409 ||
    response.status === 422
  ) {
    await response.body?.cancel();
    return { status: response.status, data: null };
  }
  const reader = response.body?.getReader();
  let total = 0;
  const chunks: Uint8Array[] = [];
  if (reader) {
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) {
          break;
        }
        total += part.value.length;
        if (total > 2097152) {
          throw new ProviderUncertain();
        }
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel();
    }
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return {
    status: response.status,
    data: raw ? (JSON.parse(raw) as unknown) : null,
  };
}
export function mirrorLogin(marker: string) {
  return "nu-" + marker.replaceAll("-", "");
}
export function repoName(id: string) {
  return "np-" + id.replaceAll("-", "");
}
export class OrdinaryRepository {
  constructor(
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  async readObject(
    org: string,
    name: string,
    suffix: string,
  ): Promise<unknown> {
    const response = await call(
      this.fetcher,
      "token " + this.token,
      "GET",
      "repos/" + slug(org) + "/" + slug(name) + (suffix ? "/" + suffix : ""),
      [200, 404],
    );
    return response.data;
  }
  async verifyBinding(
    org: string,
    name: string,
    repoId: string,
    marker: string,
    orgId: string,
  ) {
    const info = object(await this.readObject(org, name, ""));
    if (
      numberId(info.id) !== repoId ||
      info.private !== true ||
      info.full_name !== org + "/" + name ||
      info.description !== "nolia:" + marker ||
      numberId(object(info.owner).id) !== orgId ||
      info.mirror !== false
    ) {
      throw new ProviderUncertain();
    }
  }
  async verify(org: string, name: string, repoId: string, sha: string) {
    const base = "repos/" + slug(org) + "/" + slug(name);
    const info = object(
      (await call(this.fetcher, "token " + this.token, "GET", base, [200]))
        .data,
    );
    if (
      numberId(info.id) !== repoId ||
      info.private !== true ||
      info.full_name !== org + "/" + name
    ) {
      throw new ProviderUncertain();
    }
    const head = object(
      (
        await call(
          this.fetcher,
          "token " + this.token,
          "GET",
          base + "/git/commits/" + slug(sha),
          [200],
        )
      ).data,
    );
    if (head.sha !== sha) {
      throw new ProviderUncertain();
    }
  }
}
export class ForgeProvisioner {
  constructor(
    private readonly admin: Credentials,
    readonly org: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  private request(
    method: string,
    path: string,
    allowed: readonly number[],
    body?: object,
  ) {
    return call(this.fetcher, auth(this.admin), method, path, allowed, body);
  }
  async binding(marker: string, orgId: string) {
    const x = object(
      (await this.request("GET", "orgs/" + slug(this.org), [200])).data,
    );
    if (
      numberId(x.id) !== orgId ||
      x.username !== this.org ||
      x.description !== "nolia-installation:" + marker ||
      x.visibility !== "private"
    ) {
      throw new ProviderUncertain();
    }
  }
  private async assertNumericIdentityAbsent(expected: string) {
    for (let page = 1; page <= 128; page++) {
      const batch = (
        await this.request(
          "GET",
          "admin/users?sort=oldest&limit=50&page=" + page,
          [200],
        )
      ).data;
      if (
        !Array.isArray(batch) ||
        batch.some((item) => numberId(object(item).id) === expected)
      ) {
        throw new ProviderUncertain();
      }
      if (batch.length < 50) {
        return;
      }
    }
    throw new ProviderUncertain();
  }
  private async user(marker: string, expected: string | null) {
    const login = mirrorLogin(marker);
    const res = await this.request("GET", "users/" + slug(login), [200, 404]);
    if (res.status === 404) {
      // A missing login does not prove erasure of a known numeric identity.
      // The administrative list includes inactive accounts, unlike ordinary user search.
      if (expected !== null) {
        await this.assertNumericIdentityAbsent(expected);
      }
      return null;
    }
    const x = object(res.data),
      id = numberId(x.id);
    if (
      x.login !== login ||
      x.full_name !== "nolia:" + marker ||
      x.is_admin !== false ||
      x.restricted !== true ||
      (expected !== null && expected !== id)
    ) {
      throw new ProviderUncertain();
    }
    return { id, active: x.active === true && x.prohibit_login !== true };
  }
  async identity(
    marker: string,
    expected: string | null,
    password: string,
    active: boolean,
  ) {
    let x = await this.user(marker, expected);
    const login = mirrorLogin(marker);
    if (!x) {
      if (expected !== null) {
        throw new ProviderUncertain();
      }
      if (!active) {
        return null;
      }
      await this.request("POST", "admin/users", [201, 422], {
        username: login,
        email: login + "@projects.invalid",
        password,
        full_name: "nolia:" + marker,
        must_change_password: false,
        restricted: true,
        send_notify: false,
      });
      x = await this.user(marker, null);
      if (!x) {
        throw new ProviderUncertain();
      }
    }
    if (x.active !== active) {
      await this.request("PATCH", "admin/users/" + slug(login), [200], {
        active,
        prohibit_login: !active,
        restricted: true,
      });
      const checked = await this.user(marker, x.id);
      if (checked?.active !== active) {
        throw new ProviderUncertain();
      }
    }
    return x.id;
  }
  async removeIdentity(marker: string, expected: string | null) {
    const x = await this.user(marker, expected);
    if (x) {
      if (x.active) {
        throw new ProviderUncertain();
      }
      await this.request(
        "DELETE",
        "admin/users/" + slug(mirrorLogin(marker)),
        [204, 404],
      );
    }
    if (await this.user(marker, expected)) {
      throw new ProviderUncertain();
    }
  }
  private base(id: string) {
    return "repos/" + slug(this.org) + "/" + slug(repoName(id));
  }
  private async inspectRepo(
    id: string,
    marker: string,
    orgId: string,
    expected: string | null,
  ) {
    const res = await this.request("GET", this.base(id), [200, 404]);
    if (res.status === 404) {
      if (
        expected !== null &&
        (
          await this.request(
            "GET",
            "repositories/" + slug(expected),
            [200, 404],
          )
        ).status !== 404
      ) {
        throw new ProviderUncertain();
      }
      return null;
    }
    const x = object(res.data),
      rid = numberId(x.id);
    if (
      x.private !== true ||
      x.mirror !== false ||
      x.description !== "nolia:" + marker ||
      numberId(object(x.owner).id) !== orgId ||
      x.full_name !== this.org + "/" + repoName(id) ||
      (expected !== null && rid !== expected)
    ) {
      throw new ProviderUncertain();
    }
    return rid;
  }
  async repository(
    id: string,
    marker: string,
    orgId: string,
    expected: string | null,
  ) {
    let rid = await this.inspectRepo(id, marker, orgId, expected);
    if (!rid) {
      if (expected !== null) {
        throw new ProviderUncertain();
      }
      await this.request(
        "POST",
        "orgs/" + slug(this.org) + "/repos",
        [201, 409, 422],
        {
          name: repoName(id),
          description: "nolia:" + marker,
          private: true,
          auto_init: false,
          default_branch: "main",
        },
      );
      rid = await this.inspectRepo(id, marker, orgId, null);
    }
    if (!rid) {
      throw new ProviderUncertain();
    }
    const path = this.base(id);
    let head = await this.request("GET", path + "/branches/main", [200, 404]);
    if (head.status === 404) {
      const files = [
        [
          "README.md",
          "# Private Nolia project\n\nSee [documentation](docs/README.md).\n",
        ],
        ["docs/README.md", "# Project documentation\n"],
      ];
      await this.request("POST", path + "/contents", [201, 409, 422], {
        branch: "main",
        message: "Initialize private Nolia project",
        author: { name: "Nolia", email: "projects@installation.invalid" },
        committer: { name: "Nolia", email: "projects@installation.invalid" },
        files: files.map(([file, content]) => ({
          operation: "create",
          path: file,
          content: Buffer.from(content ?? "").toString("base64"),
        })),
      });
      head = await this.request("GET", path + "/branches/main", [200]);
    }
    const sha = object(object(head.data).commit).id;
    if (typeof sha !== "string" || !/^([\da-f]{40}|[\da-f]{64})$/u.test(sha)) {
      throw new ProviderUncertain();
    }
    return { id: rid, sha };
  }
  async assertRepo(
    id: string,
    marker: string,
    orgId: string,
    expected: string,
  ) {
    if ((await this.inspectRepo(id, marker, orgId, expected)) !== expected) {
      throw new ProviderUncertain();
    }
  }
  async assertMirror(marker: string, id: string) {
    if (!(await this.user(marker, id))) {
      throw new ProviderUncertain();
    }
  }
  async removeRepository(
    id: string,
    marker: string,
    orgId: string,
    expected: string | null,
  ) {
    if (await this.inspectRepo(id, marker, orgId, expected)) {
      await this.request("DELETE", this.base(id), [204, 404]);
    }
    if (await this.inspectRepo(id, marker, orgId, expected)) {
      throw new ProviderUncertain();
    }
  }
  private async retireTokens(c: Credentials, project: string) {
    const base = "users/" + slug(c.name) + "/tokens";
    const matches: number[] = [];
    for (let page = 1; page <= 64; page++) {
      const all = (
        await call(
          this.fetcher,
          auth(c),
          "GET",
          base + "?limit=50&page=" + page,
          [200],
        )
      ).data;
      if (!Array.isArray(all)) {
        throw new ProviderUncertain();
      }
      for (const item of all) {
        const t = object(item);
        if (
          typeof t.name === "string" &&
          t.name.startsWith("nolia-" + project + "-")
        ) {
          matches.push(Number(numberId(t.id)));
        }
      }
      if (all.length < 50) {
        break;
      }
      if (page === 64) {
        throw new ProviderUncertain();
      }
    }
    for (const id of matches) {
      await call(this.fetcher, auth(c), "DELETE", base + "/" + id, [204, 404]);
    }
  }
  async grant(
    project: string,
    mirror: Credentials,
    epoch: number,
    repoId: string,
    identityId: string,
    sha: string,
  ) {
    await this.retireTokens(mirror, project);
    const identity = object(
      (await call(this.fetcher, auth(mirror), "GET", "user", [200])).data,
    );
    if (numberId(identity.id) !== identityId || identity.is_admin !== false) {
      throw new ProviderUncertain();
    }
    const base = this.base(project) + "/collaborators/" + slug(mirror.name);
    await this.request("PUT", base, [204], { permission: "read" });
    const acl = object(
      (await this.request("GET", base + "/permission", [200])).data,
    );
    if (
      acl.permission !== "read" ||
      numberId(object(acl.user).id) !== identityId
    ) {
      throw new ProviderUncertain();
    }
    const tok = object(
      (
        await call(
          this.fetcher,
          auth(mirror),
          "POST",
          "users/" + slug(mirror.name) + "/tokens",
          [201],
          {
            name: "nolia-" + project + "-" + epoch,
            scopes: ["read:repository"],
            repositories: [{ owner: this.org, name: repoName(project) }],
          },
        )
      ).data,
    );
    if (typeof tok.sha1 !== "string" || !tok.sha1) {
      throw new ProviderUncertain();
    }
    await new OrdinaryRepository(tok.sha1, this.fetcher).verify(
      this.org,
      repoName(project),
      repoId,
      sha,
    );
    return { token: tok.sha1, id: numberId(tok.id) };
  }
  async revoke(project: string, login: string) {
    const base = this.base(project) + "/collaborators/" + slug(login);
    await this.request("DELETE", base, [204, 404]);
    const r = await this.request("GET", base, [204, 404]);
    if (r.status !== 404) {
      throw new ProviderUncertain();
    }
  }
}
