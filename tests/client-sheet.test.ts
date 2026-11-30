import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { CASE_FILE_NAME, CASE_SCHEMA_VERSION, MIGRATIONS, migrateCaseData, newCaseData, readCaseFile, readableCaseFileText, serializeCaseFile } from "../src/main/case-file.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import { ClientSheetService, MAX_SHEET_HISTORY, SHEET_EDITING_PASS_MS, setClientSheet, sheetInput } from "../src/main/client-sheet.ts";
import { deidentify } from "../src/main/deidentify/index.ts";
import { FailedSaves, runSaves } from "../src/main/failed-saves.ts";
import { writeFileDurably } from "../src/main/durable-write.ts";
import { cleanSheet, countSheetValues, EMPTY_ADDRESS, fullNameOf, isEmptySheet, joinAddress, splitAddress, type AddressParts, type ClientSheet } from "../src/shared/client-sheet.ts";

/*
 * The client sheet (T9, PR 2): schema 7 and its migration, the save path (queue, history,
 * failed saves), the address written as the core's one line, and that nothing about the
 * sheet is ever logged or put in an error. Every name, date, address, phone and ID below is
 * invented.
 */

const ID = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const T0 = new Date("2026-11-30T10:00:00.000Z");

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));
function tempFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-sheet-test-"));
  folders.push(folder);
  return folder;
}

/** An invented sheet, with every field the core reads. */
const SHEET: ClientSheet = {
  client: { firstName: "Mateo", lastName: "Ficticio Inventado", nicknames: ["Teo"], preferredName: "Teo", dateOfBirth: "2019-03-14" },
  caregivers: [{ firstName: "Ana", lastName: "Inventada", relation: "madre" }],
  family: [{ firstName: "Valeria", lastName: "Ficticio", relation: "hermana" }],
  professionals: [{ firstName: "Lucía", lastName: "Prueba", relation: "maestra" }],
  schools: ["Escuela Primaria Inventada"],
  addresses: ["4471 SW 12th Terrace, Apt 3, Miami, FL 33135"],
  phones: ["(305) 555-0142"],
  emails: ["ana.inventada@example.com"],
  ids: ["999888777"],
  other: ["Iglesia Ficticia del Sol"],
};
/** Every value of SHEET, to prove none reaches a log or an error. */
const VALUES = ["Mateo", "Ficticio", "Inventado", "Teo", "2019-03-14", "Ana", "Inventada", "Valeria", "Lucía", "Prueba", "Escuela Primaria Inventada", "4471", "Miami", "33135", "555-0142", "ana.inventada@example.com", "999888777", "Iglesia Ficticia"];

function assertNoValue(texts: readonly string[], where: string): void {
  for (const text of texts) for (const value of VALUES) assert.ok(!text.includes(value), `${where} holds a sheet value: ${value}`);
}

/** A version 6 file: what dev wrote before this pull request (no client sheet). */
function v6Text(): string {
  const data = newCaseData({ id: ID, label: "Invented case", clientAge: { years: 6 }, now: T0 });
  const { clientSheet: _sheet, ...rest } = data;
  void _sheet;
  return `${JSON.stringify({ ...rest, schemaVersion: 6, sources: [{ id: "6b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e", kind: "text", type: "cde", addedAt: T0.toISOString(), updatedAt: T0.toISOString(), text: "Invented CDE notes." }] }, null, 2)}\n`;
}

/* Schema 7 and its migration */

