import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, RawInputError, type ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * The families of the leaks the fixed de-identification set found (tests/deidentify-fixed-set.bar.ts, 2026-11-30), generated,
 * as the review rounds did. Invented people only.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Abril", lastName: "Janvier Delmas", dateOfBirth: "2021-01-09" },
  caregivers: [{ firstName: "Rosemène", lastName: "Saint-Fleur", relation: "mother" }],
  addresses: ["1458 NW 3rd Street, Unit 12, Hialeah Gardens, FL 33018"],
};
const OPA: ClientSheet = { client: { firstName: "Abril", lastName: "Janvier", dateOfBirth: "2020-08-27" }, addresses: ["15402 NW 7th Court, Apt 3D, Opa-locka, FL 33054"] };
const FLA: ClientSheet = { client: { firstName: "Abril", lastName: "Janvier", dateOfBirth: "2021-01-09" }, addresses: ["1045 NW 9th Avenue, Apt 3D, Florida City, FL 33034"] };

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const plain = (sent: string) => foldString(sent.replace(PLACEHOLDER, " ")).replace(/[^\p{L}\p{N}]+/gu, "");

function sent(text: string, sheet: ClientSheet = SHEET) {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const r = engine.deidentify(text);
  assert.equal(reidentify(r.text, engine.map).text, text.normalize("NFC"), "restored exactly: " + JSON.stringify(text));
  return r;
}
function hidden(texts: string[], survives: (s: string) => boolean, sheet: ClientSheet = SHEET): string[] {
  return texts.filter((t) => survives(sent(t, sheet).text)).map((t) => JSON.stringify(t) + " -> " + JSON.stringify(sent(t, sheet).text));
}

test("fixed set: a day word before the birthday's month and its day after it never hides the birthday's day ('Reading set' before 'January 9')", (t) => {
  const texts: string[] = [];
  for (const before of ["Reading set", "set", "Target set", "sèt", "kat", "sis"]) for (const join of [" ", "\n", "\n\n", " | "]) for (const date of ["January 9", "Jan 9", "Jan. 9th", "enero 9", "janvier 9"]) texts.push(before + join + date);
  const failed = hidden(texts, (s) => /\b9\b/u.test(s.replace(PLACEHOLDER, " ")));
  t.diagnostic(texts.length + " texts, " + failed.length + " survived");
  assert.deepEqual(failed.slice(0, 10), []);
  // Not the birthday, and counts: as written.
  for (const kept of ["the 3 January 9 sessions", "January 9 sessions were held"]) assert.equal(sent(kept).text, kept);
});

test("fixed set: the birth date with a Roman month and a two-digit year is hidden; another date so written stays", (t) => {
  const texts = ["27 VIII 20", "27 VIII 20.", "Item 27 VIII 20", "(27 VIII 20)", "27 VIII 20 | 3"];
  const failed = hidden(texts, (s) => /viii/iu.test(s), OPA);
  t.diagnostic(texts.length + " texts, " + failed.length + " survived");
  assert.deepEqual(failed, []);
  for (const kept of ["12 IV 20 trials", "Section 27 VIII 21", "Chapter 3 II 20"]) assert.equal(sent(kept, OPA).text, kept);
});

test("fixed set: a two-word sheet city's own-place word alone ('Hialeah' of 'Hialeah Gardens') is hidden when capitalized, listed in lowercase", (t) => {
  const texts = ["moved to Hialeah", "Hialeah | x", "HIALEAH", "Hialeah's clinic", "moved to Hialeah\nGardens", "Hialeah,"];
  const failed = hidden(texts, (s) => plain(s).includes("hialeah"));
  t.diagnostic(texts.length + " texts, " + failed.length + " survived");
  assert.deepEqual(failed, []);
  assert.ok(sent("the hialeah notes").possible.some((p) => p.text === "hialeah"));
  // A state in a city's name: its abbreviation is the city, the state alone is not.
  assert.deepEqual(hidden(["Fla. City, FL", "Fla City", "FLA. CITY"], (s) => /fla/iu.test(s), FLA), []);
  assert.equal(sent("Florida Medicaid covers 97153.", FLA).text, "Florida Medicaid covers 97153.");
});

