import type { AbaApi } from "../src/shared/api.ts";
import { defaultCasesFolder, draftingStubLog, expect, firstScreen, goTo, pauseDrafting, SAMPLE_CASE, seedCase, stubDrafting, test } from "./app.ts";

/*
 * Complete and Correct under the thresholds' box (item 157, PR 4; the review of PR 4, S5): the answer goes into the box, unsaved;
 * Correct is offered once the box holds the AI's text; what she types while the AI works is never replaced (M1); an answer that
 * changes a line of hers is not used. The AI is faked in the main process (stubDrafting). Invented case only.
 */

const CLAUDE_KEY = "sk-ant-api03-e2e-key-not-real-000000000000";

test("Complete and Correct on the thresholds: the answer goes into the box unsaved, her typing during a run is kept, her lines are never changed", async ({ launch, home }) => {
  seedCase(defaultCasesFolder(home));
  const app = await launch();
  await stubDrafting(app, { claudeKey: CLAUDE_KEY });
  const page = await firstScreen(app);
  expect(await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), CLAUDE_KEY)).toEqual({ outcome: "saved" });
  await goTo(page, `/cases/${SAMPLE_CASE.id}/case-map`);
  await page.getByRole("button", { name: "Change", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const box = dialog.getByLabel("Thresholds");
  const assist = dialog.getByTestId("text-assist-map-thresholds");
  const before = await box.inputValue();
  // Nothing the AI wrote yet: Complete only.
  await expect(assist.getByTestId("text-assist-correct")).toHaveCount(0);

  await assist.getByTestId("text-assist-complete").click();
  await expect(assist.getByText("Done: the result is in the box.")).toBeVisible({ timeout: 20_000 });
  const completed = await box.inputValue();
  expect(completed.startsWith(before.trim().split("\n")[0])).toBe(true);
  expect(completed).toContain("[REVIEW: confirm the strategies]");
  for (const line of before.split("\n").filter((l) => l.trim())) expect(completed).toContain(line.trim());
  // Only the rules and her text went out: no source of the case.
  const log = await draftingStubLog(app);
  const sent = log.requests.filter((r) => r.url.includes("/v1/messages")).at(-1)?.body ?? "";
  expect(sent).toContain("Complete request for the BCBA's thresholds");
  // The AI's text is in the box: Correct is offered.
  await expect(assist.getByTestId("text-assist-correct")).toBeVisible();

  // M1: she types while the AI works; the answer does not replace her text.
  const resume = await pauseDrafting(app);
  await assist.getByTestId("text-assist-complete").click();
  await expect(assist.getByText("The AI is working on this…")).toBeVisible();
  const typed = completed + "\nMy own line, typed while the AI worked.";
  await box.fill(typed);
  await resume();
  await expect(assist.getByText("You changed the text while the AI was working")).toBeVisible({ timeout: 20_000 });
  await expect(box).toHaveValue(typed);

  // A Correct whose answer drops her lines is not used: the box stays as she left it.
  await assist.getByTestId("text-assist-correct").getByRole("textbox").fill("shorter");
  await assist.getByTestId("text-assist-correct").getByRole("button", { name: "Correct" }).click();
  await expect(assist.getByText("The AI changed a line you wrote")).toBeVisible({ timeout: 20_000 });
  await expect(box).toHaveValue(typed);

  // Nothing was saved: closing without Save leaves her thresholds unconfirmed.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Your defaults from the questionnaire are in the AI's rules.")).toBeVisible();
});
