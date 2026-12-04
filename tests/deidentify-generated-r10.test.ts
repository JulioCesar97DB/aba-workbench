import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, reidentifyJson, type ClientSheet, type RestoreMap } from "../src/main/deidentify/index.ts";
import { refusedInput } from "./refused.ts";

/*
 * Review round 10's families (T9, PR 1), generated: each finding with its whole family. Invented people only:
 * the round's own sheet.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Santiago Ezequiel", lastName: "Montenegro Ibarguen", nicknames: ["Santi"], preferredName: "Santi", dateOfBirth: "2018-11-04" },
  caregivers: [
    { firstName: "Marisol", lastName: "Ibarguen Palacios", relation: "mother" },
    { firstName: "Wilmer", lastName: "Montenegro", relation: "father" },
  ],
  family: [{ firstName: "Dayana", lastName: "Montenegro", relation: "sister" }],
  professionals: [
    { firstName: "Ingrid Solveig", lastName: "Haugland", relation: "speech therapist" },
    { firstName: "Tobías", lastName: "Arismendi", relation: "pediatrician" },
  ],
  schools: ["Escuela Primaria Ficticia Arboleda Norte"],
  addresses: ["9135 SW 112th Place, Apt 3C, Kendall, FL 33176"],
  phones: ["(305) 555-0177", "+1 786 555 0142"],
  emails: ["marisol.ibarguen@example.net"],
  ids: ["9902417736", "A-448812"],
  other: ["Grupo Scout Ficticio Halcones del Sur"],
};
const NAMES = ["Montenegro", "Santiago", "Ibarguen", "Marisol", "Arismendi", "Haugland", "Dayana", "Wilmer"];
const BACKSLASH = "\u{5C}";

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const outside = (text: string) => foldString(text.replace(PLACEHOLDER, " "));
const letters = (text: string) => outside(text).replace(/[^\p{L}]/gu, "");
const digits = (text: string) => outside(text).replace(/\D/gu, "");
const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

function check(text: string, survives: (sent: string) => boolean, json = false, sheet: ClientSheet = SHEET): string | null {
  if (refusedInput(text)) return null;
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
  // A refused line is never sent, so it is not changed either.
  return lines.filter((line) => !refusedInput(line) && engine.deidentify(line).text !== line);
}

function run(t: { diagnostic: (s: string) => void }, what: string, cases: Array<() => string | null>): void {
  const failures = cases.map((c) => c()).filter((f): f is string => f !== null);
  t.diagnostic(cases.length + " " + what + ", " + failures.length + " failed");
  assert.deepEqual(failures.slice(0, 20), []);
}

/** Every string of a parsed JSON value restored on its own, as the wiring will do for JSON answers. */
function restoreStrings(value: unknown, map: RestoreMap): unknown {
  if (typeof value === "string") return reidentify(value, map).text;
  if (Array.isArray(value)) return value.map((entry) => restoreStrings(entry, map));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, restoreStrings(entry, map)]));
  return value;
}

// M1, M2, M16: every line break and JSON escape, every split point ------------------------------
test("generated (round 10, M1 and M2): a name hyphenated at every position across any line break, a JSON escape or a table bar never survives", (t) => {
  const breaks = ["\r", "\r\n", "\v", "\f", "\u{85}", "\u{2028}", "\u{2029}", "\n\n", " | "];
  const escaped = [BACKSLASH + "n", BACKSLASH + "r" + BACKSLASH + "n", BACKSLASH + "r", BACKSLASH + "u2028"];
  const cases: Array<() => string | null> = [];
  for (const name of NAMES) {
    const survives = (sent: string) => letters(sent).includes(foldString(name));
    for (let i = 2; i <= name.length - 2; i++) {
      const [a, b] = [name.slice(0, i), name.slice(i)];
      for (const brk of breaks) cases.push(() => check("Seen by " + a + "-" + brk + b + " today.", survives));
      for (const esc of escaped) cases.push(() => check('{"quote":"observed by ' + a + "-" + esc + b + ' at home","page":3}', survives, true));
      cases.push(() => check('{"name":"' + a + BACKSLASH + "u00AD" + b + '"}', survives, true));
      cases.push(() => check('{"name":"' + a + BACKSLASH + "u00ad" + b + '"}', survives, true));
      cases.push(() => check(a + "<b>" + b + "</b> was seen", survives));
      cases.push(() => check(a + "<span class=x>" + b + "</span>", survives));
    }
  }
  run(t, "broken names", cases);
});

