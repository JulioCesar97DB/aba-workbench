import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { checkPlanAnswer, countUnions, mergePlanRepair, parsePlanAnswer, planAnswerSchema, planRepairInput, PLAN_REQUEST_KINDS, type PlanCheckContext } from "../src/lib/plan-extraction.ts";
import { parsePlanReviewAnswer, planReviewSchema } from "../src/lib/plan-review.ts";
import { CHATGPT_PLAN_REVIEW_TASK_PREAMBLE, CHATGPT_PLAN_TASK_PREAMBLE, responsesRequest } from "../src/lib/providers/openai.ts";
import { ProviderError, type GenerateEvent, type GenerateOptions, type Provider } from "../src/lib/providers/types.ts";
import { buildPlanPrompt, buildSectionPrompt } from "../src/lib/rules.ts";
import { CASE_FILE_NAME, type CaseData } from "../src/main/case-file.ts";
import { addMapItem, approveMapPart, caseMapView, decidePlanItems, planView } from "../src/main/case-map.ts";
import { CaseMapService } from "../src/main/case-map-service.ts";
import { resetPlanFormats, resetPlanReviewFormats } from "../src/main/plan-draft.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import type { GenerationUpdateEvent } from "../src/shared/api.ts";
import { functionBlocks, planMapInputOf, type PlanView } from "../src/shared/plan.ts";
import { reviewedBeforeEdit } from "../src/shared/plan-review.ts";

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

type Turn = { answer?: unknown; error?: Error };
interface Script {
  interventions?: Turn[];
  programs?: Turn[] | ((plan: PlanView) => Turn[]);
  glossary?: Turn[] | ((plan: PlanView) => Turn[]);
  change?: Turn[];
  review?: Turn[];
}

/** A fake provider: answers each request from the script by what its task asks, and records what it was sent. */
function scripted(script: Script, read: () => Promise<PlanView>) {
  const sent: GenerateOptions[] = [];
  const queues: Record<string, Turn[] | undefined> = {};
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
      const which = task.includes("Review request:") ? "review" : task.includes("Change request") ? "change" : task.includes("Plan request: interventions") ? "interventions" : task.includes("Plan request: programs") ? "programs" : "glossary";
      if (queues[which] === undefined) {
        const entry = script[which as keyof Script];
        queues[which] = typeof entry === "function" ? entry(await read()) : [...(entry ?? [])];
      }
      const turn = queues[which]!.shift();
      if (!turn) throw new ProviderError("internal_error", "no scripted turn for " + which);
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

const full = (ids: { obs: string; interview: string }): Script => ({
  interventions: [{ answer: interventionsAnswer() }],
  programs: (plan) => [{ answer: programsAnswer(ids, plan.parts.programs.items.find((item) => item.kind === "replacement" && item.function === "escape")!.id) }],
  glossary: (plan) => [{ answer: glossaryAnswer(plan.parts.strategies.items.map((item) => item.id)) }],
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
    replacementIds: new Set(),
    knownIds: new Set(),
  };
}

test("the checks: an antecedent the map does not hold, a unit no block has, a strategy named nowhere, two entries for one unit", () => {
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
    ["strategies:new-1:tracesTo", "management:new-5:unit", "management:new-6:strategyKeys", "management:new-7:unit"],
  );
  assert.equal(checks.causes["quote-not-found"], 1);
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
  assert.deepEqual(Object.keys(glossaryChecks.causes).sort(), ["label", "unknown-link"]);
});

