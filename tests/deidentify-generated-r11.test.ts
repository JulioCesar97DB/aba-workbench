import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, reidentifyJson, type ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * Review round 11's families (T9, PR 1), generated: each finding with its whole family. Invented people only:
 * the round's own sheet (Haitian Creole and Spanish names, a three-word city).
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Wislande Mikerline", lastName: "Désir Toussaint", nicknames: ["Wiwi"], preferredName: "Wislande", dateOfBirth: "2019-07-23" },
  caregivers: [
    { firstName: "Roselaure", lastName: "Toussaint", relation: "mother" },
    { firstName: "Fritznel", lastName: "Désir", relation: "father" },
  ],
  family: [
    { firstName: "Woodly", lastName: "Désir", relation: "brother" },
    { firstName: "Altagrâce", lastName: "Joseph-Toussaint", relation: "grandmother" },
  ],
  professionals: [
    { firstName: "Guerline", lastName: "Exantus", relation: "teacher" },
    { firstName: "Kesner", lastName: "Altidor", relation: "pediatrician" },
    { firstName: "Yolette Marie-Ange", lastName: "Sénatus", relation: "SLP" },
  ],
  schools: ["Bayou Crest Ficticio Elementary"],
  addresses: ["4418 NE 154th Terrace, Unit 7B, North Miami Beach, FL 33162"],
  phones: ["(954) 555-0161", "786.555.0128"],
  emails: ["roselaure.toussaint@example.org"],
  ids: ["8841029365", "MRN-0071946"],
  other: ["Legliz Ficticia Bon Berje"],
};
const NAME_WORDS = ["Wislande", "Mikerline", "Toussaint", "Roselaure", "Fritznel", "Woodly", "Altagrâce", "Guerline", "Exantus", "Kesner", "Altidor", "Yolette", "Sénatus", "Désir"];

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const outside = (text: string) => foldString(text.replace(PLACEHOLDER, " "));
const word = (text: string, w: string) => new RegExp("(?<![\\p{L}])" + foldString(w) + "(?![\\p{L}])", "u").test(outside(text));
const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

function check(text: string, survives: (sent: string) => boolean, json = false, sheet: ClientSheet = SHEET): string | null {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
  if (back.unrestored.length) return "reported: " + JSON.stringify(text) + " " + JSON.stringify(back.unrestored);
  if (json) {
    if (!isJson(sent)) return "JSON broken: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
    if (!isDeepStrictEqual(reidentifyJson(JSON.parse(sent), engine.map), JSON.parse(text))) return "JSON restored otherwise: " + JSON.stringify(sent);
  }
  return null;
}

function unchanged(lines: string[], sheet: ClientSheet = SHEET): string[] {
  const engine = new Deidentifier(sheet, { today: TODAY });
  return lines.filter((line) => engine.deidentify(line).text !== line);
}

function run(t: { diagnostic: (s: string) => void }, what: string, cases: Array<() => string | null>): void {
  const failures = cases.map((c) => c()).filter((f): f is string => f !== null);
  t.diagnostic(cases.length + " " + what + ", " + failures.length + " failed");
  assert.deepEqual(failures.slice(0, 20), []);
}

// S1 ---------------------------------------------------------------------------------------------------
test("generated (round 11, S1): a hidden value followed by a comma, a brace or a bracket inside a JSON string keeps the JSON valid", (t) => {
  const values = ["Kesner Altidor", "Roselaure Toussaint", "Wiwi", "Woodly", "North Miami Beach", "8841029365", "07/23/2019", "(954) 555-0161", "4418 NE 154th Terrace", "Bayou Crest Ficticio Elementary", "Dr. Exantus", "Ms. Sénatus"];
  const cases: Array<() => string | null> = [];
  for (const v of values) {
    for (const tail of [", MD", ", mother", ", age 7", "} x", "] y", ", per CDE", ",", "}", "]"]) {
      cases.push(() => check(JSON.stringify({ value: v + tail }), (sent) => sent.includes(v), true));
      cases.push(() => check(JSON.stringify({ items: [{ id: "x-1", name: v + tail, note: "seen" }] }, null, 2), (sent) => sent.includes(v), true));
    }
    cases.push(() => check(JSON.stringify([v + ", " + v]), (sent) => sent.includes(v), true));
  }
  run(t, "values before a comma in JSON", cases);
});

