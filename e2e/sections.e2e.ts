import type { ElectronApplication, Page } from "@playwright/test";
import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { AbaApi } from "../src/shared/api.ts";
import { defaultCasesFolder, draftingStubLog, expect, firstScreen, goTo, holdAnswers, pauseDrafting, SAMPLE_CASE, seedCase, setDraftingFailures, setDraftingSpeed, stubDrafting, test } from "./app.ts";

/*
 * The report's sections as the clinician meets them: drafting one with the AI, changing
 * one paragraph, asking for changes in her own words, going back to a version, approving
 * and copying it; picking up a section she already wrote; stopping a draft. Claude is
 * faked inside the main process (stubDrafting): no request leaves the computer, and the
 * text is invented. Every test works in a temporary home folder (see app.ts).
 * With ABA_SCREENSHOTS_DIR set, the tests save screenshots of each state there.
 */

const CLAUDE_KEY = "sk-ant-api03-e2e-key-not-real-000000000000";
const shots = process.env.ABA_SCREENSHOTS_DIR;
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

async function screenshot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

const SOURCE = {
  id: "0d3c6a52-8a3e-4b8f-9d0e-6c1f2a7b5e44",
  kind: "text",
  type: "cde",
  title: "CDE, invented",
  addedAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  text: "Invented CDE notes for a child who does not exist. Single-word requests; pulls an adult to the refrigerator.",
};

/** Seeds the invented case with one pasted source, starts the app with Claude faked and connected, and opens a section. */
async function openSection(launch: (options?: { language?: "en" | "es" }) => Promise<ElectronApplication>, home: string, sectionId: string, language: "en" | "es" = "en", stub: { msPerChunk?: number; consistency?: string } = {}) {
  const casesFolder = defaultCasesFolder(home);
  seedCase(casesFolder, SAMPLE_CASE.label, { ...SAMPLE_CASE, sources: [SOURCE] });
  const app = await launch({ language });
  await stubDrafting(app, { claudeKey: CLAUDE_KEY, ...stub });
  const page = await firstScreen(app);
  const saved = await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), CLAUDE_KEY);
  expect(saved).toEqual({ outcome: "saved" });
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/${sectionId}`);
  return { app, page, caseFile: path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json") };
}

/** A section as the case's data file holds it (none before the case is first saved with sections). */
const sectionData = (caseFile: string, id: string) => (JSON.parse(readFileSync(caseFile, "utf8")).sections ?? {})[id];
/**
 * Opens today's notes from the foot of the sidebar (owner's decision T4), unless they are
 * open already. A panel still sliding closed (Escape, a press outside) is not open: Base UI
 * marks it data-closed at once, so the helper waits for it to be gone, then opens it again.
 */
async function openNotes(page: Page) {
  const box = page.getByTestId("session-notes");
  const panel = box.locator("xpath=ancestor::*[@role='dialog'][1]");
  if ((await box.isVisible()) && (await panel.getAttribute("data-open")) !== null) return box;
  await expect(box).toBeHidden();
  await page.getByTestId("notes-open").click();
  await expect(panel).toHaveAttribute("data-open", "");
  await expect(box).toBeVisible();
  return box;
}

/** The version menu beside the title (owner's decision T3): "Version 2 of 3". */
const versionMenu = (page: Page) => page.getByTestId("version-menu");

/** The version shown, as the version menu names it ("Version 2 of 3", "Versión 2 de 3"). */
async function expectVersion(page: Page, number: number, options: { timeout?: number; language?: "en" | "es" } = {}) {
  const words = options.language === "es" ? `Versión ${number} de` : `Version ${number} of`;
  await expect(versionMenu(page)).toContainText(words, { timeout: options.timeout });
}

/** Picks a version in the version menu. */
async function showVersion(page: Page, number: number) {
  await versionMenu(page).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^v${number} ·`) }).click();
  await expectVersion(page, number);
}

/** How many versions the section has, as the version menu says it ("of 3"). */
async function expectVersionCount(page: Page, total: number, options: { timeout?: number } = {}) {
  await expect(versionMenu(page)).toHaveText(new RegExp(`of ${total}$`), options);
}

