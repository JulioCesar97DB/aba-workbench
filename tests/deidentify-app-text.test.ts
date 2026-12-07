import assert from "node:assert/strict";
import { test } from "node:test";
import { foldString } from "../src/main/deidentify/fold.ts";
import { Deidentifier, reidentify, type ClientSheet, type RestoreMap } from "../src/main/deidentify/index.ts";

/*
 * The app's own text through the core (T9, PR 1): her markers, the section prose the app
 * writes, the case map's compact text and the plan's wording, as today's dev sends them.
 * Nothing is wired yet; these pin what the wiring will rely on. Invented people only.
 */

const TODAY = new Date("2026-11-29T12:00:00Z");

const SHEET: ClientSheet = {
  client: { firstName: "Tomasito", lastName: "Inventado Ruiz", nicknames: ["Tomi"], dateOfBirth: "2020-03-14" },
  caregivers: [
    { firstName: "Marisela", lastName: "Inventado", relation: "mother" },
    { firstName: "Gerardo", lastName: "Ruiz", relation: "father" },
  ],
  professionals: [{ firstName: "Odalys", lastName: "Ejemplar", relation: "teacher" }],
  schools: ["Escuela Primaria Ficticia Arcoíris"],
  addresses: ["4471 SW 12th Terrace, Apt 3, Hialeah, FL 33012"],
  phones: ["(305) 555-0142"],
  emails: ["marisela.inventado@example.com"],
  ids: ["FL123456789"],
};

/** Every value of the sheet that must never be sent, as words. */
const HIDDEN = ["Tomasito", "Tomi", "Inventado", "Ruiz", "Marisela", "Gerardo", "Odalys", "Ejemplar", "Arcoíris", "Hialeah", "4471", "555-0142", "FL123456789", "123456789", "marisela.inventado@example.com", "03/14/2020", "March 14, 2020", "33012"];

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function survivors(text: string): string[] {
  const folded = foldString(text);
  return HIDDEN.filter((value) => new RegExp("(?<![\\p{L}\\p{N}])" + escape(foldString(value)) + "(?![\\p{L}\\p{N}])", "u").test(folded));
}

/** A marker, with at most one level of brackets inside. */
const MARKER = /\[(?:MISSING|CHECK)\b(?:[^[\]]|\[[^[\]]*\])*\]/gu;

/** Every string of a parsed JSON value restored on its own, as the wiring will do for JSON answers. */
function restoreStrings(value: unknown, map: RestoreMap): unknown {
  if (typeof value === "string") return reidentify(value, map).text;
  if (Array.isArray(value)) return value.map((entry) => restoreStrings(entry, map));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, restoreStrings(entry, map)]));
  return value;
}

function roundTrip(engine: Deidentifier, text: string) {
  const sent = engine.deidentify(text);
  const back = reidentify(sent.text, engine.map);
  assert.deepEqual(survivors(sent.text), [], "sent: " + sent.text);
  assert.equal(back.text, text, "restored: " + back.text);
  assert.deepEqual(back.unrestored, [], "unrestored in: " + sent.text);
  return sent;
}

test("app markers: [MISSING …] and [CHECK …] are sent as written, never become a placeholder, and come back unchanged", () => {
  const texts = [
    "[MISSING]",
    "[CHECK]",
    "[MISSING: DOB]",
    "[MISSING: date of the last FBA]",
    "[CHECK: the teacher reports 3 outbursts a week and the father 1 a day; which should this section use?]",
    "Hours requested: 25 per week of 97153 [CHECK: the BCBA's usual hours for a child under 5?] and 2 of 97156 [MISSING: caregiver availability].",
    "[MISSING: Tomasito's school] and [CHECK: is Marisela or Gerardo the respondent?]",
    "[CHECK: DOB 03/14/2020 on the CDE, Medicaid ID FL123456789 on the referral]",
    "Intensity [MISSING: your intensity for Tantrums (1 to 3)], baseline mean 4.3 per day.",
  ];
  const engine = new Deidentifier(SHEET, { today: TODAY });
  for (const text of texts) {
    const sent = roundTrip(engine, text);
    // Each marker's frame is sent as it is: same count, same opening words, no [OTHER n] for it.
    const frames = (s: string) => [...s.matchAll(/\[(MISSING|CHECK)\b:?/gu)].map((m) => m[0]);
    assert.deepEqual(frames(sent.text), frames(text), sent.text);
    assert.doesNotMatch(sent.text, /\[OTHER \d+\]/u, sent.text);
  }
});

test("item 157: [REVIEW …] marks are sent as written, their names de-identified, and come back unchanged", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  for (const text of ["[REVIEW]", "[REVIEW: proposed from the tantrums at transitions]", "A visual schedule at home. [REVIEW: is Marisela able to keep it with Tomasito?]", "[REVIEW: DOB 03/14/2020 and Medicaid ID FL123456789 are not used here]"]) {
    const sent = roundTrip(engine, text);
    const frames = (s: string) => [...s.matchAll(/\[REVIEW\b:?/gu)].map((m) => m[0]);
    assert.deepEqual(frames(sent.text), frames(text), sent.text);
    assert.doesNotMatch(sent.text, /\[OTHER \d+\]|Marisela|Tomasito|FL123456789|03\/14\/2020/u, sent.text);
  }
  engine.deidentify("Tomasito lives with Marisela Inventado.");
  const back = reidentify("[CLIENT] uses a visual schedule. [REVIEW: confirm with [CAREGIVER 1] that it fits the mornings]", engine.map);
  assert.equal(back.text, "Tomasito uses a visual schedule. [REVIEW: confirm with Marisela that it fits the mornings]");
  assert.deepEqual(back.unrestored, []);
});

test("app markers: a placeholder inside a marker keeps the marker's closing bracket, both ways", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  // A placeholder left in the BCBA's text (one the model invented and nothing restored) inside a marker.
  const text = "[CHECK: is [CLIENT]] [MISSING: [DOB]] and [CHECK: [CAREGIVER 1]'s phone]";
  const sent = roundTrip(engine, text);
  assert.equal(sent.text.match(MARKER)?.length, 3, sent.text);
  assert.match(sent.text, /\[CHECK: is \[OTHER 1\]\]/u);
});

