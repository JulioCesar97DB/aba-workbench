import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";
import { soundKey } from "../src/main/deidentify/names.ts";

/*
 * Review round 19's families (T9, PR 1), generated. Invented people only: the round's own sheet, whose values are months, states,
 * clinical words and instrument authors on purpose, and Kreyòl, French and Spanish spellings of them.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Abril Patience", lastName: "Janvier Constantino", nicknames: ["Pachi", "Ti Abi"], dateOfBirth: "2021-01-09" },
  caregivers: [
    { firstName: "Florida Yanelis", lastName: "Constantino Ruiz", relation: "mother" },
    { firstName: "Wilfrid", lastName: "Janvier", nicknames: ["Fito"], relation: "father" },
  ],
  family: [
    { firstName: "June", lastName: "Janvier", nicknames: ["Juju"], relation: "sister" },
    { firstName: "Constant", lastName: "Janvier", nicknames: ["Tonton Kon"], relation: "uncle" },
    { firstName: "Clotilde", lastName: "Saint-Fleur", nicknames: ["Grann Clo"], relation: "grandmother" },
    { firstName: "Virginia", lastName: "Ruiz", nicknames: ["Vivi"], relation: "cousin" },
  ],
  professionals: [
    { firstName: "Odette", lastName: "Saulnier", relation: "BCBA" }, { firstName: "Iván", lastName: "Lord", relation: "SLP" },
    { firstName: "Keisha", lastName: "Dunn", relation: "OT" }, { firstName: "Rafael", lastName: "Mullen", relation: "pediatrician" },
    { firstName: "Marjorie", lastName: "Brigance", relation: "teacher" }, { firstName: "Esther", lastName: "Achenbach", relation: "school psychologist" },
    { firstName: "Jean-Robert", lastName: "Beery", relation: "RBT" }, { firstName: "Lourdes", lastName: "Peabody", relation: "case manager" },
  ],
  schools: ["Toussaint Ficticia Academy"],
  addresses: ["1045 NW 9th Avenue, Apt 3D, Florida City, FL 33034"],
  phones: ["(786) 555-0198", "+509 3412 7788"],
  emails: ["florida.constantino@example.net"],
  ids: ["8803125579", "Student ID 0612894", "MRN JM-551208"],
  other: ["Kominote Ficticia Respite Network"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const words = (sent: string) => " " + foldString(sent.replace(PLACEHOLDER, " ")).replace(/[^\p{L}\p{N}]+/gu, " ") + " ";

function check(text: string, survives: (sent: string) => boolean, sheet: ClientSheet = SHEET): string | null {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const sent = engine.deidentify(text).text;
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (reidentify(sent, engine.map).text !== text) return "restored otherwise: " + JSON.stringify(text);
  return null;
}
const has = (...names: string[]) => (sent: string) => names.some((n) => words(sent).includes(" " + foldString(n) + " "));

function run(t: { diagnostic: (s: string) => void }, what: string, cases: Array<() => string | null>): void {
  const failures = cases.map((c) => c()).filter((f): f is string => f !== null);
  t.diagnostic(cases.length + " " + what + ", " + failures.length + " failed");
  assert.deepEqual(failures.slice(0, 20), []);
}

function unchanged(lines: string[], sheet: ClientSheet = SHEET): string[] {
  const engine = new Deidentifier(sheet, { today: TODAY });
  return lines.filter((line) => engine.deidentify(line).text !== line);
}

// M1 -----------------------------------------------------------------------------------------------------
test("generated (round 19, M1): a DOB with a lowercase Spanish or French month abbreviation and its period is hidden in every month and layout", (t) => {
  const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const layouts = ["{m}. 9, 2021", "{m}. 9 2021", "{m}. 09, 2021", "{m}.09.2021", "{m}./09/2021", "{m}.-09-2021", "FN: {m}. 9, 2021", "en {m}. 9, 2021 nació"];
  const cases: Array<() => string | null> = [];
  months.forEach((m, k) => {
    const sheet: ClientSheet = { ...SHEET, client: { ...SHEET.client, dateOfBirth: "2021-" + String(k + 1).padStart(2, "0") + "-09" } };
    for (const layout of layouts) {
      const text = layout.replace("{m}", m);
      cases.push(() => check(text, (sent) => /\b0?9\b[\s\S]*2021|2021/u.test(sent.replace(PLACEHOLDER, "")), sheet));
    }
  });
  cases.push(() => check("jan. 9, 2021", (sent) => sent.includes("2021")));
  run(t, "lowercase abbreviated DOBs", cases);
  assert.deepEqual(unchanged(["Scores of 8 may indicate", "jun 8 items", "two weeks ago 8", "mar. 3 sessions"]), []);
});

// M2 -----------------------------------------------------------------------------------------------------
test("generated (round 19, M2): a name hyphenated at a page's end is joined across any page furniture the reader marks, any length, and after a soft hyphen or U+2010", (t) => {
  const header130 = "JANVIER CONSTANTINO, ABRIL P." + " ".repeat(21) + "Psychoeducational Evaluation" + " ".repeat(21) + "Toussaint Ficticia Academy — ESE";
  const furniture: Array<[string, string, string[]]> = [
    ["-", "a 130-character header", [header130]],
    ["-", "a 4-line header", ["CONFIDENTIAL", "Student: A. J. C.", "Psychoeducational Evaluation", "Date of Report: 11/20/2026"]],
    ["\u{AD}", "a soft hyphen", []],
    ["\u{2010}", "U+2010", []],
    ["-", "a 6-line footer", ["Page 2 of 7", "Confidential", "Do not copy", "Prepared for the IEP team", "Toussaint Ficticia Academy", "Psychoeducational Evaluation"]],
  ];
  const cases: Array<() => string | null> = [];
  for (const [word, cut] of [["Saulnier", 4], ["Achenbach", 5], ["Brigance", 4], ["Peabody", 3], ["Constantino", 6], ["Janvier", 4], ["Florida", 3]] as const) {
    for (const [dash, , lines] of furniture) {
      const text = "Seen with " + word.slice(0, cut) + dash + "\n--- Page 3 of 7 ---\n" + [...lines, ""].join("\n") + word.slice(cut) + " twice.";
      // Survives when the second half is still sent before " twice": the join hides both halves and the furniture between.
      cases.push(() => check(text, (sent) => sent.includes(word.slice(cut) + " twice")));
    }
  }
  run(t, "hyphenations across page furniture", cases);
  // The school's word across a page is read like the whole word: listed.
  const engine = new Deidentifier(SHEET, { today: TODAY });
  assert.ok(engine.deidentify("Seen with Touss-\n--- Page 3 of 7 ---\naint twice.").possible.some((p) => p.reason === "school-word"));
  assert.deepEqual(unchanged(["A well-\n--- Page 2 of 6 ---\nknown fact"]), []);
});

// M3 -----------------------------------------------------------------------------------------------------
test("generated (round 19, M3): French and Spanish names as Kreyòl writes them have the same sound key; beside the person's name, a title or a relation they are hidden, alone they are listed", (t) => {
  const pairs = [["Janvier", "Janvye"], ["Patience", "Pasyans"], ["Ruiz", "Rwiz"], ["Saulnier", "Sonye"], ["Saulnier", "Sonnye"], ["Dunn", "Dòn"], ["Beery", "Biri"], ["Esther", "Estè"], ["Virginia", "Vijini"], ["Clotilde", "Klotild"], ["Toussaint", "Tousen"], ["Odette", "Odèt"], ["Robert", "Wobè"], ["Jean", "Jan"], ["Constant", "Konstan"], ["Brigance", "Brigans"], ["Achenbach", "Akenbak"], ["Marjorie", "Majori"], ["Wilfrid", "Wilfri"], ["Keisha", "Kesha"], ["Saint-Fleur", "Senflè"], ["Quiñones", "Kinyonès"], ["Daniel", "Danyèl"]];
  assert.deepEqual(pairs.filter(([a, b]) => soundKey(foldString(a)) !== soundKey(foldString(b))), []);
  const cases: Array<() => string | null> = [];
  const spelled: Array<[string, string, string]> = [["Janvye", "Abril", "Janvier"], ["Pasyans", "Abril", "Janvier"], ["Rwiz", "Virginia", "Ruiz"], ["Sonye", "Odette", "Saulnier"], ["Dòn", "Keisha", "Dunn"], ["Biri", "Jean-Robert", "Beery"], ["Estè", "Achenbach", "Esther"], ["Klotild", "Saint-Fleur", "Clotilde"], ["Senflè", "Clotilde", "Saint-Fleur"], ["Brigans", "Marjorie", "Brigance"], ["Majori", "Brigance", "Marjorie"], ["Kesha", "Dunn", "Keisha"]];
  for (const [spelling, other] of spelled) {
    for (const frame of ["{o} {s} te vini.", "{s} {o} te vini.", "| {o} | {s} | manman |"]) cases.push(() => check(frame.replace("{o}", other).replace("{s}", spelling), has(spelling)));
    for (const title of ["Madan", "Msye", "Doktè", "Mèt", "Mme", "Ms."]) cases.push(() => check(title + " " + spelling + " vini chak lendi.", has(spelling)));
    for (const relation of ["Manman l,", "Kouzin li,", "Grann li,"]) cases.push(() => check(relation + " " + spelling + ", rete lakay.", has(spelling)));
  }
  for (const text of ["Abril Pasyans Janvye", "Kouzin li Virginia Rwiz", "Grann li, Klotild Sen-Flè", "Jan Wobè Biri"]) cases.push(() => check(text, has("Pasyans", "Janvye", "Rwiz", "Klotild", "Sen", "Flè", "Biri", "Wobè")));
  run(t, "Kreyòl spellings beside a name, a title or a relation", cases);
  const engine = new Deidentifier(SHEET, { today: TODAY });
  for (const word of ["Pasyans", "Rwiz", "Biri", "Vijini"]) {
    const r = engine.deidentify(word + " pa t la jodi a.");
    assert.ok(r.text !== word + " pa t la jodi a." || r.possible.some((p) => p.text === word), word);
  }
  assert.deepEqual(unchanged(["Sesyon nan mwa janvye 2026", "pasyans", "Este es el plan.", "Doktè Jeanty te wè l.".replace("Jeanty", "jeanty")]), []);
  // A stranger one letter away from a sheet name, after a title alone, is hidden as a name, not as that person.
  assert.equal(engine.deidentify("Doktè Jeanty te wè l.").text, "Doktè [NAME 1] te wè l.");
});

// M4 -----------------------------------------------------------------------------------------------------
test("generated (round 19, M4): a name after a Kreyòl or French title, a title in capitals, and a name with a curly apostrophe are hidden", (t) => {
  const titles = ["Madan", "Msye", "Mesye", "Mme", "Mlle", "M.", "Monsieur", "Madame", "Docteur", "Doktè", "Dòktè", "Mèt", "Pè", "Pastè", "Sè", "Tonton", "Matant", "Grann", "Kouzin", "MADAN", "DR.", "MS."];
  const names = ["Dorvil", "Pierre-Louis", "Jeanty", "Exantus", "DORVIL"];
  const cases: Array<() => string | null> = [];
  for (const title of titles) for (const name of names) cases.push(() => check(title + " " + name + " te vini.", has(...name.split("-"))));
  for (const text of ["Ms. O’Neil called.", "Mme O’Neil a appelé."]) cases.push(() => check(text, has("O’Neil", "ONeil", "Neil")));
  run(t, "names after titles", cases);
  assert.deepEqual(unchanged(["School 8:30 a.m. to 3:00 p.m. Speech at school", "los martes de 3:00 a 3:45 p. m. No", "Met Goal 3 today.", "Paste Text here."]), []);
});

// M5, T1, P1 ---------------------------------------------------------------------------------------------
test("generated (round 19, M5, T1, P1): the student ID without its zero, every written form of an unlisted name, a dotted street direction", (t) => {
  const cases: Array<() => string | null> = [];
  for (const text of ["612894 | Abril", "Abril | 612894 | K", "SIS# 612894", "Student Number,612894", "| 612894 |", "Student ID: 612894", "ID 612894"]) cases.push(() => check(text, (sent) => sent.includes("612894")));
  for (const text of ["Lives at 2210 SW 8th Street; mail to 2210 S.W. 8th St.", "2210 S.W. 8th Street, Miami, FL 33155", "2210 N. W. 8th Ave"]) cases.push(() => check(text, (sent) => /2210|8th/u.test(sent)));
  run(t, "IDs and addresses", cases);
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const text = "Ms. Dorvil called. Later MS. DORVIL wrote. Ms. Dorvil-Jean and Ms. Dorvil Jean came.\nNAME: TOUSSAINT\nMs. Toussaint called.";
  const r = engine.deidentify(text);
  assert.equal(reidentify(r.text, engine.map).text, text);
  assert.equal(new Set(r.text.match(/\[NAME \d+\]/gu)).size >= 4, true);
  assert.deepEqual(unchanged(["the S.W. corner"]), []);
});

// O1, O2 -------------------------------------------------------------------------------------------------
test("generated (round 19, O1 and O2): an instrument in the cell after a relation keeps its name; a lowercase clinical phrase and a Saint's day keep their words", (t) => {
  const instruments = ["BASC-3 PRS-P", "BASC-3 TRS-P", "Vineland-3", "SRS-2", "CBCL 1.5-5", "C-TRF", "ABAS-3", "SPM-2", "ASRS", "GARS-3", "BRIEF-P", "Conners EC", "M-CHAT-R/F", "PDDBI", "Vineland-3 Teacher Rating Form"];
  const relations = ["Teacher", "Mother", "Father", "Parent", "Rater", "Respondent"];
  const lost: string[] = [];
  let n = 0;
  for (const instrument of instruments) for (const relation of relations) for (const row of [relation + " | " + instrument + " | 11/02/2026", relation + ": " + instrument]) {
    n++;
    const sent = new Deidentifier(SHEET, { today: TODAY }).deidentify(row).text;
    if (!sent.includes(instrument)) lost.push(row + " -> " + sent);
  }
  t.diagnostic(n + " rater rows, " + lost.length + " instruments lost");
  assert.deepEqual(lost.slice(0, 10), []);
  assert.deepEqual(unchanged(["constant time delay (CTD)", "Prompting: constant time delay at 0 s, then 4 s.", "a lord of the rings book", "Saint Patrick's Day", "Saint Louis", "Florida City is far.".replace(/.*/u, "la fleur")]), []);
  const engine = new Deidentifier(SHEET, { today: TODAY });
  assert.equal(engine.deidentify("Florida and Wilfrid will use constant time delay.").text, "[CAREGIVER 1 FIRST NAME 1] and [CAREGIVER 2] will use constant time delay.");
  // The particle goes with its surname: "Saint Fleur" and "Saint-Fleur" are hidden whole.
  for (const text of ["Saint Fleur came", "Saint-Fleur came"]) assert.ok(!/Saint|Fleur/u.test(new Deidentifier(SHEET, { today: TODAY }).deidentify(text).text), text);
});

