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
