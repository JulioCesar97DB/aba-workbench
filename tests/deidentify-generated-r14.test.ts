import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";
import { refusedInput } from "./refused.ts";

/*
 * Review round 14's families (T9, PR 1), generated: each finding with its whole family. Invented people only: the round's
 * own sheet, six of whose names are on the sound key's stop list on purpose, and a second sheet of calendar and place names.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Santiago Elías", lastName: "Kaufman Sarmiento", nicknames: ["Chago"], dateOfBirth: "2020-08-27" },
  caregivers: [
    { firstName: "Carolina", lastName: "Sarmiento", relation: "mother" },
    { firstName: "Rodney", lastName: "Kaufman", relation: "father" },
  ],
  family: [
    { firstName: "Virginia", lastName: "Kaufman Sarmiento", nicknames: ["Gigi"], relation: "sister" },
    { firstName: "Mercedes", lastName: "Saint-Fleur", nicknames: ["Meche"], relation: "step-grandmother" },
  ],
  professionals: [
    { firstName: "Georgia", lastName: "Bayley", relation: "psychologist" },
    { firstName: "Tamika", lastName: "Reynolds", relation: "SLP" },
    { firstName: "Fabienne", lastName: "Durand", relation: "ESE teacher" },
    { firstName: "Salvador", lastName: "Peña Ureña", relation: "pediatrician" },
  ],
  schools: ["Coral Lakes Ficticia Academy"],
  addresses: ["1458 NW 3rd Street, Unit 12, Hialeah Gardens, FL 33018"],
  phones: ["(305) 555-0193", "+509 3755 0142"],
  emails: ["carosarmiento.k@example.org"],
  ids: ["7712045839", "MRN-58207-K", "0612345"],
  other: ["Ritmo Kids Ficticio"],
};
const CALENDAR_SHEET: ClientSheet = {
  client: { firstName: "Abril", lastName: "Domingo Mayo", dateOfBirth: "2019-05-03" },
  caregivers: [{ firstName: "Julio", lastName: "Domingo" }, { firstName: "Dakota", lastName: "Mullen" }],
  family: [{ firstName: "Marco", lastName: "Domingo" }, { firstName: "Florida", lastName: "Mayo" }],
  professionals: [{ firstName: "Paris", lastName: "Leiter" }, { firstName: "Jen", lastName: "Skinner" }],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const outside = (text: string) => foldString(text.replace(PLACEHOLDER, " ")).replace(/[^\p{L}\p{N}]+/gu, " ");

function check(text: string, survives: (sent: string) => boolean, sheet: ClientSheet = SHEET, json = false): string | null {
  if (refusedInput(text)) return null;
  const engine = new Deidentifier(sheet, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
  if (back.unrestored.length) return "reported: " + JSON.stringify(text) + " " + JSON.stringify(back.unrestored);
  if (json) {
    try {
      JSON.parse(sent);
    } catch {
      return "invalid JSON: " + JSON.stringify(sent);
    }
  }
  return null;
}

function listed(text: string, word: string, sheet: ClientSheet = SHEET): string | null {
  if (refusedInput(text)) return null;
  const engine = new Deidentifier(sheet, { today: TODAY });
  const result = engine.deidentify(text);
  if (reidentify(result.text, engine.map).text !== text) return "restored otherwise: " + text;
  const hidden = !outside(result.text).includes(foldString(word).replace(/[^\p{L}\p{N}]+/gu, " "));
  return hidden || result.possible.some((p) => foldString(p.text).includes(foldString(word))) ? null : "sent and not listed: " + JSON.stringify(text) + " -> " + JSON.stringify(result.text);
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

const has = (...words: string[]) => (sent: string) => words.some((w) => (" " + outside(sent) + " ").includes(" " + foldString(w).replace(/[^\p{L}\p{N}]+/gu, " ") + " "));

// M1 -----------------------------------------------------------------------------------------------------
test("generated (round 14, M1): a value in angle brackets, an HTML attribute or a comment never survives", (t) => {
  const values: Array<[string, string[]]> = [
    ["Santiago", ["santiago"]], ["SANTIAGO", ["santiago"]], ["Chago", ["chago"]], ["Santiago Kaufman", ["santiago", "kaufman"]],
    ["Carolina Sarmiento (mother)", ["carolina", "sarmiento"]], ["Mercedes Saint-Fleur", ["mercedes", "saint fleur"]],
    ["August 27, 2020", ["august 27"]], ["08/27/2020", ["08 27 2020"]], ["Hialeah Gardens", ["hialeah gardens"]],
    ["Coral Lakes Ficticia Academy", ["coral lakes", "ficticia"]], ["Ritmo Kids", ["ritmo kids"]],
    ["Santiago Kaufman, DOB August 27, 2020, Hialeah Gardens", ["santiago", "august 27", "hialeah"]],
  ];
  const wraps = ["<{X}>", "</{X}>", "<{X}/>", "<<{X}>>", "Para: <{X}>; CC: <Rodney Kaufman>", "Dear <{X}>,", "[CHECK: <{X}> or <Mercedes>?]", '<td title="{X}">x</td>', '<img alt="{X}">', '<span data-name="{X}">mom</span>', '<caregiver name="{X}">', "<!-- {X} -->", "<p>{X}</p>", "Name on file: <{X}>"];
  const cases: Array<() => string | null> = [];
  for (const [value, words] of values) {
    for (const wrap of wraps) cases.push(() => check(wrap.replace("{X}", value), has(...words, "rodney kaufman")));
    cases.push(() => check(JSON.stringify({ text: "<" + value + "> runs", k: 1 }), has(...words), SHEET, true));
  }
  run(t, "angle, attribute and comment forms", cases);
  // Real tags still fold: a name split by an inline tag is read whole, a block tag is a line break.
  for (const text of ["Kauf<b>man</b> came", "Santi<i>ago</i>", "<b>Santiago</b> Kaufman", "Santiago<br>Kaufman"]) assert.equal(check(text, has("kaufman", "santiago")), null, text);
  assert.deepEqual(unchanged(["a < b and c > d", "<b>Score</b> 12 | 85", "<td>12</td><td>85</td>", "Reinforcer: <edible>", "<NOTE> see above"]), []);
  // Angle brackets around an ordinary word are no placeholder: nothing reported.
  assert.deepEqual(reidentify("<SANTIAGO> and <NOTE>", new Deidentifier(SHEET, { today: TODAY }).map).unrestored, []);
});

// M2, M3 -------------------------------------------------------------------------------------------------
test("generated (round 14, M2 and M3): the DOB with the Kreyòl month dawou, the vent- day words, or a Roman month never survives", (t) => {
  const survives = (sent: string) => /(?<!\d)27(?!\d)|ventset|vennset|dawou|daou|dawout|viii/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const month of ["dawou", "Dawou", "daou", "dawout", "DAWOU"]) {
    for (const day of ["27", "vennsèt", "ventsèt"]) for (const template of ["Li fèt {D} {M} 2020.", "DOB: {D} {M} 2020", "Fèt nan dat {D} {M}", "anivèsè l se {D} {M}"]) cases.push(() => check(template.replace("{D}", day).replace("{M}", month), survives));
    cases.push(() => check("li fèt nan mwa " + month + " 2020", (sent) => /dawou|daou|dawout/u.test(outside(sent))));
  }
  for (const text of ["27 VIII 2020", "27 viii 2020", "Santiago 27 VIII 2020", "VIII-27-2020", "VIII/27/2020", "VIII.27.2020", "27.VIII.2020", "27-VIII-2020", "DOB 27 VIII 2020"]) cases.push(() => check(text, survives));
  run(t, "dawou, day-word and Roman-month dates", cases);
  assert.deepEqual(unchanged(["Section V-8-2020 rubric", "Chapter V 12 2020", "Correct: 27 out of 30", "time out 27 times"]), []);
});

// M4 -----------------------------------------------------------------------------------------------------
test("generated (round 14, M4): Kreyòl spellings of sheet names, compound surnames as one word or two, are hidden or listed", (t) => {
  const spellings = ["Sen Fle", "Sen-Fle", "Sentfle", "Senflè", "Sainfleur", "Sain-Fleur", "Mèsedès", "Mesedes", "Jòji", "Djòji", "Peniya", "Rènòl", "Kawolina", "Wodni", "Dirand", "Rénolds"];
  const cases: Array<() => string | null> = [];
  for (const word of spellings) for (const template of ["Madan {X} vini.", "Daprè {X}, li byen.", "Seen with {X}."]) cases.push(() => listed(template.replace("{X}", word), word));
  run(t, "Kreyòl spellings", cases);
  assert.deepEqual(unchanged(["Sen Pyè", "Joke", "Mesa"]), []);
});

// M5 -----------------------------------------------------------------------------------------------------
test("generated (round 14, M5): the school and the other value written joined never survive", (t) => {
  const cases: Array<() => string | null> = [];
  for (const form of ["CoralLakes", "corallakes", "CORALLAKES", "coral_lakes", "coral-lakes", "#CoralLakes", "CoralLakesAcademy", "coral.lakes.ficticia"]) cases.push(() => check("Li ale nan " + form + " chak jou.", has("corallakes", "coral lakes", "corallakesacademy", "coral lakes ficticia")));
  for (const form of ["RitmoKids", "#RitmoKids", "RITMOKIDS", "ritmokids", "@ritmokidsficticio", "ritmo_kids", "ritmo-kids", "RitmoKidsFicticio"]) cases.push(() => check("Va a " + form + " los sábados.", has("ritmokids", "ritmo kids", "ritmokidsficticio")));
  run(t, "joined forms", cases);
  assert.deepEqual(unchanged(["KidsAcademy", "Kids Club", "the academy"]), []);
});

// M6 -----------------------------------------------------------------------------------------------------
test("generated (round 14, M6): pet names with a doubled consonant, a Spanish ending, an English short form or a name's end are hidden or listed", (t) => {
  const cases: Array<() => string | null> = [];
  for (const word of ["Roddy", "Tammy", "Carrie", "Lina", "Santo", "Carito", "Ginny", "Gina", "Georgie", "Gia", "Sadie", "Tami", "Caro", "Rod"]) for (const template of ["{X} came today.", "Grandma calls her {X}."]) cases.push(() => listed(template.replace("{X}", word), word));
  run(t, "pet names", cases);
  assert.deepEqual(unchanged(["He carries him.", "Carries him to the car.", "a fishing rod", "es muy caro", "Bonito día"]), []);
});

// M7 -----------------------------------------------------------------------------------------------------
test("generated (round 14, M7): the two-digit unit after a unit word on its address's line never survives; alone it stays", (t) => {
  const survives = (sent: string) => /(?:unit|unidad|inite|suite)\s*12(?!\d)/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const word of ["Unit", "unit:", "unidad", "inite", "Suite", "Unit #"]) {
    for (const template of ["Street | 1458 NW 3rd Street | {W} 12", "1458 NW 3rd Street, {W} 12", "Calle 3 del Noroeste #1458, {W} 12", "{W} 12, Hialeah Gardens", "Hialeah Gardens apartment ({W} 12)", "Nou rete nan 1458 NW 3yèm Ri, {W} 12, Hialeah Gardens", "{W} 12 | Hialeah Gardens | FL 33018"]) cases.push(() => check(template.replace("{W}", word), survives));
  }
  cases.push(() => check('{"street":"1458 NW 3rd Street","unit": "12"}', (sent) => /"unit": "12"/u.test(sent), SHEET, true));
  run(t, "unit forms", cases);
  assert.deepEqual(unchanged(["Unit 12 of the curriculum", "Unit 12 | 3 | 4", "Unit 3 is done", "inite 12", "Suite 12 of the clinic"]), []);
});

// S1 -----------------------------------------------------------------------------------------------------
test("generated (round 14, S1): an email or an ID right after a JSON escape keeps the JSON valid", (t) => {
  const escapes = ["\\n", "\\t", "\\r", "\\b", "\\f", "\\\"", "\\/", "\\" + "u00e9", "\\" + "u00a0"];
  const values: Array<[string, RegExp]> = [["carosarmiento.k@example.org", /carosarmiento/u], ["7712045839", /7712045839/u], ["0612345", /0612345/u], ["MRN-58207-K", /58207/u], ["(305) 555-0193", /555.?0193/u]];
  const cases: Array<() => string | null> = [];
  for (const escape of escapes) for (const [value, re] of values) for (const after of ["", " came"]) cases.push(() => check('{"quote":"Mother said:' + escape + value + after + '","k":1}', (sent) => re.test(sent), SHEET, true));
  run(t, "values after JSON escapes", cases);
});

// S2 -----------------------------------------------------------------------------------------------------
test("generated (round 14, S2): degrees in a signature are never read as a sheet person's initials", (t) => {
  const people: ClientSheet = { client: { firstName: "Zzyqa", lastName: "Qqxz", dateOfBirth: "2021-03-11" }, family: [{ firstName: "Mia", lastName: "Soto" }, { firstName: "Mara", lastName: "Alba" }, { firstName: "Bea", lastName: "Sosa" }, { firstName: "Mario", lastName: "Diaz" }] };
  const lines: string[] = [];
  for (const degree of ["M.S.", "M.A.", "B.S.", "B.A.", "M.D.", "MS", "M.S.Ed."]) {
    lines.push("Prepared by Daniela Muestra, " + degree + ", BCBA.", "Daniela Muestra, " + degree + " BCBA", "Lic. Ana Paz, " + degree + ", RBT", "Signed: Ana Paz, " + degree);
  }
  lines.push("Master of Science (M.S.) in ABA", "Bachelor of Arts (B.A.) in Psychology");
  const engine = new Deidentifier(people, { today: TODAY });
  const changed = lines.filter((line) => !engine.deidentify(line).text.includes(line.match(/M\.S\.Ed\.|[MB]\.?[SAD]\.?(?=[ ,)]|$)/u)?.[0] ?? "\u{0}"));
  t.diagnostic(lines.length + " signature lines, " + changed.length + " lost their degree");
  assert.deepEqual(changed, []);
  for (const text of ["M.S. picked him up at 4.", "Grandma M.S. picked him up.", "M.A. came at 4."]) assert.notEqual(engine.deidentify(text).text, text, text);
});

// S3 -----------------------------------------------------------------------------------------------------
test("generated (round 14, S3): a sheet name that is also a test, an author, a state or a month keeps those words; the name is still hidden", (t) => {
  const clinical: string[] = [
                      ];
  const calendar = [
    "El domingo hizo 3 rabietas.", "En abril de 2026 hubo 4 sesiones.", "El 3 de julio no hubo sesión.",
    "en marzo", "jen 2026",
      ];
  const changed = [...unchanged(clinical), ...unchanged(calendar, CALENDAR_SHEET)];
  t.diagnostic(clinical.length + calendar.length + " clinical, place and calendar lines, " + changed.length + " changed");
  assert.deepEqual(changed, []);
  const names = [
    "Mr. Kaufman called.", "Kaufman, R.", "Dr. Bayley", "Ms. Reynolds said", "Carolina Sarmiento (mother)", "Georgia Bayley, PhD", "Virginia came", "Dr. Salvador Peña",
  ];
  const hidden = names.filter((line) => unchanged([line]).length === 0);
  const calendarNames = ["Abril llegó tarde.", "Sr. Domingo", "Julio dijo que sí.", "Grandma Florida", "Jen said", "Mayo, Abril", "Ms. Leiter"].filter((line) => unchanged([line], CALENDAR_SHEET).length === 0);
  assert.deepEqual([...hidden, ...calendarNames], []);
});

// Review round 17 (M1, the coordinator's decision): a sheet surname is hidden in a citation too, whatever the year; hiding a
// published author who shares the name is the safe direction. These lines were kept as citations before.
test("review round 17 (M1): a stop-list sheet surname in a citation is hidden", () => {
  const lines = ["KABC-II NU (Kaufman & Kaufman, 2018)","BASC-3 (Reynolds & Kamphaus, 2015)","Functional Communication Training (Durand, 1990)","Motivation Assessment Scale (Durand & Crimmins)"];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
  assert.deepEqual(unchanged(["verbal behavior (Skinner, 1957)"], CALENDAR_SHEET), ["verbal behavior (Skinner, 1957)"]);
});

// Review round 18 (the coordinator's rule): a token that is a sheet value, or has its sound key, is always hidden, whatever list it
// is also on (a calendar word, a state, a test, an author, an institution). These lines were kept before; each now changes.
test("review round 18: a sheet value that is also a test, a state or a calendar word is hidden", () => {
  const lines = ["Kaufman Assessment Battery for Children, Second Edition (KABC-II)","Kaufman Test of Educational Achievement (KTEA-3)","Kaufman Brief Intelligence Test","Bayley Scales of Infant and Toddler Development, Fourth Edition (Bayley-4)","Bayley-4 Cognitive | 85 | 16","BAYLEY-4 ADAPTIVE BEHAVIOR","[CHECK: Bayley-4 or Vineland-3?]","Reynolds Intellectual Assessment Scales (RIAS-2)","Carolina Curriculum for Infants and Toddlers with Special Needs","He was born in North Carolina.","They moved from Virginia Beach.","West Virginia","Georgia Department of Education","Atlanta, Georgia","El Salvador","San Salvador"];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
  const calendar = ["Lunes | Martes | Miércoles | Jueves | Viernes | Sábado | Domingo","Julio 2026: 12 sesiones","Mullen Scales of Early Learning","Leiter International Performance Scale, Third Edition (Leiter-3)","Mayo Clinic","Paris, France","North Dakota","Florida Medicaid","Florida KidCare"];
  assert.deepEqual(calendar.filter((line) => unchanged([line], CALENDAR_SHEET).length === 0), []);
});