/** A version's line in the version menu (the menu opened, then closed again with Escape). */
async function expectInMenu(page: Page, line: RegExp) {
  await versionMenu(page).click();
  await expect(page.getByRole("menuitemradio", { name: line })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

/** The start panel of an empty section (item 157, PR 4: one mode, no "By hand / With the AI" choice). */
const pasteOrType = (page: Page) => page.getByRole("button", { name: /^(Paste or type|Pegar o escribir)$/ });
const draftWithAi = (page: Page) => page.getByRole("button", { name: /^(Draft with the AI|Redactar con la IA)$/ });
const done = (page: Page) => page.getByTestId("section-done");
const ASK = "What do you want to change?";

const sidebarItem = (page: Page, title: string, language: "en" | "es" = "en") => page.getByRole("navigation", { name: language === "en" ? "Sections" : "Secciones" }).getByRole("link", { name: new RegExp(title.replace("/", "\\/")) });

test("draft a section, change one paragraph, ask for changes, go back, approve and copy for ABA Matrix", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "medical-necessity");
  await expect(heading(page)).toHaveText("Medical Necessity Criteria");
  // The quiet line above every screen (T9, PR 5): the trial notice is gone.
  await expect(page.getByTestId("privacy-bar")).toHaveText("Sent without identifying details");
  await expect(page.getByTestId("not-ready-notice")).toHaveCount(0);
  // One start panel (item 157, PR 4): her text and the AI's draft side by side, no "By hand / With the AI" choice.
  await expect(page.getByRole("heading", { name: "Start this section" })).toBeVisible();
  await expect(pasteOrType(page)).toBeVisible();
  await expect(draftWithAi(page)).toBeVisible();
  await expect(page.getByTestId("two-ways")).toHaveCount(0);
  await expect(page.getByTestId("state-chip")).toHaveText("Not started");
  await expect(page.getByTestId("header-eyebrow")).toHaveText("Report · section 2 of 11");
  await screenshot(page, "section-1-start-en");

  await setDraftingSpeed(app, 15);
  await draftWithAi(page).click();
  await expect(page.getByTestId("streaming-text")).toContainText("Medical necessity for ABA services");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByTestId("state-chip")).toHaveText("The AI is writing");
  await screenshot(page, "section-2-writing-en");
  await setDraftingSpeed(app, 0);

  const view = page.getByTestId("section-view");
  await expect(view).toContainText("ABA will teach functional communication requests", { timeout: 20_000 });
  await expectVersion(page, 1);
  await expect(page.getByTestId("state-chip")).toHaveText("AI draft");
  const checks = page.getByTestId("section-checks");
  await expect(checks).toContainText("Missing detail: percentile rank, not on the score report");
  await expect(checks).toContainText("Nothing to compare yet");
  await expect(sidebarItem(page, "Medical Necessity Criteria")).toContainText("v1");

  // Mark the second paragraph and ask for a change to it alone.
  const paragraphs = view.getByRole("button");
  const before = await paragraphs.allTextContents();
  await paragraphs.nth(1).click();
  await page.getByLabel("Change paragraph 2").fill("explain what the score means for the family");
  await screenshot(page, "section-3-paragraph-en");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await expectVersion(page, 2, { timeout: 20_000 });
  const after = await view.getByRole("button").allTextContents();
  expect(after[0]).toBe(before[0]);
  expect(after[2]).toBe(before[2]);
  expect(after[1]).toContain("well below those of most children his age");
  await expect(page.getByText(/v2: paragraph 2: “explain what the score means for the family”/)).toBeVisible();

  // Ask for changes in her own words.
  await page.getByLabel(ASK).fill("mention that the school started the communication plan");
  await page.getByRole("button", { name: "Correct", exact: true }).click();
  await expectVersion(page, 3, { timeout: 20_000 });
  await expect(view).toContainText("The school reports that his communication plan is now in place.");
  await screenshot(page, "section-4-versions-en");

  // Back to version 1: nothing is lost.
  await showVersion(page, 1);
  await expect(view).not.toContainText("well below");
  expect(sectionData(caseFile, "medical-necessity").versions.map((v: { kind: string }) => v.kind)).toEqual(["draft", "paragraph", "change"]);

  // Approve version 3, then copy it (P2): Copy is secondary until the approval, then the primary.
  await showVersion(page, 3);
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(sidebarItem(page, "Medical Necessity Criteria")).toContainText("Approved");
  await expect(page.getByTestId("state-chip")).toHaveText("Approved");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Copy for ABA Matrix" }).click();
  // A [MISSING] is still in it: the copy asks first, naming it (item 178).
  await expect(page.getByRole("alertdialog").getByTestId("copy-guard-missing")).toHaveText("percentile rank, not on the score report");
  await page.getByRole("alertdialog").getByRole("button", { name: "Copy anyway" }).click();
  await expect(page.getByTestId("copied-line")).toHaveText(
    "Copied with 1 detail to complete: look for [MISSING: …] when you paste. Paste it into ABA Matrix, in “Medical Necessity Criteria”. Next: Strengths and Weaknesses",
  );
  // A screen reader hears the same, from the screen's one live region (UX-3 review round 1, S2).
  await expect(page.getByTestId("section-announcer")).toHaveText(
    "Copied with 1 detail to complete: look for [MISSING: …] when you paste. Paste it into ABA Matrix, in “Medical Necessity Criteria”. Next: Strengths and Weaknesses",
  );
  await expect(page.getByTestId("state-chip")).toHaveText("Copied");
  // The section is done: "Next step" is the rail's first part, and its button the screen's primary.
  await expect(page.getByTestId("next-step")).toHaveAttribute("data-primary", "true");
  // The copy button she pressed is gone: the focus is on that primary, not lost (UX-3 review round 1, S3).
  await expect(page.getByTestId("next-step").getByRole("link", { name: "Open the section" })).toBeFocused();
  const copied = await app.evaluate(async ({ clipboard }) => clipboard.readText());
  expect(copied).toContain("The school reports that his communication plan is now in place.");
  expect(copied.split("\n\n")).toHaveLength(3);
  await screenshot(page, "section-5-approved-en");

  const stored = sectionData(caseFile, "medical-necessity");
  expect(stored.approvedVersion).toBe(3);
  // The copy is marked in the case (owner's decision T8): the version copied, and when.
  expect(stored.copiedVersion).toBe(3);
  expect(Date.parse(stored.copiedAt)).toBeGreaterThan(0);
  // Every request about a case is de-identified (T9, PR 4), an empty client sheet included.
  expect(stored.versions[0].generation.deidentified).toBe(true);
  expect(JSON.parse(readFileSync(caseFile, "utf8")).schemaVersion).toBe(14);
  // Every request went to the faked Claude: the draft and two changes (no check: no other section of hers yet).
  const log = await draftingStubLog(app);
  expect(log.requests.filter((r) => r.url.includes("/v1/messages"))).toHaveLength(3);
});