test("generated (round 11, S1): the repository's own fixture JSON files stay valid JSON and restore exactly, with an empty sheet and with this one", () => {
  const root = path.join(import.meta.dirname, "..", "fixtures", "cases");
  const files = readdirSync(root).flatMap((c) => readdirSync(path.join(root, c)).filter((f) => f.endsWith(".json")).map((f) => path.join(root, c, f)));
  assert.ok(files.length >= 4);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const sheet of [{ client: {} }, SHEET] as ClientSheet[]) {
      const engine = new Deidentifier(sheet, { today: TODAY });
      const sent = engine.deidentify(text).text;
      assert.ok(isJson(sent), path.basename(path.dirname(file)) + "/" + path.basename(file));
      assert.equal(reidentify(sent, engine.map).text, text);
      assert.ok(isDeepStrictEqual(reidentifyJson(JSON.parse(sent), engine.map), JSON.parse(text)), file);
    }
  }
});

// M1 ---------------------------------------------------------------------------------------------------
test("generated (round 11, M1): every name word after every elided article, with any apostrophe, never survives", (t) => {
  const articles = ["d", "l", "D", "L", "qu", "j", "m", "n", "s", "t", "dell", "all", "nell", "dall"];
  const apostrophes = ["'", "\u{2019}", "\u{2018}", "\u{2BC}"];
  const cases: Array<() => string | null> = [];
  for (const name of NAME_WORDS) {
    for (const article of articles) {
      for (const apostrophe of apostrophes) {
        const form = article + apostrophe + name;
        for (const template of ["les notes " + form + " du 12 novembre", form, "Rapò " + form + " | 11/12/2026"]) cases.push(() => check(template, (sent) => word(sent, name)));
      }
      cases.push(() => check(JSON.stringify({ note: "avis " + article + "'" + name }), (sent) => word(sent, name), true));
    }
  }
  run(t, "elided names", cases);
  assert.deepEqual(unchanged(["l'école et d'autres", "qu'il vienne", "l'enfant", "d'accord", "aujourd'hui"]), []);
});

// M2, M8 -----------------------------------------------------------------------------------------------
const DOBS = [
  { year: 2019, month: 7, day: 23 },
  { year: 2018, month: 2, day: 5 },
  { year: 2017, month: 10, day: 30 },
];
const FR = ["", "janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const FR_SHORT = ["", "janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const HT = ["", "janvye", "fevriye", "mas", "avril", "me", "jen", "jiyè", "out", "septanm", "oktòb", "novanm", "desanm"];
const PT = ["", "janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const ES = ["", "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const EN = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const YEAR_WORDS: Record<number, [string, string, string]> = { 2019: ["dos mil diecinueve", "two thousand nineteen", "deux mille dix-neuf"], 2018: ["dos mil dieciocho", "two thousand eighteen", "deux mille dix-huit"], 2017: ["dos mil diecisiete", "two thousand seventeen", "deux mille dix-sept"] };
const pad = (n: number) => String(n).padStart(2, "0");
const sheetFor = (d: { year: number; month: number; day: number }): ClientSheet => ({ ...SHEET, client: { ...SHEET.client, dateOfBirth: d.year + "-" + pad(d.month) + "-" + pad(d.day) } });

test("generated (round 11, M2): the DOB in French, Haitian Creole and Portuguese, every month form, order and label, never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet = sheetFor(dob);
    const months = [FR[dob.month], FR_SHORT[dob.month], FR[dob.month].toUpperCase(), HT[dob.month], PT[dob.month]];
    const survives = (month: string) => (sent: string) => new RegExp("(?<![\\p{N}])0?" + dob.day + "(?![\\p{N}])[^\\n]{0,8}" + foldString(month).replace(/\./gu, "\\.") + "|" + foldString(month).replace(/\./gu, "\\.") + "[^\\n]{0,8}(?<![\\p{N}])0?" + dob.day + "(?![\\p{N}])", "u").test(outside(sent));
    for (const month of months) {
      for (const text of [
        "Née le " + dob.day + " " + month + " " + dob.year,
        "Date de naissance : " + dob.day + " " + month + " " + dob.year,
        "le " + dob.day + " " + month + " " + dob.year + " à Port-au-Prince",
        "Date de naissance | " + dob.day + " | " + month + " | " + dob.year,
        "son anniversaire est le " + dob.day + " " + month,
        "Li fèt " + dob.day + " " + month + " " + dob.year + ".",
        "Dat nesans: " + dob.day + " " + month + " " + dob.year,
        "fèt " + dob.day + " " + month + ", " + dob.year,
        month + " " + dob.day + ", " + dob.year,
        "anivèsè li se " + dob.day + " " + month,
        "Nascida em " + dob.day + " de " + month + " de " + dob.year,
        "aniversário: " + dob.day + " de " + month,
      ]) cases.push(() => check(text, survives(month), false, sheet));
      for (const text of ["née en " + month + " " + dob.year, "Li fèt an " + month + " " + dob.year]) cases.push(() => check(text, (sent) => outside(sent).includes(foldString(month)), false, sheet));
    }
  }
  run(t, "French, Kreyòl and Portuguese birth dates", cases);
  assert.deepEqual(unchanged(["I told me 23 times", "out 3 times in 2019", "Mars rover", "Marco said", "le 12 mai 2026 session", "Avril came", "we went out 23 times"]), []);
});

