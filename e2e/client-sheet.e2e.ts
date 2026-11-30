import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { defaultCasesFolder, expect, firstScreen, goTo, SAMPLE_CASE, seedCase, test } from "./app.ts";

/*
 * The client sheet (T9, PR 2) as she meets it, in Spanish: the card on Documentos, the form
 * filled in from the keyboard and the mouse, saved as she types, and kept when the app is
 * closed and the case opened again. Every value is invented. Nothing is sent: the sheet is
 * not wired to any request yet, and the not-ready notice stays.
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
  // The notice that the app is not ready for real client data stays.
  await expect(page.getByTestId("not-ready-notice")).toBeVisible();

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
  const caregiver = page.getByRole("group", { name: "Cuidador 1" });
  await expect(caregiver.getByTestId("sheet-person-first-name")).toBeFocused();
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
  await expect(page.getByText("Todo guardado")).toBeVisible();

  // In aba-case.json, in the core's own shape.
  const stored = caseFile(casesFolder);
  expect(stored.schemaVersion).toBe(7);
  expect(stored.clientSheet.sheet).toEqual({
    client: { firstName: "Mateo", lastName: "Ficticio Inventado", preferredName: "Teo", dateOfBirth: "2019-03-14" },
    caregivers: [{ firstName: "Ana", lastName: "Inventada", relation: "madre" }],
    addresses: [SHEET.address],
    phones: SHEET.phones,
    ids: SHEET.ids,
  });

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
  await expect.poll(() => caseFile(casesFolder).clientSheet.sheet.caregivers).toBeUndefined();
  expect(caseFile(casesFolder).clientSheet.sheet.client.firstName).toBe("Mateo");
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
  expect(caseFile(casesFolder).clientSheet.sheet.addresses).toEqual([line]);
});