test("pick up a section she already wrote, improve it, and draft another that builds on it (Spanish)", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "background-information", "es");
  // The quiet line above every screen, in Spanish (T9, PR 5).
  await expect(page.getByTestId("privacy-bar")).toHaveText("Se envía sin identificar");
  await expect(page.getByTestId("not-ready-notice")).toHaveCount(0);
  await pasteOrType(page).click();
  const herText = "The child is a 4-year-old boy who lives at home with his parents.\n\nSpanish and English are spoken at home.";
  await page.getByTestId("section-text").fill(herText);
  await screenshot(page, "section-6-paste-es");
  await done(page).click();
  await expect(page.getByTestId("section-view")).toContainText("Spanish and English are spoken at home.");
  await expect(sidebarItem(page, "Background Information", "es")).toContainText("Tuya");
  expect(sectionData(caseFile, "background-information").versions[0]).toMatchObject({ number: 1, kind: "hers", text: herText });

  // Her standing instructions and today's notes.
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/medical-necessity`);
  await page.getByTestId("section-instructions").fill("Cada área con su puntaje, un ejemplo de casa y uno de la escuela.");
  await (await openNotes(page)).fill("La mamá confirmó hoy que la escuela ya aplica el plan de comunicación.");
  await page.getByTestId("session-notes").blur();
  await draftWithAi(page).click();
  const view = page.getByTestId("section-view");
  await expect(view).toContainText("ABA will teach", { timeout: 20_000 });
  await expect(page.getByTestId("section-checks")).toContainText("No contradice tus secciones", { timeout: 20_000 });
  await screenshot(page, "section-7-draft-es");
  const log = await draftingStubLog(app);
  const bodies = log.requests.filter((r) => r.url.includes("/v1/messages")).map((r) => r.body ?? "");
  expect(bodies[0]).toContain("<bcba-sections>");
  expect(bodies[0]).toContain("The child is a 4-year-old boy who lives at home with his parents.");
  expect(bodies[0]).toContain("Cada área con su puntaje");
  expect(bodies[0]).toContain("La mamá confirmó hoy");
  expect(bodies[1]).toContain("Consistency check");

  // Improve hers: a new version beside it; hers stays.
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/background-information`);
  await expect(page.getByTestId("section-view")).toContainText("Spanish and English are spoken at home.");
  await page.getByLabel("¿Qué quieres cambiar?").fill("más formal");
  await page.getByRole("button", { name: "Corregir", exact: true }).click();
  await expectVersion(page, 2, { timeout: 20_000, language: "es" });
  await screenshot(page, "section-8-versions-es");
  const versions = sectionData(caseFile, "background-information").versions;
  expect(versions[0].text).toBe(herText);
  expect(versions).toHaveLength(2);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report`);
  await screenshot(page, "section-9-report-es");
});

test("a failed request says what went wrong and offers Try again, which sends the same request again", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  await setDraftingFailures(app, 1);
  await draftWithAi(page).click();
  const failure = page.getByRole("alert").filter({ hasText: "The AI could not finish" });
  await expect(failure).toContainText("The AI could not finish and nothing was saved; your versions are unchanged. The AI refused this request. If it happens again, try the other AI; the technical details say why.");
  await expect(failure.getByRole("link", { name: "Open Settings" })).toHaveCount(0);
  // A refused request can be sent again (another try may not be refused): Try again is offered.
  // The provider's own words wait under "Technical details", in English (owner's decision T11).
  const details = failure.getByTestId("section-error-details");
  await expect(details).toBeHidden();
  await failure.getByText("Technical details", { exact: true }).click();
  await expect(details).toContainText("stubbed failure");
  await expect(details).toHaveAttribute("lang", "en");
  await screenshot(page, "section-10-failed-en");
  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("section-view")).toContainText("ABA will teach", { timeout: 20_000 });
  await expect(failure).toHaveCount(0);
  expect(sectionData(caseFile, "crisis-plan").versions.map((v: { kind: string }) => v.kind)).toEqual(["draft"]);
  const log = await draftingStubLog(app);
  const drafts = log.requests.filter((r) => r.url.includes("/v1/messages")).map((r) => r.body ?? "");
  expect(drafts).toHaveLength(2);
  expect(drafts[1]).toBe(drafts[0]);
});

test("a key the provider no longer accepts says so in Spanish, with its way out in Settings", async ({ launch, home }) => {
  const { app, page } = await openSection(launch, home, "crisis-plan", "es");
  await setDraftingFailures(app, 1, 401);
  await draftWithAi(page).click();
  const failure = page.getByRole("alert").filter({ hasText: "La IA no pudo terminar" });
  await expect(failure).toContainText("La IA no pudo terminar y no se guardó nada; tus versiones siguen igual. La conexión con la IA ya no funciona. Vuelve a conectarla en Ajustes.");
  // The provider's words stay under "Detalles técnicos" until she opens it.
  await expect(failure.getByTestId("section-error-details")).toBeHidden();
  await expect(failure.getByText("Detalles técnicos", { exact: true })).toBeVisible();
  // A key no longer accepted: sending it again cannot work, so there is no "Volver a intentar" (UX-2 follow-up).
  await expect(failure.getByRole("button", { name: "Volver a intentar" })).toHaveCount(0);
  // One way out, not two (UX-3 review round 1, B2): the key is no longer connected, so the start panel's
  // "Conectar la IA" leads to Ajustes, and the error box has no "Abrir Ajustes" of its own.
  const start = page.getByTestId("section-start");
  await expect(start.getByRole("link", { name: "Conectar la IA" })).toBeVisible();
  await expect(failure.getByRole("link", { name: "Abrir Ajustes" })).toHaveCount(0);
  await start.getByRole("link", { name: "Conectar la IA" }).click();
  await expect(page.locator("#page-title")).toHaveText("Ajustes");
});

test("stopping a draft saves nothing and says so; without an AI connected, drafting points to Settings", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan", "en", { msPerChunk: 200 });
  await draftWithAi(page).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Stopped. Nothing was saved; your versions are unchanged.")).toBeVisible();
  // She can start again, either way.
  await expect(draftWithAi(page)).toBeEnabled();
  await expect(pasteOrType(page)).toBeVisible();
  expect(sectionData(caseFile, "crisis-plan")).toBeUndefined();

  await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.removeClaudeKey());
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/risk-assessment`);
  // One start panel, no "By hand / With the AI" choice (item 157, PR 4): the AI's button reads "Connect the AI" and leads to Settings (P7).
  const start = page.getByTestId("section-start");
  await expect(page.getByTestId("two-ways")).toHaveCount(0);
  await expect(start).toContainText("Connect the AI in Settings to have it draft, complete or correct this section.");
  await expect(pasteOrType(page)).toBeVisible();
  await expect(draftWithAi(page)).toHaveCount(0);
  await start.getByRole("link", { name: "Connect the AI" }).click();
  await expect(page.locator("#page-title")).toHaveText("Settings");
  void app;
});

test("Improve it with the AI from an edit sends what she has on screen at that moment, as her text (UX-3 review round 1, S1)", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  await draftWithAi(page).click();
  await expect(page.getByTestId("section-view")).toContainText("ABA will teach", { timeout: 20_000 });
  await expect(page.getByTestId("section-checks")).not.toContainText("Checking", { timeout: 20_000 });
  await page.getByRole("button", { name: "Edit by hand" }).click();
  const box = page.getByTestId("section-text");
  const improve = page.getByTestId("improve-from-editor");
  // The AI's draft, untouched, is not her text: there is nothing of hers to improve yet.
  await expect(improve).toBeDisabled();
  const hers = `${await box.inputValue()}\n\nHer correction, typed by hand just now.`;
  await box.fill(hers);
  // At once, inside the typing pause: nothing of this editing pass is saved yet.
  await improve.click();
  await expectVersion(page, 3, { timeout: 20_000 });
  const versions = sectionData(caseFile, "crisis-plan").versions as { number: number; kind: string; text: string; basedOn: number | null }[];
  expect(versions.map((v) => v.kind)).toEqual(["draft", "edited", "improve"]);
  // Her edit is kept as she typed it, and the improvement is built on it, not on the AI's draft.
  expect(versions[1].text).toBe(hers);
  expect(versions[2].basedOn).toBe(2);
  const log = await draftingStubLog(app);
  const bodies = log.requests.filter((r) => r.url.includes("/v1/messages")).map((r) => r.body ?? "");
  expect(bodies.some((body) => body.includes("Her correction, typed by hand just now."))).toBe(true);
});