test("generated (round 10, M16): names in small capitals, as ASCII JSON escapes and as a JSON array of letters never survive", (t) => {
  const SMALL: Record<string, string> = { a: "\u{1D00}", b: "\u{299}", c: "\u{1D04}", d: "\u{1D05}", e: "\u{1D07}", g: "\u{262}", h: "\u{29C}", i: "\u{26A}", l: "\u{29F}", m: "\u{1D0D}", n: "\u{274}", o: "\u{1D0F}", r: "\u{280}", s: "\u{A731}", t: "\u{1D1B}", u: "\u{1D1C}", w: "\u{1D21}", y: "\u{28F}" };
  const cases: Array<() => string | null> = [];
  for (const name of NAMES) {
    const survives = (sent: string) => letters(sent).includes(foldString(name));
    const plain = foldString(name);
    cases.push(() => check(name[0] + [...plain.slice(1)].map((c) => SMALL[c] ?? c).join("") + " came.", survives));
    cases.push(() => check('{"name":"' + BACKSLASH + "u00" + name.charCodeAt(0).toString(16) + name.slice(1) + '"}', survives, true));
    cases.push(() => check(JSON.stringify({ name: [...name] }), survives, true));
    cases.push(() => check(JSON.stringify([...name.toUpperCase()]), survives, true));
  }
  run(t, "letter forms", cases);
  assert.deepEqual(unchanged(['{"letters":["a","b","c"]}', "<b>Bold</b> text", "Level <i>3</i>", '{"x":"a' + BACKSLASH + 'nb"}']), []);
});

// M3: masks --------------------------------------------------------------------------------------
test("generated (round 10, M3): masked IDs and phones that keep the sheet's own digits never survive", (t) => {
  const values = [
    { digits: "9902417736", label: "Medicaid ID: " },
    { digits: "3055550177", label: "Phone: " },
    { digits: "7865550142", label: "Cel: " },
  ];
  const cases: Array<() => string | null> = [];
  for (const { digits: d, label } of values) {
    const survives = (sent: string) => digits(sent).includes(d.slice(-4)) || digits(sent).includes(d.slice(0, 3) + d.slice(-2));
    for (const mask of ["*", "x", "X", "•", "#", "·"]) {
      for (const keep of [3, 4]) {
        const hidden = mask.repeat(d.length - keep);
        cases.push(() => check(label + hidden + d.slice(-keep), survives));
        cases.push(() => check(label + mask.repeat(4) + " " + d.slice(-keep), survives));
        cases.push(() => check(label + d.slice(0, 3) + mask.repeat(d.length - 5) + d.slice(-2), survives));
      }
      cases.push(() => check(label + "(" + mask.repeat(3) + ") " + mask.repeat(3) + "-" + d.slice(-4), survives));
      cases.push(() => check(label + "(" + d.slice(0, 3) + ") " + mask.repeat(3) + "-" + d.slice(-4), survives));
      cases.push(() => check(label + mask.repeat(3) + "-" + mask.repeat(3) + "-" + d.slice(-4), survives));
    }
    cases.push(() => check(label + "…" + d.slice(-4), survives));
    cases.push(() => check(label.replace(":", " (last four):") + d.slice(-4), survives));
  }
  for (const mrn of ["MRN ***812", "MRN A-***812", "MRN xxx812"]) cases.push(() => check(mrn, (sent) => /812/u.test(outside(sent))));
  run(t, "masked forms", cases);
  assert.deepEqual(unchanged(["3 x 2 x 4 grid", "**Bold** text", "Rating: *** (3 of 5)", "Trials *** 12", "Score 7736 points", "IDs: 1234 ****", "x2 x3 x4", "## 4.3 Goals"]), []);
});