// The client-sheet review (item 6): a sheet city alone ------------------------------------------------------
test("generated (client-sheet review, item 6): a sheet city is hidden alone, also one that starts with a unit word or is a common word", (t) => {
  const unitLike = ["Steinhatchee", "Stevenson", "Unity", "Unionville", "Aptos", "Suitland", "Stephens City", "Ste. Genevieve", "Ste-Agathe", "Ste Marie", "Sainte-Agathe"];
  const commonWords = ["Sunrise", "Golden", "Homestead", "Liberty", "Orange", "Hope", "Unity"];
  const others = ["Hialeah", "University Park", "Opa-locka", "Florida City"];
  const frames = ["The family likes {c}.", "{C} clinic", "Moved from {c} in 2024.", "City | {c} | FL", '{"city":"{c}"}', "{c}, FL 34201", "123 Inventada St, Apt 4, {c}, FL 34201"];
  const cases: Array<() => string | null> = [];
  for (const city of [...unitLike, ...commonWords, ...others]) {
    const sheet: ClientSheet = { client: { firstName: "Zzyqa", lastName: "Qqxz", dateOfBirth: "2021-03-11" }, addresses: ["123 Inventada St, Apt 4, " + city + ", FL 34201"] };
    for (const frame of frames) {
      const text = frame.replaceAll("{c}", city).replaceAll("{C}", city.toUpperCase());
      cases.push(() => check(text, (sent) => words(sent).includes(" " + foldString(city).replace(/[^\p{L}\p{N}]+/gu, " ") + " "), sheet));
    }
    // In lowercase: hidden, or listed when the city is a common word (the owner's rule for common-word names).
    const lower = "moved to " + city.toLowerCase();
    const r = new Deidentifier(sheet, { today: TODAY }).deidentify(lower);
    if (r.text === lower) assert.ok(r.possible.length > 0, lower);
  }
  run(t, "sheet cities in 7 frames", cases);
  // The unit is still read as a unit, after any unit word, whatever the city (PR #44 check, F1: "Ste" starting a city).
  for (const [unit, city] of [["Ste 4B", "Steinhatchee"], ["Ste. 4B", "Ste. Genevieve"], ["Apt 4", "Ste Marie"], ["Unit A", "Ste-Agathe"], ["Suite PH1", "Miami"], ["Apto. 2B", "Aptos"], ["# 12", "Unity"]]) {
    const sheet: ClientSheet = { client: { firstName: "Zzyqa", lastName: "Qqxz", dateOfBirth: "2021-03-11" }, addresses: ["123 Inventada St, " + unit + ", " + city + ", FL 34201"] };
    const engine = new Deidentifier(sheet, { today: TODAY });
    assert.equal(engine.deidentify("123 Inventada St, " + unit).text, "[ADDRESS 1]", unit);
    assert.ok(!words(engine.deidentify("Moved from " + city + " in 2024.").text).includes(" " + foldString(city).replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").at(-1) + " "), city);
  }
});
