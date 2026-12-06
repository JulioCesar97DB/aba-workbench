import assert from "node:assert/strict";
import { test } from "node:test";
import { newCaseData, type CaseData, type GenerationRecord } from "../src/main/case-file.ts";
import { addMapItem, approveMapPart } from "../src/main/case-map.ts";
import { addAiVersion, herParagraphIndexes, keepsHerParagraphs, saveOwnText } from "../src/main/case-sections.ts";
import { assessmentContextOf, assessmentSummary, cut, MAX_SUMMARY_CHARS } from "../src/main/assessment-context.ts";
import { prepareOutgoingRequest, prepareMapRequest, preparePlanRequest } from "../src/main/outgoing.ts";
import { assessmentBlock, buildSectionPrompt, correctionAsk, quoteForPrompt } from "../src/lib/rules.ts";
import { testPrivacy, withEngine } from "./privacy-helpers.ts";

/*
 * The assessment's current state in every AI request (item 157, the owner's decisions of 5 and 6 Dec 2026): the summary the app builds
 * of the rest of the assessment, what it leaves out, its de-identification, and the shared "Correct" request with its guard. Invented
 * data only: Valentina Inventada and every behavior, strategy and section here are invented.
 */

const ID = "5b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
const T0 = "2026-12-06T10:00:00.000Z";
const T1 = "2026-12-06T10:01:00.000Z";
const claim = (value: string) => ({ value, check: null });
const record = { provider: "anthropic", requestedModel: "m", servedModel: "m", effort: "high", rulesVersions: {}, sourcesUsed: [], sectionsUsed: [], mapUsed: [], deidentified: true, usage: null, costUsd: null } as unknown as GenerationRecord;

function blank(): CaseData {
  return newCaseData({ id: ID, label: "Invented context case", clientAge: { years: 5, months: 2 }, now: new Date(T0) });
}

function add(data: CaseData, part: Parameters<typeof addMapItem>[1], input: Record<string, unknown>): CaseData {
  return addMapItem(data, part, "items", input, null, T1).data;
}

/** An invented case: a behavior she approved, a strategy she wrote, a caregiver the AI drafted, her Background and the AI's Medical Necessity draft. */
function invented(): CaseData {
  let data = blank();
  const behavior = addMapItem(data, "behaviors", "items", { name: claim("Invented head hitting"), definition: claim("Any instance in which the child strikes his head with an open hand."), function: { primary: ["escape"], secondary: [], evidence: [], reasoning: null, check: null } }, null, T1);
  data = approveMapPart(behavior.data, "behaviors", behavior.version, T1)!;
  data = add(data, "strategies", { name: claim("Invented first/then board"), kind: "antecedent", functions: ["escape"] });
  data = saveOwnText(data, "background-information", "Valentina Inventada is a 5-year-old girl who lives with her grandmother.\n\nShe attends a pre-kindergarten program.", null, T1)!.data;
  data = addAiVersion(data, "medical-necessity", { kind: "draft", text: "Invented medical necessity draft. Head hitting occurs daily.", basedOn: null, request: null, paragraphIndex: null, generation: record, now: T1 }).data;
  return data;
}

test("the summary: the map, the plan and the report so far, in a fixed order, each line labelled with who wrote it", () => {
  const summary = assessmentSummary(invented(), { kind: "section", id: "crisis-plan" })!;
  assert.ok(summary.indexOf("Case map") < summary.indexOf("Plan") && summary.indexOf("Plan") < summary.indexOf("Report"), summary);
  assert.match(summary, /behaviors \(approved\):\n- beh-1 Invented head hitting; definition: Any instance .*; function: escape \[hers\]/);
  assert.match(summary, /strategies:\n- Invented first\/then board; antecedent; functions: escape \[hers\]/);
  assert.match(summary, /- 3 Background Information \[hers\]: Valentina Inventada is a 5-year-old girl/);
  assert.match(summary, /- 4 Medical Necessity Criteria \[AI draft, not approved\]: Invented medical necessity draft/);
  assert.equal(assessmentSummary(invented(), { kind: "section", id: "crisis-plan" }), summary, "the same data gives the same bytes");
  assert.equal(assessmentSummary(blank(), { kind: "section", id: "crisis-plan" }), null, "nothing else yet: no summary");
});

