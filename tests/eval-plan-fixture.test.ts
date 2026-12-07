import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { acceptedPlanForJudge, readPlanFixture } from "../eval/plan-fixture.ts";
import { buildJudgePrompt, JUDGE_PROMPT_VERSION, JudgeInputSchema, type JudgeInput } from "../src/lib/judge.ts";

/* The invented accepted plan of case B for pnpm eval --map --plan (the Plan step's PR 4), and judge v5 that reads it. */

const FILE = "fixtures/cases/case-b-sofia/accepted-plan.json";

test("case B's accepted plan fixture: every behavior it names is in the approved map fixture, every strategy key resolves, and its decisions name its items", () => {
  const fixture = readPlanFixture(process.cwd(), FILE);
  const map = JSON.parse(readFileSync("fixtures/cases/case-b-sofia/approved-map.json", "utf8")) as { answers: { "map-behaviors": { behaviors: Array<{ name: { value: string } }> } } };
  const behaviors = new Set(map.answers["map-behaviors"].behaviors.map((behavior) => behavior.name.value));
  const { plan, decisions } = fixture.data;
  for (const entry of plan.interventions) for (const name of entry.behaviors) assert.ok(behaviors.has(name), name);
  const keys = new Set(plan.strategies.map((strategy) => strategy.key));
  for (const entry of plan.interventions) for (const key of entry.strategies) assert.ok(keys.has(key), key);
  for (const entry of plan.glossary) assert.ok(keys.has(entry.strategy), entry.strategy);
  for (const entry of [...decisions.undecided, ...decisions.rejected]) assert.ok(plan.programs.some((program) => program.title === entry.title), entry.title);
  assert.equal(decisions.undecided.length, 3);
  assert.match(fixture.label, /accepted-plan\.json \([0-9a-f]{12}\)$/);
});

test("judge v5: the accepted plan is its own document after the case's sources, without what she left undecided or rejected", () => {
  // v5 added the accepted plan; v6 (item 157) reads [REVIEW: ...] as marked, and keeps it.
  assert.equal(JUDGE_PROMPT_VERSION, "6");
  const fixture = readPlanFixture(process.cwd(), FILE);
  const text = acceptedPlanForJudge(fixture)!;
  assert.match(text, /- Requesting a break: replacement for escape, area communication/);
  for (const gone of [...fixture.data.decisions.undecided, ...fixture.data.decisions.rejected]) assert.ok(!text.includes(gone.title), gone.title);
  const input: JudgeInput = JudgeInputSchema.parse({
    rubricVersion: "1",
    items: [{ id: "nothing-invented", title: "Nothing invented", anchors: { "2": "a", "1": "b", "0": "c" } }],
    expectations: [],
    keyFacts: [],
    caseNotes: [],
    payerFacts: [],
    practice: [{ title: "rules", text: "The BCBA's practice." }],
    acceptedPlan: text,
    format: "json-schema",
    repair: null,
  });
  const prompt = buildJudgePrompt(input, "medical-necessity", [{ id: "medical-necessity", text: "Text." }], [{ id: "s1", title: "Notes", kind: "text", text: "Notes." }]);
  assert.deepEqual(prompt.sources.map((source) => source.id), ["practice-1", "s1", "accepted-plan"]);
  assert.match(prompt.system, /The BCBA's accepted plan for this case/);
  assert.equal(acceptedPlanForJudge(null), null);
});
