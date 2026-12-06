import { useEffect, useSyncExternalStore } from "react";
import type { DraftingProvider, GenerationUpdate, MapSaveResult, PlanChangeTarget, StartSectionResult } from "../../../shared/api.ts";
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

/** "Proponer ejemplos ABC" (T6): the ABC request on its own. */
export function startAbcDraft(caseId: string, provider: DraftingProvider) {
  return start(caseId, provider, "abc", null, (id) => window.aba.startPlanDraft(caseId, id, provider, "abc"));
}

/** "Cambio" on an item or on a block (D18). */
export function startPlanChange(caseId: string, provider: DraftingProvider, target: PlanChangeTarget, request: string) {
  return start(caseId, provider, "change", "function" in target ? "fn:" + target.function : target.itemId, (id) => window.aba.startPlanChange(caseId, id, provider, target, request));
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
