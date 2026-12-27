// @vitest-environment jsdom
import {
  blankDefinition,
  change,
  type Definition,
  newDraft,
  type PersonalProfile,
  snapshotRecord,
} from "@nolia/agent-profiles";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import i18n from "#app/i18n";

import { CatalogueHandoff } from "../profile-presentation/personal";
import MyProfiles from "./MyProfiles";
const id = "00000000-0000-4000-8000-000000000033",
  now = new Date().toISOString();
async function exercise(
  fn: (tools: {
    host: HTMLDivElement;
    press: (name: string, n?: number) => Promise<void>;
    open: ReturnType<typeof vi.fn>;
    changed: ReturnType<typeof vi.fn>;
    retire: ReturnType<typeof vi.fn>;
    handoff: CatalogueHandoff;
    set: (label: string, value: string) => Promise<void>;
  }) => Promise<void>,
  handler: (path: string, init: RequestInit) => Response | Promise<Response>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => handler(path, init)),
  );
  await i18n.changeLanguage("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    open = vi.fn(),
    changed = vi.fn(),
    retire = vi.fn(),
    handoff = new CatalogueHandoff();
  const press = async (name: string, n = 0) => {
    const b = Array.from(host.querySelectorAll("button")).filter(
      (v) => v.textContent === name,
    )[n];
    if (!b) {
      throw Error("Missing " + name);
    }
    await act(async () => b.click());
  };
  async function set(label: string, value: string) {
    const el = Array.from(host.querySelectorAll("label"))
      .find((e) => e.firstChild?.textContent === label)
      ?.querySelector("input,textarea,select") as
      HTMLInputElement | HTMLSelectElement | undefined;
    if (!el) {
      throw Error("Missing " + label);
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(el),
        "value",
      )?.set?.call(el, value);
      el.dispatchEvent(
        new Event(el instanceof HTMLSelectElement ? "change" : "input", {
          bubbles: true,
        }),
      );
    });
  }
  try {
    await act(async () =>
      root.render(
        <MyProfiles
          owner="A"
          sessionKey="view-1"
          sessionView="session-A"
          retire={retire}
          handoff={handoff}
          open={open}
          materialChange={changed}
        />,
      ),
    );
    await fn({ host, press, set, open, changed, retire, handoff });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}