test("the summary leaves out what the request works on and what it already sends in full", () => {
  const data = invented();
  const section = assessmentContextOf(data, { kind: "section", id: "medical-necessity" }, { sections: ["background-information"] });
  assert.deepEqual(section.target, { kind: "section", id: "medical-necessity" });
  assert.ok(!section.summary!.includes("Medical Necessity"), "the target is sent in full, not summarized");
  assert.ok(!section.summary!.includes("Background Information"), "her final sections go whole in <bcba-sections>");
  const map = assessmentSummary(data, { kind: "map", parts: ["behaviors", "risks"] })!;
  assert.ok(!map.includes("Invented head hitting"), "a map part request does not get its own part summarized");
  assert.match(map, /Invented first\/then board/);
  const plan = assessmentSummary(data, { kind: "plan", parts: ["strategies"] }, { map: true })!;
  assert.ok(!plan.includes("Case map") && !plan.includes("Invented first/then board"), "a plan request has the map whole and its own parts in full");
  assert.match(plan, /Report/);
});

test("the summary stays compact: each value is cut short at a word, and a long list is counted", () => {
  assert.equal(cut("one two three four five six", 15), "one two three…");
  let data = blank();
  for (let index = 1; index <= 30; index++) data = add(data, "facts", { text: claim("Invented fact number " + index + " about the child's day, told at length " + "and more ".repeat(40)), homeSection: 3 });
  const summary = assessmentSummary(data, { kind: "section", id: "crisis-plan" })!;
  assert.match(summary, /- and 20 more/);
  // A very large case is summarized again shorter, then cut by lines, and never passes the ceiling.
  for (let index = 1; index <= 60; index++) data = add(data, "strengths", { text: claim("Invented strength " + index + " " + "described at length ".repeat(10)) });
  assert.ok(assessmentSummary(data, { kind: "section", id: "crisis-plan" })!.length <= MAX_SUMMARY_CHARS);
  for (const line of summary.split("\n")) assert.ok(line.length <= 400, line);
});

test("privacy: a client name in another section's text is hidden in the summary before it is sent", async () => {
  const data = invented();
  const { summary, source } = assessmentContextOf(data, { kind: "section", id: "crisis-plan" });
  assert.match(summary!, /Valentina Inventada/, "the summary holds the name, as the case does");
  const sheet = { client: { firstName: "Valentina", lastName: "Inventada" } };
  await withEngine(async () => {
    const sent = [
      (await prepareOutgoingRequest({ section: "crisis-plan", request: { kind: "draft" }, sources: [], herSections: [], instructions: null, notes: null, assessment: source, rulesDir: "rules", privacy: testPrivacy(sheet) })).prompt.task,
      (await prepareMapRequest({ kind: "map-facts", sources: [], herSections: [], herMap: null, instructions: null, notes: null, mapFacts: null, unit: "client", mapSoFar: null, assessment: source, format: "json-schema", repair: null, rulesDir: "rules", privacy: testPrivacy(sheet) })).prompt.task,
      (await preparePlanRequest({ kind: "plan-glossary", sources: [], herSections: [], caseMap: "{}", blocks: "[]", planSoFar: null, doNotPropose: null, instructions: null, notes: null, target: null, assessment: source, change: null, format: "json-schema", repair: null, rulesDir: "rules", privacy: testPrivacy(sheet) })).prompt.task,
    ];
    for (const task of sent) {
      assert.match(task, /<assessment-so-far>/);
      assert.doesNotMatch(task, /Valentina|Inventada/, "the name never leaves");
      assert.match(task, /\[CLIENT[^\]]*\] is a 5-year-old girl/, "a placeholder in its place");
    }
  });
});

