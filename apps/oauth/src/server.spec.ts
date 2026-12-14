import { request } from "node:http";

import { expect, it, vi } from "vitest";

import { loadOAuthConfig } from "./config/oauth.config.js";
import { buildOAuthServer } from "./server.js";

const config = loadOAuthConfig({
  OAUTH_DATABASE_HOST: "postgres",
  OAUTH_DATABASE_PORT: "5432",
  OAUTH_DATABASE_NAME: "disposable",
  OAUTH_DATABASE_USER: "oauth",
  OAUTH_DATABASE_PASSWORD: "synthetic-password",
});

it("keeps issuer routes disabled and stops maintenance before disposing resources", async () => {
  const stopMaintenance = vi.fn();
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const compose = vi.fn().mockResolvedValue({
    issuer: undefined,
    stopMaintenance,
    close,
  });
  const server = await buildOAuthServer(config, compose);
  try {
    const response = await server.inject({
      url: "/.well-known/oauth-authorization-server?code=synthetic-secret",
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "not_found" });
  } finally {
    await server.close();
  }
  expect(compose).toHaveBeenCalledWith(config);
  expect(stopMaintenance).toHaveBeenCalledExactlyOnceWith();
  expect(close).toHaveBeenCalledExactlyOnceWith();
  expect(stopMaintenance).toHaveBeenCalledBefore(close);
});

it.each([
  { address: "127.0.0.1", accepted: true },
  { address: "192.0.2.2", accepted: false },
])(
  "accepts forwarded OAuth authority only from $address",
  async ({ address, accepted }) => {
    const host = "issuer.example.test:8443";
    const issuer = {
      options: {
        issuer: `https://${host}`,
        trustedWebAddress: address,
        accessTokenKeys: [Buffer.alloc(32)],
        artifactKeys: [Buffer.alloc(32)],
        bindingKeys: [Buffer.alloc(32)],
        cookieKeys: ["fixture"],
        jwks: { keys: [] },
      },
      redis: { host: "redis", port: 6379 },
    } satisfies NonNullable<typeof config.issuer>;
    const server = await buildOAuthServer({ ...config, issuer }, async () => ({
      issuer: undefined,
      stopMaintenance: () => undefined,
      close: async () => undefined,
    }));
    try {
      server.get("/fixture", (incoming, reply) =>
        reply.status(incoming.ip === "192.0.2.10" ? 204 : 412).send(),
      );
      const url = new URL(
        "/fixture",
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
      const valid = [
        "Host",
        host,
        "X-Forwarded-Proto",
        "https",
        "X-Forwarded-For",
        "192.0.2.11, 192.0.2.10",
      ];
      expect(await probe(valid)).toBe(accepted ? 204 : 403);
      if (accepted) {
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
      }
    } finally {
      await server.close();
    }
  },
);