test("fixed set: the sheet's short unit after a unit word alone, and the birth date's serial alone, are listed for the BCBA's review, not hidden", () => {
  for (const text of ["Unit 12", "inite 12", "unidad 12"]) {
    const r = sent(text);
    assert.equal(r.text, text);
    assert.ok(r.possible.some((p) => p.kind === "address"), text);
  }
  for (const text of ["44205", "| 44205 |", "Total 44205"]) {
    const r = sent(text, FLA);
    assert.equal(r.text, text);
    assert.ok(r.possible.some((p) => p.kind === "dob" && p.text === "44205"), text);
  }
  assert.equal(sent("Unit 12 of the curriculum").text, "Unit 12 of the curriculum");
});

test("fixed set: a hyphenated sheet name or city with Markdown emphasis on a part, a backslash, a replacement character or a code join inside never survives", (t) => {
  const texts: string[] = [];
  for (const mark of ["***", "**", "*", "==", "\x60", "__", "~~"]) {
    texts.push("Notes: " + mark + "Saint" + mark + "-Fleur was present.", "Notes: Saint-" + mark + "Fleur" + mark + " was present.");
  }
  const words = ["Janvier", "Delmas", "Rosemène", "Abril"];
  for (const w of words) for (let k = 1; k < w.length; k++) {
    texts.push(w.slice(0, k) + "\\" + w.slice(k), w.slice(0, k) + "\\*" + w.slice(k), w.slice(0, k) + "\u{FFFD}" + w.slice(k), '{"n":"' + w.slice(0, k) + '" + "' + w.slice(k) + '"}');
  }
  const failed = hidden(texts, (s) => ["saint", "fleur", "janvier", "delmas", "rosemene", "abril"].some((w) => plain(s).includes(w)));
  t.diagnostic(texts.length + " texts, " + failed.length + " survived");
  assert.deepEqual(failed.slice(0, 10), []);
  const opa = ["Notes: ***Opa***-locka was present.", "Notes: ==Opa==-locka was present.", "Notes: Opa-**locka** was present."];
  assert.deepEqual(hidden(opa, (s) => /opa|locka/iu.test(s), OPA), []);
  // Ordinary text and a Windows path keep their marks.
  for (const kept of ["**Note**-taking was done.", "C:\\Clients\\notes.docx", "a == b"]) assert.equal(sent(kept).text, kept);
});

test("fixed set: a sheet name or city after a letter written as a JSON escape never survives, the JSON valid", (t) => {
  const texts: string[] = [];
  const bs = "\\";
  for (const esc of ["u00e9", "u00f1", "u00e8", "u00ed"]) for (const value of ["Hialeah Gardens", "Janvier", "Rosemène", "Abril"]) texts.push('{"quote":"Mother said:' + bs + esc + value + ' came","k":1}');
  const failed = hidden(texts, (s) => ["hialeah", "janvier", "rosemene", "abril"].some((w) => plain(s).includes(w)));
  t.diagnostic(texts.length + " texts, " + failed.length + " survived");
  assert.deepEqual(failed, []);
  for (const text of texts) JSON.parse(sent(text).text);
});

test("fixed set: a surname with a Spanish diminutive ending never survives", (t) => {
  const texts: string[] = [];
  for (const name of ["Janvier", "Delmas"]) for (const suffix of ["ito", "ita", "cito", "cita"]) for (const frame of ["{} llegó.", "Los {} vinieron.", "| {} |"]) texts.push(frame.replace("{}", name + suffix));
  const failed = hidden(texts, (s) => /janvier|delmas/iu.test(s));
  t.diagnostic(texts.length + " texts, " + failed.length + " survived");
  assert.deepEqual(failed, []);
});

test("fixed set, review round 1 of PR 3 (S1): a surname's diminutive is hidden capitalized and listed in lowercase, so everyday words stay", () => {
  const sheetWith = (a: string, b: string): ClientSheet => ({ client: { firstName: "Ana", lastName: "Janvier" }, caregivers: [{ firstName: "Rosa", lastName: a, relation: "mother" }, { firstName: "Luis", lastName: b, relation: "father" }] });
  const kept: Array<[ClientSheet, string, string]> = [
    [sheetWith("Herman", "Carr"), "Su hermanito juega con él.", "hermanito"],
    [sheetWith("Herman", "Carr"), "La hermanita mayor ayuda.", "hermanita"],
    [sheetWith("Burr", "Carr"), "He ate a burrito at lunch.", "burrito"],
    [sheetWith("Burr", "Carr"), "She pushed the carrito.", "carrito"],
    [sheetWith("Gall", "Poll"), "el gallito y el pollito", "gallito"],
  ];
  for (const [sheet, text, word] of kept) {
    const r = sent(text, sheet);
    assert.equal(r.text, text, text);
    assert.ok(r.possible.some((p) => p.text.toLowerCase() === word && p.reason === "common-word-name"), text);
  }
  assert.match(sent("Hermanito llegó.", sheetWith("Herman", "Carr")).text, /^\[CAREGIVER 1 LAST NAME 1\] llegó\.$/);
});

