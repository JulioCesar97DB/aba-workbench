import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, looksRawOrEncoded, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * Review round 18's families (T9, PR 1), generated. Invented people only: the round's own sheet, whose values include calendar
 * words, a state and stop-list surnames on purpose. The coordinator's rule: a token that is a sheet value, or has its sound key,
 * is always hidden, whatever list it is also on.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Carolina Djenika", lastName: "Kaufman Dimanche", nicknames: ["Kaki"], dateOfBirth: "2020-04-17" },
  caregivers: [{ firstName: "Avril", lastName: "Dimanche", relation: "mother" }, { firstName: "Héctor Domingo", lastName: "Kaufman Rosario", relation: "father" }],
  family: [
    { firstName: "Woodley", lastName: "Kaufman", nicknames: ["Ti Wood"], relation: "brother" }, { firstName: "Mirlande", lastName: "Dimanche", nicknames: ["Manmi Mimi"], relation: "grandmother" },
    { firstName: "Yolanda", lastName: "Rosario", nicknames: ["Titi Yoli"], relation: "aunt" },
  ],
  professionals: [
    { firstName: "Gwendolyn", lastName: "Gesell", relation: "BCBA" }, { firstName: "Ramón", lastName: "Woodcock", relation: "SLP" }, { firstName: "Fabiola", lastName: "Boehm", relation: "OT" },
    { firstName: "Marcus", lastName: "Griffiths", relation: "pediatrician" }, { firstName: "Nadine", lastName: "Secord", relation: "teacher" }, { firstName: "Wisly", lastName: "Gilliam", relation: "RBT" },
    { firstName: "Ileana", lastName: "Rossetti", relation: "school psychologist" }, { firstName: "Kerline", lastName: "Zimmerman", relation: "case manager" },
  ],
  schools: ["Naranja Ficticia K-8 Center"],
  addresses: ["14820 SW 288th Street, Unit 7C, Homestead, FL 33033"],
  phones: ["(305) 555-0143", "+509 4721 6630"],
  emails: ["avril.dimanche@example.org"],
  ids: ["7719305528", "Student ID 3048817", "MRN HM-40926"],
  other: ["Lakou Ficticia Family Support"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const words = (sent: string) => " " + foldString(sent.replace(PLACEHOLDER, " ")).replace(/[^\p{L}\p{N}]+/gu, " ") + " ";

function check(text: string, survives: (sent: string) => boolean): string | null {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sent = engine.deidentify(text).text;
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (reidentify(sent, engine.map).text !== text) return "restored otherwise: " + JSON.stringify(text);
  return null;
}
const has = (...names: string[]) => (sent: string) => names.some((n) => words(sent).includes(" " + n + " "));

function run(t: { diagnostic: (s: string) => void }, what: string, cases: Array<() => string | null>): void {
  const failures = cases.map((c) => c()).filter((f): f is string => f !== null);
  t.diagnostic(cases.length + " " + what + ", " + failures.length + " failed");
  assert.deepEqual(failures.slice(0, 20), []);
}

function unchanged(lines: string[]): string[] {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  return lines.filter((line) => engine.deidentify(line).text !== line);
}

// M1, M3, M4 ---------------------------------------------------------------------------------------------
test("generated (round 18, M1, M3, M4): a first name and a surname that are calendar words, states or their Kreyòl spellings are hidden in every cell, slash and comma position", (t) => {
  const pairs: Array<[string, string]> = [["Avril", "Dimanche"], ["Avril", "Dimanch"], ["Carolina", "Kaufman"], ["Carolina", "Kofman"], ["Mirlande", "Dimanche"], ["Mirlann", "Dimanch"], ["Domingo", "Kaufman"], ["Carolina", "Dimanch"]];
  const frames = ["{F} | {L}", "{L} | {F}", "Mother | {F} | {L}", "{L}, {F} | mother", "{F}/{L}", "{L}/{F}", "{F} | {L} | (305) 555-0143", "{F};{L}", "{F}, {L}", "{L}, {F}", "mother: {F} | {L}", "{F} {L}/{F}", "{F} {L} se manman li.", "Madan {L}", "manman l {F} {L}"];
  const cases: Array<() => string | null> = [];
  for (const [f, l] of pairs) for (const frame of frames) {
    const text = frame.replaceAll("{F}", f).replaceAll("{L}", l);
    cases.push(() => check(text, has(...[f, l].filter((w) => text.includes(w)).map((w) => foldString(w)))));
  }
  for (const text of ["Kofman, Carolina", "Smith, Carolina", "KAUFMAN, CAROLINA"]) cases.push(() => check(text, has("carolina")));
  run(t, "calendar and state name pairs", cases);
  // A weekday or a month in lowercase, which no sheet value is written as, stays; capitalized, it is the surname's sound and is hidden.
  assert.deepEqual(unchanged(["Sesyon dimanch la", "le dimanche", "en avril"]), []);
  assert.deepEqual(unchanged(["Dimanch se jou repo"]), ["Dimanch se jou repo"]);
});

// M2 -----------------------------------------------------------------------------------------------------
test("generated (round 18, M2): a name hyphenated at a page's end, with a running header or footer between the halves, is hidden", (t) => {
  const furniture = [
    [], ["KAUFMAN DIMANCHE, CAROLINA        Psychoeducational Evaluation"], ["Page 1 of 6"], ["Confidential", "Page 1 of 6"], ["Naranja Ficticia K-8 Center", "Psychoeducational Evaluation"],
  ];
  const cases: Array<() => string | null> = [];
  for (const [word, cut] of [["Kaufman", 4], ["Dimanche", 3], ["Carolina", 5], ["Secord", 3], ["Griffiths", 5], ["Mirlande", 4]] as const) {
    for (const before of furniture) for (const after of furniture) {
      const text = "Seen with " + word.slice(0, cut) + "-\n" + [...before, "--- Page 2 of 6 ---", ...after].join("\n") + "\n" + word.slice(cut) + " on two occasions.";
      cases.push(() => check(text, (sent) => words(sent.replace(/-\n[\s\S]*\n/u, "")).includes(" " + foldString(word) + " ") || /(?<![\p{L}])-\n/u.test(sent) && sent.includes(word.slice(cut) + " on")));
    }
  }
  run(t, "hyphenations across page furniture", cases);
  assert.deepEqual(unchanged(["A well-\n--- Page 2 of 6 ---\nknown fact"]), []);
});

// M5, M6 -------------------------------------------------------------------------------------------------
test("generated (round 18, M5 and M6): the MRN with an OCR letter, and Kreyòl spellings beside a name or after a relation, are hidden; a spelling alone is listed", (t) => {
  const cases: Array<() => string | null> = [];
  for (const form of ["MRN: HM-4O926", "Chart HM–4O926", "HM-4O926", "HM 4O926", "MRN HM-4O9Z6", "MRN: 4O926", "hm-4o926"]) cases.push(() => check(form, (sent) => /4[0o]9[2z]6/iu.test(sent)));
  for (const [text, word] of [["Papa l, Ektò, travay lannwit.", "ekto"], ["Ektò Kaufman", "ekto"], ["papa l Ektò Kofman", "ekto"], ["Nadin Sekò", "seko"], ["Fabyola Bem", "bem"], ["Makis Grifit", "grifit"], ["Karolin Kaufman", "karolin"], ["Avril Dimanch se manman li.", "dimanch"], ["Grann li, Mirlann Dimanch, rete avè yo.", "dimanch"]] as const) {
    cases.push(() => check(text, has(word)));
  }
  run(t, "MRN and Kreyòl forms", cases);
  const engine = new Deidentifier(SHEET, { today: TODAY });
  for (const [text, word] of [["Sekò te la", "Sekò"], ["Li fèt 17 avril 2020 Omsted.", "Omsted"], ["the homestead", "homestead"]] as const) {
    assert.ok(engine.deidentify(text).possible.some((p) => p.text === word), text);
  }
  assert.deepEqual(unchanged(["Score 4O926", "The Bem test"]), []);
});

// R1, R2, S1 ---------------------------------------------------------------------------------------------
test("generated (round 18, R1, R2, S1): every HTML named reference between letters or digits is refused; punctuation inside a name word is read; a Markdown escape is not refused", (t) => {
  const names = JSON.parse(readFileSync(new URL("./html-named-references.json", import.meta.url), "utf8")) as string[];
  const passed = names.filter((name) => !looksRawOrEncoded("Kauf&" + name + ";man").raw || !looksRawOrEncoded("305&" + name + ";555").raw);
  t.diagnostic(names.length + " named references between letters and between digits, " + passed.length + " not refused");
  assert.deepEqual(passed.slice(0, 20), []);
  assert.deepEqual(["M&Ms", "PB&J", "AT&T", "R&D", "H&M", "IOA<80%"].filter((x) => looksRawOrEncoded(x).raw), []);
  for (const text of ["Kauf<>man", "Kauf{man}"]) assert.ok(looksRawOrEncoded(text).raw, text);
  const cases: Array<() => string | null> = [];
  for (const text of ["Kauf\u{2043}man", "Kauf" + String.fromCharCode(0x9d) + "man", "Kauf[man]", "Kauf(man)", "Kauf/man", "Kauf\u{2026}man Dimanche", "Kauf'man Dimanche", "Kauf.man Dimanche"]) cases.push(() => check(text, has("kauf", "kaufman")));
  run(t, "name words cut by a mark", cases);
  assert.equal(looksRawOrEncoded("Use the form ABA\\_Intake\\_v2 from the portal").raw, false);
});

// O1, O2 -------------------------------------------------------------------------------------------------
test("generated (round 18, O1 and O2): a title, a sheet surname and an instrument lose only the surname", (t) => {
  const titles = ["Ms.", "Mrs.", "Dr.", "Mr."];
  const surnames = ["Secord", "Griffiths", "Gesell", "Boehm", "Gilliam", "Rossetti", "Zimmerman", "Woodcock", "Kaufman", "Dimanche"];
  const instruments = ["BASC-3 TRS", "BASC-3 PRS", "Vineland-3", "Vineland Teacher Rating Form", "M-CHAT-R/F", "ADOS-2", "CARS-2", "SRS-2", "ABAS-3", "PLS-5", "CELF-5", "WPPSI-IV", "FBA", "VB-MAPP"];
  const wrong: string[] = [];
  let count = 0;
  for (const title of titles) for (const surname of surnames) for (const instrument of instruments) {
    for (const form of [title + " " + surname + "'s " + instrument + " was returned.", title + " " + surname + "\u{2019}s " + instrument + " was returned.", title + " " + surname + " " + instrument + " was returned."]) {
      count++;
      const sent = new Deidentifier(SHEET, { today: TODAY }).deidentify(form).text;
      if (sent.replace(PLACEHOLDER, "") !== form.replace(surname, "")) wrong.push(form + " -> " + sent);
    }
  }
  t.diagnostic(count + " title, surname and instrument lines, " + wrong.length + " changed beyond the surname");
  assert.deepEqual(wrong.slice(0, 10), []);
  // A sheet surname inside an instrument's name is hidden by the rule; the rest of the name stays.
  assert.equal(new Deidentifier(SHEET, { today: TODAY }).deidentify("Woodcock-Johnson IV Tests of Achievement").text.replace(PLACEHOLDER, ""), "-Johnson IV Tests of Achievement");
});
