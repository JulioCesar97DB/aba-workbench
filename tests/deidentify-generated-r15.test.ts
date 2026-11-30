import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";
import { refusedInput } from "./refused.ts";

/*
 * Review round 15's families (T9, PR 1), generated: each finding with its whole family. Invented people only: the round's own
 * sheet, ten of whose names are on the sound key's stop list and two of which ("Mark", "Li") are HTML tag names, on purpose.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Jérémie Nathanaël", lastName: "Dixon Pierre-Louis", nicknames: ["Jéjé"], dateOfBirth: "2021-03-14" },
  caregivers: [
    { firstName: "Nadège", lastName: "Pierre-Louis", relation: "mother" },
    { firstName: "Denver", lastName: "Dixon", relation: "father" },
  ],
  family: [
    { firstName: "Montserrat", lastName: "Dixon Pierre-Louis", nicknames: ["Montse"], relation: "sister" },
    { firstName: "Altagracia", lastName: "Heron Batista", nicknames: ["Tata"], relation: "great-aunt" },
  ],
  professionals: [
    { firstName: "Lisandra", lastName: "Peabody", relation: "SLP" },
    { firstName: "Ingrid", lastName: "Achenbach", relation: "pediatrician" },
    { firstName: "Marisol", lastName: "Iwata", relation: "VE teacher" },
    { firstName: "Montana", lastName: "Squires", relation: "RBT" },
    { firstName: "Mark", lastName: "Sattler", relation: "school psychologist" },
    { firstName: "Wilner", lastName: "Kingston", relation: "OT" },
    { firstName: "Mei", lastName: "Li", relation: "case manager" },
  ],
  schools: ["Brisas del Lago Ficticia Elementary"],
  addresses: ["7731 SW 142nd Avenue, Apt 4B, Kendall Lakes, FL 33183"],
  phones: ["(786) 555-0148", "+509 4612 0377"],
  emails: ["nadege.pl2021@example.net"],
  ids: ["8834106275", "MRN 00471-JD", "0598812"],
  other: ["Tambora Kids Club"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
/** What is sent, read as plain text (markup, escapes and emphasis removed), placeholders out. */
const plainOutside = (sent: string) => foldString(sent.replace(PLACEHOLDER, " ")).replace(/\[[a-z0-9 ]*\]/gu, " ");

function check(text: string, survives: (sent: string) => boolean): string | null {
  if (refusedInput(text)) return null;
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
  if (back.unrestored.length) return "reported: " + JSON.stringify(text) + " " + JSON.stringify(back.unrestored);
  return null;
}

function listed(text: string, word: string): string | null {
  if (refusedInput(text)) return null;
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const result = engine.deidentify(text);
  if (reidentify(result.text, engine.map).text !== text) return "restored otherwise: " + text;
  const hidden = !plainOutside(result.text).includes(foldString(word));
  return hidden || result.possible.some((p) => foldString(p.text).includes(foldString(word).split(/[ -]/u)[0])) ? null : "sent and not listed: " + JSON.stringify(text) + " -> " + JSON.stringify(result.text);
}

function unchanged(lines: string[]): string[] {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  // A refused line is never sent, so it is not changed either.
  return lines.filter((line) => !refusedInput(line) && engine.deidentify(line).text !== line);
}

function run(t: { diagnostic: (s: string) => void }, what: string, cases: Array<() => string | null>): void {
  const failures = cases.map((c) => c()).filter((f): f is string => f !== null);
  t.diagnostic(cases.length + " " + what + ", " + failures.length + " failed");
  assert.deepEqual(failures.slice(0, 20), []);
}

const joined = (sent: string) => plainOutside(sent).replace(/[^\p{L}\p{N}]+/gu, "");

