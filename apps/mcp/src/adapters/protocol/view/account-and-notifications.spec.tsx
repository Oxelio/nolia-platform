// @vitest-environment jsdom
import { App } from "@modelcontextprotocol/ext-apps";
import {
  type CallToolResult,
  ProtocolError,
} from "@modelcontextprotocol/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountAndNotifications } from "./account-and-notifications.js";
import { bindViewBridge } from "./host-bridge.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = (canChange: boolean, email = true) =>
  result({
    preferences: [
      { channel: "email", enabled: email },
      { channel: "slack", enabled: true },
      { channel: "sms", enabled: false },
    ],
    canChange,
  });
const result = (
  structuredContent: Record<string, unknown>,
): CallToolResult => ({
  structuredContent,
  content: [],
});

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const unmount of cleanup.splice(0)) {
    unmount();
  }
});

async function mount(
  locale = "en-US",
  connect = vi.fn().mockResolvedValue(undefined),
) {
  const bridge = new App({ name: "test", version: "1.0.0" });
  vi.spyOn(bridge, "getHostContext").mockReturnValue({ locale });
  const call = vi.spyOn(bridge, "callServerTool");
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  cleanup.push(() => {
    act(() => root.unmount());
    element.remove();
  });
  const viewBridge = bindViewBridge(bridge, connect);
  await act(async () =>
    root.render(<AccountAndNotifications bridge={viewBridge} />),
  );
  const button = (label: string) =>
    Array.from(element.querySelectorAll("button")).find(
      (item) => item.textContent === label,
    );
  const click = async (label: string) => {
    const item = button(label);
    if (!item) {
      throw new Error(`Missing test button: ${label}`);
    }
    await act(async () => item.click());
  };
  return {
    bridge,
    call,
    button,
    click,
    show: (initial: CallToolResult) =>
      act(() => bridge.ontoolresult?.(initial)),
    text: () => element.textContent,
    status: () => element.querySelector("output")?.textContent,
    alert: () => element.querySelector("[role=alert]")?.textContent,
  };
}

