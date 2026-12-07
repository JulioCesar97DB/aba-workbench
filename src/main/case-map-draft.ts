import { randomUUID } from "node:crypto";
import { checkMapAnswer, cutText, refusedFormat, limitOf, SCORE_LIMITS, TEXT_LIMITS, MAP_SCHEMA_NAMES, mapAnswerSchema, mergeRepair, numbersIn, parseMapAnswer, repairInput, sameNumber, SCORE_FIELDS, type AnswerClaim, type AnswerRef, type BehaviorsAnswer, type CheckContext, type CheckResult, type FactsAnswer, type MapAnswer, type MapAnswerFormat, type RepairScope, type ScoreRow } from "../lib/case-map-extraction.ts";
import { JsonItemScanner, type ClosedItem } from "../lib/json-items.ts";
import { generationCostUsd } from "../lib/pricing.ts";
import type { Effort, Provider, ProviderCredential, TokenUsage } from "../lib/providers/types.ts";
import type { DraftingProvider, GenerationUpdateEvent } from "../shared/api.ts";
import { MAP_CONCURRENCY, MAP_NO_REF_CHECK, MAP_NUMBER_CHECK, MAP_UNFOUND_CHECK, MAP_UNIT_SPECS, MAP_UNITS, mapFocusLists, mapFocusUnit, mapCompletableFields, mapFillListOf, minutesOfLength, type MapFocus, type MapPartId, type MapRequestKind, type MapRunRequest, type MapUnitId } from "../shared/case-map.ts";
import { REPORT_SECTIONS } from "../shared/report-sections.ts";
import type { CaseData } from "./case-file.ts";
import { applyMapAnswer, caseMapSummary, caseMapView, herItemsSnapshot, mapItemsSnapshot, mapFactsForPrompt, mapSoFarForPrompt, partsWithVersions, type AnswerItem, type AnswerPart, type MapExtractionRecord, planSummaryOf, planView } from "./case-map.ts";
import { finalVersion, sessionNotes } from "./case-sections.ts";
import type { CaseReader } from "./cases.ts";
import { caseCacheKey } from "./cache-key.ts";
import { assessmentContextOf } from "./assessment-context.ts";
import { outgoingSourcesOf, prepareMapRequest, privacyFor, type OutgoingSource } from "./outgoing.ts";
import { privacyFailureEvent, type OutgoingPrivacy } from "./outgoing-privacy.ts";
import { runDefinitionReview } from "./definition-review.ts";
import { runSectionGeneration, type FinishedText } from "./section-generation.ts";
import { cancelSends } from "./send-review.ts";

/*
 * "Draft the map" / "Update the map" (step 1, pull request 2; D4, D5, D12 to D14, D32):
 * two requests, one after the other, each prepared by src/main/outgoing.ts like every
 * request about a case. Each answer is asked for in a JSON schema the provider enforces
 * (plain JSON when a route refuses it), read with Zod, then checked by code: every quote
 * found word for word in what it cites (a PDF's quotes are "not checked" until PDF text
 * can be read), every number in one of its quotes, every link known. An answer with
 * problems gets one repair request about what failed: the values that failed, or an item
 * whole when the problem is the item's own; the repair's answer is merged into the first
 * answer by key, field by field and entry by entry, and when the repair cannot be used the
 * first answer is saved as it is. What still fails is saved and flagged with a [CHECK].
 * Each request's parts are saved as soon as they pass, as new versions.
 *
 * While an answer arrives, each item is read as soon as its JSON closes and checked on its
 * own; one that passes is shown at once ("map-preview"), read-only and marked as not saved
 * yet. Nothing is saved before the whole answer's checks (case map speed, 2026-11-23).
 */

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

/** Same settings as every section request (review M4), so the cached prefix is shared. */
const EFFORT: Effort = "high";
/** A real case's map answer runs to 20,000 tokens and more, and Claude's thinking shares the cap (review round 1, S5). */
const MAX_OUTPUT_TOKENS = 64_000;
/** How often the progress line moves while the answer arrives, in characters. */
const PROGRESS_STEP = 1_500;
/** A route that refused the JSON schema is asked for plain JSON from then on, for the rest of the app's run. */
const formats = new Map<DraftingProvider, MapAnswerFormat>();

/** For the tests: forget what the routes refused. */
export function resetMapFormats(): void {
  formats.clear();
}

export interface MapDraftOptions {
  cases: CaseReader;
  caseId: string;
  rulesDir: string;
  providerId: DraftingProvider;
  provider: Provider;
  credential: ProviderCredential;
  model: string;
  /** The BCBA's standing instructions for the map (the BCBA's thresholds); empty until the BCBA confirms them (D16). */
  instructions: string;
  signal: AbortSignal;
  log: (message: string) => void;
  /** What the BCBA asked for: some part requests, and maybe one document only (item 153, PR 2); the whole map when absent. */
  request?: MapRunRequest;
  /** The generation's id, so "Propose this part" while the run works adds the part to it. */
  runId?: string;
  /** Called once a request has passed the screen before sending: the run's other requests then start. */
  onCleared?: () => void;
}

/** The sources a part request reads (item 153, PR 2): all the case's, or the one the BCBA chose ("Use only this document"). */
export function unitSources(sources: OutgoingSource[], onlySourceId: string | null): OutgoingSource[] {
  return onlySourceId === null ? sources : sources.filter((source) => source.id === onlySourceId);
}

