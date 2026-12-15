import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { checkPlanAnswer, countUnions, mergePlanRepair, parsePlanAnswer, planAnswerSchema, planRepairInput, PLAN_REQUEST_KINDS, type PlanCheckContext } from "../src/lib/plan-extraction.ts";
import { parsePlanReviewAnswer, planReviewSchema } from "../src/lib/plan-review.ts";
import { CHATGPT_PLAN_REVIEW_TASK_PREAMBLE, CHATGPT_PLAN_TASK_PREAMBLE, responsesRequest } from "../src/lib/providers/openai.ts";
import { ProviderError, type GenerateEvent, type GenerateOptions, type Provider } from "../src/lib/providers/types.ts";
import { buildPlanPrompt, buildSectionPrompt, quoteForPlanPrompt, quoteForPrompt } from "../src/lib/rules.ts";
import { CASE_FILE_NAME, type CaseData } from "../src/main/case-file.ts";
import { addMapItem, applyPlanAnswer, approveMapPart, caseMapView, decidePlanItems, planView, saveMapItem } from "../src/main/case-map.ts";
import { aiFilledCount, caseCopyGroups } from "../src/shared/plan-copy.ts";
import { CaseMapService } from "../src/main/case-map-service.ts";
import { resetPlanFormats, resetPlanReviewFormats, ZERO_BASELINE_CHECK } from "../src/main/plan-draft.ts";
import { freshPlanRun, reducePlanRun } from "../src/renderer/src/plan/ai-state.ts";
import { PLAN_JUDGE_SCHEMA_NAME } from "../src/lib/plan-judge.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import type { GenerationUpdateEvent } from "../src/shared/api.ts";
import { FILLABLE_FIELDS, functionBlocks, planFocusItems, planViewHasAiResult, PLAN_NAME_FIELD, planCompletableFields, planCorrectableFields, planMapInputOf, type PlanView } from "../src/shared/plan.ts";
import { reviewedBeforeEdit } from "../src/shared/plan-review.ts";
import { setClientSheet } from "../src/main/client-sheet.ts";
import type { ClientSheet } from "../src/main/deidentify/sheet.ts";
import { countingEngine, withEngine } from "./privacy-helpers.ts";

/*
 * The AI's plan (the Plan step, PR 2) with a fake provider: the schemas (strict, no unions),
 * their reading, the code checks and the one values-only repair, what each request sends,
 * the whole proposal with items shown as they arrive, an update that keeps her work and sends
 * her rejections as "do not propose again", "Cambio" on an item and on a block, and the
 * review. Invented case only: Tomás V. and everything about him are invented.
 */

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});
beforeEach(() => {
  resetPlanFormats();
  resetPlanReviewFormats();
});

const OBSERVATIONS = [
  "Direct observation notes, invented case.",
  "Session 1, 11/10/2026: asked to say his address, Tomás answered 1 of 10 trials correctly.",
  "Session 2, 11/12/2026: address, 2 of 10 trials correct.",
  "When his mother set out the math worksheet he pushed it off the table.",
].join("\n");
const INTERVIEW = "Mother interview, invented: he cannot tell his address yet. She already uses a first-then board at home since his earlier therapy.";

const claim = (value: string) => ({ value, check: null });
const fn = (primary: string[], secondary: string[] = []) => ({ primary, secondary, evidence: [], reasoning: null, check: null });
const T1 = "2026-11-28T10:01:00.000Z";

/** An invented approved map: Non-compliance (escape, latency 5 s), Hitting (escape and attention, dangerous), Mouthing (sensory). */
function withMap(data: CaseData, approve = true): CaseData {
  let next = data;
  const add = (input: Record<string, unknown>) => {
    next = addMapItem(next, "behaviors", "items", input, null, T1).data;
  };
  add({ name: claim("Non-compliant behavior"), definition: claim("Any instance in which Tomás does not begin a task within 5 seconds of an instruction and instead says no or walks away."), function: fn(["escape"]), antecedents: [claim("When his mother set out the math worksheet")] });
  add({ name: claim("Hitting"), definition: claim("Any instance in which Tomás strikes another person with an open hand."), function: fn(["escape"], ["attention"]), risks: [claim("Hits his younger sister.")], antecedents: [claim("When asked to stop playing on the tablet")] });
  add({ name: claim("Mouthing"), definition: claim("Any instance in which Tomás puts a non-food object past his lips."), function: fn(["sensory"]), antecedents: [claim("During long car rides")] });
  if (!approve) return next;
  const version = caseMapView(next).parts.behaviors.currentVersion!;
  return approveMapPart(next, "behaviors", version, T1)!;
}

type Answer = Record<string, unknown>;
const ref = (id: string, quote: string) => ({ kind: "source", id, quote });
const quoted = (value: string, refs: unknown[] = []) => ({ value, refs, origin: "extracted" });
const none = () => quoted("");
const param = (label: string, role: string, value: string, unit: string) => ({ label, role, value, unit });

function interventionsAnswer(overrides: Answer = {}): Answer {
  return {
    strategies: [
      { key: "new-1", name: "First/Then", kind: "antecedent", functions: ["escape"], parameters: [param("Wait before prompting", "prompt-delay", "5", "s")], tracesTo: [{ behavior: "beh-1", antecedent: "his mother set out the math worksheet" }] },
      { key: "new-2", name: "Redirection to an alternative response", kind: "consequence", functions: [], parameters: [], tracesTo: [] },
      { key: "new-3", name: "Scheduled attention", kind: "antecedent", functions: ["attention"], parameters: [param("Interval", "interval", "5", "min")], tracesTo: [{ behavior: "beh-2", antecedent: "asked to stop playing on the tablet" }] },
      { key: "new-4", name: "Environmental manipulation", kind: "antecedent", functions: ["sensory"], parameters: [], tracesTo: [{ behavior: "beh-3", antecedent: "During long car rides" }] },
    ],
    management: [
      { key: "new-5", function: "escape", kind: "positive", unit: "", text: "When Tomás asks for a break, the RBT gives it at once with praise.", strategyKeys: [], safetyFirst: false },
      { key: "new-6", function: "escape", kind: "maladaptive", unit: "beh-1", text: "The RBT redirects Tomás to ask for a break with the least intrusive prompt.", strategyKeys: ["new-2"], safetyFirst: false },
      { key: "new-7", function: "escape", kind: "maladaptive", unit: "beh-2", text: "The RBT first creates space and protects the people nearby, then redirects.", strategyKeys: ["new-2"], safetyFirst: true },
      { key: "new-21", function: "attention", kind: "positive", unit: "", text: "When Tomás taps his mother's arm, she turns to him at once.", strategyKeys: [], safetyFirst: false },
      { key: "new-22", function: "attention", kind: "maladaptive", unit: "beh-2", text: "The RBT first protects his sister, then prompts a tap on the arm.", strategyKeys: ["new-2"], safetyFirst: true },
      { key: "new-23", function: "sensory", kind: "positive", unit: "", text: "During rides, a preferred chewy snack is in reach.", strategyKeys: [], safetyFirst: false },
      { key: "new-24", function: "sensory", kind: "maladaptive", unit: "beh-3", text: "The RBT offers the snack in place of the object.", strategyKeys: [], safetyFirst: false },
    ],
    replacements: [
      { key: "new-8", function: "escape", outcome: "break", title: "Requesting a break" },
      { key: "new-9", function: "attention", outcome: "attention", title: "Requesting attention" },
      { key: "new-10", function: "sensory", outcome: "competing-activity", title: "Chewing a preferred snack during rides" },
    ],
    ...overrides,
  };
}

function programsAnswer(ids: { obs: string; interview: string }, stubId: string, overrides: Answer = {}): Answer {
  const program = (key: string, kind: string, title: string, extra: Answer = {}) => ({
    key,
    kind,
    title,
    function: kind === "replacement" ? "escape" : "none",
    outcome: kind === "replacement" ? "break" : "none",
    area: "communication",
    answers: [quoted("He cannot tell his address yet.", [ref(ids.interview, "he cannot tell his address yet")])],
    definition: "When asked, Tomás says his address.",
    procedure: ["Set up the opportunity.", "Ask.", "Wait 5 seconds.", "Prompt with the least intrusive prompt.", "Record each trial."],
    targets: [],
    measure: "percent-opportunities",
    parameters: [],
    baseline: { sessions: [], caregiverReport: none(), caregiverPercent: "" },
    mastery: "general",
    ...extra,
  });
  return {
    programs: [
      program(stubId, "replacement", "Requesting a break"),
      program("new-1", "skill", "Saying his address", {
        mastery: "safety",
        baseline: {
          sessions: [
            { date: quoted("11/10/2026", [ref(ids.obs, "Session 1, 11/10/2026: asked to say his address")]), correct: quoted("1", [ref(ids.obs, "Tomás answered 1 of 10 trials correctly")]), opportunities: quoted("10", [ref(ids.obs, "Tomás answered 1 of 10 trials correctly")]) },
            { date: quoted("11/12/2026", [ref(ids.obs, "Session 2, 11/12/2026: address")]), correct: quoted("2", [ref(ids.obs, "address, 2 of 10 trials correct")]), opportunities: quoted("10", [ref(ids.obs, "address, 2 of 10 trials correct")]) },
          ],
          caregiverReport: none(),
          caregiverPercent: "",
        },
      }),
    ],
    procedures: [{ key: "new-2", name: "Discrete trial teaching", parameters: [param("Trials per session", "count", "10", "count")] }],
    caregiverGoals: [
      { key: "new-3", kind: "interventions", title: "Carrying out the interventions", procedure: "The caregivers carry out the plan's strategies.", baselinePercent: "10", evidence: quoted("She already uses a first-then board", [ref(ids.interview, "She already uses a first-then board at home")]) },
    ],
    shortfall: "The sources support only two programs.",
    ...overrides,
  };
}

const glossaryAnswer = (strategyIds: string[]): Answer => ({ entries: strategyIds.map((id) => ({ strategy: id, definition: "A procedure.", implementation: "For Tomás, it is done this way." })) });
const reviewAnswer = (overrides: Answer = {}): Answer => ({ clashes: [], notEquivalent: [], aversive: [], safetyMissing: [], ...overrides });

type Turn = { answer?: unknown; error?: Error; before?: () => Promise<void> };
interface Script {
  interventions?: Turn[];
  programs?: Turn[] | ((plan: PlanView) => Turn[]);
  glossary?: Turn[] | ((plan: PlanView) => Turn[]);
  change?: Turn[];
  review?: Turn[];
  abc?: Turn[];
}

/** A fake provider: answers each request from the script by what its task asks, and records what it was sent. */
function scripted(script: Script, read: () => Promise<PlanView>) {
  const sent: GenerateOptions[] = [];
  const queues: Record<string, Turn[] | undefined> = {};
  const counts: Record<string, number> = {};
  const provider: Provider = {
    id: "anthropic",
    async listModels() {
      return [];
    },
    async prewarm() {
      return { uncachedInputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: null };
    },
    async *generate(options): AsyncIterable<GenerateEvent> {
      sent.push(options);
      const task = options.prompt.task;
      const which = task.includes("Review request:") ? "review" : task.includes("ABC request:") ? "abc" : task.includes("Change request") || task.includes("Correct request") || task.includes("Complete request") ? "change" : task.includes("Plan request: interventions") ? "interventions" : task.includes("Plan request: programs") ? "programs" : "glossary";
      // A list is taken turn by turn; a function is read again on each turn, from the plan as saved then.
      const entry = script[which as keyof Script];
      const count = (counts[which] = (counts[which] ?? 0) + 1);
      if (typeof entry !== "function" && queues[which] === undefined) queues[which] = [...(entry ?? [])];
      const turn = typeof entry === "function" ? entry(await read())[count - 1] : queues[which]!.shift();
      if (!turn) throw new ProviderError("internal_error", "no scripted turn for " + which);
      if (turn.before) await turn.before();
      if (turn.error) throw turn.error;
      const text = typeof turn.answer === "string" ? turn.answer : JSON.stringify(turn.answer);
      for (const piece of text.match(/.{1,300}/gsu) ?? []) yield { type: "text", delta: piece };
      yield { type: "done", complete: true, stopReason: "end_turn", servedModel: options.model, usage: { uncachedInputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 50, reasoningTokens: null }, attempts: null };
    },
  };
  return { provider, sent };
}

async function setup(script: Script | ((ids: { obs: string; interview: string }) => Script), options: { approve?: boolean; instructions?: string } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-plan-ai-test-"));
  folders.push(folder);
  let n = 0;
  const cases = new CaseLibrary({ location: async () => ({ folder, isDefault: false }), newId: () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"), log: () => undefined });
  const created = await cases.create({ label: "Invented plan case" });
  assert.ok(created.outcome === "created");
  const caseId = created.case.id;
  const obs = await cases.addTextSource(caseId, { type: "direct-observation", text: OBSERVATIONS });
  const interview = await cases.addTextSource(caseId, { type: "parent-interview", text: INTERVIEW });
  assert.ok(obs.outcome === "saved" && interview.outcome === "saved");
  await cases.changeCase(caseId, (data) => ({ save: withMap(data, options.approve ?? true), value: null }));
  const ids = { obs: obs.sourceId, interview: interview.sourceId };
  const read = async () => {
    const result = await cases.changeCase(caseId, () => ({ save: null, value: null }));
    assert.ok(result.kind === "unchanged" || result.kind === "saved");
    return planView(result.data);
  };
  const model = scripted(typeof script === "function" ? script(ids) : script, read);
  const service = new CaseMapService({
    cases,
    instructions: { plan: async () => ({ text: options.instructions ?? "", hbiIntro: null }), saveHbiIntro: async () => true },
    ai: {
      instructions: { get: async () => "" },
      rulesDir: path.join(process.cwd(), "rules"),
      provider: () => model.provider,
      credential: async () => ({ kind: "api-key", apiKey: "test-key-not-real" }),
      chosenModel: async () => null,
      rememberProvider: async () => undefined,
      log: () => undefined,
    },
  });
  const caseFile = path.join(folder, "Invented plan case", CASE_FILE_NAME);
  return { cases, caseId, service, ids, model, read, caseFile };
}

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;
async function drain(ready: Awaited<ReturnType<CaseMapService["preparePlanDraft"]>>): Promise<RunEvent[]> {
  assert.ok(ready.outcome === "ready", "not ready: " + ready.outcome);
  const events: RunEvent[] = [];
  for await (const event of ready.run(new AbortController().signal)) events.push(event);
  return events;
}

/** The same answer on every turn, read from the plan as saved then. */
const every = (answer: (plan: PlanView) => unknown) => (plan: PlanView): Turn[] => Array.from({ length: 9 }, () => ({ answer: answer(plan) }));

/** The programs answer for the plan as saved: every stub filled under its id (the escape one as programsAnswer writes it). */
function programsFor(ids: { obs: string; interview: string }, plan: PlanView, overrides: Answer = {}): Answer {
  const stubs = plan.parts.programs.items.filter((item) => item.kind === "replacement" && item.definition === null && item.decision !== "rejected");
  const escape = stubs.find((item) => item.function === "escape") ?? plan.parts.programs.items.find((item) => item.function === "escape")!;
  const answer = programsAnswer(ids, escape.id, overrides) as { programs: Answer[] } & Answer;
  const others = stubs.filter((item) => item.id !== escape.id).map((item) => ({ ...answer.programs[0], key: item.id, title: item.title?.value ?? "Replacement", function: item.function, outcome: item.outcome }));
  return { ...answer, programs: [answer.programs[0], ...others, ...answer.programs.slice(1)] };
}

const full = (ids: { obs: string; interview: string }): Script => ({
  interventions: [{ answer: interventionsAnswer() }],
  programs: every((plan) => programsFor(ids, plan)),
  glossary: every((plan) => glossaryAnswer(plan.parts.strategies.items.map((item) => item.id))),
  review: [{ answer: reviewAnswer() }],
});

/* The schemas (D8): strict on both providers, no union at all */

test("each plan schema is strict on both providers and holds no union (Claude takes at most 16)", () => {
  const walk = (schema: unknown, at: string) => {
    if (typeof schema !== "object" || schema === null) return;
    const node = schema as Record<string, unknown>;
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, at + " is closed");
      assert.deepEqual([...(node.required as string[])].sort(), Object.keys(node.properties as object).sort(), at + ": every property required");
    }
    for (const key of ["minLength", "maxLength", "minItems", "maxItems", "minimum", "maximum", "pattern"]) assert.equal(key in node, false, at + " has no " + key);
    for (const [key, value] of Object.entries(node)) walk(value, at + "." + key);
  };
  for (const kind of PLAN_REQUEST_KINDS) {
    walk(planAnswerSchema(kind), kind);
    assert.equal(countUnions(planAnswerSchema(kind)), 0, kind);
  }
  walk(planReviewSchema(), "review");
  assert.equal(countUnions(planReviewSchema()), 0);
  assert.equal(countUnions({ anyOf: [{ type: "string" }, { type: "null" }], items: { type: ["string", "null"] } }), 2, "the counter counts");
});

