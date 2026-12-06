import { randomUUID } from "node:crypto";
import { cutText } from "../lib/case-map-extraction.ts";
import { JsonItemScanner } from "../lib/json-items.ts";
import {
  ANSWER_LISTS,
  checkPlanAnswer,
  containsQuote,
  mergePlanRepair,
  parsePlanAnswer,
  parsePlanItem,
  planAnswerSchema,
  planRepairInput,
  PLAN_SCHEMA_NAMES,
  PLAN_TEXT_LIMITS as T,
  refusedFormat,
  type AbcAnswer,
  type GlossaryAnswer,
  type InterventionsAnswer,
  type PlanAnswer,
  type PlanAnswerFormat,
  type PlanCheckContext,
  type PlanCheckResult,
  type PlanRef,
  type PlanRepairScope,
  type PlanRequestKind,
  type ProgramsAnswer,
  type QuotedValue,
} from "../lib/plan-extraction.ts";
import { parsePlanReviewAnswer, planReviewSchema, PLAN_REVIEW_SCHEMA_NAME, type PlanReviewFormat } from "../lib/plan-review.ts";
import type { PlanFocusPrompt } from "../lib/rules.ts";
import { generationCostUsd } from "../lib/pricing.ts";
import type { Effort, Provider, ProviderCredential, TokenUsage } from "../lib/providers/types.ts";
import type { DraftingProvider, GenerationUpdateEvent, PlanStep } from "../shared/api.ts";
import type { ClientItem } from "../shared/case-map.ts";
import { ageInYears, programTarget } from "../shared/plan-compute.ts";
import { stepWithoutNumber } from "../shared/copy-text.ts";
import { reviewFingerprints, type PlanReviewFinding } from "../shared/plan-review.ts";
import {
  emptyFieldsOf,
  functionBlocks,
  isHerPlanItem,
  acceptedAsItWas,
  isRejected,
  namedProgramWaiting,
  planCompletableFields,
  planCorrectableFields,
  planFocusItems,
  planMapInputOf,
  type FillPart,
  type FunctionBlock,
  type PlanFocus,
  type PlanPartId,
  type PlanView,
} from "../shared/plan.ts";
import type { CaseData } from "./case-file.ts";
import {
  appendMapExtraction,
  applyPlanAnswer,
  applyPlanFocus,
  caseMapSummary,
  caseMapView,
  isUndecidedAi,
  mapForPlanPrompt,
  planItemsForPrompt,
  planSummaryOf,
  planView,
  type AnswerItem,
  type MapExtractionRecord,
  nameOfPlanItem,
  type PlanAnswerPart,
  type PlanFocusPart,
} from "./case-map.ts";
import { herSectionsOf } from "./case-map-draft.ts";
import { sessionNotes } from "./case-sections.ts";
import type { CaseReader } from "./cases.ts";
import { caseCacheKey } from "./cache-key.ts";
import { assessmentContextOf, type AssessmentSummarySource } from "./assessment-context.ts";
import { outgoingSourcesOf, preparePlanRequest, preparePlanReviewRequest, privacyFor, type OutgoingSource } from "./outgoing.ts";
import { privacyFailureEvent, type OutgoingPrivacy } from "./outgoing-privacy.ts";
import { runSectionGeneration, type FinishedText } from "./section-generation.ts";

/*
 * "Proponer el plan con la IA" (the Plan step, PR 2; owner's decisions D6, D8, D10 to D19):
 * three requests, one after the other, then one review. Each is prepared by
 * src/main/outgoing.ts like every request about a case, asked for in a JSON schema the
 * provider enforces (plain JSON when a route refuses it), read with Zod, checked by code
 * (src/lib/plan-extraction.ts), repaired once for the values that failed, and saved as soon
 * as it passes, as new versions of the plan's parts, every item proposed (the BCBA's answers: "que
 * proponga todo y yo apruebo"). Items show as they arrive ("plan-preview"); nothing is saved
 * before a request's whole answer is checked. A request that fails leaves what the earlier
 * ones saved; "Proponer los programas" runs the programs request and what follows it.
 *
 * Complete and Correct (item 157, PR 3) are one small request each: one field, one item, or the AI's result in one view of the
 * plan, saved only into what the request may touch. "Revisar el plan otra vez" (D19) runs the review on its own.
 */

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

const EFFORT: Effort = "high";
/** Output caps (coordinator's answer of 2026-11-28, 2a): the map's for the two large requests. */
const MAX_OUTPUT_TOKENS: Record<PlanRequestKind | "change" | "review", number> = {
  "plan-interventions": 64_000,
  "plan-programs": 64_000,
  "plan-glossary": 32_000,
  "plan-abc": 32_000,
  change: 16_000,
  review: 16_000,
};
const PROGRESS_STEP = 1_500;
const formats = new Map<DraftingProvider, PlanAnswerFormat>();

/** For the tests: forget what the routes refused. */
export function resetPlanFormats(): void {
  formats.clear();
}

export interface PlanRunOptions {
  cases: CaseReader;
  caseId: string;
  rulesDir: string;
  providerId: DraftingProvider;
  provider: Provider;
  credential: ProviderCredential;
  model: string;
  /** The BCBA's plan standing instructions (D17): sent with every plan request. */
  instructions: string;
  signal: AbortSignal;
  log: (message: string) => void;
}

const zeroUsage: TokenUsage = { uncachedInputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, reasoningTokens: null };
function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens === null && b.reasoningTokens === null ? null : (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0),
  };
}

async function readCase(options: Pick<PlanRunOptions, "cases" | "caseId">): Promise<{ data: CaseData; folder: string } | null> {
  // Each PDF's text read first if this reader has not read it yet: only its text is sent (T9, PR 3). A reading that fails
  // leaves the PDF unread, and the request then sends nothing (T9, PR 4: fail closed).
  await options.cases.readPdfTexts?.(options.caseId).catch(() => null);
  const read = await options.cases.changeCase(options.caseId, () => ({ save: null, value: null }));
  return read.kind === "saved" || read.kind === "unchanged" ? { data: read.data, folder: read.folder } : null;
}

const unavailable: RunEvent = { type: "error", code: "case_unavailable", message: "The case could not be read.", status: null };

/** The gate (D6): the map's behaviors part approved. */
export function behaviorsApproved(data: CaseData): boolean {
  return caseMapView(data).parts.behaviors.status === "approved";
}

/* What each request owns: the AI's undecided items it replaces (proposal §2.3: an update keeps the BCBA's work). */

type Item = Record<string, unknown>;
const OWNS: Record<PlanRequestKind, Partial<Record<PlanPartId, (item: Item) => boolean>>> = {
  "plan-interventions": {
    strategies: (item) => item.kind !== "teaching",
    interventions: () => true,
    programs: (item) => item.kind === "replacement",
  },
  "plan-programs": {
    strategies: (item) => item.kind === "teaching",
    programs: (item) => item.kind !== "replacement",
    caregiverGoals: () => true,
  },
  "plan-glossary": { glossary: () => true },
  // Every undecided example of the AI is replaced by the new proposal; what the BCBA accepted, edited, added or rejected stays.
  "plan-abc": { abcExamples: () => true },
};

/* The context of a request: what it sends and what its checks read */

interface RequestContext {
  blocks: FunctionBlock[];
  check: PlanCheckContext;
  /** The BCBA's items with empty fields this request may fill (item 157), by id, with their parts: as they were when it started. */
  fill: ReadonlyMap<string, FillPart>;
  prompt: {
    herSections: Array<{ id: string; title: string; text: string }>;
    caseMap: string;
    blocks: string;
    planSoFar: string | null;
    doNotPropose: string | null;
    notes: string;
    target: string | null;
    /** The rest of the assessment, summarized by the app (item 157; src/main/assessment-context.ts), de-identified value by value when sent. */
    assessment: AssessmentSummarySource | null;
    /** "Propose examples for this behavior" (item 157, PR 3): the ABC request for one behavior only. */
    behaviorId: string | null;
  };
  sources: OutgoingSource[];
  /** The case, for the request's de-identification (its client sheet). */
  data: CaseData;
  /** Why the sources cannot be sent (a PDF not read): the request then sends nothing. */
  sourcesFailure: unknown;
  /** For the stored claims: the BCBA's sections' versions and the notes' session. */
  sectionVersions: ReadonlyMap<string, number>;
  notesSession: string | null;
  /** The map's antecedent claims by behavior id, for a strategy's traces (their refs come with them). */
  antecedents: ReadonlyMap<string, ReadonlyArray<Record<string, unknown> & { value: string }>>;
  plan: PlanView;
}

