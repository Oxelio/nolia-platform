import {
  type ArtifactReader,
  outcomes,
  ReadFailure,
  readUpload,
  uploadIdentity,
} from "./ci-artifact-reader.ts";

// This action has its own locked dependency closure, installed from the workflow
// control revision. Candidate workspaces and ordinary test runs do not load it.
interface ClientModule {
  default: ArtifactReader;
  ArtifactNotFoundError: new (...args: never[]) => Error;
}
const sdk = "@actions/artifact";
try {
  const { default: client, ArtifactNotFoundError } = (await import(
    sdk
  )) as ClientModule;
  const [id, digest, attempt, directory] = process.argv.slice(2);
  if (!directory) {
    throw new Error("Missing private output path");
  }
  const outcome = await readUpload(
    client,
    (error) => error instanceof ArtifactNotFoundError,
    uploadIdentity(id, digest, attempt),
    directory,
  );
  process.exitCode = outcomes[outcome];
} catch (error) {
  process.exitCode = error instanceof ReadFailure ? error.code : 24;
}
