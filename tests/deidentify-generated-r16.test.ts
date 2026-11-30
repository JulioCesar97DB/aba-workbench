import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";
import { refusedInput } from "./refused.ts";
import { layoutPage } from "../src/main/pdf-text/layout.ts";

/*
 * Review round 16's families (T9, PR 1, part 1), generated: each finding fixed in this part with its whole family. Invented
 * people only: the round's own sheet, sixteen of whose values are stop-list words on purpose.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Anaëlle Carolina", lastName: "Delmas Saint-Fleur", nicknames: ["Nana"], dateOfBirth: "2020-09-07" },
  caregivers: [
    { firstName: "Rosemène", lastName: "Saint-Fleur", relation: "mother" },
    { firstName: "Domingo", lastName: "Delmas", relation: "father" },
  ],
  family: [
    { firstName: "Georgia", lastName: "Delmas Saint-Fleur", nicknames: ["Gigi"], relation: "sister" },
    { firstName: "Lòrvens", lastName: "Kaufman", nicknames: ["Ti Lò"], relation: "uncle" },
  ],
  professionals: [
    { firstName: "June", lastName: "Bayley", relation: "SLP" },
    { firstName: "Coral", lastName: "Reynolds", relation: "BCBA" },
    { firstName: "Dakota", lastName: "Mullen", relation: "RBT" },
    { firstName: "Ketlie", lastName: "Sparrow", relation: "OT" },
    { firstName: "Frantz", lastName: "Skinner", relation: "pediatrician" },
    { firstName: "Yudelka", lastName: "Mayo", relation: "teacher" },
    { firstName: "Mirlande", lastName: "Johnson", relation: "case manager" },
    { firstName: "Edwige", lastName: "Barton", relation: "school psychologist" },
  ],
  schools: ["Coquí Ficticia Elementary"],
  addresses: ["15402 NW 7th Court, Unit 12C, Opa-locka, FL 33054"],
  phones: ["(305) 555-0193", "+509 3718 2246"],
  emails: ["rsaintfleur.2020@example.org"],
  ids: ["9052177341", "MRN 00862-AD", "0714429"],
  other: ["Konbit Kids Club"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const plainOutside = (sent: string) => foldString(sent.replace(PLACEHOLDER, " ")).replace(/\[[a-z0-9 ]*\]/gu, " ");
const words = (sent: string) => " " + plainOutside(sent).replace(/[^\p{L}\p{N}]+/gu, " ") + " ";

function check(text: string, survives: (sent: string) => boolean, json = false): string | null {
  if (refusedInput(text)) return null;
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sent = engine.deidentify(text).text;
  const back = reidentify(sent, engine.map);
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (back.text !== text) return "restored otherwise: " + JSON.stringify(text) + " -> " + JSON.stringify(back.text);
  if (json) {
    try {
      JSON.parse(sent);
    } catch {
      return "invalid JSON: " + JSON.stringify(sent);
    }
  }
  return null;
}

function listed(text: string, word: string): string | null {
  if (refusedInput(text)) return null;
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const result = engine.deidentify(text);
  if (reidentify(result.text, engine.map).text !== text) return "restored otherwise: " + text;
  const hidden = !words(result.text).includes(" " + foldString(word).replace(/[^\p{L}\p{N}]+/gu, " ") + " ");
  return hidden || result.possible.some((p) => foldString(p.text).replace(/[^\p{L}?]/gu, "").length >= 3 && foldString(word).includes(foldString(p.text).replace(/[^\p{L}?\u{FFFD}]/gu, "").slice(0, 3))) ? null : "sent and not listed: " + JSON.stringify(text) + " -> " + JSON.stringify(result.text);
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

const has = (...names: string[]) => (sent: string) => names.some((n) => words(sent).includes(" " + n + " "));
const SURNAMES = ["mayo", "johnson", "barton", "sparrow", "reynolds", "mullen", "bayley", "skinner", "kaufman", "delmas"];

// S1 -----------------------------------------------------------------------------------------------------
test("generated (round 16, S1): a stop-list sheet name repeated on one long line takes linear time", (t) => {
  const timings: number[] = [];
  for (const n of [15000, 30000]) {
    const text = "Delmas ".repeat(n);
    const engine = new Deidentifier(SHEET, { today: TODAY });
    const started = performance.now();
    const result = engine.deidentify(text);
    timings.push(performance.now() - started);
    assert.equal(reidentify(result.text, engine.map).text, text);
  }
  t.diagnostic("15,000 and 30,000 on one line: " + timings.map((ms) => Math.round(ms) + " ms").join(", "));
  // About 1.2 s on a developer machine (under 4 s allowed); CI runners take up to 3.5 times as long (4.0 to 4.5 s seen on the
  // Windows runners), so they get 8 s. Doubling the line must not quadruple the time: that is the linear-time check.
  const limit = process.env.CI ? 8000 : 4000;
  assert.ok(timings[1] < limit, "30,000 occurrences took " + Math.round(timings[1]) + " ms");
  assert.ok(timings[1] < timings[0] * 3.2, "not linear: " + timings.map(Math.round).join(" -> "));
});

// M8 -----------------------------------------------------------------------------------------------------
test("generated (round 16, M8): stop-list sheet surnames in a team list, a signature or a recent citation of hers are hidden whatever year is on the line", (t) => {
  const lists = ["{A}, {B}, {C}", "{A}, {B}, and {C}", "{A} & {B}", "{A}, {B} & {C}"];
  const frames = [
    "IEP 2026 team: {L}.", "Present at the IEP on 04/17/2026: {L}.", '{"date":"2026-11-03","team":"{L}"}', "<p>Seen 11/03/2026.</p><p>Providers: {L}</p>",
    "Signed 11/02/2026 — {L}", "Notes 2026 | {L} | 3 sessions", "Providers (2026): {L}", "Sessions by {L} since August 2026.", "cc: {L} (2026)",
    "SLP evaluation ({L}, 2026)", "per {L} (2025)", "{L} et al. (2026)", "{L} (2026)", "Referral ({L}, 2026): toe walking.",
  ];
  const trios = [["Mayo", "Johnson", "Barton"], ["Reynolds", "Mullen", "Bayley"], ["Sparrow", "Skinner", "Kaufman"], ["Delmas", "Barton", "Mayo"]];
  const cases: Array<() => string | null> = [];
  for (const frame of frames) for (const list of lists) for (const [a, b, c] of trios) {
    const text = frame.replace("{L}", list.replace("{A}", a).replace("{B}", b).replace("{C}", c));
    cases.push(() => check(text, has(...SURNAMES), text.startsWith("{")));
  }
  run(t, "lists and recent citations", cases);
  // Published citations and instrument lines stay as written.
});

// S2, S3 -------------------------------------------------------------------------------------------------
test("generated (round 16, S2 and S3): an ID's label never takes a JSON key; place names, institutions and published references keep their words", (t) => {
  const cases: Array<() => string | null> = [];
  for (const json of ['{"ids":{"mrn":"00862-AD","student":"0714429"}}', '{"mrn":"00862-AD"}', '{"MRN":"00862-AD"}', '{"record":{"mrn": "00862-AD"}}', '[{"mrn":"00862-AD"},{"mrn":"00862AD"}]']) cases.push(() => check(json, (sent) => /00862/u.test(sent), true));
  run(t, "JSON ID forms", cases);
  const kept: string[] = [
          ];
  const changed = unchanged(kept);
  t.diagnostic(kept.length + " place, institution and reference lines, " + changed.length + " changed");
  assert.deepEqual(changed, []);
  // The people are still hidden.
  const names = ["Ms. Mayo called.", "Dr. Skinner (pediatrician)", "Sparrow, K. (2026). OT evaluation", "Coral Reynolds, BCBA", "Kaufman, Delmas, Saint-Fleur family, 2026 intake"];
  assert.deepEqual(names.filter((line) => unchanged([line]).length === 0), []);
});

// M9 -----------------------------------------------------------------------------------------------------
test("generated (round 16, M9): short forms and a joined sheet nickname are hidden", (t) => {
  const cases: Array<() => string | null> = [];
  for (const word of ["Mingo", "Minguito", "Dom", "Caro", "Carito", "Carol", "Lina", "Rose", "Rosie", "TiLò", "Ti-Lò", "TILÒ"]) for (const template of ["{X} came home.", "Grandma called {X}."]) cases.push(() => check(template.replace("{X}", word), (sent) => words(sent).includes(" " + foldString(word).replace(/[^\p{L}]+/gu, " ") + " ")));
  run(t, "short forms", cases);
  assert.deepEqual(unchanged(["es muy caro", "the dom element", "a rose garden", "Christmas carol"]), []);
});

// M10, M11 -----------------------------------------------------------------------------------------------
test("generated (round 16, M10 and M11): the address in a URL query or a table cell, and the DOB in Kreyòl words or as a serial in a column, never survive", (t) => {
  const cases: Array<() => string | null> = [];
  const street = (sent: string) => /15402|7th|opa ?locka|12c/u.test(plainOutside(sent).replace(/[+]/gu, " "));
  for (const text of ['<a href="https://maps.example/?q=15402+NW+7th+Ct+Opa-locka">map</a>', "https://maps.example/?q=15402+NW+7th+Ct+Opa-locka", "https://maps.example/search?addr=15402+NW+7th+Court&city=Opa-locka", "<td>Unit</td><td>12C</td>", "<tr><th>Apt</th><td>12C</td></tr>", "<tr><td>Address</td><td>15402 NW 7th Court</td></tr>"]) cases.push(() => check(text, street));
  const dob = (sent: string) => /set septanm|44081|2020 09 07|09 07 2020/u.test(plainOutside(sent));
  for (const text of ["Dat nesans: sèt septanm 2020", "Li fèt sèt septanm 2020", "Name,DOB\nA. D.,44081", "Name;DOB\nA. D.;44081", "Name\tDOB\nA. D.\t44081", "Name | DOB\nA. D. | 44081", "DOB (Excel): 44081", "DOB: 44081"]) cases.push(() => check(text, dob));
  run(t, "address and date forms", cases);
  assert.deepEqual(unchanged(["<td>Score</td><td>12</td>", "2+2=4", "Name,Score\nA,44081", "Total 44081"]), []);
});

// M7 -----------------------------------------------------------------------------------------------------
test("generated (round 16, M7): what PDF.js gives for unmapped glyphs never splits or masks a name; the page is flagged", (t) => {
  const cases: Array<() => string | null> = [];
  const marks = ["\u{0}", "\u{E001}", "\u{1}", "\u{1F}", "\u{F8FF}"];
  for (const [name, letters] of [["Delmas", "delmas"], ["Anaëlle", "anaelle"], ["Kaufman", "kaufman"], ["Rosemène", "rosemene"]]) {
    for (const mark of marks) for (let k = 1; k < name.length; k++) cases.push(() => check("Mr. " + name.slice(0, k) + mark + name.slice(k) + " came", (sent) => plainOutside(sent).replace(/[^\p{L}]/gu, "").includes(letters)));
  }
  for (const [text, word] of [["L?rvens Kaufman", "lorvens"], ["Client: Ana?lle", "anaelle"], ["Rosem?ne Saint-Fleur", "rosemene"], ["Ana\u{FFFD}lle came", "Ana\u{FFFD}lle"], ["Ana?lle came", "Ana?lle"]] as const) {
    cases.push(() => (text.includes("came") ? listed(text, word) : check(text, (sent) => words(sent).includes(word.slice(0, 4)))));
  }
  run(t, "glyph forms", cases);
  assert.deepEqual(unchanged(["What? Really?", "Is it 5?", "a\tb"]), []);
  const piece = (str: string, x: number) => ({ str, x, y: 700, width: str.length * 5, height: 10 });
  assert.equal(layoutPage([piece("Client: Ana\u{FFFD}lle", 72)]).needsReview, true);
  assert.equal(layoutPage([piece("Client: Del\u{E001}mas", 72)]).needsReview, true);
});

// Review round 17 (M1, the coordinator's decision): a sheet surname is hidden in a citation too, whatever the year; hiding a
// published author who shares the name is the safe direction. These lines were kept as citations before.
test("review round 17 (M1): a stop-list sheet surname in a citation is hidden", () => {
  const lines = ["KBIT-2 (Kaufman & Kaufman, 2004)","BASC-3 (Reynolds & Kamphaus, 2015)","Mullen Scales of Early Learning (Mullen, 1995)","Skinner, B. F. (1957). Verbal behavior.","Bayley, N. (2006). Bayley Scales of Infant and Toddler Development","Skinner's (1957) Verbal Behavior","Sparrow, S. S., Cicchetti, D. V., & Saulnier, C. A. (2016)","© 2016 NCS Pearson. Sparrow, S. S., Cicchetti, D. V., & Saulnier, C. A."];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
});

// Review round 18 (the coordinator's rule): a token that is a sheet value, or has its sound key, is always hidden, whatever list it
// is also on (a calendar word, a state, a test, an author, an institution). These lines were kept before; each now changes.
test("review round 18: a sheet value inside a place or an institution name is hidden", () => {
  const lines = ["Coral Gables office","Coral Springs, FL","Santo Domingo, República Dominicana","Mayo Clinic guidelines","Barton Reading & Spelling System","Johnson & Johnson"];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
});
