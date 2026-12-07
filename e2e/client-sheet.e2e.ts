import type { ElectronApplication, Page } from "@playwright/test";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import { defaultCasesFolder, expect, firstScreen, goTo, SAMPLE_CASE, seedCase, test } from "./app.ts";

/*
 * The client sheet (T9, PR 2) as she meets it, in Spanish: the card on Documentos, the form
 * filled in from the keyboard and the mouse, saved as she types, and kept when the app is
 * closed and the case opened again. Every value is invented. Nothing is sent from this screen,
 * and the trial notice is gone (T9, PR 5): a quiet line says what is sent.
 */

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

function caseFile(casesFolder: string) {
  return JSON.parse(readFileSync(path.join(casesFolder, SAMPLE_CASE.label, "aba-case.json"), "utf8"));
}

/** Invented. */
const SHEET = {
  client: { firstName: "Mateo", lastName: "Ficticio Inventado", preferredName: "Teo", dateOfBirth: "2019-03-14" },
  caregiver: { firstName: "Ana", lastName: "Inventada", relation: "madre" },
  address: "4471 SW 12th Terrace, Apt 3, Miami, FL 33135",
  phones: ["(305) 555-0142"],
  ids: ["999888777"],
};

test("the client sheet: filled in on Documentos, saved as she types, and kept after the case is opened again", async ({ launch, home }) => {
  const casesFolder = defaultCasesFolder(home);
  // A version 1 file, as the earliest app wrote it: it opens with an empty sheet.
  seedCase(casesFolder);
  const app = await launch({ language: "es" });
  const page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources`);
  await expect(heading(page)).toHaveText("Documentos");
  // The trial notice is gone (T9, PR 5): the quiet line says what is sent.
  await expect(page.getByTestId("not-ready-notice")).toHaveCount(0);
  await expect(page.getByTestId("privacy-bar")).toHaveText("Se envía sin identificar");

  const card = page.getByTestId("client-sheet-card");
  await expect(card).toContainText("Datos del cliente para ocultar");
  await expect(card).toContainText("Se guarda solo en tu computadora.");
  await card.getByRole("link", { name: "Completar los datos" }).click();
  await expect(heading(page)).toHaveText("Datos del cliente");
  await expect(page.getByTestId("client-sheet-privacy")).toContainText("Nunca se envía a la IA ni a ningún otro lugar.");

  const sheet = page.getByTestId("client-sheet");
  // Each field is reached by its label.
  await sheet.getByRole("textbox", { name: "Nombre", exact: true }).first().fill(SHEET.client.firstName);
  await expect(page.getByTestId("sheet-client-first-name")).toHaveValue(SHEET.client.firstName);
  await page.getByTestId("sheet-client-last-name").fill(SHEET.client.lastName);
  // The full name is shown, built as the core builds it, and not typed.
  await expect(page.getByTestId("sheet-client-full-name")).toHaveValue("Mateo Ficticio Inventado");
  await expect(page.getByTestId("sheet-client-full-name")).toHaveJSProperty("readOnly", true);
  await page.getByTestId("sheet-client-preferred-name").fill(SHEET.client.preferredName);
  await page.getByTestId("sheet-client-dob").fill(SHEET.client.dateOfBirth);

  // A caregiver, from the keyboard: "Agregar un cuidador" puts the focus in the new row.
  await page.getByTestId("sheet-add-caregivers").focus();
  await page.keyboard.press("Enter");
  // One Enter adds one row. Checked before and after the focus: the focus check failed twice
  // in CI (runs 46380136097 on macOS, 46501425745 on Windows) and never locally, so a next
  // failure says whether a second row (even one added late) took the focus or the one row
  // never got it.
  const caregiverRows = page.getByTestId("sheet-caregivers-person");
  await expect(caregiverRows).toHaveCount(1);
  const caregiver = page.getByRole("group", { name: "Cuidador 1" });
  await expect(caregiver.getByTestId("sheet-person-first-name")).toBeFocused();
  await expect(caregiverRows).toHaveCount(1);
  await page.keyboard.type(SHEET.caregiver.firstName);
  await caregiver.getByTestId("sheet-person-last-name").fill(SHEET.caregiver.lastName);
  await caregiver.getByTestId("sheet-person-relation").fill(SHEET.caregiver.relation);

  // An address in its parts: the unit's number alone is enough.
  await page.getByTestId("sheet-add-address").click();
  const address = page.getByRole("group", { name: "Dirección 1" });
  await expect(address.getByTestId("sheet-address-street")).toBeFocused();
  await address.getByTestId("sheet-address-street").fill("4471 SW 12th Terrace");
  await address.getByTestId("sheet-address-unit").fill("3");
  await address.getByTestId("sheet-address-city").fill("Miami");
  await address.getByTestId("sheet-address-state").fill("FL");
  await address.getByTestId("sheet-address-zip").fill("33135");

  await page.getByTestId("sheet-phones").fill(SHEET.phones.join("\n"));
  await page.getByTestId("sheet-ids").fill(SHEET.ids.join("\n"));
  await page.getByTestId("sheet-ids").blur();
  // In aba-case.json, in the core's own shape. Polled: "Todo guardado" can still be the status of the save before the last one (review round 1, should-fix 4).
  await expect.poll(() => caseFile(casesFolder).clientSheet?.sheet).toEqual({
    client: { firstName: "Mateo", lastName: "Ficticio Inventado", preferredName: "Teo", dateOfBirth: "2019-03-14" },
    caregivers: [{ firstName: "Ana", lastName: "Inventada", relation: "madre" }],
    addresses: [SHEET.address],
    phones: SHEET.phones,
    ids: SHEET.ids,
  });
  expect(caseFile(casesFolder).schemaVersion).toBe(14);
  await expect(page.getByText("Todo guardado")).toBeVisible();

  // Closed and opened again: everything is there.
  await app.close();
  const again = await launch({ language: "es" });
  const reopened = await firstScreen(again);
  await goTo(reopened, `/cases/${SAMPLE_CASE.id}/sources`);
  const cardAgain = reopened.getByTestId("client-sheet-card");
  await expect(cardAgain).toContainText("9 datos para ocultar. Se guardan solo en tu computadora.");
  await cardAgain.getByRole("link", { name: "Abrir los datos" }).click();
  await expect(heading(reopened)).toHaveText("Datos del cliente");
  await expect(reopened.getByTestId("sheet-client-first-name")).toHaveValue("Mateo");
  await expect(reopened.getByTestId("sheet-client-last-name")).toHaveValue("Ficticio Inventado");
  await expect(reopened.getByTestId("sheet-client-full-name")).toHaveValue("Mateo Ficticio Inventado");
  await expect(reopened.getByTestId("sheet-client-preferred-name")).toHaveValue("Teo");
  await expect(reopened.getByTestId("sheet-client-dob")).toHaveValue("2019-03-14");
  const caregiverAgain = reopened.getByRole("group", { name: "Cuidador 1" });
  await expect(caregiverAgain.getByTestId("sheet-person-first-name")).toHaveValue("Ana");
  await expect(caregiverAgain.getByTestId("sheet-person-relation")).toHaveValue("madre");
  const addressAgain = reopened.getByRole("group", { name: "Dirección 1" });
  await expect(addressAgain.getByTestId("sheet-address-street")).toHaveValue("4471 SW 12th Terrace");
  await expect(addressAgain.getByTestId("sheet-address-unit")).toHaveValue("3");
  await expect(addressAgain.getByTestId("sheet-address-city")).toHaveValue("Miami");
  await expect(addressAgain.getByTestId("sheet-address-state")).toHaveValue("FL");
  await expect(addressAgain.getByTestId("sheet-address-zip")).toHaveValue("33135");
  await expect(reopened.getByTestId("sheet-phones")).toHaveValue("(305) 555-0142");
  await expect(reopened.getByTestId("sheet-ids")).toHaveValue("999888777");

  // Removing the caregiver puts the focus back on "Agregar un cuidador", and saves.
  await caregiverAgain.getByRole("button", { name: "Quitar el cuidador 1" }).click();
  await expect(reopened.getByTestId("sheet-add-caregivers")).toBeFocused();
  await expect(reopened.getByText("Todo guardado")).toBeVisible();
  await expect.poll(() => caseFile(casesFolder).clientSheet?.sheet.caregivers).toBeUndefined();
  expect(caseFile(casesFolder).clientSheet?.sheet.client.firstName).toBe("Mateo");
});

test("the client sheet: an address the parts cannot give back is shown whole and kept as written", async ({ launch, home }) => {
  const casesFolder = defaultCasesFolder(home);
  const line = "4471 SW 12th Terrace, Apt 3, Miami, Florida";
  seedCase(casesFolder, SAMPLE_CASE.label, { ...SAMPLE_CASE, schemaVersion: 7, sources: [], sections: {}, clientSheet: { sheet: { client: {}, addresses: [line] }, history: [] } });
  const app = await launch({ language: "es" });
  const page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources/client`);
  const address = page.getByRole("group", { name: "Dirección 1" });
  await expect(address.getByTestId("sheet-address-full")).toHaveValue(line);
  await expect(address.getByTestId("sheet-address-street")).toHaveCount(0);
  await page.getByTestId("sheet-phones").fill("(305) 555-0199");
  await page.getByTestId("sheet-phones").blur();
  await expect(page.getByText("Todo guardado")).toBeVisible();
  expect(caseFile(casesFolder).clientSheet?.sheet.addresses).toEqual([line]);
});

