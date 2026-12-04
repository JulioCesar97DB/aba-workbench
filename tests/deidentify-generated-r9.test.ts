import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * Review round 9's families (T9, PR 1), generated: each finding with its whole family, not only the
 * example that leaked. Invented people only: the round's own sheet.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Joaquín Andrés", lastName: "Villalobos Quintero", nicknames: ["Quino"], preferredName: "Joaquín", dateOfBirth: "2019-08-23" },
  caregivers: [
    { firstName: "Yamilet", lastName: "Quintero", relation: "mother" },
    { firstName: "Rubén Darío", lastName: "Villalobos", relation: "father" },
  ],
  family: [{ firstName: "Xiomara", lastName: "Villalobos", relation: "sister" }],
  professionals: [
    { firstName: "Bernardette", lastName: "Okonkwo-Lindqvist", relation: "teacher" },
    { firstName: "Haroldo", lastName: "Fuenmayor", relation: "pediatrician" },
  ],
  schools: ["Colegio Bilingüe Ficticio Los Almendros"],
  addresses: ["2287 NW 47th Street, Unit 12B, Doral, FL 33166"],
  phones: ["(786) 555-0193"],
  emails: ["yamilet.quintero77@example.org"],
  ids: ["7781229045"],
  other: ["Club Ficticio Delfines"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const outside = (text: string) => foldString(text.replace(PLACEHOLDER, " "));
/** Whether a word survives on word boundaries, folded, once placeholders are taken out. */
const word = (text: string, value: string) => new RegExp("(?<![\\p{L}\\p{N}])" + foldString(value) + "(?![\\p{L}\\p{N}])", "u").test(outside(text));
const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** De-identifies one text alone; the failure, or null when nothing survives and it restores exactly with nothing reported. */
function check(text: string, survives: (sent: string) => boolean, json = false, sheet: ClientSheet = SHEET): string | null {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
  if (back.unrestored.length) return "reported: " + JSON.stringify(text) + " " + JSON.stringify(back.unrestored);
  if (json && !(isJson(sent) && isJson(back.text))) return "JSON broken: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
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

// M1 -------------------------------------------------------------------------------------------
const UNIT_FORMS = ["12B", "12-B", "12 B", "12b", "12.B"];
const UNIT_BEFORE = ["Unit ", "unit ", "Unit: ", "Unit #", "Apt ", "Apt. ", "Apt #", "apt. no. ", "Apartment ", "her apartment is ", "Suite ", "Ste ", "#", "Apto ", "apartamento ", "unidad ", "depto. "];
const UNIT_TEMPLATES = ["She lives in {X}, Doral.", "Address | 2287 NW 47th Street | {X} | Doral", "Doral, FL 33166\n{X}", "Vive en el {X}."];

test("generated (round 9, M1): the sheet's unit, letters included, after every unit word, JSON key and lone #, never survives", (t) => {
  const survives = (sent: string) => /(?<![\p{L}\p{N}])12[ .-]?b(?![\p{L}\p{N}])/iu.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const form of UNIT_FORMS) {
    for (const before of UNIT_BEFORE) for (const template of UNIT_TEMPLATES) cases.push(() => check(template.replace("{X}", before + form), survives));
    for (const key of ["unit", "apt", "apt_no", "apartment", "unidad", "unit_number"]) {
      cases.push(() => check(JSON.stringify({ [key]: form }), survives, true));
      cases.push(() => check('{ "' + key + '" : "' + form + '" }', survives, true));
    }
  }
  run(t, "unit forms", cases);
});

test("generated (round 9, M1): unit-like numbers that are not the sheet's unit, or not after a unit word, stay as written", (t) => {
  const short: ClientSheet = { ...SHEET, addresses: ["2287 NW 47th Street, Apt 3, Doral, FL 33166"] };
  const lines = ["Item 12B | 2 | 1 | 0", "Room 47 | 12 | B", "Program 12B: mands for items", "Target 12-B mastered", "Unit 3 of the curriculum: 12 targets", "Suite 3 of the clinic"];
  const changed = [...unchanged(lines), ...unchanged(lines, short)];
  t.diagnostic(lines.length * 2 + " lines, " + changed.length + " changed");
  assert.deepEqual(changed, []);
});

// M2 -------------------------------------------------------------------------------------------
const DOBS = [
  { year: 2019, month: 8, day: 23 },
  { year: 2021, month: 1, day: 30 },
  { year: 2017, month: 12, day: 5 },
];
const MONTH_NAMES = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const permutations = <T>(items: T[]): T[][] => (items.length <= 1 ? [items] : items.flatMap((x, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [x, ...rest])));

test("generated (round 9, M2): the date of birth as labelled parts, in any order, in JSON, a table, prose and Spanish, never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet: ClientSheet = { ...SHEET, client: { ...SHEET.client, dateOfBirth: dob.year + "-" + pad(dob.month) + "-" + pad(dob.day) } };
    // The day and the month may not be left beside their labels.
    const survives = (sent: string) => new RegExp("(?:day|dia|\"d\"|\"dd\")[^\\p{L}\\p{N}\\[]{0,6}0?" + dob.day + "(?![\\p{N}])", "iu").test(foldString(sent));
    const months = [String(dob.month), pad(dob.month), MONTH_NAMES[dob.month]];
    for (const month of months) {
      const values = { month, day: String(dob.day), year: String(dob.year) };
      for (const order of permutations(["month", "day", "year"] as const)) {
        for (const keys of [{ month: "month", day: "day", year: "year" }, { month: "birth_month", day: "birth_day", year: "birth_year" }, { month: "m", day: "d", year: "y" }, { month: "mes", day: "dia", year: "ano" }]) {
          if (keys.month === "m" && !/^\d+$/u.test(month)) continue;
          const inner = Object.fromEntries(order.map((part) => [keys[part], /^\d+$/u.test(values[part]) && keys.month !== "m" ? Number(values[part]) : values[part]]));
          cases.push(() => check(JSON.stringify({ dob: inner }), survives, true, sheet));
          cases.push(() => check(JSON.stringify(inner, null, 2), survives, true, sheet));
        }
        const label = { month: "Month", day: "Day", year: "Year" };
        cases.push(() => check("Birth " + order.map((part) => label[part].toLowerCase() + " " + values[part]).join(", "), survives, false, sheet));
        cases.push(() => check(order.map((part) => label[part] + " of birth | " + values[part]).join(" | "), survives, false, sheet));
        cases.push(() => check("Nacimiento: " + order.map((part) => ({ month: "mes", day: "día", year: "año" })[part] + " " + values[part]).join(", "), survives, false, sheet));
      }
    }
  }
  run(t, "labelled dates of birth", cases);
});