// M4: short units with a letter ---------------------------------------------------------------------
test("generated (round 10, M4): a two-character unit with a letter after every unit word, bar and JSON key, alone in its address block, or as floor and door, never survives", (t) => {
  const survives = (sent: string) => /(?<![\p{L}\p{N}])3[ .-]?c(?![\p{L}\p{N}])/u.test(outside(sent)) || /piso 3|3rd floor/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const word of ["Unit", "unit", "Apt", "Apt.", "Apartment", "Suite", "Ste", "unidad", "apartamento", "depto."]) {
    for (const between of [" ", ": ", " | ", ": | ", " #"]) for (const form of ["3C", "3c", "3-C", "3 C"]) cases.push(() => check(word + between + form, survives));
  }
  for (const key of ["unit", "unidad", "apt", "unit_no"]) cases.push(() => check(JSON.stringify({ address: { number: 9135, street: "SW 112th Pl", [key]: "3C" } }), survives, true));
  for (const block of ["9135 SW 112th Place\n3C\nKendall, FL 33176", "Kendall, FL 33176\n3C", "9135 SW 112th Place\n#3C"]) cases.push(() => check(block, survives));
  for (const text of ["piso 3, apto C", "3rd floor, apartment C", "Piso 3 puerta C", "floor 3, unit C"]) cases.push(() => check(text, survives));
  run(t, "short unit forms", cases);
  assert.deepEqual(unchanged(["Level 3C", "Item 3C | 2 | 1 | 0", "Section 3C of the BIP", "Unit 3 of the curriculum", "3C\nGoals", "Apartado 3C del plan"]), []);
});

// M5, M11, M14: the street in cells, after "la", with its type and a labelled house number ------------
test("generated (round 10, M5, M11 and M14): the sheet's street in table cells, after 'la' with a short Spanish direction, with its type in Spanish order, and a labelled house number in its block never survive", (t) => {
  const survives = (sent: string) => /(?<![\p{N}])(?:112|9135)(?![\p{N}])/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const dir of ["SW", "Southwest", "S.W."]) {
    for (const type of ["Pl", "Place", "Pl."]) {
      cases.push(() => check("Address | 9135 | " + dir + " | 112th | " + type, survives));
      cases.push(() => check("Street | " + dir + " | 112th | " + type, survives));
      cases.push(() => check("Street | " + dir + " 112th | " + type, survives));
    }
  }
  for (const text of ["Vive en la 112 SO.", "vive en la 112 so", "Vive en la Place 112 SO.", "Calle 112 Pl. SO #9135", "9135 de la 112 Pl. SO", "Queda en la 112 SO y la 22.", "La casa queda en la 112 SO #9135."]) cases.push(() => check(text, survives));
  for (const label of ["No.: ", "Number: ", "Número: ", "#", "Nr. "]) cases.push(() => check("Street: SW 112th Place\n" + label + "9135\nCity: Kendall", survives));
  run(t, "street forms", cases);
  const r9: ClientSheet = { ...SHEET, addresses: ["2287 NW 47th Street, Unit 12B, Doral, FL 33166"] };
  const la = ["Vive en la 47 NO.", "Vive en la 47 NO, cerca del parque.", "La casa queda en la 47 NO #2287.", "Queda en la 47 NO y la 22."].map((text) => check(text, (sent) => /(?<![\p{N}])(?:47|2287)(?![\p{N}])/u.test(outside(sent)), false, r9));
  assert.deepEqual(la.filter(Boolean), []);
  // Ordinary Spanish and a capitals-only text: left as written and listed for review.
  for (const text of ["la 47 no fue", "VIVE EN LA 47 NO"]) {
    const result = new Deidentifier(r9, { today: TODAY }).deidentify(text);
    assert.equal(result.text, text);
    assert.ok(result.possible.some((p) => p.reason === "possible-sheet-value"), text);
  }
  assert.deepEqual(unchanged(["Raw | 9135 | 112", "Raw | 102 | 5", "Room 112 | 3 | B", "Item | Score\nNo.: 9135\nTotal 112", "la 47 no fue"]), []);
});

// M6, M7, M13, M16: dates ----------------------------------------------------------------------------
const DOBS = [
  { year: 2018, month: 11, day: 4 },
  { year: 2019, month: 3, day: 1 },
  { year: 2016, month: 7, day: 21 },
];
const MESES = ["", "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const DIAS = ["", "un", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiún"];
const pad = (n: number) => String(n).padStart(2, "0");
const sheetFor = (dob: { year: number; month: number; day: number }): ClientSheet => ({ ...SHEET, client: { ...SHEET.client, dateOfBirth: dob.year + "-" + pad(dob.month) + "-" + pad(dob.day) } });