async function openSheet(launch: (options?: { language?: "en" | "es" }) => Promise<ElectronApplication>, home: string) {
  const casesFolder = defaultCasesFolder(home);
  seedCase(casesFolder);
  const app = await launch({ language: "es" });
  const page = await firstScreen(app);
  await goTo(page, `/cases/${SAMPLE_CASE.id}/sources/client`);
  await expect(heading(page)).toHaveText("Datos del cliente");
  return { app, page, casesFolder, caseFolder: path.join(casesFolder, SAMPLE_CASE.label) };
}

test("the client sheet: Agregar puts the focus in the new row even when the click comes as a save starts (CI runs 46380136097, 46501425745)", async ({ launch, home }) => {
  const { page } = await openSheet(launch, home);
  const cases = [
    { add: "sheet-add-caregivers", rows: "sheet-caregivers-person", group: "Cuidador 1", first: "sheet-person-first-name" },
    { add: "sheet-add-address", rows: "sheet-address", group: "Dirección 1", first: "sheet-address-street" },
  ];
  for (const [index, { add, rows, group, first }] of cases.entries()) {
    // The heading shows while the sheet still loads: the script below reaches into the form at
    // once, so the form must be there and taking typing first.
    await expect(page.getByTestId("sheet-client-first-name")).toBeEditable();
    await expect(page.getByTestId(add)).toBeEnabled();
    // Something typed and not saved yet, then the field left, which starts its save: both in
    // one task in the page, so the typing pause's own save (600 ms) can never come first.
    // The click lands right after the save's last render ("Todo guardado", which React does
    // not handle as urgent) is on screen and before React has run that render's effects: it
    // runs them first when it handles the click, and they must not use up the new row's focus
    // before the row exists. Should the save not go that way, the test fails here, saying so,
    // rather than passing without the race.
    const clicked = await page.evaluate(
      ([addId, name]) =>
        new Promise<string>((resolve) => {
          const page = globalThis as unknown as {
            document: { querySelector(selector: string): { textContent: string; value: string; focus(): void; click(): void; dispatchEvent(event: unknown): boolean } };
            HTMLInputElement: { prototype: object };
            Event: new (type: string, init: object) => unknown;
            MutationObserver: new (callback: () => void) => { observe(target: unknown, options: object): void; disconnect(): void };
            setTimeout(callback: () => void, ms: number): void;
          };
          const field = page.document.querySelector('[data-testid="sheet-client-first-name"]');
          const button = page.document.querySelector(`[data-testid="${addId}"]`);
          const header = page.document.querySelector("[data-region='header']");
          let saving = false;
          let done = false;
          const observer = new page.MutationObserver(() => {
            if (header.textContent.includes("Guardando…")) saving = true;
            else if (saving && header.textContent.includes("Todo guardado")) {
              observer.disconnect();
              done = true;
              button.click();
              resolve("clicked after the save's render");
            }
          });
          observer.observe(header, { childList: true, characterData: true, subtree: true });
          // As typing does: React reads the value through the input event.
          const setValue = Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, "value")?.set;
          field.focus();
          setValue?.call(field, name);
          field.dispatchEvent(new page.Event("input", { bubbles: true }));
          button.focus();
          page.setTimeout(() => {
            if (done) return;
            observer.disconnect();
            resolve(saving ? "the save never said Todo guardado" : "no save started when the field was left");
          }, 5_000);
        }),
      [add, `Mateo ${index}`] as const,
    );
    expect(clicked).toBe("clicked after the save's render");
    await expect(page.getByTestId(rows)).toHaveCount(1);
    await expect(page.getByRole("group", { name: group }).getByTestId(first)).toBeFocused();
  }
});

