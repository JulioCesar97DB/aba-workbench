import { readFileSync } from "node:fs";
/*
 * The Plan step's PR 4: the accepted plan in section requests, and round 3 of the case map block (the owner's decisions of
 * 2026-12-02). Invented data only: a child who does not exist.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { mapUsedOf, renderCaseMapBlock, withoutPastFullDates, type BlockPlan, type CaseMapBlockInput } from "../src/lib/case-map-block.ts";
import { NO_APPROVED_MAP, quoteForPrompt } from "../src/lib/rules.ts";
import type { Claim } from "../src/shared/case-map.ts";
import { PLAN_PARTS, type PlanView } from "../src/shared/plan.ts";
import { addMapItem, blockPlanOf, decidePlanItems, planChangedSince, planView } from "../src/main/case-map.ts";
import { prepareOutgoingRequest } from "../src/main/outgoing.ts";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import { testPrivacy } from "./privacy-helpers.ts";

const SOURCES = [{ id: "src-obs", title: "Observation notes: invented" }];
const claim = (value: string, refs: Claim["refs"] = [{ kind: "source", sourceId: "src-obs", quote: "q" }]): Claim => ({ value, refs, origin: "extracted", check: null });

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

function withPlan(plan: BlockPlan = PLAN): CaseMapBlockInput {
  return {
    ...NO_APPROVED_MAP,
    behaviors: {
      approved: true,
      version: 1,
      items: [
        {
          id: "beh-1",
          name: claim("Spitting"),
          topographies: [],
          measure: claim("frequency"),
          definition: null,
          onset: null,
          offset: null,
          examples: [],
          nonExamples: [],
          baseline: {
            observations: [
              { date: claim("10/02/2026"), setting: claim("Home"), minutes: claim("120", [{ kind: "app" }]), value: claim("4 episodes") },
              { date: claim("10/03/2026"), setting: claim("Park"), minutes: claim("90", [{ kind: "app" }]), value: claim("7", [{ kind: "app" }]) },
            ],
            other: [claim("About 2 per week at school, as the IEP reports.")],
          },
          intensity: null,
          settingIds: [],
          antecedents: [],
          consequences: [],
          function: { primary: ["escape"], secondary: [], origin: "hypothesis", evidence: [], reasoning: "", check: null },
          barriers: null,
          risks: [],
        },
      ],
      groups: [],
    },
    risks: { approved: true, version: 1, items: [{ id: "rsk-1", behaviorIds: ["beh-1"], what: claim("Spitting at a peer on the bus."), evidence: [claim("The driver reported it twice.")], level: claim("moderate") }] },
    facts: {
      approved: true,
      version: 1,
      items: [{ id: "fact-1", text: claim("Her mother confirmed on 11/20/2026 that the after-school program starts 12/15/2026."), homeSection: 7 }],
    },
    plan,
  } as CaseMapBlockInput;
}

test("round 3: Discharge gets the sources' own baselines, observed and other, never a number the app computed", () => {
  const discharge = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 18, { withMap: true });
  assert.match(discharge, /- Spitting — home: section 8 Maladaptive Behaviors Summary; hypothesized function: escape \(primary\)\n {2}measure: frequency\n {2}baseline in the observations: 4 episodes\n {2}other baselines: About 2 per week at school, as the IEP reports\n/);
  for (const text of ["120", "90", "minutes", "10/02/2026", "Park", "; 7"]) assert.ok(!discharge.slice(discharge.indexOf("<behaviors"), discharge.indexOf("</behaviors>")).includes(text), text);
});

test("round 3: Discharge's other baselines lose their past full dates too", () => {
  const input = withPlan();
  const behaviors = input.behaviors as Extract<CaseMapBlockInput["behaviors"], { approved: true }>;
  (behaviors.items[0] as { baseline: { other: Claim[] } }).baseline.other = [claim("Threw a chair on 03/12/2026, as the IEP reports.")];
  const discharge = renderCaseMapBlock(input, quoteForPrompt, SOURCES, 18, { today: "2026-12-02", withMap: true });
  assert.match(discharge, /other baselines: Threw a chair on March 2026, as the IEP reports\n/);
});

test("round 3: a fact's past full dates go as month and year, a coming change keeps its day; risks go without their evidence", () => {
  assert.equal(withoutPastFullDates("on 11/20/2026, from 12/15/2026, on 2026-11-02 and on November 3, 2026", "2026-12-02"), "on November 2026, from 12/15/2026, on November 2026 and on November 2026");
  assert.equal(withoutPastFullDates("from 12/15/2026", null), "from December 2026", "with no date, every full date goes as its month and year");
  const ec = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 7, { today: "2026-12-02", withMap: true });
  assert.match(ec, /text: Her mother confirmed on November 2026 that the after-school program starts 12\/15\/2026\./);
  const ra = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 19, { withMap: true });
  assert.match(ra, /what: Spitting at a peer on the bus\./);
  assert.ok(!ra.includes("The driver reported it twice"), "the sources give the evidence");
  assert.match(ra, /level: moderate/);
});

test("the plan: by exact name with what each item is tied to, the caregiver goals in full only in their home, and the undecided counted", () => {
  const mn = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 4);
  const plan = mn.slice(mn.indexOf("<accepted-plan"), mn.indexOf("</accepted-plan>"));
  assert.match(plan, /^<accepted-plan versions="strategies 2, interventions 1, programs 3, glossary 1, caregiverGoals 1">/);
  assert.match(plan, /Escape block \(behaviors: Spitting\):\n- preventive strategy: Visual schedule\n- replacement program: Requesting a break \(area: communication\)\n- management strategy: Redirection\n/);
  assert.match(plan, /- teaching strategy: Least-to-most prompting \(prompt delay 5 s\)/, "a strategy with its parameters");
  assert.match(plan, /Skill acquisition programs:\n- Washing hands \(area: daily-living\)/);
  assert.match(plan, /Interventions glossary: Visual schedule; Redirection/);
  assert.match(plan, /Caregiver goals:\n- Caregiver will implement the visual schedule — home: section 16 Family\/Caregiver Involvement/);
  assert.ok(!plan.includes("The BCBA models it"), "a goal's procedure only in its home");
  assert.match(plan, /3 plan items not decided yet/);
  const fci = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 16);
  assert.match(fci, /<caregiver-goal id="cgg-1">\ntitle: Caregiver will implement the visual schedule\nprocedure: The BCBA models it, then the caregiver practices it\.\nbaseline: 10%\n<\/caregiver-goal>/);
  for (const section of [3, 7]) {
    const text = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, section);
    assert.ok(text.includes("Plan: not for this section; it names no procedure, program or goal of the plan."), String(section));
    assert.ok(!text.includes("Visual schedule"), String(section));
  }
  assert.match(renderCaseMapBlock(withPlan({ started: false }), quoteForPrompt, SOURCES, 4), /Plan: nothing accepted yet; a procedure, program or goal the section needs stays \[MISSING: \.\.\.\]\./);
  assert.deepEqual(mapUsedOf(withPlan()).filter(({ part }) => part === "programs" || part === "strategies"), [{ part: "strategies", version: 2 }, { part: "programs", version: 3 }]);
});

test("the round 3 fallback: the block carries only the accepted plan", () => {
  const text = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 18);
  assert.ok(text.includes("<accepted-plan") && text.includes("Requesting a break"));
  for (const gone of ["<behaviors", "Spitting —", "<facts", "<risks", "not approved yet"]) assert.ok(!text.includes(gone), gone);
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
  const text = renderCaseMapBlock({ ...NO_APPROVED_MAP, plan: block }, quoteForPrompt, SOURCES, 17);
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
  const behaviors = input.behaviors as Extract<CaseMapBlockInput["behaviors"], { approved: true }>;
  (behaviors.items[0] as { name: Claim }).name = claim("Mateo spitting at Lucía");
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
  const block = renderCaseMapBlock(withPlan(), quoteForPrompt, SOURCES, 18, { today: "2026-12-02" });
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

test("marks (D27): a section version is marked when her accepted plan changed after it was drafted, never for an undecided item", () => {
  type Data = { updatedAt: string };
  const program = (data: Data, title: string, at: string) => addMapItem(data, "programs", "items", { kind: "skill", title: { value: title, check: null } }, null, at);
  const first = program({ updatedAt: "2026-12-01T10:00:00.000Z" }, "Washing hands", "2026-12-01T10:00:00.000Z");
  // An item she adds by hand is hers, accepted.
  let data: Data = first.data;
  const used = mapUsedOf({ ...NO_APPROVED_MAP, plan: blockPlanOf(planView(data)) });
  assert.deepEqual(planChangedSince(data, used), [], "drafted with the plan as it is");
  assert.deepEqual(planChangedSince(data, []), ["programs"], "drafted before her plan had an accepted program");
  assert.deepEqual(planChangedSince(data, undefined), ["programs"], "drafted before the block recorded anything");
  const second = program(data, "Undecided one", "2026-12-01T12:00:00.000Z");
  const undecided = decidePlanItems(second.data, [{ part: "programs", itemId: second.itemId, decision: "proposed" }], {}, "2026-12-01T12:30:00.000Z");
  assert.ok(undecided && typeof undecided === "object");
  data = undecided.data;
  assert.deepEqual(planChangedSince(data, used), [], "an undecided item is not sent, so it changes nothing");
  const both = decidePlanItems(data, [{ part: "programs", itemId: second.itemId, decision: "accepted" }], {}, "2026-12-01T13:00:00.000Z");
  assert.ok(both && typeof both === "object");
  assert.deepEqual(planChangedSince(both.data, used), ["programs"], "a newly accepted program marks the section");
});
