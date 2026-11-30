import assert from "node:assert/strict";
import { test } from "node:test";
import { mapAnswerSchema } from "../src/lib/case-map-extraction.ts";
import { reviewAnswerSchema } from "../src/lib/definition-review.ts";
import { judgeAnswerSchema } from "../src/lib/judge.ts";
import { planAnswerSchema, PLAN_REQUEST_KINDS } from "../src/lib/plan-extraction.ts";
import { planJudgeAnswerSchema, PLAN_JUDGE_PARTS } from "../src/lib/plan-judge.ts";
import { planReviewSchema } from "../src/lib/plan-review.ts";
import { SECTIONS, type SectionId } from "../src/lib/rules.ts";
import { MAP_REQUEST_KINDS } from "../src/shared/case-map.ts";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, looksRawOrEncoded, RawInputError, reidentify, type ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * Review round 17's families (T9, PR 1), generated. Invented people only: the round's own sheet, thirteen of whose values are
 * stop-list words on purpose. The app's own JSON is never refused (S1): every request kind's body, as the app builds it.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Wideline Naïka", lastName: "Lovaas Pierre-Louis", nicknames: ["Nanou"], dateOfBirth: "2019-10-05" },
  caregivers: [{ firstName: "Esthène", lastName: "Pierre-Louis", relation: "mother" }, { firstName: "Ricardo", lastName: "Lovaas", relation: "father" }],
  family: [{ firstName: "Jean-Kervens", lastName: "Lovaas", nicknames: ["Ti Kè"], relation: "brother" }, { firstName: "Odile", lastName: "Pierre-Louis", nicknames: ["Grann Dodo"], relation: "grandmother" }],
  professionals: [
    { firstName: "Shawna", lastName: "Matson", relation: "BCBA" }, { firstName: "Esteban", lastName: "Sundberg", relation: "SLP" }, { firstName: "Paulette", lastName: "Rutter", relation: "OT" },
    { firstName: "Fritz", lastName: "Bruininks", relation: "pediatrician" }, { firstName: "Yanira", lastName: "Goldman", relation: "teacher" }, { firstName: "Wilfrid", lastName: "Parham", relation: "RBT" },
    { firstName: "Lissette", lastName: "Schopler", relation: "school psychologist" }, { firstName: "Rosalba", lastName: "Hanley", relation: "case manager" }, { firstName: "Bethsaida", lastName: "Robins", relation: "support coordinator" },
  ],
  schools: ["Bracken Ficticia Elementary"],
  addresses: ["6203 Partington Court, Apt 2D, Miramar, FL 33023"],
  phones: ["(954) 555-0167", "+509 3412 9087"],
  emails: ["esthene.pl@example.net"],
  ids: ["8823104467", "Student ID 1049275", "MRN BR-55732"],
  other: ["Timoun Ficticia Respite Program"],
};

const PLACEHOLDER = /\[[A-Z][A-Z0-9 ]*\]/gu;
const plain = (sent: string) => foldString(sent.replace(PLACEHOLDER, " ")).replace(/[^\p{L}\p{N}]+/gu, " ");

function check(text: string, survives: (sent: string) => boolean): string | null {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sent = engine.deidentify(text).text;
  if (survives(sent)) return "survived: " + JSON.stringify(text) + " -> " + JSON.stringify(sent);
  if (reidentify(sent, engine.map).text !== text) return "restored otherwise: " + JSON.stringify(text);
  return null;
}

function listedOrHidden(text: string, word: string): string | null {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const result = engine.deidentify(text);
  const hidden = !(" " + plain(result.text) + " ").includes(" " + foldString(word) + " ");
  return hidden || result.possible.some((p) => foldString(p.text).includes(foldString(word).slice(0, 4))) ? null : "sent and not listed: " + JSON.stringify(text) + " -> " + JSON.stringify(result.text);
}

function unchanged(lines: string[]): string[] {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  return lines.filter((line) => engine.deidentify(line).text !== line);
}

