import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * Review round 12's families (T9, PR 1), generated: each finding with its whole family, and the over-hiding sweeps
 * (month words and "me" next to a number) as tests. Invented people only: the round's own sheet.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Thiago Emmanuel", lastName: "Beaubrun Quiñones", nicknames: ["Titi"], preferredName: "Thiago", dateOfBirth: "2020-05-08" },
  caregivers: [
    { firstName: "Nadège", lastName: "Beaubrun", relation: "mother" },
    { firstName: "Rafael", lastName: "Quiñones Tavárez", relation: "father" },
  ],
  family: [
    { firstName: "Mackenson", lastName: "Beaubrun", relation: "half-brother" },
    { firstName: "Ofelia", lastName: "Tavárez", relation: "grandmother" },
  ],
  professionals: [
    { firstName: "Marjorie", lastName: "Lafontant", relation: "ESE teacher" },
    { firstName: "Evens", lastName: "Dorvilus", relation: "pediatrician" },
    { firstName: "Ximena", lastName: "Arocho Velilla", relation: "SLP" },
  ],
  schools: ["Coral Marsh Ficticio K-8 Center"],
  addresses: ["15020 NW 27th Court, Apt 12D, Opa-locka, FL 33054"],
  phones: ["(305) 555-0193", "+509 3755 0142"],
  emails: ["nadege.beaubrun@example.com"],
  ids: ["1092837465", "QB7740215"],
  other: ["Lakou Ficticia Solèy"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const outside = (text: string) => foldString(text.replace(PLACEHOLDER, " "));
const digitsOf = (text: string) => outside(text).replace(/\D/gu, "");

function check(text: string, survives: (sent: string) => boolean, sheet: ClientSheet = SHEET): string | null {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
  if (back.unrestored.length) return "reported: " + JSON.stringify(text) + " " + JSON.stringify(back.unrestored);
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

// M1 -----------------------------------------------------------------------------------------------------
test("generated (round 12, M1): an international sheet phone, in every grouping, prefix and separator, never survives", (t) => {
  const phones: Array<{ sheet: string; country: string; groups: string[] }> = [
    { sheet: "+509 3755 0142", country: "509", groups: ["3755", "0142"] },
    { sheet: "+55 11 91234-5678", country: "55", groups: ["11", "91234", "5678"] },
    { sheet: "+58 412-555-0123", country: "58", groups: ["412", "555", "0123"] },
    { sheet: "+53 5 123 4567", country: "53", groups: ["5", "123", "4567"] },
    { sheet: "+52 55 1234 5678", country: "52", groups: ["55", "1234", "5678"] },
  ];
  const cases: Array<() => string | null> = [];
  for (const phone of phones) {
    const sheet: ClientSheet = { ...SHEET, phones: [phone.sheet] };
    const national = phone.groups.join("");
    const survives = (sent: string) => digitsOf(sent).includes(national.slice(-7));
    for (const prefix of ["", "+" + phone.country + " ", phone.country + " ", "00" + phone.country + " ", "011 " + phone.country + " ", "(" + phone.country + ") ", "+(" + phone.country + ") "]) {
      for (const sep of [" ", "-", ".", ""]) {
        const number = prefix + phone.groups.join(sep);
        for (const template of ["Tel: {X}", "{X}", "Phone | {X}", '{"phone":"{X}"}']) cases.push(() => check(template.replace("{X}", number), survives, sheet));
      }
    }
    cases.push(() => check("Tel: 0" + national, survives, sheet));
    if (phone.groups.length >= 3) cases.push(() => check("Cell: " + phone.groups.slice(1).join("-"), survives, sheet));
  }
  run(t, "international phone forms", cases);
});

// M2 -----------------------------------------------------------------------------------------------------
const NAMES = ["Thiago", "Titi", "Nadège", "Rafael", "Mackenson", "Ofelia", "Marjorie", "Lafontant", "Dorvilus", "Ximena", "Beaubrun"];
test("generated (round 12, M2): every name word before every apostrophe clitic, with any apostrophe, never survives", (t) => {
  const cases: Array<() => string | null> = [];
  for (const name of NAMES) {
    for (const clitic of ["ll", "d", "ve", "re", "a", "la", "l", "m", "n", "y"]) {
      for (const apostrophe of ["'", "\u{2019}", "\u{2BC}"]) {
        const form = name + apostrophe + clitic;
        for (const template of ["{X} scream", "[CHECK: {X} need BST]", "Manman di {X} malad"]) cases.push(() => check(template.replace("{X}", form), (sent) => new RegExp("(?<![\\p{L}])" + foldString(name) + "(?![\\p{L}])", "u").test(outside(sent))));
      }
    }
  }
  run(t, "clitic forms", cases);
  assert.deepEqual(unchanged(["it'll rain", "we'd go", "they're here", "l'école", "D'Angelo's mother"]), []);
});

// M3, M7 of round 11 extended ---------------------------------------------------------------------------
test("generated (round 12, M3): Portuguese diminutives and augmentatives, Spanish -ito after -on, and diminutives of short forms never survive", (t) => {
  const forms = ["Thiaguinho", "Thiaguinha", "Thiagozinho", "Titizinho", "Rafaelzinho", "Ofelinha", "Ofeliazinha", "Nadègezinha", "Marjorinha", "Mackensonzinho", "Thiagote", "Ximenota", "Rafinha", "Rafita", "Mackensito", "Mackencito"];
  const cases: Array<() => string | null> = [];
  for (const form of forms) for (const written of [form, form.toUpperCase(), form + "'s toys", form + " chegou"]) cases.push(() => check(written, (sent) => outside(sent).includes(foldString(form))));
  run(t, "diminutives", cases);
});

// M4 -----------------------------------------------------------------------------------------------------
test("generated (round 12, M4): the sheet street with its Spanish or Kreyòl type and no direction never survives", (t) => {
  const survives = (sent: string) => /(?<![\p{N}])27(?![\p{N}])/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const type of ["corte", "Corte", "Kou", "kou"]) {
    for (const num of ["27", "27th", "27yèm", "27èm"]) {
      for (const text of ["Viven en la " + num + " " + type + ", apartamento 12-D.", "la " + type + " " + num, num + " " + type + " del noroeste", "sou " + num + " " + type + " NW", type + " " + num + " NW", "15020 de la " + type + " " + num]) cases.push(() => check(text, survives));
    }
  }
  run(t, "street forms without a direction", cases);
  assert.deepEqual(unchanged(["la corte suprema", "Corte 3", "la 47 no fue", "a las 27 horas"]), []);
});

// M5 -----------------------------------------------------------------------------------------------------
test("generated (round 12, M5): an alphanumeric sheet ID with OCR's misreadings of each character, and separators, never survives", (t) => {
  const MISREAD: Record<string, string[]> = { Q: ["O", "0"], B: ["8"], "0": ["O", "o", "D"], "1": ["I", "l", "i"], "2": ["Z"], "5": ["S"] };
  const id = "QB7740215";
  const cases: Array<() => string | null> = [];
  const survives = (sent: string) => /774/u.test(outside(sent));
  for (let k = 0; k < id.length; k++) for (const alt of MISREAD[id[k]] ?? []) {
    const written = id.slice(0, k) + alt + id.slice(k + 1);
    for (const form of [written, written.toLowerCase(), written.slice(0, 2) + " " + written.slice(2), written.slice(0, 2) + "-" + written.slice(2, 5) + "-" + written.slice(5)]) cases.push(() => check("ID " + form, survives));
  }
  run(t, "OCR ID forms", cases);
  assert.deepEqual(unchanged(["Item QB 12", "QB rating 7", "Level 2B"]), []);
});

// M6 -----------------------------------------------------------------------------------------------------
test("generated (round 12, M6): the school in lowercase and with its words abbreviated, as district headers print it, never survives", (t) => {
  const survives = (sent: string) => /coral|marsh|(?<![\p{L}])fict(?![\p{L}])|(?<![\p{L}])crl(?![\p{L}])|mrsh/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const coral of ["Coral", "coral", "CORAL", "Crl", "Cor."]) {
    for (const marsh of ["Marsh", "marsh", "MARSH", "Mrsh", "Mar."]) {
      for (const rest of ["", " Ficticio", " FICT", " Fict.", " Fict K-8 Ctr", " K-8", " K8 Center", " Fictic. K-8 Ctr."]) {
        const school = coral + " " + marsh + rest;
        if (/^(?:Cor\.|Crl) (?:Mar\.|Mrsh)$/u.test(school)) continue;
        cases.push(() => check("He goes to " + school + ".", survives));
      }
    }
  }
  run(t, "school forms", cases);
  assert.deepEqual(unchanged(["coral reef", "the marsh", "K-8 Center", "Cor. mar. ensayos", "a marsh walk"]), []);
});

