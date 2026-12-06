import type { ElectronApplication, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AbaApi } from "../src/shared/api.ts";
import { defaultCasesFolder, draftingStubLog, expect, firstScreen, goTo, reviewSendsByHand, SAMPLE_CASE, seedCase, stubDrafting, test, waitingSendScreen } from "./app.ts";

/*
 * The screen before each send (T9, PR 5; item 62, decision 6), as she meets it: the first request in a case shows it in full;
 * she adds a name with "¿Algo más que ocultar?", lets a listed value go as it is, and sends to the faked Claude; the next
 * request goes with the one-line summary, whose "Revisar" shows what was sent; a new source brings the full screen back; the
 * old "not ready for real client data" notice is gone. Claude is faked inside the main process (stubDrafting): no request
 * leaves the computer. Invented data only.
 */

const CLAUDE_KEY = "sk-ant-api03-e2e-key-not-real-000000000000";
const shots = process.env.ABA_SCREENSHOTS_DIR;

async function screenshot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

const SOURCE = {
  id: "0d3c6a52-8a3e-4b8f-9d0e-6c1f2a7b5e44",
  kind: "text",
  type: "parent-interview",
  title: "Entrevista, inventada",
  addedAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  // "rosa" in lowercase is a caregiver's name that is a common word: listed for her review, not hidden. "Bruna" is on no sheet.
  text: "Invented interview. Valeria Ficticia lives with her mother Rosa Pérez. She likes the rosa color. She swims with Bruna on Saturdays.",
};

const SHEET = { client: { firstName: "Valeria", lastName: "Ficticia" }, caregivers: [{ firstName: "Rosa", lastName: "Pérez", relation: "madre" }] };

/** The invented case at schema 9 with its sheet and one pasted source; the app started in Spanish with Claude faked and connected, on a section. */
async function openCase(launch: (options?: { language?: "en" | "es" }) => Promise<ElectronApplication>, home: string) {
  const casesFolder = defaultCasesFolder(home);
  seedCase(casesFolder, SAMPLE_CASE.label, { ...SAMPLE_CASE, schemaVersion: 9, sources: [SOURCE], sections: {}, clientSheet: { sheet: SHEET, history: [] } });
  const app = await launch({ language: "es" });
  await stubDrafting(app, { claudeKey: CLAUDE_KEY });
  const page = await firstScreen(app);
  await reviewSendsByHand(page);
  const saved = await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), CLAUDE_KEY);
  expect(saved).toEqual({ outcome: "saved" });
  await goTo(page, `/cases/${SAMPLE_CASE.id}/report/background-information`);
  return { app, page, caseFile: path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json") };
}

const messages = async (app: ElectronApplication) => (await draftingStubLog(app)).requests.filter((request) => request.url.includes("/v1/messages"));