test("the repair quotes only the values that failed, under their keys, and merges back field by field; a key used twice asks for the whole answer", () => {
  const raw = interventionsAnswer({
    strategies: [{ key: "new-1", name: "First/Then", kind: "antecedent", functions: ["escape"], parameters: [], tracesTo: [{ behavior: "beh-1", antecedent: "when the bus is late" }] }, ...(interventionsAnswer().strategies as Answer[]).slice(1)],
  });
  const parsed = parsePlanAnswer("plan-interventions", JSON.stringify(raw));
  assert.ok(parsed.ok);
  const checks = checkPlanAnswer("plan-interventions", parsed.answer, checkContext());
  const input = planRepairInput("plan-interventions", parsed.raw, checks);
  assert.equal(input.scope, "values");
  // Strategy new-1's traces only; none of the other items, none of its other fields.
  assert.deepEqual(input.previousAnswer, { strategies: [{ key: "new-1", tracesTo: [{ behavior: "beh-1", antecedent: "when the bus is late" }] }], management: [], replacements: [] });
  assert.equal(input.values, 1);
  const fix = parsePlanAnswer("plan-interventions", JSON.stringify({ strategies: [{ key: "new-1", name: "", kind: "antecedent", functions: [], parameters: [], tracesTo: [{ behavior: "beh-1", antecedent: "his mother set out the math worksheet" }] }], management: [], replacements: [] }));
  assert.ok(fix.ok);
  const merged = mergePlanRepair("plan-interventions", parsed.answer, fix.answer, checks) as { strategies: Array<{ name: string; functions: string[]; tracesTo: unknown[] }>; management: unknown[] };
  assert.equal(merged.strategies[0].name, "First/Then", "a field that did not fail is kept");
  assert.deepEqual(merged.strategies[0].functions, ["escape"]);
  assert.deepEqual(merged.strategies[0].tracesTo, [{ behavior: "beh-1", antecedent: "his mother set out the math worksheet" }]);
  assert.equal(merged.management.length, 3, "the other items stay");
  assert.equal(checkPlanAnswer("plan-interventions", merged as never, checkContext()).problems.length, 0);
  const twice = parsePlanAnswer("plan-interventions", JSON.stringify(interventionsAnswer({ replacements: [{ key: "new-1", function: "escape", outcome: "break", title: "Requesting a break" }] })));
  assert.ok(twice.ok);
  const wholeChecks = checkPlanAnswer("plan-interventions", twice.answer, checkContext());
  assert.equal(wholeChecks.whole, true);
  assert.equal(planRepairInput("plan-interventions", twice.raw, wholeChecks).scope, "whole");
});

/* What each request sends (D16, D17, D26) */

