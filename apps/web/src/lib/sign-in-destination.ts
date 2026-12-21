import { oauthContinuation } from "./oauth-continuation";

export const routerPath = "/ai/router";
const marker = "?destination=ai-router";
export const routerSignIn = "/signin" + marker;

/** A single application-owned destination, never a user-provided address. */
export function signInDestination(search: string, hash = "") {
  if (search === marker && !hash) {
    return routerPath;
  }
  return oauthContinuation(search) ?? "/profile";
}