// M7, M8 -------------------------------------------------------------------------------------------------
test("generated (round 12, M7 and M8): a Roman month first after a date label, and a letterlike symbol after a name, never survive", (t) => {
  const cases: Array<() => string | null> = [];
  for (const label of ["DOB: ", "DOB ", "Fecha de nacimiento: ", "Date of birth | "]) for (const sep of ["-", "/", "."]) cases.push(() => check(label + "V" + sep + "8" + sep + "2020", (sent) => /2020/u.test(sent)));
  for (const name of NAMES) for (const symbol of ["™", "℠", "℡", "№1", "㏇", "ª", "®"]) cases.push(() => check(name + symbol + " was seen", (sent) => outside(sent).replace(/[^\p{L}]/gu, "").includes(foldString(name))));
  run(t, "Roman months and symbols", cases);
  assert.deepEqual(unchanged(["Section V-8-2020 rubric", "el 1º de mayo", "la 2ª sesión", "BASC™ scores"]), []);
});

// M9 -----------------------------------------------------------------------------------------------------
test("generated (round 12, M9): spellings by sound are hidden when they sound the same, listed when only vowels differ; short endings are hidden; clinical words never match", (t) => {
  const hidden = ["Nadèj", "Nadej", "Makenson", "Lafontan", "Tiyago", "Tiago", "Ofelya", "Majori", "Ksimena", "Kinyonès", "Kinyones", "Kenson"];
  const listed = ["Bobren", "Bobrin", "Dòvilis", "Dovilis", "Rafayèl", "Rafayel"];
  const cases: Array<() => string | null> = [];
  for (const word of hidden) for (const template of ["{X} te vini.", "Notes: {X} said yes.", "Manman {X}"]) cases.push(() => check(template.replace("{X}", word), (sent) => outside(sent).includes(foldString(word))));
  for (const word of listed) {
    cases.push(() => {
      const result = new Deidentifier(SHEET, { today: TODAY }).deidentify(word + " te vini.");
      return result.possible.some((p) => p.text === word) ? null : "not listed: " + word;
    });
  }
  run(t, "sound spellings", cases);
  // Every capitalized word of the fixtures' sources and reports (clinical, legal and ordinary words) stays as it is.
  const root = path.join(import.meta.dirname, "..", "fixtures");
  const texts = [
    ...readdirSync(path.join(root, "cases")).flatMap((c) => readdirSync(path.join(root, "cases", c)).filter((f) => f.endsWith(".md")).map((f) => readFileSync(path.join(root, "cases", c, f), "utf8"))),
    ...readdirSync(path.join(root, "pdf-text", "expected")).map((f) => readFileSync(path.join(root, "pdf-text", "expected", f), "utf8")),
  ];
  const words = [...new Set(texts.flatMap((text) => text.match(/(?<![\p{L}])\p{Lu}\p{Ll}{4,}(?![\p{L}])/gu) ?? []))];
  const changed = unchanged(words);
  t.diagnostic(words.length + " capitalized words of the fixtures, " + changed.length + " changed");
  assert.deepEqual(changed, []);
});

