import assert from "node:assert/strict";

import type {
  Browser,
  BrowserContext,
  CDPSession,
  Page,
} from "@playwright/test";

import type { FixtureName } from "./fixtures/catalogue.ts";
import {
  answers,
  at,
  draftMark,
  factMark,
  fixture,
} from "./fixtures/catalogue.ts";
import { collectTraffic, installObservers } from "./observers.ts";
const marks = [draftMark, factMark];
async function observeEntry(context: BrowserContext, page: Page) {
  const c = await context.newCDPSession(page);
  await c.send("Debugger.enable");
  const handle = await c.send("Runtime.evaluate", {
    expression: "import('/assets/routing.js').then(m=>m.assessRouting)",
    awaitPromise: true,
  });
  assert.ok(
    handle.result.objectId,
    "Cannot observe the exported assessment function",
  );
  const bp = await c.send("Debugger.setBreakpointOnFunctionCall", {
    objectId: handle.result.objectId,
  });
  const calls: unknown[] = [];
  let interfere = false,
    failure: unknown;
  const capture = async (event: {
    hitBreakpoints?: string[];
    callFrames: { callFrameId: string }[];
  }) => {
    try {
      assert.ok(event.hitBreakpoints?.includes(bp.breakpointId));
      const id = event.callFrames[0]?.callFrameId;
      assert.ok(id);
      const r = await c.send("Debugger.evaluateOnCallFrame", {
        callFrameId: id,
        expression: "Array.from(arguments)",
        returnByValue: true,
      });
      assert.ok(!r.exceptionDetails);
      calls.push(r.result.value);
      if (interfere) {
        interfere = false;
        await c.send("Debugger.evaluateOnCallFrame", {
          callFrameId: id,
          expression:
            "(()=>{const e=document.querySelector('#original'),v=e.value;e.value=v+'!';e.dispatchEvent(new Event('input',{bubbles:true}));e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));})()",
        });
      }
    } catch (e) {
      failure = e;
    } finally {
      await c.send("Debugger.resume").catch(() => undefined);
    }
  };
  c.on("Debugger.paused", (e) => {
    void capture(e);
  });
  return {
    calls,
    interrupt: () => {
      interfere = true;
    },
    check: () => {
      if (failure) {
        throw failure;
      }
    },
    close: () => c.detach(),
  };
}
async function paste(
  context: BrowserContext,
  p: Page,
  origin: string,
  value: string,
) {
  const helper = await context.newPage();
  try {
    await helper.goto(origin + "/clipboard-seed");
    await helper.bringToFront();
    await helper.evaluate((v) => navigator.clipboard.writeText(v), value);
    await p.bringToFront();
    const editor = p.getByLabel("Your original request");
    await editor.focus();
    await p.keyboard.press("Control+a");
    await p.keyboard.press("Control+v");
    const actual = await editor.inputValue();
    assert.equal(actual, value.replaceAll("\r\n", "\n"));
    return actual;
  } finally {
    await helper.close();
  }
}
async function keyboardOffer(p: Page) {
  await p
    .getByRole("button", { name: "Show original for manual handoff" })
    .focus();
  await p.keyboard.press("Enter");
  const area = p.getByLabel("Original for manual handoff");
  assert.ok(await area.evaluate((el) => el === document.activeElement));
  await p.keyboard.press("Control+a");
  return area.evaluate((e) => {
    const a = e as HTMLTextAreaElement;
    return a.value.slice(a.selectionStart, a.selectionEnd);
  });
}
async function readyBrowser(
  browser: Browser,
  origin: string,
  name: FixtureName | "ordinary",
) {
  const c = await browser.newContext({ serviceWorkers: "block" });
  await installObservers(c, marks);
  await c.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await c.route("**/*", (route) => {
    const u = new URL(route.request().url());
    return u.origin === origin ? route.continue() : route.abort();
  });
  const p = await c.newPage(),
    traffic = await collectTraffic(p, origin, marks);
  if (name === "tie") {
    await p.clock.install({ time: new Date(at) });
  } else {
    await p.clock.setFixedTime(new Date(at));
  }
  await p.goto(origin + (name === "ordinary" ? "/" : "/fixture/" + name));
  await p.getByRole("button", { name: "Get private advice" }).waitFor();
  let armedFrom = 0;
  async function arm() {
    armedFrom = await p.evaluate(() => window.__noliaQaReceipts.length);
    traffic.arm();
  }
  async function noOutput() {
    const rows = await p.evaluate(async () => {
      await window.__noliaQaFlush();
      return window.__noliaQaReceipts;
    });
    assert.ok(
      !rows.slice(armedFrom).some((r) => r.contact),
      "Sender attempted a network action after initial assets loaded",
    );
    assert.ok(
      !rows.some(
        (r) =>
          r.marks.some(Boolean) ||
          r.target ||
          [
            "clipboard",
            "legacy-clipboard",
            "form",
            "launch",
            "observer-error",
          ].includes(r.surface),
      ),
      "Unexpected application output",
    );
    assert.ok(
      !traffic.attempts.some(
        (r) => r.marks.some(Boolean) || r.target || r.surface === "launch",
      ),
      "Browser observed sensitive output/contact",
    );
    assert.deepEqual(
      traffic.unexpected,
      [],
      "Application contacted an unstaged destination or attempted a network request during assessment",
    );
  }
  return { c, p, arm, noOutput };
}
async function details(p: Page) {
  await p.getByLabel("Named resource").fill(factMark);
  await p.getByLabel("Desk (local)", { exact: true }).check();
  await p.getByLabel("Plan (remote)", { exact: true }).check();
}
const ask = (p: Page) =>
  p.getByRole("button", { name: "Get private advice" }).click();
