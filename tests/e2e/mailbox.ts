import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);

// The API image already has Node and private DNS. No Mailpit port, token,
// email address or message body goes on a command line or into a log.
const query = String.raw`
const path = process.argv[1];
fetch("http://mailpit:8025/api/v1/"+path,{redirect:"error", signal:AbortSignal.timeout(2500)})
  .then(async r=>{if(!r.ok)throw Error();process.stdout.write(await r.text());})
  .catch(()=>{process.exitCode=1;});
`;

export function newMailbox() {
  return randomUUID() + "@example.test";
}

export function mailbox(api: string, home: string) {
  if (!/^[a-f0-9]{64}$/u.test(api)) {
    throw new Error("Missing fixture API");
  }
  return async (address: string, subject: string, signal?: AbortSignal) => {
    if (!/^[a-f0-9-]{36}@example\.test$/u.test(address)) {
      throw new Error("Expected fixture address");
    }
    const stop = AbortSignal.any([
      AbortSignal.timeout(25_000),
      ...(signal ? [signal] : []),
    ]);
    async function read(path: string) {
      const { stdout } = await execute(
        "docker",
        ["exec", api, "/nodejs/bin/node", "-e", query, path],
        {
          env: { PATH: process.env.PATH, HOME: home },
          signal: stop,
          timeout: 5000,
          killSignal: "SIGKILL",
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      return JSON.parse(stdout) as unknown;
    }
    try {
      while (!stop.aborted) {
        const data = (await read("messages?limit=100")) as {
          messages: {
            ID: string;
            To: { Address: string }[];
            Subject: string;
          }[];
        };
        const found = data.messages.filter(
          (m) =>
            m.Subject === subject &&
            m.To.length === 1 &&
            m.To[0]?.Address === address,
        );
        if (found.length > 1) {
          break;
        }
        const id = found[0]?.ID;
        if (id && /^[a-zA-Z0-9_-]+$/u.test(id)) {
          const detail = (await read("message/" + id)) as {
            Text: string;
            Subject: string;
            To: { Address: string }[];
          };
          if (
            detail.Subject === subject &&
            detail.To.length === 1 &&
            detail.To[0]?.Address === address &&
            typeof detail.Text === "string"
          ) {
            return detail.Text;
          }
          break;
        }
        await delay(400, undefined, { signal: stop });
      }
    } catch {
      // Discard raw exec/fetch errors (they may contain captured messages).
    }
    throw new Error("Fixture message unavailable or ambiguous");
  };
}

export function waitForMail(
  address: string,
  subject: string,
  signal?: AbortSignal,
) {
  return mailbox(process.env.E2E_API_CONTAINER ?? "", process.env.HOME ?? "")(
    address,
    subject,
    signal,
  );
}
