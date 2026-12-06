import type { ElectronApplication, Page } from "@playwright/test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultCasesFolder, expect, firstScreen, goTo, resize, SAMPLE_CASE, seedCase, test } from "./app.ts";
import { bullets, heading as docxHeading, makeDocx, paragraph, splitRuns, table } from "../tests/make-docx.ts";

/*
 * The Sources step as the clinician meets it: pasting texts, adding PDFs through the
 * dialog and by dropping them, opening, editing, renaming and removing sources, in both
 * languages and at a narrow window. Every test works in a temporary home folder or cases
 * folder (see app.ts); the PDFs are invented, made here. The system's file dialog is
 * replaced, so no dialog opens; opening a PDF in the system's viewer is replaced too.
 * With ABA_SCREENSHOTS_DIR set, the tests save screenshots of the step there.
 */

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const shots = process.env.ABA_SCREENSHOTS_DIR;

async function screenshot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/** An invented PDF: a real header and some bytes, enough for the app's check. */
function inventedPdf(label: string, size = 0): Buffer {
  const body = Buffer.from(`%PDF-1.4\n% Invented test file: ${label}\n%%EOF\n`);
  return size > body.length ? Buffer.concat([body, Buffer.alloc(size - body.length, 0x20)]) : body;
}

function caseData(casesFolder: string) {
  return JSON.parse(readFileSync(path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json"), "utf8"));
}

/** Seeds the invented case (a version 1 data file, as the previous app wrote it) and opens its Sources step. */
async function openSources(launch: (options?: { language?: "en" | "es" }) => Promise<ElectronApplication>, home: string, language: "en" | "es" = "en") {
  const casesFolder = defaultCasesFolder(home);
  seedCase(casesFolder);
  const app = await launch({ language });
  const page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  await expect(heading(page)).toHaveText(language === "en" ? "Documents" : "Documentos");
  return { app, page, casesFolder, caseFolder: path.join(casesFolder, SAMPLE_CASE.label) };
}

/** Replaces the system's file dialog: the next choice returns `files`. */
async function stubFileDialog(app: ElectronApplication, files: string[]) {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: chosen.length === 0, filePaths: chosen })) as typeof dialog.showOpenDialog;
  }, files);
}