const refuses = (text: string) => {
  try {
    new Deidentifier(SHEET, { today: TODAY }).deidentify(text);
    return false;
  } catch (error) {
    if (error instanceof RawInputError) return true;
    throw error;
  }
};

function run(t: { diagnostic: (s: string) => void }, what: string, cases: Array<() => string | null>): void {
  const failures = cases.map((c) => c()).filter((f): f is string => f !== null);
  t.diagnostic(cases.length + " " + what + ", " + failures.length + " failed");
  assert.deepEqual(failures.slice(0, 20), []);
}

// M1 -----------------------------------------------------------------------------------------------------
test("generated (round 17, M1): a stop-list sheet surname in a citation is hidden whatever the year; instruments and institutions keep their name", (t) => {
  const surnames = ["Lovaas", "Matson", "Sundberg", "Rutter", "Bruininks", "Goldman", "Parham", "Schopler", "Hanley", "Robins"];
  const shapes = [
    "Speech-language evaluation ({N}, {Y})", "{N} ({Y}) noted delays.", "per {N} ({Y})", "{N}'s {Y} report", "Records: FBA ({N}, {Y}); IEP ({Y}).", "{N} et al. ({Y})",
    "{N} and Robins ({Y}) reported progress.", "Evaluation by {N} ({Y}), on file.", "({N}, {Y}, p. 4)", "{N}, S. ({Y}). Evaluation report.", "[CHECK: {N}, {Y} FBA?]",
  ];
  const cases: Array<() => string | null> = [];
  for (const name of surnames) for (const shape of shapes) for (let year = 2014; year <= 2026; year += 2) {
    const text = shape.replaceAll("{N}", name).replaceAll("{Y}", String(year));
    cases.push(() => check(text, (sent) => (" " + plain(sent) + " ").includes(" " + name.toLowerCase() + " ")));
  }
  run(t, "citations", cases);
});

// M2, M3 -------------------------------------------------------------------------------------------------
test("generated (round 17, M2 and M3): a phone or an MRN cut across two columns laid out with spaces, and the MRN with any separator and no label, never survive", (t) => {
  const cases: Array<() => string | null> = [];
  const digits = (sent: string) => sent.split("\n").map((l) => l.split(/\t| {3,}/u).at(-1)).join("").replace(/\D/gu, "");
  for (const gap of ["   ", "      ", "\t"]) {
    for (const [head, tail] of [["Phone: (954) 555-", "0167"], ["Tel: 954-555-", "0167"], ["MRN: BR-", "55732"], ["Phone: (954)", "555-0167"]]) {
      for (const left of ["Name: Wideline Lovaas", "Child: Wideline", "Teacher: Ms. Goldman"]) for (const second of ["DOB: 10/05/2019", "Sex: F", ""]) {
        const text = left + gap + head + "\n" + second + gap + tail;
        cases.push(() => check(text, (sent) => /9545550167|5550167|55732/u.test(digits(sent))));
      }
    }
  }
  for (const form of ["Chart: BR–55732", "Record: BR—55732", "BR–55732", "Patient no. BR–55732", "Chart BR 55732", "Account BR/55732", "br55732.pdf", "BR55732", "MRN: BR–55732", "BR - 55732"]) {
    cases.push(() => check(form, (sent) => /55732/u.test(sent)));
  }
  run(t, "column and MRN forms", cases);
  assert.deepEqual(unchanged(["Score | 55 | 732", "Name   Score\nA      12", "Total 55,732 trials"]), []);
});