test("generated (round 11, M8): the DOB's month with its year in words, in Spanish, English and French, never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet = sheetFor(dob);
    const [es, en, fr] = YEAR_WORDS[dob.year];
    for (const text of ["nació en " + ES[dob.month] + " de " + es, "born in " + EN[dob.month] + " " + en, "née en " + FR[dob.month] + " " + fr, "nació el " + dob.day + " de " + ES[dob.month] + " de " + es, "born " + EN[dob.month] + " " + dob.day + ", " + en]) {
      cases.push(() => check(text, (sent) => /(?:enero|febrero|julio|octubre|january|february|july|october|janvier|fevrier|juillet|octobre)/u.test(outside(sent)), false, sheet));
    }
  }
  run(t, "year-in-words dates", cases);
});

// M3 ---------------------------------------------------------------------------------------------------
test("generated (round 11, M3): the sheet's three-word city abbreviated, in Spanish or French, split into cells or joined never survives; its initials are listed", (t) => {
  const survives = (sent: string) => /miami/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const north of ["North", "N", "N.", "No.", "No", "NORTH", "Norte de", "Nord"]) {
    for (const beach of ["Beach", "Bch", "Bch.", "BEACH", "BCH"]) {
      for (const join of [" ", " | ", "_", "-", ""]) {
        const city = [north, "Miami", beach].join(join);
        cases.push(() => check("Lives in " + city + ", FL.", survives));
        cases.push(() => check("City | " + city, survives));
      }
      cases.push(() => check(JSON.stringify({ city: north + " Miami " + beach }), survives, true));
    }
  }
  run(t, "city forms", cases);
  for (const text of ["Lives in NMB.", "Lives in N.M.B."]) {
    const result = new Deidentifier(SHEET, { today: TODAY }).deidentify(text);
    assert.ok(result.possible.some((p) => p.reason === "possible-sheet-value"), text);
  }
  assert.deepEqual(unchanged(["Miami Beach", "North Miami", "South Beach", "Miami Gardens", "north of Miami"]), []);
});

// M4 ---------------------------------------------------------------------------------------------------
test("generated (round 11, M4): the sheet street in Spanish order with its Spanish type never survives", (t) => {
  const survives = (sent: string) => /(?<![\p{N}])(?:154|4418)(?![\p{N}])/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const type of ["Terraza", "terraza", "Terr.", "Ter", "Terrace"]) {
    for (const dir of ["NE", "Noreste", "noreste", "del NE"]) {
      for (const text of [type + " 154 " + dir + " #4418", type + " 154 " + dir + " 4418", "4418 " + type + " 154 " + dir, "4418 de la " + type + " 154 " + dir, "vive en la " + type + " 154 " + dir, "la 154 " + type + " " + dir, "4418 " + dir.replace("del ", "") + " " + type + " 154", type + " 154 " + dir + ", casa 4418"]) {
        cases.push(() => check(text, survives));
      }
    }
  }
  run(t, "Spanish street forms", cases);
  assert.deepEqual(unchanged(["la terraza del jardín", "Terraza 3 del hotel", "la calle del parque"]), []);
});