test("generated (round 9, M2): a roman month between spaces after a birth label never survives; recent labelled session dates stay", (t) => {
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet: ClientSheet = { ...SHEET, client: { ...SHEET.client, dateOfBirth: dob.year + "-" + pad(dob.month) + "-" + pad(dob.day) } };
    for (const label of ["DOB", "D.O.B.", "Date of birth:", "Fecha de nacimiento:"]) {
      cases.push(() => check(label + " " + dob.day + " " + ROMAN[dob.month] + " " + dob.year, (sent) => sent.includes(ROMAN[dob.month] + " " + dob.year), false, sheet));
    }
  }
  run(t, "roman-month dates of birth", cases);
  const recent = ["Session month 11, day 3, year 2026: 4 trials", '{"session":{"month":10,"day":7,"year":2026}}', "Fecha de la sesión: día 3, mes 11, año 2026"];
  assert.deepEqual(unchanged(recent), []);
});

// M3 -------------------------------------------------------------------------------------------
test("generated (round 9, M3): the sheet's numbered street in Spanish word order, or with its number after it, never survives", (t) => {
  const survives = (sent: string) => /(?<![\p{N}])(?:47|2287)(?![\p{N}])/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  const dirs = ["NW", "nw", "NO", "noroeste", "del noroeste", "N.W."];
  for (const prefix of ["Calle", "calle", "C/", "Cll.", "Cl."]) {
    for (const dir of dirs) {
      for (const number of ["", " #2287", " no. 2287", " 2287", ", #2287"]) {
        for (const template of ["Vive en {X}.", "Dirección: {X}, Doral", "{X}"]) cases.push(() => check(template.replace("{X}", prefix + " 47 " + dir + number), survives));
      }
    }
  }
  for (const dir of ["NW", "noroeste", "del noroeste"]) cases.push(() => check("Vive por la 47 " + dir + ".", survives));
  for (const text of ["2287 de la calle 47 del noroeste", "2287 de la Calle 47 NO", "NW 47th Street 2287", "NW 47th St #2287", "NW 47th St., no. 2287", "2287 Calle 47 NW"]) cases.push(() => check(text, survives));
  run(t, "Spanish-order street forms", cases);
  const ordinary = ["la 47 no fue", "La 47 no estaba abierta", "Tantrums 47 NW 5 times", "Calle 12 abierta", "47 no, 23 sí"];
  assert.deepEqual(unchanged(ordinary), []);
});

