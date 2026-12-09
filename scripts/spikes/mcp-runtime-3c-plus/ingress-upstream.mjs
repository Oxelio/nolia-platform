import { createServer } from "node:http";

const marker = "SYNTHETIC_254_INGRESS";
let received = 0;
let admissions = 0;
let last;

createServer((req, res) => {
  if (req.url === "/counts") {
    return res.end(JSON.stringify({ received, admissions, last }));
  }
  received++;
  if (req.headers["x-qualification-retry"] === "yes") {
    return req.socket.destroy();
  }
  const headers = req.headersDistinct;
  const singletons = [
    "authorization",
    "mcp-method",
    "mcp-name",
    "mcp-protocol-version",
  ];
  if (singletons.some((name) => (headers[name]?.length ?? 0) > 1)) {
    return res.writeHead(400).end();
  }
  if (req.url !== "/mcp") return res.writeHead(204).end();
  admissions++;
  const credential = headers.authorization?.[0];
  last =
    credential === undefined
      ? "missing"
      : credential === `Bearer ${marker}_VALID`
        ? "valid"
        : "unusable";
  if (last === "valid") return res.writeHead(204).end();
  res
    .writeHead(401, {
      "www-authenticate":
        last === "missing" ? "Bearer" : 'Bearer error="invalid_token"',
    })
    .end();
}).listen(3000, "0.0.0.0");
