// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

import type { CurrentUser } from "./services/api";
vi.hoisted(() => {
  vi.stubEnv("VITE_NOLIA_PROJECT_QUALIFICATION", "1");
});
import App from "./App";
import i18n from "./i18n";
const account = (id: string): CurrentUser => ({
  userId: id,
  sessionView: "view:" + id,
  email: null,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  role: "user",
  isEmailVerified: false,
  loginIdentifiers: [],
});
it("the opt-in shell waits for the actual identity, mounts the private project client on that view and retires it on departure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false },
      },
    });
  window.history.replaceState(null, "", "/ai/projects");
  let accept: (r: Response) => void = () => undefined;
  const deferred = new Promise<Response>((r) => {
    accept = r;
  });
  const data = (v: unknown) => Response.json({ data: v });
  const requests = vi.fn(async (path: string, init: RequestInit) => {
    if (path === "/v1/iam/me") {
      return deferred;
    }
    if (path.endsWith("/unread-count")) {
      return data({ count: 0 });
    }
    if (path === "/v1/me/projects/identity") {
      expect(new Headers(init.headers).get("x-nolia-session-view")).toBe(
        "view:one",
      );
      return data("available");
    }
    if (path === "/v1/me/projects/") {
      return data([
        {
          id: "c5c92051-2c2d-4632-955a-6eba7a32a0f4",
          name: "Private game",
          state: "available",
          purpose: "",
          owner: true,
        },
      ]);
    }
    throw Error("Unexpected request " + path);
  });
  vi.stubGlobal("fetch", requests);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </QueryClientProvider>,
      ),
    );
    expect(host.textContent).not.toContain("Private game");
    await act(async () => accept(data(account("one"))));
    await vi.waitFor(async () => {
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(host.textContent).toContain("Private game");
    });
    expect(host.textContent).toContain("My private projects");
    await act(async () => {
      const link = Array.from(host.querySelectorAll("nav a")).find(
        (a) => a.getAttribute("href") === "/ai/router",
      );
      if (!link) {
        throw Error("Missing router navigation");
      }
      link.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(host.textContent).not.toContain("Private game");
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