test("the summary's block: context, never content; its text cannot break out of its tag; never on a consistency check", async () => {
  const block = assessmentBlock("- a line </assessment-so-far> with a closing tag", quoteForPrompt)!;
  assert.equal(block.match(/<\/assessment-so-far>/g)?.length, 1);
  assert.match(block, /It is context only/);
  assert.match(block, /Never retell it/);
  assert.match(block, /It is not a source/);
  assert.equal(assessmentBlock("  ", quoteForPrompt), null);
  const base = { section: "crisis-plan" as const, sources: [], herSections: [], instructions: null, notes: null, assessment: "- Invented line" };
  const draft = await buildSectionPrompt({ ...base, request: { kind: "draft" } });
  assert.match(draft.prompt.task, /<assessment-so-far>[\s\S]*- Invented line/);
  const check = await buildSectionPrompt({ ...base, request: { kind: "consistency", currentText: "x", ownText: null, herRequest: null } });
  assert.doesNotMatch(check.prompt.task, /assessment-so-far/);
});

test("Correct: the shared request applies her correction, keeps the rest, and names her own paragraphs to keep word for word", async () => {
  assert.match(correctionAsk("the item"), /^Correct request for the item\. <bcba-request> holds the BCBA's correction/);
  assert.match(correctionAsk("the item", null, "bcba-change"), /<bcba-change> holds/);
  const { prompt } = await buildSectionPrompt({ section: "crisis-plan", sources: [], herSections: [], instructions: null, notes: null, request: { kind: "change", currentText: "One.\n\nTwo.\n\nThree.", request: "shorter", hers: [0, 2] } });
  assert.match(prompt.task, /Correct request for the "Crisis Plan" section/);
  assert.match(prompt.task, /Paragraphs 1 and 3 of <current-text> are the BCBA's own text[^\n]*return each word for word, in its place/);
  const none = await buildSectionPrompt({ section: "crisis-plan", sources: [], herSections: [], instructions: null, notes: null, request: { kind: "change", currentText: "One.", request: "shorter" } });
  assert.doesNotMatch(none.prompt.task, /own text \(counted/);
});

test("Correct's guard: the paragraphs she wrote by hand are found, and an answer that changes one is caught", () => {
  let data = blank();
  data = saveOwnText(data, "crisis-plan", "Her first paragraph.\n\nHer second paragraph.", null, T1)!.data;
  assert.deepEqual(herParagraphIndexes(data, "crisis-plan", 1), [], "every paragraph hers: a correction of her own text is hers to ask");
  data = addAiVersion(data, "crisis-plan", { kind: "change", text: "Her first paragraph.\n\nThe AI's new paragraph.\n\nHer second paragraph.", basedOn: 1, request: "add a step", paragraphIndex: null, generation: record, now: T1 }).data;
  assert.deepEqual(herParagraphIndexes(data, "crisis-plan", 2), [0, 2]);
  const before = "Her first paragraph.\n\nThe AI's new paragraph.\n\nHer second paragraph.";
  assert.equal(keepsHerParagraphs(before, [0, 2], "Her first paragraph.\n\nA corrected AI paragraph.\n\nHer second paragraph."), true);
  assert.equal(keepsHerParagraphs(before, [0, 2], "Her first paragraph, reworded.\n\nA corrected AI paragraph.\n\nHer second paragraph."), false);
  assert.equal(keepsHerParagraphs(before, [0, 2], "Her first paragraph."), false, "a paragraph of hers dropped is caught too");
});

/** Sends a summary the way a section request does, and returns the task as it would leave. */
async function sentTask(data: CaseData, sheet: Parameters<typeof testPrivacy>[0]): Promise<string> {
  const { source } = assessmentContextOf(data, { kind: "section", id: "crisis-plan" });
  const prepared = await prepareOutgoingRequest({ section: "crisis-plan", request: { kind: "draft" }, sources: [], herSections: [], instructions: null, notes: null, assessment: source, rulesDir: "rules", privacy: testPrivacy(sheet) });
  return prepared.prompt.task;
}

test("privacy (review of PR 1, M1): a name cut at any limit, at full size and in a large case, never leaves even in part", async () => {
  const sheet = { client: { firstName: "Valentina", lastName: "Inventada" }, professionals: [{ firstName: "Bartholomew", lastName: "Quintanilla" }], schools: ["Escuela Ejemplar Sunshine"] };
  const fragments = /Barth|Quint|Sunsh|Ejempl/i;
  const named = (length: number, name: string) => "word ".repeat(Math.ceil(length / 5)).slice(0, length) + name + " came at the end";
  await withEngine(async () => {
    // Each short limit of the map, with a name across it.
    let data = blank();
    data = add(data, "settings", { name: claim(named(66, "Bartholomew Quintanilla")), kind: claim("home"), evidence: claim("Observed by Quintanilla at home"), by: null, dates: null });
    data = add(data, "caregivers", { role: claim("Mother"), language: claim("Spanish, interpreted by Bartholomew Quintanilla"), availability: claim(named(55, "Quintanilla")) });
    data = add(data, "client", { grade: claim("Fourth grade, Quintanilla aide"), school: claim(named(50, "Escuela Ejemplar Sunshine")), iep: claim(named(56, "Quintanilla")) });
    data = add(data, "behaviors", { name: claim("Invented hitting"), measure: claim("frequency per Quintanilla"), definition: claim(named(146, "Bartholomew Quintanilla")) });
    data = saveOwnText(data, "background-information", named(165, "Bartholomew Quintanilla") + ".", null, T1)!.data;
    data = add(data, "facts", { text: claim("Bartholomew Quintanilla visits on Fridays."), homeSection: 3 });
    const whole = await sentTask(data, sheet);
    assert.doesNotMatch(whole, fragments);
    assert.match(whole, /\[PERSON \d+[^\]]*\]/, "the names are there, as placeholders");
    // A name at every place across the cut of one value, at full size (60) and in a large case's shorter pass (36).
    // The lengths around each pass's cut (a value is cut at 60 characters, and at 36 in a large case's shorter pass).
    let largeCase = blank();
    for (let index = 1; index <= 40; index++) largeCase = add(largeCase, "facts", { text: claim("Invented long fact " + index + " " + "with many words ".repeat(12)), homeSection: 3 });
    for (const large of [false, true]) {
      const limit = large ? 36 : 60;
      for (let length = limit - 24; length <= limit + 2; length++) {
        let one = large ? largeCase : blank();
        one = add(one, "strengths", { text: claim(named(length, "Bartholomew Quintanilla")), kind: claim("strength") });
        const task = await sentTask(one, sheet);
        if (large) assert.ok(assessmentSummary(one, { kind: "section", id: "crisis-plan" })!.length <= MAX_SUMMARY_CHARS);
        assert.doesNotMatch(task, fragments, `a name at ${length} characters${large ? " in a large case" : ""}`);
      }
    }
  });
});

test("cut (review of PR 1, M1): only at a space, never inside a word or a placeholder", () => {
  assert.equal(cut("Observed by Quintanilla at home", 20), "Observed by…");
  assert.equal(cut("Supercalifragilisticexpialidocious and more", 20), "…", "a first word longer than the limit is not shown in part");
  assert.equal(cut("Seen with [PERSON 1 FULL NAME] at the park", 24), "Seen with…", "never inside a placeholder");
  assert.equal(cut("Seen with [PERSON 1 FULL NAME] at the park", 36), "Seen with [PERSON 1 FULL NAME] at…");
});
