import { chmod, lstat, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage, request } from "node:http";

import {
  parseRead,
  ProjectError,
  readerLimits,
  type RepositoryRead,
  uuid,
} from "@nolia/project-workspaces";
import type { QueryExecutorProvider } from "kysely";

import type { PrivateRepositoryReader } from "./reader.js";
import {
  assertReadStamp,
  readAdmission,
  readStamp,
} from "./reader-admission.js";
export const readerSocket = "/run/nolia-project-reader/read.sock";

async function boundedJSON(stream: IncomingMessage, limit: number) {
  let total = 0;
  const chunks: Buffer[] = [];
  for await (const part of stream) {
    const bytes = Buffer.isBuffer(part)
      ? part
      : Buffer.from(part as Uint8Array);
    total += bytes.length;
    if (total > limit) {
      throw new ProjectError("invalid");
    }
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
function asRequest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProjectError("invalid");
  }
  const x = value as Record<string, unknown>;
  if (
    Object.keys(x).length !== 4 ||
    typeof x.stamp !== "string" ||
    x.stamp.length > 1024
  ) {
    throw new ProjectError("invalid");
  }
  return {
    subject: uuid(x.subject),
    project: uuid(x.project),
    stamp: x.stamp,
    query: parseRead(x.query),
  };
}
export async function serveRepositoryReads(
  reader: PrivateRepositoryReader,
  socket = readerSocket,
) {
  try {
    if (!(await lstat(socket)).isSocket()) {
      throw new Error("Invalid private reader socket");
    }
    await unlink(socket);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  let active = 0;
  const server = createServer(
    {
      requestTimeout: readerLimits.deadline,
      headersTimeout: 2000,
      maxHeaderSize: 2048,
    },
    (req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      if (req.url !== "/read" || req.method !== "POST" || active >= 4) {
        res.writeHead(503).end();
        return;
      }
      active++;
      void (async () => {
        try {
          const x = asRequest(
            await boundedJSON(req, readerLimits.request + 1024),
          );
          const result = await reader.run(
            x.subject,
            x.project,
            x.stamp,
            x.query,
          );
          const body = JSON.stringify(result);
          if (Buffer.byteLength(body) > readerLimits.response) {
            throw new ProjectError("unavailable");
          }
          res.end(body);
        } catch (error) {
          res
            .writeHead(
              error instanceof ProjectError && error.code === "not_found"
                ? 404
                : 503,
            )
            .end();
        } finally {
          active--;
        }
      })();
    },
  );
  server.maxConnections = 8;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.off("error", reject);
      resolve();
    });
  });
  try {
    await chmod(socket, 0o600);
  } catch (error) {
    server.close();
    throw error;
  }
  return async () => {
    const closed = new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    server.closeAllConnections();
    await closed;
    try {
      await unlink(socket);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  };
}
async function sendReader(
  socket: string,
  body: string,
): Promise<RepositoryRead> {
  const signal = AbortSignal.timeout(readerLimits.deadline);
  return new Promise((resolve, reject) => {
    const call = request(
      {
        socketPath: socket,
        path: "/read",
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(
            new ProjectError(
              res.statusCode === 404 ? "not_found" : "unavailable",
            ),
          );
          return;
        }
        void boundedJSON(res, readerLimits.response).then(
          (value) => resolve(value as RepositoryRead),
          reject,
        );
      },
    );
    call.on("error", reject);
    call.end(body);
  });
}
/** API adapter: sees only Nolia admission metadata; no provider credentials or network. */
export class RepositoryReaderClient {
  constructor(
    private readonly db: QueryExecutorProvider,
    private readonly socket = readerSocket,
  ) {}
  async read(
    subject: string,
    project: string,
    input: unknown,
    sessionStillLive: () => Promise<boolean>,
  ) {
    subject = uuid(subject);
    project = uuid(project);
    const query = parseRead(input),
      admitted = await readAdmission(this.db, subject, project),
      stamp = readStamp(admitted);
    if (query.kind !== "open" && query.repository !== admitted.repo) {
      throw new ProjectError("not_found");
    }
    const recheck = async () => {
      if (!(await sessionStillLive())) {
        throw new ProjectError("not_found");
      }
      await assertReadStamp(this.db, subject, project, stamp);
    };
    let result: RepositoryRead;
    try {
      result = await sendReader(
        this.socket,
        JSON.stringify({ subject, project, stamp, query }),
      );
    } catch (error) {
      // An error at the provider/IPC boundary is not a reason to keep stale
      // authority. Classify real session/member loss before transient failure.
      await recheck();
      if (error instanceof ProjectError) {
        throw error;
      }
      throw new ProjectError("unavailable");
    }
    await recheck();
    if (
      result.reference.project !== project ||
      result.reference.repository !== admitted.repo ||
      (query.kind !== "open" &&
        (result.reference.path !== query.path ||
          result.reference.commit !== query.commit))
    ) {
      throw new ProjectError("unavailable");
    }
    return result;
  }
}
