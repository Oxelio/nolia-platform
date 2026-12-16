import { randomUUID } from "node:crypto";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";

import { check } from "./isolation.ts";
import { mailbox, newMailbox } from "./mailbox.ts";

export async function until<T>(signal: AbortSignal, read: () => Promise<T>) {
  while (true) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch {
      await delay(300, undefined, { signal });
    }
  }
}

// Exercise the normal Caddy route and supported IAM operations. This is
// fixture readiness, not a Playwright journey or E2E group.
export async function smoke(
  origin: string,
  ca: string,
  mail: ReturnType<typeof mailbox>,
  signal: AbortSignal,
) {
  const url = new URL(origin);
  function probe(path: string, body?: object, host = url.host) {
    return new Promise<{ status: number | undefined; cookies: string[] }>(
      (resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: url.port,
            servername: "localhost",
            ca,
            agent: false,
            path,
            method: body ? "POST" : "GET",
            headers: {
              host,
              origin,
              ...(body ? { "Content-Type": "application/json" } : {}),
            },
            signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
          },
          (res) => {
            res.once("error", reject);
            res.once("end", () =>
              resolve({
                status: res.statusCode,
                cookies: res.headers["set-cookie"] ?? [],
              }),
            );
            res.resume();
          },
        );
        req.once("error", reject);
        req.end(body ? JSON.stringify(body) : undefined);
      },
    );
  }
  await until(signal, async () => {
    check((await probe("/")).status === 200);
    check((await probe("/v1/iam/password-policy")).status === 200);
    check(
      (await probe("/.well-known/oauth-authorization-server")).status === 404,
    );
  });
  check((await probe("/", undefined, "localhost")).status === 421);
  const address = newMailbox();
  const login = { kind: "email", value: address };
  const password = "A!b9" + randomUUID();
  check(
    (
      await probe("/v1/iam/signup", {
        login,
        password,
        passwordConfirmation: password,
      })
    ).status === 201,
  );
  const text = await mail(address, "Please verify your email", signal);
  const link = text.split(origin + "/verify#token=")[1];
  const token = link?.match(/^[A-Za-z0-9_-]+/u)?.[0];
  check(token);
  check((await probe("/v1/iam/verify", { token })).status === 204);
  const session = await probe("/v1/iam/signin", { login, password });
  check(
    session.status === 204 &&
      session.cookies.some(
        (c) =>
          /^sid=/u.test(c) &&
          /;\s*secure(?:;|$)/iu.test(c) &&
          /;\s*httponly(?:;|$)/iu.test(c),
      ),
  );
  await mail(address, "New session", signal);
}
