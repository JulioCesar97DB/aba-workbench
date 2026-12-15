import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serializeCaseFile, type CaseData } from "../src/main/case-file.ts";
import { approveVersion, saveOwnText } from "../src/main/case-sections.ts";
import { defaultCasesFolder, expect, firstScreen, goTo, test } from "./app.ts";
import { PLAN_CASE, planCaseData } from "./plan-fixture.ts";

/*
 * "Exportar a PDF" (owner's decisions of 2026-12-15): the panel in Revisión y copia and in the case's summary, the
 * PDF saved in the case folder's Exportaciones with the marks highlighted or removed, and "Show in folder" (the
 * system's Finder or Explorer is replaced: no window opens). Invented case only (plan-fixture.ts, Tomás V.), with
 * his plan accepted and three sections written. Nothing is sent anywhere.
 *
 * With ABA_EXPORT_SHOTS naming a folder, the panel's screenshot and both PDFs are copied there for review.
 */

const T = "2026-11-28T09:00:00.000Z";
const shots = process.env.ABA_EXPORT_SHOTS;

function exportCase(): CaseData {
  let data = planCaseData();
  // His plan accepted, as she would after reviewing it.
  const parts = (data.caseMap as { parts: Record<string, { versions: Array<{ content: { items: Array<Record<string, unknown>> } }> }> }).parts;
  for (const part of Object.values(parts)) for (const version of part.versions) for (const item of version.content.items) if (item.decision === "proposed") Object.assign(item, { decision: "accepted", decidedAt: T });
  const write = (id: Parameters<typeof saveOwnText>[1], text: string, approve: boolean) => {
    const saved = saveOwnText(data, id, text, null, T);
    if (!saved) throw new Error("not saved");
    data = approve ? (approveVersion(saved.data, id, saved.version, T) ?? saved.data) : saved.data;
  };
  write(
    "background-information",
    "Tomás V. (invented) is a 6-year-old boy who lives with his mother and his younger sister. He attends first grade in a general education classroom with pull-out speech therapy twice a week.\n\nHis mother reports that he enjoys trains, puzzles and swinging at the park.",
    true,
  );
  write(
    "medical-necessity",
    "Tomás meets medical necessity for ABA services: his non-compliance and physical aggression interfere with learning at school and safety at home. [REVIEW: the documents do not give the hours per week; the AI proposed 20] He was diagnosed with autism spectrum disorder on [MISSING: date of diagnosis]. [CHECK: confirm the payer's criteria]",
    false,
  );
  write("risk-assessment", "Physical aggression toward younger peers poses a moderate risk of injury. No self-injury was reported.", false);
  return data;
}

test("export to PDF: the panel, the PDF in Exportaciones with or without marks, and Show in folder", async ({ launch, home }) => {
  const caseFolder = path.join(defaultCasesFolder(home), PLAN_CASE.label);
  mkdirSync(caseFolder, { recursive: true });
  writeFileSync(path.join(caseFolder, "aba-case.json"), serializeCaseFile(exportCase()));
  const app = await launch();
  const page = await firstScreen(app);
  // "Show in folder" would open Finder or Explorer: it is recorded instead.
  await app.evaluate(({ shell }) => {
    (globalThis as unknown as { shown: string[] }).shown = [];
    shell.showItemInFolder = (file: string) => void (globalThis as unknown as { shown: string[] }).shown.push(file);
  });

  // The case's summary has the button too.
  await goTo(page, `/cases/${PLAN_CASE.id}`);
  await expect(page.getByTestId("export-pdf")).toBeVisible();

  await goTo(page, `/cases/${PLAN_CASE.id}/review`);
  await page.getByTestId("export-pdf").click();
  const panel = page.getByTestId("export-panel");
  await expect(panel.getByTestId("export-contents").locator("li")).toHaveCount(22);
  const statusOf = (number: number) => panel.getByTestId("export-contents").locator("li").nth(number - 1);
  await expect(statusOf(3)).toHaveAttribute("data-status", "approved");
  await expect(statusOf(4)).toHaveAttribute("data-status", "written");
  await expect(statusOf(6)).toHaveAttribute("data-status", "not-written");
  await expect(statusOf(1)).toHaveAttribute("data-status", "template");
  await expect(statusOf(11)).toHaveAttribute("data-status", "written");
  await expect(panel.getByTestId("export-marks").locator("[data-mark='review']")).toHaveAttribute("data-count", "1");
  await expect(panel.getByTestId("export-marks").locator("[data-mark='missing']")).not.toHaveAttribute("data-count", "0");
  const toggle = panel.getByTestId("export-marks-toggle");
  await expect(toggle).toBeChecked();
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.getByRole("dialog").screenshot({ path: path.join(shots, "export-panel.png") });
  }

  // Saved with the marks.
  await panel.getByTestId("export-save").click();
  await expect(panel.getByTestId("export-saved")).toBeVisible({ timeout: 30_000 });
  const first = await panel.getByTestId("export-file-name").textContent();
  expect(first).toMatch(/^Tomás V\. \(invented\) - Assessment - \d{4}-\d{2}-\d{2}\.pdf$/u);
  const exports = path.join(caseFolder, "Exportaciones");
  const firstFile = path.join(exports, first ?? "");
  expect(readFileSync(firstFile).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  if (shots) await page.getByRole("dialog").screenshot({ path: path.join(shots, "export-panel-saved.png") });

  await panel.getByTestId("export-show").click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { shown: string[] }).shown)).toEqual([firstFile]);

  // Saved clean: a second file, never over the first.
  // As the user does: a click on the switch's label (the checkbox itself is visually hidden).
  await panel.locator(`label[for="${await toggle.getAttribute("id")}"]`).click();
  await expect(toggle).not.toBeChecked();
  await panel.getByTestId("export-save").click();
  await expect(panel.getByTestId("export-file-name")).toHaveText(/ 2\.pdf$/u, { timeout: 30_000 });
  expect(readdirSync(exports)).toHaveLength(2);
  // Nothing but the data file and the export folder in the case's folder: the PDF never became a source.
  expect(readdirSync(caseFolder).sort()).toEqual(["Exportaciones", "aba-case.json"]);
  expect(JSON.parse(readFileSync(path.join(caseFolder, "aba-case.json"), "utf8")).sources).toEqual([]);

  if (shots) for (const name of readdirSync(exports)) if (existsSync(path.join(exports, name))) copyFileSync(path.join(exports, name), path.join(shots, name.endsWith(" 2.pdf") ? "sample-clean.pdf" : "sample-marks.pdf"));
});
