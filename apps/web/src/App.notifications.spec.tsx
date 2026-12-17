// @vitest-environment jsdom

import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "#app/i18n";
import type { CurrentUser } from "#services/api";

import App from "./App";

const currentUser: CurrentUser = {
  userId: "test-user",
  loginIdentifiers: [],
  email: null,
  isEmailVerified: false,
  role: "user",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  window.history.replaceState(null, "", "/notifications");
});

afterEach(async () => {
  await unmountApp();
  container.remove();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

function mockSessionCheck() {
  let complete!: (result: Response) => void;
  const session = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const fetchRequest = vi.fn(async (path: string) => {
    if (path === "/v1/iam/me") {
      return session;
    }
    if (path === "/v1/notifications/unread-count") {
      return Response.json({ data: { count: 0 } });
    }
    if (
      path === "/v1/notifications/preferences" ||
      path.startsWith("/v1/notifications?")
    ) {
      return Response.json({ data: [] });
    }
    if (path === "/v1/iam/capabilities") {
      return Response.json({ data: { allowedLoginIdentifiers: ["email"] } });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetchRequest);
  return { complete, fetchRequest };
}

async function mountApp() {
  queryClient = new QueryClient();
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
}

async function unmountApp() {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
}

function expectUnresolvedRoute() {
  expect(window.location.pathname).toBe("/notifications");
  expect(container.querySelector("main h2")).toBeNull();
}

async function expectPage(title: string, pathname: string) {
  await vi.waitFor(() => {
    expect(container.querySelector("main h2")?.textContent).toBe(title);
  });
  expect(window.location.pathname).toBe(pathname);
}

async function openWithAuthenticatedSession() {
  const { complete, fetchRequest } = mockSessionCheck();
  await mountApp();

  expectUnresolvedRoute();
  expect(fetchRequest.mock.calls.map(([path]) => path)).toEqual(["/v1/iam/me"]);
  await act(async () => {
    complete(Response.json({ data: currentUser }));
  });

  await expectPage(i18n.t("notifications.title"), "/notifications");
}

describe("Notifications route", () => {
  it("preserves the destination on direct navigation and on a cold reload", async () => {
    await openWithAuthenticatedSession();

    // A full reload keeps the current URL but starts with an empty query cache.
    await unmountApp();
    await openWithAuthenticatedSession();
  });

  it("keeps the destination while the initial session request is paused", async () => {
    onlineManager.setOnline(false);
    const { fetchRequest } = mockSessionCheck();
    await mountApp();

    expectUnresolvedRoute();
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it("redirects an absent or expired session only once it has resolved", async () => {
    const { complete, fetchRequest } = mockSessionCheck();
    await mountApp();

    expectUnresolvedRoute();
    await act(async () => {
      complete(
        Response.json(
          { error: { code: "authentication.unauthorized" } },
          { status: 401 },
        ),
      );
    });

    // The redirect and the lazy sign-in page are two separate transitions.
    await vi.waitUntil(() => window.location.pathname === "/signin");
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await expectPage(i18n.t("auth.signInTitle"), "/signin");
    expect(
      fetchRequest.mock.calls.some(([path]) =>
        path.startsWith("/v1/notifications"),
      ),
    ).toBe(false);
  });
});