test("the client sheet: a date of birth with a 2-digit year is said under the field, kept as typed, and never stops the rest from saving (review round 1, must-fix 1)", async ({ launch, home }) => {
  const { page, casesFolder } = await openSheet(launch, home);
  const dob = page.getByTestId("sheet-client-dob");
  // The order to type it in, as for a document's date.
  await expect(page.getByText(/el orden de fechas de tu computadora/)).toBeVisible();
  await page.getByTestId("sheet-client-first-name").fill("Mateo");
  // What the native field gives for "03/14/19".
  await dob.fill("0019-03-14");
  // Not while she types: once she leaves the field.
  await expect(page.getByTestId("sheet-client-dob-problem")).toHaveCount(0);
  await dob.blur();
  await expect(page.getByTestId("sheet-client-dob-problem")).toContainText("el año va con 4 dígitos");
  await expect(dob).toHaveAttribute("aria-invalid", "true");
  await page.getByTestId("sheet-phones").fill("(305) 555-0142");
  await page.getByTestId("sheet-phones").blur();
  await expect.poll(() => caseFile(casesFolder).clientSheet?.sheet).toEqual({ client: { firstName: "Mateo" }, phones: ["(305) 555-0142"] });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(dob).toHaveValue("0019-03-14");
  // Corrected, it saves and the message goes.
  await dob.fill("2019-03-14");
  await dob.blur();
  await expect.poll(() => caseFile(casesFolder).clientSheet?.sheet.client.dateOfBirth).toBe("2019-03-14");
  await expect(page.getByTestId("sheet-client-dob-problem")).toHaveCount(0);
});

