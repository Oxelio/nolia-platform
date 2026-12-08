import { sdkReceipt } from "./profile.mjs";

const mode = process.argv[2];
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));

if (mode === "oversize") {
  process.stdout.write("x".repeat(4_096));
} else if (mode === "extra") {
  process.stdout.write(
    JSON.stringify({ receipt: input.reference, result: "peer assertion" }),
  );
} else {
  process.stdout.write(JSON.stringify(await sdkReceipt(input)));
}