test("Complete it with the AI (item 157, PR 4): offered next to Improve and under any version; her text is sent and the result is a new version", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  // One start panel: no two ways to choose between.
  await expect(page.getByTestId("section-start")).toBeVisible();
  await expect(page.getByTestId("two-ways")).toHaveCount(0);
  await pasteOrType(page).click();
  // Nothing written yet: the editor offers the normal draft; Complete waits for text.
  await expect(page.getByTestId("draft-from-editor")).toBeEnabled();
  await expect(page.getByTestId("complete-from-editor")).toHaveCount(0);
  const box = page.getByTestId("section-text");
  await box.fill("Her own invented paragraph about the crisis plan, typed by hand.");
  const complete = page.getByTestId("complete-from-editor");
  await expect(complete).toBeEnabled();
  await expect(page.getByTestId("improve-from-editor")).toBeVisible();
  await complete.click();
  await expectVersion(page, 2, { timeout: 20_000 });
  const versions = sectionData(caseFile, "crisis-plan").versions as { number: number; kind: string; text: string; basedOn: number | null }[];
  expect(versions.map((v) => v.kind)).toEqual(["hers", "complete"]);
  expect(versions[0].text).toBe("Her own invented paragraph about the crisis plan, typed by hand.");
  expect(versions[1].basedOn).toBe(1);
  const log = await draftingStubLog(app);
  const bodies = log.requests.filter((r) => r.url.includes("/v1/messages")).map((r) => r.body ?? "");
  expect(bodies.some((body) => body.includes("Complete request") && body.includes("typed by hand"))).toBe(true);
  // Under the version: Edit by hand, Complete and Correct, always together.
  await expect(page.getByTestId("complete-section")).toBeEnabled();
  await expect(page.getByTestId("composer").getByRole("button", { name: "Correct" })).toBeVisible();
});

test("her edits, instructions and notes survive a restart; the file keeps every version", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "generalization-and-maintenance");
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Generalization paragraph.\n\nMaintenance paragraph.");
  await done(page).click();
  await page.getByRole("button", { name: "Edit by hand" }).click();
  await page.getByTestId("section-text").fill("Generalization paragraph, edited.\n\nMaintenance paragraph.");
  await done(page).click();
  await expect(page.getByTestId("section-view")).toContainText("edited.");
  await page.getByTestId("section-instructions").fill("Two paragraphs, examples from this child's goals.");
  await (await openNotes(page)).fill("Invented note.");
  await page.getByTestId("session-notes").blur();
  await expect(page.getByText("Remembered for all your cases.")).toBeVisible();
  await app.close();

  const again = await launch();
  const page2 = await firstScreen(again);
  await goTo(page2, `/cases/${SAMPLE_CASE.id}/report/generalization-and-maintenance`);
  await expect(page2.getByTestId("section-view")).toContainText("Generalization paragraph, edited.");
  await expectVersion(page2, 2);
  await expectVersionCount(page2, 2);
  await expect(page2.getByTestId("section-instructions")).toHaveValue("Two paragraphs, examples from this child's goals.");
  await expect(await openNotes(page2)).toHaveValue("Invented note.");
  expect(sectionData(caseFile, "generalization-and-maintenance").versions.map((v: { kind: string }) => v.kind)).toEqual(["hers", "edited"]);
});

test("today's notes: closed right after typing, opened again and added to, nothing is lost; a new session archives them", async ({ launch, home }) => {
  const { page, caseFile } = await openSection(launch, home, "crisis-plan");
  const notes = await openNotes(page);
  await notes.fill("The mother said the school changes its schedule.");
  // Closed at once, inside the typing pause: the same box opens again on the same text (UX-1 review, S1).
  await page.keyboard.press("Escape");
  await expect(notes).toBeHidden();
  await openNotes(page);
  await expect(notes).toHaveValue("The mother said the school changes its schedule.");
  // The caret is after what she wrote, so typing at once adds to it (UX-1 review, M5).
  await page.keyboard.type(" Call on Monday.");
  // A press outside closes the panel too, and still reaches what was pressed.
  await heading(page).click();
  await expect(notes).toBeHidden();
  await expect.poll(() => caseJson(caseFile).sessionNotes?.text).toBe("The mother said the school changes its schedule. Call on Monday.");
  await expect(page.getByTestId("notes-open")).toContainText("Today's notes");

  // A new session keeps today's notes in the case and empties the box; nothing is deleted.
  await openNotes(page);
  await expect(page.getByText("Today's notes are kept in the case; the AI stops using them.")).toBeVisible();
  await page.getByRole("button", { name: "Start a new session" }).click();
  await expect(notes).toHaveValue("");
  await expect.poll(() => caseJson(caseFile).sessionNotes).toBeUndefined();
  expect(caseJson(caseFile).sessionNotesArchive.map((archived: { text: string }) => archived.text)).toEqual(["The mother said the school changes its schedule. Call on Monday."]);
  await notes.fill("A new day.");
  await notes.blur();
  await expect.poll(() => caseJson(caseFile).sessionNotes?.text).toBe("A new day.");
  expect(caseJson(caseFile).sessionNotesArchive).toHaveLength(1);
});

test("today's notes: a save that fails is said on the notes button on every screen of the case until it is saved", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { page, caseFile } = await openSection(launch, home, "crisis-plan");
  const caseFolder = path.dirname(caseFile);
  const button = page.getByTestId("notes-open");
  chmodSync(caseFolder, 0o555);
  try {
    const notes = await openNotes(page);
    await notes.fill("Not saved yet.");
    await page.keyboard.press("Escape");
    await expect(button).toContainText("Not saved");
    // On the case map, which shows no list of failures of its own, the button still says so.
    await goTo(page, `/cases/${SAMPLE_CASE.id}/case-map`);
    await expect(button).toContainText("Not saved");
    // In the panel: what she typed, and Try again.
    await openNotes(page);
    await expect(notes).toHaveValue("Not saved yet.");
    // The box saves when it loses focus: leave it while the folder is still read-only, so
    // that save fails too and Try again stays (otherwise the click itself would save it).
    await notes.blur();
    const panel = page.getByRole("dialog", { name: "Today's notes" });
    await expect(panel.getByRole("alert")).toBeVisible();
    chmodSync(caseFolder, 0o755);
    await panel.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => caseJson(caseFile).sessionNotes?.text).toBe("Not saved yet.");
    await expect(button).not.toContainText("Not saved");
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

/* Review round 1 */

async function reloadWindow(app: ElectronApplication, page: Page) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload());
  await page.waitForEvent("load");
  await expect(heading(page)).toBeVisible();
}