test("schema 7: a version 6 case opens unchanged and gains an empty sheet; it is written as version 7 only when next saved", () => {
  const text = v6Text();
  const v6 = JSON.parse(text);
  const read = readCaseFile(text);
  assert.ok(read.ok);
  assert.equal(read.migratedFrom, 6);
  assert.ok(CASE_SCHEMA_VERSION >= 7);
  // Everything it held, as it was, and an empty sheet with no history.
  assert.deepEqual(read.data, { ...v6, schemaVersion: CASE_SCHEMA_VERSION, clientSheet: { sheet: { client: {} }, history: [] } });
  const again = readableCaseFileText(read.data);
  assert.ok(again);
  const written = JSON.parse(again);
  assert.equal(written.schemaVersion, CASE_SCHEMA_VERSION);
  const { schemaVersion: _a, clientSheet, ...others } = written;
  const { schemaVersion: _b, ...before } = v6;
  void _a;
  void _b;
  assert.deepEqual(others, before);
  assert.deepEqual(clientSheet, { sheet: { client: {} }, history: [] });
});

test("schema 7: an older app (version 6) refuses a version 7 file, as \"newer\", and so never writes to it", () => {
  const v7 = JSON.parse(serializeCaseFile({ ...newCaseData({ id: ID, label: "Invented case", clientAge: null, now: T0 }) }));
  assert.equal(v7.schemaVersion, CASE_SCHEMA_VERSION);
  // The version 6 app's chain: current 6, steps 1 to 5.
  const olderSteps = Object.fromEntries(Object.entries(MIGRATIONS).filter(([step]) => Number(step) < 6));
  assert.deepEqual(migrateCaseData(v7, 6, olderSteps), { ok: false, problem: "newer-version" });
  // And this app refuses the next version the same way.
  assert.deepEqual(readCaseFile(JSON.stringify({ ...v7, schemaVersion: CASE_SCHEMA_VERSION + 1 })), { ok: false, problem: "newer-version" });
});

test("schema 7: a sheet reads back whole; a value past its limits, a bad date or a missing sheet makes the file damaged", () => {
  const data = newCaseData({ id: ID, label: "Invented case", clientAge: null, now: T0 });
  const withSheet = setClientSheet(data, cleanSheet(SHEET), T0.toISOString());
  assert.ok(withSheet);
  const text = readableCaseFileText(withSheet);
  assert.ok(text);
  const read = readCaseFile(text);
  assert.ok(read.ok);
  assert.deepEqual(read.data.clientSheet.sheet, cleanSheet(SHEET));
  const good = JSON.parse(text);
  const damaged = [
    { ...good, clientSheet: undefined },
    { ...good, clientSheet: { sheet: { client: {} } } },
    { ...good, clientSheet: { ...good.clientSheet, sheet: { client: { dateOfBirth: "2019-02-30" } } } },
    { ...good, clientSheet: { ...good.clientSheet, sheet: { client: { dateOfBirth: "14/03/2019" } } } },
    { ...good, clientSheet: { ...good.clientSheet, sheet: { client: { firstName: "x".repeat(301) } } } },
    { ...good, clientSheet: { ...good.clientSheet, sheet: { client: {}, phones: Array.from({ length: 51 }, () => "1") } } },
    { ...good, clientSheet: { ...good.clientSheet, sheet: { client: {}, caregivers: [{ firstName: 7 }] } } },
  ];
  for (const bad of damaged) assert.deepEqual(readCaseFile(JSON.stringify(bad)), { ok: false, problem: "damaged" });
  // A key a later version adds to the sheet is kept, like everywhere in the file.
  const later = { ...good, clientSheet: { ...good.clientSheet, sheet: { ...good.clientSheet.sheet, pets: ["Firulais"], client: { ...good.clientSheet.sheet.client, middleName: "José" } } } };
  const kept = readCaseFile(JSON.stringify(later));
  assert.ok(kept.ok);
  const changed = setClientSheet(kept.data, { client: { firstName: "Mateo" } }, "2026-11-30T12:00:00.000Z");
  assert.ok(changed);
  assert.deepEqual(changed.clientSheet.sheet, { client: { firstName: "Mateo", middleName: "José" }, pets: ["Firulais"] });
});

/* The sheet: clean-up, input, full name */