interface RequestOutcome {
  answer: MapAnswer;
  checks: CheckResult;
  format: MapAnswerFormat;
  repaired: boolean;
  repairUsed: boolean;
  problemsBeforeRepair: string[];
  /** Why the repair was asked for, and about how much (case map speed). */
  repairScope: RepairScope | null;
  repairCauses: Record<string, number>;
  repairValues: number;
  /** How long the answer and the repair took, in seconds. */
  seconds: { answer: number; repair?: number };
  generation: Record<string, unknown>;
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

/** The BCBA's sections that are the BCBA's or approved, in the report's order, with their versions. Exported for the tests. */
export function herSectionsOf(data: CaseData) {
  return REPORT_SECTIONS.flatMap((section) => {
    const version = finalVersion(data, section.id);
    return version && version.text.trim() !== "" ? [{ id: section.id, title: section.title, text: version.text, version: version.number }] : [];
  });
}

async function readCase(options: MapDraftOptions): Promise<{ data: CaseData; folder: string } | null> {
  // Each PDF's text read first if this reader has not read it yet: only its text is sent (T9, PR 3). A reading that fails
  // leaves the PDF unread, and the request then sends nothing (T9, PR 4: fail closed).
  await options.cases.readPdfTexts?.(options.caseId).catch(() => null);
  const read = await options.cases.changeCase(options.caseId, () => ({ save: null, value: null }));
  return read.kind === "saved" || read.kind === "unchanged" ? { data: read.data, folder: read.folder } : null;
}

export { refusedFormat };

/** The runs at work, by their generation id: "Propose this part" while a run works adds the part to it (item 153, PR 2). */
const RUNS = new Map<string, MapRun>();

/** Adds part requests to a run at work; false when no run of that id works now (the screen then starts one). */
export function addMapRunUnits(runId: string, request: MapRunRequest): boolean {
  const run = RUNS.get(runId);
  // A focused request (Complete or Correct) is one small request of its own: it never joins a run, and nothing joins it.
  if (request.focus || run?.focused) return false;
  // A run halted by Cancel on a screen (or a limit waiting does not lift) adds nothing: the screen starts a new run instead, so
  // Try again and "Propose this part" are not lost while its cleared parts still finish (short check of item 153 PR 2).
  if (!run || run.ended || run.halted) return false;
  run.add(request);
  return true;
}

/** How long a part waits after the provider's rate limit, by try (seconds): the run's concurrency is lowered too. */
const RATE_LIMIT_WAIT = [20, 45, 90] as const;
/** For the tests: no wait after a rate limit. */
let rateLimitWait: (attempt: number) => number = (attempt) => RATE_LIMIT_WAIT[Math.min(attempt, RATE_LIMIT_WAIT.length - 1)] * 1000;
export function setRateLimitWait(wait: ((attempt: number) => number) | null): void {
  rateLimitWait = wait ?? ((attempt) => RATE_LIMIT_WAIT[Math.min(attempt, RATE_LIMIT_WAIT.length - 1)] * 1000);
}

/**
 * The part requests a run asks for when the BCBA asks for the whole map: every part that has no approval, the report only when the BCBA
 * has sections of the BCBA's own, and the risks with the behaviors (one request), or alone when the BCBA approved the behaviors.
 */
export function wholeMapUnits(data: CaseData): MapUnitId[] {
  const approved = (part: MapPartId) => caseMapView(data).parts[part].status === "approved";
  return MAP_UNITS.filter((unit) => {
    if (unit === "report" && herSectionsOf(data).length === 0) return false;
    if (unit === "risks") return approved("behaviors") && !approved("risks");
    // The BCBA's approved behaviors are not asked for again: their risks, if still open, go alone.
    if (unit === "behaviors") return !approved("behaviors");
    return MAP_UNIT_SPECS[unit].parts.some((part) => !approved(part));
  });
}

interface UnitTask {
  unit: MapUnitId;
  onlySourceId: string | null;
  attempt: number;
}

/**
 * One run of the map's AI (item 153, PR 2; owner's decisions of 2026-12-04): its part requests, up to MAP_CONCURRENCY at a time,
 * each saved as soon as it passes, so each part shows when it is ready. A part waits for the parts of the same run it builds on
 * (the behaviors for the settings, the risks for the behaviors). The first request goes alone until it has passed the screen
 * before sending, so the BCBA is asked once. A rate limit makes that part wait and try again, and lowers the run's concurrency; any
 * other failure fails that part only, and the others go on.
 */
/** A usage limit that waiting does not lift (S1): the parts not started fail with it instead of each waiting and failing. */
const FINAL_LIMITS: ReadonlySet<string> = new Set(["chatgpt_usage_limit", "quota_exceeded"]);

class MapRun {
  readonly #options: MapDraftOptions;
  readonly #run: string;
  readonly #before: ReadonlySet<MapPartId>;
  readonly #queue: UnitTask[] = [];
  readonly #working = new Map<MapUnitId, Promise<void>>();
  readonly #done = new Set<MapUnitId>();
  readonly #planned: MapUnitId[] = [];
  readonly #events: RunEvent[] = [];
  #wake: (() => void) | null = null;
  /** Something changed since the loop last looked (an event, a part that ended): it looks again before it waits. */
  #dirty = false;
  #concurrency = MAP_CONCURRENCY;
  /** Whether a request of this run has passed the screen before sending (the others wait for it). */
  #cleared = false;
  /**
   * The run stopped starting parts: the BCBA pressed Cancel or changed the sheet on a screen before sending (review of item 153 PR 2,
   * M1), or a usage limit that waiting cannot lift was reached (S1). The parts not started end as stopped (or failed with it).
   */
  #halted = false;
  #thrown: unknown = null;

  /** Whether the run stopped starting parts (it may still finish the parts at work). */
  get halted(): boolean {
    return this.#halted;
  }
  /** Whether this run is one focused request (Complete or Correct on a field, an item or a part's AI result). */
  get focused(): boolean {
    return this.#options.request?.focus !== undefined;
  }
  ended = false;

  constructor(options: MapDraftOptions, run: string, before: ReadonlySet<MapPartId>, settingsHeld = false) {
    this.#settingsHeld = settingsHeld;
    this.#options = options;
    this.#run = run;
    this.#before = before;
  }

  add(request: MapRunRequest): void {
    if (this.#halted) return;
    let added = false;
    const inRun = (unit: MapUnitId) => this.#working.has(unit) || this.#queue.some((task) => task.unit === unit);
    for (const unit of request.units) {
      // The behaviors' request writes the risks too: the risks alone are not asked for while it is in the run (S8).
      if (inRun(unit) || (unit === "risks" && inRun("behaviors"))) continue;
      this.#done.delete(unit);
      this.#queue.push({ unit, onlySourceId: request.onlySourceId, attempt: 0 });
      if (request.onlySourceId) this.#onlySources[unit] = request.onlySourceId;
      else delete this.#onlySources[unit];
      if (!this.#planned.includes(unit)) this.#planned.push(unit);
      added = true;
    }
    if (added) this.#push(this.#plan());
  }

  /** The run's parts, and the one document a part reads alone (so "Try again" keeps it: S5). */
  #plan(): RunEvent {
    return { type: "map-plan", units: [...this.#planned], concurrency: this.#concurrency, onlySources: { ...this.#onlySources } };
  }

  readonly #onlySources: Partial<Record<MapUnitId, string>> = {};

  /**
   * Stops starting parts (M1, S1): the queue is dropped. With `cancel` (the BCBA pressed Cancel, or the sheet changed, on a screen), the
   * run's screens that wait for the BCBA's close and its later requests are refused: nothing more is sent.
   */
  #halt(cancel: boolean): void {
    this.#halted = true;
    this.#queue.length = 0;
    if (cancel) cancelSends(this.#options.signal);
  }

  #push(event: RunEvent): void {
    this.#events.push(event);
    this.#poke();
  }

  #poke(): void {
    this.#dirty = true;
    this.#wake?.();
  }

  /**
   * A part need not wait for one it builds on when the map already holds what it needs (S6): the behaviors name the settings the
   * map holds when they start, so with settings already in the map they do not wait the ~100 s of the settings' request.
   */
  #waitsNotFor(unit: MapUnitId, dep: MapUnitId): boolean {
    return unit === "behaviors" && dep === "settings" && this.#settingsHeld;
  }

  #settingsHeld = false;

  /** Starts what may start: up to the concurrency, each part once the parts it builds on in this run are done. */
  #schedule(): void {
    if (this.#options.signal.aborted || this.#halted) return;
    // Until a request has passed the screen before sending, one goes at a time: the BCBA answers one screen, and a Cancel stops the
    // run before anything else is prepared (M1).
    while (this.#working.size < (this.#cleared ? this.#concurrency : 1) && this.#queue.length > 0) {
      const index = this.#queue.findIndex((task) => MAP_UNIT_SPECS[task.unit].after.every((dep) => !this.#planned.includes(dep) || this.#done.has(dep) || this.#waitsNotFor(task.unit, dep)));
      if (index < 0) return;
      const [task] = this.#queue.splice(index, 1);
      const work = this.#work(task)
        .catch((error: unknown) => {
          this.#thrown ??= error;
          // Prepared again (the BCBA changed the sheet on the first screen): no part of this run starts beside the new run (M1).
          this.#halt(false);
        })
        .finally(() => {
          this.#working.delete(task.unit);
          // Only a send that cleared opens the way for the others (onCleared); a part that ended before its screen lets the next
          // one go alone.
          this.#poke();
        });
      this.#working.set(task.unit, work);
    }
  }

