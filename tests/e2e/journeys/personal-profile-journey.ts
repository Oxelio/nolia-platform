import { expect, type Page, type Request } from "@playwright/test";

import type { Checkpoint } from "../checkpoints.ts";
const marker = "Un changement synthétique.\nDeuxième ligne inchangée.";
const btn = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
/** Exercises the delivered Web surfaces. No provider, real profile text or account secrets. */
export async function personalProfileJourney(
  page: Page,
  progress?: (phase: Checkpoint) => void,
) {
  progress?.("personal-catalogue-open");
  await page.goto("/ai/profiles");
  await btn(page, "Copy as draft").first().click();
  await page.getByLabel("Profile name", { exact: true }).fill("Design fixture");
  await page.getByLabel("Declared activity").selectOption("design");
  await page.getByLabel("Named destination").fill("Review desk");
  await page
    .getByLabel("Persona name", { exact: true })
    .fill("Custom architect");
  await page
    .getByLabel("Reusable instructions")
    .fill("PRIVATE-SYNTHETIC-DEFINITION");
  progress?.("personal-catalogue-save");
  await btn(page, "Save").click();
  await btn(page, "Activate").click();
  await expect(
    page
      .getByRole("heading", { name: "My active profiles" })
      .locator("..")
      .getByText("Design fixture", { exact: true }),
  ).toBeVisible();
  progress?.("personal-catalogue-load");
  await btn(page, "Use my catalogue in the router").click();
  await expect(page).toHaveURL(/\/ai\/router$/u);
  await expect(
    page.getByText("4 common starters + 1 personal", { exact: false }),
  ).toBeVisible();
  const privateRequests: string[] = [];
  let markerSent = false;
  const monitor = (r: Request) => {
    const u = new URL(r.url());
    if (
      r.url().includes("PRIVATE-SYNTHETIC") ||
      r.postData()?.includes(marker.split("\n")[0] ?? marker)
    ) {
      markerSent = true;
    }
    if (
      u.pathname.includes("agent-profiles") ||
      u.pathname.includes("managed-analysis")
    ) {
      privateRequests.push(u.pathname);
    }
  };
  page.on("request", monitor);
  try {
    await page.locator("#routing-editor").fill(marker);
    progress?.("personal-private-intent");
    // Open the same disclosure the user opens, instead of interacting with hidden controls.
    await page.locator("summary").filter({ hasText: "Task details" }).click();
    await page.locator("#routing-intent").selectOption("design");
    await page.getByLabel("Review desk", { exact: true }).check();
    await btn(page, "Assess this request").click();
    const original = btn(page, "Show original for manual handoff");
    await expect(original).toHaveCount(0);
    const observer = page.getByRole("group", {
      name: "Observations: Design fixture (personal · ChatGPT Web) · Destination: Review desk (Remote) · ChatGPT Web · GPT-6.2 Sol · Variant: Not specified · Reasoning: Medium · Persona: Custom architect",
      exact: true,
    });
    progress?.("personal-private-observations");
    const answers = observer.getByRole("combobox");
    await answers.nth(0).selectOption("current");
    for (let i = 1; i <= 5; i++) {
      await answers.nth(i).selectOption("confirmed");
    }
    await expect(
      page.getByText("Custom architect", { exact: true }).first(),
    ).toBeVisible();
    await original.click();
    await expect(page.locator("#routing-original")).toHaveValue(marker);
    await btn(page, "Use my profiles").click();
    await btn(page, "Stay").click();
    await expect(page.locator("#routing-original")).toHaveValue(marker);
    expect(privateRequests).toEqual([]);
    expect(markerSent).toBe(false);
  } finally {
    page.off("request", monitor);
  }
  await btn(page, "Use my profiles").click();
  await btn(page, "Discard and leave").click();
  await expect(page).toHaveURL(/\/ai\/profiles$/u);
  progress?.("personal-catalogue-archive");
  await btn(page, "Archive").click();
  await btn(page, "Use my catalogue in the router").click();
  await expect(
    page.getByText("4 common starters + 0 personal", { exact: false }),
  ).toBeVisible();
  await expect(page.locator("#routing-editor")).toHaveValue("");
}