test("sheet: a save folds and trims spaces, drops empty values, lists and people, and keeps a fixed order", () => {
  const messy: ClientSheet = {
    other: ["  ", "Iglesia   Ficticia "],
    client: { lastName: " Ficticio ", firstName: "Mateo", nicknames: ["", " Teo "], dateOfBirth: "2019-03-14" },
    caregivers: [{ firstName: " " }, { relation: "abuela" }, { firstName: "Ana", relation: " madre " }],
    phones: [],
  };
  assert.deepEqual(cleanSheet(messy), {
    client: { firstName: "Mateo", lastName: "Ficticio", nicknames: ["Teo"], dateOfBirth: "2019-03-14" },
    // A relation alone is kept, so a row she just added stays; the core skips a person with no name.
    caregivers: [{ relation: "abuela" }, { firstName: "Ana", relation: "madre" }],
    other: ["Iglesia Ficticia"],
  });
  assert.equal(JSON.stringify(cleanSheet(messy)), JSON.stringify(cleanSheet(cleanSheet(messy))));
  assert.equal(isEmptySheet({ client: {} }), true);
  assert.equal(isEmptySheet({ client: { firstName: " " }, phones: [""] }), true);
  assert.equal(isEmptySheet(SHEET), false);
  assert.equal(countSheetValues(SHEET), 17);
});

test("sheet: the full name is built the way the core builds [CLIENT FULL NAME], and never stored", () => {
  assert.equal(fullNameOf({ firstName: "Mateo", lastName: "Ficticio Inventado" }), "Mateo Ficticio Inventado");
  assert.equal(fullNameOf({ preferredName: "Teo", lastName: "Ficticio" }), "Teo Ficticio");
  assert.equal(fullNameOf({ firstName: " María  José ", lastName: "" }), "María José");
  assert.equal(fullNameOf({}), "");
  assert.equal("fullName" in cleanSheet(SHEET).client, false);
});

test("sheet input: only the core's shape is taken; a refusal never quotes a value", () => {
  assert.deepEqual(sheetInput(JSON.stringify(SHEET)), cleanSheet(SHEET));
  const refused = [
    "not json Mateo Ficticio",
    JSON.stringify({ ...SHEET, password: "Mateo" }),
    JSON.stringify({ ...SHEET, client: { ...SHEET.client, dateOfBirth: "Mateo 2019" } }),
    JSON.stringify({ ...SHEET, client: { ...SHEET.client, firstName: "Mateo".repeat(100) } }),
    JSON.stringify({ ...SHEET, caregivers: [{ firstName: "Ana", ssn: "999888777" }] }),
    JSON.stringify({ phones: ["555-0142"] }),
    42,
    null,
  ];
  for (const input of refused) {
    assert.throws(
      () => sheetInput(input),
      (error: Error) => {
        assert.match(error.message, /^Refused: /);
        assertNoValue([error.message], "a refusal");
        return true;
      },
    );
  }
});

/* The address as one line */

const ADDRESSES: Array<[AddressParts, string]> = [
  [{ street: "4471 SW 12th Terrace", unit: "3", city: "Miami", state: "FL", zip: "33135" }, "4471 SW 12th Terrace, Apt 3, Miami, FL 33135"],
  [{ street: "4471 SW 12th Terrace", unit: "Suite 200", city: "Miami", state: "FL", zip: "33135-1234" }, "4471 SW 12th Terrace, Suite 200, Miami, FL 33135-1234"],
  [{ street: "123 Calle Falsa", unit: "", city: "Hialeah", state: "", zip: "" }, "123 Calle Falsa, Hialeah"],
  [{ street: "123 Calle Falsa", unit: "", city: "", state: "FL", zip: "" }, "123 Calle Falsa, FL"],
  [{ street: "123 Calle Falsa", unit: "", city: "", state: "", zip: "33012" }, "123 Calle Falsa, 33012"],
  [{ street: "8 Inventada Ave", unit: "#4", city: "Doral", state: "FL", zip: "33178" }, "8 Inventada Ave, #4, Doral, FL 33178"],
  [{ street: "8 Inventada Ave", unit: "apt 4", city: "Doral", state: "", zip: "33178" }, "8 Inventada Ave, apt 4, Doral, 33178"],
  [{ street: "8 Inventada Ave", unit: "", city: "", state: "", zip: "" }, "8 Inventada Ave"],
  [{ ...EMPTY_ADDRESS }, ""],
  // No street: a single place with no number opens in the city field (review round 1, nit 8).
  [{ street: "", unit: "", city: "Miami", state: "FL", zip: "" }, "Miami, FL"],
  [{ street: "", unit: "", city: "Hialeah", state: "FL", zip: "33012" }, "Hialeah, FL 33012"],
];

