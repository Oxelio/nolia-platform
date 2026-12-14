import { request } from "node:http";

import { describe, expect, it, vi } from "vitest";

const packageMetadata = vi.hoisted(() => ({ version: "0.1.0" }));
vi.mock("#package", () => ({ default: packageMetadata }));
vi.mock("./composition-root/application.module.js", () => ({
  buildApplicationModule: async () => ({
    iam: { accounts: {}, authentication: {}, administration: {} },
    audit: {},
    notifications: {},
    configuration: {},
    securityEvents: {},
    dispose: vi.fn(),
  }),
}));

describe("HTTP contract version independence", () => {
  it.each(["0.1.0", "2.0.0"])(
    "preserves /v1 with project version %s",
    async (version) => {
      vi.resetModules();
      packageMetadata.version = version;
      const { buildServer } = await import("./server.js");
      const server = await buildServer();
      try {
        await server.ready();
        expect(server.hasRoute({ method: "POST", url: "/v1/iam/signin" })).toBe(
          true,
        );
        expect(
          server.hasRoute({
            method: "POST",
            url: `/v${version.split(".")[0]}/iam/signin`,
          }),
        ).toBe(false);
        expect(server.swagger().info.version).toBe(version);
        const documentation = await server.inject({
          method: "GET",
          url: "/docs/json",
        });
        expect(documentation.statusCode).toBe(404);
      } finally {
        await server.close();
      }
    },
  );
});

describe("API Web ingress configuration", () => {
  it.each([
    {
      peer: "web",
      origin: "https://localhost:5173",
      swagger: "false",
      error: "Invalid API Web ingress configuration",
    },
    {
      peer: "127.0.0.1",
      origin: undefined,
      swagger: "false",
      error: "Invalid API Web origin",
    },
    {
      peer: "127.0.0.1",
      origin: "http://localhost:5173",
      swagger: "false",
      error: "Invalid API Web origin",
    },
    {
      peer: "127.0.0.1",
      origin: "https://localhost:5173/path",
      swagger: "false",
      error: "Invalid API Web origin",
    },
    {
      peer: "127.0.0.1",
      origin: "https://nolia-web.internal",
      swagger: "true",
      error: "Swagger requires the local HTTPS ingress",
    },
  ])(
    "rejects inconsistent Web transport configuration ($error)",
    async ({ peer, origin, swagger, error }) => {
      vi.stubEnv("TRUSTED_WEB_ADDRESS", peer);
      vi.stubEnv("WEB_ORIGIN", origin);
      vi.stubEnv("NOLIA_LOCAL_SWAGGER", swagger);
      try {
        const { buildServer } = await import("./server.js");
        await expect(buildServer()).rejects.toThrow(error);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("serves Swagger through the trusted local HTTPS ingress", async () => {
    const host = "localhost:5173";
    vi.stubEnv("TRUSTED_WEB_ADDRESS", "127.0.0.1");
    vi.stubEnv("WEB_ORIGIN", `https://${host}`);
    vi.stubEnv("NOLIA_LOCAL_SWAGGER", "true");
    try {
      const { buildServer } = await import("./server.js");
      const server = await buildServer();
      try {
        const url = new URL(
          "/docs/json",
          await server.listen({ host: "127.0.0.1", port: 0 }),
        );
        function probe(headers: string[]) {
          return new Promise<number | undefined>((resolve, reject) => {
            const outgoing = request(
              url,
              { agent: false, headers },
              (response) => {
                response.resume();
                resolve(response.statusCode);
              },
            );
            outgoing.once("error", reject).end();
          });
        }
        const valid = ["Host", host, "X-Forwarded-Proto", "https"];
        expect(await probe(valid)).toBe(200);
        expect(
          await probe(["Host", "other.example.test", ...valid.slice(2)]),
        ).toBe(403);
        expect(await probe(["Host", host])).toBe(403);
        expect(await probe(["Host", host, "X-Forwarded-Proto", "http"])).toBe(
          403,
        );
        expect(
          await probe([
            ...valid,
            "Authorization",
            "Bearer one",
            "Authorization",
            "Bearer two",
          ]),
        ).toBe(400);
      } finally {
        await server.close();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
