import { z } from "zod";
import type { Provider, ProviderCredential } from "../lib/providers/types.ts";
import type { DraftingProvider, GenerationUpdateEvent, GetCaseMapResult, GetPlanResult, HbiIntroResult, MapSaveResult, PlanCopyResult, StartSectionResult } from "../shared/api.ts";
import {
  DECIDED_PARTS,
  FILL_PARTS,
  FILLABLE_FIELDS,
  PLAN_FOCUS_VIEWS,
  PLAN_NAME_FIELD,
  PLAN_PARTS,
  acceptedAsItWas,
  fingerprint,
  functionBlocks,
  isPlanPartId,
  isRejected,
  planCompletableFields,
  planCorrectableFields,
  planMapInputOf,
  planViewHasAccepted,
  planViewHasAiResult,
  type PlanFocus,
  type PlanPartId,
} from "../shared/plan.ts";
import { MAX_REQUEST_LENGTH } from "../shared/section-text.ts";
import { caseCopyGroups, copiedFieldsText, planItemNames } from "../shared/plan-copy.ts";
import { reportCopyGroups } from "../shared/report-copy.ts";
import { textToCopy } from "./case-sections.ts";
import { confirmedMissingOf, missingToConfirm, withoutCopyNotes } from "../shared/copy-text.ts";
import { rememberHbiIntro } from "./hbi-intro.ts";
import { reviewNotes } from "../shared/section-text.ts";
import { defaultModel } from "../shared/models.ts";
import { addMapRunUnits, runMapDraft } from "./case-map-draft.ts";
import { runDefinitionReview } from "./definition-review.ts";
import { behaviorsApproved, runPlanDraft, runPlanFocus, runPlanReview } from "./plan-draft.ts";
import { PLAN_JUDGE_SCHEMA_NAME, PlanJudgeInputSchema, planJudgeAnswerSchema } from "../lib/plan-judge.ts";
import { ageInYears, programTarget } from "../shared/plan-compute.ts";
import { caseCacheKey } from "./cache-key.ts";
import { preparePlanJudgeRequest, prepareTextAssistRequest, privacyFor, type PreparedRequest } from "./outgoing.ts";
import { keepsHerLines, numbersAreHers, assistLines, MAX_ASSIST_TEXT_LENGTH, type TextAssistInput, type TextAssistResult } from "../shared/text-assist.ts";
import { privacyFailureEvent } from "./outgoing-privacy.ts";
import { runSectionGeneration } from "./section-generation.ts";
import { runAiReview } from "./ai-review.ts";
import type { InstructionsStore } from "./instructions.ts";
import { isMapPartId, isMapUnitId, MAP_FILLABLE_FIELDS, MAP_ITEM_ID, MAP_PARTS, MAP_UNITS, MAX_MAP_CORRECTION, mapCompletableFields, mapCorrectableFields, mapFillListOf, type ClientItem, type MapCollection, type MapFocus, type MapRunRequest } from "../shared/case-map.ts";
import type { CaseData } from "./case-file.ts";
import { addMapItem, approveMapPart, caseMapSummary, caseMapView, decideMapFields, decidePlanItems, mapForPlanPrompt, markPlanCopied, planItemsForPrompt, planSummaryOf, planView, removeMapItem, saveMapItem, setMapPartVersion, type PartId } from "./case-map.ts";
import type { CaseReader } from "./cases.ts";
import { ANSWER_KINDS, OPEN_ITEM_LIMITS } from "../shared/open-items.ts";
import { answerOpenItem, type AnswerEditing, type OpenItemAnswerInput } from "./open-items.ts";

/*
 * The case map, as the interface reaches it (src/main/ipc.ts): reading it, the BCBA's changes to
 * an item or a group as the BCBA types, adding and removing them, going back to a version of a
 * part, and approving a part. No AI here (step 1, pull request 1). Every argument from the
 * interface is checked here; the changes themselves are pure functions in case-map.ts.
 * Nothing here imports Electron, so it is unit-tested.
 */

/** What an item's text may weigh: the form the BCBA types in, as JSON. Far above any item the limits allow. */
export const MAX_MAP_ITEM_JSON = 400_000;

const CollectionSchema = z.enum(["items", "groups"]);
const ItemIdSchema = z.string().regex(MAP_ITEM_ID);
const EditingSchema = z.int().min(1).max(1_000_000).nullable();
const VersionSchema = z.int().min(1).max(1_000_000);
const ApproveSchema = VersionSchema.nullable();
/** The BCBA's editing pass of each part an answer may write (the open items and the part it is about). */
const AnswerEditingSchema = z.partialRecord(z.enum(MAP_PARTS), EditingSchema);
const AnswerSchema = z.strictObject({ kind: z.enum(ANSWER_KINDS), value: z.string().max(OPEN_ITEM_LIMITS.answer) }).nullable();