// S1, S2 -------------------------------------------------------------------------------------------------
test("generated (round 12, S1 and S2): month words that are everyday words, and Spanish 'me', next to a day-sized number change no line for any birth day", (t) => {
  const lines = [
    "A los {d} me dijo en 2019 que no.", "Scores of {d} may indicate risk", "A score of {d} may suggest delay", "He may {d} times ask for help",
    "Two weeks ago {d} tantrums were recorded", "ago {d} ensayos", "Set {d} of the token board", "target set {d}", "program set {d} mastered", "Set {d}, 2020 edition",
    "sep {d} cards on the table", "jun {d} items", "Jan {d} trials (Jan is the RBT)", "ene {d}", "abr {d}", "march {d} steps to the door", "a las {d} me llamó", "8 out of 10 trials (2019 norms)",
  ];
  let checks = 0;
  const changed: string[] = [];
  for (const month of [1, 3, 4, 5, 6, 8, 9]) {
    for (let day = 1; day <= 28; day += 3) {
      const sheet: ClientSheet = { ...SHEET, client: { ...SHEET.client, dateOfBirth: "2019-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0") } };
      const engine = new Deidentifier(sheet, { today: TODAY });
      for (const line of lines) {
        const text = line.replace("{d}", String(day));
        checks++;
        if (engine.deidentify(text).text !== text) changed.push(month + "/" + day + ": " + text);
      }
    }
  }
  t.diagnostic(checks + " month-word lines, " + changed.length + " changed");
  assert.deepEqual(changed.slice(0, 20), []);
  // And the real dates still are read.
  const sheet: ClientSheet = { ...SHEET, client: { ...SHEET.client, dateOfBirth: "2020-05-08" } };
  for (const text of ["el 08-may-2020", "He turns 7 on may 8.", "le 8 mai 2020", "Li fèt 8 me 2020", "May 8, 2020", "born on the 8th of may"]) assert.notEqual(new Deidentifier(sheet, { today: TODAY }).deidentify(text).text, text, text);
});
