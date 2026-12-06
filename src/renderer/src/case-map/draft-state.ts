import type { DraftingProvider, GenerationUpdateEvent, MapSaveResult } from "../../../shared/api.ts";
import { MAP_UNIT_SPECS, type MapFocus, type MapPartId, type MapUnitId } from "../../../shared/case-map.ts";

/*
 * The case map's AI run, and the review run's, as each event of a generation changes them: plain functions, so they are tested
 * in node (tests/map-draft-state.test.ts; review of T3, finding 5). The store in draft.ts holds them and calls these.
 *
 * A run is made of part requests (item 153, PR 2): up to three at a time, each with its own state (waiting, working, ready,
 * failed with a retry), so she reads at a glance how many parts are ready and about how long is left.
 */

/** An item of the answer that passed its checks, not saved yet (case map speed, 2026-11-23). */
export interface MapPreview {
  step: MapUnitId;
  part: MapPartId;
  /** The preview's own id ("preview:…"), never an item id of the map. */
  id: string;
  item: Record<string, unknown>;
  /** The saved item it is a new version of (an update), shown with it; null for a new item. */
  replaces: string | null;
}

/** Where one part request is: waiting its turn, at work (writing, fixing values, or waiting out the provider's rate limit), ready, failed, or stopped. */
export type UnitState = "waiting" | "working" | "repairing" | "rate-limited" | "ready" | "failed" | "stopped";

export interface UnitProgress {
  unit: MapUnitId;
  state: UnitState;
  /** When it started and ended (Date.now()), for the time shown and the estimate. */
  startedAt: number | null;
  endedAt: number | null;
  characters: number;
  /** Of the answer being written: the items that arrived, and those that passed their checks. */
  arrived: number;
  shown: number;
  /** While a repair runs: how many values it is asked to fix, and what it asks for again (S5). */
  values: number;
  scope: "values" | "items" | "whole";
  /** While it waits out a rate limit: when it tries again. */
  retryAt: number | null;
  /** The parts it wrote, the approved ones it left as they were, and the problems the checks still found. */
  written: MapPartId[];
  kept: MapPartId[];
  problems: number;
  /** Items were shown as they arrived (a part that then failed showed items that were not saved: M5). */
  previewed: boolean;
  /** The one document it reads alone ("Only this document"), or null for all of them: Try again keeps it (S5). */
  onlySourceId: string | null;
  /** Why it failed: the provider's error code (src/renderer/src/ai-errors.ts) and its English message, shown only under "Technical details" (T11). */
  failure: { code: string | null; message: string } | null;
}

export type MapDraftOutcome =
  /** Every part saved. */
  | { kind: "saved" }
  /** Some parts saved, others failed or were stopped: each part says which. A failure of the run itself keeps its code and message. */
  | { kind: "partial"; message: string | null; code: string | null }
  | { kind: "stopped" }
  | { kind: "failed"; message: string; code: string | null }
  | { kind: "refused" };

export interface MapDraft {
  id: string;
  caseId: string;
  provider: DraftingProvider;
  phase: "starting" | "running" | "done";
  /** When the run started (Date.now()). */
  startedAt: number;
  /** Its part requests, in the order they were asked for. */
  units: UnitProgress[];
  /** How many go at a time (lowered after a rate limit). */
  concurrency: number;
  /** The items that passed their checks and are not saved yet. */
  previews: MapPreview[];
  /** The review of the definitions that follows the behaviors (T3): running, and how it ended (null before it ends, or when it did not run). */
  reviewing: boolean;
  review: "done" | "failed" | null;
  outcome: MapDraftOutcome | null;
  /** A focused request (item 157, PR 2: Complete or Correct on a field, an item or a part), so the field it works on shows it. */
  focus: MapFocus | null;
}

/** "Review the definitions again" (T3; owner's decision 2A): one request on its own, one per case at a time. */
export interface MapReviewRun {
  id: string;
  caseId: string;
  phase: "running" | "done";
  /** How it ended: its record saved (done or failed), or it did not run (stopped, or an error before anything was saved). */
  outcome: "done" | "failed" | "stopped" | "not-run" | null;
}

/** A map saved by an event: the screen's listeners get it, with the parts it wrote. */
export type SavedMap = Extract<MapSaveResult, { outcome: "saved" }>;

export function freshUnit(unit: MapUnitId): UnitProgress {
  return { unit, onlySourceId: null, state: "waiting", startedAt: null, endedAt: null, characters: 0, arrived: 0, shown: 0, values: 0, scope: "values", retryAt: null, written: [], kept: [], problems: 0, previewed: false, failure: null };
}

export function freshDraft(id: string, caseId: string, provider: DraftingProvider, now: number, units: readonly MapUnitId[] = [], focus: MapFocus | null = null): MapDraft {
  return { id, caseId, provider, phase: "starting", startedAt: now, units: units.map(freshUnit), concurrency: 3, previews: [], reviewing: false, review: null, outcome: null, focus };
}