// M1, M2, M4, M5 -----------------------------------------------------------------------------------------
test("generated (round 15, M1, M2, M4, M5): a value split at any position by a tag, escaped markup or Markdown emphasis never survives", (t) => {
  const wrappers: Array<[string, string]> = [
    ['<span class="ff2">', "</span>"], ['<b style="font-weight:700">', "</b>"], ['<font face="Arial">', "</font>"], ['<sup class="s">', "</sup>"],
    ['<span lang="FR">', "</span>"], ["<nobr>", "</nobr>"], ["<kbd>", "</kbd>"], ["<o:p>", "</o:p>"], ["</w:t></w:r><w:r><w:t>", ""],
    ["&lt;b&gt;", "&lt;/b&gt;"], ["&lt;span class=&quot;x&quot;&gt;", "&lt;/span&gt;"], ["**", "**"], ["_", "_"], ["*", "*"], ["<!-- x -->", ""],
  ];
  const values: Array<[string, string]> = [
    ["Jérémie", "jeremie"], ["Nadège", "nadege"], ["Montserrat", "montserrat"], ["Altagracia", "altagracia"], ["Sattler", "sattler"], ["Achenbach", "achenbach"],
    ["8834106275", "8834106275"], ["5550148", "5550148"], ["33183", "33183"],
  ];
  const cases: Array<() => string | null> = [];
  for (const [open, close] of wrappers) {
    for (const [value, letters] of values) {
      for (let k = 1; k < value.length; k++) {
        const split = value.slice(0, k) + open + value.slice(k, Math.min(value.length, k + 2)) + close + value.slice(Math.min(value.length, k + 2));
        cases.push(() => check("Notes: " + split + " was seen.", (sent) => joined(sent).includes(letters)));
      }
    }
  }
  for (const text of ['8834<span class="x">-</span>106<span class="x">-</span>275', 'DOB: 03/<span class="d">14</span>/2021', 'DOB: 14<sup class="x">th</sup> March 2021', '<p class="MsoNormal"><span lang="ES">Nad</span><span lang="FR">ège</span></p>']) {
    cases.push(() => check(text, (sent) => /8834106275|0314|14march|nadege/u.test(joined(sent))));
  }
  run(t, "split values", cases);
  assert.deepEqual(unchanged(["<b>Score</b> 12 | 85", "**Note:** see the plan", "snake_case_key: 3", "a * b * c", "<td>12</td><td>85</td>", "_Antecedent_ | 3", "<!-- page 2 -->"]), []);
});

// M3, M6 -------------------------------------------------------------------------------------------------
test("generated (round 15, M3 and M6): tag names that are sheet names, and references and escapes the fold did not read, never let a name through", (t) => {
  const cases: Array<() => string | null> = [];
  const survives = (...words: string[]) => (sent: string) => words.some((w) => joined(sent).includes(w));
  for (const text of ["Teacher: <Mark Sattler>", "Signed: <Mark Sattler>", "<Mark Sattler, Ed.S.> reviewed the FBA.", "cc: <Mark>, <Li>", "Case manager: Ms. <Li>", "Case manager: <Li Mei>", "<Mark>Sattler gave the WISC-V.</Mark>"]) cases.push(() => check(text, survives("sattler", "mark", "limei", "meili", "msli")));
  const escaped = ["J&amp;eacute;r&amp;eacute;mie Dixon", "J&eacuter&eacutemie Dixon", "Nad&#232ge Pierre-Louis", "Nad&#x00E8ge Pierre-Louis", "J\\u00e9r\\u00e9mie Dixon", "{'client': 'J\\u00e9r\\u00e9mie Dixon'}", "Nad\\xe8ge Pierre-Louis", "&amp;lt;Dixon&amp;gt;", "&lt;Jérémie&gt;"];
  for (const text of escaped) cases.push(() => check(text, survives("jeremie", "nadege", "dixon")));
  run(t, "tag-name and escape forms", cases);
});

// M7, M9, M11 --------------------------------------------------------------------------------------------
test("generated (round 15, M7, M9, M11): Kreyòl spellings of compound names and the city are listed; short forms and dotted syllables are hidden", (t) => {
  const cases: Array<() => string | null> = [];
  for (const [text, word] of [["Fanmi Pyè-Lwi rete Kendal Leyk.", "Pyè-Lwi"], ["Fanmi Pyè-Lwi rete Kendal Leyk.", "Kendal"], ["Madan Pyèlwi te rele.", "Pyèlwi"], ["Madan Pyè Lwi vini.", "Pyè Lwi"], ["Nou rete Kendal Leyk.", "Kendal Leyk"]] as const) cases.push(() => listed(text, word));
  for (const word of ["Rémi", "Remy", "Jem", "Jeremy", "Jerry", "Nate", "Gracie", "Nadi", "Montsy"]) for (const template of ["{X} came today.", "Grandma calls him {X}."]) cases.push(() => check(template.replace("{X}", word), (sent) => joined(sent).includes(foldString(word))));
  for (const text of ["Pe.a.bo.dy", "Jé-ré-mie came", "Ki.ngs.ton signed", "Sa.tt.ler"]) cases.push(() => check(text, (sent) => /peabody|jeremie|kingston|sattler/u.test(joined(sent))));
  run(t, "spellings, short forms and syllables", cases);
  assert.deepEqual(unchanged(["the nat", "dado de alta", "e.g. Dr. so-and-so", "a.m.-p.m."]), []);
});

