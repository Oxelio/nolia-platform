// @file apps/api/src/main.ts

// src/main.ts

import { buildServer } from "./server.js";

async function bootstrap() {
  const server = await buildServer();

  await server.listen({
    port: 3000,
    host: process.env["TRUSTED_WEB_ADDRESS"] ? "0.0.0.0" : "127.0.0.1",
  });
}

await bootstrap();