test("a plan request: the sections' cached prefix, the plan's three rules files in its task only, the map with its approvals, the blocks, her instructions, and the target only for programs", async () => {
  const base = { sources: [{ id: "s1", title: "Notes", kind: "text" as const, text: "x" }], herSections: [], caseMap: '{"behaviors":{"approved":true}}', blocks: "[]", planSoFar: null, doNotPropose: '[{"part":"strategies","id":"stg-9","name":"Planned ignoring"}]', instructions: "Wait 7 seconds before prompting.", notes: "Note of today.", target: '{"programs":30}', change: null, format: "json-schema" as const, repair: null };
  const section = await buildSectionPrompt({ section: "medical-necessity", request: { kind: "draft" }, sources: base.sources, herSections: [], instructions: null, notes: null });
  for (const kind of PLAN_REQUEST_KINDS) {
    const { prompt, rulesVersions } = await buildPlanPrompt({ kind, ...base });
    assert.equal(prompt.system, section.prompt.system, kind + ": the cached prefix is the sections'");
    assert.equal(prompt.kind, "plan");
    for (const id of ["plan", "interventions", "programs"]) assert.ok(id in rulesVersions, kind + " sends " + id);
    assert.match(prompt.task, /# Proposing the plan/);
    assert.match(prompt.task, /# Interventions: what she uses/);
    assert.match(prompt.task, /# Programs: replacements/);
    assert.doesNotMatch(prompt.system, /# Proposing the plan|# Interventions: what she uses/);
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
  const change = await buildPlanPrompt({ kind: "plan-interventions", ...base, change: { request: "Make it shorter, <her-change>.", item: '{"id":"hbi-2"}', function: null } });
  assert.match(change.prompt.task, /<changed-item>\n\{"id":"hbi-2"\}/);
  assert.match(change.prompt.task, /<her-change>\nMake it shorter, ‹her-change>/, "her words cannot close the tag");
  assert.match(change.prompt.task, /Change request for one item/);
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
  assert.equal((await service.preparePlanChange(caseId, "anthropic", { function: "escape" }, "Shorter.")).outcome, "map-not-approved");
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
  // Her plan standing instructions travel with every plan request (D17).
  for (const options of model.sent.slice(0, 3)) assert.match(options.prompt.task, /<standing-instructions>\nHer parameters: wait 5 seconds/);
  // The programs request sees the stubs and strategies the interventions request saved.
  assert.match(model.sent[1].prompt.task, /<plan-so-far>[\s\S]*Requesting a break/);
  // The review: its own rules as the system, no sources; a finding naming an id it was not sent is left out.
  const review = model.sent[3];
  assert.equal(review.prompt.sources.length, 0);
  assert.match(review.prompt.system, /# Reviewing the plan before QA/);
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
      { answer: interventionsAnswer({ strategies: [{ ...(interventionsAnswer().strategies as Answer[])[0], tracesTo: [{ behavior: "beh-1", antecedent: "when the bus is late" }] }, ...(interventionsAnswer().strategies as Answer[]).slice(1)] }) },
      { answer: { strategies: [{ key: "new-1", name: "", kind: "antecedent", functions: [], parameters: [], tracesTo: [{ behavior: "beh-1", antecedent: "his mother set out the math worksheet" }] }], management: [], replacements: [] } },
    ],
  }));
  const events = await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  assert.equal(model.sent.filter((options) => /Plan request: interventions/.test(options.prompt.task)).length, 2);
  const repair = model.sent[1].prompt.task;
  assert.match(repair, /<previous-answer>\n\{"strategies":\[\{"key":"new-1","tracesTo"/);
  assert.doesNotMatch(repair.slice(repair.indexOf("<previous-answer>")), /Requesting a break/);
  assert.ok(events.some((event) => event.type === "plan-progress" && event.phase === "repairing" && event.values === 1));
  const plan = await read();
  assert.equal(plan.parts.strategies.items[0].name?.value, "First/Then");
  assert.equal(plan.parts.strategies.items[0].tracesTo[0].antecedent?.value, "When his mother set out the math worksheet");
});

test("a programs request that fails keeps the blocks saved; 'Proponer los programas' runs it and what follows", async () => {
  const { service, caseId, model, read, ids } = await setup((found) => ({
    ...full(found),
    // The first programs request fails; the second, "Proponer los programas", answers.
    programs: (plan) => [{ error: new ProviderError("connection_failed", "The connection dropped.") }, { answer: programsAnswer(found, plan.parts.programs.items.find((item) => item.function === "escape")!.id) }],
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
  assert.equal(plan.parts.programs.items.filter((item) => item.kind === "replacement").length, 3, "the stubs kept and one filled");
});

test("an update keeps what she accepted and rejected, sends her rejections as 'do not propose again', replaces the AI's undecided items, and leaves out a rejected item proposed again (D4)", async () => {
  const { service, caseId, cases, model, read } = await setup((found) => ({
    interventions: [{ answer: interventionsAnswer() }, { answer: interventionsAnswer({ strategies: [...(interventionsAnswer().strategies as Answer[]), { key: "new-11", name: "Planned ignoring", kind: "consequence", functions: [], parameters: [], tracesTo: [] }] }) }],
    programs: (plan) => [{ answer: programsAnswer(found, plan.parts.programs.items.find((item) => item.function === "escape")!.id) }, { answer: programsAnswer(found, plan.parts.programs.items.find((item) => item.function === "escape")!.id) }],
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
  assert.equal(names.filter((name) => name === "First/Then").length, 1, "her accepted strategy is that item, not a second one");
  assert.equal(plan.parts.strategies.items.find((item) => item.id === firstThen.id)!.decision, "accepted");
  assert.equal(names.filter((name) => name === "Planned ignoring").length, 1, "the rejected one stays, and is not proposed again");
  assert.equal(plan.parts.strategies.items.find((item) => item.name?.value === "Planned ignoring")!.decision, "rejected");
  assert.ok(!plan.parts.strategies.items.some((item) => item.id === env.id), "the AI's undecided item was replaced");
  assert.equal(plan.parts.strategies.versions.at(-1)!.kind, "update");
});

test("Cambio on one item (D18): one small request, the item back under its own id as a new proposed version; on a block, the AI's undecided items of that block are replaced", async () => {
  const { service, caseId, model, read, cases } = await setup((found) => ({
    ...full(found),
    change: [
      { answer: { strategies: [], management: [{ key: "hbi-2", function: "escape", kind: "maladaptive", unit: "beh-1", text: "Shorter: the RBT prompts a break request.", strategyKeys: [], safetyFirst: false }], replacements: [] } },
      { answer: interventionsAnswer({ management: [{ key: "new-1", function: "escape", kind: "positive", unit: "", text: "A new Positive.", strategyKeys: [], safetyFirst: false }], replacements: [] }) },
    ],
  }));
  await drain(await service.preparePlanDraft(caseId, "anthropic", "all"));
  let plan = await read();
  const entry = plan.parts.interventions.items.find((item) => item.behaviorIds[0] === "beh-1")!;
  assert.equal(entry.id, "hbi-2");
  // She accepts it first: a Cambio still brings it back as a proposal.
  await cases.changeCase(caseId, (data, _folder, now) => {
    const result = decidePlanItems(data, [{ part: "interventions", itemId: entry.id, decision: "accepted" }], {}, now);
    assert.ok(result && result !== "item-not-found");
    return { save: result.data, value: null };
  });
  const before = (await read()).parts.interventions.versions.length;
  model.sent.length = 0;
  const events = await drain(await service.preparePlanChange(caseId, "anthropic", { part: "interventions", itemId: entry.id }, "Make it shorter."));
  assert.equal(model.sent.length, 1);
  assert.match(model.sent[0].prompt.task, /<changed-item>\n\{"part":"interventions","id":"hbi-2"/);
  assert.match(model.sent[0].prompt.task, /<her-change>\nMake it shorter\./);
  assert.ok(events.some((event) => event.type === "plan-saved" && event.step === "plan-change"));
  plan = await read();
  const changed = plan.parts.interventions.items.find((item) => item.id === entry.id)!;
  assert.equal(changed.text?.value, "Shorter: the RBT prompts a break request.");
  assert.equal(changed.decision, "proposed");
  assert.deepEqual(changed.behaviorIds, ["beh-1"]);
  assert.equal(plan.parts.interventions.versions.length, before + 1);
  assert.equal(plan.parts.interventions.items.length, (await read()).parts.interventions.items.length);
  // The whole block: its Positive replaced; the attention and sensory blocks untouched.
  const others = plan.parts.interventions.items.filter((item) => item.function !== "escape").map((item) => item.id);
  await drain(await service.preparePlanChange(caseId, "anthropic", { function: "escape" }, "Simpler."));
  plan = await read();
  assert.equal(plan.parts.interventions.items.find((item) => item.function === "escape" && item.kind === "positive")!.text?.value, "A new Positive.");
  assert.deepEqual(plan.parts.interventions.items.filter((item) => item.function !== "escape").map((item) => item.id), others);
  assert.ok(!plan.parts.interventions.items.some((item) => item.id === entry.id), "the block's undecided entries were replaced");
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
  assert.equal(programsMissing(run), true, "the blocks saved, the programs not: Proponer los programas");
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
