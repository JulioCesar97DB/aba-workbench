import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";
import { soundKey } from "../src/main/deidentify/names.ts";
import { isProtectedTerm } from "../src/main/deidentify/protected-words.ts";

/*
 * Review round 13's families (T9, PR 1), generated: each finding with its whole family, and the sound key's stop list.
 * Invented people only: the round's own sheet.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Jhonley Josué", lastName: "Exantus Peguero", nicknames: ["Nono"], preferredName: "Jhonley", dateOfBirth: "2021-03-11" },
  caregivers: [
    { firstName: "Guerline", lastName: "Exantus", relation: "mother" },
    { firstName: "Yohandry", lastName: "Peguero Almonte", relation: "father" },
  ],
  family: [
    { firstName: "Dieuveut", lastName: "Exantus", relation: "sister" },
    { firstName: "Altagracia", lastName: "Almonte", nicknames: ["Tata"], relation: "grandmother" },
  ],
  professionals: [
    { firstName: "Ilana", lastName: "Wexler", relation: "psychologist" },
    { firstName: "Roselande", lastName: "Jeudy", relation: "ESE teacher" },
    { firstName: "Osvaldo", lastName: "Brito Sención", relation: "pediatrician" },
  ],
  schools: ["Banyan Creek Ficticia Elementary"],
  addresses: ["20431 SW 87th Avenue, Apt 7C, Cutler Bay, FL 33189"],
  phones: ["(786) 555-0148", "+33 6 55 01 23 45"],
  emails: ["g.exantus84@example.net"],
  ids: ["8805123467", "HC-0045821"],
  other: ["Église Bon Berger Ficticia"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const outside = (text: string) => foldString(text.replace(PLACEHOLDER, " "));

function hiddenOrListed(text: string, word: string, sheet: ClientSheet = SHEET): string | null {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const result = engine.deidentify(text);
  if (reidentify(result.text, engine.map).text !== text) return "restored otherwise: " + text;
  const hidden = !new RegExp("(?<![\\p{L}])" + foldString(word) + "(?![\\p{L}])", "u").test(outside(result.text));
  const listed = result.possible.some((p) => foldString(p.text).includes(foldString(word)));
  return hidden || listed ? null : "sent and not listed: " + JSON.stringify(text) + " -> " + JSON.stringify(result.text);
}

function check(text: string, survives: (sent: string) => boolean, sheet: ClientSheet = SHEET): string | null {
  const engine = new Deidentifier(sheet, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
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

// S1 -----------------------------------------------------------------------------------------------------
test("generated (round 13, S1, reversed in round 18): a test, a weekday or a month with the sound key of a sheet name is hidden; a mere look-alike is not", (t) => {
  const collisions: Array<[string, string]> = [
    ["Wechsler", "Wexler"], ["Wechsler", "Weksler"], ["Kaufman", "Coffman"], ["Kaufman", "Kofman"], ["Beery", "Berry"], ["Conners", "Konners"],
    ["Brigance", "Brigans"], ["Carolina", "Karolina"], ["Durand", "Duran"], ["Lundi", "Lundy"], ["Mardi", "Mardy"], ["Jeudi", "Jeudy"],
    ["Vendredi", "Vendredy"], ["Samedi", "Samedy"], ["Dimanche", "Dimanch"], ["Decembre", "Desembre"],
  ];
  // The coordinator's rule (review round 18): a token that is a sheet value or has its sound key is always hidden, whatever list
  // it is also on. Over-hiding a test that shares a sheet name's sound is accepted; a leak is not.
  const wrong: string[] = [];
  let lines = 0;
  for (const [term, name] of collisions) {
    const sheet: ClientSheet = { client: { firstName: "Zzyqa", lastName: "Qqxz", dateOfBirth: "2021-03-11" }, professionals: [{ firstName: "Pat", lastName: name }, { firstName: name, lastName: "Vvqx" }] };
    const texts = [term + " | 12 | 85 | Average", "The " + term + " was reviewed.", term.toUpperCase() + " SUMMARY", "[CHECK: " + term + " or Bayley?]", term + " Preschool and Primary Scale of Intelligence (WPPSI-IV)"];
    lines += texts.length;
    const sameSound = soundKey(foldString(term)) === soundKey(foldString(name));
    const changed = unchanged(texts, sheet);
    if (sameSound && changed.length !== texts.length) wrong.push(name + ": kept " + texts.filter((l) => !changed.includes(l)).join(" / "));
    if (!sameSound && changed.length) wrong.push(name + ": hidden " + changed.join(" / "));
  }
  t.diagnostic(lines + " lines of " + collisions.length + " collisions");
  assert.deepEqual(wrong, []);
  for (const word of ["wechsler", "kaufman", "beery", "carolina", "jeudi", "samedi", "dimanche", "decembre", "vineland", "behavior", "therapy", "miami"]) assert.ok(isProtectedTerm(word), word);
  // With no sheet name of that sound, they stay.
  assert.deepEqual(unchanged(["He was born in North Carolina.", "Samedi matin il dort.", "Lundi | 3 | 4", "Durand, V. M. (Functional Communication Training)", "Conners 4 Parent form"]), []);
  assert.deepEqual(unchanged(["Jeudi, il a eu 3 crises."]), ["Jeudi, il a eu 3 crises."]);
});

// M1 -----------------------------------------------------------------------------------------------------
test("generated (round 13, M1): spellings of a sheet name by Kreyòl, Spanish and English convention are hidden or listed", (t) => {
  const spellings = [
    "Djonli", "Djonle", "Djonlè", "Djèlin", "Woslann", "Woselann", "Rozlann", "Rozland", "Rozlande", "Pegewo", "Egzantis", "Egzantus", "Ezantus", "Eksanti",
    "Wèksle", "Wexlè", "Dyevè", "Dyeve", "Jevè", "Jozwe", "Jozye", "Oswaldo", "Osbaldo", "Oswald", "Vexler", "Johandry", "Jhoandry", "Llohandry", "Yojandri",
    "Yoandi", "Yonley", "Yonli", "Almont", "Almonti", "Almón", "Jonlee", "Jhonlee", "Dieuvent", "Senció", "Roslande", "Gherline", "Peghero", "Peyero",
    "Altagratia", "Artagracia", "Osvardo", "Hosue", "Joshua",
  ];
  const cases: Array<() => string | null> = [];
  for (const word of spellings) for (const template of ["{X} renmen jwe.", "Notas: {X} vino hoy", "Seen with {X}."]) cases.push(() => hiddenOrListed(template.replace("{X}", word), word));
  run(t, "spellings by convention", cases);
});

// M2 -----------------------------------------------------------------------------------------------------
test("generated (round 13, M2): pet names that repeat a sheet name's first syllable are listed", (t) => {
  const cases: Array<() => string | null> = [];
  for (const word of ["Yoyo", "Yoyi", "Gege", "Gèjè", "Guégué", "Didi", "Dyedye", "Roro", "Jojo", "Djodjo", "Jhonjhon"]) for (const template of ["{X} te vini.", "Grandma calls him {X}."]) cases.push(() => hiddenOrListed(template.replace("{X}", word), word));
  run(t, "pet names", cases);
  for (const word of ["Mama", "Papa", "Coco", "Toto", "Lala"]) assert.deepEqual(new Deidentifier(SHEET, { today: TODAY }).deidentify(word + " came.").possible, [], word);
});

// M3 -----------------------------------------------------------------------------------------------------
test("generated (round 13, M3): the city's distinctive word alone is hidden when capitalized, listed in lowercase and by sound", (t) => {
  const survives = (sent: string) => /cutler/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const form of ["Cutler", "CUTLER", "Cutler B.", "Cutlerbey", "Cutler Ridge", "Cutler, FL"]) for (const template of ["the family lives in {X}", "en {X} desde 2023", "nan {X}", "near {X}"]) cases.push(() => check(template.replace("{X}", form), survives));
  for (const word of ["Kotlè", "Kotle", "Kutler", "Cutle"]) cases.push(() => hiddenOrListed("Li rete " + word + " Be.", word));
  cases.push(() => hiddenOrListed("the cutler sharpened knives", "cutler"));
  run(t, "city forms", cases);
  assert.deepEqual(unchanged(["Miami Beach", "Bay Harbor", "Cutlery set", "the bay"]), []);
});

// M4 -----------------------------------------------------------------------------------------------------
test("generated (round 13, M4): the unit after Kreyòl, French and short unit words, a dash, or before a unit word in brackets never survives", (t) => {
  const survives = (sent: string) => /(?<![\p{L}\p{N}])7[ .-]?c(?![\p{L}\p{N}])/u.test(outside(sent));
  const cases: Array<() => string | null> = [];
  for (const word of ["apatman", "aptman", "ap.", "appartement", "appt", "app.", "dpto", "logement", "porte", "chanm", "apt-", "number"]) for (const form of ["7C", "7-C", "7c"]) cases.push(() => check("Nou rete nan " + word + (word.endsWith("-") ? "" : " ") + form + ", Cutler Bay.", survives));
  for (const form of ["7C (apartment)", "7C (apt)", "7C (apatman)"]) cases.push(() => check(form, survives));
  run(t, "unit forms", cases);
  assert.deepEqual(unchanged(["Level 7C", "Item 7C | 2 | 1 | 0", "li ap manje", "number 7 of the list"]), []);
});

// M5 -----------------------------------------------------------------------------------------------------
test("generated (round 13, M5): the DOB with its day in Kreyòl or Portuguese words never survives", (t) => {
  const cases: Array<() => string | null> = [];
  const dobs: Array<[string, string, string, string]> = [["2021-03-11", "onz", "onze", "mas"], ["2020-03-12", "douz", "doze", "mas"], ["2019-03-15", "kenz", "quinze", "mas"], ["2018-03-21", "venteyen", "vinte e um", "mas"]];
  for (const [dob, ht, pt, mas] of dobs) {
    const sheet: ClientSheet = { ...SHEET, client: { ...SHEET.client, dateOfBirth: dob } };
    const survives = (sent: string) => new RegExp("(?:" + foldString(ht) + "|" + foldString(pt) + ")(?:yem)?(?: jou)?[^\\n]{0,4}(?:mas|marco)", "u").test(outside(sent));
    for (const text of ["Li fèt " + ht + " " + mas + " " + dob.slice(0, 4), "li fèt " + ht + "yèm jou " + mas + " " + dob.slice(0, 4), "Li fèt " + ht + " " + mas + " de mil venteyen", pt + " de março de " + dob.slice(0, 4), "nasceu em " + pt + " de março de " + dob.slice(0, 4)]) cases.push(() => check(text, survives, sheet));
  }
  run(t, "day-in-words dates", cases);
  assert.deepEqual(unchanged(["de marzo de 2020", "Tengo dos mas que tú", "twa mas pase", "onze de março"]), []);
});

// M6, S2 -------------------------------------------------------------------------------------------------
test("generated (round 13, M6 and S2): the other value joined and by sound is caught; its clinical and church words are never hidden", (t) => {
  const cases: Array<() => string | null> = [];
  for (const form of ["Bonberger", "BONBERGER", "bon_berger.pdf", "bon-berger", "@bonberger"]) cases.push(() => check("Li ale nan " + form + ".", (sent) => /bonberger|bon.berger/u.test(outside(sent))));
  for (const word of ["Bèje", "Bèjè", "Berjé", "Bergé"]) cases.push(() => hiddenOrListed("Legliz Bon " + word + " la", word));
  run(t, "other-value forms", cases);
  const others: Array<[string, string[]]> = [
    ["Little Steps Therapy Ficticia", ["Speech Therapy 2x week", "Occupational Therapy evaluation"]],
    ["Pasitos Felices Behavior Ficticio", ["Applied Behavior Analysis", "Behavior Assessment System for Children", "Positive Behavior Support"]],
    ["Bright Path Autism Learning Ficticia", ["Autism Spectrum Disorder (F84.0)", "Learning Readiness | 3 | 4"]],
    ["Ti Zanj Ficticia Daycare", ["Daycare attendance: 3 days"]],
    ["Église Bon Berger Ficticia", ["Église Saint-Pierre", "L'Église catholique", "Legliz la"]],
  ];
  const changed = others.flatMap(([other, lines]) => unchanged(lines, { ...SHEET, other: [other] }).map((l) => other + ": " + l));
  assert.deepEqual(changed, []);
});