/** The parts asked for again ("Try again", or "Propose this part" while the run works): back to waiting. */
export function requeueUnits(draft: MapDraft, units: readonly MapUnitId[]): MapDraft {
  const known = new Set(draft.units.map((progress) => progress.unit));
  return {
    ...draft,
    units: [...draft.units.map((progress) => (units.includes(progress.unit) && !isActive(progress.state) ? freshUnit(progress.unit) : progress)), ...units.filter((unit) => !known.has(unit)).map(freshUnit)],
  };
}

const isActive = (state: UnitState) => state === "waiting" || state === "working" || state === "repairing" || state === "rate-limited";
const isOver = (state: UnitState) => state === "ready" || state === "failed" || state === "stopped";

function withUnit(draft: MapDraft, unit: MapUnitId, change: (progress: UnitProgress) => UnitProgress): MapDraft {
  const known = draft.units.some((progress) => progress.unit === unit);
  const units = known ? draft.units : [...draft.units, freshUnit(unit)];
  return { ...draft, units: units.map((progress) => (progress.unit === unit ? change(progress) : progress)) };
}

/**
 * A run after one event: its next state (null when the event changes nothing) and the map an event saved, if any. A part that
 * fails never takes the other parts' saved content away; while the review that follows the behaviors runs, its error or refusal
 * is recorded as the review's (T3).
 */
export function reduceDraft(current: MapDraft, event: GenerationUpdateEvent, now: number): { next: MapDraft | null; saved: SavedMap | null } {
  switch (event.type) {
    case "map-plan": {
      const known = new Set(current.units.map((progress) => progress.unit));
      const units = [...current.units, ...event.units.filter((unit) => !known.has(unit)).map(freshUnit)].map((progress) => ({ ...progress, onlySourceId: event.onlySources?.[progress.unit] ?? null }));
      return { next: { ...current, phase: "running", concurrency: event.concurrency, units }, saved: null };
    }
    case "map-progress": {
      const next = withUnit({ ...current, phase: "running" }, event.step, (progress) => {
        // A new answer (the plain-JSON resend, or a try after a rate limit) replaces what the last one showed; a repair keeps it.
        const newAnswer = event.phase !== "repairing" && event.characters === 0;
        return {
          ...progress,
          state: event.phase === "waiting" ? "rate-limited" : event.phase === "repairing" ? "repairing" : "working",
          startedAt: progress.startedAt ?? now,
          endedAt: null,
          characters: event.characters,
          arrived: event.arrived ?? (newAnswer ? 0 : progress.arrived),
          shown: event.shown ?? (newAnswer ? 0 : progress.shown),
          values: event.values ?? progress.values,
          scope: event.scope ?? progress.scope,
          retryAt: event.phase === "waiting" ? now + (event.retryInSeconds ?? 0) * 1000 : null,
          failure: null,
        };
      });
      const newAnswer = event.phase !== "repairing" && event.characters === 0;
      return { next: newAnswer ? { ...next, previews: next.previews.filter((preview) => preview.step !== event.step) } : next, saved: null };
    }
    case "map-preview": {
      const next = withUnit(current, event.step, (progress) => ({ ...progress, previewed: true }));
      return {
        next: { ...next, previews: [...next.previews.filter((preview) => preview.id !== event.id), { step: event.step, part: event.part, id: event.id, item: event.item, replaces: event.replaces ?? null }] },
        saved: null,
      };
    }
    case "map-saved": {
      const ok = event.result.outcome === "saved";
      const next = withUnit(current, event.step, (progress) => ({
        ...progress,
        state: ok ? "ready" : "failed",
        endedAt: now,
        written: ok ? event.written : [],
        kept: ok ? event.kept : [],
        problems: ok ? event.problems : 0,
        failure: ok ? null : { code: null, message: "" },
      }));
      // The saved map now holds them (or the save failed): this part's previews go.
      return { next: { ...next, previews: next.previews.filter((preview) => preview.step !== event.step) }, saved: ok ? (event.result as SavedMap) : null };
    }
    case "map-unit-failed": {
      const next = withUnit(current, event.step, (progress) => ({ ...progress, state: "failed", endedAt: now, retryAt: null, failure: { code: event.code, message: event.message } }));
      return { next: { ...next, previews: next.previews.filter((preview) => preview.step !== event.step) }, saved: null };
    }
    case "map-review":
      return { next: { ...current, reviewing: true }, saved: null };
    case "map-review-saved":
      return { next: { ...current, reviewing: false, review: event.result.outcome === "saved" ? event.status : "failed" }, saved: event.result.outcome === "saved" ? event.result : null };
    case "refusal":
      return { next: current.reviewing ? null : { ...current, outcome: { kind: "refused" } }, saved: null };
    case "error":
      if (current.reviewing) return { next: null, saved: null };
      return { next: { ...current, outcome: readyCount(current) > 0 ? { kind: "partial", message: event.message, code: event.code } : { kind: "failed", message: event.message, code: event.code } }, saved: null };
    case "finished": {
      // What had not finished when the run ended was stopped (or never reached).
      const units = current.units.map((progress) => (isOver(progress.state) ? progress : { ...progress, state: "stopped" as const, endedAt: now, retryAt: null }));
      const ready = units.filter((progress) => progress.state === "ready").length;
      const allReady = units.length > 0 && ready === units.length;
      const outcome: MapDraftOutcome =
        current.outcome ?? (allReady ? { kind: "saved" } : ready > 0 ? { kind: "partial", message: null, code: null } : event.cancelled ? { kind: "stopped" } : { kind: "failed", message: units.find((progress) => progress.failure)?.failure?.message ?? "", code: units.find((progress) => progress.failure)?.failure?.code ?? null });
      // Nothing more is saved: whatever was only previewed goes.
      return { next: { ...current, units, phase: "done", outcome, previews: [], reviewing: false }, saved: null };
    }
    default:
      return { next: null, saved: null };
  }
}

