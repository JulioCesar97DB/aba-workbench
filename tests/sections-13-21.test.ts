import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { ASSESSMENTS_SECTION, mapUsedOf, planBlockSent, renderPlanBlock, SUMMARY_SECTION, type PlanBlockInput } from "../src/lib/plan-block.ts";
import { quoteForPrompt } from "../src/lib/rules.ts";
import { addMapItem, approveMapPart, planBlockInput, sectionInputsChangedSince } from "../src/main/case-map.ts";
import { prepareOutgoingRequest } from "../src/main/outgoing.ts";
import type { ClientSheet } from "../src/shared/client-sheet.ts";
import { testPrivacy } from "./privacy-helpers.ts";

/* Assessments Conducted (13) and Summary and Recommendations (21), T6. Invented data only: a child who does not exist. */

const T1 = "2026-12-02T10:00:00.000Z";
type Data = { updatedAt: string; caseMap?: never };
const claim = (value: string) => ({ value, check: null });

const SHEET: ClientSheet = { client: { firstName: "Quillon", lastName: "Ficticio Varga", nicknames: ["Quill"], dateOfBirth: "2020-03-14" }, caregivers: [{ firstName: "Odalinda", lastName: "Ficticio", relation: "mother" }], schools: [], addresses: [], phones: [], ids: [] };
const NAMES = ["Quillon", "Quill", "Varga", "Odalinda", "Ficticio"];

/** A case with one approved behavior and its function, an accepted ABC example and an undecided one, and the BCBA's hours text. */
function invented(hours: string): { data: Data; behaviorId: string } {
  let data = { updatedAt: T1 } as Data;
  const behavior = addMapItem(data, "behaviors", "items", { name: claim("Hitting"), function: { primary: ["escape"], secondary: ["attention"], evidence: [], reasoning: null, check: null } }, null, T1);
  data = approveMapPart(behavior.data as Data, "behaviors", behavior.version, T1) as Data;
  const behaviorId = behavior.itemId;
  // Added by her: accepted. Each part holds a name of the client or the caregiver, as she might type it.
  data = addMapItem(data, "abcExamples", "items", { behaviorId, antecedent: claim("Odalinda asked Quillon to put on his shoes."), response: claim("Quill hit Odalinda's arm twice."), consequence: claim("Odalinda put the shoes on him herself.") }, null, T1).data as Data;
  data = addMapItem(data, "planInputs", "items", { weeklyHours: claim(hours) }, null, T1).data as Data;
  return { data, behaviorId };
}

test("section 13's block: each approved behavior with its map function and only the BCBA's accepted ABC examples; a behavior with none is marked missing", () => {
  const input: PlanBlockInput = {
    behaviors: { version: 2, names: [{ id: "beh-1", name: "Hitting" }, { id: "beh-2", name: "Elopement" }] },
    plan: { started: false },
    functions: [{ id: "beh-1", primary: ["escape"], secondary: ["attention"] }, { id: "beh-2", primary: [], secondary: [] }],
    abc: { version: 1, examples: [{ id: "abc-1", behaviorId: "beh-1", antecedent: "Asked to tidy up.", response: "Hit the adult.", consequence: "The task was removed.", from: ["source src-obs"] }] },
    weeklyHours: { version: 1, hours: 25 },
  };
  const block = renderPlanBlock(input, quoteForPrompt, ASSESSMENTS_SECTION);
  assert.match(block, /name="Hitting" function="maintained by escape; secondary: attention"/u);
  assert.match(block, /before: Asked to tidy up\. \| the child: Hit the adult\. \| after: The task was removed\. \(from: source src-obs\)/u);
  assert.match(block, /name="Elopement" function="function not set in the BCBA's map"[\s\S]*\[MISSING: an ABC example of this behavior from the records\]/u);
  assert.doesNotMatch(block, /25/u, "no hours in section 13");
  const sent = planBlockSent(input, ASSESSMENTS_SECTION);
  assert.equal(sent.weeklyHours, undefined, "section 13 sends no hours");
  assert.deepEqual(sent.plan, { started: false }, "and nothing of the plan");
  assert.equal(renderPlanBlock(sent, quoteForPrompt, ASSESSMENTS_SECTION), block, "what is sent renders the same bytes");
});