/**
 * What a focused request (Complete or Correct; item 157, PR 3) sends as the plan so far: every item not rejected of the parts its
 * request reads, but the item it works on; an item of hers is marked hers, with the fields the AI wrote in it (aiFields).
 */
function planSoFarForFocus(plan: PlanView, kind: PlanRequestKind, except: string | null): string | null {
  const out: Record<string, unknown[]> = {};
  for (const part of partsSent(kind)) {
    const items = (plan.parts[part].items as unknown as Item[]).filter((item) => !isRejected(item as { decision: string }) && item.id !== except);
    if (items.length > 0) out[part] = planItemsForPrompt(items).map((sent, index) => ({ ...(sent as Item), ...herMarks(part as FillPart, items[index]) }));
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/** An item of hers, marked so: hers, and the fields the AI wrote in it, as the answer names them. */
function herMarks(part: FillPart, item: Item): Item {
  if (!isHerPlanItem(item)) return {};
  const ai = planCorrectableFields(part, item).map((field) => ANSWER_FIELD[field] ?? field);
  return { hers: true, ...(ai.length > 0 ? { aiFields: ai } : {}) };
}

/** The key of the block's unit a management entry is for: its group, or its behaviors. */
export function unitKeyOf(blocks: readonly FunctionBlock[], entry: { function?: unknown; groupId?: unknown; behaviorIds?: unknown }): string | null {
  const block = blocks.find((candidate) => candidate.function === entry.function);
  if (!block) return null;
  const behaviors = Array.isArray(entry.behaviorIds) ? [...(entry.behaviorIds as string[])].sort().join(",") : "";
  const unit = block.units.find((candidate) => (typeof entry.groupId === "string" ? candidate.groupId === entry.groupId : [...candidate.behaviorIds].sort().join(",") === behaviors));
  return unit?.key ?? null;
}

/** What the BCBA already has in each block: "<function>:positive", "<function>:<unit key>", "<function>:replacement" (review of PR 2, finding 3). */
function coveredOf(plan: PlanView, blocks: readonly FunctionBlock[]): Set<string> {
  const covered = new Set<string>();
  const hers = (item: Item) => !isUndecidedAi(item) && !isRejected(item as { decision: string });
  for (const entry of plan.parts.interventions.items as unknown as Item[]) {
    if (!hers(entry)) continue;
    if (entry.kind === "positive") covered.add(entry.function + ":positive");
    else {
      const unit = unitKeyOf(blocks, entry);
      if (unit) covered.add(entry.function + ":" + unit);
    }
  }
  for (const program of plan.parts.programs.items as unknown as Item[]) {
    if (hers(program) && program.kind === "replacement" && typeof program.function === "string") covered.add(program.function + ":replacement");
  }
  return covered;
}

/** A replacement stub: no definition and no procedure yet. */
const isStub = (program: Item) => program.kind === "replacement" && program.definition === null && Array.isArray(program.procedure) && program.procedure.length === 0;

/** The parts whose items of the BCBA's each request may finish (item 157): the parts it answers. */
const FILLS: Record<PlanRequestKind, readonly FillPart[]> = {
  "plan-interventions": ["strategies", "interventions"],
  "plan-programs": ["programs", "caregiverGoals", "strategies"],
  "plan-glossary": ["glossary"],
  "plan-abc": ["abcExamples"],
};

/** A stored field's name in the answer, where they differ: a management entry's strategies go by keys. */
const ANSWER_FIELD: Readonly<Record<string, string>> = { strategyIds: "strategyKeys" };

/** The BCBA's items this request may fill (item 157): in the parts it answers, with an empty field the AI may fill. */
function fillOf(plan: PlanView, kind: PlanRequestKind, behaviorId: string | null = null): Map<string, FillPart> {
  const out = new Map<string, FillPart>();
  for (const part of FILLS[kind]) {
    // A strategy of the programs request is a teaching procedure: its parameters only.
    for (const item of plan.parts[part].items as unknown as Item[]) {
      if (behaviorId !== null && part === "abcExamples" && item.behaviorId !== behaviorId) continue;
      if (part === "strategies" && kind === "plan-programs" && item.kind !== "teaching") continue;
      if (part === "strategies" && kind === "plan-interventions" && item.kind === "teaching") continue;
      if (emptyFieldsOf(part, item).length > 0) out.set(String(item.id), part);
    }
  }
  return out;
}

/** The plan's items a request sends as the plan so far: every item not rejected, except the AI's undecided ones it is about to replace (unless this run wrote them). */
function planSoFarOf(plan: PlanView, kind: PlanRequestKind, writtenThisRun: ReadonlySet<string>, fill: ReadonlyMap<string, FillPart> = new Map(), behaviorId: string | null = null): string | null {
  const out: Record<string, unknown[]> = {};
  for (const part of partsSent(kind)) {
    const owns = ownsOf(kind, part, behaviorId);
    const items = (plan.parts[part].items as unknown as Item[]).filter((item) => !isRejected(item as { decision: string }) && !(owns && isUndecidedAi(item) && owns(item) && !writtenThisRun.has(String(item.id))));
    // The programs request develops the BCBA's programs named but not developed (2026-12-04): each is marked, under its id.
    const develop = kind === "plan-programs" && part === "programs";
    // The BCBA's items this request may finish (item 157) say which of their fields are empty: only those may be filled.
    if (items.length > 0)
      out[part] = planItemsForPrompt(items).map((sent, index) => {
        const item = items[index];
        const empty = fill.get(String(item.id)) === part ? emptyFieldsOf(part as FillPart, item).map((field) => ANSWER_FIELD[field] ?? field) : [];
        return { ...(sent as Item), ...(develop && namedProgramWaiting(item) ? { develop: true } : {}), ...(empty.length > 0 ? { emptyFields: empty } : {}) };
      });
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/** The plan's parts of the proposal's three requests and of a "Cambio". */
const PLAN_PROPOSAL_PARTS = ["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const;

/** The plan's parts a request sends as the plan so far and as "do not propose again": the ABC request only the examples (T6). */
function partsSent(kind: PlanRequestKind): readonly PlanPartId[] {
  return kind === "plan-abc" ? ["abcExamples"] : PLAN_PROPOSAL_PARTS;
}

/** What the BCBA rejected, as "do not propose again" (D4): each item's part, id and what names it. */
export function doNotProposeOf(plan: PlanView, kind: PlanRequestKind | "change" = "change"): string | null {
  const out: Array<{ part: string; id: string; name: string }> = [];
  for (const part of kind === "change" ? PLAN_PROPOSAL_PARTS : partsSent(kind)) {
    for (const item of plan.parts[part].items as unknown as Item[]) {
      if (!isRejected(item as { decision: string })) continue;
      const named = (item.name ?? item.title ?? item.text ?? item.definition) as { value?: string } | null | undefined;
      const abc = part === "abcExamples" ? [item.antecedent, item.response, item.consequence].map((claim) => (claim as { value?: string } | null)?.value ?? "").join(" / ") : null;
      out.push({ part, id: String(item.id), name: cutText(abc ?? named?.value ?? "", 200) });
    }
  }
  return out.length > 0 ? JSON.stringify(out) : null;
}

/** What a request owns in a part: for the ABC request of one behavior (item 157, PR 3), only that behavior's examples. */
function ownsOf(kind: PlanRequestKind, part: PlanPartId, behaviorId: string | null): ((item: Item) => boolean) | undefined {
  const owns = OWNS[kind][part];
  if (!owns || behaviorId === null || part !== "abcExamples") return owns;
  return (item) => owns(item) && item.behaviorId === behaviorId;
}

function contextOf(data: CaseData, folder: string, kind: PlanRequestKind, writtenThisRun: ReadonlySet<string>, mode: "full" | "focus" = "full", behaviorId: string | null = null): RequestContext {
  const map = caseMapView(data);
  const plan = planView(data);
  const mapInput = planMapInputOf(map);
  const blocks = functionBlocks(mapInput);
  const herSections = herSectionsOf(data);
  let sources: OutgoingSource[] = [];
  let sourcesFailure: unknown = null;
  try {
    sources = outgoingSourcesOf(data);
  } catch (error) {
    sourcesFailure = error;
  }
  const notes = sessionNotes(data);
  const behaviors = map.parts.behaviors.items as unknown as Array<{ id: string; name: { value: string } | null; antecedents?: Array<Record<string, unknown> & { value: string }> }>;
  const live = <T extends { decision: string }>(items: readonly T[]) => items.filter((item) => !isRejected(item));
  const client = map.parts.client.items[0] as unknown as ClientItem | undefined;
  const inputs = plan.parts.planInputs.items[0];
  const target = programTarget({ ageYears: ageInYears(client?.age?.value, data.clientAge ?? null), hoursText: inputs?.weeklyHours?.value, overrideText: inputs?.targetOverride?.value });
  const covered = mode === "full" ? coveredOf(plan, blocks) : new Set<string>();
  const fill = mode === "full" ? fillOf(plan, kind, behaviorId) : new Map<string, FillPart>();
  // The BCBA's entries with no text yet (item 157), by where they stand: "<function>:positive" or "<function>:<unit key>".
  const toFill = new Map<string, string>();
  for (const entry of plan.parts.interventions.items as unknown as Item[]) {
    if (fill.get(String(entry.id)) !== "interventions" || !emptyFieldsOf("interventions", entry).includes("text")) continue;
    const place = entry.kind === "positive" ? "positive" : unitKeyOf(blocks, entry);
    if (place) toFill.set(entry.function + ":" + place, String(entry.id));
  }
  return {
    blocks,
    plan,
    fill,
    sources,
    data,
    sourcesFailure,
    sectionVersions: new Map(herSections.map((section) => [section.id, section.version])),
    notesSession: data.sessionNotes?.startedAt ?? null,
    antecedents: new Map(behaviors.map((behavior) => [behavior.id, behavior.antecedents ?? []])),
    check: {
      sources: sources.map((source) => ({ id: source.id, text: source.text })),
      sections: herSections,
      notes,
      blocks,
      behaviors: new Map(behaviors.map((behavior) => [behavior.id, { name: behavior.name?.value ?? behavior.id, antecedents: (behavior.antecedents ?? []).map((claim) => claim.value) }])),
      strategyIds: new Set(live(plan.parts.strategies.items).map((item) => item.id)),
      stubIds: new Set((plan.parts.programs.items as unknown as Item[]).filter((item) => isUndecidedAi(item) && isStub(item)).map((item) => String(item.id))),
      // The BCBA's items this request may finish (item 157), by the key their answer carries, with what the BCBA left empty.
      fillFields: new Map(
        [...fill].map(([id, part]) => {
          const item = (plan.parts[part].items as unknown as Item[]).find((candidate) => candidate.id === id)!;
          return [part === "glossary" ? String(item.strategyId) : id, emptyFieldsOf(part, item).map((field) => ANSWER_FIELD[field] ?? field)] as const;
        }),
      ),
      // The BCBA's programs named but not developed (2026-12-04): the programs request develops them like stubs.
      namedIds: new Map((plan.parts.programs.items as unknown as Item[]).filter((item) => namedProgramWaiting(item)).map((item) => [String(item.id), String(item.kind)])),
      // A whole request is complete; a focused request returns only what it changes.
      complete: mode === "full" ? { covered } : null,
    },
    prompt: {
      herSections: herSections.map(({ id, title, text }) => ({ id, title, text })),
      caseMap: mapForPlanPrompt(data),
      blocks: JSON.stringify(
        blocks.map((block) => ({
          function: block.function,
          behaviors: block.behaviors.map((behavior) => ({ id: behavior.id, name: behavior.name, dangerous: behavior.dangerous })),
          units: block.units.map((unit) => ({
            key: unit.key,
            name: unit.name,
            behaviorIds: unit.behaviorIds,
            dangerous: unit.dangerous,
            // The BCBA's entry with no text yet is named to fill, not marked "hers", which means "return nothing for it" (review of item 157, N1).
            ...(toFill.has(block.function + ":" + unit.key) ? { fill: toFill.get(block.function + ":" + unit.key) } : covered.has(block.function + ":" + unit.key) ? { hers: true } : {}),
          })),
          ...(covered.has(block.function + ":positive") && !toFill.has(block.function + ":positive") ? { positiveHers: true } : {}),
          ...(toFill.has(block.function + ":positive") ? { positiveFill: toFill.get(block.function + ":positive") } : {}),
          ...(covered.has(block.function + ":replacement") ? { replacementHers: true } : {}),
        })),
      ),
      planSoFar: mode === "full" ? planSoFarOf(plan, kind, writtenThisRun, fill, behaviorId) : null,
      // The rest of the assessment (item 157): the map goes whole in <case-map> and the BCBA's final sections in <bcba-sections>.
      assessment: assessmentContextOf(data, { kind: "plan", parts: partsSent(kind) }, { map: true, sections: herSections.map((section) => section.id) }).source,
      doNotPropose: doNotProposeOf(plan, kind),
      behaviorId,
      notes,
      target:
        kind === "plan-programs"
          ? JSON.stringify({
              programs: target.target,
              rule: target.rule === "under-5" ? "about 25 programs for a child under 5" : target.rule === "hours" ? "about one program per weekly hour of 97153 the BCBA gave" : target.rule === "override" ? "the BCBA's own count for this case" : "about 30, the BCBA's usual plan, since the BCBA gave no weekly hours",
              ageYears: target.ageYears,
              weeklyHours: target.hours,
              programsHers: live(plan.parts.programs.items).filter((item) => !isUndecidedAi(item as unknown as Item)).length,
            })
          : null,
    },
  };
}

/* One request: prepared, sent, read, checked, repaired once */

interface RequestOutcome {
  answer: PlanAnswer;
  checks: PlanCheckResult;
  record: Omit<MapExtractionRecord, "id" | "at" | "run" | "kind">;
}

/**
 * One plan request with its plain-JSON resend and its repair, under one de-identification (T9, PR 4): the same placeholders for
 * every try, its engine ended when the request is done. A request that could not be de-identified sends nothing and says why.
 */
async function* request(options: PlanRunOptions, kind: PlanRequestKind, context: RequestContext, step: PlanStep, focus: PlanFocusPrompt | null, caseId: string): AsyncGenerator<RunEvent, RequestOutcome | null> {
  let privacy: OutgoingPrivacy;
  try {
    if (context.sourcesFailure) throw context.sourcesFailure;
    privacy = privacyFor(context.data);
  } catch (error) {
    const event = privacyFailureEvent(error);
    if (!event) throw error;
    yield event;
    return null;
  }
  try {
    return yield* requestWith(options, kind, context, step, focus, caseId, privacy);
  } finally {
    await privacy.close();
  }
}

/** The map's behaviors as a plan request sent them (placeholder form): their names and antecedents, by id, for the checks. */
function sentBehaviors(caseMap: unknown): Map<string, { name: string; antecedents: string[] }> {
  const valueOf = (v: unknown) => (typeof v === "string" ? v : v !== null && typeof v === "object" && typeof (v as { value?: unknown }).value === "string" ? (v as { value: string }).value : "");
  const items = ((caseMap as { behaviors?: { items?: unknown } } | null)?.behaviors?.items ?? []) as Array<Record<string, unknown>>;
  return new Map(
    (Array.isArray(items) ? items : []).map((item) => [String(item.id), { name: valueOf(item.name) || String(item.id), antecedents: (Array.isArray(item.antecedents) ? item.antecedents : []).map(valueOf) }]),
  );
}

async function* requestWith(options: PlanRunOptions, kind: PlanRequestKind, context: RequestContext, step: PlanStep, focus: PlanFocusPrompt | null, caseId: string, privacy: OutgoingPrivacy): AsyncGenerator<RunEvent, RequestOutcome | null> {
  let deidentified = false;
  let format: PlanAnswerFormat = formats.get(options.providerId) ?? "json-schema";
  let first: { answer: PlanAnswer; checks: PlanCheckResult } | null = null;
  let repair: { previousAnswer: string; problems: string[]; whole: boolean } | null = null;
  let problemsBeforeRepair: string[] = [];
  let repairScope: PlanRepairScope | null = null;
  let repairCauses: Record<string, number> = {};
  let repairValues = 0;
  const seconds: { answer: number; repair?: number } = { answer: 0 };
  let switched = false;
  let usage = zeroUsage;
  let cost: number | null = 0;
  let servedModel = options.model;
  let rulesVersions: Record<string, string> = {};
  // Checked in placeholder form; restored only now, string by string, in place (what the checks found still holds; T9, PR 4).
  const outcome = (answer: PlanAnswer, checks: PlanCheckResult, repairUsed: boolean): RequestOutcome => ({
    answer: privacy.restoreInPlace(answer),
    checks: { ...checks, problems: checks.problems.map((problem) => privacy.restore(problem)) },
    record: {
      generation: {
        provider: options.providerId,
        requestedModel: options.model,
        servedModel,
        effort: EFFORT,
        rulesVersions,
        sourcesUsed: context.sources.map(({ id, title }) => ({ id, title })),
        sectionsUsed: context.prompt.herSections.map(({ id }) => ({ id, version: context.sectionVersions.get(id) })),
        ...(options.instructions.trim() !== "" ? { instructions: options.instructions } : {}),
        ...(context.prompt.notes.trim() !== "" ? { notes: context.prompt.notes } : {}),
        deidentified,
        usage,
        costUsd: cost,
      },
      format,
      repaired: repair !== null,
      ...(repair !== null ? { repairUsed, problemsBeforeRepair: problemsBeforeRepair.map((problem) => privacy.restore(problem)), repairScope: repairScope ?? "whole", repairCauses, repairValues } : {}),
      problems: checks.problems.map((problem) => privacy.restore(problem)),
      seconds,
    },
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const phase = repair ? "repairing" : switched ? "plain-json" : "writing";
    const started = Date.now();
    yield { type: "plan-progress", step, phase, characters: 0, ...(repair ? { values: repairValues } : { arrived: 0 }) };
    let prepared;
    try {
      prepared = await preparePlanRequest({ kind, ...context.prompt, instructions: options.instructions, focus, format, repair, sources: context.sources, rulesDir: options.rulesDir, privacy });
    } catch (error) {
      options.log("A plan request could not be prepared (" + ((error as NodeJS.ErrnoException).code ?? "error") + ").");
      if (first) return outcome(first.answer, first.checks, false);
      // Not de-identified, so not sent (fail closed): the screen says why.
      yield privacyFailureEvent(error) ?? { type: "error", code: "prepare_failed", message: "The case's sources could not be read.", status: null };
      return null;
    }
    rulesVersions = prepared.rulesVersions;
    deidentified = prepared.deidentified;
    // The checks read exactly what was sent, in placeholder form.
    const sent = prepared.sent;
    context.check = {
      ...context.check,
      sources: sent.sources.map((source) => ({ id: source.id, text: source.text })),
      sections: sent.herSections,
      notes: sent.notes,
      behaviors: sentBehaviors(sent.caseMap),
      placeholders: (text) => privacy.unrestored(text).map((found) => found.text),
    };
    let finished: FinishedText | null = null;
    let failure: { code: string; message: string; status: number | null } | null = null;
    let characters = 0;
    let reported = 0;
    const scanner = repair === null ? new JsonItemScanner() : null;
    let arrived = 0;
    for await (const event of runSectionGeneration<FinishedText>({
      prepared,
      provider: options.provider,
      credential: options.credential,
      model: options.model,
      effort: EFFORT,
      maxOutputTokens: focus ? MAX_OUTPUT_TOKENS.change : MAX_OUTPUT_TOKENS[kind],
      section: "plan:" + kind,
      signal: options.signal,
      cacheKey: options.credential.kind === "chatgpt" ? caseCacheKey(caseId) : null,
      outputFormat: format === "json-schema" ? { name: PLAN_SCHEMA_NAMES[kind], schema: planAnswerSchema(kind) } : null,
      save: async (text) => text,
      // JSON: parsed, checked and repaired in placeholder form, restored only after.
      restore: "none",
    })) {
      if (event.type === "text") {
        characters += event.delta.length;
        const before = arrived;
        for (const closed of scanner?.feed(event.delta) ?? []) {
          const shown = previewOf(kind, closed.list, closed.index, closed.text, context, privacy);
          if (!shown) continue;
          arrived++;
          yield { type: "plan-preview", step, ...shown };
        }
        if (characters - reported >= PROGRESS_STEP || arrived > before) {
          reported = characters;
          yield { type: "plan-progress", step, phase, characters, ...(repair ? { values: repairValues } : { arrived }) };
        }
      } else if (event.type === "error") failure = event;
      else if (event.type === "refusal") yield event;
      else if (event.type === "done") {
        usage = addUsage(usage, event.usage);
        servedModel = event.servedModel;
        const spent = generationCostUsd(event.servedModel, event.usage, event.attempts);
        cost = cost === null || spent === null ? null : cost + spent;
      } else if (event.type === "saved") finished = event.result;
    }
    const took = Math.round((Date.now() - started) / 1000);
    if (repair) seconds.repair = (seconds.repair ?? 0) + took;
    else seconds.answer += took;
    if (options.signal.aborted) return null;
    if (failure && format === "json-schema" && !switched && repair === null && refusedFormat(failure)) {
      format = "plain-json";
      switched = true;
      formats.set(options.providerId, "plain-json");
      continue;
    }
    if (failure || !finished) {
      if (first) return outcome(first.answer, first.checks, false);
      if (failure) yield { type: "error", code: failure.code, message: failure.message, status: failure.status };
      else yield { type: "error", code: "incomplete", message: "The answer was cut short or refused, so nothing was saved.", status: null };
      return null;
    }
    const parsed = parsePlanAnswer(kind, finished.text);
    if (repair !== null) {
      if (!parsed.ok) {
        if (first) return outcome(first.answer, first.checks, false);
        yield { type: "error", code: "unreadable_answer", message: "The AI's answer could not be read, even after asking it again, so nothing was saved.", status: null };
        return null;
      }
      const answer = first ? mergePlanRepair(kind, first.answer, parsed.answer, first.checks) : parsed.answer;
      return outcome(answer, checkPlanAnswer(kind, answer, context.check), true);
    }
    if (parsed.ok) {
      const checks = checkPlanAnswer(kind, parsed.answer, context.check);
      if (checks.problems.length === 0) return outcome(parsed.answer, checks, false);
      first = { answer: parsed.answer, checks };
      problemsBeforeRepair = checks.problems;
      const input = planRepairInput(kind, parsed.raw, checks);
      repairScope = input.scope;
      repairCauses = checks.causes;
      repairValues = input.values;
      repair = { previousAnswer: JSON.stringify(input.previousAnswer), problems: checks.problems.slice(0, 40), whole: input.scope === "whole" };
    } else {
      problemsBeforeRepair = parsed.problems;
      repairScope = "whole";
      repairCauses = { unreadable: parsed.problems.length };
      repairValues = 0;
      repair = { previousAnswer: finished.text, problems: parsed.problems, whole: true };
    }
  }
  if (first) return outcome(first.answer, first.checks, false);
  yield { type: "error", code: "unreadable_answer", message: "The AI's answer could not be read, so nothing was saved.", status: null };
  return null;
}

/** The part each list of an answer fills. */
const PART_OF_LIST: Record<string, PlanPartId> = { strategies: "strategies", management: "interventions", replacements: "programs", programs: "programs", procedures: "strategies", caregiverGoals: "caregiverGoals", entries: "glossary", examples: "abcExamples" };

/** An item that arrived, read alone: its part and its title, or null when it does not read. */
function previewOf(kind: PlanRequestKind, list: string, index: number | null, text: string, context: RequestContext, privacy: OutgoingPrivacy): { part: PlanPartId; id: string; title: string } | null {
  const part = PART_OF_LIST[list];
  if (!part || index === null || !ANSWER_LISTS[kind].includes(list)) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const item = parsePlanItem(kind, list, value);
  if (!item) return null;
  let title = String(item.name ?? item.title ?? "");
  if (list === "management") {
    const block = context.blocks.find((candidate) => candidate.function === item.function);
    const unit = block?.units.find((candidate) => candidate.key === item.unit);
    title = item.kind === "positive" ? "Positive" : (unit?.name ?? String(item.unit));
  }
  if (list === "entries") {
    const strategy = context.plan.parts.strategies.items.find((candidate) => candidate.id === item.strategy);
    title = strategy?.name?.value ?? String(item.strategy);
  }
  if (list === "examples") {
    const behavior = context.check.behaviors.get(String(item.behavior));
    title = behavior?.name ?? "";
  }
  if (title.trim() === "") return null;
  // An item arrives in placeholder form, and is shown restored.
  return { part, id: "preview:" + kind + ":" + list + ":" + index, title: cutText(privacy.restore(title), 120) };
}

/* From an answer to the plan's stored shape */

const CUT_CHECK = "This text was longer than the plan allows, so it was cut: check it.";
/** A caregiver goal's baseline of 0 the sources give no evidence for (D5): kept, marked for the BCBA to check. */
export const ZERO_BASELINE_CHECK = "No earlier training of the caregivers was found in the sources: check the baseline.";
const UNFOUND_CHECK = "A quote of this value was not found word for word in what it cites: check it against the source.";
const NUMBER_CHECK = "This number is not written in the quote it cites: check it against the source.";
const TRACE_CHECK = "This antecedent was not found among the behavior's antecedents in the map: check it.";

/** A text the AI chose (the BCBA's answers: everything it proposes is a proposal until the BCBA accepts it). */
function proposedClaim(text: string, max: number): Record<string, unknown> | null {
  if (text.trim() === "") return null;
  const long = text.length > max;
  return { value: long ? cutText(text, max) : text, refs: [], origin: "proposed", check: long ? CUT_CHECK : null };
}

function storedClaims(convert: Converter) {
  return {
    quoted: (value: QuotedValue | null, max: number, check: string | null = null): Record<string, unknown> | null => {
      if (!value) return null;
      const refs = value.refs.map((ref) => convert.ref(ref));
      let flag = check;
      if (!flag && value.refs.some((ref) => convert.checks.quotes.get(ref) === "not-found")) flag = UNFOUND_CHECK;
      if (!flag && convert.checks.numbers.has(value)) flag = NUMBER_CHECK;
      const long = value.value.length > max;
      return { value: long ? cutText(value.value, max) : value.value, refs, origin: value.origin, check: long ? CUT_CHECK : flag };
    },
  };
}

interface Converter {
  checks: PlanCheckResult;
  ref: (ref: PlanRef) => Record<string, unknown>;
}

function converterOf(checks: PlanCheckResult, context: RequestContext): Converter {
  return {
    checks,
    ref: (ref) => {
      const checked = checks.quotes.get(ref) ?? "not-found";
      const quote = cutText(ref.quote, T.quote);
      if (ref.kind === "source") return { kind: "source", sourceId: ref.id, quote, checked };
      if (ref.kind === "section") {
        const version = context.sectionVersions.get(ref.id);
        return { kind: "section", sectionId: ref.id, ...(version ? { version } : {}), quote, checked };
      }
      return { kind: "note", ...(context.notesSession ? { session: context.notesSession } : {}), quote, checked };
    },
  };
}

const parameters = (list: ReadonlyArray<{ label: string; role: string; value: string; unit: string }>) =>
  list.map((parameter) => ({ label: cutText(parameter.label, T.name), role: parameter.role, value: proposedClaim(parameter.value, T.short), unit: parameter.unit }));

/** The interventions answer as the plan's parts, with each item's key. */
export function interventionsParts(answer: InterventionsAnswer, checks: PlanCheckResult, context: RequestContext): Partial<Record<PlanPartId, AnswerItem[]>> {
  void checks;
  const strategies = answer.strategies.map((strategy) => ({
    key: strategy.key,
    name: proposedClaim(strategy.name, T.name),
    kind: strategy.kind,
    functions: strategy.kind === "antecedent" ? [...new Set(strategy.functions.filter((fn) => context.blocks.some((block) => block.function === fn)))] : [],
    parameters: parameters(strategy.parameters),
    tracesTo: strategy.tracesTo
      .filter((trace) => context.antecedents.has(trace.behavior))
      .map((trace) => {
        // The map's own antecedent, with its refs: a strategy traces to what the map holds (the rubric's "strategies traced").
        const own = context.antecedents.get(trace.behavior)!.find((claim) => containsQuote(claim.value, trace.antecedent));
        return { behaviorId: trace.behavior, antecedent: own ? { value: own.value, refs: own.refs ?? [], origin: own.origin ?? "extracted", check: null } : { ...proposedClaim(trace.antecedent, T.text)!, check: TRACE_CHECK } };
      }),
  }));
  const management = answer.management.flatMap((entry) => {
    const block = context.blocks.find((candidate) => candidate.function === entry.function);
    if (!block) return [];
    const unit = entry.kind === "maladaptive" ? block.units.find((candidate) => candidate.key === entry.unit) : null;
    if (entry.kind === "maladaptive" && !unit) return [];
    return [
      {
        key: entry.key,
        function: entry.function,
        kind: entry.kind,
        // The behaviors come from the unit, computed from the map (D7), never from the AI.
        behaviorIds: unit ? [...unit.behaviorIds] : [],
        groupId: unit?.groupId ?? null,
        text: proposedClaim(entry.text, T.definition),
        strategyKeys: entry.strategyKeys,
        safetyFirst: entry.safetyFirst,
      },
    ];
  });
  const replacements = answer.replacements
    .filter((replacement) => context.blocks.some((block) => block.function === replacement.function))
    .map((replacement) => ({ key: replacement.key, kind: "replacement", title: proposedClaim(replacement.title, T.name), function: replacement.function, outcome: replacement.outcome, ...blankProgram() }));
  return { strategies, interventions: management, programs: replacements };
}

function blankProgram() {
  return {
    area: null,
    answers: [],
    definition: null,
    procedure: [],
    targets: [],
    measure: "percent-opportunities",
    parameters: [],
    baseline: { sessions: [], caregiverReport: null, caregiverPercent: null, override: null },
    mastery: { category: "general", override: null },
  };
}

/** The programs answer as the plan's parts. */
export function programsParts(answer: ProgramsAnswer, checks: PlanCheckResult, context: RequestContext): Partial<Record<PlanPartId, AnswerItem[]>> {
  const claims = storedClaims(converterOf(checks, context));
  const programs = answer.programs.map((program) => ({
    key: program.key,
    kind: program.kind,
    title: proposedClaim(program.title, T.name),
    function: program.kind === "replacement" ? program.function : null,
    outcome: program.kind === "replacement" ? program.outcome : null,
    area: program.area,
    answers: program.answers.slice(0, 30).map((value) => claims.quoted(value, T.text)!),
    definition: proposedClaim(program.definition, T.definition),
    // A step is stored without its own number: the copy numbers the steps (task 8, step 2).
    procedure: program.procedure.map((step) => proposedClaim(stepWithoutNumber(step), T.text)!),
    targets: program.targets.map((target) => proposedClaim(target, T.name)!),
    measure: program.measure,
    parameters: parameters(program.parameters),
    baseline: {
      sessions: program.baseline.sessions.map((session) => ({ date: claims.quoted(session.date, T.short), correct: claims.quoted(session.correct, T.short), opportunities: claims.quoted(session.opportunities, T.short) })),
      caregiverReport: claims.quoted(program.baseline.caregiverReport, T.text),
      // The percent the caregiver's report gives, read by the AI: the app rounds it and marks it [CHECK] (D11).
      caregiverPercent: program.baseline.caregiverReport && /^\d{1,3}$/u.test(program.baseline.caregiverPercent) ? { value: program.baseline.caregiverPercent, refs: [], origin: "ai-drafted", check: null } : null,
      override: null,
    },
    // The category only: the app sets the percent (D12).
    mastery: { category: program.mastery, override: null },
  }));
  const procedures = answer.procedures.map((procedure) => ({ key: procedure.key, name: proposedClaim(procedure.name, T.name), kind: "teaching", functions: [], parameters: parameters(procedure.parameters), tracesTo: [] }));
  const goals = answer.caregiverGoals.map((goal) => ({
    key: goal.key,
    kind: goal.kind,
    title: proposedClaim(goal.title, T.name),
    procedure: proposedClaim(goal.procedure, T.definition),
    // 0%, or 10% or 20% with what shows the earlier training, marked for the BCBA (programs.md).
    // A 0 with no evidence is still a number the sources did not give: 0 plus [CHECK] (D5; review of item 157, M1).
    baselinePercent: {
      value: goal.baselinePercent,
      refs: goal.evidence ? goal.evidence.refs.map((ref) => converterOf(checks, context).ref(ref)) : [],
      origin: goal.baselinePercent === "0" ? "proposed" : "ai-drafted",
      check: goal.baselinePercent !== "0" ? "Earlier training read from the sources (" + cutText(goal.evidence?.value ?? "", 200) + "): check the baseline." : goal.evidence?.value ? null : ZERO_BASELINE_CHECK,
    },
    masteryOverride: null,
  }));
  return { programs, strategies: procedures, caregiverGoals: goals };
}

/** The glossary answer as the plan's part: an entry for a strategy that has an undecided entry of the AI takes its id. `forChange`: a focused request on an entry the BCBA decided keeps it (review of PR 2, finding 4). */
export function glossaryParts(answer: GlossaryAnswer, context: RequestContext, forChange = false): Partial<Record<PlanPartId, AnswerItem[]>> {
  const existing = context.plan.parts.glossary.items;
  const entries = answer.entries
    .filter((entry) => context.check.strategyIds.has(entry.strategy))
    .map((entry, index) => {
      // The BCBA's entry with an empty field (item 157) takes the AI's under its id; only what the BCBA left empty is filled.
      const hers = forChange ? undefined : existing.find((item) => item.strategyId === entry.strategy && context.fill.get(item.id) === "glossary");
      const previous = existing.find((item) => item.strategyId === entry.strategy && isUndecidedAi(item as unknown as Item));
      return { key: hers?.id ?? previous?.id ?? "new-g" + (index + 1), strategyId: entry.strategy, definition: proposedClaim(entry.definition, T.text), implementation: proposedClaim(entry.implementation, T.definition) };
    })
    // An entry for a strategy that already has one the BCBA decided or wrote is left out, unless it is the BCBA's to finish: the BCBA's entry stays.
    .filter((entry) => forChange || context.fill.get(entry.key) === "glossary" || !existing.some((item) => item.strategyId === entry.strategyId && !isUndecidedAi(item as unknown as Item) && !isRejected(item)));
  return { glossary: entries };
}

/** The ABC answer as the plan's part (T6): every part of an example keeps the quotes it was taken from; an example of a behavior not in the map is left out. */
export function abcParts(answer: AbcAnswer, checks: PlanCheckResult, context: RequestContext, focused = false): Partial<Record<PlanPartId, AnswerItem[]>> {
  const claims = storedClaims(converterOf(checks, context));
  const examples = answer.examples
    // An example of the BCBA's to finish keeps only the parts it was asked for: the parts the BCBA wrote stay (review of item 157, S2). A
    // focused request takes only the fields asked for, so its example may leave the others out (review of PR 3).
    .filter((example) => context.check.behaviors.has(example.behavior) && ((example.antecedent && example.response && example.consequence) || focused || context.fill.get(example.key) === "abcExamples"))
    .map((example) => ({
      key: example.key,
      behaviorId: example.behavior,
      antecedent: claims.quoted(example.antecedent, T.text),
      response: claims.quoted(example.response, T.text),
      consequence: claims.quoted(example.consequence, T.text),
    }));
  return { abcExamples: examples };
}

function partsOf(kind: PlanRequestKind, answer: PlanAnswer, checks: PlanCheckResult, context: RequestContext, focused = false) {
  return kind === "plan-interventions"
    ? interventionsParts(answer as InterventionsAnswer, checks, context)
    : kind === "plan-programs"
      ? programsParts(answer as ProgramsAnswer, checks, context)
      : kind === "plan-abc"
        ? abcParts(answer as AbcAnswer, checks, context, focused)
        : glossaryParts(answer as GlossaryAnswer, context, focused);
}

/* The runs */

const KINDS: readonly PlanRequestKind[] = ["plan-interventions", "plan-programs", "plan-glossary"];

/**
 * The whole proposal (D8): the three requests, each saved as soon as it passes, then the review. \`from\` "programs" starts at
 * the programs request; "abc" is "Proponer ejemplos ABC" (T6), its own request outside the proposal, with no review.
 */
export async function* runPlanDraft(options: PlanRunOptions & { from?: "all" | "programs" | "glossary" | "abc"; behaviorId?: string | null }): AsyncGenerator<RunEvent> {
  // "Propose examples for this behavior" (item 157, PR 3): the ABC request for one behavior; it replaces only that behavior's undecided examples of the AI.
  const behaviorId = options.from === "abc" ? (options.behaviorId ?? null) : null;
  const run = randomUUID();
  const written = new Set<string>();
  const kinds: readonly PlanRequestKind[] = options.from === "abc" ? ["plan-abc"] : options.from === "programs" ? KINDS.slice(1) : options.from === "glossary" ? KINDS.slice(2) : KINDS;
  for (const kind of kinds) {
    const current = await readCase(options);
    if (!current) return void (yield unavailable);
    const context = contextOf(current.data, current.folder, kind, written, "full", behaviorId);
    const outcome: RequestOutcome | null = yield* request(options, kind, context, kind, null, options.caseId);
    if (!outcome || options.signal.aborted) return;
    const items = partsOf(kind, outcome.answer, outcome.checks, context);
    if (behaviorId !== null) items.abcExamples = (items.abcExamples ?? []).filter((example) => example.behaviorId === behaviorId);
    const parts: Partial<Record<PlanPartId, PlanAnswerPart>> = {};
    // An answer that still leaves a unit, a block's Positive or its replacement out after its repair keeps the earlier proposal (review of PR 2, finding 7; round 2, finding 1).
    const incoming = new Set((items.interventions ?? []).map((entry) => nameOfPlanItem("interventions", entry)));
    const replaced = new Set((items.programs ?? []).filter((program) => program.kind === "replacement").map((program) => String(program.function)));
    const kept = (part: PlanPartId, item: Item) =>
      kind === "plan-interventions" &&
      ((part === "interventions" &&
        (item.kind === "positive" ? context.blocks.some((block) => block.function === item.function) : unitKeyOf(context.blocks, item) !== null) &&
        !incoming.has(nameOfPlanItem("interventions", item))) ||
        (part === "programs" && context.blocks.some((block) => block.function === item.function) && !replaced.has(String(item.function))));
    for (const [part, list] of Object.entries(items) as Array<[PlanPartId, AnswerItem[]]>) {
      const owns = ownsOf(kind, part, behaviorId);
      // A part written earlier in this run is joined, never replaced (the programs fill the interventions' stubs).
      parts[part] = { items: list, owns: (item) => !written.has(item.id) && (owns ? owns(item) : false) && !kept(part, item) };
    }
    // The BCBA's items with empty fields, as they were when the request started (item 157; 2026-12-04's named programs): checked again when it saves.
    const fillable = new Map(
      [...context.fill].map(([id, part]) => [id, { part, before: JSON.stringify((context.plan.parts[part].items as unknown as Item[]).find((item) => item.id === id)) }] as const),
    );
    const shortfall = kind === "plan-programs" ? (outcome.answer as ProgramsAnswer).shortfall : "";
    const record: MapExtractionRecord = { id: randomUUID(), kind, at: "", run, ...outcome.record, ...(shortfall ? { shortfall: cutText(shortfall, T.text) } : {}) };
    let writtenParts: PlanPartId[] = [];
    let problems = 0;
    const saved = await options.cases.changeCase(options.caseId, (data, _folder, now) => {
      const toApply = { ...parts };
      if (fillable.size > 0) {
        // Only an item of the BCBA's still exactly as it was is filled: one the BCBA rejected, removed, edited, decided or finished meanwhile
        // stays as the BCBA left it, and the AI's version of it is not added either (review of item 156, M1; item 157, every kind).
        const stored = planView(data);
        for (const [part, answer] of Object.entries(toApply) as Array<[PlanPartId, PlanAnswerPart]>) {
          const mine = [...fillable].filter(([, entry]) => entry.part === part);
          if (mine.length === 0) continue;
          const now = stored.parts[part].items as unknown as Item[];
          const fill = new Set(mine.filter(([id, entry]) => JSON.stringify(now.find((item) => item.id === id)) === entry.before).map(([id]) => id));
          toApply[part] = { ...answer, items: answer.items.filter((item) => !fillable.has(String(item.key)) || fill.has(String(item.key))), fill };
        }
      }
      const applied = applyPlanAnswer(data, toApply, { ...record, at: now }, now);
      writtenParts = applied.written;
      problems = applied.problems.length;
      for (const id of applied.ids.values()) written.add(id);
      return { save: applied.data, value: null };
    });
    if (saved.kind === "unavailable") return void (yield unavailable);
    yield { type: "plan-saved", step: kind, result: savedResult(saved), written: writtenParts, problems, ...(kind === "plan-programs" ? { shortfall: shortfall || null } : {}) };
    if (saved.kind === "failed") return;
  }
  if (options.signal.aborted || options.from === "abc") return;
  yield* runPlanReview({ ...options, run });
}

function savedResult(saved: { kind: "saved" | "unchanged"; data: CaseData } | { kind: "failed"; outcome: "not-saved" | "case-full" }) {
  return saved.kind === "failed"
    ? { outcome: saved.outcome }
    : { outcome: "saved" as const, map: caseMapView(saved.data), summary: caseMapSummary(saved.data), version: null, itemId: null, plan: planView(saved.data), planSummary: planSummaryOf(saved.data) };
}

/** Which request a focused request on an item goes as: a teaching procedure is the programs request's, as is a caregiver goal. */
function focusKindOf(part: FillPart, item: Item): PlanRequestKind {
  if (part === "strategies") return item.kind === "teaching" ? "plan-programs" : "plan-interventions";
  if (part === "interventions") return "plan-interventions";
  if (part === "programs" || part === "caregiverGoals") return "plan-programs";
  return part === "glossary" ? "plan-glossary" : "plan-abc";
}

/** The request a view's correction goes as, the view in words for the prompt, and which items of each part it may change or add. */
function viewSpec(view: string): { kind: PlanRequestKind; words: string; parts: Partial<Record<FillPart, (item: Item) => boolean>> } {
  if (view.startsWith("fn:")) {
    const fn = view.slice(3);
    return {
      kind: "plan-interventions",
      words: `the ${fn} block (its preventive strategies, its Positive paragraph, its Maladaptive entries and its replacement programs)`,
      parts: {
        strategies: (item) => item.kind === "antecedent" && Array.isArray(item.functions) && (item.functions as string[]).includes(fn),
        interventions: (item) => item.function === fn,
        programs: (item) => item.kind === "replacement" && item.function === fn,
      },
    };
  }
  if (view === "programs") return { kind: "plan-programs", words: "the programs (replacement and skill acquisition)", parts: { programs: () => true } };
  if (view === "goals") return { kind: "plan-programs", words: "the caregiver goals", parts: { caregiverGoals: () => true } };
  if (view === "glossary") return { kind: "plan-glossary", words: "the glossary entries", parts: { glossary: () => true } };
  // A new example comes whole: a correction never adds one with a part missing.
  return { kind: "plan-abc", words: "the ABC examples", parts: { abcExamples: (item) => Boolean(item.antecedent && item.response && item.consequence) } };
}

/** The item a focused request is about, as the prompt sends it: values with its id and part, marked hers with the AI's fields, and the empty fields to complete. */
function focusItemOf(part: FillPart, item: Item, completable: readonly string[]): string {
  const sent = planItemsForPrompt([item])[0] as Item;
  const empty = completable.map((field) => ANSWER_FIELD[field] ?? field);
  return JSON.stringify({ part, ...sent, ...herMarks(part, item), ...(empty.length > 0 ? { emptyFields: empty } : {}) });
}

/**
 * Complete or Correct on the plan (item 157, PR 3; the owner's decisions of 5 and 6 Dec 2026): one small request with the whole
 * context, on one field, one item, or the AI's result in one view.
 * - Saved only into the fields its action may touch (`planCompletableFields`, `planCorrectableFields`): never a field of hers.
 * - Only into an item exactly as it was when the request started: her edit or decision meanwhile wins ("item_changed" for an item).
 * - In an item of hers each field changed joins `aiFilled`, her decision kept (D1); an item of the AI's she accepted as it was is a
 *   proposal again (D3, confirmed before it starts). A view's correction may add what it asks for, as the AI's proposals.
 * - The result is a new version of each part it changes. Her correction is sent de-identified and never stored: the record names
 *   only what was asked (part, item, view, fields, action).
 */
/** What a correction may save in an item: the fields the AI wrote and, in an item wholly the AI's, its empty fields too (a link it left out, say). */
function correctionSaves(part: FillPart, item: Item): string[] {
  const written = planCorrectableFields(part, item);
  return isHerPlanItem(item) ? written : [...new Set([...written, ...planCompletableFields(part, item, true)])];
}

export async function* runPlanFocus(options: PlanRunOptions & { focus: PlanFocus }): AsyncGenerator<RunEvent> {
  const current = await readCase(options);
  if (!current) return void (yield unavailable);
  const focus = options.focus;
  const plan = planView(current.data);
  const record = (outcome: RequestOutcome): MapExtractionRecord => ({
    id: randomUUID(),
    kind: "plan-change",
    at: "",
    run: randomUUID(),
    ...outcome.record,
    // What was asked, never her words (the owner's decision of 5 Dec 2026).
    focus: { part: focus.part, itemId: focus.itemId, view: focus.view, fields: [...focus.fields], action: focus.action },
  });
  const parts: Partial<Record<PlanPartId, PlanFocusPart>> = {};
  let outcome: RequestOutcome | null;
  if (focus.itemId !== null && focus.part !== null) {
    const part = focus.part;
    const item = (plan.parts[part].items as unknown as Item[]).find((candidate) => candidate.id === focus.itemId);
    if (!item) return void (yield { type: "error", code: "item_not_found", message: "The item is no longer in the plan.", status: null });
    // Checked again on the item as read now (review of PR 3, S6): accepted as it was since she asked, it asks first again.
    if (acceptedAsItWas(item) && !focus.acceptedConfirmed) return void (yield { type: "error", code: "accepted_meanwhile", message: "You accepted the item before the AI started, so nothing was sent.", status: null });
    const allowed = focus.action === "complete" ? planCompletableFields(part, item, focus.fields.length > 0) : planCorrectableFields(part, item);
    const fields = focus.fields.length > 0 ? allowed.filter((field) => focus.fields.includes(field)) : allowed;
    if (fields.length === 0) return void (yield { type: "error", code: "item_changed", message: "The item changed: nothing is left for the AI to do there.", status: null });
    const kind = focusKindOf(part, item);
    const context = contextOf(current.data, current.folder, kind, new Set(), "focus");
    context.prompt.planSoFar = planSoFarForFocus(plan, kind, String(item.id));
    // The checks require of the item only the fields asked for: the app takes nothing else from it.
    context.check = { ...context.check, fillFields: new Map([[part === "glossary" ? String(item.strategyId) : String(item.id), fields.map((field) => ANSWER_FIELD[field] ?? field)]]), focusFields: fields.map((field) => ANSWER_FIELD[field] ?? field) };
    const prompt: PlanFocusPrompt = {
      action: focus.action,
      item: focusItemOf(part, item, focus.action === "complete" && focus.fields.length === 0 ? fields : []),
      view: null,
      fields: focus.fields.length > 0 ? fields.map((field) => ANSWER_FIELD[field] ?? field) : [],
      correction: focus.correction,
    };
    outcome = yield* request(options, kind, context, "plan-change", prompt, options.caseId);
    if (!outcome || options.signal.aborted) return;
    const all = partsOf(kind, outcome.answer, outcome.checks, context, true)[part] ?? [];
    // The item under its id; or the only item of its list when the answer gave it another key.
    const candidates = all.some((candidate) => candidate.key === item.id) || all.length !== 1 ? all : [{ ...all[0], key: String(item.id) }];
    const saves = focus.action === "correct" && focus.fields.length === 0 ? correctionSaves(part, item) : fields;
    parts[part] = { items: candidates, targets: new Map([[String(item.id), { fields: saves, before: JSON.stringify(item) }]]), addNew: null };
  } else {
    const spec = viewSpec(focus.view ?? "");
    const context = contextOf(current.data, current.folder, spec.kind, new Set(), "focus");
    context.prompt.planSoFar = planSoFarForFocus(plan, spec.kind, null);
    outcome = yield* request(options, spec.kind, context, "plan-change", { action: "correct", item: null, view: spec.words, fields: [], correction: focus.correction }, options.caseId);
    if (!outcome || options.signal.aborted) return;
    const all = partsOf(spec.kind, outcome.answer, outcome.checks, context, true);
    const inView = planFocusItems(plan, focus.view ?? "");
    for (const [name, belongs] of Object.entries(spec.parts) as Array<[FillPart, (item: Item) => boolean]>) {
      const targets = new Map<string, { fields: readonly string[]; before: string }>();
      for (const entry of inView) {
        if (entry.part !== name) continue;
        // An item she accepted as it was is changed only if she confirmed it (D3; review of PR 3, S6).
        if (acceptedAsItWas(entry.item) && !focus.acceptedConfirmed) continue;
        const fields = planCorrectableFields(name, entry.item).length > 0 ? correctionSaves(name, entry.item) : [];
        if (fields.length > 0) targets.set(entry.item.id, { fields, before: JSON.stringify(entry.item) });
      }
      // Every item of the answer goes to the save: a target by key or name, a shared item by its name (its id kept), or new if it belongs here.
      const items = all[name] ?? [];
      if (items.length > 0 || targets.size > 0) parts[name] = { items, targets, addNew: belongs };
    }
  }
  const saving = record(outcome);
  let writtenParts: PlanPartId[] = [];
  let problems = 0;
  let changedMeanwhile = false;
  const saved = await options.cases.changeCase(options.caseId, (data, _folder, now) => {
    if (focus.itemId !== null && focus.part !== null) {
      // Her edit or decision wins: the item must be as it was when the request started.
      const stored = (planView(data).parts[focus.part].items as unknown as Item[]).find((candidate) => candidate.id === focus.itemId);
      if (!stored || JSON.stringify(stored) !== parts[focus.part]!.targets.get(focus.itemId)!.before) {
        changedMeanwhile = true;
        return { save: null, value: null };
      }
    }
    const applied = applyPlanFocus(data, parts, { ...saving, at: now }, now);
    writtenParts = applied.written;
    problems = applied.problems.length;
    return { save: applied.data, value: null };
  });
  if (saved.kind === "unavailable") return void (yield unavailable);
  if (changedMeanwhile) return void (yield { type: "error", code: "item_changed", message: "The item changed while the AI worked on it, so nothing was replaced.", status: null });
  yield { type: "plan-saved", step: "plan-change", result: savedResult(saved), written: writtenParts, problems };
}

/* The review (D19) */

const reviewFormats = new Map<DraftingProvider, PlanReviewFormat>();
export function resetPlanReviewFormats(): void {
  reviewFormats.clear();
}

/** What the review is sent: the behaviors' definitions, and the plan's items not rejected, values only, with the blocks' units named. */
export function reviewInputOf(data: CaseData) {
  const map = caseMapView(data);
  const plan = planView(data);
  const blocks = functionBlocks(planMapInputOf(map));
  const dangerous = new Set(blocks.flatMap((block) => block.behaviors.filter((behavior) => behavior.dangerous).map((behavior) => behavior.id)));
  const behaviors = (map.parts.behaviors.items as unknown as Array<Record<string, unknown> & { id: string }>).map((behavior) => {
    const text = (claim: unknown) => (claim as { value?: string } | null)?.value ?? "";
    const fn = behavior.function as { primary: string[]; secondary: string[] };
    return { id: behavior.id, name: text(behavior.name), definition: text(behavior.definition), onset: text(behavior.onset), offset: text(behavior.offset), functions: { primary: fn.primary, secondary: fn.secondary }, dangerous: dangerous.has(behavior.id) };
  });
  const live = (part: "strategies" | "interventions" | "programs" | "glossary") => planItemsForPrompt((plan.parts[part].items as unknown as Item[]).filter((item) => !isRejected(item as { decision: string })));
  return {
    behaviors,
    plan: {
      blocks: blocks.map((block) => ({ function: block.function, units: block.units.map((unit) => ({ key: unit.key, name: unit.name, behaviorIds: unit.behaviorIds, dangerous: unit.dangerous })) })),
      strategies: live("strategies"),
      management: live("interventions"),
      programs: live("programs"),
      glossary: live("glossary"),
    },
    ids: {
      behaviors: new Set(behaviors.map((behavior) => behavior.id)),
      functions: new Set<string>(blocks.map((block) => block.function)),
      items: new Set((["strategies", "interventions", "programs", "glossary"] as const).flatMap((part) => plan.parts[part].items.filter((item) => !isRejected(item)).map((item) => item.id))),
    },
    fingerprints: reviewFingerprints(plan),
  };
}

/** One review of the plan: its progress ("plan-review") and, once its record is saved, the plan ("plan-review-saved"). A failed review is recorded too; it never fails the proposal. */
export async function* runPlanReview(options: Omit<PlanRunOptions, "instructions"> & { instructions?: string; run?: string }): AsyncGenerator<RunEvent> {
  const current = await readCase(options);
  if (!current) return void (yield unavailable);
  const input = reviewInputOf(current.data);
  if (input.ids.items.size === 0) return void (yield { type: "error", code: "nothing_to_review", message: "The plan has no items to review yet.", status: null });
  let format: PlanReviewFormat = reviewFormats.get(options.providerId) ?? "json-schema";
  let usage = zeroUsage;
  let cost: number | null = 0;
  let servedModel = options.model;
  let rulesVersions: Record<string, string> = {};
  let failure: string | null = null;
  let findings: PlanReviewFinding[] = [];
  const problems: string[] = [];
  const started = Date.now();
  let deidentified = false;
  /** One de-identification for the review and its plain-JSON resend. */
  let privacy: OutgoingPrivacy | null = null;
  // Ended however the loop ends: a Stop, a throw or the record (review round 1 of PR 4, S3).
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      yield { type: "plan-review", phase: format === "json-schema" ? "reviewing" : "plain-json" };
      let prepared;
      try {
        privacy ??= privacyFor(current.data);
        prepared = await preparePlanReviewRequest({ behaviors: input.behaviors, plan: input.plan, format, rulesDir: options.rulesDir, privacy });
      } catch (error) {
        options.log("The plan review could not be prepared (" + ((error as NodeJS.ErrnoException).code ?? "error") + ").");
        // Not de-identified, so not sent (fail closed): recorded with why.
        failure = privacyFailureEvent(error)?.code ?? "prepare_failed";
        break;
      }
      rulesVersions = prepared.rulesVersions;
      deidentified = prepared.deidentified;
      let finished: FinishedText | null = null;
      let error: { code: string; message: string } | null = null;
      let refused = false;
      for await (const event of runSectionGeneration<FinishedText>({
        prepared,
        provider: options.provider,
        credential: options.credential,
        model: options.model,
        effort: EFFORT,
        maxOutputTokens: MAX_OUTPUT_TOKENS.review,
        section: "plan:plan-review",
        signal: options.signal,
        cacheKey: options.credential.kind === "chatgpt" ? caseCacheKey(options.caseId) : null,
        outputFormat: format === "json-schema" ? { name: PLAN_REVIEW_SCHEMA_NAME, schema: planReviewSchema() } : null,
        save: async (text) => text,
        restore: "none",
      })) {
        if (event.type === "error") error = event;
        else if (event.type === "refusal") refused = true;
        else if (event.type === "done") {
          usage = addUsage(usage, event.usage);
          servedModel = event.servedModel;
          const spent = generationCostUsd(event.servedModel, event.usage, event.attempts);
          cost = cost === null || spent === null ? null : cost + spent;
        } else if (event.type === "saved") finished = event.result;
      }
      if (options.signal.aborted) return;
      if (error && format === "json-schema" && attempt === 0 && refusedFormat(error)) {
        format = "plain-json";
        reviewFormats.set(options.providerId, "plain-json");
        continue;
      }
      if (error) {
        failure = error.code || "error";
        break;
      }
      if (refused || !finished) {
        failure = refused ? "refused" : "incomplete";
        break;
      }
      const parsed = parsePlanReviewAnswer(finished.text, input.ids);
      if (!parsed.ok) {
        failure = "unreadable_answer";
        problems.push(...parsed.problems);
        break;
      }
      // Read in placeholder form (the ids are the app's), then restored string by string.
      findings = prepared.privacy.restoreInPlace(parsed.findings);
      if (parsed.dropped > 0) problems.push(parsed.dropped + " findings named a behavior or an item the review was not sent, or gave no reason, and were left out.");
      break;
    }
  } finally {
    await (privacy as OutgoingPrivacy | null)?.close();
  }
  const record: MapExtractionRecord = {
    id: randomUUID(),
    kind: "plan-review",
    at: "",
    run: options.run ?? randomUUID(),
    generation: { provider: options.providerId, requestedModel: options.model, servedModel, effort: EFFORT, rulesVersions, deidentified, usage, costUsd: cost },
    format,
    repaired: false,
    problems,
    seconds: { answer: Math.round((Date.now() - started) / 1000) },
    review: { status: failure ? "failed" : "done", failure, fingerprints: input.fingerprints, findings },
  };
  const saved = await options.cases.changeCase(options.caseId, (data, _folder, now) => ({ save: appendMapExtraction(data, { ...record, at: now }), value: null }));
  if (saved.kind === "unavailable") return void (yield unavailable);
  yield { type: "plan-review-saved", result: savedResult(saved), status: failure ? "failed" : "done", findings: findings.length };
}
