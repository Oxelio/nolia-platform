import { configureFixture } from "./fixture.js";

configureFixture();
process.env["DATABASE_USER"] = process.env["PREPARATION_DATABASE_USER"];
process.env["DATABASE_PASSWORD"] = process.env["PREPARATION_DATABASE_PASSWORD"];
await import("#app/scripts/promote-admin-by-id");