// M4 -------------------------------------------------------------------------------------------
test("generated (round 9, M4): short sheet values under a JSON key, and a phone or ID split into JSON fields, never survive", (t) => {
  const survives = (sent: string) => /(?<![\p{N}])(?:2287|786|555|0193|778|122|9045)(?![\p{N}])/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const key of ["house", "house_no", "house_number", "address_number", "street_number", "number", "num", "domicilio", "Dirección"]) {
    cases.push(() => check(JSON.stringify({ [key]: "2287" }), survives, true));
    cases.push(() => check(JSON.stringify({ [key]: 2287 }), survives, true));
    cases.push(() => check('{ "' + key + '" : 2287 }', survives, true));
  }
  cases.push(() => check(JSON.stringify({ street: "NW 47th Street", number: "2287", unit: "12B", city: "Doral", zip: "33166" }), survives, true));
  for (const [a, b, c] of [["area", "prefix", "line"], ["area_code", "exchange", "number"], ["phone_area", "phone_prefix", "phone_line"]]) {
    cases.push(() => check(JSON.stringify({ [a]: "786", [b]: "555", [c]: "0193" }), survives, true));
    cases.push(() => check(JSON.stringify({ phone: { [a]: 786, [b]: 555, [c]: "0193" } }), survives, true));
  }
  cases.push(() => check(JSON.stringify({ phone: { area: "786", number: "5550193" } }), survives, true));
  cases.push(() => check(JSON.stringify({ medicaid: "778", member: "122", id: "9045" }), survives, true));
  run(t, "JSON-keyed values", cases);
  const scores = ['{"raw":22,"ss":87,"line":2287}', '{"trials":2287}', '{"items":[{"id":"beh-1","count":786}]}', '{"area":"Communication","standard":62,"percentile":1}'];
  assert.deepEqual(unchanged(scores), []);
});

// M5 -------------------------------------------------------------------------------------------
test("generated (round 9, M5): surnames and given names in a plural in -es never survive", (t) => {
  const cases: Array<() => string | null> = [];
  for (const name of ["Villalobos", "Quintero", "Fuenmayor", "Joaquín", "Haroldo"]) {
    for (const template of ["the {X}es", "the {X}es'", "los {X}es", "The {X}es came.", "Los {X}ES"]) {
      cases.push(() => check(template.replace("{X}", name), (sent) => outside(sent).replace(/[^\p{L}]/gu, "").includes(foldString(name))));
    }
  }
  const ruiz: ClientSheet = { client: { firstName: "Tomás", lastName: "Ruiz", dateOfBirth: "2019-08-23" } };
  for (const text of ["los Ruices", "the Ruizes", "the Ruiz's"]) cases.push(() => check(text, (sent) => /ruic|ruiz/u.test(outside(sent)), false, ruiz));
  run(t, "plural forms", cases);
});

// M6 -------------------------------------------------------------------------------------------
test("generated (round 9, M6): a name hyphenated at every position across a page marker or a blank line never survives", (t) => {
  const cases: Array<() => string | null> = [];
  const breaks = ["-\n--- Page 2 of 3 ---\n", "-\n\n", "-\r\n\r\n", "-\n--- Page 12 of 30 ---\n\n", "-\n\n--- Page 2 of 3 ---\n"];
  for (const name of ["Villalobos", "Quintero", "Fuenmayor", "Bernardette", "Yamilet", "Xiomara"]) {
    for (let i = 2; i <= name.length - 2; i++) {
      for (const brk of breaks) {
        const text = "Seen with " + name.slice(0, i) + brk + name.slice(i) + " today.";
        cases.push(() => check(text, (sent) => outside(sent).replace(/page\d+of\d+/gu, "").replace(/[^\p{L}]/gu, "").includes(foldString(name))));
      }
    }
  }
  run(t, "hyphenated names across pages", cases);
  const ordinary = ["beha-\n\nvior support", "inter-\n--- Page 2 of 3 ---\nvention plan", "Applied Behavior Ana-\n\nlysis"];
  assert.deepEqual(unchanged(ordinary), []);
});