test("review round 2 of PR 3 (R2-M2): each sheet reads only its own surname diminutives, whatever sheets ran before, in either order", () => {
  const A: ClientSheet = { client: { firstName: "Carlito", lastName: "Mendez" }, caregivers: [{ firstName: "Juanita", lastName: "Mendez", relation: "mother" }] };
  const B: ClientSheet = { client: { firstName: "Ana", lastName: "Delmas" }, caregivers: [{ firstName: "Rosa", lastName: "Carl", relation: "mother" }, { firstName: "Luis", lastName: "Juan", relation: "father" }] };
  const texts = ["Hoy carlito llegó tarde y juanita lo trajo.", "Carlito juega con Juanita.", "La carlita de la mesa.", "Su hermanito y Carlito."];
  const run = (sheet: ClientSheet) => texts.map((text) => {
    const r = sent(text, sheet);
    return JSON.stringify([r.text, r.possible.map((p) => p.reason + ":" + p.text)]);
  });
  const aFirst = run(A);
  const bFirst = run(B);
  // A, B, A and B, A, B: each sheet's output is the same every time.
  assert.deepEqual(run(A), aFirst);
  assert.deepEqual(run(B), bFirst);
  assert.deepEqual(run(A), aFirst);
  // Sheet A's own given names are hidden lowercase too: B's caregiver surnames Carl and Juan do not make them common words.
  assert.equal(sent(texts[0], A).text, "Hoy [CLIENT FIRST NAME 1] llegó tarde y [CAREGIVER 1 FIRST NAME 1] lo trajo.");
  // On B, its own diminutives are common-word names: listed in lowercase, hidden capitalized.
  const onB = sent(texts[0], B);
  assert.equal(onB.text, texts[0]);
  assert.ok(onB.possible.some((p) => p.reason === "common-word-name" && p.text === "carlito"));
  assert.match(sent("Carlito llegó.", B).text, /^\[CAREGIVER 1 LAST NAME 1\] llegó\.$/);
  // One sheet with both: the given name wins, never read as a common word.
  const both: ClientSheet = { ...A, caregivers: [...(A.caregivers ?? []), { firstName: "Rosa", lastName: "Carl", relation: "aunt" }] };
  assert.doesNotMatch(sent("Hoy carlito llegó.", both).text, /carlito/u);
});

test("fixed set, review round 1 of PR 3 (S5): a sheet house number touching its street, or on one labelled line with it, is hidden; elsewhere it stays listed", () => {
  const cases: Array<[string, string]> = [
    ["1045 NW 9th Ave, Apt 3D, Miami, FL 33125", "1045-3D NW 9th Ave"],
    ["1045 NW 9th Ave, Apt 3D, Miami, FL 33125", "Lives at 1045 - NW 9th Ave"],
    ["7731 SW 22nd Street, Apt 4, Hialeah, FL 33010", "Home: SW 22nd Street (7731), Apt 4"],
    ["9135 Coral Way, Apt 2B, Miami, FL 33165", "Street: Coral Way No.: 9135 Apt: 2B"],
    ["9135 Coral Way, Apt 2B, Miami, FL 33165", "Dirección: Coral Way, número 9135, apto 2B"],
    // Review round 2 of PR 3, N-c: the unit after "#", and a table's "Number" row.
    ["1045 NW 9th Ave, Apt 3D, Miami, FL 33125", "1045 #3D NW 9th Ave"],
    ["1045 NW 9th Ave, Apt 3D, Miami, FL 33125", "Street | NW 9th Ave\nNumber | 1045"],
  ];
  for (const [address, text] of cases) {
    const house = address.split(" ")[0];
    const r = sent(text, { ...SHEET, addresses: [address] });
    assert.doesNotMatch(r.text, new RegExp(house), text + " -> " + r.text);
  }
  for (const [address, text] of [["9135 Coral Way, Apt 2B, Miami, FL 33165", "Score 9135 on the scale"], ["1045 NW 9th Ave, Apt 3D, Miami, FL 33125", "Item 1045: 2 | Ave. score 1"]] as const) {
    const r = sent(text, { ...SHEET, addresses: [address] });
    assert.equal(r.text, text);
  }
});

