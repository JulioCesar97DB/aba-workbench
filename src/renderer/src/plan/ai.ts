import { useEffect, useSyncExternalStore } from "react";
import type { DraftingProvider, GenerationUpdate, MapSaveResult, StartSectionResult } from "../../../shared/api.ts";
import type { PlanFocus } from "../../../shared/plan.ts";
import { freshPlanRun, reducePlanRun, type PlanAiKind, type PlanAiRun } from "./ai-state.ts";

/*
 * The plan's AI runs (the Plan step, PR 2), one store for the whole app, like the map's
 * draft: leaving the plan while the AI works loses nothing, and coming back shows where it
 * is. Each saved request's plan reaches the screen at once through the saved listeners.
 */

export type { PlanAiRun, PlanPreview } from "./ai-state.ts";

const byCase = new Map<string, PlanAiRun>();
const listeners = new Set<() => void>();
type SavedListener = (caseId: string, result: Extract<MapSaveResult, { outcome: "saved" }>) => void;
const savedListeners = new Set<SavedListener>();
const notStarted = new Set<string>();
const stopRequested = new Set<string>();
let snapshot = 0;

function notify() {
  snapshot++;
  for (const listener of listeners) listener();
}

function apply(update: GenerationUpdate) {
  const run = [...byCase.values()].find((candidate) => candidate.id === update.generationId);
  if (!run) return;
  const { next, saved } = reducePlanRun(run, update.event, Date.now());
  if (saved) for (const listener of savedListeners) listener(run.caseId, saved);
  byCase.set(run.caseId, next);
  notify();
}

let subscribed = false;
function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  window.aba.onGenerationUpdate(apply);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

async function start(caseId: string, provider: DraftingProvider, kind: PlanAiKind, target: string | null, call: (id: string) => Promise<StartSectionResult>): Promise<StartSectionResult["outcome"] | "error"> {
  ensureSubscribed();
  const id = crypto.randomUUID();
  const previous = byCase.get(caseId);
  byCase.set(caseId, freshPlanRun(id, caseId, provider, kind, target, Date.now()));
  notify();
  notStarted.add(id);
  try {
    const result = await call(id);
    notStarted.delete(id);
    if (result.outcome === "started" && stopRequested.has(id)) void window.aba.cancelGeneration(id);
    stopRequested.delete(id);
    if (result.outcome !== "started") {
      if (previous) byCase.set(caseId, previous);
      else byCase.delete(caseId);
      notify();
    }
    return result.outcome;
  } catch {
    notStarted.delete(id);
    byCase.set(caseId, { ...freshPlanRun(id, caseId, provider, kind, target, Date.now()), phase: "done", outcome: { kind: "failed", code: null, message: "" } });
    notify();
    return "error";
  }
}

/** "Proponer el plan con la IA" (or "Proponer los programas" with from "programs"). */
export function startPlanDraft(caseId: string, provider: DraftingProvider, from: "all" | "programs" | "glossary" = "all") {
  return start(caseId, provider, "draft", null, (id) => window.aba.startPlanDraft(caseId, id, provider, from));
}

/** "Proponer ejemplos ABC" (T6): the ABC request on its own; with a behavior, "Propose examples for this behavior" (item 157, PR 3). */
export function startAbcDraft(caseId: string, provider: DraftingProvider, behaviorId: string | null = null) {
  return start(caseId, provider, "abc", behaviorId, (id) => window.aba.startPlanDraft(caseId, id, provider, "abc", behaviorId));
}

/** Where a focused request was asked for: a field ("<item>:<field>"), an item ("<item>:*"), or a view ("view:<view>"). */
export function planFocusKey(focus: Pick<PlanFocus, "itemId" | "fields" | "view">): string {
  return focus.itemId === null ? "view:" + (focus.view ?? "") : focus.itemId + ":" + (focus.fields.length > 0 ? focus.fields.join(",") : "*");
}

/** Complete or Correct on a field, an item or a view's AI result (item 157, PR 3). */
export function startPlanFocus(caseId: string, provider: DraftingProvider, focus: PlanFocus) {
  return start(caseId, provider, "change", planFocusKey(focus), (id) => window.aba.startPlanFocus(caseId, id, provider, focus));
}

/** "Revisar el plan otra vez" (D19). */
export function startPlanReview(caseId: string, provider: DraftingProvider) {
  return start(caseId, provider, "review", null, (id) => window.aba.startPlanReview(caseId, id, provider));
}

export function stopPlanRun(run: Pick<PlanAiRun, "id">): void {
  if (notStarted.has(run.id)) stopRequested.add(run.id);
  void window.aba.cancelGeneration(run.id);
}

/** Forgets a finished run's message (she read it). */
export function dismissPlanRun(caseId: string): void {
  const current = byCase.get(caseId);
  if (!current || current.phase !== "done") return;
  byCase.delete(caseId);
  notify();
}

/** The case's plan run under way or last finished, outside React (Review and copy's "Fix with the AI" keeps its id). */
export function currentPlanRun(caseId: string): PlanAiRun | null {
  return byCase.get(caseId) ?? null;
}

export function usePlanRun(caseId: string): PlanAiRun | null {
  useEffect(ensureSubscribed, []);
  useSyncExternalStore(subscribe, () => snapshot);
  return byCase.get(caseId) ?? null;
}

export function useOnPlanSaved(listener: SavedListener): void {
  useEffect(() => {
    savedListeners.add(listener);
    return () => {
      savedListeners.delete(listener);
    };
  }, [listener]);
}

export const isRunning = (run: PlanAiRun | null) => run !== null && run.phase === "running";