test("app markers in an answer: placeholders inside are restored, the markers stay, nothing is reported", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sources = engine.deidentify("Tomasito lives with Marisela Inventado and Gerardo Ruiz. DOB 03/14/2020.");
  assert.deepEqual(survivors(sources.text), []);
  const answer = "[CLIENT] lives with his mother and father [CHECK: confirm with [CAREGIVER 1] whether [CAREGIVER 2] lives at home] [MISSING: the BASC-3 teacher form] [MISSING]";
  const back = reidentify(answer, engine.map);
  assert.equal(back.text, "Tomasito lives with his mother and father [CHECK: confirm with Marisela whether Gerardo lives at home] [MISSING: the BASC-3 teacher form] [MISSING]");
  assert.deepEqual(back.unrestored, []);
});

test("section prose: an invented draft hides the sheet, keeps the clinical content, and restores byte for byte", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const draft = [
    "Tomasito Inventado Ruiz (DOB 03/14/2020) is a 6-year-old boy diagnosed with Autism Spectrum Disorder (F84.0), Level 2, who lives with his mother, Marisela Inventado, and his father, Gerardo Ruiz, at 4471 SW 12th Terrace, Apt 3, Hialeah, FL 33012. He attends kindergarten at Escuela Primaria Ficticia Arcoíris, where his teacher, Ms. Ejemplar, reports elopement 3 times a week.",
    "Tomi was evaluated on 10/07/2026 with the Vineland-3 (Adaptive Behavior Composite 62, percentile 1) and the BASC-3 PRS. Communication | 23 | 62 | 57–67 | 1 | Low",
    "Medicaid ID: FL123456789. Contact: (305) 555-0142, marisela.inventado@example.com.",
    "ABA services are requested: 25 hours per week of 97153, 4 hours of 97155 and 2 hours of 97156 for caregiver training with BST, in Spanish.",
  ].join("\n\n");
  const sent = roundTrip(engine, draft);
  for (const kept of ["F84.0", "6-year-old", "10/07/2026", "Vineland-3", "Adaptive Behavior Composite 62", "BASC-3", "Communication | 23 | 62 | 57–67 | 1 | Low", "97153", "97155", "97156", "BST", "3 times a week"]) {
    assert.ok(sent.text.includes(kept), "over-hidden: " + kept);
  }
  // A paragraph change returns only its paragraph: restored alone, it is the paragraph as written.
  const paragraph = sent.text.split("\n\n")[1];
  assert.equal(reidentify(paragraph, engine.map).text, draft.split("\n\n")[1]);
});

