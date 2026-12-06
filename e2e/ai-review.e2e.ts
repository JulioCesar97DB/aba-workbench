import type { AbaApi } from "../src/shared/api.ts";
import { defaultCasesFolder, draftingStubLog, expect, firstScreen, goTo, SAMPLE_CASE, seedCase, stubDrafting, test } from "./app.ts";

/*
 * "Review the whole assessment with the AI" in Review and copy (item 157, PR 5): the card in place of "Soon", the findings under the
 * section they are about, "Go there" to the paragraph, "Dismiss", and "Fix with the AI" on her own paragraph only after a confirmation
 * that quotes it. The AI is faked in the main process (stubDrafting). Invented case only.
 */

const CLAUDE_KEY = "sk-ant-api03-e2e-key-not-real-000000000000";
const HERS = "On the Vineland-3, the child obtained an Adaptive Behavior Composite of 68.\n\nHis mother reports that he pulls an adult to the refrigerator instead of asking.";

test("the AI's review: findings under their section, Go there, Dismiss, and Fix on her paragraph after a confirmation", async ({ launch, home }) => {
  seedCase(defaultCasesFolder(home));
  const app = await launch();
  await stubDrafting(app, { claudeKey: CLAUDE_KEY });
  const page = await firstScreen(app);
  expect(await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), CLAUDE_KEY)).toEqual({ outcome: "saved" });
  const saved = await page.evaluate(([id, text]) => (globalThis as unknown as { aba: AbaApi }).aba.saveSectionText(id, "medical-necessity", text, null), [SAMPLE_CASE.id, HERS] as const);
  expect(saved.outcome).toBe("saved");

  await goTo(page, `/cases/${SAMPLE_CASE.id}/review`);
  await expect(page.getByTestId("review-ai-soon")).toHaveCount(0);
  await page.getByTestId("ai-review-start").click();
  await expect(page.getByTestId("ai-review-done")).toContainText("2 things to look at, in 1 place", { timeout: 20_000 });
  const sent = (await draftingStubLog(app)).requests.filter((r) => r.url.includes("/v1/messages")).at(-1)?.body ?? "";
  expect(sent).toContain('<report-section id=\\"medical-necessity\\"');

  const row = page.locator('li[data-matrix="4"]');
  const findings = row.getByTestId("ai-finding");
  await expect(findings).toHaveCount(2);
  const contradiction = row.locator('[data-kind="contradiction"]');
  await expect(contradiction).toContainText("Paragraph 1");
  await expect(contradiction).toContainText("Your text");
  await expect(contradiction.getByTestId("ai-finding-go")).toHaveAttribute("href", new RegExp(`/cases/${SAMPLE_CASE.id}/report/medical-necessity\\?paragraph=1$`));

  // Dismiss: it leaves the list.
  await row.locator('[data-kind="missing-part"]').getByTestId("ai-finding-dismiss").click();
  await expect(findings).toHaveCount(1);

  // Fix on her paragraph: a confirmation that quotes it first; Cancel changes nothing.
  await contradiction.getByTestId("ai-finding-fix").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("You wrote paragraph 1 of Medical Necessity Criteria");
  await expect(dialog).toContainText("Adaptive Behavior Composite of 68.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await contradiction.getByTestId("ai-finding-fix").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Change it with the AI" }).click();
  await expect(contradiction.getByTestId("ai-finding-fixed")).toBeVisible({ timeout: 20_000 });
  const request = (await draftingStubLog(app)).requests.filter((r) => r.url.includes("/v1/messages")).map((r) => r.body ?? "").find((body) => body.includes("Paragraph change request"));
  expect(request).toContain("Give the Adaptive Behavior Composite as the score report does.");

  // Go there: the section opens at that paragraph.
  await contradiction.getByTestId("ai-finding-go").click();
  await expect(page.locator("#paragraph-1")).toBeFocused();
});