test("address: the parts are written as the one line the core reads, and split back into the same parts", () => {
  for (const [parts, line] of ADDRESSES) {
    assert.equal(joinAddress(parts), line);
    assert.deepEqual(splitAddress(line), parts, line);
  }
  // Spaces typed around a part are folded, as in every sheet value.
  assert.equal(joinAddress({ street: " 4471  SW 12th Terrace ", unit: " 3", city: "Miami ", state: "FL", zip: "33135" }), "4471 SW 12th Terrace, Apt 3, Miami, FL 33135");
  // "Apt 3" typed with its word is stored as typed and shown as "3", which gives the same line back.
  const typed = joinAddress({ ...EMPTY_ADDRESS, street: "4471 SW 12th Terrace", unit: "Apt 3" });
  assert.equal(typed, "4471 SW 12th Terrace, Apt 3");
  assert.equal(joinAddress(splitAddress(typed)!), typed);
});

test("address: a line no parts give back is shown whole (null), never guessed at", () => {
  const whole = [
    "4471 SW 12th Terrace, Apt 3, Miami, Florida",
    "4471 SW 12th Terrace, Miami Gardens, Miami-Dade County, FL 33055",
    "4471 SW 12th Terrace,Miami",
    "4471 SW 12th Terrace,  Miami",
    "4471 SW 12th Terrace, , Miami",
    " 4471 SW 12th Terrace",
    "4471 SW 12th Terrace, Apt 3, Miami, FL 33135, USA",
    "P.O. Box 12, Unit 3, Unit 4, Miami",
  ];
  for (const line of whole) assert.equal(splitAddress(line), null, line);
});

test("address: split and join are lossless on every line, and on every line the form can write", () => {
  const words = ["4471 SW 12th Terrace", "Apt 3", "Unit 9", "#2", "3", "Miami", "Unity", "FL", "Florida", "33135", "FL 33135", "", "Calle 8", "Suite 1"];
  let split = 0;
  let checked = 0;
  for (const a of words) for (const b of words) for (const c of words) for (const d of ["", "FL 33135", "33135", "FL", "Florida"]) {
    const line = [a, b, c, d].filter(Boolean).join(", ");
    const parts = splitAddress(line);
    checked++;
    if (parts) {
      split++;
      assert.equal(joinAddress(parts), line, line);
    }
  }
  assert.ok(split > checked / 3, `only ${split} of ${checked} split`);
  for (const street of ["", "4471 SW 12th Terrace", "Calle 8"]) for (const unit of ["", "3", "Apt 3", "#2", "Unit 9"]) for (const city of ["", "Miami", "Unity"]) for (const state of ["", "FL"]) for (const zip of ["", "33135"]) {
    const line = joinAddress({ street, unit, city, state, zip });
    const parts = splitAddress(line);
    assert.ok(parts, `the form wrote a line it cannot split: ${line}`);
    assert.equal(joinAddress(parts), line);
  }
});

test("address: the core reads the joined line: the street, the unit, the city and the ZIP code are hidden", () => {
  const line = joinAddress({ street: "4471 SW 12th Terrace", unit: "3", city: "Hialeah", state: "FL", zip: "33012" });
  const result = deidentify("Lives at 4471 SW 12th Terrace, Apt 3, Hialeah, FL 33012. The family moved to Hialeah last year.", { client: { firstName: "Mateo" }, addresses: [line] });
  for (const value of ["4471", "Hialeah", "33012"]) assert.ok(!result.text.includes(value), value);
});

