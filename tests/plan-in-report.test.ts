import { readFileSync } from "node:fs";
/*
 * The Plan step's PR 4: the accepted plan in section requests (the owner's decisions of 2026-12-02). Invented data only: a
 * child who does not exist.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { mapUsedOf, planBlockSent, renderPlanBlock, type BlockPlan, type PlanBlockInput } from "../src/lib/plan-block.ts";
import { NO_PLAN, quoteForPrompt, SECTIONS, type SectionId } from "../src/lib/rules.ts";
import { PLAN_PARTS, type PlanView } from "../src/shared/plan.ts";
import { addMapItem, blockPlanOf, decidePlanItems, planBlockInput, planChangedSince, planView } from "../src/main/case-map.ts";
import { prepareOutgoingRequest } from "../src/main/outgoing.ts";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import { caseBPlanInput } from "./plan-fixture-input.ts";
import { testPrivacy } from "./privacy-helpers.ts";

const PLAN: BlockPlan = {
  started: true,
  versions: { strategies: 2, interventions: 1, programs: 3, glossary: 1, caregiverGoals: 1 },
  strategies: [
    { id: "stg-1", name: "Visual schedule", kind: "antecedent", functions: ["escape"], parameters: [] },
    { id: "stg-2", name: "Least-to-most prompting", kind: "teaching", functions: [], parameters: [{ label: "prompt delay", value: "5", unit: "s" }] },
    { id: "stg-3", name: "Redirection", kind: "consequence", functions: [], parameters: [] },
  ],
  management: [{ function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"], groupId: null, strategyIds: ["stg-3"] }],
  programs: [
    { id: "prg-1", title: "Requesting a break", kind: "replacement", function: "escape", area: "communication", parameters: [] },
    { id: "prg-2", title: "Washing hands", kind: "skill", function: null, area: "daily-living", parameters: [] },
  ],
  glossary: ["stg-1", "stg-3"],
  caregiverGoals: [{ id: "cgg-1", kind: "interventions", title: "Caregiver will implement the visual schedule", procedure: "The BCBA models it, then the caregiver practices it.", baselinePercent: "10" }],
  undecided: 3,
};

function withPlan(plan: BlockPlan = PLAN): PlanBlockInput {
  return { behaviors: { version: 1, names: [{ id: "beh-1", name: "Spitting" }] }, plan };
}

test("the plan: by exact name with what each item is tied to, the caregiver goals in full only in their home, and the undecided counted", () => {
  const mn = renderPlanBlock(withPlan(), quoteForPrompt, 4);
  const plan = mn.slice(mn.indexOf("<accepted-plan"), mn.indexOf("</accepted-plan>"));
  assert.match(plan, /^<accepted-plan versions="strategies 2, interventions 1, programs 3, glossary 1, caregiverGoals 1">/);
  assert.match(plan, /Escape block \(behaviors: Spitting\):\n- preventive strategy: Visual schedule\n- replacement program: Requesting a break \(area: communication\)\n- management strategy: Redirection\n/);
  assert.match(plan, /- teaching strategy: Least-to-most prompting \(prompt delay 5 s\)/, "a strategy with its parameters");
  assert.match(plan, /Skill acquisition programs:\n- Washing hands \(area: daily-living\)/);
  assert.match(plan, /Interventions glossary: Visual schedule; Redirection/);
  assert.match(plan, /Caregiver goals:\n- Caregiver will implement the visual schedule — home: section 16 Family\/Caregiver Involvement/);
  assert.ok(!plan.includes("The BCBA models it"), "a goal's procedure only in its home");
  assert.match(plan, /3 plan items not decided yet/);
  const fci = renderPlanBlock(withPlan(), quoteForPrompt, 16);
  assert.match(fci, /<caregiver-goal id="cgg-1">\ntitle: Caregiver will implement the visual schedule\nprocedure: The BCBA models it, then the caregiver practices it\.\nbaseline: 10%\n<\/caregiver-goal>/);
  for (const section of [3, 7]) {
    const text = renderPlanBlock(withPlan(), quoteForPrompt, section);
    assert.ok(text.includes("Plan: not for this section; it names no procedure, program or goal of the plan."), String(section));
    assert.ok(!text.includes("Visual schedule"), String(section));
  }
  assert.match(renderPlanBlock(withPlan({ started: false }), quoteForPrompt, 4), /Plan: nothing accepted yet; a procedure, program or goal the section needs is written for this child and marked \[REVIEW: what the BCBA needs to decide\]; its numbers stay \[MISSING: \.\.\.\]\./);
  assert.deepEqual(mapUsedOf(withPlan()).filter(({ part }) => part === "programs" || part === "strategies").map(({ part, version }) => ({ part, version })), [{ part: "strategies", version: 2 }, { part: "programs", version: 3 }]);
  assert.deepEqual(mapUsedOf(withPlan())[0], { part: "behaviors", version: 1 }, "the behaviors' names head the blocks");
});

function planViewOf(items: Record<string, unknown[]>): PlanView {
  const parts = Object.fromEntries(PLAN_PARTS.map((part) => [part, { id: part, currentVersion: items[part] ? 1 : null, outOfDate: null, versions: [], items: items[part] ?? [] }]));
  return { parts, copied: {}, revision: "r", review: null, shortfall: null } as unknown as PlanView;
}
const decided = (decision: string, by = "ai") => ({ decision, decidedAt: null, by, editedAt: null });

test("blockPlanOf: only what she accepted or edited; a proposed or rejected item is never sent, only counted when undecided", () => {
  const plan = planViewOf({
    strategies: [
      { id: "stg-1", name: { value: "Visual schedule" }, kind: "antecedent", functions: ["escape"], parameters: [], tracesTo: [], ...decided("accepted") },
      { id: "stg-2", name: { value: "Proposed only" }, kind: "antecedent", functions: ["escape"], parameters: [], tracesTo: [], ...decided("proposed") },
      { id: "stg-3", name: { value: "Rejected one" }, kind: "antecedent", functions: ["escape"], parameters: [], tracesTo: [], ...decided("rejected") },
    ],
    programs: [{ id: "prg-1", kind: "skill", title: { value: "Her own program" }, function: null, outcome: null, area: "community", answers: [], definition: null, procedure: [], targets: [], measure: "percent-opportunities", parameters: [], baseline: { sessions: [], caregiverReport: null, caregiverPercent: null, override: null }, mastery: { category: "general", override: null }, ...decided("accepted", "her") }],
  });
  const block = blockPlanOf(plan);
  assert.ok(block.started);
  assert.deepEqual(block.strategies.map((strategy) => strategy.name), ["Visual schedule"]);
  assert.deepEqual(block.programs.map((program) => program.title), ["Her own program"]);
  assert.equal(block.undecided, 1, "the proposed one, counted; the rejected one is decided");
  const text = renderPlanBlock({ behaviors: null, plan: block }, quoteForPrompt, 17);
  for (const gone of ["Proposed only", "Rejected one"]) assert.ok(!text.includes(gone), gone);
  assert.equal(blockPlanOf(planViewOf({})).started, false);
});

const SHEET: ClientSheet = { client: { firstName: "Mateo", lastName: "Ficticio Gómez", nicknames: ["Teo"], dateOfBirth: "2020-03-14" }, caregivers: [{ firstName: "Lucía", lastName: "Ficticio", relation: "mother" }], schools: [], addresses: [], phones: [], ids: [] };

test("de-identification: a client name in a plan item, or in the behavior names its blocks use, never leaves unhidden (T9, prepareOutgoingRequest)", async () => {
  const input = withPlan({
    ...PLAN,
    strategies: [{ id: "stg-1", name: "Mateo's visual schedule", kind: "antecedent", functions: ["escape"], parameters: [{ label: "Lucía's prompt delay", value: "5", unit: "s" }] }],
    caregiverGoals: [{ id: "cgg-1", kind: "interventions", title: "Lucía Ficticio will prompt Teo", procedure: "Lucía practices with Mateo.", baselinePercent: "10" }],
  });
  input.behaviors = { version: 1, names: [{ id: "beh-1", name: "Mateo spitting at Lucía" }] };
  for (const section of ["medical-necessity", "family-caregiver-involvement", "discharge-and-service-fading-plan"] as const) {
    const prepared = await prepareOutgoingRequest({ section, request: { kind: "draft" }, sources: [{ id: "src-obs", title: "Observation notes", kind: "text", text: "Mateo Ficticio Gómez was observed with his mother Lucía." }], herSections: [], instructions: null, notes: null, caseMap: input, rulesDir: path.join(process.cwd(), "rules"), privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
    const block = prepared.prompt.caseMap ?? "";
    assert.ok(block.includes("<accepted-plan"), section);
    for (const value of ["Mateo", "Lucía", "Ficticio", "Teo"]) assert.ok(!block.includes(value), `${section}: ${value} left unhidden`);
    assert.match(block, section === "discharge-and-service-fading-plan" ? /will prompt/ : /visual schedule/, section);
    assert.equal(prepared.restore(block).includes("Lucía"), true, "and it restores");
    assert.doesNotMatch(block, /<behaviors|<case-map>|<caregiver /, `${section}: no part of the map is sent (PR 4)`);
  }
});

test("Discharge takes the plan by group (PR 4 evaluation): replacement programs by name, skill programs by name grouped by area, caregiver goals by title; no strategies or glossary", () => {
  const block = renderPlanBlock(withPlan(), quoteForPrompt, 18);
  const plan = block.slice(block.indexOf("<accepted-plan"));
  assert.match(plan, /by group, never one criterion per program or goal/);
  assert.match(plan, /Skill acquisition programs, \d+, by area \(one criterion for them all, naming them by area\):\n- [a-z-]+: /);
  assert.doesNotMatch(plan, /strategy:|Interventions glossary/);
  const rules = readFileSync(path.join(process.cwd(), "rules", "sections", "discharge-and-service-fading-plan.md"), "utf8");
  assert.match(rules, /never a criterion or a marker per program or per goal/);
  assert.match(rules, /Never list observation counts session by session/);
  assert.doesNotMatch(rules.slice(rules.indexOf("## From the accepted plan")), /From the case map/, "it describes only what is sent");
});

test("marks (D27): a map part changed after a plan part marks it, naming what changed; the plan part's next version clears it", async () => {
  const { planOutOfDate } = await import("../src/shared/plan-marks.ts");
  const v = (number: number, at: string) => ({ number, createdAt: at, updatedAt: null });
  const map = { behaviors: { versions: [v(1, "2026-12-01T10:00:00Z"), v(2, "2026-12-02T10:00:00Z")], currentVersion: 2 }, caregivers: { versions: [v(1, "2026-11-30T10:00:00Z")], currentVersion: 1 } };
  const plan = { strategies: { versions: [v(1, "2026-12-01T12:00:00Z")], currentVersion: 1 }, caregiverGoals: { versions: [v(1, "2026-12-01T12:00:00Z")], currentVersion: 1 }, glossary: { versions: [v(1, "2026-12-01T12:00:00Z")], currentVersion: 1 } };
  assert.deepEqual(planOutOfDate(map, plan), [{ part: "strategies", changed: ["behaviors"] }, { part: "caregiverGoals", changed: ["behaviors"] }]);
  const later = { ...plan, strategies: { versions: [v(1, "2026-12-01T12:00:00Z"), v(2, "2026-12-02T11:00:00Z")], currentVersion: 2 } };
  assert.deepEqual(planOutOfDate(map, later).map(({ part }) => part), ["caregiverGoals"]);
});

test("marks (D27): a section version is marked when the BCBA's accepted plan changed after it was drafted, never for an undecided item", () => {
  type Data = { updatedAt: string };
  const program = (data: Data, title: string, at: string) => addMapItem(data, "programs", "items", { kind: "skill", title: { value: title, check: null } }, null, at);
  const first = program({ updatedAt: "2026-12-01T10:00:00.000Z" }, "Washing hands", "2026-12-01T10:00:00.000Z");
  // An item she adds by hand is hers, accepted.
  let data: Data = first.data;
  const used = mapUsedOf({ behaviors: null, plan: blockPlanOf(planView(data)) });
  assert.deepEqual(planChangedSince(data, used), [], "drafted with the plan as it is");
  assert.deepEqual(planChangedSince(data, []), ["programs"], "drafted before the BCBA's plan had an accepted program");
  assert.deepEqual(planChangedSince(data, undefined), [], "drafted before the plan was sent (no record): not marked (review N3)");
  assert.deepEqual(planChangedSince(data, used.map(({ part, version }) => ({ part, version }))), [], "an older record without fingerprints is read again at its versions");
  const second = program(data, "Undecided one", "2026-12-01T12:00:00.000Z");
  const undecided = decidePlanItems(second.data, [{ part: "programs", itemId: second.itemId, decision: "proposed" }], {}, "2026-12-01T12:30:00.000Z");
  assert.ok(undecided && typeof undecided === "object");
  data = undecided.data;
  assert.deepEqual(planChangedSince(data, used), [], "an undecided item is not sent, so it changes nothing");
  const both = decidePlanItems(data, [{ part: "programs", itemId: second.itemId, decision: "accepted" }], {}, "2026-12-01T13:00:00.000Z");
  assert.ok(both && typeof both === "object");
  assert.deepEqual(planChangedSince(both.data, used), ["programs"], "a newly accepted program marks the section");
});

test("review of PR 4, S1: a change made in place, inside the same editing pass, still marks the section (fingerprints, not version numbers)", () => {
  type Data = { updatedAt: string };
  const program = (data: Data, title: string, at: string) => addMapItem(data, "programs", "items", { kind: "skill", title: { value: title, check: null } }, null, at);
  const first = program({ updatedAt: "2026-12-01T10:00:00.000Z" }, "Washing hands", "2026-12-01T10:00:00.000Z");
  const second = program(first.data, "Brushing teeth", "2026-12-01T10:05:00.000Z");
  const data: Data = second.data;
  const used = mapUsedOf({ behaviors: null, plan: blockPlanOf(planView(data)) });
  const version = used.find((entry) => entry.part === "programs")!.version;
  assert.match(used.find((entry) => entry.part === "programs")!.sent ?? "", /^[0-9a-f]{16}$/);
  // She rejects one item inside her editing pass: the same version number, changed in place.
  const inPlace = decidePlanItems(data, [{ part: "programs", itemId: second.itemId, decision: "rejected" }], { programs: version }, "2026-12-01T11:00:00.000Z");
  assert.ok(inPlace && typeof inPlace === "object");
  assert.equal(planView(inPlace.data).parts.programs.currentVersion, version, "the edit went into the same version");
  assert.deepEqual(planChangedSince(inPlace.data, used), ["programs"], "the fingerprint sees the change");
  const numbersOnly = used.map(({ part, version: number }) => ({ part, version: number }));
  assert.deepEqual(planChangedSince(inPlace.data, numbersOnly), [], "what the review found: by the version number alone, the change was missed");
});

/* The recheck of PR 4 (2026-12-02): what each section's request de-identifies, shows and records, and the marks right after drafting. */