test("the client sheet: a save the disk refuses is kept, comes back in the form after a reload, is said on Documentos, and Try again saves it (review round 1, should-fix 5)", async ({ launch, home }) => {
  test.skip(process.platform === "win32", "a read-only folder is made with POSIX permissions");
  const { app, page, casesFolder, caseFolder } = await openSheet(launch, home);
  chmodSync(caseFolder, 0o555);
  try {
    await page.getByTestId("sheet-client-first-name").fill("Mateo");
    await page.getByTestId("sheet-client-first-name").blur();
    await expect(page.getByRole("alert")).toContainText("No se pudieron guardar estos datos.");
    // A reload: the form shows what she typed, not the empty sheet on disk.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload());
    await page.waitForEvent("load");
    await expect(heading(page)).toHaveText("Datos del cliente");
    await expect(page.getByTestId("sheet-client-first-name")).toHaveValue("Mateo");
    await expect(page.getByRole("alert")).toBeVisible();
    // Documentos says a change to the sheet is not saved.
    await page.getByRole("link", { name: "Volver a Documentos" }).click();
    await expect(page.getByTestId("client-sheet-card")).toContainText("Hay un cambio sin guardar en estos datos.");
    await page.getByTestId("client-sheet-open").click();
    await expect(page.getByTestId("sheet-client-first-name")).toHaveValue("Mateo");
    chmodSync(caseFolder, 0o755);
    await page.getByRole("alert").getByRole("button", { name: "Volver a intentar" }).click();
    await expect.poll(() => caseFile(casesFolder).clientSheet?.sheet).toEqual({ client: { firstName: "Mateo" } });
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByRole("link", { name: "Volver a Documentos" }).click();
    await expect(page.getByTestId("client-sheet-card")).toContainText("1 dato para ocultar.");
    await expect(page.getByTestId("client-sheet-card")).not.toContainText("sin guardar");
  } finally {
    chmodSync(caseFolder, 0o755);
  }
});
