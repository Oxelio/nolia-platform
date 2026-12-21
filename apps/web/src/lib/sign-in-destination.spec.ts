import { describe, expect, it } from "vitest";

import { oauthContinuation } from "./oauth-continuation";
import { signInDestination } from "./sign-in-destination";

describe("fixed application continuation, separate from OAuth", () => {
  it.each([
    "",
    "?destination=https://example.invalid",
    "?destination=/ai/router",
    "?destination=ai-router&destination=ai-router",
    "?destination=ai-router&x=secret",
    "?x=secret&destination=ai-router",
    "?destination=ai-router%23data",
  ])("retains the ordinary fallback for %s", (v) =>
    expect(signInDestination(v)).toBe("/profile"),
  );
  it("accepts only the literal on its own and leaves the OAuth validator unchanged", () => {
    expect(signInDestination("?destination=ai-router")).toBe("/ai/router");
    expect(signInDestination("?destination=ai-router", "#state")).toBe(
      "/profile",
    );
    expect(oauthContinuation("?destination=ai-router")).toBeUndefined();
    expect(signInDestination("?continue=/oauth/consent/0123456789abcdef")).toBe(
      "/oauth/consent/0123456789abcdef",
    );
  });
});