test("section 21's block: the BCBA's hours as the number the app read, or a marker; never a number of the app's; the programs counted, never named", () => {
  const plan = { started: true, versions: {}, undecided: 0, strategies: [], management: [], glossary: [], caregiverGoals: [], programs: [{ id: "prg-1", title: "Requesting a break", kind: "replacement", function: "escape", area: null, parameters: [] }, { id: "prg-2", title: "Taking turns", kind: "skill", function: null, area: "social", parameters: [] }] } as unknown as PlanBlockInput["plan"];
  const withHours = renderPlanBlock({ behaviors: null, plan, weeklyHours: { version: 1, hours: 22.5 } }, quoteForPrompt, SUMMARY_SECTION);
  assert.match(withHours, /the BCBA entered: 22\.5\./u);
  assert.match(withHours, /Programs the BCBA accepted: 2 \(1 replacement, 1 skill acquisition\)/u);
  assert.doesNotMatch(withHours, /Requesting a break|Taking turns/u);
  const none = renderPlanBlock({ behaviors: null, plan: { started: false }, weeklyHours: { version: null, hours: null } }, quoteForPrompt, SUMMARY_SECTION);
  assert.match(none, /\[MISSING: weekly hours\]/u);
  assert.match(none, /\[MISSING: number of programs\]/u);
  const sent = planBlockSent({ behaviors: { version: 1, names: [{ id: "beh-1", name: "Hitting" }] }, plan, weeklyHours: { version: 1, hours: 22.5 } }, SUMMARY_SECTION);
  assert.equal(sent.behaviors, null);
  assert.ok(sent.plan.started && sent.plan.programs.every((program) => program.title === ""), "program titles are not sent");
});

test("the other sections' blocks are unchanged by the ABC examples, the functions and the hours", () => {
  const base: PlanBlockInput = { behaviors: { version: 2, names: [{ id: "beh-1", name: "Hitting" }] }, plan: { started: false } };
  const extra: PlanBlockInput = { ...base, functions: [{ id: "beh-1", primary: ["escape"], secondary: [] }], abc: { version: 1, examples: [{ id: "abc-1", behaviorId: "beh-1", antecedent: "A.", response: "B.", consequence: "C.", from: [] }] }, weeklyHours: { version: 1, hours: 20 } };
  for (const section of [4, 5, 6, 7, 16, 17, 18, 19, 20]) {
    assert.equal(renderPlanBlock(extra, quoteForPrompt, section), renderPlanBlock(base, quoteForPrompt, section), "section " + section);
    assert.deepEqual(mapUsedOf(extra, section), mapUsedOf(base, section), "section " + section + " records the same");
  }
});

test("planBlockInput: only accepted ABC examples of approved behaviors, and the BCBA's hours text read as a number, never the BCBA's text", () => {
  const { data, behaviorId } = invented("20 hours");
  const input = planBlockInput(data);
  assert.equal(input.abc?.examples.length, 1);
  assert.equal(input.abc?.examples[0].behaviorId, behaviorId);
  assert.deepEqual(input.abc?.examples[0].from, [], "an example she typed names no place it was taken from");
  assert.deepEqual(input.functions, [{ id: behaviorId, primary: ["escape"], secondary: ["attention"] }]);
  assert.deepEqual(input.weeklyHours?.hours, 20);
  assert.equal(planBlockInput(invented("about twenty, Odalinda asked").data).weeklyHours?.hours, null, "text that is not a number of hours is not sent");
});

test("a version of section 13 or 21 is marked when what its block would send changed", () => {
  const { data } = invented("20");
  const used13 = mapUsedOf(planBlockInput(data), ASSESSMENTS_SECTION);
  const used21 = mapUsedOf(planBlockInput(data), SUMMARY_SECTION);
  assert.deepEqual(sectionInputsChangedSince(data, used13, ASSESSMENTS_SECTION), []);
  const more = addMapItem(data, "abcExamples", "items", { behaviorId: planBlockInput(data).functions![0].id, antecedent: claim("Told to stop."), response: claim("Hit."), consequence: claim("Given a toy.") }, null, T1).data as Data;
  assert.deepEqual(sectionInputsChangedSince(more, used13, ASSESSMENTS_SECTION), ["abcExamples"], "a newly accepted example marks 13");
  assert.deepEqual(sectionInputsChangedSince(more, used21, SUMMARY_SECTION), [], "and not 21");
  assert.deepEqual(sectionInputsChangedSince(more, undefined, ASSESSMENTS_SECTION), [], "a version with no record is not marked");
});

test("before the Plan step, sections 13 and 21 record no entry for the ABC examples or the hours (never version 0), and are marked once they are added", () => {
  const input: PlanBlockInput = { behaviors: { version: 1, names: [{ id: "beh-1", name: "Hitting" }] }, plan: { started: false }, functions: [{ id: "beh-1", primary: ["escape"], secondary: [] }], abc: { version: null, examples: [] }, weeklyHours: { version: null, hours: null } };
  for (const section of [ASSESSMENTS_SECTION, SUMMARY_SECTION]) {
    const used = mapUsedOf(input, section);
    assert.deepEqual(used, [{ part: "behaviors", version: 1 }], "section " + section + " records only what has a version");
    assert.ok(used.every((entry) => entry.version >= 1));
  }
  const { data } = invented("20");
  const before = [{ part: "behaviors", version: 1 }];
  assert.deepEqual(sectionInputsChangedSince(data, before, ASSESSMENTS_SECTION), ["abcExamples"], "13: ABC examples added later");
  assert.deepEqual(sectionInputsChangedSince(data, before, SUMMARY_SECTION), ["planInputs"], "21: hours added later");
  const { data: noHours } = invented("about twenty");
  assert.deepEqual(sectionInputsChangedSince(noHours, before, SUMMARY_SECTION), [], "21: hours that are not a number send nothing new");
});