test("B3: what she typed in a section that could not be saved is still there after a reload, and Try again saves it", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  const caseFolder = path.dirname(caseFile);
  await pasteOrType(page).click();
  chmodSync(caseFolder, 0o555);
  try {
    await page.getByTestId("section-text").fill("Typed while the folder refused.");
    await page.getByTestId("section-text").blur();
    const notice = page.getByText("What you typed in this section could not be saved. It is kept");
    await expect(notice).toBeVisible();
    await reloadWindow(app, page);
    // The page starts again with nothing in memory: the main process still has the text and the failure.
    await expect(notice).toBeVisible();
    chmodSync(caseFolder, 0o755);
    // The editor is open again with what she typed (review round 2): Try again saves it, and she can go on.
    await expect(page.getByTestId("section-text")).toHaveValue("Typed while the folder refused.");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(notice).toBeHidden();
    expect(sectionData(caseFile, "crisis-plan").versions[0].text).toBe("Typed while the folder refused.");
    await done(page).click();
    await expect(page.getByTestId("section-view")).toContainText("Typed while the folder refused.");
    expect(sectionData(caseFile, "crisis-plan").versions).toHaveLength(1);
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

test("M3 and M6: lines pasted with single line breaks can become paragraphs; the copy says which version it copied", async ({ launch, home }) => {
  const { app, page, caseFile } = await openSection(launch, home, "environmental-changes");
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Para one.\nPara two.\nPara three.");
  await expect(page.getByTestId("lines-notice")).toBeVisible();
  await page.getByRole("button", { name: "Treat each line as a paragraph" }).click();
  await expectVersion(page, 2);
  await expect(page.getByTestId("section-view").getByRole("button")).toHaveCount(3);
  const versions = sectionData(caseFile, "environmental-changes").versions;
  expect(versions.map((v: { text: string }) => v.text)).toEqual(["Para one.\nPara two.\nPara three.", "Para one.\n\nPara two.\n\nPara three."]);

  // Approve version 2, look back at version 1, copy: the line says so plainly.
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByTestId("state-chip")).toHaveText("Approved");
  await showVersion(page, 1);
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByTestId("copied-line")).toContainText("Copied. Paste it into ABA Matrix, in “Environmental Changes”. You copied version 1, not the approved one (version 2).");
  expect(await app.evaluate(async ({ clipboard }) => clipboard.readText())).toBe("Para one.\nPara two.\nPara three.");
  await expectInMenu(page, /^v2 ·.*approved/);
});

test("her style in the checks (questionnaire of 2026-11-27): a long dash and an acronym not written in full are listed", async ({ launch, home }) => {
  const { page } = await openSection(launch, home, "environmental-changes");
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Leo moved to a new classroom in the fall—his teacher reports more crying at drop-off.\n\nHis IEP lists a visual schedule for transitions.");
  const checks = page.getByTestId("section-checks");
  await expect(checks).toContainText("Your style");
  const writing = page.getByTestId("section-writing");
  await expect(writing).toContainText("A long dash (—) inside a sentence: you use a comma, a colon or a new sentence.");
  await expect(writing).toContainText("IEP is not written in full the first time in this section.");
});

/*
 * M6 on a slow disk (the Windows runner, dev run 45149934208): she approves version 2,
 * then picks version 1 and copies it before the answers are back. The main process does
 * each call in the order she made them; only the answers come back late: the approval's,
 * or every one of them. The clipboard is recorded, never the system's.
 */
const SLOW_ANSWERS = {
  "the approval's answer": ["sections:approve"],
  "every answer": ["sections:approve", "sections:set-current", "sections:copy"],
};
for (const [late, channels] of Object.entries(SLOW_ANSWERS)) {
  test(`M6 on a slow disk, ${late} late: approve, then version 1 at once; she stays on version 1, and the copy names the approved version`, async ({ launch, home }) => {
    const { app, page, caseFile } = await openSection(launch, home, "environmental-changes");
    await app.evaluate(({ clipboard }) => {
      const g = globalThis as unknown as { copied: string[] };
      g.copied = [];
      clipboard.writeText = async (text) => {
        g.copied.push(text);
      };
    });
    await pasteOrType(page).click();
    await page.getByTestId("section-text").fill("Para one.\nPara two.\nPara three.");
    await page.getByRole("button", { name: "Treat each line as a paragraph" }).click();
    await expectVersion(page, 2);

    const releases: Array<() => Promise<void>> = [];
    for (const channel of channels) releases.push(await holdAnswers(app, channel));
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await showVersion(page, 1);
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { copied: string[] }).copied)).toEqual(["Para one.\nPara two.\nPara three."]);

    for (const release of releases) await release();
    // One more call to the main process: its answer comes after the held ones, so the screen has had them.
    await page.evaluate(([caseId, sectionId]) => (globalThis as unknown as { aba: AbaApi }).aba.getSection(caseId, sectionId as "environmental-changes"), [SAMPLE_CASE.id, "environmental-changes"]);
    await expectVersion(page, 1);
    await expect(page.getByTestId("copied-line")).toContainText("You copied version 1, not the approved one (version 2).");
    await expectInMenu(page, /^v2 ·.*approved/);
    expect(sectionData(caseFile, "environmental-changes")).toMatchObject({ approvedVersion: 2, currentVersion: 1 });
  });
}

/*
 * Answers that come back out of order (review of PR #15, B1 and N1): the main process
 * saves each change in the order she made it, but the answers can come back in another
 * order (each is read again after its save, outside the case's queue). An older snapshot
 * that comes back last must change nothing on screen: not the approval, not the versions.
 */

/** The section with two versions: hers with single line breaks (1), and each line a paragraph (2, shown). */
async function twoVersions(launch: Parameters<typeof openSection>[0], home: string) {
  const opened = await openSection(launch, home, "environmental-changes");
  const { page } = opened;
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Para one.\nPara two.\nPara three.");
  await page.getByRole("button", { name: "Treat each line as a paragraph" }).click();
  await expectVersion(page, 2);
  return opened;
}