const ok = (data: unknown) => Response.json({ data });
describe("private management controls", () => {
  it("copies a protected starter, persists a declaration, activates/archives/restores it and loads only eligible profiles", async () => {
    let p: PersonalProfile | null = null;
    const requests: string[] = [];
    await exercise(
      async ({ host, press, set, open, changed }) => {
        expect(host.querySelectorAll("article")).toHaveLength(4);
        await press("Copy as draft");
        await set("Profile name", "Fifth");
        await set("Declared activity", "design");
        await set("Persona name", "Architect");
        await press("Save");
        expect(host.textContent).toContain("Fifth");
        await press("Activate");
        await press("Use my catalogue in the router");
        expect(open.mock.calls[0]?.[0].profiles[0]).toMatchObject({
          name: "Fifth",
          persona: "Architect",
          activity: "design",
        });
        await press("Edit");
        await set("Profile name", "Renamed");
        await press("Save");
        expect(changed).toHaveBeenCalledTimes(1);
        await press("Archive");
        await press("Restore as draft");
        expect(host.textContent).toContain("Renamed");
        await press("Use my catalogue in the router");
        expect(open.mock.calls[1]?.[0].profiles).toEqual([]);
        expect(
          requests.filter((u) => u.includes("active-catalogue")),
        ).toHaveLength(2);
      },
      (path, init) => {
        requests.push(path);
        const body = init.body ? JSON.parse(String(init.body)) : {};
        if (init.method === "GET" && path.endsWith("active-catalogue")) {
          const ps = p?.state === "active" ? [snapshotRecord(p)] : [];
          return ok({ owner: "A", count: ps.length, profiles: ps });
        }
        if (init.method === "GET") {
          return ok(p ? [p] : []);
        }
        if (path.endsWith("agent-profiles")) {
          p = newDraft(id, body as Definition, now);
        } else if (p) {
          const kind = path.slice(path.lastIndexOf("/") + 1);
          if (init.method === "PUT") {
            p = change(
              p,
              body.expectedVersion,
              { kind: "save", definition: body.definition },
              now,
            );
          } else if (
            kind === "archive" ||
            kind === "restore" ||
            kind === "activate"
          ) {
            p = change(p, body.expectedVersion, { kind }, now);
          }
        }
        return ok(p);
      },
    );
  });
  it("does not navigate on a failed or partial catalogue, and offers deliberate starters-only recovery", async () => {
    let attempt = 0;
    await exercise(
      async ({ host, press, open }) => {
        await press("Use my catalogue in the router");
        expect(host.querySelector('[role="alert"]')).not.toBeNull();
        expect(open).not.toHaveBeenCalled();
        await press("Use my catalogue in the router");
        expect(open).not.toHaveBeenCalled();
        await press("Open with the four common starters only");
        expect(open).toHaveBeenCalledWith(null);
      },
      (path) => {
        if (!path.endsWith("active-catalogue")) {
          return ok([]);
        }
        if (++attempt === 1) {
          return Response.json(
            { error: { code: "unavailable" } },
            { status: 503 },
          );
        }
        return ok({ owner: "A", count: 1, profiles: [] });
      },
    );
  });
  it("binds every request to the session that opened the form and retires it only on a real refusal", async () => {
    const draft = newDraft(
      id,
      { ...blankDefinition(), name: "Private A row" },
      now,
    );
    let response: "offline" | "changed" = "offline";
    await exercise(
      async ({ host, press, set, retire }) => {
        await press("New blank draft");
        await set("Profile name", "Unsaved A");
        await press("Save");
        expect(host.querySelector("form")).not.toBeNull();
        expect(host.textContent).toContain("Private A row");
        expect(retire).not.toHaveBeenCalled();
        response = "changed";
        await press("Save");
        expect(retire).toHaveBeenCalledExactlyOnceWith("A", "session-A");
        expect(host.querySelector("form")).toBeNull();
        expect(host.textContent).not.toContain("Private A row");
      },
      (_path, init) => {
        expect(new Headers(init.headers).get("x-nolia-session-view")).toBe(
          "session-A",
        );
        if (init.method === "GET") {
          return ok([draft]);
        }
        if (response === "offline") {
          throw new TypeError("offline");
        }
        return Response.json(
          { error: { code: "agent-profiles.session-changed" } },
          { status: 412 },
        );
      },
    );
  });
  it("does not revive a catalogue withdrawn during the explicit read; a fresh explicit attempt may open it", async () => {
    let finish!: (response: Response) => void,
      reads = 0;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    await exercise(
      async ({ host, press, open, handoff }) => {
        await press("Use my catalogue in the router");
        expect(reads).toBe(1);
        const valid = change(
          newDraft(
            id,
            {
              ...blankDefinition(),
              name: "Withdrawn design",
              activity: "design",
              harness: "ChatGPT Web",
              model: "GPT-6.2 Sol",
              destination: "Studio A",
              location: "remote",
              persona: "Designer",
              instructions: "Synthetic instructions",
              reasoning: { kind: "fixed", value: "Medium" },
              capabilities: ["text"],
            },
            now,
          ),
          1,
          { kind: "activate" },
          now,
        );
        handoff.notify("A", id);
        await act(async () =>
          finish(
            ok({ owner: "A", count: 1, profiles: [snapshotRecord(valid)] }),
          ),
        );
        expect(open).not.toHaveBeenCalled();
        expect(host.querySelector('[role="alert"]')).not.toBeNull();
        expect(reads).toBe(1);
        await press("Use my catalogue in the router");
        expect(reads).toBe(2);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0]?.[0].profiles).toEqual([]);
      },
      (path) => {
        if (!path.endsWith("active-catalogue")) {
          return ok([]);
        }
        return ++reads === 1
          ? pending
          : ok({ owner: "A", count: 0, profiles: [] });
      },
    );
  });
  it("preserves the form when validation fails or a version conflict prevents saving", async () => {
    let failures = 0;
    const draft = newDraft(id, blankDefinition(), now);
    await exercise(
      async ({ press, host }) => {
        await press("Edit");
        await press("Save");
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(
          "Profile name",
        );
        expect(host.querySelector("form")).not.toBeNull();
        await press("Save");
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(
          "Reload",
        );
        expect(host.querySelector("form")).not.toBeNull();
        await press("Cancel");
        expect(host.querySelector("form")).toBeNull();
      },
      (_path, init) =>
        init.method === "GET"
          ? ok([draft])
          : Response.json(
              {
                error:
                  ++failures === 1
                    ? { code: "agent-profiles.invalid", fields: ["name"] }
                    : { code: "agent-profiles.conflict" },
              },
              { status: failures === 1 ? 400 : 409 },
            ),
    );
  });
});