test("an answer reads in plain JSON too, in a code fence; a value outside a closed list does not read", () => {
  const fenced = "Here it is:\n" + "```json\n" + JSON.stringify(interventionsAnswer()) + "\n```";
  assert.ok(parsePlanAnswer("plan-interventions", fenced).ok);
  const bad = parsePlanAnswer("plan-interventions", JSON.stringify(interventionsAnswer({ replacements: [{ key: "new-8", function: "escape", outcome: "toy", title: "x" }] })));
  assert.equal(bad.ok, false);
  assert.equal(parsePlanAnswer("plan-glossary", "not json").ok, false);
});

/* The code checks and the one repair (D8) */

function checkContext(): PlanCheckContext {
  let data = withMap({ caseMap: undefined } as unknown as CaseData);
  data = data as CaseData;
  const map = caseMapView(data);
  const blocks = functionBlocks(planMapInputOf(map));
  return {
    sources: [
      { id: "o", text: OBSERVATIONS },
      { id: "i", text: INTERVIEW },
      { id: "pdf", text: null },
    ],
    sections: [],
    notes: "",
    blocks,
    behaviors: new Map(
      (map.parts.behaviors.items as unknown as Array<{ id: string; name: { value: string }; antecedents: Array<{ value: string }> }>).map((behavior) => [behavior.id, { name: behavior.name.value, antecedents: behavior.antecedents.map((item) => item.value) }]),
    ),
    strategyIds: new Set(["stg-1"]),
    stubIds: new Set(),
    complete: null,
  };
}

test("the checks: a unit no block has, a strategy named nowhere, two entries for one unit; an antecedent the map does not hold is a soft check only", () => {
  const answer = interventionsAnswer({
    strategies: [{ key: "new-1", name: "First/Then", kind: "antecedent", functions: ["escape"], parameters: [], tracesTo: [{ behavior: "beh-1", antecedent: "when the bus is late" }] }],
    management: [
      { key: "new-5", function: "escape", kind: "maladaptive", unit: "beh-9", text: "x", strategyKeys: [], safetyFirst: false },
      { key: "new-6", function: "escape", kind: "maladaptive", unit: "beh-1", text: "x", strategyKeys: ["new-77"], safetyFirst: false },
      { key: "new-7", function: "escape", kind: "maladaptive", unit: "beh-1", text: "x", strategyKeys: ["stg-1"], safetyFirst: false },
    ],
  });
  const parsed = parsePlanAnswer("plan-interventions", JSON.stringify(answer));
  assert.ok(parsed.ok);
  const checks = checkPlanAnswer("plan-interventions", parsed.answer, checkContext());
  assert.equal(checks.whole, false);
  assert.deepEqual(
    checks.failed.map((item) => item.list + ":" + item.key + ":" + [...item.fields].join(",")),
    ["management:new-5:unit", "management:new-6:strategyKeys", "management:new-7:unit"],
  );
  assert.equal(checks.causes["quote-not-found"], undefined, "the trace is kept and marked for her, never repaired (nit 14)");
});

test("the checks: a quote not word for word, a count not in its quote, a PDF's quote not checked, a goal above 0% with no evidence, and the Implementation label", () => {
  const ids = { obs: "o", interview: "i" };
  const answer = programsAnswer(ids, "prg-1", {
    caregiverGoals: [{ key: "new-3", kind: "interventions", title: "Goal", procedure: "Text.", baselinePercent: "20", evidence: none() }],
  }) as { programs: Array<Record<string, unknown>> } & Answer;
  answer.programs[1].answers = [quoted("He knows no address.", [ref("i", "he knows no address at all")]), quoted("Low Vineland-3 score", [ref("pdf", "Personal information 3")])];
  (answer.programs[1].baseline as { sessions: Array<Record<string, unknown>> }).sessions[0].correct = quoted("3", [ref("o", "Tomás answered 1 of 10 trials correctly")]);
  const parsed = parsePlanAnswer("plan-programs", JSON.stringify(answer));
  assert.ok(parsed.ok);
  const checks = checkPlanAnswer("plan-programs", parsed.answer, checkContext());
  assert.deepEqual(checks.failed.map((item) => item.key + ":" + [...item.fields].join(",")), ["new-1:answers,baseline", "new-3:evidence"]);
  assert.equal(checks.causes["number-not-quoted"], 1);
  const pdfRef = (parsed.answer as { programs: Array<{ answers: Array<{ refs: unknown[] }> }> }).programs[1].answers[1].refs[0];
  assert.equal(checks.quotes.get(pdfRef as never), "not-checked");
  const glossary = parsePlanAnswer("plan-glossary", JSON.stringify({ entries: [{ strategy: "stg-1", definition: "A procedure.", implementation: "Implementation: the RBT does it." }, { strategy: "stg-9", definition: "x", implementation: "y" }] }));
  assert.ok(glossary.ok);
  const glossaryChecks = checkPlanAnswer("plan-glossary", glossary.answer, checkContext());
  assert.deepEqual(Object.keys(glossaryChecks.causes).sort(), ["unknown-link"], "the Implementation label is the plan's soft check, not a repair (nit 14)");
});

test("the ABC checks (T6): a behavior the map has, each part quoted word for word, keys unique; a part with no quote fails", () => {
  const answer = {
    examples: [
      { key: "new-1", behavior: "beh-1", antecedent: quoted("He was asked to say his address.", [ref("o", "asked to say his address")]), response: quoted("He answered.", [ref("o", "Tomás answered 1 of 10 trials correctly")]), consequence: quoted("Trials went on.", [ref("o", "2 of 10 trials correct")]) },
      { key: "new-2", behavior: "beh-404", antecedent: quoted("A.", [ref("o", "asked to say his address")]), response: quoted("B.", [ref("o", "asked to say his address")]), consequence: quoted("C.", [ref("o", "asked to say his address")]) },
      { key: "new-3", behavior: "beh-1", antecedent: quoted("Invented.", [ref("o", "words that are not there")]), response: quoted("B.", []), consequence: quoted("C.", [ref("o", "asked to say his address")]) },
    ],
    missing: [],
  };
  const parsed = parsePlanAnswer("plan-abc", JSON.stringify(answer));
  assert.ok(parsed.ok);
  const checks = checkPlanAnswer("plan-abc", parsed.answer, checkContext());
  assert.deepEqual(checks.failed.map((item) => item.key + ":" + [...item.fields].sort().join(",")), ["new-2:behavior", "new-3:antecedent,response"]);
});