test("the first send shows the screen; she adds a name, sends to the mock, and the next request goes with the one-line summary", async ({ launch, home }) => {
  const { app, page, caseFile } = await openCase(launch, home);
  // The notice is gone: one quiet line in its place.
  await expect(page.getByTestId("not-ready-notice")).toHaveCount(0);
  await expect(page.getByTestId("privacy-bar")).toHaveText("Se envía sin identificar");

  await page.getByRole("button", { name: "Redactar con la IA" }).click();
  const screen = waitingSendScreen(page);
  await expect(screen).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Antes de enviar a la IA" })).toBeVisible();
  await expect(screen).toContainText("es el primer envío de este caso");
  const hidden = screen.getByTestId("send-review-hidden");
  await expect(hidden.getByRole("row", { name: /Valeria Ficticia/ }).first()).toContainText("[CLIENT FULL NAME]");
  await expect(hidden).toContainText("Rosa Pérez");
  // "rosa" waits for her: nothing is sent, and "Enviar" says why it is off.
  const listed = screen.getByTestId("send-review-listed");
  await expect(listed).toContainText("«rosa»");
  await expect(screen.getByTestId("send-review-send")).toBeDisabled();
  await expect(screen).toContainText("Decide qué hacer con cada dato de «Revisar» para enviar.");
  expect(await messages(app)).toHaveLength(0);
  await screenshot(page, "send-review-1-first");

  // ¿Algo más que ocultar?: "Bruna", another person. The sheet gains her, and the request is prepared again.
  const more = screen.getByTestId("send-review-more");
  await more.getByLabel("¿Algo más que ocultar?").fill("Bruna");
  await more.getByRole("combobox", { name: /^Es/ }).click();
  await page.getByRole("option", { name: "Otra persona (se guarda en Profesionales)" }).click();
  await more.getByRole("button", { name: "Ocultar" }).click();
  await expect(waitingSendScreen(page).getByTestId("send-review-hidden")).toContainText("Bruna");
  const sheet = JSON.parse(readFileSync(caseFile, "utf8")).clientSheet.sheet;
  expect(sheet.professionals).toEqual([{ firstName: "Bruna" }]);
  expect(await messages(app)).toHaveLength(0);

  // "rosa" may go as it is (one label, pressed or not); then she sends.
  const asIs = waitingSendScreen(page).getByRole("button", { name: "Puede ir tal cual «rosa»" });
  await asIs.click();
  await expect(asIs).toHaveAttribute("aria-pressed", "true");
  await waitingSendScreen(page).getByRole("button", { name: "Enviar sin identificar" }).click();
  await expect(waitingSendScreen(page)).toHaveCount(0);
  await expect(page.getByTestId("version-privacy")).toHaveText("Enviado sin identificar", { timeout: 20_000 });
  const first = await messages(app);
  expect(first).toHaveLength(1);
  for (const value of ["Valeria", "Ficticia", "Pérez", "Bruna"]) expect(first[0].body).not.toContain(value);
  // Her confirmation is in the case, as hashes only.
  const stored = JSON.parse(readFileSync(caseFile, "utf8"));
  expect(stored.schemaVersion).toBe(14);
  expect(JSON.stringify(stored.sendReview)).not.toMatch(/Valeria|Bruna|rosa/);

  // The next request: nothing new, so no screen; the line says how many details were hidden, and "Revisar" shows what was sent.
  await page.getByLabel("Pide cambios a la IA con tus palabras").fill("hazlo más corto");
  await page.getByRole("button", { name: "Crear versión 2" }).click();
  await expect.poll(async () => (await messages(app)).length, { timeout: 20_000 }).toBe(2);
  await expect(waitingSendScreen(page)).toHaveCount(0);
  const bar = page.getByTestId("privacy-bar");
  await expect(bar).toContainText(/Se envía sin identificar · \d+ datos ocultos ·/);
  await screenshot(page, "send-review-2-summary");
  await bar.getByRole("button", { name: "Revisar lo último que se envió en este caso" }).click();
  const sent = page.getByRole("dialog", { name: "Lo que se envió" });
  await expect(sent).toBeVisible();
  await sent.getByRole("button", { name: "Ver el texto tal como se envía" }).click();
  const text = sent.getByTestId("send-review-text");
  await expect(text).toContainText("[CLIENT FULL NAME]");
  await expect(text).not.toContainText("Valeria");
  await sent.getByRole("button", { name: "Cerrar" }).click();
  await expect(sent).toBeHidden();
});

test("a new source brings the full screen back; Cancelar sends nothing", async ({ launch, home }) => {
  const { app, page } = await openCase(launch, home);
  await page.getByRole("button", { name: "Redactar con la IA" }).click();
  await waitingSendScreen(page).getByRole("button", { name: "Puede ir tal cual «rosa»" }).click();
  await waitingSendScreen(page).getByRole("button", { name: "Enviar sin identificar" }).click();
  await expect(page.getByTestId("version-privacy")).toHaveText("Enviado sin identificar", { timeout: 20_000 });
  expect(await messages(app)).toHaveLength(1);

  const added = await page.evaluate(
    ([caseId]) => (globalThis as unknown as { aba: AbaApi }).aba.addTextSource(caseId, { type: "direct-observation", title: "Observación, inventada", text: "Invented observation: Valeria played alone for 10 minutes." }),
    [SAMPLE_CASE.id],
  );
  expect(added.outcome).toBe("saved");
  await page.getByLabel("Pide cambios a la IA con tus palabras").fill("agrega la observación");
  await page.getByRole("button", { name: "Crear versión 2" }).click();
  const screen = waitingSendScreen(page);
  await expect(screen).toBeVisible();
  await expect(screen).toContainText("hay documentos nuevos o cambiados");
  // Her "Puede ir tal cual" on «rosa» holds across a new source: nothing to decide, so "Enviar" is on.
  await expect(screen.getByTestId("send-review-listed")).toHaveCount(0);
  await expect(screen.getByTestId("send-review-send")).toBeEnabled();
  await screen.getByRole("button", { name: "Cancelar" }).click();
  await expect(screen).toHaveCount(0);
  await expect(page.getByText("No se envió nada: lo cancelaste en la pantalla antes de enviar")).toBeVisible();
  expect(await messages(app)).toHaveLength(1);
});