test("privacy (T6): a client name in an ABC example, a hypothesis statement or the BCBA's hours note never leaves unhidden", async () => {
  const { data } = invented("20, Odalinda");
  const sources = [{ id: "src-obs", title: "Observation notes", kind: "text" as const, text: "Invented notes with no names." }];
  const rulesDir = path.join(process.cwd(), "rules");
  // Section 13, a draft: the ABC example's parts hold the names.
  const draft = await prepareOutgoingRequest({ section: "assessments-conducted", request: { kind: "draft" }, sources, herSections: [], instructions: null, notes: null, caseMap: planBlockInput(data), rulesDir, privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
  // Section 13, a change: the current text holds her hypothesis statement with the name.
  const change = await prepareOutgoingRequest({
    section: "assessments-conducted",
    request: { kind: "change", currentText: "When asked to put on his shoes, Quillon hits Odalinda, in order to escape the task.", request: "Make Quill's statement shorter." },
    sources, herSections: [], instructions: null, notes: null, caseMap: planBlockInput(data), rulesDir, privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")),
  });
  // Section 21: the BCBA's hours note holds the names; only the number is read.
  const hours = await prepareOutgoingRequest({ section: "summary-and-recommendations", request: { kind: "draft" }, sources, herSections: [], instructions: null, notes: null, caseMap: planBlockInput(invented("20").data), rulesDir, privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
  const noteHours = await prepareOutgoingRequest({ section: "summary-and-recommendations", request: { kind: "draft" }, sources, herSections: [], instructions: null, notes: null, caseMap: planBlockInput(data), rulesDir, privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
  assert.match(draft.prompt.caseMap ?? "", /\[CLIENT\]/u, "the example is sent, de-identified");
  assert.match(hours.prompt.caseMap ?? "", /the BCBA entered: 20\./u);
  assert.match(noteHours.prompt.caseMap ?? "", /\[MISSING: weekly hours\]/u, "a note that is not a number of hours is not sent");
  for (const [label, prepared] of [["13 draft", draft], ["13 change", change], ["21 hours", hours], ["21 note", noteHours]] as const) {
    const sent = JSON.stringify(prepared.prompt);
    for (const name of NAMES) assert.ok(!sent.includes(name), label + ": " + name + " left unhidden");
  }
});

/** Every stored ABC example of the case, as saved (to plant refs the AI might have written). */
function storedExamples(data: Data): Array<Record<string, { refs?: unknown[] } | null>> {
  const found: Array<Record<string, { refs?: unknown[] } | null>> = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const node = value as Record<string, unknown>;
      if ("behaviorId" in node && "antecedent" in node && "consequence" in node) found.push(node as never);
      Object.values(node).forEach(walk);
    }
  };
  walk(data);
  return found;
}

test("review of T6, M1: an AI-written ref id holding a client name never reaches section 13's prompt; only the case's own ids name where an example came from", async () => {
  const { data } = invented("20");
  const withSources = { ...data, sources: [{ id: "src-obs" }] } as unknown as Data;
  for (const example of storedExamples(withSources)) {
    example.antecedent = { ...example.antecedent!, refs: [{ kind: "source", sourceId: "Quillon Ficticio Varga IEP", quote: "asked to put on his shoes" }, { kind: "source", sourceId: "src-obs", quote: "asked to put on his shoes" }] };
    example.response = { ...example.response!, refs: [{ kind: "section", sectionId: "Odalinda notes", quote: "hit her arm" }] };
    example.consequence = { ...example.consequence!, refs: [{ kind: "note", quote: "put the shoes on" }] };
  }
  const input = planBlockInput(withSources);
  assert.deepEqual(input.abc?.examples[0].from, ["source src-obs", "the BCBA's session notes"], "a ref the case does not have is left out");
  const rulesDir = path.join(process.cwd(), "rules");
  const sources = [{ id: "src-obs", title: "Observation notes", kind: "text" as const, text: "Invented notes with no names." }];
  const prepared = await prepareOutgoingRequest({ section: "assessments-conducted", request: { kind: "draft" }, sources, herSections: [], instructions: null, notes: null, caseMap: input, rulesDir, privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
  assert.match(prepared.prompt.caseMap ?? "", /\(from: source src-obs, the BCBA's session notes\)/u);
  // And should a label ever hold a name, it is de-identified like any text of the block.
  const planted: PlanBlockInput = { ...input, abc: { version: 1, examples: [{ ...input.abc!.examples[0], from: ["source Quillon Ficticio Varga IEP", "the BCBA's section Odalinda notes"] }] } };
  const direct = await prepareOutgoingRequest({ section: "assessments-conducted", request: { kind: "draft" }, sources, herSections: [], instructions: null, notes: null, caseMap: planted, rulesDir, privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
  for (const prompt of [prepared.prompt, direct.prompt]) {
    const sent = JSON.stringify(prompt);
    for (const name of NAMES) assert.ok(!sent.includes(name), name + " left unhidden");
  }
});
