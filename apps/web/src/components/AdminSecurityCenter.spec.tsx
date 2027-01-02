// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import i18n from "#app/i18n";
import {
  getSecurityConfig,
  listAdminSecurityEvents,
  previewSecurityConfig,
  rollbackSecurityConfig,
} from "#services/api";

import { AdminSecurityCenter } from "./AdminSecurityCenter.js";

vi.mock("#services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#services/api")>()),
  getSecurityConfig: vi.fn(),
  listAdminSecurityEvents: vi.fn(),
  previewSecurityConfig: vi.fn(),
  rollbackSecurityConfig: vi.fn(),
}));

it("requires a fresh review and explicit proof before restoring a critical configuration", async () => {
  const language = i18n.language;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const config = {
    effectiveRevision: { id: "current", version: 3 },
    catalog: [],
    effective: {},
    revisions: [
      {
        id: "previous",
        version: 2,
        status: "archived",
        created_by: "test administrator",
        created_at: "2026-01-01T00:00:00Z",
        published_at: "2026-01-01T00:00:00Z",
      },
    ],
  };
  vi.mocked(getSecurityConfig).mockResolvedValue(config);
  vi.mocked(listAdminSecurityEvents).mockResolvedValue([]);
  const preview = {
    valid: true,
    expectedVersion: 3,
    changedKeys: [],
    impact: "critical",
    affectedAccounts: { administratorsRequiringEnrollment: 0 },
    changes: [],
    warnings: [],
  };
  vi.mocked(previewSecurityConfig)
    .mockResolvedValueOnce({ ...preview, expectedVersion: 2 })
    .mockResolvedValueOnce(preview);
  vi.mocked(rollbackSecurityConfig).mockResolvedValue({
    id: "restored",
    version: 4,
  });
  const client = new QueryClient();
  client.setQueryData(["admin-security-config"], config);
  client.setQueryData(["admin-security-events"], []);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function button(label: string) {
    return Array.from(host.querySelectorAll("button")).find(
      (element) => element.textContent?.trim() === label,
    );
  }
  async function press(label: string) {
    const element = button(label);
    if (!element) {
      throw new Error(`Missing button: ${label}`);
    }
    await act(async () => element.click());
  }
  async function enter(
    selector: string,
    prototype: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) {
    const field = host.querySelector(selector);
    const set = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!field || !set) {
      throw new Error(`Missing value field: ${selector}`);
    }
    await act(async () => {
      set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AdminSecurityCenter />
        </QueryClientProvider>,
      );
    });
    await press("History");
    expect(button("Apply restoration")).toBeUndefined();

    await press("Restore");
    await act(async () => {
      await vi.waitFor(() =>
        expect(button("Refresh published version")).toBeDefined(),
      );
    });
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector('[autocomplete="current-password"]')).toBeNull();
    expect(button("Apply restoration")?.disabled).toBe(true);
    expect(rollbackSecurityConfig).not.toHaveBeenCalled();

    await press("Restore");
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          host.querySelector('[autocomplete="current-password"]'),
        ).not.toBeNull(),
      );
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(
      host.querySelector("fieldset[tabindex]"),
    );
    await enter("form textarea", HTMLTextAreaElement.prototype, " restore ");
    await enter(
      '[autocomplete="current-password"]',
      HTMLInputElement.prototype,
      "fixture-proof",
    );
    expect(button("Apply restoration")?.disabled).toBe(true);
    const checkbox = host.querySelector<HTMLInputElement>(
      'form input[type="checkbox"]',
    );
    expect(checkbox).not.toBeNull();
    await act(async () => checkbox?.click());
    expect(button("Apply restoration")?.disabled).toBe(false);
    await press("Apply restoration");
    expect(rollbackSecurityConfig).toHaveBeenCalledExactlyOnceWith("previous", {
      expectedVersion: 3,
      justification: "restore",
      confirmedCritical: true,
      password: "fixture-proof",
      mfaCode: "",
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    await i18n.changeLanguage(language);
  }
});
