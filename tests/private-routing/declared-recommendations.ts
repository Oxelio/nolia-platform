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
  for (const language of ["en", "fr"] as const) {
    await witnessLanguage(browser, origin, session, language);
  }
}

async function witnessLanguage(
  browser: Browser,
  origin: string,
  session: string,
  language: Language,
) {
  const context = await browser.newContext({
    locale: language === "en" ? "en-US" : "fr-FR",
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
    await verifyDeclaredRecommendations(page, language);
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

type Language = "en" | "fr";
const words = {
  en: {
    assess: "Assess this request",
    destination: "Where may the original go?",
    analyst: "Idea Analyst",
    planner: "Project Planner",
    observations: "Observations: ",
    context: "Identified environment for this request",
    offer: "Show original for manual handoff",
    choose: "Choose ",
    unmet: "Trade-off: Role fit not met.",
    question: "What do you want to do?",
    explore:
      "  We keep losing decisions.\r\nWould a shared journal help? FICTIVE-359  ",
    plan: "  We agreed to pilot a journal.\n\nPlan its first three steps. FICTIVE-359  ",
  },
  fr: {
    assess: "Évaluer la demande",
    destination: "Où l’original peut-il être transféré ?",
    analyst: "Analyste d’idées",
    planner: "Planificateur de projet",
    observations: "Observations : ",
    context: "Contexte identifié pour cette demande",
    offer: "Afficher l’original pour un transfert manuel",
    choose: "Choisir ",
    unmet: "Compromis : Adéquation du rôle non satisfait.",
    question: "Quelle activité souhaitez-vous accomplir ?",
    explore:
      "  Nous perdons nos décisions.\r\nUn journal partagé pourrait-il nous aider ? FICTIVE-359  ",
    plan: "  Nous avons décidé de tester un journal.\n\nPlanifie ses trois premières étapes. FICTIVE-359  ",
  },
} as const;

function controlsFor(page: Page, language: Language) {
  const ui = words[language];
  const editor = page.locator("#routing-editor");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const form = (label: string) =>
    page.getByRole("group", { name: ui.observations + label, exact: true });
  const attest = async (label: string) => {
    const group = form(label);
    await group.getByLabel(ui.context).selectOption("current");
    for (const select of (await group.getByRole("combobox").all()).slice(1)) {
      await select.selectOption("confirmed");
    }
  };
  return {
    ui,
    editor,
    form,
    attest,
    button,
    assess: button(ui.assess),
    offer: button(ui.offer),
    original: page.locator("#routing-original"),
    articles: page.locator("article"),
    local: page.getByLabel("Ollama (local)", { exact: true }),
    cloud: page.getByLabel("ChatGPT Web", { exact: true }),
    cloudAnalyst: ui.analyst + " · ChatGPT Web",
    localAnalyst: ui.analyst + " · Ollama",
    cloudPlanner: ui.planner + " · ChatGPT Web",
    localPlanner: ui.planner + " · Ollama",
  };
}

async function verifyExploration(
  page: Page,
  c: ReturnType<typeof controlsFor>,
) {
  const exact = c.ui.explore.replaceAll("\r\n", "\n");
  await c.editor.fill(c.ui.explore);
  await expect(c.editor).toHaveValue(exact);
  await c.assess.click();
  await expect(page.getByText(c.ui.destination, { exact: true })).toBeVisible();
  await page.locator("#routing-intent").selectOption("explore");
  await page.locator("#routing-purpose").fill("FACT-359");
  await c.local.check();
  await c.assess.click();
  await expect(c.articles).toHaveCount(2);
  await expect(
    c.articles.filter({ hasText: "Qwen3 Abliterated 8B" }),
  ).toHaveCount(2);
  await expect(c.offer).toHaveCount(0);
  await c.attest(c.localAnalyst);
  await c.offer.click();
  await expect(c.original).toHaveValue(exact);
  await c.cloud.check();
  await expect(c.original).toHaveCount(0);
  await c.assess.click();
  await expect(c.articles).toHaveCount(4);
  const labels = [
    c.cloudAnalyst,
    c.localAnalyst,
    c.cloudPlanner,
    c.localPlanner,
  ];
  for (const label of labels) {
    await expect(c.form(label)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: label, exact: true }),
    ).toBeVisible();
  }
  for (const label of labels) {
    await c.attest(label);
  }
  await expect(c.articles).toHaveCount(2);
  await expect(c.button(c.ui.choose + c.cloudAnalyst)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(c.button(c.ui.choose + c.localAnalyst)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(c.offer).toHaveCount(0);
  await c.button(c.ui.choose + c.localAnalyst).click();
  await c.offer.click();
  await expect(c.original).toHaveValue(exact);
}

async function verifyPlanning(page: Page, c: ReturnType<typeof controlsFor>) {
  await c.editor.fill(c.ui.plan);
  await expect(c.original).toHaveCount(0);
  await page.locator("#routing-intent").selectOption("plan");
  await c.assess.click();
  for (const label of [
    c.cloudAnalyst,
    c.localAnalyst,
    c.cloudPlanner,
    c.localPlanner,
  ]) {
    await expect(c.form(label).getByLabel(c.ui.context)).toHaveValue("");
  }
  // Existing access for the Analyst in this request does not verify its Planner sibling.
  await c.attest(c.localAnalyst);
  await expect(c.articles).toHaveCount(1);
  await expect(c.articles).toContainText(c.ui.unmet);
  await expect(c.form(c.localPlanner).getByLabel(c.ui.context)).toHaveValue("");
  await c.attest(c.cloudAnalyst);
  await c.attest(c.cloudPlanner);
  await c.attest(c.localPlanner);
  await expect(c.articles).toHaveCount(2);
  await expect(c.button(c.ui.choose + c.cloudPlanner)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(c.button(c.ui.choose + c.localPlanner)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(c.offer).toHaveCount(0);
  await c.button(c.ui.choose + c.cloudPlanner).click();
  await c.offer.click();
  await expect(c.original).toHaveValue(c.ui.plan);
  await c.editor.fill(c.ui.plan + "!");
  await c.editor.fill(c.ui.plan);
  await c.assess.click();
  await expect(c.offer).toHaveCount(0);
  await expect(c.form(c.cloudPlanner).getByLabel(c.ui.context)).toHaveValue("");

  // Cloud only. An absent intent is relevant only when both roles are eligible.
  await c.local.uncheck();
  await page.locator("#routing-intent").selectOption("");
  await c.assess.click();
  await expect(c.articles).toHaveCount(2);
  await c.attest(c.cloudPlanner);
  await expect(c.offer).toBeVisible();
  await c.attest(c.cloudAnalyst);
  await expect(page.getByText(c.ui.question, { exact: true })).toBeVisible();
  await expect(c.offer).toHaveCount(0);
}

/** Ordinary, authenticated, built Web: the optional interpreter is off; private questionnaire answers drive assessment. */
async function verifyDeclaredRecommendations(page: Page, language: Language) {
  const c = controlsFor(page, language);
  await expect(c.editor).toBeVisible();
  await expect(page.locator("#routing-brief")).toHaveCount(0);
  const transfers: string[] = [];
  const origin = new URL(page.url()).origin;
  const observe = (request: Request) => {
    const url = new URL(request.url());
    if (
      url.origin !== origin ||
      request.method() !== "GET" ||
      url.search ||
      !shellReads.includes(url.pathname)
    ) {
      transfers.push(request.resourceType());
    }
  };
  page.on("request", observe);
  try {
    await verifyExploration(page, c);
    await verifyPlanning(page, c);
    assert.deepEqual(
      transfers,
      [],
      "Unexpected browser request during private assessment",
    );
  } finally {
    page.off("request", observe);
  }
}