// M5, S2 -----------------------------------------------------------------------------------------------
test("generated (round 11, M5 and S2): two to four dotted initials, spaced or hyphenated, are hidden whole and restore as written", (t) => {
  const runs: Array<[string, string[]]> = [
    ["client", ["W.M.D.T.", "W.D.T.", "W.M.D.", "W.D.", "W.T.", "M.D.T.", "W. M. D. T.", "W. D.-T.", "W.D.-T."]],
    ["mother", ["R.T.", "R. T."]],
    ["father", ["F.D.", "F. D."]],
    ["teacher", ["G.E.", "G. E."]],
  ];
  const cases: Array<() => string | null> = [];
  for (const [, forms] of runs) {
    for (const form of forms) {
      for (const template of ["{X} was observed.", "Initials | {X}", "Client: {X}", "{X}, mother"]) {
        const text = template.replace("{X}", form);
        cases.push(() => check(text, (sent) => sent.includes(form)));
      }
    }
  }
  run(t, "dotted initials", cases);
  assert.deepEqual(unchanged(["M.S., BCBA", "M.D., pediatrician", "Ph.D.", "I.Q. score", "U.S. citizen", "e.g. and i.e.", "A.M. session", "P.M."]), []);
});

// M6 ---------------------------------------------------------------------------------------------------
test("generated (round 11, M6): names with a dotless i or a Cherokee look-alike letter never survive", (t) => {
  const CHEROKEE: Record<string, string> = { A: "\u{13AA}", B: "\u{13F4}", C: "\u{13DF}", E: "\u{13AC}", H: "\u{13BB}", J: "\u{13AB}", K: "\u{13E6}", L: "\u{13DE}", M: "\u{13B7}", P: "\u{13E2}", S: "\u{13DA}", T: "\u{13A2}", W: "\u{13B3}", Z: "\u{13C3}" };
  const cases: Array<() => string | null> = [];
  for (const name of NAME_WORDS) {
    const survives = (sent: string) => outside(sent).replace(/[^\p{L}]/gu, "").includes(foldString(name));
    if (name.includes("i")) cases.push(() => check(name.replace(/i/gu, "\u{131}") + " came.", survives));
    if (CHEROKEE[name[0]]) cases.push(() => check(CHEROKEE[name[0]] + name.slice(1) + " came.", survives));
    const upper = name.toUpperCase();
    if ([...upper].some((c) => CHEROKEE[c])) cases.push(() => check([...upper].map((c) => CHEROKEE[c] ?? c).join("") + " came.", survives));
  }
  run(t, "look-alike forms", cases);
});

// M7 ---------------------------------------------------------------------------------------------------
test("generated (round 11, M7): diminutives of names ending in y or i, and -cito after any name, never survive", (t) => {
  const cases: Array<() => string | null> = [];
  for (const [name, forms] of Object.entries({ Woodly: ["Woodlito", "Woodlita", "Woodlín", "Woodlycito", "Woodlillo"], Wiwi: ["Wiwicita", "Wiwita", "Wiwito"], Fritznel: ["Fritznelito", "Fritznelcito"], Kesner: ["Kesnercito", "Kesnerito"] })) {
    for (const form of forms) for (const written of [form, form.toUpperCase(), form + "'s toys"]) cases.push(() => check(written + " llegó.", (sent) => outside(sent).includes(foldString(form)) || outside(sent).includes(foldString(name))));
  }
  run(t, "diminutives", cases);
});

// N1, N2 and over-hiding ---------------------------------------------------------------------------------
test("generated (round 11): lowercase French words that are sheet surnames are listed, not hidden; 'PR 71946' stays; no score line changes", (t) => {
  assert.deepEqual(unchanged(["le désir de communiquer", "Il a exprimé un désir.", "PR 71946", "Percentile rank (PR) 45", "SS 112 | PR 79"]), []);
  const dir = path.join(import.meta.dirname, "..", "fixtures", "pdf-text", "expected");
  const lines = readdirSync(dir).flatMap((f) => readFileSync(path.join(dir, f), "utf8").split("\n")).filter((l) => /\d/u.test(l) && l.includes(" | ") && !/date of birth|interview date|administration date/iu.test(l));
  let checks = 0;
  const changed: string[] = [];
  for (let at = Date.UTC(2015, 0, 1); at < Date.UTC(2024, 0, 1); at += 30 * 86_400_000) {
    const dob = new Date(at).toISOString().slice(0, 10);
    const engine = new Deidentifier({ ...SHEET, client: { ...SHEET.client, dateOfBirth: dob } }, { today: TODAY });
    for (const line of lines) {
      checks++;
      if (engine.deidentify(line).text !== line) changed.push(dob + ": " + line);
    }
  }
  t.diagnostic(lines.length + " score lines, " + checks + " checks, " + changed.length + " changed");
  assert.deepEqual(changed.slice(0, 20), []);
});