// M4, M5 -------------------------------------------------------------------------------------------------
test("generated (round 17, M4 and M5): punctuation references and RTF control words without braces are refused", () => {
  const B = "\\";
  const raw = [
    "Phone 954&period;555&period;0167", "DOB 10&sol;05&sol;2019", "Medicaid 8823&hyphen;104467", "Phone (954) 555&minus;0167", "Medicaid 8823&dash;104467", "Lov&lpar;aas", "Wideline&colon;Lovaas",
    "Lov" + B + "ul aas" + B + "ulnone  Pierre-Louis", "Lo" + B + "scaps vaas" + B + "scaps0 Pierre-Louis", "DOB 10/" + B + "up6 05" + B + "up0/2019", "Wide" + B + "strike line" + B + "strike0", "Wideline Lo" + B + "sub vaas" + B + "nosupersub",
  ];
  assert.deepEqual(raw.filter((text) => !refuses(text)), []);
  assert.deepEqual(["C:" + B + "Clients" + B + "tab" + B + "notes.docx", "OneDrive" + B + "Cases" + B + "row 3", "C:" + B + "Users" + B + "f12" + B + "x.txt"].filter(refuses), []);
});

// M6 -----------------------------------------------------------------------------------------------------
test("generated (round 17, M6): Kreyòl sound spellings are listed, a compound first name in Kreyòl and a name cut by punctuation beside the surname are hidden", (t) => {
  const cases: Array<() => string | null> = [];
  for (const [text, word] of [["Sounbèg te la.", "Sounbèg"], ["Mesye Sounbèg vini.", "Sounbèg"]] as const) cases.push(() => listedOrHidden(text, word));
  for (const text of ["Jan Kèvens vini.", "Wide.line Lovaas", "Wide/line Lovaas", "Wide·line Lovaas", "Wide•line Lovaas", "Lovaas Wide.line"]) cases.push(() => check(text, (sent) => /widel|kevens|wide line|jan/u.test(plain(sent).replace(/ /gu, " "))));
  run(t, "spellings", cases);
});

// S1 -----------------------------------------------------------------------------------------------------
test("round 17, S1: the app's own JSON is never refused: every request kind's schema and body shape, with quotes after a line break or a tab", (t) => {
  const bodies: string[] = [];
  for (const kind of MAP_REQUEST_KINDS) bodies.push(JSON.stringify(mapAnswerSchema(kind)));
  for (const kind of PLAN_REQUEST_KINDS) bodies.push(JSON.stringify(planAnswerSchema(kind)));
  bodies.push(JSON.stringify(reviewAnswerSchema()), JSON.stringify(planReviewSchema()));
  for (const section of Object.keys(SECTIONS) as SectionId[]) bodies.push(JSON.stringify(judgeAnswerSchema(section, ["a-1", "a-2"], ["f-1"])));
  for (const part of PLAN_JUDGE_PARTS) bodies.push(JSON.stringify(planJudgeAnswerSchema(part, ["p-1"])));
  // Values the way sources write them: a quotation after a line break, a tab or a CRLF, shorthand, markers, accents, percents.
  const values = [
    'Mother stated:\n"He never sleeps through the night"', 'Teacher wrote:\t"refuses work"', 'Caregiver said "no"\r\n"never"', "Behavior: Tantrum\n«crying, screaming» (CDE p. 3)",
    "PR=16th, SS=85, AE=2:6", "Raw Score=\nScaled Score=", "[CHECK: DOB?] [MISSING: Medicaid ID]", "Li pa vle fè dodo lannwit.", "logró 75%de precisión", "Rating: <select one>",
    "Esthène dit: \"il pleure\"", "Session 1: 10:00–10:45 a.m.\n\"started\"", 'C:\\Cases\\notes.docx', "tab\tseparated\tvalues",
  ];
  const facts = values.map((v, k) => ({ id: "f" + k, text: v, refs: [{ source: "s1", quote: v }] }));
  bodies.push(JSON.stringify({ facts }), JSON.stringify({ items: facts }), JSON.stringify({ settings: [{ id: "s1", name: "Home", kind: "home", evidence: values[0] }], caregivers: [{ id: "cg1", role: "mother" }] }));
  bodies.push(JSON.stringify({ blocks: facts.map((f) => ({ id: f.id, function: "escape", strategies: [{ name: f.text }] })) }), JSON.stringify(facts, null, 1));
  // A repair sends the previous answer as a JSON string inside JSON.
  bodies.push(JSON.stringify({ previousAnswer: JSON.stringify({ facts }), problems: ["missing ref"], whole: true }));
  bodies.push(...values.map((v) => JSON.stringify({ quote: v })));
  const refused = bodies.filter((b) => looksRawOrEncoded(b).raw).map((b) => b.slice(0, 120) + " " + JSON.stringify(looksRawOrEncoded(b).reasons));
  t.diagnostic(bodies.length + " JSON bodies of every request kind, " + refused.length + " refused");
  assert.deepEqual(refused, []);
  // And through the core: valid JSON both ways.
  for (const body of bodies.slice(-values.length)) {
    const engine = new Deidentifier(SHEET, { today: TODAY });
    const sent = engine.deidentify(body).text;
    JSON.parse(sent);
    assert.equal(reidentify(sent, engine.map).text, body);
  }
});