describe("Account and notifications MCP App", () => {
  it("shows a read-only initial snapshot and reads only the requested account projection", async () => {
    const view = await mount();
    view.show(state(false));
    expect(view.text()).toContain("read-only");
    expect(view.text()).toContain("SMS — Disabled");
    expect(view.button("Disable Email")).toBeUndefined();
    expect(view.call).not.toHaveBeenCalled();

    view.call.mockResolvedValueOnce(
      result({
        identifier: "••••@••••",
        emailVerified: false,
        creationDate: "2025-01-04",
      }),
    );
    await view.click("Show account summary");
    expect(view.call).toHaveBeenCalledExactlyOnceWith(
      { name: "get_my_account", arguments: {} },
      { signal: expect.any(AbortSignal) },
    );
    expect(view.text()).toContain("••••@••••");
    expect(view.text()).toContain("Unverified");
    expect(view.text()).toContain("2025-01-04");
    act(() => view.bridge.onhostcontextchanged?.({ locale: "fr-CA" }));
    expect(document.documentElement.lang).toBe("fr");
    expect(view.text()).toContain("Préférences de notification facultatives");
    expect(view.text()).toContain("Non vérifiée");
  });

  it("renders a host-delivered account result with optional verification and no implicit preference request", async () => {
    const view = await mount("de-DE");
    view.show(result({ identifier: "alice", creationDate: "2025-01-04" }));
    expect(view.text()).toContain("alice");
    expect(view.text()).not.toContain("Vérification de");
    act(() => view.bridge.onhostcontextchanged?.({ theme: "dark" }));
    expect(document.documentElement.lang).toBe("fr");
    expect(view.call).not.toHaveBeenCalled();
  });

  it("leaves focus on preferences when the user moves there during an account read", async () => {
    const view = await mount();
    const summary = Promise.withResolvers<CallToolResult>();
    view.call.mockReturnValueOnce(summary.promise);
    const loadAccount = view.button("Show account summary");
    const readPreferences = view.button("Read current preferences");
    loadAccount?.focus();
    expect(document.activeElement).toBe(loadAccount);
    await view.click("Show account summary");
    readPreferences?.focus();
    expect(document.activeElement).toBe(readPreferences);
    await act(async () =>
      summary.resolve(
        result({ identifier: "alice", creationDate: "2025-01-04" }),
      ),
    );
    expect(view.button("Show account summary")).toBeUndefined();
    expect(view.text()).toContain("alice");
    expect(document.activeElement).toBe(readPreferences);
  });

  it("displays a change only after its matching result, then reads the current state through the same tool", async () => {
    const view = await mount();
    view.show(state(true));
    const mutation = Promise.withResolvers<CallToolResult>();
    view.call.mockReturnValueOnce(mutation.promise);
    await view.click("Disable Email");
    expect(view.button("Disable Slack")?.getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(view.button("Disable Slack")?.disabled).toBe(false);
    await view.click("Disable Slack");
    expect(view.call).toHaveBeenCalledExactlyOnceWith(
      {
        name: "set_notification_preference",
        arguments: { channel: "email", enabled: false },
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(view.text()).toContain("Email — Enabled");
    expect(view.status()).not.toContain("confirmed");
    await act(async () =>
      mutation.resolve(result({ channel: "email", enabled: false })),
    );
    expect(view.text()).toContain("Email — Disabled");
    expect(view.text()).toContain("Slack — Enabled");
    expect(view.status()).toBe("Preference change confirmed.");
    view.show(state(true));
    expect(view.text()).toContain("Email — Disabled");

    view.call.mockResolvedValueOnce(state(false, false));
    await view.click("Read current preferences");
    expect(view.call).toHaveBeenLastCalledWith(
      { name: "get_notification_preferences", arguments: {} },
      { signal: expect.any(AbortSignal) },
    );
    expect(view.text()).toContain("Email — Disabled");
    expect(view.button("Enable Email")).toBeUndefined();
  });

  it.each([
    [
      -32000,
      "Authentication required",
      "Reconnect the application to continue.",
    ],
    [
      -32000,
      "Permission denied",
      "The current connection does not allow this operation.",
    ],
    [
      -32602,
      "Unsupported notification channel",
      "This notification channel is not supported.",
    ],
  ])(
    "presents a known refusal safely (%s %s)",
    async (code, message, expected) => {
      const view = await mount();
      view.show(state(true));
      view.call.mockRejectedValueOnce(
        new ProtocolError(code, message, { detail: "do not show" }),
      );
      await view.click("Disable Email");
      expect(view.status()).toBe(expected);
      expect(view.alert()).toBeUndefined();
      expect(view.text()).not.toContain("do not show");
      expect(view.button("Disable Email")).toBeUndefined();
      expect(view.call).toHaveBeenCalledTimes(1);
    },
  );

  it("clears writable controls during uncertainty and recovers only by fresh read", async () => {
    const view = await mount();
    view.show(state(true));
    view.call.mockRejectedValueOnce(
      new Error("timeout with private diagnostic"),
    );
    await view.click("Disable Email");
    expect(view.alert()).toContain("outcome of the change is unknown");
    expect(view.text()).not.toContain("private diagnostic");
    expect(view.button("Disable Email")).toBeUndefined();
    expect(view.call).toHaveBeenCalledTimes(1);

    view.call.mockResolvedValueOnce({ ...state(true), isError: true });
    await view.click("Read current preferences");
    expect(view.alert()).toContain("outcome of the change is unknown");
    expect(view.button("Disable Email")).toBeUndefined();

    view.call.mockResolvedValueOnce(state(false, false));
    await view.click("Read current preferences");
    expect(view.alert()).toBeUndefined();
    expect(view.text()).toContain("Email — Disabled");
    expect(view.status()).toBe("Current preferences retrieved.");
    expect(view.call.mock.calls.map(([params]) => params.name)).toEqual([
      "set_notification_preference",
      "get_notification_preferences",
      "get_notification_preferences",
    ]);
  });

  it.each([
    result({ channel: "slack", enabled: false }),
    result({ channel: "email", enabled: true }),
    result({ channel: "email", enabled: false, internalId: "private" }),
  ])(
    "treats a mismatched or unexpected write result as unconfirmed",
    async (response) => {
      const view = await mount();
      view.show(state(true));
      view.call.mockResolvedValueOnce(response);
      await view.click("Disable Email");
      expect(view.alert()).toContain("outcome of the change is unknown");
      expect(view.status()).not.toContain("confirmed");
    },
  );

  it("drops stale display and ignores late mutation completion after teardown", async () => {
    const view = await mount();
    view.show(state(true));
    const update = Promise.withResolvers<CallToolResult>();
    view.call.mockReturnValueOnce(update.promise);
    await view.click("Disable Email");
    const teardown = view.bridge.onteardown;
    act(() => {
      teardown?.({}, {} as Parameters<NonNullable<typeof teardown>>[1]);
    });
    expect(view.call.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    view.show(state(true));
    await act(async () =>
      update.resolve(result({ channel: "email", enabled: false })),
    );
    expect(view.alert()).toContain("outcome of the change is unknown");
    expect(view.button("Read current preferences")?.disabled).toBe(true);
    expect(view.text()).not.toContain("Email —");
  });

  it("keeps bridge failures and unexpected account data out of the view", async () => {
    const offline = await mount(
      "en",
      vi.fn().mockRejectedValue(new Error("private diagnostic")),
    );
    expect(offline.status()).toBe(
      "L’opération est temporairement indisponible.",
    );
    expect(offline.button("Afficher le résumé du compte")?.disabled).toBe(true);
    const view = await mount();
    view.show(
      result({
        identifier: "alice",
        email: "private@example.test",
        creationDate: "2025-01-04",
      }),
    );
    expect(view.status()).toBe("The operation is temporarily unavailable.");
    expect(view.text()).not.toContain("private@example.test");
    view.call.mockRejectedValueOnce(new Error("private diagnostic"));
    await view.click("Show account summary");
    expect(view.text()).not.toContain("private diagnostic");
  });
});