/** How many parts of the run are ready. */
export function readyCount(draft: Pick<MapDraft, "units">): number {
  return draft.units.filter((progress) => progress.state === "ready").length;
}

/** The parts the run works on now or will (the screen keeps her from approving or proposing them twice). */
export function activeParts(draft: MapDraft | null): Set<MapPartId> {
  const out = new Set<MapPartId>();
  if (!draft || draft.phase === "done") return out;
  for (const progress of draft.units) if (isActive(progress.state)) for (const part of MAP_UNIT_SPECS[progress.unit].parts) out.add(part);
  return out;
}

/** The state of the part request that fills a part in this run, or null when the run has none. */
export function unitOfPart(draft: MapDraft | null, unit: MapUnitId): UnitProgress | null {
  return draft?.units.find((progress) => progress.unit === unit) ?? null;
}

/**
 * About how many seconds the run has left (item 153, PR 2: an honest estimate): each part's usual time (MAP_UNIT_SPECS, measured
 * on a real run), scaled by how this run's finished parts compared with theirs, minus what a part at work has already taken
 * (never under 15 s while it works), shared over the parts that go at a time. A part waiting out a rate limit adds its wait. Null
 * when nothing is left.
 */
export function secondsLeft(draft: MapDraft, now: number): number | null {
  const finished = draft.units.filter((progress) => progress.state === "ready" && progress.startedAt !== null && progress.endedAt !== null);
  const pace = finished.length === 0 ? 1 : Math.min(3, Math.max(0.5, finished.reduce((sum, progress) => sum + (progress.endedAt! - progress.startedAt!) / 1000, 0) / finished.reduce((sum, progress) => sum + MAP_UNIT_SPECS[progress.unit].seconds, 0)));
  const slots: number[] = [];
  const waiting: number[] = [];
  for (const progress of draft.units) {
    const usual = MAP_UNIT_SPECS[progress.unit].seconds * pace;
    if (progress.state === "working" || progress.state === "repairing") slots.push(Math.max(15, usual - (now - (progress.startedAt ?? now)) / 1000));
    else if (progress.state === "rate-limited") slots.push(Math.max(0, ((progress.retryAt ?? now) - now) / 1000) + usual);
    else if (progress.state === "waiting") waiting.push(usual);
  }
  if (slots.length === 0 && waiting.length === 0) return null;
  // Each waiting part takes the first slot that frees, the longest first.
  const lanes = Math.max(1, draft.concurrency);
  const busy = [...slots].sort((a, b) => a - b);
  while (busy.length < lanes) busy.push(0);
  for (const seconds of waiting.sort((a, b) => b - a)) {
    busy.sort((a, b) => a - b);
    busy[0] += seconds;
  }
  return Math.round(Math.max(...busy));
}

/** A review she asked for on its own, after one event; its record saved (done or failed), or finished without one (stopped, or it did not run). */
export function reduceReview(run: MapReviewRun, event: GenerationUpdateEvent): { next: MapReviewRun | null; saved: SavedMap | null } {
  if (event.type === "map-review-saved") return { next: { ...run, outcome: event.result.outcome === "saved" ? event.status : "failed" }, saved: event.result.outcome === "saved" ? event.result : null };
  if (event.type === "finished") return { next: { ...run, phase: "done", outcome: run.outcome ?? (event.cancelled ? "stopped" : "not-run") }, saved: null };
  return { next: null, saved: null };
}

/**
 * Whether "Review the definitions again" is offered (owner's decision 2A): the map has
 * behaviors, an AI is connected, and neither a draft nor a review runs. While a review runs,
 * its line offers Stop instead.
 */
export function reviewOffered(state: { hasBehaviors: boolean; connected: boolean; drafting: boolean }): boolean {
  return state.hasBehaviors && state.connected && !state.drafting;
}

/** Whether the map's AI action ("Draft the whole map") is offered: never while a run or a review runs (review of T3, nit 10). */
export function draftOffered(state: { connected: boolean; drafting: boolean; reviewing: boolean }): boolean {
  return state.connected && !state.drafting && !state.reviewing;
}

/**
 * Whether "Propose this part with the AI" is offered on a tab: an AI is connected, no review runs, the part is not approved, and
 * the run at work (if any) is not already working on it. While a run works, the part joins it.
 */
export function partOffered(state: { connected: boolean; reviewing: boolean; approved: boolean; inRun: boolean }): boolean {
  return state.connected && !state.reviewing && !state.approved && !state.inRun;
}