function refuse(message: string): never {
  throw new Error(`Refused: ${message}`);
}

function parse<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) refuse(what);
  return parsed.data;
}

function partOf(value: unknown): PartId {
  if (!isMapPartId(value) && !isPlanPartId(value)) refuse("not a part of the case map.");
  return value;
}

/** A map part only: the map's approval and versions shown are not the plan's (D2: the plan's items are decided one by one). */
function mapPartOf(value: unknown) {
  if (!isMapPartId(value)) refuse("not a part of the case map.");
  return value;
}

/** The fields of a map item the AI may fill (item 157, PR C), as a decision on them names them. */
const MapFieldsSchema = z.array(z.enum([...new Set(Object.values(MAP_FILLABLE_FIELDS).flat())] as [string, ...string[]])).min(1).max(20);
const FieldDecisionSchema = z.enum(["accepted", "rejected"]);
/** Complete or Correct on a field, an item or a part's AI result (item 157, PR 2), as the interface asks for it. */
const FocusSchema = z.strictObject({
  part: z.enum(MAP_PARTS),
  collection: CollectionSchema,
  itemId: ItemIdSchema.nullable(),
  fields: z.array(z.string().max(40)).max(20),
  action: z.enum(["complete", "correct"]),
  correction: z.string().trim().min(1).max(MAX_MAP_CORRECTION).nullable(),
  approvedConfirmed: z.boolean(),
});

const DecisionsSchema = z
  .array(
    z.strictObject({
      part: z.enum(DECIDED_PARTS),
      itemId: ItemIdSchema,
      decision: z.enum(["accepted", "rejected", "proposed"]),
      // A decision on fields the AI filled in the BCBA's item (item 157), never on the item itself.
      fields: z.array(z.enum([...new Set(Object.values(FILLABLE_FIELDS).flat())] as [string, ...string[]])).min(1).max(12).optional(),
    }),
  )
  .min(1)
  .max(500);
const PlanEditingSchema = z.partialRecord(z.enum(PLAN_PARTS), EditingSchema);
const FieldIdsSchema = z.array(z.string().regex(/^[a-z][a-z0-9:-]{0,79}$/)).min(1).max(10);
const IntroSchema = z.string().min(1).max(5_000);
/** Complete or Correct on the HBI intro or the map's thresholds (item 157, PR 4). */
const TextAssistSchema = z.strictObject({
  target: z.enum(["hbi-intro", "map-thresholds"]),
  action: z.enum(["complete", "correct"]),
  text: z.string().max(MAX_ASSIST_TEXT_LENGTH),
  hers: z.array(z.int().min(0).max(1000)).max(1000),
  correction: z.string().trim().min(1).max(MAX_REQUEST_LENGTH).nullable(),
});

/** Complete or Correct on a field, an item or a view's AI result of the plan (item 157, PR 3), as the interface asks for it. */
const PlanFocusSchema = z.strictObject({
  part: z.enum(FILL_PARTS).nullable(),
  itemId: ItemIdSchema.nullable(),
  view: z.enum(PLAN_FOCUS_VIEWS).nullable(),
  fields: z.array(z.enum([...new Set([...Object.values(FILLABLE_FIELDS).flat(), ...Object.values(PLAN_NAME_FIELD)])] as [string, ...string[]])).max(20),
  action: z.enum(["complete", "correct"]),
  correction: z.string().trim().min(1).max(MAX_REQUEST_LENGTH).nullable(),
  acceptedConfirmed: z.boolean(),
});
const BehaviorIdSchema = ItemIdSchema.nullable().optional();

/** An item's fields as the BCBA typed them: a JSON object (the failed-saves path keeps it as text). */
function itemInput(text: unknown): unknown {
  if (typeof text !== "string" || text.length > MAX_MAP_ITEM_JSON) refuse("the item must be text, and not that long.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    refuse("the item is not readable.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) refuse("the item is not readable.");
  return value;
}

type Change = (data: CaseData, now: string) => { data: CaseData; version: number | null; itemId?: string; versions?: Partial<Record<PlanPartId, number>> } | null | "version-not-found" | "item-not-found";

/** The BCBA's plan standing instructions and confirmed intro, and the store that keeps them (instructions.json). */
type PlanInstructionsStore = Pick<InstructionsStore, "plan" | "saveHbiIntro">;

/** What the AI's drafts need; without it (the tests of typing by hand), "Draft the map" is refused. */
export interface CaseMapAiOptions {
  instructions: Pick<InstructionsStore, "get">;
  rulesDir: string;
  /** The provider by id; tests pass a fake. */
  provider: (id: DraftingProvider) => Provider;
  /** The credential for a provider, or null when it is not connected. */
  credential: (id: DraftingProvider) => Promise<ProviderCredential | null>;
  /** The model chosen in Settings for a provider (null: the default). */
  chosenModel: (id: DraftingProvider) => Promise<string | null>;
  rememberProvider: (id: DraftingProvider) => Promise<unknown>;
  log?: (message: string) => void;
}

