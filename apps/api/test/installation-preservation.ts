import { NodeMfaCryptographyAdapter } from "#adapters/iam/node-mfa-cryptography.adapter";

// Test-only process boundary: reuse the real codec without exporting app internals.
let input = "";
for await (const chunk of process.stdin) {
  input += String(chunk);
  if (input.length > 1024 * 1024) {
    process.exit(1);
  }
}
const request = JSON.parse(input) as {
  key: string;
  value: string;
  operation: "seal" | "open";
};
if (
  typeof request.key !== "string" ||
  typeof request.value !== "string" ||
  !["seal", "open"].includes(request.operation)
) {
  process.exit(1);
}
const cryptography = new NodeMfaCryptographyAdapter(request.key);
process.stdout.write(
  request.operation === "seal"
    ? cryptography.seal(request.value)
    : cryptography.open(request.value),
);