/** Drops files onto the window, as Finder or Explorer would. */
async function dropFiles(page: Page, files: Array<{ name: string; bytes: Buffer }>) {
  await page.evaluate(
    (list) => {
      // The page's own DOM classes (the tests' TypeScript has no DOM types).
      const page = globalThis as unknown as {
        DataTransfer: new () => { items: { add(file: unknown): void } };
        File: new (parts: unknown[], name: string, options: { type: string }) => unknown;
        DragEvent: new (type: string, init: object) => unknown;
        dispatchEvent(event: unknown): boolean;
      };
      const transfer = new page.DataTransfer();
      for (const item of list) transfer.items.add(new page.File([new Uint8Array(item.bytes)], item.name, { type: "application/pdf" }));
      for (const type of ["dragenter", "dragover", "drop"]) page.dispatchEvent(new page.DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
    },
    files.map((item) => ({ name: item.name, bytes: [...item.bytes] })),
  );
}

/** A row of the case's documents. */
function sourceRow(page: Page, text: string) {
  return page.getByTestId("document-row").filter({ hasText: text });
}

/** A checklist row: a type with no document yet, with its own "Paste text" and "Add PDF" (owner's decision T14). */
function checklistRow(page: Page, name: string) {
  return page.getByTestId("checklist-row").filter({ has: page.getByText(name, { exact: true }) });
}

/** "Add PDF" of the step: on the "By hand" card while it is empty, in the header once it has documents (each checklist row has its own too). */
function addPdf(page: Page) {
  return page.getByRole("region", { name: "By hand" }).getByRole("button", { name: "Add PDF or Word" }).or(page.getByRole("main").locator("header").getByRole("button", { name: "Add PDF or Word" }));
}

/** The "⋯" menu of a document's row, and one of its items. */
async function rowAction(page: Page, row: string, item: string) {
  await sourceRow(page, row).getByRole("button", { name: /^(More actions|Más acciones):/ }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

function tempFolder(): string {
  return mkdtempSync(path.join(tmpdir(), "aba-workbench-e2e-pdfs-"));
}

test("paste a text: saved as it is typed, no Save button, and there after a restart", async ({ launch, home }) => {
  const first = await openSources(launch, home);
  const { casesFolder } = first;
  let { app, page } = first;
  // Empty: the two ways as cards, and the checklist of what an initial assessment usually has.
  await expect(page.getByTestId("two-ways")).toHaveAttribute("data-layout", "cards");
  const aiCard = page.getByRole("region", { name: "With the AI" });
  await expect(aiCard).toContainText("The AI does not add documents");
  // No AI connected: the informative card stays in color and leads to Settings (P7).
  await expect(aiCard).toContainText("Connect ChatGPT in Settings to use this way.");
  await expect(aiCard.getByRole("link", { name: "Connect the AI" })).toHaveAttribute("href", "#/settings");
  await expect(page.getByRole("heading", { name: "What an initial assessment usually has" })).toBeVisible();
  await expect(page.getByTestId("checklist-row")).toHaveCount(12);
  await expect(checklistRow(page, "Parent interview")).toContainText("Interview with the parents or caregivers · Your notes");
  await expect(checklistRow(page, "Parent interview").getByRole("heading", { name: "Parent interview" })).toHaveAttribute("lang", "en");
  // "Next step" waits for the first document.
  const rail = page.getByRole("complementary", { name: "This step" });
  await expect(rail.getByRole("button", { name: "Go to the case map" })).toBeDisabled();
  await screenshot(page, "sources-empty-en");

  // Adding from the CDE row sets the type: no type is picked from a menu.
  await checklistRow(page, "CDE").getByRole("link", { name: "Paste text" }).click();
  await expect(heading(page)).toHaveText("New pasted text");
  await expect(page.getByRole("combobox", { name: "Type" })).toHaveText(/CDE/);
  // The text area has the focus: paste straight away.
  const text = page.getByRole("textbox", { name: "Text" });
  await expect(text).toBeFocused();
  await page.getByRole("textbox", { name: "Title (optional)" }).fill("CDE, psychologist's report");
  await page.getByLabel("Date (optional)").fill("2026-10-02");
  // The system's date field follows the computer's region, so its hint says the order (owner's decision T20).
  await expect(page.getByText(/Type it as (month\/day\/year|day\/month\/year|year\/month\/day), the order your computer uses for dates\./)).toBeVisible();
  await text.fill("Invented CDE notes.\nThe child is 4 years old and speaks about 20 single words.");
  await expect(page.getByText("All saved").first()).toBeVisible();
  await expect(heading(page)).toHaveText("CDE, psychologist's report");
  // The box fills the pane and grows with the text: no scroll and no resize handle of its own (T16); no count far from the limit.
  await expect(text).toHaveCSS("resize", "none");
  expect(await text.evaluate((field) => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
  await expect(page.getByText(/of 1,000,000 characters/)).toHaveCount(0);

  // On disk: version 2, one source, the text exactly as typed.
  let data = caseData(casesFolder);
  expect(data.schemaVersion).toBe(13);
  expect(data.sources).toEqual([
    {
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: "text",
      type: "cde",
      addedAt: expect.any(String),
      updatedAt: expect.any(String),
      text: "Invented CDE notes.\nThe child is 4 years old and speaks about 20 single words.",
      title: "CDE, psychologist's report",
      date: "2026-10-02",
    },
  ]);

  // Typing more saves again, and going back keeps it.
  await text.press("End");
  await text.pressSequentially(" More notes.");
  await page.getByRole("link", { name: "Back to documents" }).click();
  await expect(heading(page)).toHaveText("Documents");
  const row = sourceRow(page, "CDE, psychologist's report");
  await expect(row.getByTestId("document-meta")).toHaveText("Pasted text · Oct 2, 2026 · 90 characters · Invented CDE notes. The child is 4 years old and speaks about 20 single words. More notes.");
  await expect.poll(() => caseData(casesFolder).sources[0].text).toContain("More notes.");
  // With a document: the two ways as a bar, the expected types not added as dashed rows, and
  // "Next step" to the case map as the screen's primary (P5).
  await expect(page.getByTestId("two-ways")).toHaveAttribute("data-layout", "bar");
  await expect(page.getByTestId("document-list").getByRole("listitem")).toHaveCount(7);
  await expect(page.getByTestId("checklist-row")).toHaveText([/^Parent interview/, /^Direct observation/, /^FBA questionnaire/, /^Vineland-3/, /^BASC-3/, /^IEP/]);
  const next = page.getByRole("complementary", { name: "This step" }).getByTestId("next-step");
  await expect(next).toHaveAttribute("data-primary", "true");
  await expect(next.getByRole("link", { name: "Go to the case map" })).toHaveAttribute("href", `#/cases/${SAMPLE_CASE.id}/case-map`);
  await expect(page.getByRole("complementary").getByText("With the CDE, the parent interview and your observations you can go on.")).toBeVisible();
  // No PDF yet: nothing is said about sizes.
  await expect(page.getByRole("complementary").getByText("Size for the AI")).toHaveCount(0);

  await app.close();
  app = await launch();
  page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  await page.getByRole("link", { name: "Open" }).click();
  await expect(page.getByRole("textbox", { name: "Text" })).toHaveValue("Invented CDE notes.\nThe child is 4 years old and speaks about 20 single words. More notes.");
  data = caseData(casesFolder);
  expect(data.sources).toHaveLength(1);
});

test("a very long paste stays quick and is saved whole", async ({ launch, home }) => {
  const { page, casesFolder } = await openSources(launch, home);
  await checklistRow(page, "Parent interview").getByRole("link", { name: "Paste text" }).click();
  // About 820,000 characters, in paragraphs as a report has them: over 80% of the limit, so the count shows.
  const long = "Invented parent interview notes, one paragraph of a long report that goes on for a while.\n".repeat(9_000);
  const box = page.getByRole("textbox", { name: "Text" });
  let started = Date.now();
  // As a paste leaves it: the whole text in the field at once, then an input event. (Playwright's
  // fill types it through the editor, far slower than a paste; the system clipboard is not used,
  // so a test never changes the user's clipboard.)
  await box.evaluate((field, text) => {
    const area = field as unknown as { value: string; dispatchEvent(event: unknown): boolean };
    area.value = text;
    area.dispatchEvent(new (globalThis as unknown as { InputEvent: new (type: string, init: object) => unknown }).InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
  }, long);
  await expect(page.getByText("All saved").first()).toBeVisible();
  expect(Date.now() - started).toBeLessThan(5_000);
  // Typing in it stays quick.
  started = Date.now();
  await box.press("ControlOrMeta+End");
  await box.pressSequentially("More.");
  expect(Date.now() - started).toBeLessThan(5_000);
  await expect.poll(() => caseData(casesFolder).sources[0].text).toBe(`${long}More.`);
  await expect(page.getByText(`${(long.length + 5).toLocaleString("en")} of 1,000,000 characters`)).toBeVisible();
  // The box still has no scroll of its own: the pane scrolls.
  expect(await box.evaluate((field) => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
  await page.getByRole("link", { name: "Back to documents" }).click();
  await expect(sourceRow(page, "Parent interview")).toContainText(`${(long.length + 5).toLocaleString("en")} characters`);
});

test("PDFs from the dialog and dropped onto the window are copied as they are; the originals are not touched", async ({ launch, home }) => {
  const { app, page, caseFolder, casesFolder } = await openSources(launch, home);
  const originals = tempFolder();
  try {
    const vineland = path.join(originals, "Vineland-3 report.pdf");
    const basc = path.join(originals, "basc-3-prq.pdf");
    writeFileSync(vineland, inventedPdf("Vineland-3"));
    writeFileSync(basc, inventedPdf("BASC-3"));
    const before = [vineland, basc].map((file) => ({ bytes: readFileSync(file).toString("base64"), mtime: statSync(file).mtimeMs }));

    await stubFileDialog(app, [vineland, basc]);
    await addPdf(page).click();
    await expect(page.getByText("2 documents added.")).toBeVisible();
    await expect(sourceRow(page, "Vineland-3 report.pdf")).toContainText("Vineland-3");
    await expect(sourceRow(page, "basc-3-prq.pdf")).toContainText("BASC-3");
    // Copies in the case's folder, byte for byte; the originals exactly as they were.
    expect(readdirSync(caseFolder).sort()).toEqual(["Vineland-3 report.pdf", "aba-case.json", "basc-3-prq.pdf"]);
    expect(readFileSync(path.join(caseFolder, "Vineland-3 report.pdf"))).toEqual(readFileSync(vineland));
    expect([vineland, basc].map((file) => ({ bytes: readFileSync(file).toString("base64"), mtime: statSync(file).mtimeMs }))).toEqual(before);
    expect(readdirSync(originals).sort()).toEqual(["Vineland-3 report.pdf", "basc-3-prq.pdf"]);

    // Dropped: a new PDF, a name that tries to leave the folder, the same Vineland again, and a file that is not a PDF.
    await dropFiles(page, [
      { name: "ablls-r.pdf", bytes: inventedPdf("ABLLS-R") },
      { name: "../../outside.pdf", bytes: inventedPdf("outside") },
      { name: "copy of vineland.pdf", bytes: readFileSync(vineland) },
      { name: "notes.docx", bytes: Buffer.from("not a pdf") },
    ]);
    await expect(page.getByText("2 documents added.")).toBeVisible();
    await expect(page.getByText("copy of vineland.pdf is already one of this case's documents.")).toBeVisible();
    await expect(page.getByText("notes.docx is not a PDF or a Word document (.docx), so it was not added.")).toBeVisible();
    expect(readdirSync(caseFolder).sort()).toEqual(["Vineland-3 report.pdf", "aba-case.json", "ablls-r.pdf", "basc-3-prq.pdf", "outside.pdf"]);
    expect(readdirSync(casesFolder)).toEqual([SAMPLE_CASE.label]);
    const data = caseData(casesFolder);
    expect(data.sources.map((source: { type: string; file: string }) => [source.type, source.file])).toEqual([
      ["vineland-3", "Vineland-3 report.pdf"],
      ["basc-3", "basc-3-prq.pdf"],
      ["ablls-r", "ablls-r.pdf"],
      ["other", "outside.pdf"],
    ]);
    expect(data.files.map((file: { name: string }) => file.name)).toEqual(["Vineland-3 report.pdf", "ablls-r.pdf", "basc-3-prq.pdf", "outside.pdf"]);

    // Open hands the case's copy to the system's viewer (replaced here).
    const opened = await app.evaluate(({ shell }) => {
      const seen: string[] = [];
      (globalThis as unknown as { opened: string[] }).opened = seen;
      shell.openPath = async (item: string) => {
        seen.push(item);
        return "";
      };
      return true;
    });
    expect(opened).toBe(true);
    await sourceRow(page, "ablls-r.pdf").getByRole("button", { name: "Open" }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([path.join(caseFolder, "ablls-r.pdf")]);
    await screenshot(page, "sources-list-en");
  } finally {
    rmSync(originals, { recursive: true, force: true });
  }
});

test("a PDF's text in Spanish: a scan says so and 'Pegar el texto' opens the paste flow for its type, a partly scanned one names its pages, and 'Volver a leer el PDF' reads one again (review round 1 of PR 3, S6)", async ({ launch, home }) => {
  const { page, casesFolder } = await openSources(launch, home, "es");
  const fixture = (name: string) => readFileSync(path.join("fixtures", name));
  // A scan: never sent, said in Spanish, with "Pegar el texto".
  await dropFiles(page, [{ name: "basc-3 escaneado.pdf", bytes: fixture("pdf-text/scan.pdf") }]);
  const scan = sourceRow(page, "basc-3 escaneado.pdf");
  await expect(scan.getByTestId("pdf-text-state")).toHaveAttribute("data-state", "scan");
  await expect(scan).toContainText("Este PDF es una imagen escaneada: la app no puede leer su texto, así que no se envía.");
  await screenshot(page, "sources-pdf-scan-es");
  // "Pegar el texto" opens the paste flow for the same type (BASC-3).
  await scan.getByRole("link", { name: "Pegar el texto" }).click();
  await expect.poll(() => page.url()).toContain(`/cases/${SAMPLE_CASE.id}/sources/new/basc-3`);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);

  // A partly scanned PDF: its text is sent, and the pages without text are named.
  await dropFiles(page, [{ name: "mixto.pdf", bytes: fixture("pdf-text/mixed.pdf") }]);
  const mixed = sourceRow(page, "mixto.pdf");
  await expect(mixed.getByTestId("pdf-text-state")).toHaveAttribute("data-state", "partial");
  await expect(mixed).toContainText("No se pudo leer el texto de la página 2: parece escaneada y no se envía.");
  await expect(mixed.getByRole("link", { name: "Pegar el texto" })).toBeVisible();

  // A PDF with text: read on her computer; "Volver a leer el PDF" reads it again and it stays read.
  await dropFiles(page, [{ name: "vineland-3.pdf", bytes: fixture("cases/case-a-mateo/vineland-3.pdf") }]);
  const read = sourceRow(page, "vineland-3.pdf");
  await expect(read.getByTestId("pdf-text-state")).toHaveAttribute("data-state", "text");
  await expect(read).toContainText("Se envía su texto, leído en tu computadora; el PDF nunca se envía.");
  await rowAction(page, "vineland-3.pdf", "Volver a leer el PDF");
  await expect(read.getByTestId("pdf-text-state")).toHaveAttribute("data-state", "text");
  await expect(page.getByText("No se pudo volver a leer el PDF.")).toHaveCount(0);
  const stored = caseData(casesFolder).sources.find((source: { file?: string }) => source.file === "vineland-3.pdf");
  expect(stored.pdfText.status).toBe("text");
  expect(stored.pdfText.text).toContain("--- Page 1 of");
});

test("Word documents (task 6): one chosen or dropped is copied as it is and its text read; an old .doc is refused, a .docx whose text looks raw is never sent and asks to paste it, and one in the folder is listed to add", async ({ launch, home }) => {
  const { app, page, caseFolder, casesFolder } = await openSources(launch, home);
  const originals = tempFolder();
  try {
    const intake = path.join(originals, "CDE intake.docx");
    const bytes = Buffer.from(
      makeDocx([docxHeading(1, "Invented intake"), paragraph(...splitRuns("Invented client seen at home.")), table(["Name", "Relation"], ["Invented Mother", "Mother"]), bullets("Elopement", "Aggression")]),
    );
    writeFileSync(intake, bytes);
    await stubFileDialog(app, [intake]);
    await addPdf(page).click();
    await expect(page.getByText("1 document added.")).toBeVisible();
    const row = sourceRow(page, "CDE intake.docx");
    await expect(row).toContainText("Word");
    await expect(row.getByTestId("docx-text-state")).toHaveAttribute("data-state", "text");
    await expect(row).toContainText("Its text is sent, read on your computer; the Word file itself is never sent.");
    expect(readFileSync(path.join(caseFolder, "CDE intake.docx"))).toEqual(bytes);
    await expect
      .poll(() => caseData(casesFolder).sources[0]?.docxText?.text)
      .toBe("# Invented intake\nInvented client seen at home.\nName | Relation\nInvented Mother | Mother\n- Elopement\n- Aggression");
    expect(caseData(casesFolder).schemaVersion).toBe(13);

    // Dropped: an old .doc is refused with its reason; a .docx whose text is HTML source is added but never sent.
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    await dropFiles(page, [
      { name: "old notes.doc", bytes: ole },
      { name: "raw.docx", bytes: Buffer.from(makeDocx([paragraph('<div class="x">Invented</div>')])) },
    ]);
    await expect(page.getByText("old notes.doc is an old Word document (.doc), which the app cannot read, so it was not added.", { exact: false })).toBeVisible();
    const raw = sourceRow(page, "raw.docx");
    await expect(raw.getByTestId("docx-text-state")).toHaveAttribute("data-reason", "raw-text");
    await expect(raw).toContainText("Copy the text from Word and paste it as normal text.");
    await expect(raw.getByRole("link", { name: "Paste the text" })).toBeVisible();
    // "Read the document again" reads it again; it stays unreadable.
    await rowAction(page, "raw.docx", "Read the document again");
    await expect(raw.getByTestId("docx-text-state")).toHaveAttribute("data-reason", "raw-text");
    expect(readdirSync(caseFolder).sort()).toEqual(["CDE intake.docx", "aba-case.json", "raw.docx"]);

    // A .docx put in the folder: listed for a one-click Add, never added by itself.
    writeFileSync(path.join(caseFolder, "school notes.docx"), Buffer.from(makeDocx([paragraph("Invented school notes.")])));
    await goTo(page, "/");
    await expect(heading(page)).toHaveText("Cases");
    await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
    const card = page.getByRole("region", { name: "There is 1 document in the case's folder you have not added" });
    await expect(card.getByRole("listitem")).toHaveText([/^school notes\.docx · /]);
    await card.getByRole("button", { name: "Add", exact: true }).click();
    await expect(sourceRow(page, "school notes.docx").getByTestId("docx-text-state")).toHaveAttribute("data-state", "text");
    await screenshot(page, "sources-word-en");
  } finally {
    rmSync(originals, { recursive: true, force: true });
  }
});

test("removing asks first, keeps the text and the file, and Undo or Restore brings it back", async ({ launch, home }) => {
  const { page, casesFolder, caseFolder } = await openSources(launch, home);
  await dropFiles(page, [{ name: "vineland-3.pdf", bytes: inventedPdf("Vineland-3") }]);
  const row = sourceRow(page, "vineland-3.pdf");
  await expect(row).toBeVisible();

  // Remove is in the row's "⋯" menu, with Name and date.
  await row.getByRole("button", { name: "More actions: “vineland-3.pdf”" }).click();
  // A PDF in the folder also offers "Read the PDF again" (T9, PR 3).
  await expect(page.getByRole("menuitem")).toHaveText(["Name and date", "Read the PDF again", "Remove"]);
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove “vineland-3.pdf” from this case?" });
  await expect(confirm).toContainText("The PDF stays in the case's folder.");
  // Escape cancels: nothing changes.
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(row).toBeVisible();

  await rowAction(page, "vineland-3.pdf", "Remove");
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("“vineland-3.pdf” was removed from the case.")).toBeVisible();
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  expect(readdirSync(caseFolder)).toContain("vineland-3.pdf");
  expect(caseData(casesFolder).sources[0].removedAt).toEqual(expect.any(String));
  await page.keyboard.press("Enter");
  await expect(page.getByText("“vineland-3.pdf” is back in the case.")).toBeVisible();
  await expect(row).toBeVisible();
  expect(caseData(casesFolder).sources[0].removedAt).toBeUndefined();

  // Removed again: it waits under Removed sources, and Restore brings it back.
  await rowAction(page, "vineland-3.pdf", "Remove");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(row).toHaveCount(0);
  // It was the only document: the step is empty again, with its checklist.
  await expect(page.getByRole("heading", { name: "What an initial assessment usually has" })).toBeVisible();
  await page.getByText("Removed documents (1)").click();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(sourceRow(page, "vineland-3.pdf").getByRole("button", { name: "Open" })).toBeVisible();
  expect(readdirSync(caseFolder).sort()).toEqual(["aba-case.json", "vineland-3.pdf"]);
});

test("details: rename, retype and date a source from the keyboard; PDFs put in the folder can be added", async ({ launch, home }) => {
  const { app, page, caseFolder, casesFolder } = await openSources(launch, home);
  writeFileSync(path.join(caseFolder, "iep 2026.pdf"), inventedPdf("IEP"));
  // Opening the case again finds the PDF put in its folder.
  await goTo(page, "/");
  // Wait for Home to be on screen: an address set while the last one is still rendering can
  // replace it before it shows, and the case is then never left, so it is not read again.
  await expect(heading(page)).toHaveText("Cases");
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  const folderPdfs = page.getByRole("heading", { name: "There is 1 document in the case's folder you have not added" });
  await expect(folderPdfs).toBeVisible();
  await expect(page.getByText("The AI does not use it until you add it.")).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = sourceRow(page, "iep 2026.pdf");
  await expect(row).toContainText("IEP");
  await expect(folderPdfs).toBeHidden();

  // From the keyboard: the row's "⋯" opens its menu, "Name and date" the dialog.
  await row.getByRole("button", { name: "More actions: “iep 2026.pdf”" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Name and date" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Name and date: “iep 2026.pdf”" })).toBeVisible();
  // Its name follows the title as it is saved.
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Title (optional)" }).fill("School IEP");
  await dialog.getByRole("combobox", { name: "Type" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: "Other" }).click();
  await dialog.getByLabel("Date (optional)").fill("2026-09-15");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // The focus goes back to the row's "⋯" (its name follows the new title).
  await expect(page.getByRole("button", { name: /^More actions: “(School IEP|iep 2026\.pdf)”$/ })).toBeFocused();
  const renamed = sourceRow(page, "School IEP");
  await expect(renamed).toContainText("Other");
  await expect(renamed).toContainText("Sep 15, 2026");
  await expect.poll(() => caseData(casesFolder).sources[0]).toMatchObject({ title: "School IEP", type: "other", date: "2026-09-15", file: "iep 2026.pdf" });
  // The file keeps its name on disk.
  expect(readdirSync(caseFolder).sort()).toEqual(["aba-case.json", "iep 2026.pdf"]);
  await app.close();
});

test("Add PDF from a checklist row gives the PDF that row's type unless its name says another; the focus lands on the new document", async ({ launch, home }) => {
  const { app, page, casesFolder } = await openSources(launch, home);
  const originals = tempFolder();
  try {
    const scan = path.join(originals, "scan 0042.pdf");
    writeFileSync(scan, inventedPdf("Vineland-3 scanned"));
    await stubFileDialog(app, [scan]);
    // From the keyboard: the row (here the whole checklist) goes, so the focus moves to the new document's Open (review S2).
    await checklistRow(page, "Vineland-3").getByRole("button", { name: "Add PDF or Word" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("1 document added.")).toBeVisible();
    await expect.poll(() => caseData(casesFolder).sources.map((source: { type: string }) => source.type)).toEqual(["vineland-3"]);
    await expect(sourceRow(page, "scan 0042.pdf")).toContainText("Vineland-3");
    await expect(sourceRow(page, "scan 0042.pdf").getByRole("button", { name: "Open" })).toBeFocused();
    await expect(checklistRow(page, "Vineland-3")).toHaveCount(0);

    // A name that says its type keeps it: a BASC-3 report chosen from the CDE row stays a BASC-3.
    const basc = path.join(originals, "basc-3-prq.pdf");
    writeFileSync(basc, inventedPdf("BASC-3"));
    await stubFileDialog(app, [basc]);
    await checklistRow(page, "CDE").getByRole("button", { name: "Add PDF or Word" }).click();
    await expect(sourceRow(page, "basc-3-prq.pdf")).toContainText("BASC-3");
    await expect.poll(() => caseData(casesFolder).sources.map((source: { type: string }) => source.type)).toEqual(["vineland-3", "basc-3"]);
    await expect(checklistRow(page, "CDE")).toBeVisible();
    // A PDF is sent as its text (T9, PR 3): the rail says nothing about PDF sizes.
    await expect(page.getByRole("complementary", { name: "This step" })).not.toContainText("too large");

    const other = path.join(originals, "school notes.pdf");
    writeFileSync(other, inventedPdf("school notes"));
    await stubFileDialog(app, [other]);
    await addPdf(page).click();
    await expect(sourceRow(page, "school notes.pdf")).toBeVisible();
    await expect.poll(() => caseData(casesFolder).sources.map((source: { type: string }) => source.type)).toEqual(["vineland-3", "basc-3", "other"]);
  } finally {
    rmSync(originals, { recursive: true, force: true });
  }
});

test("Ignore hides a PDF of the folder for this run of the app only: nothing is stored, and it shows again on the next start", async ({ launch, home }) => {
  const first = await openSources(launch, home);
  const { caseFolder, casesFolder } = first;
  let { app, page } = first;
  writeFileSync(path.join(caseFolder, "school report.pdf"), inventedPdf("school report"));
  writeFileSync(path.join(caseFolder, "ot notes.pdf"), inventedPdf("OT notes"));
  await goTo(page, "/");
  // Wait for Home to be on screen: an address set while the last one is still rendering can
  // replace it before it shows, and the case is then never left, so it is not read again.
  await expect(heading(page)).toHaveText("Cases");
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  const card = page.getByRole("region", { name: "There are 2 documents in the case's folder you have not added" });
  await expect(card).toBeVisible();
  const before = readFileSync(path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json"), "utf8");

  // From the keyboard: the focus goes to the next PDF's Add, not back to the top of the page (review S2).
  await card.getByRole("listitem").filter({ hasText: "ot notes.pdf" }).getByRole("button", { name: "Ignore" }).focus();
  await page.keyboard.press("Enter");
  const one = page.getByRole("region", { name: "There is 1 document in the case's folder you have not added" });
  await expect(one.getByRole("listitem")).toHaveText([/^school report\.pdf/]);
  await expect(one.getByRole("button", { name: "Add", exact: true })).toBeFocused();
  await expect(page.getByText("Ignored documents (1) · until you open the app again ·")).toBeVisible();
  // The last one ignored: the card goes and the focus goes to Show; Show brings both back and focuses the first Add.
  await page.keyboard.press("Tab");
  await expect(one.getByRole("button", { name: "Ignore" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("folder-pdfs")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Add", exact: true }).first()).toBeFocused();
  await card.getByRole("listitem").filter({ hasText: "school report.pdf" }).getByRole("button", { name: "Ignore" }).click();
  // Still ignored after going elsewhere in the case and coming back.
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report`);
  await expect(heading(page)).toHaveText("Report");
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  await expect(one).toBeVisible();
  // Nothing was written: the case's file is as it was.
  expect(readFileSync(path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json"), "utf8")).toBe(before);
  // "Show" brings it back.
  await page.getByRole("button", { name: "Show" }).click();
  await expect(card).toBeVisible();
  await card.getByRole("listitem").filter({ hasText: "ot notes.pdf" }).getByRole("button", { name: "Ignore" }).click();
  await expect(one).toBeVisible();

  await app.close();
  app = await launch();
  page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  // A new window: its own locator.
  await expect(page.getByRole("region", { name: "There are 2 documents in the case's folder you have not added" })).toBeVisible();
  await expect(page.getByText(/Ignored documents/)).toHaveCount(0);
});

test("in Spanish and at a narrow window: the step fits, and the clinical terms stay English", async ({ launch, home }) => {
  const { app, page, casesFolder } = await openSources(launch, home, "es");
  await resize(app, 520, 760);
  await expect(page.getByRole("heading", { name: "Lo que suele tener una evaluación inicial" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Con la IA" })).toContainText("La IA no agrega documentos");
  await expect(checklistRow(page, "Otro documento")).toContainText("Informes de terapias, notas de la escuela… · Texto, PDF o Word");
  await screenshot(page, "sources-empty-es-narrow");
  await expect(checklistRow(page, "Parent interview").getByRole("heading", { name: "Parent interview" })).toHaveAttribute("lang", "en");
  await checklistRow(page, "Direct observation").getByRole("link", { name: "Pegar texto" }).click();
  await expect(heading(page)).toHaveText("Nuevo texto pegado");
  await expect(page.getByRole("combobox", { name: "Tipo" })).toHaveText(/Direct observation/);
  await expect(page.getByText(/Escríbela como (mes\/día\/año|día\/mes\/año|año\/mes\/día), el orden de fechas de tu computadora\./)).toBeVisible();
  await page.getByRole("textbox", { name: "Texto" }).fill("Notas inventadas de una observación directa.");
  await expect(page.getByText("Todo guardado").first()).toBeVisible();
  await page.getByRole("link", { name: "Volver a Documentos" }).click();
  await expect(heading(page)).toHaveText("Documentos");
  await dropFiles(page, [{ name: "basc-3.pdf", bytes: inventedPdf("BASC-3") }]);
  await expect(page.getByText("Se agregó 1 documento.")).toBeVisible();
  await expect(sourceRow(page, "Direct observation")).toContainText("Texto pegado · 44 caracteres");
  // Nothing spills sideways.
  const overflow = await page.evaluate(() => {
    const { document } = globalThis as unknown as { document: { querySelector(selector: string): { parentElement: { scrollWidth: number; clientWidth: number } } } };
    const scroller = document.querySelector("main").parentElement;
    return scroller.scrollWidth - scroller.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(0);
  await screenshot(page, "sources-list-es-narrow");
  await resize(app, 1280, 820);
  await screenshot(page, "sources-list-es");
  expect(caseData(casesFolder).sources).toHaveLength(2);
});

test("the sources functions refuse hostile input with messages that hold no path", async ({ launch, home }) => {
  const { page, casesFolder } = await openSources(launch, home);
  const before = readFileSync(path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json"), "utf8");
  const errors = await page.evaluate(async (caseId) => {
    const aba = (globalThis as unknown as { aba: Record<string, (...args: unknown[]) => Promise<unknown>> }).aba;
    const attempts: Array<() => Promise<unknown>> = [
      () => aba.addTextSource("../x", { type: "cde", text: "x" }),
      () => aba.addTextSource(caseId, { type: "made-up", text: "x" }),
      () => aba.addTextSource(caseId, { type: "cde", text: "x", extra: 1 }),
      () => aba.addTextSource(caseId, { type: "cde", text: "x".repeat(2_000_001) }),
      () => aba.addTextSource(caseId, { type: "cde", title: "a\nb", text: "x" }),
      () => aba.addTextSource(caseId, { type: "cde", date: "2026-02-30", text: "x" }),
      () => aba.changeSource(caseId, "not-an-id", { title: "x" }),
      () => aba.changeSource(caseId, "5b6f0f8e-2d7a-4c1e-9b3a-7e2f4d6c8a11", {}),
      () => aba.addFolderPdf(caseId, "../aba-case.json"),
      () => aba.addDroppedPdf(caseId, { name: "x.pdf", data: "not bytes" }),
      () => aba.readSourceText(caseId, "../../etc/passwd"),
      () => aba.openSourcePdf(caseId, "/etc/passwd"),
    ];
    const messages: string[] = [];
    for (const attempt of attempts) {
      try {
        await attempt();
        messages.push("accepted");
      } catch (error) {
        messages.push(String((error as Error).message));
      }
    }
    return messages;
  }, SAMPLE_CASE.id);
  for (const message of errors) {
    expect(message).toMatch(/Refused:/);
    expect(message).not.toContain(home);
  }
  // Nothing was written.
  expect(readFileSync(path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json"), "utf8")).toBe(before);
});

/** Pastes a new text of a type and waits until it is saved; returns the text area. */
async function newText(page: Page, type: string, text: string) {
  await checklistRow(page, type).getByRole("link", { name: "Paste text" }).click();
  const area = page.getByRole("textbox", { name: "Text" });
  await area.fill(text);
  await expect(page.getByText("All saved").first()).toBeVisible();
  return area;
}

/** Replaces the system's message box: records what it would say and answers with `response`. */
async function stubMessageBox(app: ElectronApplication, response: number) {
  await app.evaluate(({ dialog }, answer) => {
    const shown: string[] = [];
    (globalThis as unknown as { messages: string[] }).messages = shown;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string };
      shown.push(options.message);
      return { response: answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
  return () => app.evaluate(() => [...(globalThis as unknown as { messages: string[] }).messages]);
}

test("pasting first, then giving the title, type and date: nothing is lost and the focus stays (review B1)", async ({ launch, home }) => {
  const { page, casesFolder } = await openSources(launch, home);
  await checklistRow(page, "Parent interview").getByRole("link", { name: "Paste text" }).click();
  await page.getByRole("textbox", { name: "Text" }).fill("Invented interview notes.");
  // Straight to the title, while the new text is being created.
  const title = page.getByRole("textbox", { name: "Title (optional)" });
  await title.click();
  await title.pressSequentially("Mom interview");
  await expect(title).toHaveValue("Mom interview");
  await expect(title).toBeFocused();
  await page.getByLabel("Date (optional)").fill("2026-10-05");
  await page.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name: "CDE" }).click();
  await expect(heading(page)).toHaveText("Mom interview");
  await expect.poll(() => caseData(casesFolder).sources).toEqual([
    expect.objectContaining({ kind: "text", type: "cde", title: "Mom interview", date: "2026-10-05", text: "Invented interview notes." }),
  ]);
});

test("quitting right after typing keeps what was typed, in a text and in a title (review B2)", async ({ launch, home }) => {
  const first = await openSources(launch, home);
  const { casesFolder } = first;
  let { app, page } = first;
  const area = await newText(page, "CDE", "First part.");
  await area.press("ControlOrMeta+End");
  await area.pressSequentially(" Second part.");
  // Quit within the typing pause, as Cmd+Q or closing the last window on Windows would.
  const closed = app.waitForEvent("close");
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  await closed;
  expect(caseData(casesFolder).sources[0].text).toBe("First part. Second part.");

  app = await launch();
  page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  await rowAction(page, "CDE", "Name and date");
  await page.getByRole("dialog").getByRole("textbox", { name: "Title (optional)" }).fill("Psychologist's CDE");
  const closedAgain = app.waitForEvent("close");
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  await closedAgain;
  expect(caseData(casesFolder).sources[0].title).toBe("Psychologist's CDE");
});

test("closing the window right after typing keeps what was typed (review B2)", async ({ launch, home }) => {
  const { app, page, casesFolder } = await openSources(launch, home);
  const area = await newText(page, "IEP", "Goals.");
  await area.press("ControlOrMeta+End");
  await area.pressSequentially(" More goals.");
  const closed = page.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  expect(caseData(casesFolder).sources[0].text).toBe("Goals. More goals.");
});

test("a change that cannot be saved is said before the window closes, and on Home after leaving the case (review B2, S2)", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFolder } = await openSources(launch, home);
  const area = await newText(page, "CDE", "Saved part.");
  chmodSync(caseFolder, 0o555);
  try {
    // Leaving the case at once: the failure is shown on Home.
    await area.press("ControlOrMeta+End");
    await area.pressSequentially(" Lost part.");
    await page.getByRole("link", { name: "All cases" }).click();
    await expect(heading(page)).toHaveText("Cases");
    await expect(page.getByText("A change to “M.F. sample case” could not be saved.")).toBeVisible();
    // The case opens on its summary, whose "Lo siguiente" is the change not saved (owner's proposal §6, rule 1).
    await page.getByRole("link", { name: "Open the case to try again" }).click();
    await expect(heading(page)).toHaveText("Case summary");
    const next = page.getByTestId("next-thing");
    await expect(next).toHaveAttribute("data-kind", "unsaved");
    await expect(next).toContainText("A change was not saved");

    // Closing now asks; Go back keeps the window.
    const messages = await stubMessageBox(app, 0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await expect.poll(messages).toEqual(["A change could not be saved"]);
    await expect(heading(page)).toHaveText("Case summary");

    // The folder is writable again: Try again saves it, the next thing moves on, and the window closes without asking.
    chmodSync(caseFolder, 0o755);
    await next.getByRole("button", { name: "Try again" }).click();
    await expect(next).toHaveAttribute("data-kind", "build-map");
    expect(caseData(path.dirname(caseFolder)).sources[0].text).toBe("Saved part. Lost part.");
    const closed = page.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await closed;
    expect(await messages()).toEqual(["A change could not be saved"]);
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

test("opening a source never hands the system a file that is not a PDF of the case (review S1)", async ({ launch, home }) => {
  const casesFolder = defaultCasesFolder(home);
  const caseFolder = seedCase(casesFolder, SAMPLE_CASE.label, {
    ...SAMPLE_CASE,
    schemaVersion: 2,
    sources: [
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001", kind: "pdf", type: "other", addedAt: SAMPLE_CASE.createdAt, updatedAt: SAMPLE_CASE.createdAt, file: "report.command", bytes: 20 },
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000002", kind: "pdf", type: "other", addedAt: SAMPLE_CASE.createdAt, updatedAt: SAMPLE_CASE.createdAt, file: "fake.pdf", bytes: 20 },
    ],
  });
  writeFileSync(path.join(caseFolder, "report.command"), "#!/bin/sh\necho invented\n");
  writeFileSync(path.join(caseFolder, "fake.pdf"), "#!/bin/sh\necho invented\n");
  const app = await launch();
  const page = await firstScreen(app);
  await app.evaluate(({ shell }) => {
    const seen: string[] = [];
    (globalThis as unknown as { opened: string[] }).opened = seen;
    shell.openPath = async (item: string) => {
      seen.push(item);
      return "";
    };
  });
  const answers = await page.evaluate(async (caseId) => {
    const aba = (globalThis as unknown as { aba: Record<string, (...args: unknown[]) => Promise<unknown>> }).aba;
    await aba.openCase(caseId);
    return [await aba.openSourcePdf(caseId, "aaaaaaaa-aaaa-4aaa-8aaa-000000000001"), await aba.openSourcePdf(caseId, "aaaaaaaa-aaaa-4aaa-8aaa-000000000002")];
  }, SAMPLE_CASE.id);
  expect(answers).toEqual([false, false]);
  expect(await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([]);
});

/** Reloads the window as the View menu's Reload or Force Reload does. */
async function reloadWindow(app: ElectronApplication, page: Page, force = false) {
  await app.evaluate(({ BrowserWindow }, ignoringCache) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    if (ignoringCache) contents.reloadIgnoringCache();
    else contents.reload();
  }, force);
  await page.waitForEvent("load");
  await expect(heading(page)).toBeVisible();
}

test("a reload or a force reload right after typing keeps what was typed (review round 2, R1)", async ({ launch, home }) => {
  const { app, page, casesFolder } = await openSources(launch, home);
  const area = await newText(page, "CDE", "First part.");
  await area.press("ControlOrMeta+End");
  await area.pressSequentially(" Typed before reload.");
  await reloadWindow(app, page);
  await expect.poll(() => caseData(casesFolder).sources[0].text).toBe("First part. Typed before reload.");
  // The reload comes back to the same text.
  const again = page.getByRole("textbox", { name: "Text" });
  await expect(again).toHaveValue("First part. Typed before reload.");
  await again.focus();
  // The caret at the end (Cmd+End does not move it in a macOS text area).
  await again.evaluate((field) => {
    const area = field as unknown as { value: string; setSelectionRange(start: number, end: number): void };
    area.setSelectionRange(area.value.length, area.value.length);
  });
  await again.pressSequentially(" And before force reload.");
  await reloadWindow(app, page, true);
  await expect.poll(() => caseData(casesFolder).sources[0].text).toBe("First part. Typed before reload. And before force reload.");
});

test("a change that could not be saved is still reported after a reload, and Try again then saves it (review round 2, R1)", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFolder, casesFolder } = await openSources(launch, home);
  const area = await newText(page, "CDE", "Saved part.");
  chmodSync(caseFolder, 0o555);
  try {
    await area.press("ControlOrMeta+End");
    await area.pressSequentially(" Kept after reload.");
    await page.getByRole("link", { name: "All cases" }).click();
    const notice = page.getByText("A change to “M.F. sample case” could not be saved.");
    await expect(notice).toBeVisible();
    await reloadWindow(app, page);
    // The page starts again with nothing in memory: the main process still knows.
    await expect(notice).toBeVisible();
    // The case opens on its summary, whose "Lo siguiente" is the change not saved (UX-5, §6 rule 1).
    await page.getByRole("link", { name: "Open the case to try again" }).click();
    const next = page.getByTestId("next-thing");
    await expect(next).toHaveAttribute("data-kind", "unsaved");
    chmodSync(caseFolder, 0o755);
    await next.getByRole("button", { name: "Try again" }).click();
    await expect(next).toHaveAttribute("data-kind", "build-map");
    expect(caseData(casesFolder).sources[0].text).toBe("Saved part. Kept after reload.");
    await page.getByRole("link", { name: "All cases" }).click();
    await expect(notice).toBeHidden();
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

test("the packaged app's menu has no Reload or developer tools, its window cannot open them, and it keeps Edit (owner's decision)", async ({ app }, testInfo) => {
  await firstScreen(app);
  const menu = await app.evaluate(({ Menu }) => {
    const roles: string[] = [];
    const accelerators: string[] = [];
    const walk = (items: Electron.MenuItem[]) => {
      for (const item of items) {
        if (item.role) roles.push(String(item.role).toLowerCase());
        if (item.accelerator) accelerators.push(String(item.accelerator));
        if (item.submenu) walk(item.submenu.items);
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return { roles, accelerators };
  });
  for (const role of ["copy", "paste", "cut", "undo", "selectall"]) expect(menu.roles).toContain(role);
  const developmentOnly = ["reload", "forcereload", "toggledevtools"];
  if (testInfo.project.name === "packaged") {
    for (const role of developmentOnly) expect(menu.roles).not.toContain(role);
    expect(menu.accelerators.filter((key) => /\+R$/i.test(key))).toEqual([]);
    if (process.platform === "darwin") expect(menu.roles).toContain("about");
    // Not by any path: the window's developer tools are switched off, so even the main process cannot open them.
    const devTools = await app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      contents.openDevTools();
      await new Promise((resolve) => setTimeout(resolve, 500));
      return contents.isDevToolsOpened();
    });
    expect(devTools).toBe(false);
  } else {
    // A development build keeps them.
    for (const role of developmentOnly) expect(menu.roles).toContain(role);
  }
});

test("the header's buttons stay put as the save state changes, so a click lands where it was aimed (a narrow window)", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFolder } = await openSources(launch, home);
  // The smallest window with the rail beside the content: the header keeps one row (T2).
  await resize(app, 1024, 700);
  const area = await newText(page, "CDE", "First part.");
  // A long title, cut in the header, and the buttons after the save state.
  await page.getByRole("textbox", { name: "Title (optional)" }).fill("CDE, psychologist's report from the developmental clinic");
  await area.click();
  await expect(heading(page)).toHaveText("CDE, psychologist's report from the developmental clinic");
  await expect(page.getByText("All saved")).toBeVisible();
  const back = page.getByRole("link", { name: "Back to documents" });
  const saved = await back.boundingBox();
  // A save that fails clears "All saved": the button must not move for it.
  chmodSync(caseFolder, 0o555);
  try {
    await area.press("ControlOrMeta+End");
    await area.pressSequentially(" Second part.");
    await expect(page.getByRole("alert").filter({ hasText: "could not be saved" })).toBeVisible();
    expect(await back.boundingBox()).toEqual(saved);
  } finally {
    chmodSync(caseFolder, 0o755);
  }
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("All saved")).toBeVisible();
  expect(await back.boundingBox()).toEqual(saved);
  await back.click();
  await expect(heading(page)).toHaveText("Documents");
});