const RICH: PlanBlockInput = {
  behaviors: { version: 2, names: [{ id: "beh-1", name: "Spitting" }, { id: "beh-2", name: "Quenthorpe's unused behavior" }] },
  plan: {
    started: true,
    versions: { strategies: 2, interventions: 1, programs: 3, glossary: 1, caregiverGoals: 1 },
    strategies: [
      { id: "stg-1", name: "Visual schedule", kind: "antecedent", functions: ["escape"], parameters: [{ label: "Teodora Mateosa's empty label", value: "", unit: "s" }, { label: "warning", value: "2", unit: "min" }] },
      { id: "stg-2", name: "Glossary-only Valdavia routine", kind: "antecedent", functions: [], parameters: [{ label: "Valdavia's unsent delay", value: "5", unit: "s" }] },
      { id: "stg-3", name: "Redirection", kind: "consequence", functions: [], parameters: [] },
      { id: "stg-4", name: "Never rendered Quenthorpe step", kind: "antecedent", functions: [], parameters: [] },
    ],
    management: [{ function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"], groupId: null, strategyIds: ["stg-3"] }],
    programs: [
      { id: "prg-1", title: "Requesting a break", kind: "replacement", function: "escape", area: "communication", parameters: [{ label: "Mateosa's prompt delay", value: "3", unit: "s" }] },
      { id: "prg-2", title: "Orphan Valdavia replacement", kind: "replacement", function: null, area: null, parameters: [] },
      { id: "prg-3", title: "Washing hands", kind: "skill", function: null, area: "daily-living", parameters: [] },
    ],
    glossary: ["stg-1", "stg-2", "stg-9"],
    caregiverGoals: [{ id: "cgg-1", kind: "interventions", title: "Caregiver will implement the visual schedule", procedure: "Lucía practices it nightly with Mr. Quenthorpe Valdavia at Teodora Mateosa Market.", baselinePercent: "10" }],
    undecided: 2,
  },
};

test("the recheck of PR 4, A: each section's block renders the same bytes from what it is sent as from the whole input", () => {
  const identity = (text: string) => text;
  for (const input of [RICH, caseBPlanInput(), NO_PLAN, { ...RICH, behaviors: null }]) {
    for (const section of Object.values(SECTIONS).map(({ templateNumber }) => templateNumber)) {
      assert.equal(renderPlanBlock(planBlockSent(input, section), identity, section), renderPlanBlock(input, identity, section), String(section));
      assert.equal(renderPlanBlock(planBlockSent(input, section), quoteForPrompt, section), renderPlanBlock(input, quoteForPrompt, section), String(section));
    }
  }
});

test("the recheck of PR 4, A: plan text a section is not sent adds nothing to its screen before sending or to its record", async () => {
  const unsent = ["Quenthorpe", "Valdavia", "Mateosa", "Teodora", "Lucía"];
  const prepare = async (section: SectionId) => {
    const privacy = testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z"));
    const prepared = await prepareOutgoingRequest({ section, request: { kind: "draft" }, sources: [{ id: "src-cde", title: "CDE", kind: "text", text: "Invented evaluation notes." }], herSections: [], instructions: null, notes: null, caseMap: RICH, rulesDir: path.join(process.cwd(), "rules"), privacy });
    const seen = [...privacy.foundValues.flatMap((value) => [value.value, ...value.forms]), ...privacy.listedTexts, ...privacy.listedFindings.map((finding) => finding.text)].join("\n");
    return { prepared, privacy, seen };
  };
  for (const section of ["background-information", "environmental-changes", "medical-necessity", "discharge-and-service-fading-plan", "crisis-plan"] as const) {
    const { privacy, seen } = await prepare(section);
    for (const value of unsent) assert.ok(!seen.includes(value), `${section}: ${value} is on its screen or in its record, but never sent`);
    assert.equal(privacy.listedForReview, 0, `${section}: nothing held for the BCBA's review`);
  }
  const fci = await prepare("family-caregiver-involvement");
  assert.ok(fci.seen.includes("Quenthorpe") || fci.seen.includes("Lucía"), "Family/Caregiver Involvement is sent the procedure: its values are de-identified there");
  assert.ok(!fci.seen.includes("Teodora Mateosa's empty label") && !fci.seen.includes("Mateosa's prompt delay"), "an empty parameter and a program's parameters are never sent");
});

test("the recheck of PR 4, B: a plan item holding a sheet value does not mark the section right after drafting", async () => {
  type Data = { updatedAt: string };
  const at = "2026-12-01T10:00:00.000Z";
  const goal = addMapItem({ updatedAt: at } as Data, "caregiverGoals", "items", { kind: "interventions", title: { value: "Lucía will implement the visual schedule", check: null }, procedure: { value: "Lucía Ficticio practices it with Mateo.", check: null } }, null, at);
  const data: Data = goal.data;
  const accepted = blockPlanOf(planView(data));
  assert.deepEqual(accepted.started ? accepted.caregiverGoals.map((item) => item.title) : null, ["Lucía will implement the visual schedule"], "accepted: an item she adds is hers");
  for (const section of ["medical-necessity", "family-caregiver-involvement", "discharge-and-service-fading-plan"] as const) {
    const prepared = await prepareOutgoingRequest({ section, request: { kind: "draft" }, sources: [{ id: "src-obs", title: "Observation notes", kind: "text", text: "Mateo was observed with his mother Lucía." }], herSections: [], instructions: null, notes: null, caseMap: planBlockInput(data), rulesDir: path.join(process.cwd(), "rules"), privacy: testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z")) });
    assert.ok(!(prepared.prompt.caseMap ?? "").includes("Lucía"), `${section}: sent de-identified`);
    assert.deepEqual(planChangedSince(data, prepared.mapUsed), [], `${section}: not marked right after drafting`);
  }
});
