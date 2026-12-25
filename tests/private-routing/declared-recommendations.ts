import assert from "node:assert/strict";

import {
  type Browser,
  expect,
  type Page,
  type Request,
} from "@playwright/test";

import { controls } from "./controls.ts";
import { installObservers } from "./observers.ts";

const markers = ["FICTIVE-359", "FACT-359"];
const shellReads = ["/v1/iam/me", "/v1/notifications/unread-count"];

/** Independent sink-positive controls in separate contexts; never contact an executing profile. */
export async function witnessDeclaredCatalogue(
  browser: Browser,
  origin: string,
  session: string,
) {
  await controls(browser, origin, markers);
  const context = await browser.newContext({
    locale: "en-US",
    serviceWorkers: "block",
  });
  try {
    let next = 0;
    const denials: string[] = [];
    await context.exposeBinding("__qaBeginFetch", () => ++next);
    await context.exposeBinding("__qaFinishFetch", () => undefined);
    await context.exposeBinding("__qaObservation", () => undefined);
    await context.exposeBinding(
      "__qaAuthorize",
      (
        _source,
        _ticket: number,
        s: { slot: string; shape: boolean; marked: boolean },
      ) => {
        const allowed = shellReads.includes(s.slot) && s.shape && !s.marked;
        if (!allowed) {
          denials.push("unexpected sender");
        }
        return allowed;
      },
    );
    await installObservers(context, markers);
    await context.addCookies([
      {
        url: origin,
        name: "sid",
        value: session,
        secure: true,
        httpOnly: true,
      },
    ]);
    const page = await context.newPage();
    const loaded = await page.goto(origin + "/ai/router");
    expect(loaded?.status()).toBe(200);
    expect(await loaded?.securityDetails()).toBeTruthy();
    await expect(page.locator("#routing-editor")).toBeVisible();
    const arbitraryNullIsObserved = await page.evaluate(async () => {
      const channel = new MessageChannel();
      channel.port2.postMessage(null);
      channel.port1.close();
      channel.port2.close();
      await window.__noliaQaFlush();
      const seen = window.__noliaQaReceipts.some(
        (r) => r.surface === "port-message" && !r.schedulerTick,
      );
      window.__noliaQaReceipts.length = 0;
      return seen;
    });
    assert.equal(arbitraryNullIsObserved, true);
    await verifyDeclaredRecommendations(page);
    const unexpected = await page.evaluate(async () => {
      await window.__noliaQaFlush();
      return window.__noliaQaReceipts
        .filter(
          (r) =>
            r.marks.some(Boolean) ||
            (!r.schedulerTick &&
              !(r.surface === "fetch" && r.target === "shell")),
        )
        .map((r) => r.surface);
    });
    assert.deepEqual(denials, []);
    assert.deepEqual(
      unexpected,
      [],
      "Private journey touched an unexpected surface",
    );
  } finally {
    await context.close();
  }
}

/** Run on the ordinary signed-in built Web, with managed analysis disabled. No provider fixture is needed. */
export async function verifyDeclaredRecommendations(page: Page) {
  const marker = "FICTIVE-359";
  const original =
    "  Nous perdons nos décisions de réunion.\r\nUn journal partagé pourrait-il nous aider ? " +
    marker +
    "  ";
  const editor = page.locator("#routing-editor");
  await expect(editor).toBeVisible();
  await expect(page.locator("#routing-brief")).toHaveCount(0);
  const transfers: string[] = [];
  const origin = new URL(page.url()).origin;
  const observe = (request: Request) => {
    const url = new URL(request.url());
    const ordinary =
      url.origin === origin &&
      request.method() === "GET" &&
      !url.search &&
      shellReads.includes(url.pathname);
    if (!ordinary || request.url().includes(marker)) {
      transfers.push(request.resourceType());
    }
  };
  page.on("request", observe);
  try {
    await editor.fill(original);
    const exact = original.replaceAll("\r\n", "\n");
    await expect(editor).toHaveValue(exact);
    const assess = page.getByRole("button", { name: "Assess this request" });
    await assess.click();
    await expect(page.getByText("Where may the original go?")).toBeVisible();
    await page.locator("#routing-intent").selectOption("explore");
    await page.locator("#routing-purpose").fill("Private advice FACT-359");
    const local = page.getByLabel("Ollama (local)", { exact: true });
    const cloud = page.getByLabel("ChatGPT Web", { exact: true });
    await local.check();
    await assess.click();
    await expect(page.locator("article")).toHaveCount(1);
    await expect(page.locator("article")).toContainText("Qwen3 Abliterated 8B");
    const offer = page.getByRole("button", {
      name: "Show original for manual handoff",
    });
    await expect(offer).toHaveCount(0);
    const attest = async (label: string) => {
      const area = page.getByRole("group", {
        name: "Observations: " + label,
        exact: true,
      });
      await area
        .getByLabel("Identified environment for this request")
        .selectOption("current");
      for (const select of (await area.getByRole("combobox").all()).slice(1)) {
        await select.selectOption("confirmed");
      }
    };
    await attest("Ollama");
    await offer.click();
    await expect(page.locator("#routing-original")).toHaveValue(exact);
    await cloud.check();
    await expect(page.locator("#routing-original")).toHaveCount(0);
    await assess.click();
    await expect(page.locator("article")).toHaveCount(2);
    await attest("ChatGPT Web");
    await expect(page.locator("article")).toHaveCount(1);
    await expect(page.locator("article")).toContainText("GPT-6.2 Sol");
    await attest("Ollama");
    await expect(page.getByText("Equally suitable profiles")).toBeVisible();
    await expect(offer).toHaveCount(0);
    await page
      .getByRole("button", { name: "Choose Ollama", exact: true })
      .click();
    await offer.click();
    await expect(page.locator("#routing-original")).toHaveValue(exact);
    await editor.fill(exact + "!");
    await editor.fill(exact);
    await assess.click();
    await expect(offer).toHaveCount(0);
    await expect(
      page
        .getByRole("group", { name: "Observations: Ollama", exact: true })
        .getByLabel("Identified environment for this request"),
    ).toHaveValue("");
    assert.deepEqual(
      transfers,
      [],
      "Unexpected browser request during private assessment",
    );
  } finally {
    page.off("request", observe);
  }
}