// S2 to S5 -----------------------------------------------------------------------------------------------
test("round 17, S2 to S5: clinical shorthand, form placeholders, a percent before a word and paths are not refused", (t) => {
  const labels = ["PR", "Percentile", "AE", "Age equivalent", "HR", "SS", "Scaled Score", "Raw", "T", "Elopement rate", "GE", "IQ"];
  const valuesOf = ["16th", "21st", "25th", "18mo", "24mo", "72bpm", "2A per hour", "85", "2:6", "K.2", "3rd", "99.9", "<1", "1/3", "A", "B2", "C", "D1", "E", "F"];
  const texts: string[] = [];
  for (const label of labels) for (const value of valuesOf) texts.push(label + "=" + value, label + "=" + value + ";", "(" + label + "=" + value + ")");
  texts.push("Raw Score=\nScaled Score=", "Rating: <select one>", "Session start: <time>", "Fill in: <name of child>, <title of assessment>", "<a few points>", "Use the <b> key", "Parent signature: <signature>",
    "un 80%de las oportunidades", "logró 75%de precisión", "100% of trials", "C:\\Clients\\tab\\notes.docx", "OneDrive\\Cases\\row 3", "IRMÃ" + String.fromCharCode(160) + "DE", "Communication[^1]", "Ref: ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789ABCD");
  const refused = texts.filter((text) => looksRawOrEncoded(text).raw);
  t.diagnostic(texts.length + " shorthand, placeholder and path lines, " + refused.length + " refused");
  assert.deepEqual(refused, []);
});

// O1 to O3 -----------------------------------------------------------------------------------------------
test("round 17, O1 to O3: Kreyòl everyday words, respite and instrument titles keep their words; the nicknames are still hidden", () => {
  assert.deepEqual(unchanged([
    "Li pa vle fè dodo lannwit; li leve 3 fwa.", "Manman an di pitit la pa fè dodo.", "Dodo: 6 hours per night (sleep log)", "Dodo a dire 8 è.", "Kè li bat vit lè li fache.", "pwoblèm kè",
    "Respite care: 10 hours per week (Medicaid waiver)", "Respite hours | 10 | per week",
  ]), []);
  for (const text of ["Grann Dodo vini", "Ti Kè vini", "Nanou came", "Ms. Goldman said", "Lov=\naas came"]) assert.equal(unchanged([text]).length, 1, text);
});

// Review round 18 (the coordinator's rule): a token that is a sheet value, or has its sound key, is always hidden, whatever list it
// is also on (a calendar word, a state, a test, an author, an institution). These lines were kept before; each now changes.
test("review round 18: a sheet surname in an instrument's or an institution's name is hidden", () => {
  const lines = ["Matson Evaluation of Social Skills with Youngsters (MESSY)","Goldman-Fristoe Test of Articulation 3 (GFTA-3)","Hanley Center","Matson Foundation","Lovaas Model of ABA"];
  assert.deepEqual(lines.filter((line) => unchanged([line]).length === 0), []);
});