/** One more call to the main process: its answer comes after every answer released before it, so the screen has had them. */
async function settle(page: Page) {
  await page.evaluate(([caseId, sectionId]) => (globalThis as unknown as { aba: AbaApi }).aba.getSection(caseId, sectionId as "environmental-changes"), [SAMPLE_CASE.id, "environmental-changes"]);
}

test("out of order: version 1, then Approve at once, the version's answer last; the approval stays shown", async ({ launch, home }) => {
  const { app, page, caseFile } = await twoVersions(launch, home);
  const release = await holdAnswers(app, "sections:set-current");
  await showVersion(page, 1);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copy for ABA Matrix" })).toBeVisible();
  expect(sectionData(caseFile, "environmental-changes")).toMatchObject({ approvedVersion: 1, currentVersion: 1 });

  await release();
  await settle(page);
  await expect(page.getByRole("button", { name: "Copy for ABA Matrix" })).toBeVisible();
  // The chip in the header, the version menu, and the section's line in the sidebar.
  await expect(page.getByTestId("state-chip")).toHaveText("Approved");
  await expectVersion(page, 1);
  await expectInMenu(page, /^v1 ·.*approved/);
  await expect(sidebarItem(page, "Environmental Changes")).toContainText("Approved");
});

test("out of order: Approve version 1, then each line a paragraph at once, the approval's answer last; version 3 stays, unapproved", async ({ launch, home }) => {
  const { app, page, caseFile } = await twoVersions(launch, home);
  await showVersion(page, 1);
  await settle(page);
  const release = await holdAnswers(app, "sections:approve");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("button", { name: "Treat each line as a paragraph" }).click();
  await expectVersion(page, 3);
  // The new version took the approval away (she approves again).
  const stored = sectionData(caseFile, "environmental-changes");
  expect(stored.versions).toHaveLength(3);
  expect(stored.approvedVersion ?? null).toBeNull();

  await release();
  await settle(page);
  await expectVersion(page, 3);
  await expectVersionCount(page, 3);
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await expect(page.getByTestId("state-chip")).not.toHaveText("Approved");
  await expect(sidebarItem(page, "Environmental Changes")).not.toContainText("Approved");
});

test("out of order: version 1, then ask for changes; the version's answer after the new version is saved never hides it", async ({ launch, home }) => {
  const { app, page, caseFile } = await twoVersions(launch, home);
  const release = await holdAnswers(app, "sections:set-current");
  await showVersion(page, 1);
  await page.getByLabel(ASK).fill("mention that the school started the communication plan");
  await page.getByRole("button", { name: "Correct", exact: true }).click();
  await expectVersion(page, 3, { timeout: 20_000 });
  expect(sectionData(caseFile, "environmental-changes")).toMatchObject({ currentVersion: 3 });

  await release();
  await settle(page);
  await expectVersion(page, 3);
  await expectVersionCount(page, 3);
  await expect(page.getByTestId("section-view")).toContainText("The school reports that his communication plan is now in place.");
});

/*
 * A check's save that overtakes her answer (review 2 of PR #15, R2-1): during "Check
 * again" she picks version 1 and makes a new version from it; the check saves after her
 * change, and its news comes back before her answer. Her answer is then older than the
 * snapshot shown, yet what she just did must be shown: the new version, with her text.
 */

/**
 * Environmental Changes with three versions, the third "Could not be checked" (her
 * Background Information is there to compare), Check again held running (the faked
 * Claude paused), and version 1 shown. Returns what lets the check finish.
 */