  async #work(task: UnitTask): Promise<void> {
    const { unit } = task;
    const failure = await this.#request(task);
    if (failure === null) {
      this.#done.add(unit);
      return;
    }
    if (this.#options.signal.aborted) return;
    // Cancel, or the sheet changed, on any screen of the run: the whole run stops (M1).
    if (failure.code === "send_cancelled" || failure.code === "sheet_changed") {
      this.#push({ type: "map-unit-failed", step: unit, code: failure.code, message: failure.message, status: failure.status });
      this.#done.add(unit);
      this.#halt(true);
      return;
    }
    // A limit that waiting cannot lift (the plan's usage limit, no quota left): the parts not started fail with it (S1).
    if (FINAL_LIMITS.has(failure.code)) {
      const waiting = this.#queue.map((queued) => queued.unit);
      this.#halt(false);
      for (const step of [unit, ...waiting]) {
        this.#push({ type: "map-unit-failed", step, code: failure.code, message: failure.message, status: failure.status });
        this.#done.add(step);
      }
      return;
    }
    if (failure.code === "rate_limited" && task.attempt < RATE_LIMIT_WAIT.length) {
      // Back off and lower the concurrency for the rest of this run, instead of failing the map (item 153, PR 2).
      this.#concurrency = Math.max(1, this.#concurrency - 1);
      const wait = rateLimitWait(task.attempt);
      this.#push({ type: "map-progress", step: unit, phase: "waiting", characters: 0, retryInSeconds: Math.round(wait / 1000) });
      await abortableSleep(wait, this.#options.signal);
      if (this.#options.signal.aborted) return;
      if (this.#halted) {
        this.#push({ type: "map-unit-failed", step: unit, code: failure.code, message: failure.message, status: failure.status });
        this.#done.add(unit);
        return;
      }
      this.#queue.unshift({ ...task, attempt: task.attempt + 1 });
      return;
    }
    // This part failed, with its retry; a part that waited for it goes on without it (the behaviors without new settings).
    this.#push({ type: "map-unit-failed", step: unit, code: failure.code, message: failure.message, status: failure.status });
    this.#done.add(unit);
  }

  /** One part request, its events passed on; null when it saved, else why it did not. */
  async #request(task: UnitTask): Promise<{ code: string; message: string; status: number | null } | null> {
    let failure: { code: string; message: string; status: number | null } | null = null;
    let saved = false;
    const onCleared = () => {
      this.#cleared = true;
      this.#poke();
    };
    const generator = runUnit({ ...this.#options, onCleared }, task.unit, task.onlySourceId, this.#run, this.#before);
    for await (const event of generator) {
      if (event.type === "error") failure = { code: event.code, message: event.message, status: event.status };
      else if (event.type === "refusal") failure = { code: "refused", message: "The AI refused to write this part.", status: null };
      else {
        if (event.type === "map-saved") saved = event.result.outcome === "saved";
        this.#push(event);
      }
    }
    if (saved) return null;
    return failure ?? (this.#options.signal.aborted ? null : { code: "incomplete", message: "The answer was cut short or refused, so nothing was saved.", status: null });
  }

  async *events(): AsyncGenerator<RunEvent> {
    if (this.#options.runId) RUNS.set(this.#options.runId, this);
    try {
      for (;;) {
        this.#dirty = false;
        this.#schedule();
        while (this.#events.length > 0) yield this.#events.shift()!;
        if (this.#thrown) throw this.#thrown;
        if (this.#options.signal.aborted && this.#working.size === 0) return;
        if (this.#working.size === 0 && this.#queue.length === 0) return;
        if (this.#dirty) continue;
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
          if (this.#dirty) resolve();
        });
        this.#wake = null;
      }
    } finally {
      this.ended = true;
      if (this.#options.runId && RUNS.get(this.#options.runId) === this) RUNS.delete(this.#options.runId);
    }
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * "Draft the whole map with the AI", or "Propose this part with the AI" (item 153, PR 2): the part requests asked for (the whole
 * map's when none are named), up to three at a time, each part saved as soon as it passes. The review of the definitions follows
 * the behaviors.
 */
export async function* runMapDraft(options: MapDraftOptions): AsyncGenerator<RunEvent> {
  const run = randomUUID();
  const start = await readCase(options);
  if (!start) {
    yield { type: "error", code: "case_unavailable", message: "The case could not be read.", status: null };
    return;
  }
  const request = options.request ?? { units: [], onlySourceId: null };
  const focusUnit = request.focus ? mapFocusUnit(request.focus.part) : null;
  const units = focusUnit ? [focusUnit] : request.units.length > 0 ? request.units : wholeMapUnits(start.data);
  const mapRun = new MapRun(options, run, partsWithVersions(start.data), mapFactsForPrompt(start.data).settingIds.size > 0);
  mapRun.add({ units, onlySourceId: request.onlySourceId });
  yield* mapRun.events();
}

/** One part request: read the case as it is now, ask, save what passes; then, after the behaviors, the review of the definitions. */
async function* runUnit(options: MapDraftOptions & { onCleared: () => void }, unit: MapUnitId, onlySourceId: string | null, run: string, before: ReadonlySet<MapPartId>): AsyncGenerator<RunEvent> {
  const current = await readCase(options);
  if (!current) {
    yield { type: "error", code: "case_unavailable", message: "The case could not be read.", status: null };
    return;
  }
  const spec = MAP_UNIT_SPECS[unit];
  const kind = spec.kind;
  const outcome: RequestOutcome | null = yield* request(options, unit, onlySourceId, current.data);
  if (!outcome || options.signal.aborted) return;
  const notesSession = current.data.sessionNotes?.startedAt ?? null;
  const sectionVersions = new Map(herSectionsOf(current.data).map((section) => [section.id, section.version]));
  const facts = kind === "map-behaviors" ? mapFactsForPrompt(current.data) : null;
  const all = toAnswerParts(kind, outcome.answer, outcome.checks, { notesSession, sectionVersions, settingIds: facts?.settingIds ?? new Set<string>(), behaviorIds: behaviorIdsOf(current.data) });
  // Only this part's lists: every item the map holds stays, the answer fills what is missing (the BCBA's text wins); open items join.
  // The BCBA's items as the request saw them: one the BCBA changed while it ran is left as the BCBA left it (item 157, PR C).
  const herBefore = herItemsSnapshot(current.data, spec.parts);
  const focus = options.request?.focus ?? null;
  const parts: Partial<Record<MapPartId, AnswerPart>> = {};
  if (focus) {
    // Complete or Correct (item 157, PR 2): only the part asked about, each item only while it is as it was when the request started.
    const before = mapItemsSnapshot(current.data, focus.part);
    if (all[focus.part]) parts[focus.part] = { ...all[focus.part]!, mode: "focus", focus: { collection: focus.collection, itemId: focus.itemId, fields: focus.fields, action: focus.action, approvedConfirmed: focus.approvedConfirmed, before } };
  } else for (const part of spec.parts) if (all[part]) parts[part] = { ...all[part]!, mode: "fill", herBefore };
  if (all.openItems) parts.openItems = { ...all.openItems, mode: "join" };
  const record: MapExtractionRecord = {
    id: randomUUID(),
    kind,
    unit,
    ...(onlySourceId ? { onlySourceId } : {}),
    // What was asked, never her words: a correction is not stored (the owner's decision of 5 Dec 2026).
    ...(focus ? { focus: { part: focus.part, collection: focus.collection, itemId: focus.itemId, fields: [...focus.fields], action: focus.action } } : {}),
    at: "",
    run,
    generation: outcome.generation,
    format: outcome.format,
    repaired: outcome.repaired,
    ...(outcome.repaired
      ? { repairUsed: outcome.repairUsed, problemsBeforeRepair: outcome.problemsBeforeRepair, repairScope: outcome.repairScope ?? "whole", repairCauses: outcome.repairCauses, repairValues: outcome.repairValues }
      : {}),
    problems: outcome.checks.problems,
    seconds: outcome.seconds,
  };
  if (options.signal.aborted) return;
  let written: MapPartId[] = [];
  let kept: MapPartId[] = [];
  let problemsLeft = outcome.checks.problems.length;
  const saved = await options.cases.changeCase(options.caseId, (data, _folder, now) => {
    const applied = applyMapAnswer(data, parts, { ...record, at: now }, before, now);
    written = applied.written;
    kept = applied.kept;
    // What the save itself left out (links, items over the limits) counts too (review round 2, M4).
    problemsLeft = applied.problems.length;
    return { save: applied.data, value: null };
  });
  if (saved.kind === "unavailable") {
    yield { type: "error", code: "case_unavailable", message: "The case could not be read.", status: null };
    return;
  }
  const result = saved.kind === "failed" ? { outcome: saved.outcome } : { outcome: "saved" as const, map: caseMapView(saved.data), summary: caseMapSummary(saved.data), version: null, itemId: null, plan: planView(saved.data), planSummary: planSummaryOf(saved.data) };
  yield { type: "map-saved", step: unit, result, written, kept, problems: problemsLeft };
  if (saved.kind === "failed") return;
  // One review of the definitions after the behaviors (T3), not after one small focused request. It never fails the part.
  if (unit !== "behaviors" || focus || options.signal.aborted) return;
  yield* runDefinitionReview({ ...options, run });
}

/**
 * One request of the draft, with its plain-JSON resend and its one repair, under one de-identification (T9, PR 4): the same
 * placeholders for every try, its engine ended when the request is done. Null when it failed (the error is reported); a
 * request that could not be de-identified sends nothing and says why.
 */
async function* request(options: MapDraftOptions, unit: MapUnitId, onlySourceId: string | null, data: CaseData): AsyncGenerator<RunEvent, RequestOutcome | null> {
  let privacy: OutgoingPrivacy;
  let sources: OutgoingSource[];
  try {
    privacy = privacyFor(data);
  } catch (error) {
    yield privacyFailureEvent(error) ?? { type: "error", code: "prepare_failed", message: "The case's sources could not be read.", status: null };
    return null;
  }
  try {
    sources = unitSources(outgoingSourcesOf(data), onlySourceId);
    if (sources.length === 0 && onlySourceId !== null) {
      yield { type: "error", code: "source_unavailable", message: "The document chosen for this part is no longer in the case, or its text could not be read.", status: null };
      return null;
    }
    return yield* requestWith(options, unit, onlySourceId !== null, data, privacy, sources);
  } catch (error) {
    const event = privacyFailureEvent(error);
    if (!event) throw error;
    yield event;
    return null;
  } finally {
    await privacy.close();
  }
}

async function* requestWith(options: MapDraftOptions, unit: MapUnitId, oneDocument: boolean, data: CaseData, privacy: OutgoingPrivacy, sources: OutgoingSource[]): AsyncGenerator<RunEvent, RequestOutcome | null> {
  const spec = MAP_UNIT_SPECS[unit];
  const kind = spec.kind;
  const focus = options.request?.focus ?? null;
  // A focused request answers in the list of the item asked for only (item 157, PR 2).
  const lists = focus ? mapFocusLists(focus) : spec.lists;
  // "Use only this document": that document and what the map holds, nothing else (item 153, PR 2).
  const herSections = oneDocument ? [] : herSectionsOf(data);
  const facts = kind === "map-behaviors" ? mapFactsForPrompt(data) : null;
  const mapSoFar = mapSoFarForPrompt(data, spec.parts);
  const notes = oneDocument ? "" : sessionNotes(data);
  // The rest of the assessment (item 157): every part but this one, the Plan and the report so far; none under "Use only this document".
  const assessment = oneDocument ? null : assessmentContextOf(data, { kind: "map", parts: spec.parts }, { sections: herSections.map((section) => section.id) }).source;
  const context: CheckContext & { behaviorIds: ReadonlySet<string> } = {
    sources: sources.map((source) => ({ id: source.id, title: source.title, text: source.text })),
    sections: herSections,
    notes,
    settingIds: facts?.settingIds ?? new Set<string>(),
    behaviorIds: behaviorIdsOf(data),
    instructions: kind === "map-behaviors" ? options.instructions : "",
  };
  const convert: ConvertContext = {
    notesSession: data.sessionNotes?.startedAt ?? null,
    sectionVersions: new Map(herSections.map((section) => [section.id, section.version])),
    settingIds: context.settingIds,
    behaviorIds: context.behaviorIds,
  };
  let format: MapAnswerFormat = formats.get(options.providerId) ?? "json-schema";
  /** The first answer that could be read, kept whatever the repair brings (review round 1, B1). */
  let first: { answer: MapAnswer; checks: CheckResult } | null = null;
  let repair: { previousAnswer: string; problems: string[]; whole: boolean } | null = null;
  let problemsBeforeRepair: string[] = [];
  let repairScope: RepairScope | null = null;
  let repairCauses: Record<string, number> = {};
  let repairValues = 0;
  const seconds: { answer: number; repair?: number } = { answer: 0 };
  let switched = false;
  let usage = zeroUsage;
  let cost: number | null = 0;
  let servedModel = options.model;
  let rulesVersions: Record<string, string> = {};
  let deidentified: unknown = null;
  // The answer passed its checks (or is saved with its flags) in placeholder form: only now is it restored, string by string,
  // in place, so what the checks found about each value still holds (T9, PR 4).
  const outcome = (answer: MapAnswer, checks: CheckResult, repairUsed: boolean): RequestOutcome => ({
    answer: privacy.restoreInPlace(answer),
    checks: { ...checks, problems: checks.problems.map((problem) => privacy.restore(problem)) },
    format,
    repaired: repair !== null,
    repairUsed,
    problemsBeforeRepair: problemsBeforeRepair.map((problem) => privacy.restore(problem)),
    repairScope,
    repairCauses,
    repairValues,
    seconds,
    generation: {
      provider: options.providerId,
      requestedModel: options.model,
      servedModel,
      effort: EFFORT,
      rulesVersions,
      sourcesUsed: sources.map(({ id, title }) => ({ id, title })),
      sectionsUsed: herSections.map(({ id, version }) => ({ id, version })),
      ...(kind === "map-behaviors" && options.instructions.trim() !== "" ? { instructions: options.instructions } : {}),
      ...(notes.trim() !== "" ? { notes } : {}),
      deidentified,
      usage,
      costUsd: cost,
    },
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const phase = repair ? "repairing" : switched ? "plain-json" : "writing";
    const started = Date.now();
    yield { type: "map-progress", step: unit, phase, characters: 0, ...(repair ? { values: repairValues, scope: repairScope ?? "whole" } : { arrived: 0, shown: 0 }) };
    let prepared;
    try {
      prepared = await prepareMapRequest({
        kind,
        sources,
        herSections,
        herMap: null,
        instructions: kind === "map-behaviors" ? options.instructions : null,
        notes,
        mapFacts: facts?.text ?? null,
        unit,
        mapSoFar,
        assessment,
        format,
        repair,
        lists: focus ? lists : null,
        focus: focus ? focusPrompt(focus, data) : null,
        rulesDir: options.rulesDir,
        privacy,
      });
    } catch (error) {
      options.log(`A case map request could not be prepared (${(error as NodeJS.ErrnoException).code ?? "error"}).`);
      if (first) return outcome(first.answer, first.checks, false);
      // Not de-identified, so not sent (fail closed): the screen says why.
      yield privacyFailureEvent(error) ?? { type: "error", code: "prepare_failed", message: "The case's sources could not be read.", status: null };
      return null;
    }
    rulesVersions = prepared.rulesVersions;
    deidentified = prepared.deidentified;
    // The checks read exactly what was sent: the sources, the BCBA's sections, the BCBA's notes and the BCBA's instructions in placeholder form.
    const sent = prepared.sent;
    context.sources = sent.sources.map((source) => ({ id: source.id, title: source.title, text: source.text }));
    context.sections = sent.herSections;
    context.notes = sent.notes;
    context.instructions = kind === "map-behaviors" ? (sent.instructions ?? "") : "";
    context.placeholders = (text) => privacy.unrestored(text).map((found) => found.text);
    let finished: FinishedText | null = null;
    let failure: { code: string; message: string; status: number | null } | null = null;
    let characters = 0;
    let reported = 0;
    // A first answer is read item by item as it arrives; a repair is small and is not.
    // A focused request is small and changes saved items: nothing is shown before it saves.
    const preview = repair === null && !focus ? new ArrivingItems(unit, context, convert, savedOf(data), privacy) : null;
    for await (const event of runSectionGeneration<FinishedText>({
      prepared,
      provider: options.provider,
      credential: options.credential,
      model: options.model,
      effort: EFFORT,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      section: `case-map:${kind}`,
      signal: options.signal,
      cacheKey: options.credential.kind === "chatgpt" ? caseCacheKey(options.caseId) : null,
      outputFormat: format === "json-schema" ? { name: `${MAP_SCHEMA_NAMES[kind]}_${focus ? lists.join("_") : unit}`, schema: mapAnswerSchema(kind, lists) } : null,
      onCleared: options.onCleared,
      save: async (text) => text,
      // JSON: parsed, checked and repaired in placeholder form, restored only after.
      restore: "none",
    })) {
      if (event.type === "text") {
        characters += event.delta.length;
        const arrivedBefore = preview?.arrived ?? 0;
        if (preview) for (const shown of preview.feed(event.delta)) yield { type: "map-preview", step: unit, ...shown };
        if (characters - reported >= PROGRESS_STEP || (preview?.arrived ?? 0) > arrivedBefore) {
          reported = characters;
          yield { type: "map-progress", step: unit, phase, characters, ...(preview ? { arrived: preview.arrived, shown: preview.shown } : { values: repairValues, scope: repairScope ?? "whole" }) };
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
      // The route does not take the schema: the same request as plain JSON, checked the same way.
      format = "plain-json";
      switched = true;
      formats.set(options.providerId, "plain-json");
      continue;
    }
    if (failure || !finished) {
      // The repair failed or was cut short: the first answer is saved as it is, with its flags.
      if (first) return outcome(first.answer, first.checks, false);
      if (failure) yield { type: "error", code: failure.code, message: failure.message, status: failure.status };
      else yield { type: "error", code: "incomplete", message: "The answer was cut short or refused, so nothing was saved.", status: null };
      return null;
    }
    const parsed = parseMapAnswer(kind, finished.text, lists);
    if (repair !== null) {
      if (!parsed.ok) {
        if (first) return outcome(first.answer, first.checks, false);
        yield { type: "error", code: "unreadable_answer", message: "The AI's answer could not be read, even after asking it again, so nothing was saved.", status: null };
        return null;
      }
      // What failed: the claims, and the objects that hold a text that failed on its own (a reasoning, a respondent).
      const failed = new Set<unknown>([...first?.checks.failedClaims ?? [], ...(first?.checks.failedFields.keys() ?? [])]);
      const answer = first ? mergeRepair(kind, first.answer, parsed.answer, first.checks.failing, first.checks.whole, failed) : parsed.answer;
      return outcome(answer, checkMapAnswer(kind, answer, context), true);
    }
    if (parsed.ok) {
      const checks = checkMapAnswer(kind, parsed.answer, context);
      if (checks.problems.length === 0) return outcome(parsed.answer, checks, false);
      first = { answer: parsed.answer, checks };
      problemsBeforeRepair = checks.problems;
      // Only what failed is quoted and asked for again (case map speed, 2026-11-23), and why is recorded.
      const input = repairInput(kind, parsed.raw, parsed.answer, checks);
      repairScope = input.scope;
      repairCauses = checks.causes;
      repairValues = checks.failedValues;
      repair = { previousAnswer: JSON.stringify(input.previousAnswer), problems: withItemKeys(checks.problems, parsed.answer).slice(0, 40), whole: input.scope === "whole" };
    } else {
      problemsBeforeRepair = parsed.problems;
      repairScope = "whole";
      repairCauses = { unreadable: parsed.problems.length };
      repairValues = 0;
      // The whole text, uncut: an answer that could not be read is asked again in full.
      repair = { previousAnswer: finished.text, problems: parsed.problems, whole: true };
    }
  }
  if (first) return outcome(first.answer, first.checks, false);
  yield { type: "error", code: "unreadable_answer", message: "The AI's answer could not be read, so nothing was saved.", status: null };
  return null;
}

/** What a focused request tells the prompt: the action, the list and item, the fields, and her correction (de-identified when sent). */
export function focusPrompt(focus: MapFocus, data: CaseData): { action: MapFocus["action"]; list: string; itemId: string | null; fields: string[]; correction: string | null } {
  return { action: focus.action, list: mapFocusLists(focus).join(" and "), itemId: focus.itemId, fields: focusFieldsOf(focus, data), correction: focus.correction };
}

/**
 * The fields a focused request names in its prompt (review of PR 2, M1): those she asked for, or, for "Complete this item", the
 * item's completable fields as the case is read now. Named, so an item of hers in an approved part (whose `emptyFields` the map
 * so far leaves out) is still asked for them. The save checks them again.
 */
export function focusFieldsOf(focus: MapFocus, data: CaseData): string[] {
  if (focus.fields.length > 0 || focus.action !== "complete" || focus.itemId === null) return [...focus.fields];
  const list = mapFillListOf(focus.part, focus.collection);
  const view = caseMapView(data).parts[focus.part];
  const item = (focus.collection === "groups" ? view.groups : view.items).find((entry) => entry.id === focus.itemId);
  return list && item ? mapCompletableFields(list, item as unknown as Record<string, unknown>) : [];
}

/**
 * A problem's place with its item's key ("caregivers[0].role…: … (item "new-1")"), since a
 * repair's quote holds only the items that failed, so their places in the first answer no
 * longer match.
 */
function withItemKeys(problems: readonly string[], answer: MapAnswer): string[] {
  const lists = answer as unknown as Record<string, unknown>;
  return problems.map((problem) => {
    const listed = /^([a-zA-Z]+)\[(\d+)\]/u.exec(problem);
    const items = listed ? lists[listed[1]] : null;
    const key = Array.isArray(items) ? (items[Number(listed![2])] as { key?: unknown } | undefined)?.key : undefined;
    return typeof key === "string" ? `${problem} (item “ ${key}”)` : problem;
  });
}

/** The part each list of an answer fills, for the items shown as they arrive. A group is shown once its request saves. */
const PREVIEW_PARTS: Partial<Record<string, MapPartId>> = {
  client: "client",
  caregivers: "caregivers",
  settings: "settings",
  deficits: "deficits",
  strengths: "strengths",
  facts: "facts",
  openItems: "openItems",
  report: "report",
  behaviors: "behaviors",
  risks: "risks",
};

/** What the map holds before a request, for its previews: the parts the BCBA approved, and each part's items, the BCBA's (changed by hand) apart. */
interface SavedItems {
  approved: ReadonlySet<MapPartId>;
  items: ReadonlyMap<MapPartId, ReadonlySet<string>>;
  hers: ReadonlyMap<MapPartId, ReadonlySet<string>>;
}

function savedOf(data: CaseData): SavedItems {
  const view = caseMapView(data);
  const approved = new Set<MapPartId>();
  const items = new Map<MapPartId, Set<string>>();
  const hers = new Map<MapPartId, Set<string>>();
  for (const [part, partView] of Object.entries(view.parts) as Array<[MapPartId, (typeof view.parts)[MapPartId]]>) {
    if (partView.status === "approved") approved.add(part);
    items.set(part, new Set(partView.items.map((item) => item.id)));
    hers.set(part, new Set(partView.items.filter((item) => item.editedAt !== null).map((item) => item.id)));
  }
  return { approved, items, hers };
}

/** An item shown as it arrives: its part, its own id ("preview:…"), and the saved item it would replace, if any. */
interface ShownItem {
  part: MapPartId;
  id: string;
  item: Record<string, unknown>;
  replaces: string | null;
}

/**
 * The items of an answer as they arrive (case map speed, 2026-11-23): each one read as
 * soon as its JSON closes, checked on its own (its quotes, numbers and links, as the whole
 * answer's checks do), and, when it passes, put in the map's stored shape to be shown
 * read-only. Checks across items (keys used twice, a group's members) wait for the whole
 * answer, as does every save.
 *
 * Only what the save would write is shown (review round 1 of case map speed, S4): nothing
 * of a part the BCBA approved, nothing under the id of an item the BCBA changed by hand (the BCBA's is
 * kept), and no client when one is saved (the screen shows the saved one). An item under
 * the id of a saved item is that item's new version, and says which it replaces.
 */
class ArrivingItems {
  readonly #scanner = new JsonItemScanner();
  readonly #kind: MapRequestKind;
  readonly #unit: MapUnitId;
  readonly #context: CheckContext & { behaviorIds: ReadonlySet<string> };
  readonly #convert: ConvertContext;
  readonly #saved: SavedItems;
  readonly #privacy: OutgoingPrivacy;
  /** The behaviors' keys arrived so far: a risk that arrives after them may name them. */
  readonly #behaviorKeys = new Set<string>();
  arrived = 0;
  shown = 0;

  constructor(unit: MapUnitId, context: CheckContext & { behaviorIds: ReadonlySet<string> }, convert: ConvertContext, saved: SavedItems, privacy: OutgoingPrivacy) {
    const kind = MAP_UNIT_SPECS[unit].kind;
    this.#unit = unit;
    this.#privacy = privacy;
    this.#kind = kind;
    this.#context = context;
    this.#convert = convert;
    this.#saved = saved;
  }

  feed(piece: string): ShownItem[] {
    const out: ShownItem[] = [];
    for (const closed of this.#scanner.feed(piece)) {
      this.arrived++;
      const shown = this.#check(closed);
      if (!shown) continue;
      this.shown++;
      out.push(shown);
    }
    return out;
  }

  #check(closed: ClosedItem): ShownItem | null {
    let value: unknown;
    try {
      value = JSON.parse(closed.text);
    } catch {
      return null;
    }
    if (closed.list === "behaviors" && typeof (value as { key?: unknown }).key === "string") this.#behaviorKeys.add((value as { key: string }).key);
    const part = PREVIEW_PARTS[closed.list];
    if (!part || this.#saved.approved.has(part)) return null;
    if (part === "client" && (this.#saved.items.get("client")?.size ?? 0) > 0) return null;
    const alone: Record<string, unknown> = this.#kind === "map-facts" ? { client: null, caregivers: [], settings: [], deficits: [], strengths: [], facts: [], openItems: [], report: [] } : { behaviors: [], groups: [], risks: [], openItems: [] };
    // Only the lists of this part request, and its open items.
    if (!(closed.list in alone) || (closed.list !== "openItems" && !MAP_UNIT_SPECS[this.#unit].lists.includes(closed.list))) return null;
    alone[closed.list] = closed.index === null ? value : [value];
    const parsed = parseMapAnswer(this.#kind, JSON.stringify(alone));
    if (!parsed.ok) return null;
    const behaviorIds = new Set([...this.#context.behaviorIds, ...this.#behaviorKeys]);
    const checks = checkMapAnswer(this.#kind, parsed.answer, { ...this.#context, behaviorIds });
    if (checks.problems.length > 0) return null;
    // Checked in placeholder form, shown restored: each item on its own.
    const parts = toAnswerParts(this.#kind, this.#privacy.restoreInPlace(parsed.answer), checks, { ...this.#convert, behaviorIds });
    const item = parts[part]?.items[0];
    if (!item) return null;
    // Open items are joined to the saved ones, never in place of one.
    const key = part === "openItems" ? null : String(item.key);
    if (key !== null && this.#saved.hers.get(part)?.has(key)) return null;
    const replaces = key !== null && this.#saved.items.get(part)?.has(key) ? key : null;
    return { part, id: `preview:${this.#unit}:${closed.list}:${closed.index ?? 0}`, item, replaces };
  }
}

/** The ids of the behaviors the map holds now: a group or a risk of an update may name them. */
function behaviorIdsOf(data: CaseData): Set<string> {
  return new Set(caseMapView(data).parts.behaviors.items.map((item) => (item as { id: string }).id));
}

/* From an answer to the map's stored shape */

interface ConvertContext {
  notesSession: string | null;
  sectionVersions: ReadonlyMap<string, number>;
  /** The settings the map has: a behavior's other setting links are left out, with an open item (review round 1, B2). */
  settingIds: ReadonlySet<string>;
  /** The behaviors the map has (an update's groups and risks may name them by id). */
  behaviorIds: ReadonlySet<string>;
}

const UNFOUND_CHECK = MAP_UNFOUND_CHECK;
const NUMBER_CHECK = MAP_NUMBER_CHECK;
const NO_REF_CHECK = MAP_NO_REF_CHECK;
const PDF_NUMBER_CHECK = "A number of this value is only in a PDF's quote, which the app cannot check yet: check it against the PDF.";
const CUT_CHECK = "This value was longer than the map allows, even after the AI was asked to shorten it, so it was cut: check it against the source.";
const QUOTE_CUT_CHECK = "This quote was cut to fit: check the value against the source.";
/** A text that is not a claim, cut to fit: the note goes on what holds it (review round 1 of case map speed, M1). */
const textCutCheck = (what: string) => `The ${what} was longer than the map allows, even after the AI was asked to shorten it, so it was cut: check it.`;

/**
 * A check with a note after it, both kept within the check's limit (review round 1 of case
 * map speed, M2): a value flagged for another reason and cut is told both.
 */
export function joinChecks(check: string | null, note: string): string {
  if (!check) return note;
  if (check.includes(note)) return check;
  const room = TEXT_LIMITS.check - note.length - 1;
  return `${check.length <= room ? check : cutText(check, room)} ${note}`;
}

/** A quote's passage of at most the limit, from the word at `start`, ending at a word. */
function windowAt(quote: string, start: number): string {
  const room = quote.slice(start, start + TEXT_LIMITS.quote);
  if (start + TEXT_LIMITS.quote >= quote.length) return room.trimEnd();
  const space = room.lastIndexOf(" ");
  return (space > TEXT_LIMITS.quote / 2 ? room.slice(0, space) : room).trimEnd();
}

/**
 * A quote cut to the limit at words, with no mark added, so it is still as the source writes
 * it and still found. It keeps the passage that holds the value's numbers the quote gives
 * (review round 1 of case map speed, S3): its first words when they do, else a passage
 * that does, the numbers in its middle. `lost` when no passage holds them all.
 */
export function cutQuote(quote: string, numbers: readonly string[] = []): { quote: string; lost: boolean } {
  if (quote.length <= TEXT_LIMITS.quote) return { quote, lost: false };
  const inQuote = numbersIn(quote);
  const wanted = numbers.filter((number) => inQuote.some((quoted) => sameNumber(number, quoted)));
  const holdsAll = (text: string) => {
    const held = numbersIn(text);
    return wanted.every((number) => held.some((quoted) => sameNumber(number, quoted)));
  };
  const first = windowAt(quote, 0);
  if (holdsAll(first)) return { quote: first, lost: false };
  // Of the passages that hold them all, the middle one: the numbers with words on both sides.
  const holding: number[] = [];
  for (let start = 1; start < quote.length; start++) {
    if (quote[start - 1] === " " && quote[start] !== " " && holdsAll(windowAt(quote, start))) holding.push(start);
  }
  if (holding.length === 0) return { quote: first, lost: true };
  return { quote: windowAt(quote, holding[Math.floor(holding.length / 2)]), lost: false };
}
const NOT_HERS_CHECK = "Marked as yours, but it names none of your sections or your notes: check it.";

/** The answer's parts as the map stores them, with each item's key (src/main/case-map.ts turns keys into ids). */
export function toAnswerParts(kind: MapRequestKind, answer: MapAnswer, checks: CheckResult, context: ConvertContext): Partial<Record<MapPartId, AnswerPart>> {
  // A ref the checks never reached is not vouched for: "not-found", never the PDF's "not-checked" (review round 1, M6).
  const checkOf = (item: AnswerRef) => checks.quotes.get(item) ?? "not-found";
  /** A quote cut to fit lost a number of the value it vouched for (S3): set by `ref`, read by its caller. */
  let quoteLost = false;
  const ref = (item: AnswerRef, numbers: readonly string[] = []): Record<string, unknown> => {
    const checked = checkOf(item);
    // A quote still too long after the repair is cut to fit, keeping the passage with the value's numbers: still word for word, so still found.
    const cut = cutQuote(item.quote, numbers);
    if (cut.lost && checked === "found") quoteLost = true;
    const quote = cut.quote;
    // The BCBA's own text needs no quote (owner's decision 2, 2026-12-04): the ref names the BCBA's section or the BCBA's notes. A quote the AI added
    // anyway is dropped, never stored unchecked under the BCBA's text (review of item 153 PR 2, N2).
    if (checked === "hers") {
      const own = {};
      if (item.kind === "section") {
        const version = context.sectionVersions.get(item.id);
        return { kind: "section", sectionId: item.id, ...(version ? { version } : {}), ...own };
      }
      return { kind: "note", ...(context.notesSession ? { session: context.notesSession } : {}), ...own };
    }
    if (item.kind === "source") return { kind: "source", sourceId: item.id, quote, checked };
    if (item.kind === "section") {
      const version = context.sectionVersions.get(item.id);
      return { kind: "section", sectionId: item.id, ...(version ? { version } : {}), quote, checked };
    }
    return { kind: "note", ...(context.notesSession ? { session: context.notesSession } : {}), quote, checked };
  };
  /** A claim's refs as stored, and whether a cut quote lost one of its numbers. */
  const refsOf = (refs: readonly AnswerRef[], text: string) => {
    quoteLost = false;
    const numbers = numbersIn(text);
    const stored = refs.map((item) => ref(item, numbers));
    return { refs: stored, lost: quoteLost };
  };
  /** A claim's check before any cut: its own, or what the checks found. */
  const baseOf = (value: AnswerClaim, options: { proposedUnlessSourced?: boolean } = {}) => {
    let check = value.check;
    let origin: string = value.origin;
    // "her" only when it names a section of hers or the BCBA's notes that was sent (review round 1, S2; owner's decision 2 of
    // 2026-12-04: no quote is needed for the BCBA's own text).
    if (origin === "her" && !value.refs.some((item) => item.kind !== "source" && (checkOf(item) === "found" || checkOf(item) === "hers"))) {
      origin = "extracted";
      check ??= NOT_HERS_CHECK;
    }
    // A caregiver's mitigation is a fact only when a source states it (review round 1, S3).
    if (options.proposedUnlessSourced && !value.refs.some((item) => item.kind === "source" && checkOf(item) === "found")) origin = "proposed";
    if (!check && value.refs.some((item) => checkOf(item) === "not-found")) check = UNFOUND_CHECK;
    if (!check && checks.numbers.has(value)) check = NUMBER_CHECK;
    if (!check && checks.pdfNumbers.has(value)) check = PDF_NUMBER_CHECK;
    if (!check && (origin === "extracted" || origin === "her") && value.refs.length === 0) check = NO_REF_CHECK;
    return { check, origin };
  };
  const claim = (value: AnswerClaim | null, options: { proposedUnlessSourced?: boolean } = {}): Record<string, unknown> | null => {
    if (!value) return null;
    const base = baseOf(value, options);
    const origin = base.origin;
    let check = base.check;
    const { refs, lost } = refsOf(value.refs, value.value);
    // A value still longer than its field allows after the repair is cut to fit, with a [CHECK] (owner's decision, 2026-11-23),
    // told after any earlier check (M2).
    const max = limitOf(value);
    const tooLong = value.value.length > max;
    if (tooLong) check = joinChecks(check, CUT_CHECK);
    if (lost) check = joinChecks(check, QUOTE_CUT_CHECK);
    return { value: tooLong ? cutText(value.value, max) : value.value, refs, origin, check: check === null ? null : cutText(check, TEXT_LIMITS.check) };
  };
  const claims = (values: readonly AnswerClaim[]) => values.map((value) => claim(value)!);
  /**
   * A score row, one claim on the wire, stored as today's five claims (owner's decision,
   * 2026-11-23): each field with the row's refs and origin. The row's own [CHECK] goes on its
   * score (or its first field); a number the quotes do not give is flagged on the field that
   * holds it.
   */
  const scoreClaims = (row: ScoreRow): Record<string, Record<string, unknown> | null> => {
    const base = baseOf(row);
    const { refs, lost } = refsOf(row.refs, row.value);
    const holder = row.score !== null ? "score" : SCORE_FIELDS.find((field) => row[field] !== null);
    const unquoted = checks.unquotedNumbers.get(row) ?? [];
    const unquotedFields = checks.unquotedFields.get(row);
    // "A number is not in its quote" belongs to the field that holds the number, not to the row.
    const rowCheck = base.check === NUMBER_CHECK && unquoted.length > 0 ? null : base.check;
    return Object.fromEntries(
      SCORE_FIELDS.map((field) => {
        const value = row[field];
        if (value === null) return [field, null];
        const ownNumber = unquotedFields ? unquotedFields.has(field) : numbersIn(value).some((number) => unquoted.includes(number));
        const tooLong = value.length > SCORE_LIMITS[field];
        let check: string | null = field === holder && rowCheck ? rowCheck : ownNumber ? NUMBER_CHECK : null;
        if (tooLong) check = joinChecks(check, CUT_CHECK);
        if (lost && field === holder) check = joinChecks(check, QUOTE_CUT_CHECK);
        return [field, { value: tooLong ? cutText(value, SCORE_LIMITS[field]) : value, refs, origin: base.origin, check: check === null ? null : cutText(check, TEXT_LIMITS.check) }];
      }),
    );
  };
  // An open item's question, choices, group and weight are kept when the AI gave them (item 155); its target names an item by
  // its key in this answer (or its id in the map), which the save turns into the item's id (applyMapAnswer).
  type OpenIn = { kind: string; text: string; homeSection: number | null; question?: string; choices?: string[]; group?: string; weight?: string; target?: { part: string; key: string; field: string } };
  const openItems = (items: ReadonlyArray<OpenIn>): AnswerItem[] =>
    items.map((item, index) => ({
      key: `new-open-${kind}-${index + 1}`,
      kind: item.kind,
      ...(item.question ? { question: item.question } : {}),
      text: item.text,
      ...(item.choices && item.choices.length > 0 ? { choices: item.choices } : {}),
      ...(item.group ? { group: item.group } : {}),
      ...(item.weight ? { weight: item.weight } : {}),
      itemRef: null,
      ...(item.target ? { target: item.target } : {}),
      homeSection: item.homeSection,
      status: "open",
    }));

  if (kind === "map-facts") {
    const facts = answer as FactsAnswer;
    const client = facts.client;
    return {
      client: {
        items: client
          ? [
              {
                key: "client",
                age: claim(client.age),
                diagnosis: claim(client.diagnosis),
                // Never the AI's, even in its own client item: the BCBA never uses it (item 157, PR C, S4).
                severityLevel: null,
                evaluator: claim(client.evaluator),
                evaluationDate: claim(client.evaluationDate),
                medications: claims(client.medications),
                school: claim(client.school),
                grade: claim(client.grade),
                schedule: claim(client.schedule),
                iep: claim(client.iep),
                otherServices: client.otherServices.map((service) => ({ name: claim(service.name), provider: claim(service.provider), paid: claim(service.paid) })),
                languages: claims(client.languages),
              },
            ]
          : [],
      },
      caregivers: {
        items: facts.caregivers.map((item) => ({
          key: item.key,
          role: claim(item.role),
          language: claim(item.language),
          availability: claim(item.availability),
          participation: claim(item.participation),
          limits: claim(item.limits),
          mitigation: claim(item.mitigation, { proposedUnlessSourced: true }),
        })),
      },
      settings: { items: facts.settings.map((item) => ({ key: item.key, name: claim(item.name), kind: claim(item.kind), evidence: claim(item.evidence), by: claim(item.by), dates: claim(item.dates) })) },
      deficits: {
        items: facts.deficits.map((item) => ({
          key: item.key,
          area: claim(item.area),
          scores: item.scores.map((row) => scoreClaims(row)),
          evidence: claims(item.evidence),
          impact: claim(item.impact),
        })),
      },
      strengths: { items: facts.strengths.map((item) => ({ key: item.key, text: claim(item.text), kind: claim(item.kind), setting: claim(item.setting) })) },
      facts: { items: facts.facts.map((item) => ({ key: item.key, text: claim(item.text), homeSection: item.homeSection })) },
      // Report items before the open items: a report item cut to fit adds one (M1).
      ...(() => {
        const cutNotes: Array<{ kind: string; text: string; homeSection: number | null }> = [];
        const report = facts.report.map((item, index) => {
          const { refs, lost } = refsOf(item.refs, item.text);
          const what = `The report item "${cutText(item.text, 80)}"`;
          if (item.text.length > TEXT_LIMITS.report) cutNotes.push({ kind: "check", text: `${what} was longer than the map allows, even after the AI was asked to shorten it, so it was cut: check it.`, homeSection: null });
          if (lost) cutNotes.push({ kind: "check", text: `${what}: a quote was cut to fit, so check the item against the source.`, homeSection: null });
          return { key: `new-report-${index + 1}`, kind: item.kind, text: cutText(item.text, TEXT_LIMITS.report), sections: item.sections, refs, status: "open" };
        });
        return { openItems: { items: openItems([...facts.openItems, ...cutNotes]) }, report: { items: report } };
      })(),
    };
  }
  const found = answer as BehaviorsAnswer;
  // Links to nothing the map has are left out, each with an open item, so one bad link never costs the answer (review round 1, B2).
  const unlinked: Array<{ kind: string; text: string; homeSection: number | null }> = [];
  const behaviorKeys = new Set([...found.behaviors.map((item) => item.key), ...context.behaviorIds]);
  const nameOf = (item: { key: string; name: AnswerClaim | null }) => item.name?.value ?? item.key;
  const knownBehaviors = (keys: readonly string[], owner: string) => {
    const known = keys.filter((key) => behaviorKeys.has(key));
    const dropped = keys.filter((key) => !behaviorKeys.has(key));
    if (dropped.length > 0) unlinked.push({ kind: "check", text: `${owner} named behaviors that are not in the map (${dropped.join(", ")}): link the right ones by hand.`, homeSection: null });
    return known;
  };
  /**
   * A behavior's function as stored. A reasoning, a respondent or a check still too long
   * after the repair is cut to fit, and the function's check says so (review round 1 of
   * case map speed, M1), after any check it had.
   */
  const functionOf = (fn: BehaviorsAnswer["behaviors"][number]["function"]) => {
    const cut: string[] = [];
    const fit = (text: string | null, max: number, what: string) => {
      if (text === null || text.length <= max) return text;
      cut.push(what);
      return cutText(text, max);
    };
    const evidence = fn.evidence.map((entry) => ({ tool: entry.tool, respondent: fit(entry.respondent, TEXT_LIMITS.respondent, "respondent of an evidence"), result: claim(entry.result), supports: entry.supports }));
    const reasoning = fit(fn.reasoning, TEXT_LIMITS.reasoning, "reasoning");
    let check = fn.check;
    if (check !== null && check.length > TEXT_LIMITS.check) cut.push("function's check");
    for (const what of [...new Set(cut)]) check = joinChecks(check, textCutCheck(what));
    return { primary: fn.primary, secondary: fn.secondary, origin: "hypothesis", evidence, reasoning, check: check === null ? null : cutText(check, TEXT_LIMITS.check) };
  };
  const behaviors = found.behaviors.map((item) => {
    const settingIds = item.settingIds.filter((id) => context.settingIds.has(id));
    const dropped = item.settingIds.filter((id) => !context.settingIds.has(id));
    if (dropped.length > 0) unlinked.push({ kind: "check", text: `${nameOf(item)}: the AI named settings that are not in the map (${dropped.join(", ")}). Link its settings by hand.`, homeSection: null });
    return {
      key: item.key,
      name: claim(item.name),
      topographies: claims(item.topographies),
      measure: claim(item.measure),
      definition: claim(item.definition),
      onset: claim(item.onset),
      offset: claim(item.offset),
      examples: claims(item.examples),
      nonExamples: claims(item.nonExamples),
      baseline: {
        observations: item.baseline.observations.map((observation) => {
          // The app's minutes from the length the notes give (review round 1, S7), never the AI's.
          const minutes = observation.length ? minutesOfLength(observation.length.value) : null;
          return {
            date: claim(observation.date),
            setting: claim(observation.setting),
            length: claim(observation.length),
            minutes: minutes === null ? null : { value: String(minutes), refs: [{ kind: "app" }], origin: "app", check: null },
            value: claim(observation.value),
          };
        }),
        other: claims(item.baseline.other),
      },
      // Intensity is the BCBA's only (D19).
      intensity: null,
      settingIds,
      antecedents: claims(item.antecedents),
      consequences: claims(item.consequences),
      function: functionOf(item.function),
      // Barrier tags from the BCBA's list, as proposals (D18).
      barriers: item.barriers.length > 0 ? { value: item.barriers, refs: [], origin: "proposed", check: null } : null,
      risks: claims(item.risks),
    };
  });
  const groups = found.groups.map((group) => {
    // A group's nature or reason cut to fit is named in an open item (M1): a group has no check of its own.
    const nature = cutText(group.nature, TEXT_LIMITS.nature);
    for (const [what, text, max] of [["nature", group.nature, TEXT_LIMITS.nature], ["reason", group.reason, TEXT_LIMITS.reason]] as const) {
      if (text.length > max) unlinked.push({ kind: "check", text: `The group "${nature}": its ${what} was longer than the map allows, even after the AI was asked to shorten it, so it was cut: check it.`, homeSection: null });
    }
    return { key: group.key, behaviorKeys: knownBehaviors(group.behaviorKeys, `The group "${group.nature}"`), nature, function: group.function, measure: group.measure, reason: cutText(group.reason, TEXT_LIMITS.reason), origin: "hypothesis" };
  });
  const risks = found.risks.map((risk) => ({ key: risk.key, behaviorKeys: knownBehaviors(risk.behaviorKeys, `The risk "${risk.what?.value.slice(0, 80) ?? risk.key}"`), what: claim(risk.what), evidence: claims(risk.evidence), level: claim(risk.level) }));
  return {
    behaviors: { items: behaviors, groups },
    risks: { items: risks },
    // The open items of the behaviors join those the facts request wrote.
    openItems: { items: openItems([...found.openItems, ...unlinked]), mode: "join" },
  };
}