// M8, M10 ------------------------------------------------------------------------------------------------
test("generated (round 15, M8 and M10): the MRN without its leading zeros and a phone wrapped across a two-column page never survive", (t) => {
  const cases: Array<() => string | null> = [];
  for (const form of ["MRN: 471-JD", "MRN 471JD", "Record #471-JD", "MRN 471 JD", "chart 471-jd"]) cases.push(() => check(form, (sent) => /471jd/u.test(joined(sent))));
  for (const [a, b] of [["(786) 555-", "0148"], ["(786)", "555-0148"], ["786-555-", "0148"], ["Medicaid 88341", "06275"]]) {
    cases.push(() => check("Louis, phone " + a + " | Grade: K\n" + b + " | Room 104", (sent) => /7865550148|5550148|8834106275/u.test(plainOutside(sent).split("\n").map((l) => l.split("|")[0]).join("").replace(/[^\p{N}]/gu, ""))));
  }
  run(t, "MRN and column forms", cases);
  assert.deepEqual(unchanged(["Score 471 | 3", "471 trials", "Score | 786 | 3\n555 | 4 | 5", "Grade: K | Room 104"]), []);
});

// S1 -----------------------------------------------------------------------------------------------------
test("generated (round 15, S1): her [MISSING: DOB] and [CHECK: DOB] are never reported once the DOB was hidden", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sources = ["DOB 03/14/2021", "Born March 14, 2021", "DOB: 14/03/2021"];
  const markers = ["Background: [MISSING: DOB]. Age 5;8. [CHECK: DOB]", "[MISSING: DOB]", "[CHECK: DOB]", "[CHECK: DOB or intake date?]", "[MISSING: Medicaid ID]"];
  for (const source of sources) engine.deidentify(source);
  for (const marker of markers) {
    const sent = engine.deidentify(marker).text;
    const back = reidentify(sent, engine.map);
    assert.equal(back.text, marker, marker);
    assert.deepEqual(back.unrestored, [], marker);
  }
});

// S2, S3, S4, S5, S6 -------------------------------------------------------------------------------------
test("generated (round 15, S2 to S6): instrument, author and place lines, the Kreyòl pronoun, rater tables, identifiers and curriculum units are kept; the names still hidden", (t) => {
  const kept = [
                    "Li fèt nan Jackson. Li di \"non\" anpil. Li renmen tanbou.", "Rater | M. Iwata | Teacher | Days known 60".replace("M. Iwata", "Teacher"),
    '"mustMarkIn": true', "PlanCopiedMark", "Unit 4B of the curriculum: matching",
  ];
  const changed = unchanged(kept);
  t.diagnostic(kept.length + " kept lines, " + changed.length + " changed");
  assert.deepEqual(changed, []);
  const names = [
    "Dixon Assessment completed at home", "Peabody Assessment of the home", "Mr. Dixon said", "Dixon, J.", "Denver came", "Mark came today.", "Ms. Li called.", "Case manager: Li",
    "Mei Li", "Li, M.", "Rater | M. Iwata | Teacher", "Dr. Achenbach", "Squires-Montana", "Apt 4B, Kendall Lakes", "Dixon, J. (2026). Notes", "Iwata, M. (2026)",
  ];
  // Each of these is a name and changes.
  assert.deepEqual(names.filter((line) => unchanged([line]).length === 0), []);
});

// Review round 17 (M1, the coordinator's decision): a sheet surname is hidden in a citation too, whatever the year; hiding a
// published author who shares the name is the safe direction. These lines were kept as citations before.
test("review round 17 (M1): a stop-list sheet surname in a citation is hidden", () => {
  const lines = ["functional analysis methodology (Iwata, Dorsey, Slifer, Bauman, & Richman, 1982/1994)","Iwata et al. (1994)","Cooper, Heron, & Heward, 2020","Cooper, Heron and Heward (3rd ed.)","ASQ:SE-2 (Squires, Bricker, & Twombly)","ASQ-3 (Squires & Bricker, 2009)","Sattler (2018) Assessment of Children","PEAK Relational Training System by Dixon","PEAK (Dixon, 2014)","Dixon, M. R. (2014). The PEAK Relational Training System","Iwata, B. A. (1994)","CBCL (Achenbach & Rescorla)"];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
});

// Review round 18 (the coordinator's rule): a token that is a sheet value, or has its sound key, is always hidden, whatever list it
// is also on (a calendar word, a state, a test, an author, an institution). These lines were kept before; each now changes.
test("review round 18: a sheet value that is also an instrument, a place or a verb is hidden", () => {
  const lines = ["Denver II","Early Start Denver Model","the Denver model","Peabody Picture Vocabulary Test","Peabody Picture Vocabulary Test-5","Peabody Developmental Motor Scales","the Iwata FA","Denver, CO","Denver, Colorado","Kingston, Jamaica","Kingston, NY","Montana Medicaid","Montana State University","Mark the correct answer","Mark scores on the protocol","Teacher | Months known 3"];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
});