test("case map compact text: the JSON stays JSON, hides the sheet, and every string restores on its own", () => {
  // As herMapForPrompt, mapFactsForPrompt and mapForPlanPrompt write it: values only, with ids (src/main/case-map.ts).
  const map = {
    client: { approved: true, items: [{ id: "client", name: "Tomasito Inventado Ruiz", preferredName: "Tomi", dateOfBirth: "03/14/2020", age: "6 years 8 months", school: "Escuela Primaria Ficticia Arcoíris", diagnosis: "Autism Spectrum Disorder (F84.0), Level 2" }] },
    caregivers: { approved: true, items: [{ id: "cg-1", name: "Marisela Inventado", role: "mother", language: "Spanish" }, { id: "cg-2", name: { value: "Gerardo Ruiz", check: "[CHECK: lives at home?]" }, role: "father" }] },
    settings: { approved: false, items: [{ id: "set-1", name: "Home in Hialeah", kind: "home" }, { id: "set-2", name: "Escuela Primaria Ficticia Arcoíris classroom", kind: "school" }] },
    behaviors: {
      approved: true,
      items: [
        {
          id: "beh-1",
          name: "Tantrums",
          definition: "Tomasito falls to the floor, cries and screams \"no\" for 5 s or more when Marisela says it is time to leave the park.",
          functions: { primary: "escape", secondary: "tangibles" },
          onset: "the first scream",
          offset: "30 s with no scream",
          baseline: { mean: 4.3, unit: "per day" },
          antecedents: ["told to leave the park", "a preferred item removed"],
        },
      ],
      groups: [{ id: "grp-1", name: "Disruptive behaviors", behaviorIds: ["beh-1"] }],
    },
    facts: { approved: false, items: [{ id: "fact-1", text: "Ms. Ejemplar calls (305) 555-0142 after each elopement [MISSING: dates of the last three calls].", home: 4 }] },
  };
  const text = JSON.stringify(map);
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const sent = roundTrip(engine, text);
  // A short object starting with "id" is not bracketed text that reads as a placeholder: no [OTHER n] cuts the JSON.
  assert.doesNotMatch(sent.text, /\[OTHER \d+\]/u, sent.text);
  const parsed: unknown = JSON.parse(sent.text);
  assert.deepEqual(restoreStrings(parsed, engine.map), map);
  for (const kept of ['"beh-1"', '"grp-1"', '"escape"', '"tangibles"', '"mean":4.3', '"home":4', "F84.0", "6 years 8 months", "[CHECK: lives at home?]", "[MISSING: dates of the last three calls]"]) {
    assert.ok(sent.text.includes(kept), "over-hidden: " + kept);
  }
});

test("plan wording: items, blocks and her Cambio hide the sheet; an answer in placeholders restores per string", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  // As planItemsForPrompt writes the plan so far (src/main/case-map.ts), and her words for a Cambio.
  const planSoFar = JSON.stringify([
    { id: "pre-1", kind: "antecedent", functions: ["escape"], text: "Marisela gives Tomasito a 2-minute warning with a visual timer before leaving the park.", status: "accepted" },
    { id: "pos-1", function: "escape", text: "ABA will teach Tomi to request a break with FCT and DRA, reinforced on an FR1 schedule.", status: "proposed" },
    { id: "prog-1", title: "Mands for a break", baseline: "0% of opportunities (Ms. Ejemplar's data, 10/07/2026)", goal: "80% across 3 consecutive sessions", status: "written by her" },
    { id: "glo-1", term: "Premack principle", text: "First a less preferred task, then a preferred one.", status: "proposed" },
  ]);
  const change = "Cambia la estrategia preventiva para que Gerardo avise 5 minutos antes, en español, y que Marisela use el timer en casa en Hialeah.";
  for (const text of [planSoFar, change]) roundTrip(engine, text);
  const sentPlan = engine.deidentify(planSoFar).text;
  for (const kept of ["FCT", "DRA", "FR1", "Premack principle", "80% across 3 consecutive sessions", '"pre-1"', '"escape"', "10/07/2026"]) {
    assert.ok(sentPlan.includes(kept), "over-hidden: " + kept);
  }

  // What the model could answer for that Cambio: JSON in the placeholders it was sent.
  const answer = { preventive: [{ key: "pre-1", text: "[CAREGIVER 2] gives [CLIENT] a 5-minute warning in Spanish; [CAREGIVER 1] uses the visual timer at home in [CITY 1]. [CHECK: the same timer at school?]" }] };
  assert.deepEqual(restoreStrings(JSON.parse(JSON.stringify(answer)), engine.map), {
    preventive: [{ key: "pre-1", text: "Gerardo gives Tomasito a 5-minute warning in Spanish; Marisela uses the visual timer at home in Hialeah. [CHECK: the same timer at school?]" }],
  });
});

test("JSON field names that are placeholder words stay field names, and the JSON stays valid both ways (review round 9, R1)", () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  for (const text of ['Tomasito, DOB 03/14/2020. {"fields":["DOB"],"who":["CLIENT"]}', '{"x":["CLIENT NICKNAME"]}', '{"k":["ID 1"]}', '{"tag":["CAREGIVER 1"],"name":"Tomi"}']) {
    const sent = engine.deidentify(text).text;
    const back = reidentify(sent, engine.map);
    assert.equal(back.text, text, sent);
    assert.deepEqual(back.unrestored, []);
    const json = text.slice(text.indexOf("{"));
    assert.doesNotThrow(() => JSON.parse(back.text.slice(back.text.indexOf("{"))), json);
  }
});