export class CaseMapService {
  private readonly cases: CaseReader;
  private readonly ai: CaseMapAiOptions | null;
  private readonly instructions: PlanInstructionsStore | null;
  private readonly writeClipboard: (text: string) => Promise<void> | void;

  constructor(options: { cases: CaseReader; ai?: CaseMapAiOptions; instructions?: PlanInstructionsStore; writeClipboard?: (text: string) => Promise<void> | void }) {
    this.cases = options.cases;
    this.ai = options.ai ?? null;
    this.instructions = options.instructions ?? null;
    this.writeClipboard =
      options.writeClipboard ??
      (() => {
        throw new Error("No clipboard.");
      });
  }

  private async planInstructions() {
    const plan = (await this.instructions?.plan()) ?? { text: "", hbiIntro: null };
    // Every plan summary counts the intro field with the intro as read now (item 178).
    rememberHbiIntro(plan.hbiIntro?.text);
    return plan;
  }

  /** The plan (step 3), the map it is built from, and the BCBA's plan instructions. */
  async getPlan(caseId: unknown): Promise<GetPlanResult> {
    const result = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (result.kind !== "saved" && result.kind !== "unchanged") return { outcome: "case-unavailable" };
    return { outcome: "read", plan: planView(result.data), map: caseMapView(result.data), instructions: await this.planInstructions() };
  }

  /** The BCBA's decisions on plan items (D2, D4): accept, reject, recover; "Aceptar lo que queda" with `onlyUndecided`. */
  async decide(caseId: unknown, changes: unknown, editing: unknown, onlyUndecided: unknown): Promise<MapSaveResult> {
    const list = parse(DecisionsSchema, changes, "not decisions on plan items.");
    const passes = parse(PlanEditingSchema, editing, "not versions.");
    if (typeof onlyUndecided !== "boolean") refuse("not a choice.");
    return this.change(caseId, (data, now) => {
      const next = decidePlanItems(data, list, passes, now, onlyUndecided);
      if (next === "item-not-found" || next === null) return next;
      return { data: next.data, version: null, versions: next.versions };
    });
  }