/* Saving: the case's queue, history, failed saves */

async function setup() {
  const folder = tempFolder();
  let now = T0;
  let failing = false;
  const logged: string[] = [];
  let ids = 0;
  const cases = new CaseLibrary({
    location: async () => ({ folder, isDefault: false }),
    now: () => now,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    log: (message) => logged.push(message),
    writeFile: async (file, text) => {
      if (failing) throw new Error("EACCES: the disk refused (test)");
      await writeFileDurably(file, text);
    },
  });
  const created = await cases.create({ label: "Invented case" });
  assert.equal(created.outcome, "created");
  const caseId = created.outcome === "created" ? created.case.id : "";
  const service = new ClientSheetService(cases);
  const failed = new FailedSaves({ run: runSaves(cases, () => { throw new Error("No section service."); }, undefined, () => service), labelOf: (id) => cases.labelOf(id) });
  const caseFile = path.join(folder, (await import("node:fs")).readdirSync(folder)[0], CASE_FILE_NAME);
  return {
    cases,
    service,
    failed,
    caseId,
    caseFile,
    logged,
    setNow: (date: Date) => (now = date),
    setFailing: (value: boolean) => (failing = value),
  };
}

test("saving: a new case has an empty sheet; a save goes into aba-case.json and reads back; the same sheet again writes nothing", async () => {
  const { service, caseId, caseFile, setNow, logged } = await setup();
  assert.deepEqual(await service.read(caseId), { outcome: "read", sheet: { client: {} } });
  assert.deepEqual(JSON.parse(readFileSync(caseFile, "utf8")).clientSheet, { sheet: { client: {} }, history: [] });
  setNow(new Date("2026-11-30T10:01:00.000Z"));
  assert.deepEqual(await service.save(caseId, JSON.stringify(SHEET)), { outcome: "saved", sheet: cleanSheet(SHEET) });
  const stored = JSON.parse(readFileSync(caseFile, "utf8"));
  assert.equal(stored.schemaVersion, CASE_SCHEMA_VERSION);
  assert.deepEqual(stored.clientSheet, { sheet: cleanSheet(SHEET), updatedAt: "2026-11-30T10:01:00.000Z", history: [] });
  assert.deepEqual(await service.read(caseId), { outcome: "read", sheet: cleanSheet(SHEET) });
  const before = readFileSync(caseFile, "utf8");
  setNow(new Date("2026-11-30T10:02:00.000Z"));
  assert.equal((await service.save(caseId, JSON.stringify(SHEET))).outcome, "saved");
  assert.equal(readFileSync(caseFile, "utf8"), before);
  assertNoValue(logged, "the log");
});

test("saving: each editing pass's earlier sheet goes into the history; saves within a pass update the sheet in place", async () => {
  const { service, caseId, caseFile, setNow } = await setup();
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  setNow(at(1));
  await service.save(caseId, JSON.stringify({ client: { firstName: "Mateo" } }));
  setNow(at(2));
  await service.save(caseId, JSON.stringify({ client: { firstName: "Mateo", lastName: "Ficticio" } }));
  let stored = JSON.parse(readFileSync(caseFile, "utf8")).clientSheet;
  // The first save of the case's sheet has no earlier sheet to keep; the second is the same pass.
  assert.deepEqual(stored.history, []);
  setNow(new Date(at(2).getTime() + SHEET_EDITING_PASS_MS));
  await service.save(caseId, JSON.stringify({ client: { firstName: "Mateo", lastName: "Inventado" } }));
  stored = JSON.parse(readFileSync(caseFile, "utf8")).clientSheet;
  assert.deepEqual(stored.history, [{ sheet: { client: { firstName: "Mateo", lastName: "Ficticio" } }, savedAt: at(2).toISOString() }]);
  assert.deepEqual(stored.sheet, { client: { firstName: "Mateo", lastName: "Inventado" } });
  // Emptied, it is still a change, and the earlier sheet is kept.
  setNow(new Date(at(2).getTime() + 3 * SHEET_EDITING_PASS_MS));
  await service.save(caseId, JSON.stringify({ client: {} }));
  stored = JSON.parse(readFileSync(caseFile, "utf8")).clientSheet;
  assert.equal(stored.history.length, 2);
  assert.deepEqual(stored.sheet, { client: {} });
});