async function checkingAgain(launch: Parameters<typeof openSection>[0], home: string) {
  const opened = await openSection(launch, home, "background-information", "en", { consistency: "Maybe." });
  const { app, page } = opened;
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Her own background text.");
  await done(page).click();
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/environmental-changes`);
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Para one.\nPara two.\nPara three.");
  await page.getByRole("button", { name: "Treat each line as a paragraph" }).click();
  await expectVersion(page, 2);
  await page.getByLabel(ASK).fill("mention that the school started the communication plan");
  await page.getByRole("button", { name: "Correct", exact: true }).click();
  await expect(page.getByTestId("section-checks")).toContainText("Could not be checked", { timeout: 20_000 });

  const finishCheck = await pauseDrafting(app);
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByTestId("section-checks")).toContainText("Checking");
  await showVersion(page, 1);
  return { ...opened, finishCheck };
}

/**
 * Her new version 4 is on disk, then the check ends and saves after it. Her answer is held,
 * so only the check's news can bring version 4 to the screen: the version menu says "of 4".
 * While she edits by hand the header has no version menu (UX-3, §3.2), so there the rail's
 * live checks show it: they read the version her editing pass wrote, and version 1 (one
 * paragraph) has a paragraph-count issue her three-paragraph version 4 has not.
 */
async function checkSavedAfterHer(page: Page, caseFile: string, finishCheck: () => Promise<void>, editing = false) {
  await expect.poll(() => sectionData(caseFile, "environmental-changes").versions.length).toBe(4);
  expect(sectionData(caseFile, "environmental-changes")).toMatchObject({ currentVersion: 4 });
  const onePara = "1 paragraphs; the rules ask for 2 to 3.";
  if (editing) await expect(page.getByTestId("section-checks")).toContainText(onePara);
  await finishCheck();
  if (!editing) {
    await expectVersionCount(page, 4, { timeout: 20_000 });
    return;
  }
  await expect(page.getByTestId("section-checks")).not.toContainText(onePara, { timeout: 20_000 });
  // The check's news leaves her where she is: still editing, her text as she typed it.
  await expect(page.getByTestId("section-text")).toHaveValue("Para one.\n\nPara two, edited by her.\n\nPara three.");
}

test("check overtakes: during a check, version 1 then each line a paragraph; the new version is shown", async ({ launch, home }) => {
  const { app, page, caseFile, finishCheck } = await checkingAgain(launch, home);
  const release = await holdAnswers(app, "sections:save-text");
  await page.getByRole("button", { name: "Treat each line as a paragraph" }).click();
  await checkSavedAfterHer(page, caseFile, finishCheck);
  await expect(page.getByTestId("section-checks")).not.toContainText("Checking");

  await release();
  await settle(page);
  // She asked for each line as a paragraph: the file shows version 4; so must the screen.
  await expectVersion(page, 4);
  await expect(page.getByTestId("lines-notice")).toHaveCount(0);
});

test("check overtakes: during a check, she edits version 1's text; after Done her edit is what the screen shows", async ({ launch, home }) => {
  const { app, page, caseFile, finishCheck } = await checkingAgain(launch, home);
  await page.getByRole("button", { name: "Edit by hand" }).click();
  const release = await holdAnswers(app, "sections:save-text");
  await page.getByTestId("section-text").fill("Para one.\n\nPara two, edited by her.\n\nPara three.");
  await checkSavedAfterHer(page, caseFile, finishCheck, true);
  expect(sectionData(caseFile, "environmental-changes").versions[3].text).toBe("Para one.\n\nPara two, edited by her.\n\nPara three.");

  await release();
  await settle(page);
  await done(page).click();
  await expectVersion(page, 4);
  await expect(page.getByTestId("section-view")).toContainText("Para two, edited by her.");
});

/* Review round 2: B3, the kept text goes back in its box */

/** Puts the caret at the end of a text area (Cmd+End does not move it in a macOS text area). */
async function caretAtEnd(field: ReturnType<Page["getByTestId"]>) {
  await field.focus();
  await field.evaluate((element) => {
    const area = element as unknown as { value: string; setSelectionRange(start: number, end: number): void };
    area.setSelectionRange(area.value.length, area.value.length);
  });
}

const caseJson = (caseFile: string) => JSON.parse(readFileSync(caseFile, "utf8"));

test("B3 round 2, notes: after a reload the kept notes are back in the box, and typing after Try again builds on them", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  const caseFolder = path.dirname(caseFile);
  const notes = await openNotes(page);
  await notes.fill("Saved note.");
  await notes.blur();
  await expect.poll(() => caseJson(caseFile).sessionNotes?.text).toBe("Saved note.");
  chmodSync(caseFolder, 0o555);
  try {
    await notes.fill("Saved note. Pre-reload addition the mother told me.");
    await notes.blur();
    const alert = page.getByText("Your notes for this session could not be saved. They are kept");
    await expect(alert).toBeVisible();
    await reloadWindow(app, page);
    await expect(alert).toBeVisible();
    await expect(await openNotes(page)).toHaveValue("Saved note. Pre-reload addition the mother told me.");
    chmodSync(caseFolder, 0o755);
    await page.getByRole("alert").filter({ hasText: "Your notes for this session" }).getByRole("button", { name: "Try again" }).click();
    await expect(alert).toBeHidden();
    expect(caseJson(caseFile).sessionNotes.text).toBe("Saved note. Pre-reload addition the mother told me.");
    // Pressing Try again, outside the notes panel, closed it: it opens again on the saved notes.
    const box = await openNotes(page);
    await caretAtEnd(box);
    await box.pressSequentially(" Later.");
    await box.blur();
    await expect.poll(() => caseJson(caseFile).sessionNotes.text).toBe("Saved note. Pre-reload addition the mother told me. Later.");
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

test("B3 round 2, section text: after a reload the editor reopens with her correction, and her next keystroke builds on it", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  const caseFolder = path.dirname(caseFile);
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Hers v1.");
  await done(page).click();
  await expect(page.getByTestId("section-view")).toContainText("Hers v1.");
  await page.getByRole("button", { name: "Edit by hand" }).click();
  chmodSync(caseFolder, 0o555);
  try {
    await page.getByTestId("section-text").fill("Hers v1. A long correction of the dates, typed before the reload.");
    await page.getByTestId("section-text").blur();
    const alert = page.getByText("What you typed in this section could not be saved. It is kept");
    await expect(alert).toBeVisible();
    await reloadWindow(app, page);
    await expect(alert).toBeVisible();
    // The editor is open again, with her correction, not the text on disk.
    const editor = page.getByTestId("section-text");
    await expect(editor).toHaveValue("Hers v1. A long correction of the dates, typed before the reload.");
    chmodSync(caseFolder, 0o755);
    await caretAtEnd(editor);
    await editor.pressSequentially(" Small fix.");
    await editor.blur();
    await expect(alert).toBeHidden();
    await expect
      .poll(() => sectionData(caseFile, "crisis-plan").versions.map((v: { kind: string; text: string }) => [v.kind, v.text]))
      .toEqual([
        ["hers", "Hers v1."],
        ["edited", "Hers v1. A long correction of the dates, typed before the reload. Small fix."],
      ]);
    expect(await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.listFailedSaves())).toEqual([]);
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

test("B3 round 2, instructions: after a reload the kept instructions are back in the box; Try again saves them and typing builds on them", async ({ launch, home, profile }) => {
  const { app, page } = await openSection(launch, home, "medical-necessity");
  const instructionsFile = path.join(profile, "instructions.json");
  // A folder where the file goes: the app cannot read or write its instructions until it is gone.
  mkdirSync(instructionsFile);
  try {
    const box = page.getByTestId("section-instructions");
    await box.fill("Each area with its score.");
    await box.blur();
    const alert = page.getByText("Your instructions for a section could not be saved. They are kept");
    await expect(alert).toBeVisible();
    await reloadWindow(app, page);
    await expect(alert).toBeVisible();
    await expect(page.getByTestId("section-instructions")).toHaveValue("Each area with its score.");
    rmSync(instructionsFile, { recursive: true, force: true });
    await page.getByRole("alert").filter({ hasText: "Your instructions" }).getByRole("button", { name: "Try again" }).click();
    await expect(alert).toBeHidden();
    const again = page.getByTestId("section-instructions");
    await caretAtEnd(again);
    await again.pressSequentially(" One example from home.");
    await again.blur();
    await expect.poll(() => JSON.parse(readFileSync(instructionsFile, "utf8")).sections["medical-necessity"].text).toBe("Each area with its score. One example from home.");
  } finally {
    rmSync(instructionsFile, { recursive: true, force: true });
  }
});

/* Review round 3: R3-1 */

test("R3-1: deleting text while saves fail never brings the older text back over what she saved (no reload)", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { page, caseFile } = await openSection(launch, home, "crisis-plan");
  const caseFolder = path.dirname(caseFile);
  const notes = await openNotes(page);
  await notes.fill("Start.");
  await notes.blur();
  await expect.poll(() => caseJson(caseFile).sessionNotes?.text).toBe("Start.");
  chmodSync(caseFolder, 0o555);
  try {
    await notes.fill("Mother said A. Teacher said C.");
    await notes.blur();
    await expect(page.getByText("Your notes for this session could not be saved. They are kept")).toBeVisible();
    await notes.fill("Mother said A.");
    await notes.blur();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.listFailedSaves().then((list) => list.map((item) => item.text)))).toEqual(["Mother said A."]);
    chmodSync(caseFolder, 0o755);
    await notes.fill("Mother said A. Grandmother said D.");
    await notes.blur();
    await expect.poll(() => caseJson(caseFile).sessionNotes.text).toBe("Mother said A. Grandmother said D.");
    // The box keeps what she saved: no older snapshot comes back.
    await page.waitForTimeout(300);
    await expect(notes).toHaveValue("Mother said A. Grandmother said D.");
    await caretAtEnd(notes);
    await notes.pressSequentially("!");
    await notes.blur();
    await expect.poll(() => caseJson(caseFile).sessionNotes.text).toBe("Mother said A. Grandmother said D.!");
    expect(await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.listFailedSaves())).toEqual([]);
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

test("R3-1: deleting text while saves fail, then a reload: the box shows her newest text and builds on it", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, caseFile } = await openSection(launch, home, "crisis-plan");
  const caseFolder = path.dirname(caseFile);
  const notes = await openNotes(page);
  await notes.fill("Start.");
  await notes.blur();
  await expect.poll(() => caseJson(caseFile).sessionNotes?.text).toBe("Start.");
  chmodSync(caseFolder, 0o555);
  try {
    await notes.fill("Mother said A. Teacher said C.");
    await notes.blur();
    await notes.fill("Mother said A.");
    await notes.blur();
    const alert = page.getByText("Your notes for this session could not be saved. They are kept");
    await expect(alert).toBeVisible();
    await reloadWindow(app, page);
    const box = await openNotes(page);
    await expect(box).toHaveValue("Mother said A.");
    chmodSync(caseFolder, 0o755);
    await caretAtEnd(box);
    await box.pressSequentially(" Grandmother said D.");
    await box.blur();
    await expect.poll(() => caseJson(caseFile).sessionNotes.text).toBe("Mother said A. Grandmother said D.");
    await expect(alert).toBeHidden();
    await page.waitForTimeout(300);
    await expect(box).toHaveValue("Mother said A. Grandmother said D.");
    await caretAtEnd(box);
    await box.pressSequentially("!");
    await box.blur();
    await expect.poll(() => caseJson(caseFile).sessionNotes.text).toBe("Mother said A. Grandmother said D.!");
    expect(await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.listFailedSaves())).toEqual([]);
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});

/* Review round 4: R4-1 */

test("R4-1: Stop pressed at once, 25 rounds on one screen: the screen and the file always agree", async ({ launch, home }) => {
  const { page, caseFile } = await openSection(launch, home, "background-information");
  // Her own Background Information, so every draft of Medical Necessity is followed by a check.
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Her own background text.");
  await done(page).click();
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/medical-necessity`);
  await expect(heading(page)).toHaveText("Medical Necessity Criteria");
  const versionsOnDisk = () => (sectionData(caseFile, "medical-necessity")?.versions ?? []).length;
  const stopOrSkip = page.getByRole("button", { name: /^(Stop|Skip the check)$/ });
  const stoppedMessage = page.getByText("Stopped. Nothing was saved; your versions are unchanged.");
  const tally = { saved: 0, stopped: 0 };
  // The section has loaded: it shows the two ways to start it.
  await expect(draftWithAi(page)).toBeVisible();
  for (let round = 1; round <= 25; round++) {
    const before = versionsOnDisk();
    if (before > 0) await page.getByLabel(ASK).fill(`round ${round}`);
    // The request, then Stop at once, from inside the page: 0 to 4 ms apart, changing each
    // round, so the Stop lands while preparing, while writing, during the save or after it.
    await page.evaluate(async (delay) => {
      type Button = { textContent: string | null; click(): void };
      const buttons = () => [...(globalThis as unknown as { document: { querySelectorAll(selector: string): Iterable<Button> } }).document.querySelectorAll("button")];
      buttons()
        .find((button) => /^(Draft with the AI|Correct)$/.test((button.textContent ?? "").trim()))
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, delay));
      for (let tries = 0; tries < 200; tries++) {
        const stop = buttons().find((button) => /^(Stop|Skip the check)$/.test((button.textContent ?? "").trim()));
        if (stop) {
          stop.click();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    }, round % 5);
    await expect(stopOrSkip).toHaveCount(0, { timeout: 10_000 });
    const after = versionsOnDisk();
    expect(after === before || after === before + 1, `round ${round}: at most one version`).toBe(true);
    // What the screen shows is what the file holds.
    if (after === 0) await expect(versionMenu(page)).toHaveCount(0);
    else await expectVersionCount(page, after);
    if (after > before) await expect(stoppedMessage, `round ${round}: a saved version is never called not saved`).toHaveCount(0);
    else if (await stoppedMessage.isVisible()) expect(after, `round ${round}`).toBe(before);
    tally[after > before ? "saved" : "stopped"]++;
  }
  // Both outcomes happen over the rounds (the Stop lands before, during or after the write); each one agreed.
  console.log(`R4-1 rounds: ${tally.saved} saved, ${tally.stopped} stopped`);
});