test("ABC examples (T6): their own request only, no review; saved as proposed items of the approved behaviors, each part with its quote", async () => {
  const { service, caseId, model, read } = await setup((ids) => ({
    abc: [{ answer: { examples: [{ key: "new-1", behavior: "beh-1", antecedent: quoted("He was asked to say his address.", [ref(ids.obs, "asked to say his address")]), response: quoted("He answered 1 of 10 trials correctly.", [ref(ids.obs, "Tomás answered 1 of 10 trials correctly")]), consequence: quoted("The trials went on.", [ref(ids.obs, "2 of 10 trials correct")]) }], missing: ["beh-2"] } }],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "abc"));
  assert.equal(model.sent.length, 1, "one request, no review");
  assert.match(model.sent[0].prompt.task, /# Proposing the ABC examples/);
  assert.doesNotMatch(model.sent[0].prompt.task, /# Proposing the plan/);
  const plan = await read();
  const examples = plan.parts.abcExamples.items;
  assert.equal(examples.length, 1);
  assert.equal(examples[0].decision, "proposed");
  assert.equal(examples[0].behaviorId, "beh-1");
  assert.equal(examples[0].response?.value, "He answered 1 of 10 trials correctly.");
  assert.ok((examples[0].antecedent?.refs ?? []).some((r) => r.quote === "asked to say his address"));
  assert.equal(plan.parts.strategies.items.length, 0, "nothing else of the plan is proposed");
});

test("the repair quotes only the values that failed, under their keys, and merges back field by field; a key used twice asks for the whole answer", () => {
  const base = interventionsAnswer() as { management: Answer[] } & Answer;
  const raw = { ...base, management: base.management.map((entry) => (entry.key === "new-6" ? { ...entry, strategyKeys: ["new-77"] } : entry)) };
  const parsed = parsePlanAnswer("plan-interventions", JSON.stringify(raw));
  assert.ok(parsed.ok);
  const checks = checkPlanAnswer("plan-interventions", parsed.answer, checkContext());
  const input = planRepairInput("plan-interventions", parsed.raw, checks);
  assert.equal(input.scope, "values");
  // Entry new-6's strategy keys only; none of the other items, none of its other fields.
  assert.deepEqual(input.previousAnswer, { strategies: [], management: [{ key: "new-6", strategyKeys: ["new-77"] }], replacements: [] });
  assert.equal(input.values, 1);
  const fix = parsePlanAnswer("plan-interventions", JSON.stringify({ strategies: [], management: [{ key: "new-6", function: "escape", kind: "maladaptive", unit: "", text: "", strategyKeys: ["new-2"], safetyFirst: false }], replacements: [] }));
  assert.ok(fix.ok);
  const merged = mergePlanRepair("plan-interventions", parsed.answer, fix.answer, checks) as { management: Array<{ key: string; text: string; unit: string; strategyKeys: string[] }> };
  const entry = merged.management.find((candidate) => candidate.key === "new-6")!;
  assert.equal(entry.text, "The RBT redirects Tomás to ask for a break with the least intrusive prompt.", "a field that did not fail is kept");
  assert.equal(entry.unit, "beh-1");
  assert.deepEqual(entry.strategyKeys, ["new-2"]);
  assert.equal(merged.management.length, 7, "the other items stay");
  assert.equal(checkPlanAnswer("plan-interventions", merged as never, checkContext()).problems.length, 0);
  const twice = parsePlanAnswer("plan-interventions", JSON.stringify(interventionsAnswer({ replacements: [{ key: "new-1", function: "escape", outcome: "break", title: "Requesting a break" }] })));
  assert.ok(twice.ok);
  const wholeChecks = checkPlanAnswer("plan-interventions", twice.answer, checkContext());
  assert.equal(wholeChecks.whole, true);
  assert.equal(planRepairInput("plan-interventions", twice.raw, wholeChecks).scope, "whole");
});

/** Correct on one item (item 157, PR 3): her words, every field the AI wrote, confirmed when she had accepted it as it was. */
const correctItem = (part: string, itemId: string, correction: string, fields: string[] = []) => ({ part: part as never, itemId, view: null, fields, action: "correct" as const, correction, acceptedConfirmed: true });

/* What each request sends (D16, D17, D26) */

test("a plan request: the sections' cached prefix, the plan's three rules files in its task only, the map with its approvals, the blocks, the BCBA's instructions, and the target only for programs", async () => {
  const base = { sources: [{ id: "s1", title: "Notes", kind: "text" as const, text: "x" }], herSections: [], caseMap: '{"behaviors":{"approved":true}}', blocks: "[]", planSoFar: null, doNotPropose: '[{"part":"strategies","id":"stg-9","name":"Planned ignoring"}]', instructions: "Wait 7 seconds before prompting.", notes: "Note of today.", target: '{"programs":30}', focus: null, format: "json-schema" as const, repair: null };
  const section = await buildSectionPrompt({ section: "medical-necessity", request: { kind: "draft" }, sources: base.sources, herSections: [], instructions: null, notes: null });
  for (const kind of PLAN_REQUEST_KINDS) {
    const { prompt, rulesVersions } = await buildPlanPrompt({ kind, ...base });
    assert.equal(prompt.system, section.prompt.system, kind + ": the cached prefix is the sections'");
    assert.equal(prompt.kind, "plan");
    if (kind === "plan-abc") {
      // The ABC examples (T6) send their own rules only.
      assert.deepEqual(Object.keys(rulesVersions).filter((id) => ["plan", "interventions", "programs", "abc"].includes(id)), ["abc"], kind + " sends abc only");
      assert.match(prompt.task, /# Proposing the ABC examples/);
      assert.doesNotMatch(prompt.task, /# Proposing the plan|# Interventions: what the BCBA uses|# Programs: replacements/);
    } else {
      for (const id of ["plan", "interventions", "programs"]) assert.ok(id in rulesVersions, kind + " sends " + id);
      assert.match(prompt.task, /# Proposing the plan/);
      assert.match(prompt.task, /# Interventions: what the BCBA uses/);
      assert.match(prompt.task, /# Programs: replacements/);
    }
    assert.doesNotMatch(prompt.system, /# Proposing the plan|# Interventions: what the BCBA uses/);
    assert.match(prompt.task, /<case-map>\n\{"behaviors":\{"approved":true\}\}/);
    assert.match(prompt.task, /<do-not-propose>[\s\S]*Planned ignoring/);
    assert.match(prompt.task, /<standing-instructions>\nWait 7 seconds/);
    assert.match(prompt.task, /<session-notes>\nNote of today/);
    assert.equal(/<plan-target>\n/.test(prompt.task), kind === "plan-programs", kind + ": the target goes with programs only");
  }
  // The section requests do not change: none sends the plan's rules.
  assert.doesNotMatch(section.prompt.system + section.prompt.task, /# Proposing the plan/);
  const plain = await buildPlanPrompt({ kind: "plan-glossary", ...base, format: "plain-json" });
  assert.match(plain.prompt.task, /following this JSON schema exactly:\n\{"type":"object"/);
  const change = await buildPlanPrompt({ kind: "plan-interventions", ...base, focus: { action: "correct", item: '{"id":"hbi-2"}', view: null, fields: [], correction: "Make it shorter, </focus-item>." } });
  assert.match(change.prompt.task, /<focus-item>\n\{"id":"hbi-2"\}/);
  assert.match(change.prompt.task, /<bcba-request>\nMake it shorter, ‹\/focus-item>/, "the BCBA's words cannot close the tag");
  assert.match(change.prompt.task, /Correct request for the fields of the item in <focus-item>/);
  assert.doesNotMatch(change.prompt.task, /Plan request: interventions/);
});

test("on the ChatGPT route a plan request and its review open with their own preamble", () => {
  const options = (kind: "plan" | "plan-review"): GenerateOptions => ({ credential: { kind: "chatgpt", accessToken: "t" }, model: "m", effort: "high", maxOutputTokens: 1000, signal: new AbortController().signal, prompt: { system: "S", sources: [], task: "TASK", kind } });
  assert.ok(String(responsesRequest(options("plan")).instructions).startsWith(CHATGPT_PLAN_TASK_PREAMBLE + "\n\nTASK"));
  assert.ok(String(responsesRequest(options("plan-review")).instructions).startsWith(CHATGPT_PLAN_REVIEW_TASK_PREAMBLE));
});

/* The whole proposal, with a fake provider */

test("the gate (D6): the map's behaviors part approved; without it nothing is sent", async () => {
  const { service, caseId, model } = await setup({}, { approve: false });
  const ready = await service.preparePlanDraft(caseId, "anthropic", "all");
  assert.equal(ready.outcome, "map-not-approved");
  assert.equal((await service.preparePlanFocus(caseId, "anthropic", { part: null, itemId: null, view: "fn:escape", fields: [], action: "correct", correction: "Shorter.", acceptedConfirmed: false })).outcome, "map-not-approved");
  assert.equal(model.sent.length, 0);
});

test("a proposal: three requests in order, each saved as AI versions of proposed items as it passes, items shown as they arrive, then the review", async () => {
  const { service, caseId, model, read, ids } = await setup((found) => ({ ...full(found), review: [{ answer: reviewAnswer({ clashes: [{ behavior: "beh-1", items: ["stg-1", "stg-99"], why: "Prompts at once." }], aversive: [{ item: "stg-404", procedure: "x", why: "y" }] }) }] }), { instructions: "Her parameters: wait 5 seconds." });
  const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  assert.deepEqual(model.sent.map((options) => /Plan request: (\w+)/.exec(options.prompt.task)?.[1] ?? "review"), ["interventions", "programs", "glossary", "review"]);
  assert.deepEqual(events.filter((event) => event.type === "plan-saved").map((event) => (event as { step: string }).step), ["plan-interventions", "plan-programs", "plan-glossary"]);
  assert.ok(events.filter((event) => event.type === "plan-preview").length >= 10, "items shown as they arrive");
  assert.ok(events.some((event) => event.type === "plan-preview" && event.title === "Requesting a break"));
  const plan = await read();
  for (const part of ["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const) {
    assert.ok(plan.parts[part].items.length > 0, part);
    for (const item of plan.parts[part].items) {
      assert.equal(item.decision, "proposed", part + " " + item.id);
      assert.equal(item.by, "ai");
    }
    assert.equal(plan.parts[part].versions[0].kind, "ai");
  }
  // The management entry's behaviors come from the block's unit (D7); its strategies by id.
  const entries = plan.parts.interventions.items;
  assert.deepEqual(entries.find((entry) => entry.safetyFirst)!.behaviorIds, ["beh-2"]);
  const redirection = plan.parts.strategies.items.find((item) => item.name?.value === "Redirection to an alternative response")!;
  assert.deepEqual(entries.find((entry) => entry.behaviorIds[0] === "beh-1")!.strategyIds, [redirection.id]);
  // The trace carries the map's own antecedent with its refs.
  assert.equal(plan.parts.strategies.items[0].tracesTo[0].antecedent?.value, "When his mother set out the math worksheet");
  // The escape stub filled in place by the programs request; the attention and sensory stubs stay.
  const replacements = plan.parts.programs.items.filter((item) => item.kind === "replacement");
  assert.equal(replacements.length, 3);
  assert.equal(replacements.find((item) => item.function === "escape")!.definition?.value, "When asked, Tomás says his address.");
  // The baseline counts are stored as quoted; the app computes the percent (D11), the mastery from the category (D12).
  const skill = plan.parts.programs.items.find((item) => item.kind === "skill")!;
  assert.equal(skill.baseline.sessions[0].correct?.refs[0] && (skill.baseline.sessions[0].correct.refs[0] as { checked?: string }).checked, "found");
  assert.equal(skill.mastery.category, "safety");
  assert.equal(skill.mastery.override, null);
  assert.ok(plan.parts.strategies.items.some((item) => item.kind === "teaching" && item.name?.value === "Discrete trial teaching"));
  const goal = plan.parts.caregiverGoals.items[0];
  assert.equal(goal.baselinePercent?.value, "10");
  assert.match(goal.baselinePercent?.check ?? "", /check the baseline/);
  assert.equal(plan.shortfall, "The sources support only two programs.");
  // One glossary entry per strategy, each with the fingerprint of what it was written from.
  assert.equal(plan.parts.glossary.items.length, plan.parts.strategies.items.length);
  assert.ok(plan.parts.glossary.items.every((entry) => typeof entry.writtenFrom === "string" && entry.writtenFrom.length === 8));
  // The BCBA's plan standing instructions travel with every plan request (D17).
  for (const options of model.sent.slice(0, 3)) assert.match(options.prompt.task, /<standing-instructions>\nHer parameters: wait 5 seconds/);
  // The programs request sees the stubs and strategies the interventions request saved.
  assert.match(model.sent[1].prompt.task, /<plan-so-far>[\s\S]*Requesting a break/);
  // The review: its own rules as the system, no sources; a finding naming an id it was not sent is left out.
  const review = model.sent[3];
  assert.equal(review.prompt.sources.length, 0);
  assert.match(review.prompt.system, /# Reviewing the plan before QA/);
  // Item 179: the writing rules follow its own; not the plan rules.
  assert.ok(review.prompt.system.startsWith("# Reviewing the plan before QA"));
  assert.match(review.prompt.system, /Long dashes/, "the style guide is sent");
  assert.doesNotMatch(review.prompt.system, /# Proposing the plan/);
  assert.equal(review.prompt.kind, "plan-review");
  assert.ok(plan.review);
  assert.equal(plan.review.status, "done");
  assert.deepEqual(plan.review.findings, [{ kind: "clash", behaviorId: "beh-1", itemIds: ["stg-1"], why: "Prompts at once." }]);
  void ids;
});

test("a value that fails gets one repair about those values only; the merged answer is saved", async () => {
  const { service, caseId, model, read } = await setup((found) => ({
    ...full(found),
    interventions: [
      { answer: interventionsAnswer({ management: (interventionsAnswer().management as Answer[]).map((entry) => (entry.key === "new-6" ? { ...entry, strategyKeys: ["new-77"] } : entry)) }) },
      { answer: { strategies: [], management: [{ key: "new-6", function: "escape", kind: "maladaptive", unit: "", text: "", strategyKeys: ["new-2"], safetyFirst: false }], replacements: [] } },
    ],
  }));
  const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  assert.equal(model.sent.filter((options) => /Plan request: interventions/.test(options.prompt.task)).length, 2);
  const repair = model.sent[1].prompt.task;
  assert.match(repair, /<previous-answer>\n\{"strategies":\[\],"management":\[\{"key":"new-6","strategyKeys":\["new-77"\]\}\]/);
  assert.doesNotMatch(repair.slice(repair.indexOf("<previous-answer>")), /Requesting a break/);
  assert.ok(events.some((event) => event.type === "plan-progress" && event.phase === "repairing" && event.values === 1));
  const plan = await read();
  const redirection = plan.parts.strategies.items.find((item) => item.name?.value === "Redirection to an alternative response")!;
  const entry = plan.parts.interventions.items.find((item) => item.function === "escape" && item.behaviorIds[0] === "beh-1")!;
  assert.deepEqual(entry.strategyIds, [redirection.id]);
  assert.equal(entry.text?.value, "The RBT redirects Tomás to ask for a break with the least intrusive prompt.");
});

test("a programs request that fails keeps the blocks saved; 'Proponer los programas' runs it and what follows", async () => {
  const { service, caseId, model, read, ids } = await setup((found) => ({
    ...full(found),
    // The first programs request fails; the second, "Proponer los programas", answers.
    programs: (plan) => [{ error: new ProviderError("connection_failed", "The connection dropped.") }, { answer: programsFor(found, plan) }],
  }));
  void ids;
  const first = await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  assert.ok(first.some((event) => event.type === "error" && event.code === "connection_failed"));
  assert.ok((await read()).parts.interventions.items.length > 0, "the blocks stay");
  model.sent.length = 0;
  const again = await drain(await service.preparePlanDraft(caseId, "anthropic", "programs"));
  assert.deepEqual(model.sent.map((options) => /Plan request: (\w+)/.exec(options.prompt.task)?.[1] ?? "review"), ["programs", "glossary", "review"]);
  assert.ok(again.some((event) => event.type === "plan-saved" && event.step === "plan-programs"));
  const plan = await read();
  assert.equal(plan.parts.programs.items.filter((item) => item.kind === "replacement").length, 3, "the stubs kept and filled");
  assert.ok(plan.parts.programs.items.every((item) => item.definition !== null));
});

test("an update keeps what she accepted and rejected, sends her rejections as 'do not propose again', replaces the AI's undecided items, and leaves out a rejected item proposed again (D4)", async () => {
  const { service, caseId, cases, model, read } = await setup((found) => ({
    interventions: [{ answer: interventionsAnswer() }, { answer: interventionsAnswer({ strategies: [...(interventionsAnswer().strategies as Answer[]), { key: "new-11", name: "Planned ignoring", kind: "consequence", functions: [], parameters: [], tracesTo: [] }] }) }],
    programs: every((plan) => programsFor(found, plan)),
    glossary: [{ answer: { entries: [] } }, { answer: { entries: [] } }],
    review: [{ answer: reviewAnswer() }, { answer: reviewAnswer() }],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let plan = await read();
  const firstThen = plan.parts.strategies.items.find((item) => item.name?.value === "First/Then")!;
  const env = plan.parts.strategies.items.find((item) => item.name?.value === "Environmental manipulation")!;
  // She accepts First/Then, and adds and rejects "Planned ignoring".
  await cases.changeCase(caseId, (data, _folder, now) => {
    const next = addMapItem(data, "strategies", "items", { name: claim("Planned ignoring"), kind: "consequence" }, null, now);
    const result = decidePlanItems(next.data, [{ part: "strategies", itemId: firstThen.id, decision: "accepted" }, { part: "strategies", itemId: next.itemId, decision: "rejected" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  model.sent.length = 0;
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const task = model.sent[0].prompt.task;
  assert.match(task, /<do-not-propose>\n\[\{"part":"strategies","id":"stg-\d+","name":"Planned ignoring"\}\]/);
  assert.match(task, /<plan-so-far>[\s\S]*"First\/Then"[\s\S]*"status":"accepted"/);
  assert.doesNotMatch(task.slice(task.indexOf("<plan-so-far>"), task.indexOf("</plan-so-far>")), /Environmental manipulation/, "the AI's undecided items it replaces are not sent as the plan so far");
  plan = await read();
  const names = plan.parts.strategies.items.map((item) => item.name?.value);
  assert.equal(names.filter((name) => name === "First/Then").length, 1, "the BCBA's accepted strategy is that item, not a second one");
  assert.equal(plan.parts.strategies.items.find((item) => item.id === firstThen.id)!.decision, "accepted");
  assert.equal(names.filter((name) => name === "Planned ignoring").length, 1, "the rejected one stays, and is not proposed again");
  assert.equal(plan.parts.strategies.items.find((item) => item.name?.value === "Planned ignoring")!.decision, "rejected");
  assert.ok(!plan.parts.strategies.items.some((item) => item.id === env.id), "the AI's undecided item was replaced");
  assert.equal(plan.parts.strategies.versions.at(-1)!.kind, "update");
});

test("Correct on one item (item 157, PR 3): one small request with the whole plan as it stands; an item she accepted as it was comes back a proposal", async () => {
  const { service, caseId, model, read, cases } = await setup((found) => ({
    ...full(found),
    change: [{ answer: { strategies: [], management: [{ key: "hbi-2", function: "escape", kind: "maladaptive", unit: "beh-1", text: "Shorter: the RBT prompts a break request.", strategyKeys: [], safetyFirst: false }], replacements: [] } }],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let plan = await read();
  const entry = plan.parts.interventions.items.find((item) => item.function === "escape" && item.behaviorIds[0] === "beh-1")!;
  assert.equal(entry.id, "hbi-2");
  // She accepts it first: once she confirms, a Correct brings it back as a proposal (D3).
  await cases.changeCase(caseId, (data, _folder, now) => {
    const result = decidePlanItems(data, [{ part: "interventions", itemId: entry.id, decision: "accepted" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  const before = (await read()).parts.interventions;
  model.sent.length = 0;
  await assert.rejects(service.preparePlanFocus(caseId, "anthropic", { ...correctItem("interventions", entry.id, "Make it shorter."), acceptedConfirmed: false }), /confirm first/, "an item she accepted asks first");
  assert.equal(model.sent.length, 0);
  const events = await drain(await service.preparePlanFocus(caseId, "anthropic", correctItem("interventions", entry.id, "Make it shorter.")));
  assert.equal(model.sent.length, 1);
  const task = model.sent[0].prompt.task;
  assert.match(task, /<focus-item>\n\{"part":"interventions","id":"hbi-2"/);
  assert.match(task, /<bcba-request>\nMake it shorter\./);
  // The plan so far holds the block's own strategies, the other entries and the replacement it prompts; not the item itself (finding 5).
  const soFar = task.slice(task.indexOf("<plan-so-far>"), task.indexOf("</plan-so-far>"));
  for (const name of ["First/Then", "Redirection to an alternative response", "Requesting a break", "The RBT first creates space"]) assert.ok(soFar.includes(name), "the plan so far sends " + name);
  assert.ok(!soFar.includes('"id":"hbi-2"'), "the item goes in <focus-item> only");
  assert.ok(events.some((event) => event.type === "plan-saved" && event.step === "plan-change"));
  plan = await read();
  const changed = plan.parts.interventions.items.find((item) => item.id === entry.id)!;
  assert.equal(changed.text?.value, "Shorter: the RBT prompts a break request.", JSON.stringify(events.filter((event) => event.type !== "plan-preview")));
  assert.equal(changed.decision, "proposed");
  assert.deepEqual(changed.behaviorIds, ["beh-1"]);
  assert.equal(plan.parts.interventions.versions.length, before.versions.length + 1);
  assert.equal(plan.parts.interventions.items.length, before.items.length);
});

test("an edit she makes while a Correct runs wins: nothing is replaced, and she is told (finding 1)", async () => {
  let edit: () => Promise<void> = async () => undefined;
  const { service, caseId, read, cases } = await setup((found) => ({
    ...full(found),
    change: [
      { before: () => edit(), answer: { strategies: [], management: [{ key: "hbi-2", function: "escape", kind: "maladaptive", unit: "beh-1", text: "AI shorter.", strategyKeys: [], safetyFirst: false }], replacements: [] } },
      { before: () => edit(), answer: { strategies: [], management: [{ key: "hbi-2", function: "escape", kind: "maladaptive", unit: "beh-1", text: "AI shorter again.", strategyKeys: [], safetyFirst: false }], replacements: [] } },
    ],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  // While the request runs, she opens Editar on the same card and saves her own sentence.
  edit = async () => {
    await cases.changeCase(caseId, (data, _folder, now) => {
      const saved = saveMapItem(data, "interventions", "items", "hbi-2", { text: claim("Her own sentence.") }, null, now);
      assert.ok(saved && saved !== "item-not-found");
      return { save: saved.data, value: null };
    });
  };
  const events = await drain(await service.preparePlanFocus(caseId, "anthropic", correctItem("interventions", "hbi-2", "Make it shorter.")));
  assert.ok(events.some((event) => event.type === "error" && event.code === "item_changed"));
  assert.ok(!events.some((event) => event.type === "plan-saved"));
  let item = (await read()).parts.interventions.items.find((candidate) => candidate.id === "hbi-2")!;
  assert.equal(item.text?.value, "Her own sentence.");
  assert.equal(typeof item.editedAt, "string", "still corrected by her");
  // Her sentence leaves nothing of the AI's to correct in the item.
  await assert.rejects(service.preparePlanFocus(caseId, "anthropic", correctItem("interventions", "hbi-2", "Shorter.")), /not one the AI wrote/);
  // A decision made meanwhile wins too, on another entry of the AI's.
  const other = (await read()).parts.interventions.items.find((candidate) => candidate.by === "ai" && candidate.decision === "proposed" && candidate.function === "escape")!;
  edit = async () => {
    await cases.changeCase(caseId, (data, _folder, now) => {
      const result = decidePlanItems(data, [{ part: "interventions", itemId: other.id, decision: "rejected" }], {}, now);
      assert.ok(result && result !== "item-not-found");
      return { save: result.data, value: null };
    });
  };
  const again = await drain(await service.preparePlanFocus(caseId, "anthropic", correctItem("interventions", other.id, "Shorter.")));
  assert.ok(again.some((event) => event.type === "error" && event.code === "item_changed"));
  item = (await read()).parts.interventions.items.find((candidate) => candidate.id === other.id)!;
  assert.equal(item.decision, "rejected");
  assert.equal(item.text?.value, other.text?.value);
});

test("Correct on a block's AI result changes only what it returns, by id: filled programs keep their content, left-out entries stay, shared strategies keep their ids, hers is never written over (finding 2)", async () => {
  const blockAnswer = (plan: PlanView): Answer => {
    const positive = plan.parts.interventions.items.find((item) => item.function === "escape" && item.kind === "positive")!;
    void positive;
    return {
      strategies: [
        // A shared strategy under a new key: it is the plan's, by its name.
        { key: "new-1", name: "Redirection to an alternative response", kind: "consequence", functions: [], parameters: [param("Wait", "prompt-delay", "3", "s")], tracesTo: [] },
      ],
      management: [
        // The Positive under a new key: the AI's undecided Positive of the block, replaced in place.
        { key: "new-2", function: "escape", kind: "positive", unit: "", text: "A new Positive.", strategyKeys: ["new-1"], safetyFirst: false },
        // The BCBA's own entry, returned with new words: hers stays.
        { key: "hbi-2", function: "escape", kind: "maladaptive", unit: "beh-1", text: "The AI's rewrite of hers.", strategyKeys: [], safetyFirst: false },
      ],
      replacements: [
        // The filled escape program under a new key and a new title's case: it keeps its definition and steps.
        { key: "new-3", function: "escape", outcome: "break", title: "Requesting a break" },
        { key: "new-4", function: "escape", outcome: "help", title: "Requesting help" },
      ],
    };
  };
  const { service, caseId, read, cases } = await setup((found) => ({ ...full(found), change: (plan: PlanView) => [{ answer: blockAnswer(plan) }] }) as unknown as Script);
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  await cases.changeCase(caseId, (data, _folder, now) => {
    const saved = saveMapItem(data, "interventions", "items", "hbi-2", { text: claim("Her own entry.") }, null, now);
    assert.ok(saved && saved !== "item-not-found");
    return { save: saved.data, value: null };
  });
  const before = await read();
  const filled = before.parts.programs.items.find((item) => item.kind === "replacement" && item.function === "escape")!;
  assert.ok(filled.definition !== null && filled.procedure.length === 5);
  const positive = before.parts.interventions.items.find((item) => item.function === "escape" && item.kind === "positive")!;
  const unsafe = before.parts.interventions.items.find((item) => item.function === "escape" && item.behaviorIds[0] === "beh-2")!;
  const redirection = before.parts.strategies.items.find((item) => item.name?.value === "Redirection to an alternative response")!;
  const events = await drain(await service.preparePlanFocus(caseId, "anthropic", { part: null, itemId: null, view: "fn:escape", fields: [], action: "correct", correction: "Simpler.", acceptedConfirmed: false }));
  assert.ok(events.some((event) => event.type === "plan-saved" && event.step === "plan-change"));
  const plan = await read();
  // The Positive replaced in place, under its id.
  const nextPositive = plan.parts.interventions.items.find((item) => item.id === positive.id)!;
  assert.equal(nextPositive.text?.value, "A new Positive.");
  assert.deepEqual(nextPositive.strategyIds, [redirection.id], "the shared strategy named by its id");
  assert.equal(plan.parts.interventions.items.filter((item) => item.function === "escape" && item.kind === "positive").length, 1);
  // The entry the answer left out stays as it was; hers is not written over.
  assert.deepEqual(plan.parts.interventions.items.find((item) => item.id === unsafe.id), unsafe);
  assert.equal(plan.parts.interventions.items.find((item) => item.id === "hbi-2")!.text?.value, "Her own entry.");
  // One "Redirection", under its id, with the block's new parameter; the glossary still names it.
  const redirections = plan.parts.strategies.items.filter((item) => item.name?.value === "Redirection to an alternative response");
  assert.equal(redirections.length, 1);
  assert.equal(redirections[0].id, redirection.id);
  assert.equal(plan.parts.strategies.items.length, before.parts.strategies.items.length);
  const strategyIds = new Set(plan.parts.strategies.items.map((item) => item.id));
  assert.ok(plan.parts.glossary.items.every((entry) => strategyIds.has(entry.strategyId)), "no entry names a strategy that is gone");
  // The filled program keeps its content; a new stub is added and "Proponer los programas" is offered.
  const program = plan.parts.programs.items.find((item) => item.id === filled.id)!;
  assert.deepEqual(program.definition, filled.definition);
  assert.equal(program.procedure.length, 5);
  assert.ok(plan.parts.programs.items.some((item) => item.kind === "replacement" && item.title?.value === "Requesting help" && item.definition === null));
  const { programsMissing } = await import("../src/renderer/src/plan/ai-state.ts");
  assert.equal(programsMissing(null, plan), true);
  // The attention and sensory blocks untouched.
  const others = (view: PlanView) => JSON.stringify(view.parts.interventions.items.filter((item) => item.function !== "escape"));
  assert.equal(others(plan), others(before));
});

test("an update proposes nothing new for a unit or a Positive she decided, and the blocks say which are hers (finding 3)", async () => {
  const { service, caseId, model, read, cases } = await setup((found) => ({ ...full(found), interventions: [{ answer: interventionsAnswer() }, { answer: interventionsAnswer() }], review: [{ answer: reviewAnswer() }, { answer: reviewAnswer() }] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let plan = await read();
  const positive = plan.parts.interventions.items.find((item) => item.function === "escape" && item.kind === "positive")!;
  const entry = plan.parts.interventions.items.find((item) => item.function === "escape" && item.behaviorIds[0] === "beh-1")!;
  await cases.changeCase(caseId, (data, _folder, now) => {
    const result = decidePlanItems(data, [{ part: "interventions", itemId: positive.id, decision: "accepted" }, { part: "interventions", itemId: entry.id, decision: "accepted" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  model.sent.length = 0;
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const blocks = JSON.parse(/<plan-blocks>\n([\s\S]*?)\n<\/plan-blocks>/.exec(model.sent[0].prompt.task)![1]) as Array<{ function: string; positiveHers?: boolean; units: Array<{ key: string; hers?: boolean }> }>;
  const escape = blocks.find((block) => block.function === "escape")!;
  assert.equal(escape.positiveHers, true);
  assert.deepEqual(escape.units.map((unit) => [unit.key, unit.hers ?? false]), [["beh-1", true], ["beh-2", false]]);
  plan = await read();
  const escapeEntries = plan.parts.interventions.items.filter((item) => item.function === "escape");
  assert.equal(escapeEntries.filter((item) => item.kind === "positive").length, 1, "one Positive: hers");
  assert.equal(escapeEntries.filter((item) => item.behaviorIds[0] === "beh-1").length, 1, "one entry for beh-1: hers");
  assert.equal(escapeEntries.find((item) => item.kind === "positive")!.decision, "accepted");
});

test("an update whose answer and its repair both leave out a block's Positive and a unit keeps their earlier proposals (round 2, finding 1)", async () => {
  const short = () => {
    const base = interventionsAnswer() as { management: Answer[] } & Answer;
    return { ...base, management: base.management.filter((entry) => !(entry.function === "escape" && (entry.kind === "positive" || entry.unit === "beh-2"))) };
  };
  const { service, caseId, read, model } = await setup((found) => ({ ...full(found), interventions: [{ answer: interventionsAnswer() }, { answer: short() }, { answer: short() }], review: [{ answer: reviewAnswer() }, { answer: reviewAnswer() }] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const before = (await read()).parts.interventions.items.filter((item) => item.function === "escape");
  const positive = before.find((item) => item.kind === "positive")!;
  const unsafe = before.find((item) => item.behaviorIds[0] === "beh-2")!;
  model.sent.length = 0;
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  assert.equal(model.sent.filter((options) => /Plan request: interventions/.test(options.prompt.task)).length, 2, "one whole repair");
  const escape = (await read()).parts.interventions.items.filter((item) => item.function === "escape");
  assert.deepEqual(escape.find((item) => item.kind === "positive"), positive, "the earlier Positive stays as it was");
  assert.deepEqual(escape.find((item) => item.behaviorIds[0] === "beh-2"), unsafe, "the earlier entry for beh-2 stays as it was");
  assert.equal(escape.filter((item) => item.behaviorIds[0] === "beh-1").length, 1, "the unit it answered is replaced");
});

test("Correct on a glossary entry she accepted works once she confirms; 'Actualizar la entrada' sends its fixed request (findings 4 and 8)", async () => {
  const { UPDATE_ENTRY_REQUEST } = await import("../src/renderer/src/plan/ai-state.ts");
  const { service, caseId, model, read, cases } = await setup((found) => ({ ...full(found), change: [{ answer: { entries: [{ strategy: "stg-1", definition: "A newer definition.", implementation: "For Tomás, the newer way." }] } }] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const entry = (await read()).parts.glossary.items.find((item) => item.strategyId === "stg-1")!;
  const strategyId = entry.strategyId;
  await cases.changeCase(caseId, (data, _folder, now) => {
    const result = decidePlanItems(data, [{ part: "glossary", itemId: entry.id, decision: "accepted" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  model.sent.length = 0;
  const events = await drain(await service.preparePlanFocus(caseId, "anthropic", correctItem("glossary", entry.id, UPDATE_ENTRY_REQUEST)));
  assert.ok(events.some((event) => event.type === "plan-saved" && event.step === "plan-change"), JSON.stringify(events.filter((event) => event.type === "error")));
  assert.match(model.sent[0].prompt.task, /<bcba-request>\nBring this entry in line with its strategy/);
  const changed = (await read()).parts.glossary.items.find((item) => item.id === entry.id)!;
  assert.equal(changed.strategyId, strategyId);
  assert.equal(changed.definition?.value, "A newer definition.");
  assert.equal(changed.decision, "proposed");
});

test("the completeness checks: a unit, a Positive or a replacement left out, a stub not filled; what is hers needs nothing new (finding 7)", () => {
  const context = { ...checkContext(), complete: { covered: new Set<string>() } };
  const base = interventionsAnswer() as { management: Answer[]; replacements: Answer[] } & Answer;
  const ok = parsePlanAnswer("plan-interventions", JSON.stringify(base));
  assert.ok(ok.ok);
  assert.deepEqual(checkPlanAnswer("plan-interventions", ok.answer, context).problems, []);
  const short = parsePlanAnswer("plan-interventions", JSON.stringify({ ...base, management: base.management.filter((entry) => entry.function !== "sensory"), replacements: base.replacements.filter((entry) => entry.function !== "attention") }));
  assert.ok(short.ok);
  const checks = checkPlanAnswer("plan-interventions", short.answer, context);
  assert.equal(checks.whole, true, "a missing item is not a value: the repair asks for the whole answer");
  assert.equal(checks.causes.missing, 3);
  assert.match(checks.problems.join("\n"), /sensory block has no Positive/);
  assert.match(checks.problems.join("\n"), /unit beh-3 \(Mouthing\) of the sensory block has no Maladaptive entry/);
  assert.match(checks.problems.join("\n"), /attention block has no replacement stub/);
  assert.equal(planRepairInput("plan-interventions", short.raw, checks).scope, "whole");
  const covered = checkPlanAnswer("plan-interventions", short.answer, { ...context, complete: { covered: new Set(["sensory:positive", "sensory:beh-3", "attention:replacement"]) } });
  assert.deepEqual(covered.problems, [], "what she has needs nothing new");
  assert.deepEqual(checkPlanAnswer("plan-interventions", short.answer, checkContext()).problems, [], "a Cambio returns only what it changes");
  const programs = parsePlanAnswer("plan-programs", JSON.stringify(programsAnswer({ obs: "o", interview: "i" }, "prg-1")));
  assert.ok(programs.ok);
  const stubs = checkPlanAnswer("plan-programs", programs.answer, { ...context, stubIds: new Set(["prg-1", "prg-2"]) });
  assert.deepEqual(stubs.problems, ["The replacement stub prg-2 of <plan-so-far> is not filled: return its program with prg-2 as its key."]);
});

test("nits: the plan's tags guarded in plan requests only; the review gated; an empty plan has nothing to review; a not-equivalent finding for a function with no block left out", async () => {
  assert.equal(quoteForPrompt("<plan-so-far> and <plan-blocks>"), "<plan-so-far> and <plan-blocks>", "the requests that existed before do not change (nit 9); <behaviors> is the case map block's own tag in section requests since PR 4");
  assert.equal(quoteForPlanPrompt("<plan-so-far> and </bcba-request>"), "‹plan-so-far> and ‹/bcba-request>");
  const gated = await setup({}, { approve: false });
  assert.equal((await gated.service.preparePlanReview(gated.caseId, "anthropic")).outcome, "map-not-approved", "nit 10");
  const empty = await setup({});
  const events = await drain(await empty.service.preparePlanReview(empty.caseId, "anthropic"));
  assert.deepEqual(events.map((event) => event.type + ":" + ("code" in event ? event.code : "")), ["error:nothing_to_review"], "nit 11");
  assert.equal(empty.model.sent.length, 0);
  const parsed = parsePlanReviewAnswer(JSON.stringify(reviewAnswer({ notEquivalent: [{ function: "tangibles", programs: [], why: "No tangibles replacement." }, { function: "escape", programs: [], why: "Breaks are not escape." }] })), { behaviors: new Set(), items: new Set(), functions: new Set(["escape"]) });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.findings.map((finding) => finding.kind === "not-equivalent" && finding.function), ["escape"], "nit 15");
  assert.equal(parsed.dropped, 1);
});

test("the review (D19): findings by id, a finding about an unknown id left out, a failed review recorded, a finding on an item changed since marked", async () => {
  const ids = { behaviors: new Set(["beh-1"]), items: new Set(["stg-1", "hbi-1"]) };
  const parsed = parsePlanReviewAnswer(JSON.stringify(reviewAnswer({ aversive: [{ item: "stg-1", procedure: "escape extinction", why: "Keeps presenting the task." }, { item: "Planned ignoring", procedure: "x", why: "y" }], safetyMissing: [{ behavior: "beh-1", item: "", why: "No safety step." }] })), ids);
  assert.ok(parsed.ok);
  assert.equal(parsed.dropped, 1);
  assert.deepEqual(parsed.findings, [
    { kind: "aversive", itemId: "stg-1", procedure: "escape extinction", why: "Keeps presenting the task." },
    { kind: "safety-missing", behaviorId: "beh-1", itemId: null, why: "No safety step." },
  ]);
  assert.equal(parsePlanReviewAnswer("nope", ids).ok, false);

  const { service, caseId, read, cases } = await setup((found) => ({ ...full(found), review: [{ answer: reviewAnswer({ aversive: [{ item: "stg-2", procedure: "planned ignoring", why: "Described." }] }) }, { error: new ProviderError("connection_failed", "dropped") }] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let plan = await read();
  const finding = plan.review!.findings[0];
  assert.equal(reviewedBeforeEdit(plan.review!, plan, finding), false);
  await cases.changeCase(caseId, (data, _folder, now) => {
    const map = data.caseMap!;
    void map;
    const result = decidePlanItems(data, [{ part: "strategies", itemId: "stg-2", decision: "accepted" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  plan = await read();
  assert.equal(reviewedBeforeEdit(plan.review!, plan, finding), false, "a decision is not an edit of what the review read");
  // "Revisar el plan otra vez" that fails is recorded too.
  const events = await drain(await service.preparePlanReview(caseId, "anthropic"));
  assert.ok(events.some((event) => event.type === "plan-review-saved" && event.status === "failed"));
  plan = await read();
  assert.equal(plan.review!.status, "failed");
});

test("the stored case keeps every request's record: kind, format, repair and the shortfall", async () => {
  const { service, caseId, caseFile } = await setup(full);
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const records = (JSON.parse(readFileSync(caseFile, "utf8")).caseMap.extractions as Array<{ kind: string; format: string; repaired: boolean; shortfall?: string }>).map((record) => [record.kind, record.format, record.repaired, record.shortfall ?? null]);
  assert.deepEqual(records, [
    ["plan-interventions", "json-schema", false, null],
    ["plan-programs", "json-schema", false, "The sources support only two programs."],
    ["plan-glossary", "json-schema", false, null],
    ["plan-review", "json-schema", false, null],
  ]);
});


/* Her programs named but not developed (the owner's decision of 2026-12-04) */

test("a program she named is developed by 'Proponer los programas': sent marked develop under its id, its empty fields filled as a proposal, her title and her fields kept, and the client's name in her title hidden", async () => {
  const { namedWaiting, stubsWaiting } = await import("../src/renderer/src/plan/ai-state.ts");
  await withEngine(async () => {
    let skillId = "";
    let replacementId = "";
    const develop = (plan: PlanView, ids: { obs: string; interview: string }) => {
      const answer = programsFor(ids, plan) as { programs: Answer[] } & Answer;
      const base = answer.programs[0];
      const hers = plan.parts.programs.items.filter((item) => item.id === skillId || item.id === replacementId);
      return {
        ...answer,
        programs: [
          ...answer.programs,
          ...hers.map((item) => ({ ...base, key: item.id, kind: item.kind, title: "A title of the AI's", definition: "When asked, the child does it.", targets: ["A target of the AI's"], function: item.kind === "replacement" ? "escape" : "none", outcome: item.kind === "replacement" ? "help" : "none", measure: "task-analysis-steps", mastery: "street-crossing", parameters: [param("Trials", "count", "10", "count")] })),
        ],
      };
    };
    const changeTurn: Turn = {};
    const { service, caseId, cases, model, read, ids } = await setup((found) => ({ ...full(found), programs: every((plan) => develop(plan, found)), change: [changeTurn] }));
    await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
    // The client sheet names him; she adds a skill by its name only (with his name in it) and a replacement with its name, function and one target.
    await cases.changeCase(caseId, (data, _folder, now) => {
      const sheet = setClientSheet(data, { client: { firstName: "Tomás", lastName: "Ficticio" } } as ClientSheet, now)!;
      const skill = addMapItem(sheet, "programs", "items", { kind: "skill", title: claim("Saying Tomás Ficticio's home address") }, null, now);
      const replacement = addMapItem(skill.data, "programs", "items", { kind: "replacement", title: claim("Asking for help with a hard task"), function: "escape", targets: [claim("Help, please")], measure: "duration", mastery: { category: "safety", override: null }, parameters: [{ label: "", role: "other", value: null, unit: "other" }] }, null, now);
      skillId = skill.itemId;
      replacementId = replacement.itemId;
      return { save: replacement.data, value: null };
    });
    let plan = await read();
    assert.equal(namedWaiting(plan), 2, "her two named programs wait");
    assert.ok(stubsWaiting(plan) >= 2, "so 'Proponer los programas' is offered");
    model.sent.length = 0;
    const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "programs"));
    assert.ok(events.some((event) => event.type === "plan-saved" && event.step === "plan-programs"));
    const sent = model.sent.find((options) => options.prompt.task.includes("Plan request: programs"))!;
    const soFar = sent.prompt.task.slice(sent.prompt.task.indexOf("<plan-so-far>"), sent.prompt.task.indexOf("</plan-so-far>"));
    assert.match(soFar, new RegExp('"id":"' + skillId + '"(?:(?!"id":"prg-).)*"develop":true', "s"), "her named skill goes as a program to develop, under its id");
    assert.match(soFar, /home address/, "her title is sent, with the name in it hidden");
    assert.match(soFar, new RegExp('"id":"' + replacementId + '"(?:(?!"id":"prg-).)*"develop":true', "s"));
    for (const options of model.sent) {
      const text = options.prompt.system + JSON.stringify(options.prompt);
      assert.doesNotMatch(text, /Ficticio|Tomás/, "the client's name in her title, first name included, is hidden before sending");
    }
    plan = await read();
    const skill = plan.parts.programs.items.find((item) => item.id === skillId)!;
    assert.equal(skill.title?.value, "Saying Tomás Ficticio's home address", "her title, word for word (restored after the send)");
    assert.equal(skill.definition?.value, "When asked, the child does it.");
    assert.ok(skill.procedure.length > 0);
    assert.deepEqual(skill.targets.map((target) => target.value), ["A target of the AI's"]);
    assert.equal(skill.decision, "accepted", "her decision on her item stays (item 157, D1): each field the AI filled is a proposal of its own");
    assert.equal(skill.by, "her", "her item stays hers");
    assert.equal(skill.measure, "task-analysis-steps", "a measure still at the blank default is filled...");
    assert.equal(skill.mastery.category, "street-crossing");
    assert.deepEqual([...(skill.aiFilled ?? [])].sort(), ["answers", "area", "definition", "mastery", "measure", "parameters", "procedure", "targets"], "...and recorded as the AI's, so the screen shows it");
    const replacement = plan.parts.programs.items.find((item) => item.id === replacementId)!;
    assert.equal(replacement.title?.value, "Asking for help with a hard task");
    assert.deepEqual(replacement.targets.map((target) => target.value), ["Help, please"], "a field she filled stays as she wrote it");
    assert.equal(replacement.function, "escape");
    assert.equal(replacement.outcome, "help", "the outcome she left blank is filled");
    assert.equal(replacement.measure, "duration", "a measure she chose is kept");
    assert.equal(replacement.mastery.category, "safety", "a mastery category she chose is kept");
    assert.deepEqual(replacement.parameters.map((parameter) => parameter.label), [""], "a parameter row she left, even with no label, is kept");
    assert.ok(!(replacement.aiFilled ?? []).some((field) => ["measure", "mastery", "parameters", "targets", "function", "title"].includes(field)));
    assert.equal(plan.parts.programs.items.filter((item) => item.title?.value === "A title of the AI's").length, 0, "nothing added under the AI's title");
    assert.equal(namedWaiting(plan), 0);
    // Correct on what the AI wrote in one of her programs: only its fields change, her title and her decision stay.
    const changed = programsAnswer(ids, skillId, { procedures: [], caregiverGoals: [], shortfall: "" }) as { programs: Answer[] } & Answer;
    changeTurn.answer = { ...changed, programs: [{ ...changed.programs[1], key: skillId, title: "A renamed title", definition: "Shorter: he says his address." }] };
    const change = await drain(await service.preparePlanFocus(caseId, "anthropic", correctItem("programs", skillId, "Make the definition shorter.", ["definition"])));
    assert.ok(change.some((event) => event.type === "plan-saved" && event.step === "plan-change"), JSON.stringify(change.filter((event) => event.type === "error")));
    const afterChange = (await read()).parts.programs.items.find((item) => item.id === skillId)!;
    assert.equal(afterChange.definition?.value, "Shorter: he says his address.");
    assert.equal(afterChange.title?.value, "Saying Tomás Ficticio's home address", "a Correct keeps her title word for word, whatever the AI returns");
    assert.equal(afterChange.by, "her", "and the program stays hers");
    assert.equal(afterChange.decision, "accepted", "her decision kept (D1)");
    assert.ok((afterChange.aiFilled ?? []).includes("definition"), "the field the AI changed is the AI's, for Keep or Remove");
  });
});

test("a named program she rejects or writes herself while the programs request runs stays as she left it (review M1)", async () => {
  let skillId = "";
  let replacementId = "";
  const midRun: Turn = {};
  const ready = await setup((found) => ({ ...full(found), programs: (plan) => [{ answer: programsFor(found, plan) }, midRun] }));
  const { read, cases, caseId } = ready;
  await drain(await ready.service.preparePlanDraft(caseId, "anthropic", "all"));
  await cases.changeCase(caseId, (data, _folder, now) => {
    const skill = addMapItem(data, "programs", "items", { kind: "skill", title: claim("Saying his phone number") }, null, now);
    const replacement = addMapItem(skill.data, "programs", "items", { kind: "replacement", title: claim("Asking to be alone"), function: "escape" }, null, now);
    skillId = skill.itemId;
    replacementId = replacement.itemId;
    return { save: replacement.data, value: null };
  });
  const plan = await read();
  const answer = programsFor(ready.ids, plan) as { programs: Answer[] } & Answer;
  midRun.answer = { ...answer, programs: [...answer.programs, ...[skillId, replacementId].map((id, index) => ({ ...answer.programs[0], key: id, kind: index === 0 ? "skill" : "replacement", title: "x", definition: "The AI's definition.", targets: ["The AI's target"] }))] };
  // While the request runs, she rejects the skill and writes the replacement's definition herself.
  midRun.before = async () => {
    await cases.changeCase(caseId, (data, _folder, now) => {
      const rejected = decidePlanItems(data, [{ part: "programs", itemId: skillId, decision: "rejected" }], {}, now);
      assert.ok(rejected && rejected !== "item-not-found");
      const written = saveMapItem(rejected.data, "programs", "items", replacementId, { definition: claim("Her own definition.") }, null, now);
      assert.ok(written && typeof written === "object");
      return { save: written.data, value: null };
    });
  };
  await drain(await ready.service.preparePlanDraft(caseId, "anthropic", "programs"));
  const after = await read();
  const skill = after.parts.programs.items.find((item) => item.id === skillId)!;
  assert.equal(skill.decision, "rejected", "her rejection is not undone");
  assert.equal(skill.definition, null);
  const replacement = after.parts.programs.items.find((item) => item.id === replacementId)!;
  assert.equal(replacement.definition?.value, "Her own definition.");
  assert.deepEqual(replacement.targets, [], "nothing of the AI's added to what she developed herself");
  assert.equal(replacement.decision, "accepted");
  assert.ok(!after.parts.programs.items.some((item) => item.definition?.value === "The AI's definition."), "nor added as a new program");
});

test("an AI stub she accepted as it was is developed too; the whole proposal develops her named program, after a repair when the first answer leaves it out", async () => {
  const { namedProgramWaiting } = await import("../src/shared/plan.ts");
  const base = { kind: "replacement", title: { value: "Asking for a break", check: null }, definition: null, procedure: [] };
  assert.equal(namedProgramWaiting({ ...base, decision: "proposed", by: "ai" }), false, "an undecided stub of the AI is the AI's own stub");
  assert.equal(namedProgramWaiting({ ...base, decision: "accepted", by: "ai" }), true, "accepted as it was: she named it");
  assert.equal(namedProgramWaiting({ ...base, decision: "proposed", by: "ai", editedAt: T1 }), true, "an AI program she edited to a title only");
  assert.equal(namedProgramWaiting({ ...base, decision: "rejected", by: "her" }), false);
  assert.equal(namedProgramWaiting({ ...base, decision: "accepted", by: "her", title: { value: "  ", check: null } }), false, "no name, nothing to develop");
  assert.equal(namedProgramWaiting({ ...base, decision: "accepted", by: "her", procedure: [{ value: "Her step.", check: null }] }), false);

  let stubId = "";
  let namedId = "";
  const { service, caseId, cases, read, model } = await setup((found) => ({
    ...full(found),
    interventions: [{ answer: interventionsAnswer() }, { answer: interventionsAnswer() }],
    // The first programs answer leaves her program out: the repair asks for the whole answer, and the second develops it.
    programs: (plan) => [
      { error: new ProviderError("connection_failed", "The connection dropped.") },
      { answer: programsFor(found, plan) },
      ...every((now) => {
        const answer = programsFor(found, now) as { programs: Answer[] } & Answer;
        return { ...answer, programs: [...answer.programs.filter((program) => program.key !== stubId && program.key !== namedId), ...[stubId, namedId].map((id) => ({ ...answer.programs[0], key: id, kind: id === namedId ? "skill" : "replacement", definition: "Developed by the AI." }))] };
      })(plan),
    ],
  }));
  await cases.changeCase(caseId, (data, _folder, now) => {
    const named = addMapItem(data, "programs", "items", { kind: "skill", title: claim("Washing his hands") }, null, now);
    namedId = named.itemId;
    return { save: named.data, value: null };
  });
  // The first proposal fails at the programs request: the stubs stay; she accepts one as it is.
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const stub = (await read()).parts.programs.items.find((item) => item.kind === "replacement" && item.by === "ai" && item.definition === null)!;
  stubId = stub.id;
  await cases.changeCase(caseId, (data, _folder, now) => {
    const result = decidePlanItems(data, [{ part: "programs", itemId: stubId, decision: "accepted" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  model.sent.length = 0;
  const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const programsSent = model.sent.filter((options) => options.prompt.task.includes("Plan request: programs"));
  assert.equal(programsSent.length, 2, "one programs request and its repair");
  assert.match(programsSent[0].prompt.task, new RegExp('"id":"' + stubId + '"(?:(?!"id":"prg-).)*"develop":true', "s"), "the stub she accepted is sent to develop");
  assert.ok(events.some((event) => event.type === "plan-saved" && event.step === "plan-programs"));
  const plan = await read();
  for (const id of [stubId, namedId]) {
    const item = plan.parts.programs.items.find((candidate) => candidate.id === id)!;
    assert.equal(item.definition?.value, "Developed by the AI.", id);
    assert.equal(item.decision, "accepted", "her decision stays (item 157, D1)");
    assert.ok(item.aiFilled?.includes("definition"), "the definition is marked as the AI's");
  }
  assert.equal(plan.parts.programs.items.find((item) => item.id === namedId)!.title?.value, "Washing his hands");
  assert.equal(plan.parts.programs.items.find((item) => item.id === stubId)!.title?.value, stub.title?.value);
});

/* Items she started, in every kind (item 157): the AI fills only what she left empty */

test("item 157: every item she started is filled only where she left it empty, her text byte for byte and her decision kept; the AI is told which fields are empty; a client name in her field is hidden", async () => {
  const { herWaiting, stubsWaiting, fillFrom } = await import("../src/renderer/src/plan/ai-state.ts");
  const ids = { strategy: "", entry: "", glossary: "", goal: "" };
  const herDefinition = "With Tomás Ficticio, First/Then is shown before each task.";
  const herStrategy = () => ({ key: ids.strategy, name: "A renamed timer", kind: "antecedent", functions: ["attention"], parameters: [param("Show the timer for", "duration", "2", "min")], tracesTo: [{ behavior: "beh-1", antecedent: "his mother set out the math worksheet" }] });
  const { service, caseId, cases, model, read } = await setup((found) => ({
    ...full(found),
    interventions: [{ answer: interventionsAnswer() }, ...Array.from({ length: 3 }, () => ({ get answer() { return interventionsAnswer({ strategies: [...(interventionsAnswer().strategies as Answer[]), herStrategy()] }); } }))],
    programs: every((plan) => {
      const answer = programsFor(found, plan) as Answer & { caregiverGoals: Answer[] };
      return { ...answer, caregiverGoals: [...answer.caregiverGoals, { key: ids.goal, kind: "interventions", title: "The AI's title", procedure: "The caregivers show the timer before each task.", baselinePercent: "0", evidence: none() }] };
    }),
  }));
  await withEngine(async () => {
    await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
    let plan = await read();
    const firstThen = plan.parts.strategies.items.find((item) => item.name?.value === "First/Then")!;
    await cases.changeCase(caseId, (data, _folder, now) => {
      let next = setClientSheet(data, { client: { firstName: "Tomás", lastName: "Ficticio" } } as ClientSheet, now)!;
      // She accepts First/Then as the AI proposed it, so it keeps its id in the update.
      const accepted = decidePlanItems(next, [{ part: "strategies", itemId: firstThen.id, decision: "accepted" }], {}, now);
      assert.ok(accepted && accepted !== "item-not-found");
      next = accepted.data;
      // She names a strategy and its block, and leaves its parameters; she starts her own entry for Non-compliance with no text;
      // she writes the first part of First/Then's glossary entry; she names a caregiver goal.
      const strategy = addMapItem(next, "strategies", "items", { kind: "antecedent", name: claim("Visual timer"), functions: ["escape"] }, null, now);
      const entry = addMapItem(strategy.data, "interventions", "items", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"] }, null, now);
      const glossary = addMapItem(entry.data, "glossary", "items", { strategyId: firstThen.id, definition: claim(herDefinition) }, null, now);
      const goal = addMapItem(glossary.data, "caregiverGoals", "items", { kind: "extra", title: claim("Using the visual timer at home") }, null, now);
      Object.assign(ids, { strategy: strategy.itemId, entry: entry.itemId, glossary: glossary.itemId, goal: goal.itemId });
      next = goal.data;
      return { save: next, value: null };
    });
    plan = await read();
    assert.equal(herWaiting(plan), 3, "her entry with no text, her glossary entry with one part, her goal with no procedure wait (a strategy needs no parameters to be complete)");
    assert.ok(stubsWaiting(plan) >= 3);
    assert.equal(fillFrom(plan), "all", "a management entry waits: the whole proposal reaches it");
    model.sent.length = 0;
    const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
    assert.deepEqual(events.filter((event) => event.type === "error"), [], "the run saves every request");
    assert.equal(model.sent.filter((options) => options.prompt.task.includes("Plan request: interventions")).length, 1, model.sent.map((options) => options.prompt.task.slice(options.prompt.task.indexOf("<previous-answer>") - 1500, options.prompt.task.indexOf("<previous-answer>"))).join("\n----\n"));
    const task = (name: string) => model.sent.find((options) => options.prompt.task.includes("Plan request: " + name))!.prompt.task;
    const between = (text: string, tag: string) => text.slice(text.indexOf("<" + tag + ">\n"), text.indexOf("\n</" + tag + ">"));
    const interventions = task("interventions");
    assert.match(between(interventions, "plan-so-far"), new RegExp('"id":"' + ids.strategy + '"[^}]*"emptyFields":\\["parameters","tracesTo"\\]'), "her strategy says which of its fields are empty");
    assert.match(between(interventions, "plan-blocks"), new RegExp('"key":"beh-1"[^}]*"fill":"' + ids.entry + '"'), "her entry with no text is named on its unit");
    assert.match(between(task("glossary"), "plan-so-far"), new RegExp('"id":"' + ids.glossary + '"[^}]*"emptyFields":\\["implementation"\\]'));
    assert.match(between(task("programs"), "plan-so-far"), new RegExp('"id":"' + ids.goal + '"[^}]*"emptyFields":\\["procedure","baselinePercent"\\]'));
    for (const options of model.sent) assert.doesNotMatch(options.prompt.system + JSON.stringify(options.prompt), /Ficticio|Tomás/, "the client's name in her field is hidden before sending");
    assert.match(task("glossary"), /First\/Then is shown before each task/, "her own words are sent, the name taken out");

    plan = await read();
    const strategy = plan.parts.strategies.items.find((item) => item.id === ids.strategy)!;
    assert.equal(strategy.name?.value, "Visual timer", "her name of the strategy, never the AI's");
    assert.deepEqual(strategy.functions, ["escape"], "the block she chose stays");
    assert.deepEqual(strategy.parameters.map((parameter) => parameter.value?.value), ["2"], "the parameters she left empty are the AI's");
    assert.deepEqual([...(strategy.aiFilled ?? [])].sort(), ["parameters", "tracesTo"]);
    assert.equal(strategy.decision, "accepted", "her decision stays (D1)");
    assert.equal(strategy.by, "her");
    const entries = plan.parts.interventions.items.filter((item) => item.function === "escape" && item.behaviorIds.join() === "beh-1" && item.decision !== "rejected");
    assert.deepEqual(entries.map((item) => item.id), [ids.entry], "one entry for her unit: hers, filled");
    assert.equal(entries[0].text?.value, "The RBT redirects Tomás to ask for a break with the least intrusive prompt.");
    assert.ok(entries[0].aiFilled?.includes("text"));
    const glossary = plan.parts.glossary.items.find((item) => item.id === ids.glossary)!;
    assert.equal(glossary.definition?.value, herDefinition, "her part of the entry, byte for byte (the name restored)");
    assert.equal(glossary.implementation?.value, "For Tomás, it is done this way.");
    assert.deepEqual(glossary.aiFilled, ["implementation"]);
    assert.equal(plan.parts.glossary.items.filter((item) => item.strategyId === firstThen.id && item.decision !== "rejected").length, 1, "no second entry for her strategy");
    const goal = plan.parts.caregiverGoals.items.find((item) => item.id === ids.goal)!;
    assert.equal(goal.title?.value, "Using the visual timer at home");
    assert.equal(goal.procedure?.value, "The caregivers show the timer before each task.");
    assert.equal(goal.decision, "accepted");
    assert.equal(herWaiting(plan), 0, "nothing of hers waits any more");

    // Field by field: she keeps the entry's text, removes the glossary's second part, and rewrites the goal's procedure.
    await cases.changeCase(caseId, (data, _folder, now) => {
      const decided = decidePlanItems(
        data,
        [
          { part: "interventions", itemId: ids.entry, decision: "accepted", fields: ["text"] },
          { part: "glossary", itemId: ids.glossary, decision: "rejected", fields: ["implementation"] },
        ],
        {},
        now,
      );
      assert.ok(decided && decided !== "item-not-found");
      const edited = saveMapItem(decided.data, "caregiverGoals", "items", ids.goal, { procedure: claim("Her own procedure.") }, null, now);
      assert.ok(edited && typeof edited === "object");
      return { save: edited.data, value: null };
    });
    plan = await read();
    const kept = plan.parts.interventions.items.find((item) => item.id === ids.entry)!;
    assert.deepEqual(kept.aiFilled, ["strategyIds"], "kept: the text is hers now; the strategies it names are still the AI's to review");
    assert.equal(kept.text?.value, "The RBT redirects Tomás to ask for a break with the least intrusive prompt.");
    const removed = plan.parts.glossary.items.find((item) => item.id === ids.glossary)!;
    assert.equal(removed.implementation, null, "removed: back to empty");
    assert.equal(removed.definition?.value, herDefinition);
    assert.deepEqual(removed.aiDeclined, ["implementation"]);
    assert.equal(removed.decision, "accepted", "her decision on the item stays");
    const rewritten = plan.parts.caregiverGoals.items.find((item) => item.id === ids.goal)!;
    assert.deepEqual(rewritten.aiFilled, ["baselinePercent"], "a field she edits is hers; the others stay the AI's");
    assert.equal(herWaiting(plan), 0, "a field she removed is not waiting: the AI does not fill it again");
  });
});

test("item 157: an entry she finishes herself while the request runs stays as she left it, and the AI's version is not added (the race re-check, beyond programs)", async () => {
  const ids = { entry: "", goal: "" };
  const midRun: Turn = {};
  const ready = await setup((found) => ({ ...full(found), interventions: [{ answer: interventionsAnswer() }, midRun] }));
  const { read, cases, caseId } = ready;
  await drain(await ready.service.preparePlanDraft(caseId, "anthropic", "all"));
  await cases.changeCase(caseId, (data, _folder, now) => {
    const entry = addMapItem(data, "interventions", "items", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"] }, null, now);
    ids.entry = entry.itemId;
    return { save: entry.data, value: null };
  });
  midRun.answer = interventionsAnswer();
  // While the request runs, she writes her entry's text herself.
  midRun.before = async () => {
    await cases.changeCase(caseId, (data, _folder, now) => {
      const written = saveMapItem(data, "interventions", "items", ids.entry, { text: claim("Her own management.") }, null, now);
      assert.ok(written && typeof written === "object");
      return { save: written.data, value: null };
    });
  };
  await drain(await ready.service.preparePlanDraft(caseId, "anthropic", "all"));
  const plan = await read();
  const entries = plan.parts.interventions.items.filter((item) => item.function === "escape" && item.behaviorIds.join() === "beh-1" && item.decision !== "rejected");
  assert.deepEqual(entries.map((item) => item.id), [ids.entry], "the AI's version is not added either");
  assert.equal(entries[0].text?.value, "Her own management.");
  assert.equal(entries[0].aiFilled, undefined);
});

test("item 157: which fields are empty, which items wait, and what an older answer cannot touch", async () => {
  const { emptyFieldsOf, waitingItem, ownedByHer } = await import("../src/shared/plan.ts");
  const hers = { decision: "accepted", by: "her" };
  assert.equal(ownedByHer({ decision: "proposed", by: "ai" }), false, "an undecided proposal of the AI is the AI's own");
  assert.equal(ownedByHer({ decision: "accepted", by: "ai" }), true, "accepted as it was: hers");
  assert.equal(ownedByHer({ decision: "rejected", by: "her" }), false);
  assert.deepEqual(emptyFieldsOf("strategies", { ...hers, kind: "teaching", name: claim("Discrete trial teaching"), functions: [], parameters: [], tracesTo: [] }), ["parameters", "tracesTo"], "a teaching procedure has no block to fill");
  assert.deepEqual(emptyFieldsOf("strategies", { ...hers, kind: "antecedent", name: null, parameters: [] }), [], "an unnamed strategy: nothing names what to write");
  assert.deepEqual(emptyFieldsOf("interventions", { ...hers, text: claim("  "), strategyIds: ["stg-1"] }), ["text"], "whitespace is empty; a strategy she named stays");
  assert.deepEqual(emptyFieldsOf("abcExamples", { ...hers, antecedent: claim("Asked to clean up."), response: null, consequence: claim("") }), ["response", "consequence"]);
  assert.equal(waitingItem("abcExamples", { ...hers, antecedent: claim("Asked to clean up."), response: null, consequence: claim("") }), true);
  assert.deepEqual(emptyFieldsOf("glossary", { ...hers, definition: claim("Hers."), implementation: null, aiDeclined: ["implementation"] }), [], "a field she removed is never filled again");
  assert.equal(waitingItem("glossary", { ...hers, definition: claim("Hers."), implementation: null, aiDeclined: ["implementation"] }), false);
  assert.deepEqual(emptyFieldsOf("programs", { ...hers, kind: "skill", title: claim("Saying his name"), measure: "duration", mastery: { category: "general", override: null } }).includes("measure"), false, "a measure she chose is hers");
  assert.equal(emptyFieldsOf("programs", { ...hers, kind: "skill", title: claim("Saying his name") }).includes("function"), false, "a skill has no function");
  assert.equal(waitingItem("caregiverGoals", { ...hers, title: claim("Using the timer"), procedure: null }), true);
  assert.equal(waitingItem("caregiverGoals", { ...hers, title: claim("Using the timer"), procedure: claim("Hers."), baselinePercent: null }), false, "a goal with its procedure is complete; its baseline may still be filled");
});

test("item 157 review: a partial fill costs no repair (her goal's baseline, her ABC example's missing part), and a 0 baseline the AI gives carries [CHECK] into the copy (D5)", async () => {
  const ids = { goal: "", abc: "" };
  const { service, caseId, cases, model, read } = await setup((found) => ({
    ...full(found),
    programs: every((plan) => {
      const answer = programsFor(found, plan) as Answer & { caregiverGoals: Answer[] };
      // Only what she left empty, as the rules ask: no title, no procedure.
      return { ...answer, caregiverGoals: [...answer.caregiverGoals, { key: ids.goal, kind: "extra", title: "", procedure: "", baselinePercent: "0", evidence: none() }] };
    }),
    abc: [{ get answer() { return { examples: [{ key: ids.abc, behavior: "beh-1", antecedent: none(), response: quoted("He answered 1 of 10 trials correctly.", [ref(found.obs, "Tomás answered 1 of 10 trials correctly")]), consequence: none() }], missing: [] }; } }],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  await cases.changeCase(caseId, (data, _folder, now) => {
    const goal = addMapItem(data, "caregiverGoals", "items", { kind: "extra", title: claim("Using the timer at home"), procedure: claim("Her own procedure.") }, null, now);
    const abc = addMapItem(goal.data, "abcExamples", "items", { behaviorId: "beh-1", antecedent: claim("His mother asked him to say his address."), consequence: claim("She praised him.") }, null, now);
    ids.goal = goal.itemId;
    ids.abc = abc.itemId;
    return { save: abc.data, value: null };
  });
  model.sent.length = 0;
  await drain(await service.preparePlanDraft(caseId, "anthropic", "programs"));
  assert.equal(model.sent.filter((options) => options.prompt.task.includes("Plan request: programs")).length, 1, "no repair for the fields she filled herself");
  let plan = await read();
  const goal = plan.parts.caregiverGoals.items.find((item) => item.id === ids.goal)!;
  assert.equal(goal.procedure?.value, "Her own procedure.");
  assert.equal(goal.title?.value, "Using the timer at home");
  assert.equal(goal.baselinePercent?.value, "0");
  assert.equal(goal.baselinePercent?.check, ZERO_BASELINE_CHECK, "0 plus [CHECK] (D5)");
  assert.deepEqual(goal.aiFilled, ["baselinePercent"]);
  const copied = await cases.changeCase(caseId, (data) => ({ save: null, value: caseCopyGroups(planView(data), caseMapView(data), null) }));
  assert.ok(copied.kind === "unchanged" || copied.kind === "saved");
  const field = (copied.value as ReturnType<typeof caseCopyGroups>).flatMap((group) => group.fields).find((candidate) => candidate.id === ids.goal + ":baseline")!;
  assert.match(field.text, /A baseline of 0%\. \[CHECK: /, "it stays marked in the ABA Matrix copy");
  assert.ok(field.markers >= 1);
  assert.equal(aiFilledCount(plan), 1, "the copy rail counts the field the AI filled that she has not kept");

  model.sent.length = 0;
  const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "abc"));
  assert.deepEqual(events.filter((event) => event.type === "error"), []);
  assert.equal(model.sent.length, 1, "no repair for the parts she wrote");
  plan = await read();
  const example = plan.parts.abcExamples.items.find((item) => item.id === ids.abc)!;
  assert.equal(example.antecedent?.value, "His mother asked him to say his address.");
  assert.equal(example.consequence?.value, "She praised him.");
  assert.equal(example.response?.value, "He answered 1 of 10 trials correctly.", "the part she left empty is filled, with its quote");
  assert.deepEqual(example.aiFilled, ["response"]);
});

const proposedText = (value: string) => ({ value, refs: [], origin: "proposed", check: null });

test("item 157 review: a fill that breaks the part's limits leaves her item alone and saves the rest (S4); a Cambio keeps what she removed (S5)", async () => {
  const { cases, caseId, read } = await setup({});
  let goalId = "";
  const record = { id: "rec-1", kind: "plan-programs", at: T1, run: "run-1", generation: {}, format: "json-schema", repaired: false, problems: [] };
  await cases.changeCase(caseId, (data, _folder, now) => {
    const goal = addMapItem(data, "caregiverGoals", "items", { kind: "extra", title: claim("Using the timer"), procedure: claim("Hers.") }, null, now);
    goalId = goal.itemId;
    const applied = applyPlanAnswer(
      goal.data,
      {
        caregiverGoals: { items: [{ key: goalId, kind: "extra", title: null, procedure: null, baselinePercent: { value: "0".repeat(5000), refs: [], origin: "proposed", check: null }, masteryOverride: null }, { key: "new-1", kind: "interventions", title: proposedText("Carrying out the interventions"), procedure: proposedText("The caregivers carry it out."), baselinePercent: proposedText("0"), masteryOverride: null }], fill: new Set([goalId]) },
      },
      record as never,
      now,
    );
    assert.match(applied.problems.join("\n"), new RegExp("what the AI filled in " + goalId + " does not fit"), JSON.stringify([applied.problems, applied.written]));
    assert.deepEqual(applied.written, ["caregiverGoals"], JSON.stringify(applied.problems));
    return { save: applied.data, value: null };
  });
  let plan = await read();
  const goal = plan.parts.caregiverGoals.items.find((item) => item.id === goalId)!;
  assert.equal(goal.baselinePercent, null, "her item as it was");
  assert.equal(goal.aiFilled, undefined);
  assert.ok(plan.parts.caregiverGoals.items.some((item) => item.title?.value === "Carrying out the interventions"), "the rest of the part is saved");

  await cases.changeCase(caseId, (data, _folder, now) => {
    // As "Remove" leaves it: the baseline declined.
    const content = data as unknown as { caseMap: { parts: Record<string, { versions: Array<{ content: { items: Array<Record<string, unknown>> } }>; currentVersion: number }> } };
    const part = content.caseMap.parts.caregiverGoals;
    const items = part.versions.find((version) => (version as unknown as { number: number }).number === part.currentVersion)!.content.items;
    const at = items.findIndex((item) => item.id === goalId);
    items[at] = { ...items[at], aiDeclined: ["baselinePercent"] };
    const changed = applyPlanAnswer(data, { caregiverGoals: { items: [{ key: goalId, kind: "extra", title: proposedText("x"), procedure: proposedText("Changed by a Cambio."), baselinePercent: null, masteryOverride: null }], overwrite: new Set([goalId]), keepOwner: true } }, record as never, now);
    return { save: changed.data, value: null };
  });
  plan = await read();
  const changed = plan.parts.caregiverGoals.items.find((item) => item.id === goalId)!;
  assert.equal(changed.procedure?.value, "Changed by a Cambio.");
  assert.equal(changed.title?.value, "Using the timer", "a Cambio keeps her title");
  assert.deepEqual(changed.aiDeclined, ["baselinePercent"], "and what she removed stays removed");
});

test("the checks treat her named program like a stub: the programs answer must develop it under its id, or the whole answer is asked again", () => {
  const programs = parsePlanAnswer("plan-programs", JSON.stringify(programsAnswer({ obs: "o", interview: "i" }, "prg-1")));
  assert.ok(programs.ok);
  const context = { ...checkContext(), stubIds: new Set(["prg-1"]), complete: { covered: new Set<string>() } };
  assert.deepEqual(checkPlanAnswer("plan-programs", programs.answer, { ...context, namedIds: new Map([["new-1", "skill"]]) }).problems, [], "developed under its id");
  const left = checkPlanAnswer("plan-programs", programs.answer, { ...context, namedIds: new Map([["prg-9", "skill"]]) });
  assert.equal(left.whole, true);
  assert.match(left.problems.join("\n"), /The skill program prg-9 the BCBA named in <plan-so-far> \(marked develop\) is not developed/);
  assert.deepEqual(checkPlanAnswer("plan-programs", programs.answer, { ...context, complete: null, namedIds: new Map([["prg-9", "skill"]]) }).problems, [], "a Cambio is not checked for completeness");
});

/* The screen's run state (src/renderer/src/plan/ai-state.ts) */

test("the screen's run: steps, items shown as they arrive and dropped when their request saves, the review, and how it ended", async () => {
  const { freshPlanRun, reducePlanRun, programsMissing } = await import("../src/renderer/src/plan/ai-state.ts");
  let run = freshPlanRun("r", "c", "openai", "draft", null, 0);
  const step = (event: GenerationUpdateEvent) => (run = reducePlanRun(run, event, 10).next);
  step({ type: "plan-progress", step: "plan-interventions", phase: "writing", characters: 10, arrived: 0 });
  step({ type: "plan-preview", step: "plan-interventions", part: "strategies", id: "p1", title: "First/Then" });
  assert.equal(run.previews.length, 1);
  step({ type: "plan-saved", step: "plan-interventions", result: { outcome: "not-saved" }, written: ["strategies"], problems: 2 });
  assert.deepEqual(run.previews, []);
  assert.equal(run.problems, 2);
  step({ type: "plan-progress", step: "plan-programs", phase: "writing", characters: 0, arrived: 0 });
  assert.equal(run.stepStartedAt, 10);
  step({ type: "error", code: "connection_failed", message: "dropped", status: null });
  step({ type: "finished", cancelled: false });
  assert.deepEqual(run.outcome, { kind: "partial", code: "connection_failed", message: "dropped" });
  const stubPlan = { parts: { programs: { items: [{ kind: "replacement", decision: "proposed", by: "ai", editedAt: null, definition: null, procedure: [] }] } } } as unknown as PlanView;
  assert.equal(programsMissing(run, stubPlan), true, "a stub waits: Proponer los programas, read from the plan");
  assert.equal(programsMissing({ phase: "running" }, stubPlan), false, "not while a run runs");
  assert.equal(programsMissing(null, stubPlan), true, "after Entendido or a restart, still offered");
  assert.equal(programsMissing(null, { parts: { programs: { items: [] } } } as unknown as PlanView), false);
  run = freshPlanRun("r2", "c", "openai", "review", null, 0);
  assert.equal(run.reviewing, true);
  step({ type: "plan-review-saved", result: { outcome: "not-saved" }, status: "done", findings: 3 });
  step({ type: "finished", cancelled: false });
  assert.equal(run.findings, 3);
  assert.deepEqual(run.outcome, { kind: "saved" });
  run = freshPlanRun("r3", "c", "openai", "change", "hbi-1", 0);
  step({ type: "finished", cancelled: true });
  assert.deepEqual(run.outcome, { kind: "stopped" });
});

test("the plan judge (pnpm eval-plan, development only): refuses what is not a plan judge request, sends the map and the plan with no sources, streams its answer and saves nothing", async () => {
  const answer = { part: "management", items: [{ id: "safety-first", score: 2, reason: "Safety first.", evidence: [] }] };
  const { service, caseId, model, caseFile } = await setup({ glossary: [{ answer }] });
  await assert.rejects(service.preparePlanJudge(caseId, "anthropic", { part: "management" }), /not a plan judge request/);
  const before = readFileSync(caseFile, "utf8");
  const input = { rubricVersion: "1", part: "management", items: [{ id: "safety-first", title: "Safety first", anchors: { "2": "a", "1": "b", "0": "c" } }], expectations: ["The BCBA's practice."], caseNotes: ["The child is 6."], format: "json-schema", repair: null };
  const events = await drain(await service.preparePlanJudge(caseId, "anthropic", input));
  const text = events.flatMap((event) => (event.type === "text" ? [event.delta] : [])).join("");
  assert.deepEqual(JSON.parse(text), answer);
  assert.ok(!events.some((event) => event.type === "saved"));
  const sent = model.sent.at(-1)!;
  assert.equal(sent.prompt.kind, "plan-judge");
  assert.deepEqual(sent.prompt.sources, []);
  assert.match(sent.prompt.task, /<case-map>[\s\S]*Non-compliant behavior[\s\S]*<\/case-map>/);
  assert.match(sent.prompt.task, /<plan>\n\{"blocks":\[/);
  assert.equal(sent.outputFormat?.name, PLAN_JUDGE_SCHEMA_NAME);
  assert.equal(readFileSync(caseFile, "utf8"), before, "nothing is saved to the case");
});

test("plan rules v3 and v4 (PR 3, the owner's choice; review round 2, nits 5 and 6): section 14's entries name the strategies they use by their exact names, in the rules, the interventions request and the rules' own example", async () => {
  const rules = readFileSync(path.join(process.cwd(), "rules", "plan.md"), "utf8");
  assert.match(rules, /^version: 10$/m); // v6 (item 155): her answers to the map's open questions; v7: what a dangerous entry says when the situation can't be made safe; v8 (item 157): items she started; v9 (item 157, PR 3): one field or one item; v10 (item 179): section 14's lengths and intro, her usual parameters, the glossary's length
  assert.match(rules, /its capitals follow the sentence/);
  assert.match(rules, /Each Maladaptive entry names, in its text, every consequence strategy it uses, and each Positive paragraph names every teaching strategy it uses/);
  assert.match(rules, /never an abbreviation/);
  const example = rules.slice(rules.indexOf("> Positive:"), rules.indexOf("Three glossary entries"));
  assert.match(example, /Positive: Through functional communication training/);
  assert.match(example, /uses interruption and redirection/);
  assert.match(rules, /Three of its glossary entries/, "the example's glossary is a part of it: it names strategies the three entries do not define");
  const base = { sources: [{ id: "s1", title: "Notes", kind: "text" as const, text: "x" }], herSections: [], caseMap: "{}", blocks: "[]", planSoFar: null, doNotPropose: null, instructions: null, notes: null, target: null, focus: null, format: "json-schema" as const, repair: null };
  const { prompt, rulesVersions } = await buildPlanPrompt({ kind: "plan-interventions", ...base });
  assert.equal(rulesVersions.plan, "10");
  assert.match(prompt.task, /every Maladaptive entry names, in its text, each consequence strategy it uses, and every Positive paragraph each teaching strategy it uses, by the exact words of the name the strategy has in strategies, its capitals following the sentence/);
});

test("a plan review closes its de-identification however it ends: stopped during its request, or failed (review r2 of PR 4, N7)", async () => {
  const counting = countingEngine();
  await withEngine(async () => {
    const stop = new AbortController();
    const { service, caseId } = await setup((found) => ({ ...full(found), review: [{ answer: reviewAnswer() }, { before: async () => stop.abort(), answer: reviewAnswer() }, { error: new ProviderError("connection_failed", "dropped") }] }));
    await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
    assert.ok(counting.opened > 0);
    assert.equal(counting.closed, counting.opened, "the draft's");
    const ready = await service.preparePlanReview(caseId, "anthropic");
    assert.ok(ready.outcome === "ready");
    const opened = counting.opened;
    for await (const event of ready.run(stop.signal)) void event;
    assert.ok(counting.opened > opened, "the stopped review opened one");
    assert.equal(counting.closed, counting.opened, "Stop");
    const events = await drain(await service.preparePlanReview(caseId, "anthropic"));
    assert.ok(events.some((event) => event.type === "plan-review-saved" && event.status === "failed"));
    assert.equal(counting.closed, counting.opened, "a failed request");
  }, counting.factory);
});

/* Complete and Correct on one field, one item or a view (item 157, PR 3) */

test("item 157, PR 3: Complete offers only her empty fields, Correct only what the AI wrote; never hours, units or the estimated date of mastery", async () => {
  for (const [part, fields] of Object.entries(FILLABLE_FIELDS)) {
    for (const field of [...fields, PLAN_NAME_FIELD[part as keyof typeof PLAN_NAME_FIELD]].filter(Boolean)) assert.doesNotMatch(String(field), /hour|unit|date/i, part + ": " + field);
  }
  const { service, caseId, read, cases } = await setup(full);
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let strategyId = "";
  await cases.changeCase(caseId, (data, _folder, now) => {
    const added = addMapItem(data, "strategies", "items", { name: claim("Visual timer"), kind: "antecedent" }, null, now);
    strategyId = added.itemId;
    return { save: added.data, value: null };
  });
  const plan = await read();
  const ai = plan.parts.strategies.items.find((item) => item.by === "ai")! as unknown as Record<string, unknown>;
  const hers = plan.parts.strategies.items.find((item) => item.id === strategyId)! as unknown as Record<string, unknown>;
  assert.ok(planCompletableFields("strategies", hers).includes("parameters"), "her empty parameters can be completed");
  assert.deepEqual(planCorrectableFields("strategies", hers), [], "nothing of hers is offered to correct");
  assert.ok(planCorrectableFields("strategies", ai).includes("name"), "the AI's strategy: its name and its filled fields");
  assert.ok(!planCorrectableFields("strategies", ai).some((field) => planCompletableFields("strategies", ai).includes(field)));
  assert.deepEqual(planCompletableFields("strategies", { ...ai, decision: "rejected" }), []);
  assert.deepEqual(planCorrectableFields("strategies", { ...ai, decision: "rejected" }), []);
});

test("item 157, PR 3: the service refuses what is not allowed before anything is sent", async () => {
  const { service, caseId, model, read } = await setup(full);
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  model.sent.length = 0;
  const entry = (await read()).parts.interventions.items.find((item) => item.by === "ai")!;
  const ask = { part: "interventions" as const, itemId: entry.id, view: null, fields: ["text"], action: "correct" as const, correction: "Shorter.", acceptedConfirmed: false };
  await assert.rejects(service.preparePlanFocus(caseId, "anthropic", { ...ask, correction: null }), /needs words|correction/i, "a Correct needs her words");
  await assert.rejects(service.preparePlanFocus(caseId, "anthropic", { ...ask, action: "complete", correction: null }), /not empty/, "Complete only on an empty field");
  await assert.rejects(service.preparePlanFocus(caseId, "anthropic", { ...ask, itemId: "hbi-999" }), /not in the plan/);
  await assert.rejects(service.preparePlanFocus(caseId, "anthropic", { ...ask, itemId: null, view: "goals", fields: [] }), /./, "a view takes no item part");
  assert.equal(model.sent.length, 0);
});

test("item 157, PR 3: Complete and Correct on her strategy save only the fields asked, join them to aiFilled, keep her name and decision; names are never sent", async () => {
  await withEngine(async () => {
    const turn: Turn = {};
    const { service, caseId, model, read, cases } = await setup((found) => ({ ...full(found), change: [turn, turn] }));
    await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
    let strategyId = "";
    await cases.changeCase(caseId, (data, _folder, now) => {
      const sheet = setClientSheet(data, { client: { firstName: "Tomás", lastName: "Ficticio" } } as ClientSheet, now)!;
      const added = addMapItem(sheet, "strategies", "items", { name: claim("Visual timer for Tomás Ficticio"), kind: "antecedent" }, null, now);
      strategyId = added.itemId;
      return { save: added.data, value: null };
    });
    const before = (await read()).parts.strategies.items.find((item) => item.id === strategyId)!;
    turn.answer = { strategies: [{ key: strategyId, name: "A name of the AI's", kind: "antecedent", functions: ["attention"], parameters: [param("Warning", "interval", "2", "min")], tracesTo: [] }], management: [], replacements: [] };
    model.sent.length = 0;
    const complete = await drain(await service.preparePlanFocus(caseId, "anthropic", { part: "strategies", itemId: strategyId, view: null, fields: ["parameters"], action: "complete", correction: null, acceptedConfirmed: false }));
    assert.ok(complete.some((event) => event.type === "plan-saved"), JSON.stringify(complete.filter((event) => event.type === "error")));
    let saved = (await read()).parts.strategies.items.find((item) => item.id === strategyId)!;
    assert.equal(saved.name?.value, "Visual timer for Tomás Ficticio", "her name, word for word");
    assert.deepEqual(saved.functions, before.functions, "a field not asked for stays");
    assert.equal(saved.parameters[0]?.value?.value, "2");
    assert.deepEqual(saved.aiFilled, ["parameters"]);
    assert.equal(saved.decision, before.decision, "her decision kept");
    assert.equal(saved.by, "her");
    // Correct on the field the AI wrote: her words, with the client's name, are de-identified too.
    turn.answer = { strategies: [{ key: strategyId, name: "x", kind: "antecedent", functions: [], parameters: [param("Warning", "interval", "1", "min")], tracesTo: [] }], management: [], replacements: [] };
    const correct = await drain(await service.preparePlanFocus(caseId, "anthropic", { part: "strategies", itemId: strategyId, view: null, fields: ["parameters"], action: "correct", correction: "One minute is enough for Tomás Ficticio.", acceptedConfirmed: false }));
    assert.ok(correct.some((event) => event.type === "plan-saved"));
    saved = (await read()).parts.strategies.items.find((item) => item.id === strategyId)!;
    assert.equal(saved.parameters[0]?.value?.value, "1");
    assert.equal(saved.name?.value, "Visual timer for Tomás Ficticio");
    assert.equal(model.sent.length, 2);
    const task = model.sent[1].prompt.task;
    assert.match(task, /<focus-item>\n\{"part":"strategies"/);
    assert.match(task, /<bcba-request>\nOne minute is enough for /);
    for (const options of model.sent) assert.doesNotMatch(options.prompt.system + JSON.stringify(options.prompt), /Ficticio|Tomás/, "her item and her words go de-identified");
    const stored = await cases.changeCase(caseId, () => ({ save: null, value: null }));
    assert.ok(stored.kind === "unchanged" || stored.kind === "saved");
    const record = JSON.stringify(stored.data);
    assert.doesNotMatch(record, /One minute is enough/, "her prompts are never stored");
  });
});

test("item 157, PR 3: 'Propose examples for this behavior' asks for that behavior only and replaces only its undecided AI examples", async () => {
  const { service, caseId, model, read } = await setup((ids) => {
    const example = (key: string, behavior: string) => ({ key, behavior, antecedent: quoted("He was asked to say his address.", [ref(ids.obs, "asked to say his address")]), response: quoted("He answered 1 of 10 trials correctly.", [ref(ids.obs, "Tomás answered 1 of 10 trials correctly")]), consequence: quoted("The trials went on.", [ref(ids.obs, "2 of 10 trials correct")]) });
    return { abc: [{ answer: { examples: [example("new-1", "beh-1"), example("new-2", "beh-2")], missing: [] } }, { answer: { examples: [example("new-1", "beh-1"), example("new-2", "beh-2")], missing: [] } }] };
  });
  await drain(await service.preparePlanDraft(caseId, "anthropic", "abc"));
  const first = (await read()).parts.abcExamples.items;
  const one = first.find((item) => item.behaviorId === "beh-1")!;
  model.sent.length = 0;
  await drain(await service.preparePlanDraft(caseId, "anthropic", "abc", "beh-2"));
  assert.match(model.sent[0].prompt.task, /Only the behavior beh-2 of the behaviors part/);
  const after = (await read()).parts.abcExamples.items.filter((item) => item.decision !== "rejected");
  assert.deepEqual(after.find((item) => item.behaviorId === "beh-1"), one, "the other behavior's example stays as it was");
  assert.equal(after.filter((item) => item.behaviorId === "beh-1").length, 1);
  assert.equal(after.filter((item) => item.behaviorId === "beh-2").length, 1, "its own undecided example replaced, not doubled");
});

/* The review of PR 3: S2 to S6 */

const viewCorrect = (view: string, correction: string, acceptedConfirmed = false) => ({ part: null, itemId: null, view, fields: [], action: "correct" as const, correction, acceptedConfirmed });
const decide = async (cases: CaseLibrary, caseId: string, part: "interventions" | "strategies" | "glossary" | "programs" | "caregiverGoals" | "abcExamples", itemId: string, decision: "accepted" | "rejected") => {
  await cases.changeCase(caseId, (data, _folder, now) => {
    const result = decidePlanItems(data, [{ part, itemId, decision }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
};

test("review of PR 3, S4 and S5: a block's Correct never reaches a strategy shared with another block; the glossary's counts only its entries", async () => {
  const { service, caseId, read } = await setup(full);
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const plan = await read();
  const shared = plan.parts.strategies.items.find((item) => item.kind === "antecedent" && item.functions.includes("escape"))!;
  const sharedPlan = { ...plan, parts: { ...plan.parts, strategies: { ...plan.parts.strategies, items: plan.parts.strategies.items.map((item) => (item.id === shared.id ? { ...item, functions: ["escape", "attention"] } : item)) } } } as PlanView;
  assert.ok(planFocusItems(plan, "fn:escape").some((entry) => entry.item.id === shared.id), "a strategy of the block alone is a target");
  for (const view of ["fn:escape", "fn:attention"]) assert.ok(!planFocusItems(sharedPlan, view).some((entry) => entry.item.id === shared.id), view + ": a shared strategy is not");
  assert.ok(planFocusItems(plan, "glossary").every((entry) => entry.part === "glossary"));
  // A glossary whose entries are all rejected offers no Correct, whatever the strategies in no block hold.
  const noEntries = { ...plan, parts: { ...plan.parts, glossary: { ...plan.parts.glossary, items: plan.parts.glossary.items.map((item) => ({ ...item, decision: "rejected" as const })) } } } as PlanView;
  assert.equal(planViewHasAiResult(noEntries, "glossary"), false);
});

test("review of PR 3, S3: Correct on the programs, the goals and the glossary changes only their AI items, by id", async () => {
  const turn: Turn = {};
  const { service, caseId, read, cases, ids } = await setup((found) => ({ ...full(found), change: [turn, turn, turn] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let plan = await read();
  const skill = plan.parts.programs.items.find((item) => item.kind === "skill")!;
  const goal = plan.parts.caregiverGoals.items[0];
  const entry = plan.parts.glossary.items.find((item) => item.strategyId === "stg-1")!;
  const other = plan.parts.glossary.items.find((item) => item.strategyId === "stg-2")!;
  await decide(cases, caseId, "glossary", other.id, "rejected");
  const base = (programsAnswer(ids, "x") as { programs: Answer[] }).programs[1];
  turn.answer = { programs: [{ ...base, key: skill.id, title: skill.title?.value, definition: "Shorter: he says his address." }], procedures: [], caregiverGoals: [], shortfall: "" };
  { const done = await drain(await service.preparePlanFocus(caseId, "anthropic", viewCorrect("programs", "Shorter definitions."))); assert.ok(done.some((event) => event.type === "plan-saved"), "programs: " + JSON.stringify(done.filter((event) => event.type !== "plan-preview" && event.type !== "plan-progress")).slice(0, 1500)); }
  turn.answer = { programs: [], procedures: [], caregiverGoals: [{ key: goal.id, kind: goal.kind, title: goal.title?.value, procedure: "The caregivers carry out every strategy daily.", baselinePercent: "0", evidence: none() }], shortfall: "" };
  { const done = await drain(await service.preparePlanFocus(caseId, "anthropic", viewCorrect("goals", "Say daily."))); assert.ok(done.some((event) => event.type === "plan-saved"), "goals: " + JSON.stringify(done.filter((event) => event.type !== "plan-preview" && event.type !== "plan-progress")).slice(0, 1500)); }
  turn.answer = { entries: [{ strategy: "stg-1", definition: "A corrected definition.", implementation: "For Tomás, the corrected way." }, { strategy: "stg-2", definition: "Not hers to change.", implementation: "For Tomás, no." }] };
  { const done = await drain(await service.preparePlanFocus(caseId, "anthropic", viewCorrect("glossary", "Plainer."))); assert.ok(done.some((event) => event.type === "plan-saved"), "glossary: " + JSON.stringify(done.filter((event) => event.type !== "plan-preview" && event.type !== "plan-progress")).slice(0, 1500)); }
  plan = await read();
  assert.equal(plan.parts.programs.items.find((item) => item.id === skill.id)!.definition?.value, "Shorter: he says his address.");
  assert.equal(plan.parts.caregiverGoals.items.find((item) => item.id === goal.id)!.procedure?.value, "The caregivers carry out every strategy daily.");
  assert.equal(plan.parts.glossary.items.find((item) => item.id === entry.id)!.definition?.value, "A corrected definition.");
  const rejected = plan.parts.glossary.items.find((item) => item.id === other.id)!;
  assert.equal(rejected.decision, "rejected");
  assert.equal(rejected.definition?.value, other.definition?.value, "a rejected entry is not the view's to change");
});

test("review of PR 3, S3: a view's Correct while she edits or accepts one of its items leaves that item as she left it", async () => {
  let meanwhile: () => Promise<void> = async () => undefined;
  const turn: Turn = { before: () => meanwhile() };
  const { service, caseId, read, cases } = await setup((found) => ({ ...full(found), change: [turn] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const escape = (await read()).parts.interventions.items.filter((item) => item.function === "escape" && item.by === "ai");
  const [edited, accepted] = [escape.find((item) => item.kind === "maladaptive")!, escape.find((item) => item.kind === "positive")!];
  turn.answer = { strategies: [], management: escape.map((item) => ({ key: item.id, function: "escape", kind: item.kind, unit: item.behaviorIds[0] ?? "", text: "AI rewrite of " + item.id + ".", strategyKeys: [], safetyFirst: item.safetyFirst })), replacements: [] };
  meanwhile = async () => {
    await cases.changeCase(caseId, (data, _folder, now) => {
      const saved = saveMapItem(data, "interventions", "items", edited.id, { text: claim("Her own words.") }, null, now);
      assert.ok(saved && saved !== "item-not-found");
      return { save: saved.data, value: null };
    });
    await decide(cases, caseId, "interventions", accepted.id, "accepted");
  };
  const events = await drain(await service.preparePlanFocus(caseId, "anthropic", viewCorrect("fn:escape", "Shorter.")));
  const saved = events.find((event) => event.type === "plan-saved") as { problems: number } | undefined;
  assert.ok(saved && saved.problems >= 2, "each item she changed is a problem, not a write");
  const after = (await read()).parts.interventions.items;
  assert.equal(after.find((item) => item.id === edited.id)!.text?.value, "Her own words.");
  const stillAccepted = after.find((item) => item.id === accepted.id)!;
  assert.equal(stillAccepted.decision, "accepted");
  assert.equal(stillAccepted.text?.value, accepted.text?.value);
  const untouched = escape.filter((item) => item.id !== edited.id && item.id !== accepted.id);
  for (const item of untouched) assert.equal(after.find((candidate) => candidate.id === item.id)!.text?.value, "AI rewrite of " + item.id + ".", "the rest of the block is corrected");
});

test("review of PR 3, S3: Complete on a part of her ABC example and Correct on the ABC view; one answer item under another key is saved into its target", async () => {
  const turn: Turn = {};
  const { service, caseId, read, cases, model } = await setup((ids) => ({
    abc: [{ answer: { examples: [{ key: "new-1", behavior: "beh-1", antecedent: quoted("He was asked to say his address.", [ref(ids.obs, "asked to say his address")]), response: quoted("He answered 1 of 10 trials correctly.", [ref(ids.obs, "Tomás answered 1 of 10 trials correctly")]), consequence: quoted("The trials went on.", [ref(ids.obs, "2 of 10 trials correct")]) }], missing: ["beh-2"] } }],
    change: [turn, turn],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "abc"));
  const ai = (await read()).parts.abcExamples.items[0];
  let herId = "";
  await cases.changeCase(caseId, (data, _folder, now) => {
    const added = addMapItem(data, "abcExamples", "items", { behaviorId: "beh-1", antecedent: claim("He was asked to say his address."), response: claim("He answered 1 of 10 trials correctly.") }, null, now);
    herId = added.itemId;
    return { save: added.data, value: null };
  });
  const obs = (await read()).parts.abcExamples.items[0].antecedent!.refs[0] as { sourceId: string };
  // Complete her consequence: the answer comes back under another key, the only item, so it is saved into her example.
  turn.answer = { examples: [{ key: "new-9", behavior: "beh-1", antecedent: quoted("Not hers to change."), response: none(), consequence: quoted("The trials went on.", [ref(obs.sourceId, "2 of 10 trials correct")]) }], missing: [] };
  const complete = await drain(await service.preparePlanFocus(caseId, "anthropic", { part: "abcExamples", itemId: herId, view: null, fields: ["consequence"], action: "complete", correction: null, acceptedConfirmed: false }));
  assert.ok(complete.some((event) => event.type === "plan-saved"), JSON.stringify(complete.filter((event) => event.type === "error")));
  assert.match(model.sent.at(-1)!.prompt.task, /# Proposing the ABC examples/);
  let hers = (await read()).parts.abcExamples.items.find((item) => item.id === herId)!;
  assert.equal(hers.consequence?.value, "The trials went on.");
  assert.equal(hers.antecedent?.value, "He was asked to say his address.", "her part, word for word");
  assert.deepEqual(hers.aiFilled, ["consequence"]);
  // Correct on the ABC view: the AI's example changes; her parts never do.
  turn.answer = { examples: [{ key: ai.id, behavior: "beh-1", antecedent: quoted("He was asked, at the table, to say his address.", [ref(obs.sourceId, "asked to say his address")]), response: quoted("He answered 1 of 10 trials correctly.", [ref(obs.sourceId, "Tomás answered 1 of 10 trials correctly")]), consequence: quoted("The trials went on.", [ref(obs.sourceId, "2 of 10 trials correct")]) }, { key: herId, behavior: "beh-1", antecedent: quoted("Rewritten."), response: quoted("Rewritten."), consequence: quoted("The trials went on.", [ref(obs.sourceId, "2 of 10 trials correct")]) }], missing: [] };
  const view = await drain(await service.preparePlanFocus(caseId, "anthropic", viewCorrect("abc", "Say where.")));
  assert.ok(view.some((event) => event.type === "plan-saved"), JSON.stringify(view.filter((event) => event.type === "error")));
  const after = (await read()).parts.abcExamples.items;
  assert.equal(after.find((item) => item.id === ai.id)!.antecedent?.value, "He was asked, at the table, to say his address.");
  hers = after.find((item) => item.id === herId)!;
  assert.equal(hers.antecedent?.value, "He was asked to say his address.");
  assert.equal(hers.response?.value, "He answered 1 of 10 trials correctly.");
});

test("review of PR 3, S2 and S6: an answer that changes nothing writes nothing and the panel says so; an item accepted after the check is not sent", async () => {
  const turn: Turn = {};
  const { service, caseId, read, cases, model } = await setup((found) => ({ ...full(found), change: [turn] }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  const entry = (await read()).parts.interventions.items.find((item) => item.function === "escape" && item.kind === "maladaptive")!;
  turn.answer = { strategies: [], management: [{ key: entry.id, function: "escape", kind: "maladaptive", unit: entry.behaviorIds[0], text: entry.text!.value, strategyKeys: [], safetyFirst: entry.safetyFirst }], replacements: [] };
  const same = await drain(await service.preparePlanFocus(caseId, "anthropic", correctItem("interventions", entry.id, "Shorter.")));
  const saved = same.find((event) => event.type === "plan-saved") as Extract<RunEvent, { type: "plan-saved" }>;
  assert.deepEqual(saved.written, [], "nothing changed, nothing written");
  let run = freshPlanRun("r", caseId, "anthropic", "change", entry.id + ":*", 0);
  run = reducePlanRun(run, saved as never, 1).next;
  assert.equal(run.written, 0, "so the panel says the AI found nothing to change");
  // She accepts it after the check and before the request reads the case: it is not sent, and stays hers to decide.
  const ready = await service.preparePlanFocus(caseId, "anthropic", { ...correctItem("interventions", entry.id, "Shorter."), acceptedConfirmed: false });
  await decide(cases, caseId, "interventions", entry.id, "accepted");
  model.sent.length = 0;
  const events = await drain(ready);
  assert.ok(events.some((event) => event.type === "error" && event.code === "accepted_meanwhile"));
  assert.equal(model.sent.length, 0);
  assert.equal((await read()).parts.interventions.items.find((item) => item.id === entry.id)!.decision, "accepted");
});