test("saving: the history keeps the last MAX_SHEET_HISTORY sheets", () => {
  let data = newCaseData({ id: ID, label: "Invented case", clientAge: null, now: T0 });
  for (let i = 0; i <= MAX_SHEET_HISTORY + 5; i++) {
    const next = setClientSheet(data, { client: { firstName: `Mateo${i}` } }, new Date(T0.getTime() + i * SHEET_EDITING_PASS_MS).toISOString());
    assert.ok(next);
    data = next;
  }
  assert.equal(data.clientSheet.history.length, MAX_SHEET_HISTORY);
  assert.deepEqual(data.clientSheet.history.at(-1)?.sheet, { client: { firstName: `Mateo${MAX_SHEET_HISTORY + 4}` } });
  assert.ok(readableCaseFileText(data));
});

test("failed saves: a sheet the disk refuses is kept with what she typed, listed as the client sheet's, and saved by Try again; nothing about it is logged", async () => {
  const { failed, caseId, caseFile, setFailing, logged } = await setup();
  setFailing(true);
  const text = JSON.stringify(SHEET);
  assert.equal((await failed.save(caseId, { kind: "client-sheet", text })).outcome, "not-saved");
  const listed = failed.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].about, "client-sheet");
  assert.equal(listed[0].caseId, caseId);
  assert.equal(listed[0].text, text);
  assert.deepEqual(JSON.parse(readFileSync(caseFile, "utf8")).clientSheet.sheet, { client: {} });
  // A later save of the sheet that also fails replaces it: one entry per case.
  await failed.save(caseId, { kind: "client-sheet", text: JSON.stringify({ ...SHEET, phones: ["(305) 555-0199"] }) });
  assert.equal(failed.list().length, 1);
  setFailing(false);
  const retried = await failed.retry(failed.list()[0].id);
  assert.equal(retried.outcome, "saved");
  assert.deepEqual(failed.list(), []);
  assert.deepEqual(JSON.parse(readFileSync(caseFile, "utf8")).clientSheet.sheet.phones, ["(305) 555-0199"]);
  assertNoValue(logged, "the log");
});

test("count: the card on Documentos gets how many values the sheet holds, and no value (review round 1, should-fix 3)", async () => {
  const { service, caseId } = await setup();
  assert.deepEqual(await service.count(caseId), { outcome: "read", count: 0 });
  await service.save(caseId, JSON.stringify(SHEET));
  const counted = await service.count(caseId);
  assert.deepEqual(counted, { outcome: "read", count: 17 });
  assertNoValue([JSON.stringify(counted)], "the count");
});

test("failed saves: a refused sheet is the interface's mistake, never kept; a damaged or newer case is never written to", async () => {
  const { failed, service, caseId, caseFile } = await setup();
  await assert.rejects(failed.save(caseId, { kind: "client-sheet", text: "{ Mateo" }), /^Error: Refused: /);
  assert.deepEqual(failed.list(), []);
  const newer = JSON.stringify({ ...JSON.parse(readFileSync(caseFile, "utf8")), schemaVersion: CASE_SCHEMA_VERSION + 1 }, null, 2);
  writeFileSync(caseFile, newer);
  assert.deepEqual(await service.save(caseId, JSON.stringify(SHEET)), { outcome: "case-unavailable" });
  assert.deepEqual(await service.read(caseId), { outcome: "case-unavailable" });
  assert.equal(readFileSync(caseFile, "utf8"), newer);
});
