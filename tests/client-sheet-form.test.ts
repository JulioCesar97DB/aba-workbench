import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOfBirthProblem, emptyAddress, emptyPerson, formOf, listProblem, setDateOfBirth, sheetOf, sheetText } from "../src/renderer/src/client-sheet-form.ts";
import { sheetInput } from "../src/main/client-sheet.ts";
import { cleanSheet, type ClientSheet } from "../src/shared/client-sheet.ts";

/* The client sheet's form as data (T9, PR 2). Every value is invented. */

const SHEET: ClientSheet = {
  client: { firstName: "Mateo", lastName: "Ficticio", nicknames: ["Teo", "Mati"], preferredName: "Teo", dateOfBirth: "2019-03-14" },
  caregivers: [{ firstName: "Ana", lastName: "Inventada", relation: "madre" }],
  family: [{ firstName: "Valeria", relation: "hermana" }],
  professionals: [{ lastName: "Prueba", relation: "maestra" }],
  schools: ["Escuela Primaria Inventada"],
  addresses: ["4471 SW 12th Terrace, Apt 3, Miami, FL 33135", "4471 SW 12th Terrace, Apt 3, Miami, Florida"],
  phones: ["(305) 555-0142", "305.555.0199"],
  emails: ["ana.inventada@example.com"],
  ids: ["999888777"],
  other: ["Iglesia Ficticia del Sol"],
};

test("form: a stored sheet opens in the form and gives back the very same sheet", () => {
  const form = formOf(SHEET);
  assert.equal(form.client.nicknames, "Teo\nMati");
  assert.equal(form.phones, "(305) 555-0142\n305.555.0199");
  assert.deepEqual(form.addresses.map((address) => address.mode), ["parts", "full"]);
  assert.deepEqual(sheetOf(form), cleanSheet(SHEET));
  assert.equal(sheetText(form), JSON.stringify(cleanSheet(SHEET)));
  // An empty sheet is an empty form, and back.
  assert.deepEqual(sheetOf(formOf({ client: {} })), { client: {} });
});

test("form: blank lines, blank rows and spaces are not saved; a new row stays out of the sheet until something is typed", () => {
  const form = formOf({ client: {} });
  form.caregivers.push(emptyPerson());
  form.addresses.push(emptyAddress());
  form.phones = "\n (305) 555-0142 \n\n";
  assert.deepEqual(sheetOf(form), { client: {}, phones: ["(305) 555-0142"] });
  form.caregivers[0].relation = "padre";
  assert.deepEqual(sheetOf(form).caregivers, [{ relation: "padre" }]);
});

test("form: lists past their limits are said under the field and saved within them", () => {
  assert.equal(listProblem("a\nb"), null);
  assert.equal(listProblem(Array.from({ length: 51 }, (_, i) => `ID ${i}`).join("\n")), "too-many-lines");
  assert.equal(listProblem("x".repeat(301)), "line-too-long");
  const form = formOf({ client: {} });
  form.ids = Array.from({ length: 60 }, (_, i) => `ID ${i}`).join("\n");
  form.other = "y".repeat(400);
  const sheet = sheetOf(form);
  assert.equal(sheet.ids?.length, 50);
  assert.equal(sheet.other?.[0].length, 300);
});

test("form: a date of birth the sheet does not take (a 2-digit year) is never sent; the rest of the sheet saves, with the last date it took (review round 1, must-fix 1)", () => {
  // What the native field gives for "03/14/19" and for a 3-digit year.
  for (const typed of ["0019-03-14", "0201-03-14", "1899-12-31"]) {
    assert.equal(dateOfBirthProblem(typed), true, typed);
    // A new sheet: no date saved yet, so none is sent.
    let form = formOf({ client: {} });
    form = setDateOfBirth({ ...form, client: { ...form.client, firstName: "Mateo" } }, typed);
    form.phones = "(305) 555-0142";
    // The field keeps what she typed.
    assert.equal(form.client.dateOfBirth, typed);
    const sheet = sheetOf(form);
    assert.deepEqual(sheet, { client: { firstName: "Mateo" }, phones: ["(305) 555-0142"] });
    // The main process takes it: nothing blocks the later saves.
    assert.deepEqual(sheetInput(sheetText(form)), sheet);
    // With a date already saved, that one stays while the field holds one it does not take.
    const saved = setDateOfBirth(formOf({ client: { firstName: "Mateo", dateOfBirth: "2019-03-14" } }), typed);
    assert.equal(sheetOf(saved).client.dateOfBirth, "2019-03-14");
    // Corrected, the new date is saved; emptied, none is.
    assert.equal(sheetOf(setDateOfBirth(saved, "2019-03-15")).client.dateOfBirth, "2019-03-15");
    assert.equal(sheetOf(setDateOfBirth(saved, "")).client.dateOfBirth, undefined);
  }
  assert.equal(dateOfBirthProblem(""), false);
  assert.equal(dateOfBirthProblem("2019-03-14"), false);
});