test("generated (round 10, M6): the DOB's month and year in numbers, any separator and order, after a birth label or a dob key, never survive", (t) => {
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet = sheetFor(dob);
    const forms = [dob.year + "-" + pad(dob.month), dob.year + "/" + pad(dob.month), dob.year + "." + pad(dob.month), pad(dob.month) + "-" + dob.year, pad(dob.month) + "." + dob.year, pad(dob.month) + "/" + dob.year, dob.month + "-" + dob.year];
    const survives = (sent: string) => new RegExp("(?<![\\p{N}])0?" + dob.month + "[-/.]" + dob.year + "|" + dob.year + "[-/.]0?" + dob.month + "(?![\\p{N}])", "u").test(sent);
    for (const form of forms) {
      for (const label of ["DOB: ", "DOB ", "born ", "Fecha de nacimiento: ", "Date of birth | "]) cases.push(() => check(label + form, survives, false, sheet));
      cases.push(() => check(JSON.stringify({ dob: form }), survives, true, sheet));
    }
  }
  run(t, "month-and-year forms", cases);
});

test("generated (round 10, M7): Spanish ordinal days and legal date wording never leak the DOB's month and day", (t) => {
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet = sheetFor(dob);
    const mes = MESES[dob.month];
    const survives = (sent: string) => new RegExp("(?<![\\p{N}])0?" + dob.day + "(?![\\p{N}])[^\\n]{0,12}" + mes + "|" + foldString(DIAS[dob.day] ?? "@") + "[^\\n]{0,30}" + mes, "u").test(outside(sent));
    for (const ordinal of ["º", ".º", "o", "o.", "ro", "ro.", "er", ".ª", ""]) {
      cases.push(() => check("nació el " + dob.day + ordinal + " de " + mes, survives, false, sheet));
      cases.push(() => check("Nació el " + dob.day + ordinal + " de " + mes + " de " + dob.year + ".", survives, false, sheet));
    }
    cases.push(() => check("Nació a los " + DIAS[dob.day] + " días del mes de " + mes + " de dos mil dieciocho.", survives, false, sheet));
    cases.push(() => check("a los " + dob.day + " días del mes de " + mes + " del año " + dob.year, survives, false, sheet));
    if (dob.day === 1) cases.push(() => check("al primer día del mes de " + mes + " de dos mil diecinueve", survives, false, sheet));
  }
  run(t, "Spanish date forms", cases);
  assert.deepEqual(unchanged(["Sesión del 12 de noviembre, 3 días del mes", "a los 3 días de tratamiento"]), []);
});

test("generated (round 10, M13): a two-digit-year DOB under a header row of month, day and year never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const dob of DOBS) {
    const sheet = sheetFor(dob);
    const yy = String(dob.year).slice(2);
    const survives = (sent: string) => new RegExp("(?<![\\p{N}])0?" + dob.month + "[ |]+0?" + dob.day + "[ |]+" + yy + "(?![\\p{N}])", "u").test(sent);
    for (const header of ["Month | Day | Year", "Mes | Día | Año", "MM | DD | YY", "MM/DD/YY", "DOB\nMonth | Day | Year"]) {
      for (const row of [pad(dob.month) + " | " + pad(dob.day) + " | " + yy, dob.month + " | " + dob.day + " | " + yy, pad(dob.month) + " " + pad(dob.day) + " " + yy]) cases.push(() => check(header + "\n" + row, survives, false, sheet));
    }
  }
  run(t, "header-row dates", cases);
  assert.deepEqual(unchanged(["Item | Raw | Scaled\n11 | 04 | 18", "Day | Trials | Correct\n11 | 4 | 18"]), []);
});