test("review round 2 of PR 3 (N-c, N-e): a number in a note beside the street, and a number from the middle of a sheet ID, are not the sheet's", () => {
  const note = sent("Notes: SW 22nd Street is busy; the child scored 7731 points", { ...SHEET, addresses: ["7731 SW 22nd Street, Apt 4, Hialeah, FL 33010"] });
  assert.match(note.text, /scored 7731 points$/u);
  const withId: ClientSheet = { ...SHEET, ids: ["8803125579"] };
  const middle = sent("Total 31255 responses", withId);
  assert.equal(middle.text, "Total 31255 responses");
  assert.ok(!middle.possible.some((p) => p.kind === "id"));
  assert.ok(sent("--- Page 2 of 2 ---\n25579", withId).possible.some((p) => p.kind === "id"));
});

test("fixed set: a tag split by a line break inside a word is refused (fail closed)", () => {
  for (const text of ["Jan<\n>vier", "Jan< \n >vier", "Ab<\r\n/>ril"]) assert.throws(() => new Deidentifier(SHEET, { today: TODAY }).deidentify(text), RawInputError, text);
  assert.equal(sent("x < y\nand y > z").text, "x < y\nand y > z");
});

test("fixed set, review e: what a PDF's columns or page breaks cut from its unit word or its other half is listed for the BCBA's review, never sent silently", (t) => {
  const sheet: ClientSheet = { client: { firstName: "Abril", lastName: "Janvier Delmas", dateOfBirth: "2020-08-27" }, addresses: ["1045 NW 9th Avenue, Apt 3D, Florida City, FL 33034"] };
  const unlisted: string[] = [];
  const texts: Array<[string, (p: { text: string; kind: string; reason: string }) => boolean]> = [];
  for (const unit of ["3D", "3-D", "3 D", "3d"]) for (const frame of ["Apt | right column\n{u} | right column", "{u}", "Unit\n\n{u}, Florida City", "line2: Apt ‖\n{u}"]) texts.push([frame.replace("{u}", unit), (p) => p.kind === "address"]);
  for (const date of ["27 out", "27 de agosto", "aout 27", "27 dawou", "27th aug"]) for (const frame of ["que lo haga {d} | x\n2020", "{d}", "Notas: {d}"]) texts.push([frame.replace("{d}", date), (p) => p.kind === "dob"]);
  for (const name of ["Janvier", "Delmas", "Abril"]) for (let k = 2; k <= name.length - 2; k++) texts.push([name.slice(0, k) + "= " + name.slice(k), (p) => p.reason === "split-name"]);
  // A piece of the sheet's Medicaid ID alone (after a page break), and a city word cut at a line or cell end (the fourth layout).
  const withId: ClientSheet = { ...sheet, ids: ["8803125579"] };
  for (let k = 0; k + 5 <= 10; k++) texts.push(["--- Page 2 of 2 ---\n" + "8803125579".slice(k), (p) => p.kind === "id"]);
  for (const cut of ["Florida- | Invented right column\nCity, FL", "lives in Florida-\n\nCity"]) texts.push([cut, (p) => p.kind === "city"]);
  for (const [text, listed] of texts) {
    const r = sent(text, text.startsWith("--- Page") ? withId : sheet);
    if (r.text === text && !r.possible.some(listed)) unlisted.push(text);
  }
  t.diagnostic(texts.length + " texts, " + unlisted.length + " neither hidden nor listed");
  assert.deepEqual(unlisted, []);
  // A tag cut across a page break inside a name: refused (fail closed).
  assert.throws(() => new Deidentifier(sheet, { today: TODAY }).deidentify("Jan<\n\nFooter\n\n--- Page 2 of 2 ---\nHeader\n\n>vier"), RawInputError);
  // Ordinary text keeps nothing listed: a quoted reply, another unit, another day.
  for (const kept of ["x <\nquoted\n> y", "Section 4C", "28 out of 30 trials"]) assert.deepEqual(sent(kept, sheet).possible, [], kept);
});
