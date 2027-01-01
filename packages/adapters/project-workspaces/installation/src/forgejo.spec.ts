import { randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  ForgeProvisioner,
  mirrorLogin,
  OrdinaryRepository,
  ProviderUncertain,
  repoName,
} from "./forgejo.js";
import { CredentialVault } from "./vault.js";
const marker = "2f70742d-995b-4a60-a8f2-27bb430981f5",
  org = "nolia-projects",
  sha = "d".repeat(40);
const admin = { name: "operator", password: "synthetic" };
function replies(...rows: [number, unknown][]) {
  return vi.fn<typeof fetch>(async () => {
    const r = rows.shift();
    if (!r) {
      throw Error("unexpected request");
    }
    return r[1] === null
      ? new Response(null, { status: r[0] })
      : Response.json(r[1], { status: r[0] });
  });
}
describe("worker-only credential custody", () => {
  it("binds the standard library's encrypted result to its exact authority tuple", () => {
    const v = new CredentialVault(randomBytes(32).toString("base64"));
    const data = v.seal("install/person/project/generation", "synthetic");
    expect(v.open("install/person/project/generation", data)).toBe("synthetic");
    expect(data).not.toContain("synthetic");
    expect(() => v.open("other-person", data)).toThrow();
    expect(() =>
      v.open("install/person/project/generation", "not-a-record"),
    ).toThrow();
    expect(() => new CredentialVault("bad config")).toThrow();
  });
});
describe("immutable provider witnesses", () => {
  it("uses only the ordinary credential for the repository and immutable commit", async () => {
    const name = repoName(marker),
      f = replies(
        [200, { id: 5, private: true, full_name: org + "/" + name }],
        [200, { sha }],
      );
    await new OrdinaryRepository("synthetic-read", f).verify(
      org,
      name,
      "5",
      sha,
    );
    expect(f).toHaveBeenCalledTimes(2);
    for (const [, init] of f.mock.calls) {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "token synthetic-read",
      );
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
    }
  });
  it.each([
    [5, false, "org/name"],
    [7, true, "org/name"],
    [5, true, "someone/name"],
  ])(
    "refuses conflicting repository metadata %s %s %s",
    async (id, priv, full) => {
      const f = replies([200, { id, private: priv, full_name: full }]);
      await expect(
        new OrdinaryRepository("synthetic", f).verify("org", "name", "5", sha),
      ).rejects.toBeInstanceOf(ProviderUncertain);
      expect(f).toHaveBeenCalledTimes(1);
    },
  );
  it("refuses a commit substituted at a known URL", async () => {
    const f = replies(
      [200, { id: 5, private: true, full_name: "org/name" }],
      [200, { sha: "c".repeat(40) }],
    );
    await expect(
      new OrdinaryRepository("test", f).verify("org", "name", "5", sha),
    ).rejects.toBeInstanceOf(ProviderUncertain);
  });
  it("refuses an installation with the same slug and a different numeric identity", async () => {
    const f = replies([
      200,
      {
        id: 19,
        username: org,
        description: "nolia-installation:" + marker,
        visibility: "private",
      },
    ]);
    await expect(
      new ForgeProvisioner(admin, org, f).binding(marker, "18"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("does not erase a renamed repository found by numeric ID", async () => {
    const f = replies([404, null], [200, { id: 9 }]);
    await expect(
      new ForgeProvisioner(admin, org, f).removeRepository(
        marker,
        marker,
        "3",
        "9",
      ),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(
      f.mock.calls.map(([url, init]) => [
        String(url).split("/api/v1/")[1],
        init?.method,
      ]),
    ).toEqual([
      ["repos/" + org + "/" + repoName(marker), "GET"],
      ["repositories/9", "GET"],
    ]);
  });
  it("cannot acknowledge removal of a renamed ordinary user when their numeric ID survives", async () => {
    const f = replies([404, null], [200, [{ id: 19 }]]);
    await expect(
      new ForgeProvisioner(admin, org, f).removeIdentity(marker, "19"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(String(f.mock.calls[0]?.[0])).toContain(mirrorLogin(marker));
    expect(f.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });
  it("treats a refused/oversized provider response as unavailable", async () => {
    for (const r of [
      [403, null],
      [200, "x".repeat(2097153)],
    ] as [number, unknown][]) {
      const f = replies(r);
      await expect(
        new OrdinaryRepository("fake", f).verify("org", "name", "5", sha),
      ).rejects.toBeInstanceOf(ProviderUncertain);
    }
  });
});
describe("provider uncertain mutations and strict authority", () => {
  const ordinary = {
    name: mirrorLogin(marker),
    password: randomBytes(32).toString("base64"),
  };
  const user = (active: boolean, id = 19) => ({
    id,
    login: ordinary.name,
    full_name: "nolia:" + marker,
    restricted: true,
    is_admin: false,
    active,
    prohibit_login: !active,
  });
  const repo = (id = 9) => ({
    id,
    owner: { id: 3 },
    private: true,
    mirror: false,
    description: "nolia:" + marker,
    full_name: org + "/" + repoName(marker),
  });
  it("never creates a replacement for a known missing identity or repository", async () => {
    const f = replies([404, null], [200, []]);
    await expect(
      new ForgeProvisioner(admin, org, f).identity(
        marker,
        "19",
        ordinary.password,
        true,
      ),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(f).toHaveBeenCalledTimes(2);
    const g = replies([404, null], [404, null]);
    await expect(
      new ForgeProvisioner(admin, org, g).repository(marker, marker, "3", "9"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(g).toHaveBeenCalledTimes(2);
  });
  it("does not create a never-provisioned suspended identity; does not delete a currently active user", async () => {
    const f = replies([404, null]);
    await expect(
      new ForgeProvisioner(admin, org, f).identity(
        marker,
        null,
        ordinary.password,
        false,
      ),
    ).resolves.toBeNull();
    const g = replies([200, user(true)]);
    await expect(
      new ForgeProvisioner(admin, org, g).removeIdentity(marker, "19"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(g).toHaveBeenCalledTimes(1);
  });
  it("requires suspension to be independently observable and refuses unexpected immutable IDs", async () => {
    const f = replies([200, user(true)], [200, user(true)], [200, user(true)]);
    await expect(
      new ForgeProvisioner(admin, org, f).identity(
        marker,
        "19",
        ordinary.password,
        false,
      ),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    const g = replies([200, user(false, 20)]);
    await expect(
      new ForgeProvisioner(admin, org, g).assertMirror(marker, "19"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
  });
  it("does not acknowledge absent object until all matching identity pages have been checked", async () => {
    const page = Array.from({ length: 50 }, (_, i) => ({ id: i + 100 }));
    const f = replies([404, null], [200, page], [200, [{ id: 19 }]]);
    await expect(
      new ForgeProvisioner(admin, org, f).assertMirror(marker, "19"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(String(f.mock.calls.at(-1)?.[0])).toContain("page=2");
  });
  it("validates existing repository identity/private owner and the immutable first commit", async () => {
    const f = replies([200, { ...repo(), private: false }]);
    await expect(
      new ForgeProvisioner(admin, org, f).assertRepo(marker, marker, "3", "9"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    const g = replies([200, repo()], [200, { commit: { id: "untrusted" } }]);
    await expect(
      new ForgeProvisioner(admin, org, g).repository(marker, marker, "3", "9"),
    ).rejects.toBeInstanceOf(ProviderUncertain);
  });
  it("rejects a provider which claims successful withdrawal without effective revocation", async () => {
    const f = replies([204, null], [204, null]);
    await expect(
      new ForgeProvisioner(admin, org, f).revoke(marker, ordinary.name),
    ).rejects.toBeInstanceOf(ProviderUncertain);
  });
  it("does not trust an ordinary login promoted to admin, or a provider ACL broader than read", async () => {
    const f = replies([200, []], [200, { id: 19, is_admin: true }]);
    await expect(
      new ForgeProvisioner(admin, org, f).grant(
        marker,
        ordinary,
        1,
        "9",
        "19",
        sha,
      ),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    const g = replies(
      [200, []],
      [200, { id: 19, is_admin: false }],
      [204, null],
      [200, { permission: "write", user: { id: 19 } }],
    );
    await expect(
      new ForgeProvisioner(admin, org, g).grant(
        marker,
        ordinary,
        1,
        "9",
        "19",
        sha,
      ),
    ).rejects.toBeInstanceOf(ProviderUncertain);
  });
  it("retires only matching generation tokens and refuses missing token material", async () => {
    const f = replies(
      [
        200,
        [
          { id: 1, name: "unrelated" },
          { id: 2, name: "nolia-" + marker + "-1" },
        ],
      ],
      [204, null],
      [200, { id: 19, is_admin: false }],
      [204, null],
      [200, { permission: "read", user: { id: 19 } }],
      [201, { id: 8 }],
    );
    await expect(
      new ForgeProvisioner(admin, org, f).grant(
        marker,
        ordinary,
        2,
        "9",
        "19",
        sha,
      ),
    ).rejects.toBeInstanceOf(ProviderUncertain);
    expect(
      f.mock.calls
        .filter(([, init]) => init?.method === "DELETE")
        .map(([url]) => String(url).split("/").at(-1)),
    ).toEqual(["2"]);
  });
});