test("generated (round 10, M16): the DOB as an ordinal month, an ISO week date or a spreadsheet serial after a birth label never survives", (t) => {
  const cases: Array<() => string | null> = [];
  const ORD = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"];
  for (const dob of DOBS) {
    const sheet = sheetFor(dob);
    const utc = Date.UTC(dob.year, dob.month - 1, dob.day);
    const serial = Math.round((utc - Date.UTC(1899, 11, 30)) / 86_400_000);
    const weekday = new Date(utc).getUTCDay() || 7;
    const thursday = new Date(utc + (4 - weekday) * 86_400_000);
    const week = Math.ceil(((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
    const iso = thursday.getUTCFullYear() + "-W" + pad(week) + "-" + weekday;
    cases.push(() => check("Born on the " + ORD[dob.day] + " day of the " + ORD[dob.month] + " month of " + dob.year, (sent) => sent.includes(ORD[dob.month] + " month"), false, sheet));
    cases.push(() => check("DOB: " + serial, (sent) => sent.includes(String(serial)), false, sheet));
    cases.push(() => check("Fecha de nacimiento: " + serial, (sent) => sent.includes(String(serial)), false, sheet));
    cases.push(() => check("Week date " + iso, (sent) => sent.includes(iso), false, sheet));
    cases.push(() => check("DOB " + iso.replace(/-/gu, ""), (sent) => sent.includes(iso.replace(/-/gu, "")), false, sheet));
  }
  run(t, "odd date forms", cases);
  assert.deepEqual(unchanged(["Score 43408", "in the second month of treatment"]), []);
});

// M8: diminutives -------------------------------------------------------------------------------------
test("generated (round 10, M8): Spanish diminutives with their spelling change, in every ending and case, never survive", (t) => {
  const cases: Array<() => string | null> = [];
  const FORMS: Record<string, string[]> = {
    Santiago: ["Santiaguito", "Santiaguita", "Santiaguín", "Santiaguillo", "Santiaguico"],
    Francisco: ["Francisquito", "Francisquín", "Francisquillo"],
    Olga: ["Olguita", "Olguín"],
    Rodrigo: ["Rodriguito", "Rodriguín"],
    Luz: ["Lucita", "Lucecita"],
    Enrique: ["Enriquito"],
    Diego: ["Dieguito", "Dieguín"],
  };
  for (const [name, forms] of Object.entries(FORMS)) {
    const sheet: ClientSheet = { client: { firstName: name, lastName: "Zzyzx", dateOfBirth: "2018-11-04" } };
    for (const form of forms) {
      for (const written of [form, form.toUpperCase(), form + "'s toys", form + "s"]) cases.push(() => check(written + " llegó hoy.", (sent) => outside(sent).includes(foldString(form)), false, sheet));
    }
  }
  run(t, "diminutives", cases);
  assert.deepEqual(unchanged(["una marina azul"], { client: { firstName: "Mario", lastName: "Zzyzx" } }), []);
});

// M9, M15: coined words -------------------------------------------------------------------------------
test("generated (round 10, M9 and M15): a sheet name joined to a word by a hyphen or glued to it, in any case, never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const name of ["Santi", "Santiago", "Dayana", "Marisol", "Wilmer", "Montenegro"]) {
    for (const tail of ["bucks", "board", "tokens", "time", "points", "power", "stars"]) {
      const survives = (sent: string) => outside(sent).includes(foldString(name) + (sent.includes("-") ? "-" : "") + tail) || new RegExp("(?<![\\p{L}])" + foldString(name) + "(?![\\p{L}])", "u").test(outside(sent));
      for (const written of [name + "-" + tail, (name + "-" + tail).toUpperCase(), name + tail, (name + tail).toUpperCase(), "#" + name + tail]) cases.push(() => check("Glossary: " + written + " is used at home.", survives));
    }
  }
  run(t, "coined words", cases);
  assert.deepEqual(unchanged(["Ana-lysis and Eva-luation in one line"], { client: { firstName: "Ana", lastName: "Zzyzx" }, caregivers: [{ firstName: "Eva", lastName: "Qqq" }] }), []);
});

// M10: the school's type first ------------------------------------------------------------------------
test("generated (round 10, M10): the school's type word before its distinctive word never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const type of ["Escuela", "escuela", "Colegio", "Academia", "Instituto", "School"]) {
    for (const article of ["", "la ", "el ", "the "]) for (const tail of ["", " Norte"]) cases.push(() => check("Asiste a " + article + type + " Arboleda" + tail + ".", (sent) => /arboleda/u.test(outside(sent))));
  }
  run(t, "school forms", cases);
  assert.deepEqual(unchanged(["la escuela del barrio y el colegio público"]), []);
});

