import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { makeDocx, paragraph, table } from "../tests/make-docx.ts";
import { defaultCasesFolder, expect, firstScreen, goTo, SAMPLE_CASE, seedCase, test } from "./app.ts";

/*
 * "Paste or import your table" on the case map (item 153, PR 1): her own table becomes items of a part in a second, with no
 * AI: pasted from Word (HTML), from a PDF viewer (lines), or picked among the tables of a Word document she already added.
 * The items are hers, as if typed. Screenshots when ABA_SCREENSHOTS_DIR names a folder. Every table here is invented.
 */

const shots = process.env.ABA_SCREENSHOTS_DIR;
async function screenshot(page: Page, name: string) {
  if (!shots) return;
  // Past the dialog's fade-in.
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, name + ".png") });
}

const caseFileOf = (home: string) => path.join(defaultCasesFolder(home), SAMPLE_CASE.label, "aba-case.json");
const partOf = (home: string, part: string) => {
  const map = JSON.parse(readFileSync(caseFileOf(home), "utf8")).caseMap;
  const stored = map?.parts?.[part];
  return stored ? stored.versions.find((version: { number: number }) => version.number === stored.currentVersion)?.content : undefined;
};

/** Pastes as the system clipboard would: its HTML and its plain text, in one paste event. */
async function paste(target: Locator, data: { html?: string; text: string }) {
  await target.evaluate((element, clip) => {
    const page = globalThis as unknown as {
      DataTransfer: new () => { setData(type: string, value: string): void };
      ClipboardEvent: new (type: string, init: object) => unknown;
    };
    const transfer = new page.DataTransfer();
    if (clip.html) transfer.setData("text/html", clip.html);
    transfer.setData("text/plain", clip.text);
    (element as unknown as { dispatchEvent(event: unknown): boolean }).dispatchEvent(new page.ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, data);
}

async function openMap(launch: () => Promise<ElectronApplication>, home: string) {
  seedCase(defaultCasesFolder(home));
  const app = await launch();
  const page = await firstScreen(app);
  await goTo(page, "/cases/" + SAMPLE_CASE.id + "/case-map");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Case map");
  return { app, page };
}

const WORD_HTML =
  "<html><head><style>p.MsoNormal{margin:0}</style></head><body><!--StartFragment--><table class=MsoTableGrid border=1>" +
  "<tr><td><p class=MsoNormal><b>Behavior</b></p></td><td><p class=MsoNormal><b>Operational definition</b></p></td><td><p class=MsoNormal><b>Function</b></p></td><td><p class=MsoNormal><b>Baseline</b></p></td><td><p class=MsoNormal><b>Staff</b></p></td></tr>" +
  "<tr><td><p class=MsoNormal>Physical aggression</p></td><td><p class=MsoNormal>Hitting, kicking or pushing another person with enough force to be heard.</p></td><td><p class=MsoNormal>Escape / Attention</p></td><td><p class=MsoNormal>4 per day</p></td><td><p class=MsoNormal>RBT</p></td></tr>" +
  "<tr><td><p class=MsoNormal>Elopement</p></td><td><p class=MsoNormal>Leaving the assigned area by more than 3 feet without permission.</p></td><td><p class=MsoNormal>Tangibles</p></td><td><p class=MsoNormal>2 per day</p></td><td><p class=MsoNormal>RBT</p></td></tr>" +
  "<tr><td><p class=MsoNormal>Screaming</p></td><td><p class=MsoNormal>Vocalizing above conversational level for 3 seconds or more.</p></td><td><p class=MsoNormal>Automatic</p></td><td><p class=MsoNormal>10 per day</p></td><td><p class=MsoNormal>BCBA</p></td></tr>" +
  "</table><!--EndFragment--></body></html>";

test("her table from Word, pasted on the empty map: N behaviors found, a column left out, a row unticked, added as hers", async ({ launch, home }) => {
  const { page } = await openMap(launch, home);
  // The fast path is the "By hand" card's main button; the AI card points to it too.
  const byHand = page.getByTestId("two-ways").locator("[data-way='hand']");
  await expect(byHand.getByRole("button", { name: "Paste or import your table" })).toBeVisible();
  await expect(page.getByTestId("two-ways").locator("[data-way='ai']")).toContainText("Already have your table?");
  await expect(page.getByTestId("part-count-behaviors")).toHaveAttribute("data-state", "empty");
  await screenshot(page, "1-case-map-empty");

  await byHand.getByRole("button", { name: "Paste or import your table" }).click();
  const dialog = page.getByRole("dialog", { name: "Paste or import your table" });
  await paste(dialog.getByTestId("import-paste"), { html: WORD_HTML, text: "Behavior\tOperational definition\nignored" });
  await expect(dialog.getByTestId("import-found")).toHaveText("3 behaviors found");
  // Each column's field, from its name; the unknown one is left out.
  await expect(dialog.getByTestId("import-column-1")).toHaveValue("name");
  await expect(dialog.getByTestId("import-column-2")).toHaveValue("definition");
  await expect(dialog.getByTestId("import-column-3")).toHaveValue("function");
  await expect(dialog.getByTestId("import-column-4")).toHaveValue("baseline");
  await expect(dialog.getByTestId("import-column-5")).toHaveValue("ignore");
  await dialog.getByRole("checkbox", { name: "Import row 3" }).uncheck();
  await expect(dialog.getByTestId("import-add")).toHaveText("Add 2 behaviors");
  await screenshot(page, "2-import-preview");
  await dialog.getByTestId("import-column-4").selectOption("ignore");
  await dialog.getByTestId("import-add").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("import-done")).toContainText("2 items added from your table.");

  await expect.poll(() => partOf(home, "behaviors")?.items?.length ?? 0).toBe(2);
  const [first, second] = partOf(home, "behaviors").items;
  expect(first.name).toEqual({ value: "Physical aggression", refs: [{ kind: "her" }], origin: "her", check: null });
  expect(first.definition.value).toBe("Hitting, kicking or pushing another person with enough force to be heard.");
  expect(first.function.primary).toEqual(["escape", "attention"]);
  expect(first.function.origin).toBe("her");
  expect(first.baseline.other).toEqual([]);
  expect(second.name.value).toBe("Elopement");
  await expect(page.getByTestId("part-count-behaviors")).toHaveText("2");
  // The first one is open to correct, as one she typed.
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Physical aggression");
  await screenshot(page, "3-case-map-after-import");
});

test("a PDF viewer's lines pasted into an empty part: rows grouped from the column names, then added", async ({ launch, home }) => {
  const { page } = await openMap(launch, home);
  await page.getByRole("navigation", { name: "Parts of the case map" }).getByRole("link", { name: /Deficits/ }).click();
  const empty = page.getByTestId("map-empty-part");
  await expect(empty).toContainText("No deficit areas yet.");
  await empty.getByRole("button", { name: "Paste or import your table" }).click();
  const dialog = page.getByRole("dialog", { name: "Paste or import your table" });
  const lines = ["Skill", "Domain", "Score", "Requesting with two-word", "phrases", "Communication", "62", "Waiting for a turn", "Social", "70"].join("\r\n");
  await paste(dialog.getByTestId("import-paste"), { text: lines });
  await expect(dialog.getByTestId("import-found")).toHaveText("2 deficit areas found");
  await expect(dialog.getByTestId("import-preview")).toContainText("Requesting with two-word");
  await dialog.getByTestId("import-add").click();
  await expect.poll(() => partOf(home, "deficits")?.items?.length ?? 0).toBe(2);
  const first = partOf(home, "deficits").items[0];
  expect(first.area.value).toBe("Requesting with two-word phrases – Communication");
  expect(first.scores[0].score.value).toBe("62");
  expect(first.area.origin).toBe("her");
});

test("a table from a Word document she added: listed, previewed and added as caregivers", async ({ launch, home }) => {
  const { app, page } = await openMap(launch, home);
  const originals = mkdtempSync(path.join(tmpdir(), "aba-workbench-e2e-tables-"));
  const file = path.join(originals, "Intake.docx");
  writeFileSync(file, Buffer.from(makeDocx([paragraph("Invented intake."), table(["Caregiver", "Language", "Availability"], ["Invented Mother", "Spanish", "Afternoons"], ["Invented Grandfather", "English", "Weekends"])])));
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: chosen })) as typeof dialog.showOpenDialog;
  }, [file]);
  await goTo(page, "/cases/" + SAMPLE_CASE.id + "/sources");
  await page.getByRole("region", { name: "By hand" }).getByRole("button", { name: "Add PDF or Word" }).click();
  await expect(page.getByTestId("docx-text-state")).toHaveAttribute("data-state", "text");
  await goTo(page, "/cases/" + SAMPLE_CASE.id + "/case-map?part=caregivers");
  await page.getByTestId("map-empty-part").getByRole("button", { name: "Paste or import your table" }).click();
  const dialog = page.getByRole("dialog", { name: "Paste or import your table" });
  const fromDocument = dialog.getByRole("region", { name: "Or use a table from your documents" });
  await expect(fromDocument.getByRole("button")).toHaveCount(1);
  await expect(fromDocument).toContainText("Table 1 · 2 rows");
  await screenshot(page, "4-import-from-document");
  await fromDocument.getByRole("button").click();
  await expect(dialog.getByTestId("import-found")).toHaveText("2 caregivers found");
  await dialog.getByTestId("import-add").click();
  await expect.poll(() => partOf(home, "caregivers")?.items?.length ?? 0).toBe(2);
  expect(partOf(home, "caregivers").items[1].language.value).toBe("English");
  await expect(page.getByTestId("part-count-caregivers")).toHaveText("2");
});