test("L-1: Skip pressed while Check again is still being prepared stops the check", async ({ launch, home, }) => {
  const { app, page, caseFile } = await openSection(launch, home, "background-information", "en", { consistency: "Maybe." });
  await pasteOrType(page).click();
  await page.getByTestId("section-text").fill("Her own background text.");
  await done(page).click();
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/medical-necessity`);
  await draftWithAi(page).click();
  await expect(page.getByTestId("section-checks")).toContainText("Could not be checked", { timeout: 20_000 });
  const before = sectionData(caseFile, "medical-necessity").versions[0].consistency.checkedAt;
  // A slow answer: a Skip that reaches the main process stops it before it ends.
  await setDraftingSpeed(app, 300);
  const clicked = await page.evaluate(async () => {
    type Button = { textContent: string | null; click(): void };
    const buttons = () => [...(globalThis as unknown as { document: { querySelectorAll(selector: string): Iterable<Button> } }).document.querySelectorAll("button")];
    buttons().find((button) => (button.textContent ?? "").trim() === "Check again")?.click();
    // As soon as Skip is drawn, while the check is still being prepared.
    for (let tries = 0; tries < 200; tries++) {
      const skip = buttons().find((button) => (button.textContent ?? "").trim() === "Skip the check");
      if (skip) {
        skip.click();
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return false;
  });
  expect(clicked).toBe(true);
  await expect(page.getByRole("button", { name: "Skip the check" })).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(800);
  expect(sectionData(caseFile, "medical-necessity").versions[0].consistency.checkedAt).toBe(before);
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
});