// M7 -------------------------------------------------------------------------------------------
test("generated (round 9, M7): the sheet's other value shortened or reordered never survives; its words in lowercase are reported", (t) => {
  const cases: Array<() => string | null> = [];
  for (const form of ["Club Delfines", "los Delfines", "the Delfines club", "Delfines", "DELFINES", "Ficticio Delfines", "Club Ficticio", "Delfines de Doral", "el Club Delfines", "Delfines' coach"]) {
    for (const template of ["He swims with {X} on Saturdays.", "Actividades: {X}.", "{X}"]) {
      cases.push(() => check(template.replace("{X}", form), (sent) => word(sent, "delfines") || word(sent, "ficticio")));
    }
  }
  run(t, "other-value forms", cases);
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const lower = engine.deidentify("vimos delfines en el acuario");
  assert.equal(lower.text, "vimos delfines en el acuario");
  assert.deepEqual(lower.possible.map((p) => p.reason), ["other-word"]);
});

// R1 -------------------------------------------------------------------------------------------
test("generated (round 9, R1): every issued placeholder's label written in quotes in JSON never becomes a value", (t) => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  engine.deidentify("Joaquín Villalobos Quintero (Quino), DOB 08/23/2019, mother Yamilet Quintero, (786) 555-0193, ID 7781229045, 2287 NW 47th Street, Doral, Colegio Bilingüe Ficticio Los Almendros, Club Ficticio Delfines.");
  const cases: Array<() => string | null> = [];
  for (const { placeholder } of engine.map.entries) {
    const label = placeholder.slice(1, -1);
    for (const text of [JSON.stringify({ fields: [label] }), JSON.stringify({ k: label }), JSON.stringify([label, label.toLowerCase()]), '{"who":["' + label + '"],"x":"Quino"}']) {
      cases.push(() => {
        const back = reidentify(engine.deidentify(text).text, engine.map);
        return back.text === text && isJson(back.text) && back.unrestored.length === 0 ? null : JSON.stringify(text) + " -> " + JSON.stringify(back.text);
      });
    }
  }
  run(t, "labels in JSON", cases);
});

// R2 and N1 ------------------------------------------------------------------------------------
test("generated (round 9, R2 and N1): a value in its own square brackets, or as a bare JSON number, comes back exactly, and the JSON stays JSON", (t) => {
  const values = ["Joaquín", "Quino", "Joaquín Villalobos Quintero", "Yamilet", "Villalobos", "08/23/2019", "(786) 555-0193", "7781229045", "2287 NW 47th Street", "Doral", "Club Ficticio Delfines", "yamilet.quintero77@example.org"];
  const cases: Array<() => string | null> = [];
  const none = () => false;
  for (const v of values) {
    for (const text of ["[" + v + "]", "[[" + v + "]]", "[" + v + "](https://example.org/x)", "[CHECK: [" + v + "]]", "See [" + v + "] here", JSON.stringify({ names: [v] })]) {
      cases.push(() => check(text, none, text.startsWith("{")));
    }
  }
  for (const json of ['{"phone":7865550193,"medicaid":7781229045,"zip":33166,"house":2287,"dob":20190823}', '{"names":["Joaquín"],"dob":[2019,8,23]}', '{"dob": [2019, 8, 23], "x": 1}', '[{"house":2287},{"zip":33166}]']) {
    cases.push(() => check(json, (sent) => /(?<![\p{N}])(?:7865550193|7781229045|33166|2287|20190823)(?![\p{N}])/u.test(outside(sent)), true));
  }
  run(t, "bracketed values and JSON numbers", cases);
});

// Over-hiding ----------------------------------------------------------------------------------
test("generated (round 9): with this sheet, no score line of the fixtures' report texts changes", (t) => {
  const dir = path.join(import.meta.dirname, "..", "fixtures", "pdf-text", "expected");
  const lines = readdirSync(dir).flatMap((f) => readFileSync(path.join(dir, f), "utf8").split("\n")).filter((l) => /\d/u.test(l) && l.includes(" | ") && !/date of birth/iu.test(l));
  const changed = unchanged(lines);
  t.diagnostic(lines.length + " score lines, " + changed.length + " changed");
  assert.deepEqual(changed, []);
});
