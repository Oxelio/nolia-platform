import { requireCondition } from "./installation-config.ts";
import type { Run } from "./installation-docker.ts";
import type { WorkloadIdentity } from "./installation-workload.ts";
import { workloadIdentity } from "./installation-workload.ts";

// Docker archive responses stay in memory and never reach diagnostic streams.
function existingPem(run: Run, container: string, filename: string): string {
  const archive = Buffer.from(
    run(["cp", container + ":/run/mcp-tls/" + filename, "-"]),
    "utf8",
  );
  requireCondition(
    archive.length <= 128 * 1024,
    "EXISTING_CREDENTIAL_ARCHIVE_TOO_LARGE",
  );
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    const size = Number.parseInt(
      header.toString("ascii", 124, 136).replaceAll("\0", "").trim(),
      8,
    );
    requireCondition(
      Number.isSafeInteger(size) && size >= 0 && size <= 64 * 1024,
      "EXISTING_CREDENTIAL_ARCHIVE_INVALID",
    );
    const name = header.toString("utf8", 0, 100).split("\0")[0];
    if (
      name?.split("/").at(-1) === filename &&
      (header[156] === 48 || header[156] === 0)
    ) {
      requireCondition(
        offset + 512 + size <= archive.length,
        "EXISTING_CREDENTIAL_ARCHIVE_INVALID",
      );
      return archive
        .subarray(offset + 512, offset + 512 + size)
        .toString("utf8");
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(
    "EXISTING_WORKLOAD_IDENTITY_UNAVAILABLE_RECOVER_PROTECTED_SOURCE",
  );
}
export function existingWorkloadIdentity(
  run: Run,
  container: string,
  identity: string,
): WorkloadIdentity {
  return workloadIdentity(
    existingPem(run, container, "ca.pem"),
    existingPem(run, container, "cert.pem"),
    existingPem(run, container, "key.pem"),
    identity,
  );
}