  /**
   * Copies plan fields for ABA Matrix (D22, D23): rendered by code from what is saved, put on
   * the clipboard as plain text, then marked copied with a fingerprint of the text. Several
   * fields that make up a block go as the whole block's text. The report's parts copied one by
   * one (section 5's medications, section 13's paragraphs; src/shared/report-copy.ts) go the same way.
   */
  async copyPlanFields(caseId: unknown, fieldIds: unknown, confirmedMissing: unknown = null): Promise<PlanCopyResult> {
    const ids = parse(FieldIdsSchema, fieldIds, "not fields of the plan.");
    const confirmed = confirmedMissingOf(confirmedMissing);
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" };
    const instructions = await this.planInstructions();
    const plan = planView(read.data);
    const map = caseMapView(read.data);
    // The report's parts too (item 178): 5's medications and 13's paragraphs of the version the BCBA would copy.
    const report = reportCopyGroups({ map, assessments: textToCopy(read.data, "assessments-conducted"), names: planItemNames(plan, planMapInputOf(map).behaviors) });
    const groups = [...caseCopyGroups(plan, map, instructions.hbiIntro?.text ?? null), ...report];
    const fields = ids.map((id) => groups.flatMap((group) => group.fields).find((field) => field.id === id));
    const shown = copiedFieldsText(groups, ids);
    if (shown === null || fields.some((field) => field === undefined)) return { outcome: "field-not-found" };
    const chosen = fields as NonNullable<(typeof fields)[number]>[];
    // The [CHECK] notes and [REVIEW] marks stay on screen; the clipboard gets the text without them (task 8, step 2; item 157).
    const text = withoutCopyNotes(shown);
    // A [MISSING] the BCBA was not asked about: nothing is copied, the interface asks (item 178).
    const missing = missingToConfirm(text, confirmed);
    if (missing) return { outcome: "missing", missing };
    await this.writeClipboard(text);
    // Marked only once the clipboard holds it (as T8): a mark never says more than happened.
    const marked = await this.change(caseId, (data, now) => ({ data: markPlanCopied(data, chosen.map((field) => ({ id: field.id, fingerprint: fingerprint(field.text) })), now), version: null }));
    return { outcome: "copied", markers: text.match(/\[(?:MISSING|CHECK):/gu)?.length ?? 0, reviews: reviewNotes(shown).length, result: marked.outcome === "saved" ? marked : null };
  }

  /** Confirms the HBI intro once, for all the BCBA's cases (D16). */
  async confirmHbiIntro(text: unknown): Promise<HbiIntroResult> {
    const intro = parse(IntroSchema, typeof text === "string" ? text.trim() : text, "the intro must be text, and not that long.");
    if (!this.instructions) refuse("the instructions are not set up.");
    const saved = await this.instructions.saveHbiIntro(intro);
    if (saved) await this.planInstructions();
    return saved ? { outcome: "saved", instructions: await this.planInstructions() } : { outcome: "not-saved" };
  }

  async get(caseId: unknown): Promise<GetCaseMapResult> {
    const result = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (result.kind === "saved" || result.kind === "unchanged") return { outcome: "read", map: caseMapView(result.data), instructions: (await this.ai?.instructions.get("case-map")) ?? "" };
    return { outcome: "case-unavailable" };
  }

  /**
   * "Draft the map" / "Update the map": the AI's two requests (src/main/case-map-draft.ts),
   * run like any generation. The BCBA's map's standing instructions (the BCBA's thresholds) go with the
   * behaviors request once the BCBA has confirmed them.
   */
  async prepareDraft(
    caseId: unknown,
    providerId: unknown,
    request: unknown = null,
    runId: unknown = null,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    const ai = this.ai;
    if (!ai) refuse("the AI is not set up.");
    if (providerId !== "anthropic" && providerId !== "openai") refuse("unknown provider.");
    const asked = runRequestOf(request);
    const credential = await ai.credential(providerId);
    if (!credential) return { outcome: "not-connected" };
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" };
    if (asked.focus) focusAllowed(read.data, asked.focus);
    const model = (await ai.chosenModel(providerId)) ?? defaultModel(providerId);
    const instructions = await ai.instructions.get("case-map");
    await ai.rememberProvider(providerId).catch(() => undefined);
    const provider = ai.provider(providerId);
    const log = ai.log ?? ((message: string) => console.warn(message));
    return {
      outcome: "ready",
      run: (signal) =>
        runMapDraft({ cases: this.cases, caseId: caseId as string, rulesDir: ai.rulesDir, providerId, provider, credential, model, instructions, signal, log, request: asked, ...(typeof runId === "string" ? { runId } : {}) }),
    };
  }

  /** "Propose this part" while a run of the map works: the parts join it (false when no run of that id works). */
  addDraftParts(runId: unknown, request: unknown): boolean {
    if (typeof runId !== "string") refuse("the run id is not valid.");
    return addMapRunUnits(runId, runRequestOf(request));
  }

  /**
   * "Review the definitions again" (T3; owner's decision 2A): the review of the behaviors'
   * definitions on its own, one request, run like any generation.
   */
  async prepareReview(
    caseId: unknown,
    providerId: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    const ai = this.ai;
    if (!ai) refuse("the AI is not set up.");
    if (providerId !== "anthropic" && providerId !== "openai") refuse("unknown provider.");
    const credential = await ai.credential(providerId);
    if (!credential) return { outcome: "not-connected" };
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" };
    const model = (await ai.chosenModel(providerId)) ?? defaultModel(providerId);
    const provider = ai.provider(providerId);
    const log = ai.log ?? ((message: string) => console.warn(message));
    return {
      outcome: "ready",
      run: (signal) => runDefinitionReview({ cases: this.cases, caseId: caseId as string, rulesDir: ai.rulesDir, providerId, provider, credential, model, signal, log }),
    };
  }

  /** What every AI run of the plan needs: the provider, its credential and model, the BCBA's plan instructions, and the case read. */
  private async planAi(caseId: unknown, providerId: unknown, gate: boolean) {
    const ai = this.ai;
    if (!ai) refuse("the AI is not set up.");
    if (providerId !== "anthropic" && providerId !== "openai") refuse("unknown provider.");
    const credential = await ai.credential(providerId);
    if (!credential) return { outcome: "not-connected" as const };
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" as const };
    // The gate (D6): the map's behaviors part approved; the other parts may be drafts, sent marked.
    if (gate && !behaviorsApproved(read.data)) return { outcome: "map-not-approved" as const };
    const model = (await ai.chosenModel(providerId)) ?? defaultModel(providerId);
    const instructions = (await this.instructions?.plan())?.text ?? "";
    await ai.rememberProvider(providerId).catch(() => undefined);
    const log = ai.log ?? ((message: string) => console.warn(message));
    const id: DraftingProvider = providerId;
    return { outcome: "ready" as const, base: { cases: this.cases, caseId: caseId as string, rulesDir: ai.rulesDir, providerId: id, provider: ai.provider(providerId), credential, model, instructions, log } };
  }

  /**
   * "Proponer el plan con la IA" (D8): the three requests and the review; "programs" starts at the programs request. "abc" with a
   * behavior: "Propose examples for this behavior" (item 157, PR 3), which replaces only that behavior's undecided examples of the AI.
   */
  async preparePlanDraft(
    caseId: unknown,
    providerId: unknown,
    from: unknown,
    behaviorId?: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    if (from !== "all" && from !== "programs" && from !== "glossary" && from !== "abc") refuse("not a part of the proposal.");
    const behavior = parse(BehaviorIdSchema, behaviorId, "not a behavior of the map.") ?? null;
    if (behavior !== null && from !== "abc") refuse("only the ABC examples are proposed for one behavior.");
    const ready = await this.planAi(caseId, providerId, true);
    if (ready.outcome !== "ready") return ready;
    return { outcome: "ready", run: (signal) => runPlanDraft({ ...ready.base, signal, from, behaviorId: behavior }) };
  }

  /** Complete or Correct (item 157, PR 3): one field, one item, or the AI's result in one view of the plan, in one small request. */
  async preparePlanFocus(
    caseId: unknown,
    providerId: unknown,
    focus: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    const parsed = parse<PlanFocus>(PlanFocusSchema, focus, "not a request on a field, an item or a view of the plan.");
    if ((parsed.action === "correct") !== (parsed.correction !== null)) refuse("a correction needs words, and only a correction.");
    if (parsed.itemId === null ? parsed.part !== null || parsed.view === null || parsed.action !== "correct" || parsed.fields.length > 0 : parsed.part === null || parsed.view !== null)
      refuse("an item takes its part, and a view takes only a correction.");
    const ready = await this.planAi(caseId, providerId, true);
    if (ready.outcome !== "ready") return ready;
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" };
    planFocusAllowed(read.data, parsed);
    return { outcome: "ready", run: (signal) => runPlanFocus({ ...ready.base, signal, focus: parsed }) };
  }

  /**
   * Complete or Correct on the HBI intro or the map's thresholds (item 157, PR 4; the audit's G9). The owner's decisions of 6 Dec
   * 2026: only the rules and her text are sent, never the case's context; the answer is handed back for the open box, never saved
   * here; an answer that changes, drops or moves a line of hers is not used. The open case only lends its sheet to de-identify.
   */
  async prepareTextAssist(
    caseId: unknown,
    providerId: unknown,
    input: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    const assist = parse<TextAssistInput>(TextAssistSchema, input, "not a request on the HBI intro or the thresholds.");
    if ((assist.action === "correct") !== (assist.correction !== null)) refuse("a correction needs words, and only a correction.");
    if (assist.hers.some((index) => index >= assistLines(assist.text).length)) refuse("a line of hers that is not in the text.");
    const ready = await this.planAi(caseId, providerId, false);
    if (ready.outcome !== "ready") return ready;
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" };
    const data = read.data;
    const { base } = ready;
    const run = async function* (signal: AbortSignal): AsyncGenerator<Exclude<GenerationUpdateEvent, { type: "finished" }>> {
      let prepared: PreparedRequest;
      const privacy = privacyFor(data);
      try {
        prepared = await prepareTextAssistRequest({ assist, rulesDir: base.rulesDir, privacy });
      } catch (error) {
        base.log(`A request on the HBI intro or the thresholds could not be prepared (${(error as NodeJS.ErrnoException).code ?? "error"}).`);
        yield privacyFailureEvent(error) ?? { type: "error", code: "prepare_failed", message: "The writing rules could not be read.", status: null };
        return;
      } finally {
        await privacy.close();
      }
      const events = runSectionGeneration<TextAssistResult>({
        prepared,
        provider: base.provider,
        credential: base.credential,
        model: base.model,
        effort: "high",
        maxOutputTokens: 8000,
        section: assist.target,
        signal,
        cacheKey: caseCacheKey(base.caseId),
        // Nothing is saved: the text goes back to the open box, unless a line of hers did not survive.
        save: async ({ text }) => {
          if (signal.aborted) return null;
          const answer = text.trim();
          if (answer === "" || answer.length > MAX_ASSIST_TEXT_LENGTH) return { outcome: "not-saved" };
          if (!keepsHerLines(assist.text, assist.hers, answer)) return { outcome: "her-text-changed" };
          // D5 by code on the thresholds (review of PR 4, S3): a number none of her lines gives is not used.
          if (assist.target === "map-thresholds" && !numbersAreHers(assist.text, assist.hers, answer)) return { outcome: "number-not-hers" };
          return { outcome: "ready", text: answer };
        },
      });
      for await (const event of events) yield event.type === "saved" ? { type: "assist", result: event.result } : event;
    };
    return { outcome: "ready", run };
  }

  /**
   * "Review the whole assessment with the AI" (item 157, PR 5): no gate (it reads what there is), one request or a few; nothing saved.
   */
  async prepareAiReview(
    caseId: unknown,
    providerId: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    const ready = await this.planAi(caseId, providerId, false);
    if (ready.outcome !== "ready") return ready;
    const { base } = ready;
    return { outcome: "ready", run: (signal) => runAiReview({ cases: base.cases, caseId: base.caseId, rulesDir: base.rulesDir, providerId: base.providerId, provider: base.provider, credential: base.credential, model: base.model, log: base.log, signal }) };
  }

  /** "Revisar el plan otra vez" (D19): the review on its own, one request. */
  async preparePlanReview(
    caseId: unknown,
    providerId: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    // Gated like every plan request (review of PR 2, nit 10): it sends the behaviors' definitions.
    const ready = await this.planAi(caseId, providerId, true);
    if (ready.outcome !== "ready") return ready;
    return { outcome: "ready", run: (signal) => runPlanReview({ ...ready.base, signal }) };
  }

  /**
   * Development only (pnpm eval-plan; registered by src/main/ipc.ts only in a development
   * build started with --hidden): the plan judge scores one part of the plan as it is saved
   * now, against the approved map. The answer streams back as text and is never saved.
   */
  async preparePlanJudge(
    caseId: unknown,
    providerId: unknown,
    input: unknown,
  ): Promise<{ outcome: Exclude<StartSectionResult["outcome"], "started" | "busy"> } | { outcome: "ready"; run: (signal: AbortSignal) => AsyncIterable<Exclude<GenerationUpdateEvent, { type: "finished" }>> }> {
    const ai = this.ai;
    if (!ai) refuse("the AI is not set up.");
    if (providerId !== "anthropic" && providerId !== "openai") refuse("unknown provider.");
    const judge = parse(PlanJudgeInputSchema, input, "not a plan judge request.");
    const credential = await ai.credential(providerId);
    if (!credential) return { outcome: "not-connected" };
    const read = await this.cases.changeCase(caseId, () => ({ save: null, value: null }));
    if (read.kind !== "saved" && read.kind !== "unchanged") return { outcome: "case-unavailable" };
    const data = read.data;
    const plan = planView(data);
    const map = caseMapView(data);
    const live = (items: ReadonlyArray<{ decision: string }>) => planItemsForPrompt(items.filter((item) => !isRejected(item)) as unknown as Record<string, unknown>[]);
    const blocks = functionBlocks(planMapInputOf(map));
    const client = map.parts.client.items[0] as unknown as ClientItem | undefined;
    const inputs = plan.parts.planInputs.items[0];
    const target = programTarget({ ageYears: ageInYears(client?.age?.value, data.clientAge ?? null), hoursText: inputs?.weeklyHours?.value, overrideText: inputs?.targetOverride?.value });
    const judged = {
      map: mapForPlanPrompt(data),
      plan: JSON.stringify({
        blocks: blocks.map((block) => ({ function: block.function, units: block.units.map((unit) => ({ key: unit.key, name: unit.name, behaviorIds: unit.behaviorIds, dangerous: unit.dangerous })) })),
        programTarget: target.target,
        shortfall: plan.shortfall,
        strategies: live(plan.parts.strategies.items),
        management: live(plan.parts.interventions.items),
        programs: live(plan.parts.programs.items),
        caregiverGoals: live(plan.parts.caregiverGoals.items),
        glossary: live(plan.parts.glossary.items),
      }),
    };
    const model = (await ai.chosenModel(providerId)) ?? defaultModel(providerId);
    const provider = ai.provider(providerId);
    const outputFormat = judge.format === "json-schema" ? { name: PLAN_JUDGE_SCHEMA_NAME, schema: planJudgeAnswerSchema(judge.part, judge.items.map((item) => item.id)) } : null;
    const run = async function* (signal: AbortSignal): AsyncGenerator<Exclude<GenerationUpdateEvent, { type: "finished" }>> {
      // De-identified like every request about a case (T9, PR 4); not sent if that fails.
      let prepared: PreparedRequest;
      const privacy = privacyFor(data);
      try {
        prepared = await preparePlanJudgeRequest({ judge, judged, privacy });
      } catch (error) {
        yield privacyFailureEvent(error) ?? { type: "error", code: "prepare_failed", message: "The case could not be prepared.", status: null };
        return;
      } finally {
        await privacy.close();
      }
      yield* runSectionGeneration<never>({
        prepared,
        provider,
        credential,
        model,
        effort: "high",
        maxOutputTokens: 16_000,
        section: "plan:plan-judge",
        signal,
        cacheKey: credential.kind === "chatgpt" ? caseCacheKey(caseId as string) : null,
        outputFormat,
        // Nothing is saved: the evaluation reads the answer from the stream.
        save: async () => null,
      });
    };
    return { outcome: "ready", run };
  }

  /** Runs a change to the map and answers with the whole map as saved. */
  private async change(caseId: unknown, change: Change): Promise<MapSaveResult> {
    type Outcome = "version-not-found" | "item-not-found" | { version: number | null; itemId: string | null; versions?: Partial<Record<PlanPartId, number>> };
    const result = await this.cases.changeCase<Outcome>(caseId, (data, _folder, now) => {
      const next = change(data, now);
      if (next === "version-not-found" || next === "item-not-found") return { save: null, value: next };
      if (next === null) return { save: null, value: { version: null, itemId: null } };
      return { save: next.data, value: { version: next.version, itemId: next.itemId ?? null, ...(next.versions ? { versions: next.versions } : {}) } };
    });
    if (result.kind === "unavailable") return { outcome: "case-unavailable" };
    if (result.kind === "failed") return { outcome: result.outcome };
    if (result.value === "version-not-found" || result.value === "item-not-found") return { outcome: result.value };
    return {
      outcome: "saved",
      map: caseMapView(result.data),
      summary: caseMapSummary(result.data),
      version: result.value.version,
      itemId: result.value.itemId,
      plan: planView(result.data),
      planSummary: planSummaryOf(result.data),
      ...(result.value.versions ? { versions: result.value.versions } : {}),
    };
  }

  /** The BCBA's change to an item or a group, as the BCBA types (through the failed saves: what the BCBA typed is kept if it cannot be saved). */
  async saveItem(caseId: unknown, part: unknown, collection: unknown, itemId: unknown, text: unknown, editing: unknown): Promise<MapSaveResult> {
    const id = partOf(part);
    const list = parse<MapCollection>(CollectionSchema, collection, "not a list of the part.");
    const item = parse<string>(ItemIdSchema, itemId, "not an item.");
    const input = itemInput(text);
    const pass = parse<number | null>(EditingSchema, editing, "not a version.");
    return this.change(caseId, (data, now) => saveMapItem(data, id, list, item, input, pass, now));
  }

  async addItem(caseId: unknown, part: unknown, collection: unknown, text: unknown, editing: unknown): Promise<MapSaveResult> {
    const id = partOf(part);
    const list = parse<MapCollection>(CollectionSchema, collection, "not a list of the part.");
    const input = itemInput(text);
    const pass = parse<number | null>(EditingSchema, editing, "not a version.");
    return this.change(caseId, (data, now) => addMapItem(data, id, list, input, pass, now));
  }

  /** The BCBA's answer to an open item (item 155): recorded as the BCBA's, and written into the map value (or the client's name) it is about. */
  async answerOpenItem(caseId: unknown, itemId: unknown, answer: unknown, editing: unknown): Promise<MapSaveResult> {
    const item = parse<string>(ItemIdSchema, itemId, "not an item.");
    const input = parse<OpenItemAnswerInput | null>(AnswerSchema, answer, "not an answer.");
    if (input && (input.kind === "choice" || input.kind === "typed") && input.value.trim() === "") refuse("an answer needs words.");
    const passes = parse<AnswerEditing>(AnswerEditingSchema, editing, "not a version.");
    return this.change(caseId, (data, now) => answerOpenItem(data, item, input, passes, now));
  }

  /**
   * The BCBA's decision on fields the AI filled in an item the BCBA started (item 157, PR C): "accepted" keeps them, "rejected" removes
   * them (each back to empty, and never filled again).
   */
  async decideFields(caseId: unknown, part: unknown, collection: unknown, itemId: unknown, fields: unknown, decision: unknown, editing: unknown): Promise<MapSaveResult> {
    const id = mapPartOf(part);
    const list = parse<MapCollection>(CollectionSchema, collection, "not a list of the part.");
    const item = parse<string>(ItemIdSchema, itemId, "not an item.");
    const chosen = parse<string[]>(MapFieldsSchema, fields, "not fields of the item.");
    const choice = parse<"accepted" | "rejected">(FieldDecisionSchema, decision, "not a decision.");
    const pass = parse<number | null>(EditingSchema, editing, "not a version.");
    return this.change(caseId, (data, now) => decideMapFields(data, id, list, item, chosen, choice, pass, now));
  }

  async removeItem(caseId: unknown, part: unknown, collection: unknown, itemId: unknown, editing: unknown): Promise<MapSaveResult> {
    const id = partOf(part);
    const list = parse<MapCollection>(CollectionSchema, collection, "not a list of the part.");
    const item = parse<string>(ItemIdSchema, itemId, "not an item.");
    const pass = parse<number | null>(EditingSchema, editing, "not a version.");
    return this.change(caseId, (data, now) => removeMapItem(data, id, list, item, pass, now));
  }

  async setCurrent(caseId: unknown, part: unknown, version: unknown): Promise<MapSaveResult> {
    const id = mapPartOf(part);
    const number = parse<number>(VersionSchema, version, "not a version.");
    return this.change(caseId, (data) => {
      const next = setMapPartVersion(data, id, number);
      return next ? { data: next, version: number } : "version-not-found";
    });
  }

  async approve(caseId: unknown, part: unknown, version: unknown): Promise<MapSaveResult> {
    const id = mapPartOf(part);
    const number = parse<number | null>(ApproveSchema, version, "not a version.");
    return this.change(caseId, (data, now) => {
      const next = approveMapPart(data, id, number, now);
      if (!next) return "version-not-found";
      return next === data ? null : { data: next, version: number };
    });
  }
}

/**
 * Whether a focused request may go (item 157, PR 2), checked against the case as it is: the item is there, each field asked for is
 * one the action may touch now (an empty one to complete, one the AI wrote to correct), and an approved part was confirmed (D3).
 */
function focusAllowed(data: CaseData, focus: MapFocus): void {
  const view = caseMapView(data).parts[focus.part];
  if (view.status === "approved" && !focus.approvedConfirmed) refuse("the part is approved: confirm first.");
  const list = mapFillListOf(focus.part, focus.collection)!;
  const of = (item: unknown) => {
    const record = item as Record<string, unknown>;
    return focus.action === "complete" ? mapCompletableFields(list, record, focus.fields.length > 0) : mapCorrectableFields(list, record);
  };
  if (focus.itemId === null) {
    const holds = (entries: readonly unknown[], of: ReturnType<typeof mapFillListOf>) => of !== null && entries.some((entry) => mapCorrectableFields(of, entry as Record<string, unknown>).length > 0);
    const any = holds(view.items, list) || (focus.part === "behaviors" && holds(view.groups, "groups"));
    if (!any) refuse("the part holds nothing the AI wrote.");
    return;
  }
  const item = (focus.collection === "groups" ? view.groups : view.items).find((entry) => entry.id === focus.itemId);
  if (!item) refuse("the item is not in the map.");
  const allowed = of(item);
  if (allowed.length === 0 || !focus.fields.every((field) => allowed.includes(field))) refuse(focus.action === "complete" ? "the field is not empty, or the AI may not fill it." : "the field is not one the AI wrote.");
}

/**
 * Whether a focused plan request may go (item 157, PR 3), checked against the case as it is: the item is there and each field asked
 * for is one the action may touch now (an empty one to complete, one the AI wrote to correct); a view holds an AI result; and an
 * item of the AI's she accepted as it was was confirmed (D3).
 */
function planFocusAllowed(data: CaseData, focus: PlanFocus): void {
  const plan = planView(data);
  if (focus.itemId === null) {
    if (!planViewHasAiResult(plan, focus.view!)) refuse("the view holds nothing the AI wrote.");
    if (planViewHasAccepted(plan, focus.view!) && !focus.acceptedConfirmed) refuse("you accepted an item there: confirm first.");
    return;
  }
  const part = focus.part!;
  const item = (plan.parts[part].items as unknown as Array<Record<string, unknown>>).find((entry) => entry.id === focus.itemId);
  if (!item) refuse("the item is not in the plan.");
  const allowed = focus.action === "complete" ? planCompletableFields(part, item, focus.fields.length > 0) : planCorrectableFields(part, item);
  if (allowed.length === 0 || !focus.fields.every((field) => allowed.includes(field))) refuse(focus.action === "complete" ? "the field is not empty, or the AI may not fill it." : "the field is not one the AI wrote.");
  if (acceptedAsItWas(item) && !focus.acceptedConfirmed) refuse("you accepted this item: confirm first.");
}

/** What the interface asks a map run for (item 153, PR 2), checked: known part requests, each once, and a source id or none. Nothing asked: the whole map. */
function runRequestOf(value: unknown): MapRunRequest {
  if (value === null || value === undefined) return { units: [], onlySourceId: null };
  if (typeof value !== "object" || Array.isArray(value)) refuse("the request is not valid.");
  const { units, onlySourceId, focus } = value as { units?: unknown; onlySourceId?: unknown; focus?: unknown };
  if (focus !== undefined) {
    const parsed = parse<MapFocus>(FocusSchema, focus, "not a request on a field, an item or a part.");
    const list = mapFillListOf(parsed.part, parsed.collection);
    if (list === null) refuse("the AI fills no field of this part.");
    if (!parsed.fields.every((field) => MAP_FILLABLE_FIELDS[list].includes(field))) refuse("not fields the AI may fill.");
    if (parsed.itemId === null && (parsed.action !== "correct" || parsed.fields.length > 0)) refuse("a part takes only a correction.");
    if ((parsed.action === "correct") !== (parsed.correction !== null)) refuse("a correction needs words, and only a correction.");
    return { units: [], onlySourceId: null, focus: parsed };
  }
  if (!Array.isArray(units) || units.length > MAP_UNITS.length || !units.every(isMapUnitId)) refuse("the parts asked for are not valid.");
  if (onlySourceId !== null && onlySourceId !== undefined && (typeof onlySourceId !== "string" || onlySourceId.length > 64)) refuse("the document is not valid.");
  return { units: [...new Set(units)], onlySourceId: typeof onlySourceId === "string" ? onlySourceId : null };
}