export async function journeys(browser: Browser, origin: string) {
  const normal = await readyBrowser(browser, origin, "ordinary");
  try {
    await normal.arm();
    await normal.p.getByLabel("Your original request").fill(draftMark);
    await ask(normal.p);
    await normal.p
      .getByText("No profiles have been admitted to this catalogue.")
      .waitFor();
    await normal.noOutput();
    console.log("PASS ordinary startup, empty catalogue, no Core contact");
  } finally {
    await normal.c.close();
  }
  const historical = await readyBrowser(browser, origin, "frozen");
  try {
    await historical.arm();
    const p = historical.p;
    await p.getByLabel("Your original request").fill(draftMark);
    await p.getByLabel("Named resource").fill(factMark);
    for (const d of ["W (remote)", "R (remote)", "F (remote)", "L (local)"]) {
      await p.getByLabel(d, { exact: true }).check();
    }
    await p.getByLabel("Intended activity").selectOption("design");
    await ask(p);
    await p
      .getByRole("heading", { name: "Equally suitable profiles" })
      .waitFor();
    await p.getByRole("button", { name: "Choose L", exact: true }).waitFor();
    await p.getByRole("button", { name: "Choose R", exact: true }).waitFor();
    await historical.noOutput();
    console.log("PASS frozen A1 tie through built composition");
  } finally {
    await historical.c.close();
  }
  for (const name of [
    "verified",
    "tie",
    "confirm",
    "unverified",
    "broken",
  ] as const) {
    const { c, p, arm, noOutput } = await readyBrowser(browser, origin, name);
    try {
      const probe = await observeEntry(c, p);
      await arm();
      await details(p);
      const draft = draftMark + "  café\r\n\tindented  \r\n\r\nfin\r\n";
      const captured = await paste(c, p, origin, draft);
      const activity = p.getByLabel("Intended activity");
      if (name === "verified") {
        await ask(p);
        await p
          .getByRole("heading", { name: "What do you want to do?" })
          .waitFor();
        await activity.selectOption("plan");
        await ask(p);
        const expected = {
          answers: answers("plan"),
          catalogue: fixture(name),
          at,
        };
        assert.deepEqual(probe.calls.at(-1), [expected]);
        for (const setting of [
          "Synthetic cloud editor",
          "fixture-beta@1",
          "medium",
          "project-planner",
        ]) {
          await p.getByText(setting, { exact: true }).waitFor();
        }
        assert.equal(await keyboardOffer(p), captured);
        const alternative = draftMark + "\n  Ω\n\nend  \n";
        const captured2 = await paste(c, p, origin, alternative);
        await ask(p);
        assert.deepEqual(probe.calls.at(-1), [expected]);
        assert.equal(await keyboardOffer(p), captured2);
        await activity.selectOption("explore");
        await ask(p);
        assert.deepEqual(probe.calls.at(-1), [
          { ...expected, answers: answers("explore") },
        ]);
        assert.equal(
          probe.calls.length,
          4,
          "Expected each assessment at the real entry",
        );
        const recommendation = p.getByRole("heading", {
          name: "Recommended profile",
        });
        const offer = p.getByRole("button", {
          name: "Show original for manual handoff",
        });
        const handoff = p.getByLabel("Original for manual handoff");
        await recommendation.waitFor();
        assert.equal(await keyboardOffer(p), captured2);
        assert.ok(await handoff.isVisible());
        const withdrawn = async () => {
          assert.equal(
            await recommendation.count(),
            0,
            "A stale recommendation survived an edit",
          );
          assert.equal(
            await offer.count(),
            0,
            "A stale handoff offer survived an edit",
          );
          assert.equal(
            await handoff.count(),
            0,
            "A stale original survived an edit",
          );
        };
        const ed = p.getByLabel("Your original request");
        await ed.focus();
        await p.keyboard.press("Control+End");
        await p.keyboard.type("!");
        assert.equal(await ed.inputValue(), captured2 + "!");
        await withdrawn();
        await p.keyboard.press("Control+z");
        assert.equal(await ed.inputValue(), captured2);
        await withdrawn();
        probe.interrupt();
        await ask(p);
        assert.equal(
          await p.getByRole("heading", { name: "Recommended profile" }).count(),
          0,
          "Superseded assessment rendered",
        );
        await ask(p);
        await p.clock.setFixedTime(new Date(at + 60000));
        await p
          .getByRole("button", { name: "Show original for manual handoff" })
          .click();
        assert.equal(
          await p.getByLabel("Original for manual handoff").count(),
          0,
        );
        await p
          .getByText("Advice expired or evidence changed. Assess again.")
          .waitFor();
      } else if (name === "tie") {
        await activity.selectOption("explore");
        await ask(p);
        await p
          .getByRole("heading", { name: "Equally suitable profiles" })
          .waitFor();
        assert.equal(
          await p
            .getByRole("button", { name: "Show original for manual handoff" })
            .count(),
          0,
        );
        const choice = p.getByRole("button", { name: "Choose Plan desk" });
        await choice.focus();
        await p.keyboard.press("Enter");
        assert.equal(await keyboardOffer(p), captured);
        // Freeze the test clock just short of expiry, then let the scheduled callback reach the deadline without a page edit or focus change.
        await ask(p);
        await p.clock.fastForward(60001);
        await p
          .getByText("Advice expired or evidence changed. Assess again.")
          .waitFor();
      } else {
        await activity.selectOption("plan");
        await ask(p);
        const title = {
          confirm: "Needs confirmation",
          unverified: "No verified match",
          broken: "Assessment unavailable",
        }[name];
        await p.getByRole("heading", { name: title }).waitFor();
        assert.equal(
          await p.getByLabel("Original for manual handoff").count(),
          0,
        );
      }
      probe.check();
      await noOutput();
      await probe.close();
      console.log("PASS candidate journey " + name);
    } finally {
      await c.close();
    }
  }
}
export async function verifySandbox(c: CDPSession, p: Page) {
  const command = await c.send("Browser.getBrowserCommandLine");
  assert.ok(
    !command.arguments.some((a) =>
      [
        "--no-sandbox",
        "--disable-seccomp-filter-sandbox",
        "--single-process",
      ].includes(a),
    ),
    "Browser launched without the expected sandbox",
  );
  await p.goto("chrome://sandbox");
  const rows = await p.locator("tr").allInnerTexts();
  const yes = (name: RegExp) =>
    rows.some((row) => name.test(row) && /\bYes\b/i.test(row));
  assert.ok(
    yes(/seccomp-bpf sandbox\s+yes/i) &&
      (yes(/pid namespaces|namespace sandbox|suid sandbox/i) ||
        rows.some((row) =>
          /layer 1 sandbox\s+(?:namespace|suid)\b/i.test(row),
        )),
    "Active Chromium sandbox not demonstrated",
  );
}