// M12, R2: values spread over JSON fields ------------------------------------------------------------
test("generated (round 10, M12 and R2): an ID or phone spread over JSON fields is hidden part by part, the keys kept, each part restoring in its own field", (t) => {
  const cases: Array<() => string | null> = [];
  const splits: Array<[string, string[]]> = [
    ["9902417736", ["99024", "17736"]],
    ["9902417736", ["990", "241", "7736"]],
    ["3055550177", ["305", "555", "0177"]],
  ];
  for (const [value, parts] of splits) {
    for (const keys of [["medicaid", "rest", "x"], ["medicaid_1", "medicaid_2", "medicaid_3"], ["area", "prefix", "line"], ["id", "part", "suffix"], ["phone_1", "phone_2", "phone_3"]]) {
      const object = Object.fromEntries(parts.map((p, k) => [keys[k], p]));
      const text = JSON.stringify({ ...object, note: "call after 5" });
      cases.push(() => {
        const engine = new Deidentifier(SHEET, { today: TODAY });
        const sent = engine.deidentify(text).text;
        if (digits(sent).includes(value.slice(-4))) return "survived: " + text + " -> " + sent;
        if (!isJson(sent)) return "JSON broken: " + sent;
        const parsed = JSON.parse(sent) as Record<string, string>;
        if (Object.keys(parsed).join() !== Object.keys(JSON.parse(text)).join()) return "keys lost: " + sent;
        const back = restoreStrings(parsed, engine.map);
        return JSON.stringify(back) === text && reidentify(sent, engine.map).text === text ? null : "restored otherwise: " + JSON.stringify(back);
      });
    }
  }
  cases.push(() => check('{"phone":{"area":305,"number":5550177}}', (sent) => /5550177|0177/u.test(sent), true));
  run(t, "spread values", cases);
  assert.deepEqual(unchanged(['{"raw":22,"rest":17,"ss":36}', '{"area":"Communication","standard":62,"percentile":1}']), []);
});

// R1: backslashes -------------------------------------------------------------------------------------
test("generated (round 10, R1): a backslash before or after a hidden value is kept, in paths, JSON, LaTeX and regex escapes", (t) => {
  const cases: Array<() => string | null> = [];
  const none = () => false;
  for (const v of ["Santiago", "Santi", "Montenegro", "Santiago Ezequiel Montenegro Ibarguen", "Kendall", "9902417736"]) {
    const b = BACKSLASH;
    for (const text of ["C:" + b + "Cases" + b + v + b + "report.pdf", "x" + b + v, b + v + b, "LaTeX: " + b + "textbf{" + v + "}", "regex " + b + "[" + v + b + "]", "C:" + b + v]) cases.push(() => check(text, none));
    cases.push(() => check(JSON.stringify({ file: "C:" + b + "Cases" + b + v + b + "x.pdf" }), none, true));
    cases.push(() => check(JSON.stringify({ file: b + b + "server" + b + v }), none, true));
  }
  run(t, "backslash forms", cases);
});

// O1, O2 ----------------------------------------------------------------------------------------------
test("generated (round 10, O1 and O2): 'Apartado N' and lowercase common words stay as written; a real P.O. box is hidden", () => {
  assert.deepEqual(unchanged(["Apartado 2 del informe", "Apartado 12", "Apartado 3C del plan", "en el apartado 4.1 se describe", "Ver apartado 3 (conductas).", "los palacios de la ciudad"]), []);
  for (const text of ["Apartado postal 3", "Apartado de correos 45", "Apdo. 77", "P.O. Box 123"]) assert.notEqual(new Deidentifier(SHEET, { today: TODAY }).deidentify(text).text, text, text);
});

// Over-hiding -----------------------------------------------------------------------------------------
test("generated (round 10): with this sheet, no score line changes, for the sheet's DOB and a birth date every 30 days from 2015 to 2023", (t) => {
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

test("generated (round 10, R2): reidentifyJson restores a parsed answer value by value: escaped names as letters, bare numbers as numbers, keys too, array parts in their own elements", (t) => {
  const cases: Array<() => string | null> = [];
  const b = BACKSLASH;
  const texts = [
    '{"name":"Santia' + b + 'u0067o Montenegro","dob":20181104,"house":9135}',
    '{"phone":{"area":305,"number":5550177}}',
    JSON.stringify(["786", "555", "0142"]),
    JSON.stringify({ phones: ["305", "555", "0177"], id: ["99024", "17736"] }),
    '{"note":"Seen with Marisol' + b + 'nIbarguen","Santi":{"room":"3C"}}',
    JSON.stringify({ dob: [2018, 11, 4], quote: "observed by Monte-" + b + "nnegro" }).replace(b + b + "n", b + "n"),
  ];
  for (const text of texts) {
    cases.push(() => {
      const engine = new Deidentifier(SHEET, { today: TODAY });
      const sent = engine.deidentify(text).text;
      if (!isJson(sent)) return "JSON broken: " + sent;
      if (/montenegro|marisol|ibarguen|5550177|0142|17736|9135/u.test(outside(sent))) return "survived: " + sent;
      const back = reidentifyJson(JSON.parse(sent), engine.map);
      return JSON.stringify(back) === JSON.stringify(JSON.parse(text)) && reidentify(sent, engine.map).text === text ? null : "restored otherwise: " + JSON.stringify(back);
    });
  }
  run(t, "JSON answers", cases);
});
