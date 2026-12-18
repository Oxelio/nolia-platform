// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { it, vi } from "vitest";

import { apiErrorKey } from "#app/lib/error-feedback";
import * as services from "#services/api";

import type {
  Entry,
  Op,
  RequestPacket,
  Seed,
} from "./nolia-public-contract-wire.mjs";
import {
  changed,
  check,
  controls,
  matches,
  operations,
  raw,
  serveDriver,
  shape,
  wireBody,
  Witness,
} from "./nolia-public-contract-wire.mjs";
import { SignUpPage } from "./SignUpPage";
interface Job {
  fixture: Seed;
  captures?: Entry[];
  fault?: boolean;
}

async function submitForm(fixture: Seed) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["public-capabilities"], {
    publicRegistration: true,
    allowedLoginIdentifiers: ["email"],
  });
  client.setQueryData(["password-policy"], { minLength: 15, maxLength: 128 });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const service = vi.spyOn(services, "signUp"); // call-through, not a mock response
  try {
    await act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <SignUpPage />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    async function enter(field: HTMLInputElement | null, value: string) {
      check(field && set, "form.field");
      await act(() => {
        set.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await enter(
      host.querySelector('input[name="loginValue"], input[name="email"]'),
      fixture.email,
    );
    await enter(host.querySelector('input[name="password"]'), fixture.password);
    await enter(
      host.querySelector('input[name="passwordConfirmation"]'),
      fixture.password,
    );
    const form = host.querySelector("form");
    check(form, "form.submit");
    vi.useFakeTimers(); // the successful form schedules navigation; this pilot does not navigate
    await act(() => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    check(service.mock.calls.length === 1, "form.service-calls");
    const call = service.mock.results[0];
    check(call?.type === "return", "form.service-calls");
    return await call.value;
  } finally {
    await act(() => root.unmount());
    client.clear();
    host.remove();
    service.mockRestore();
    if (vi.isFakeTimers()) {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  }
}

async function observe(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  op: Op,
) {
  const origin = "https://pilot.invalid";
  const request = new Request(
    input instanceof Request ? input : new URL(String(input), origin),
    init,
  );
  const url = new URL(request.url);
  const path = url.pathname + url.search;
  const expected = {
    signup: ["POST", "/v1/iam/signup"],
    disabled: ["POST", "/v1/iam/signup"],
    get: ["GET", "/v1/notifications/preferences"],
    put: ["PUT", "/v1/notifications/preferences/email"],
  }[op];
  check(
    url.origin === origin &&
      request.method === expected[0] &&
      path === expected[1],
    "request.target",
  );
  check(request.credentials === "include", "request.credentials");
  // No headers except Content-Type cross apps; no fixture cookie comes from Fetch.
  const body =
    request.body === null ? null : wireBody(await request.arrayBuffer());
  return {
    op,
    method: request.method as RequestPacket["method"],
    path,
    media: request.headers.get("content-type"),
    body,
  };
}

async function once(job: Job, op: Op, change: string) {
  const discovery = job.captures === undefined;
  let calls = 0,
    served = 0;
  let sent: RequestPacket | undefined;
  let transportError: unknown;
  const json = vi.spyOn(Response.prototype, "json");
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    try {
      check(++calls === 1, "request.count");
      const outgoing = await observe(input, init, op);
      sent = outgoing;
      if (!job.captures) {
        throw discoveryStop;
      }
      const candidates = job.captures.filter((e) =>
        matches(e.request, outgoing),
      );
      const [candidate] = candidates;
      check(candidates.length === 1 && candidate, "request.match");
      const wire = changed(candidate.wire, change);
      const bytes = raw(wire.body);
      if (wire.status === 204) {
        check(bytes.length === 0, "wire.204-bytes");
      }
      served++;
      return new Response(wire.status === 204 ? null : Uint8Array.from(bytes), {
        status: wire.status,
        headers: wire.media === null ? {} : { "content-type": wire.media },
      });
    } catch (error) {
      transportError = error;
      throw error;
    }
  });
  const discoveryStop = new Error("discovery");
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let result: unknown, rejection: unknown;
  try {
    try {
      result =
        op === "get"
          ? await services.getNotificationPreferences()
          : op === "put"
            ? await services.updateNotificationPreference(
                job.fixture.channel,
                false,
              )
            : await submitForm(job.fixture);
    } catch (error) {
      rejection = error;
    }
    if (transportError && transportError !== discoveryStop) {
      throw transportError;
    }
    if (rejection instanceof Witness) {
      throw rejection;
    }
    check(calls === 1 && sent !== undefined, "request.count");
    if (discovery) {
      check(rejection === discoveryStop && served === 0, "request.discovery");
      return sent;
    }
    check(served === 1, "request.consumption");
    if (op === "disabled") {
      check(
        rejection instanceof services.ApiRequestError &&
          rejection.code === "registration.disabled",
        "signup.error-code",
      );
      check(
        apiErrorKey(rejection, "signUp") === "auth.signUpUnavailable",
        "signup.feedback",
      );
    } else {
      check(rejection === undefined, "service.rejected");
      if (op === "put") {
        check(result === undefined, "preferences.put-result", shape(result));
        check(json.mock.calls.length === 0, "preferences.put-parse");
      }
      if (op === "signup") {
        const id = (result as { userId?: unknown } | null)?.userId;
        check(
          typeof result === "object" && id === job.fixture.userId,
          "signup.userId",
          shape(id),
        );
      }
      if (op === "get") {
        check(Array.isArray(result), "preferences.list", shape(result));
        const flag = (result as { channel: string; enabled: unknown }[]).find(
          (row) => row.channel === job.fixture.channel,
        )?.enabled;
        check(flag === false, "preferences.enabled", shape(flag));
      }
    }
    return "pass";
  } finally {
    json.mockRestore();
    vi.unstubAllGlobals();
  }
}
it("discovers or consumes real Web calls", async () => {
  await serveDriver(async (job: Job) => {
    if (!job.captures) {
      const requests = [];
      for (const op of operations) {
        requests.push(await once(job, op, "original"));
      }
      return requests;
    }
    const cases = job.fault
      ? [["get", "original", "preferences.enabled"]]
      : controls;
    const rows = [];
    for (const [op, control] of cases) {
      let witness = "pass";
      let observed: string | number = "match";
      try {
        await once(job, op as Op, control);
      } catch (error) {
        if (!(error instanceof Witness)) {
          throw error;
        }
        witness = error.field;
        observed = error.observed;
      }
      rows.push({ op, control, witness, observed });
    }
    return rows;
  });
}, 60000);
