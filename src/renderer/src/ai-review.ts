import { useEffect, useSyncExternalStore } from "react";
import { reduceAiReview, type AiReviewRun } from "../../shared/ai-review.ts";
import type { DraftingProvider, GenerationUpdate, StartSectionResult } from "../../shared/api.ts";

export type { AiReviewOutcome, AiReviewRun } from "../../shared/ai-review.ts";

/*
 * "Review the whole assessment with the AI" (item 157, PR 5): one store for the whole window, per case, like the plan's runs. Its
 * findings are never saved: they stay here until the next review of the case or until the app starts again (a reload of the window
 * too). What she dismissed, and the request each "Fix with the AI" started, are kept with them.
 */

const byCase = new Map<string, AiReviewRun>();
const listeners = new Set<() => void>();
const notStarted = new Set<string>();
const stopRequested = new Set<string>();
let snapshot = 0;

function notify() {
  snapshot++;
  for (const listener of listeners) listener();
}

function set(run: AiReviewRun) {
  byCase.set(run.caseId, run);
  notify();
}

function apply(update: GenerationUpdate) {
  const run = [...byCase.values()].find((candidate) => candidate.id === update.generationId);
  if (!run) return;
  set(reduceAiReview(run, update.event));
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

function fresh(id: string, caseId: string, provider: DraftingProvider): AiReviewRun {
  return { id, caseId, provider, phase: "running", requests: 1, done: 0, plainJson: false, findings: null, failed: 0, failure: null, unreviewed: [], error: null, outcome: null, dismissed: new Set(), fixes: new Map() };
}

/** Starts a review of the case; a new one replaces the last one's findings once it starts. */
export async function startAiReview(caseId: string, provider: DraftingProvider): Promise<StartSectionResult["outcome"] | "error"> {
  ensureSubscribed();
  const id = crypto.randomUUID();
  const previous = byCase.get(caseId);
  set(fresh(id, caseId, provider));
  notStarted.add(id);
  try {
    const result = await window.aba.startAiReview(caseId, id, provider);
    notStarted.delete(id);
    if (result.outcome === "started" && stopRequested.has(id)) void window.aba.cancelGeneration(id);
    stopRequested.delete(id);
    if (result.outcome !== "started") {
      if (previous) set(previous);
      else {
        byCase.delete(caseId);
        notify();
      }
    }
    return result.outcome;
  } catch {
    notStarted.delete(id);
    set({ ...fresh(id, caseId, provider), phase: "done", outcome: { kind: "failed", code: "internal_error", message: "" } });
    return "error";
  }
}

export function stopAiReview(run: Pick<AiReviewRun, "id">): void {
  if (notStarted.has(run.id)) stopRequested.add(run.id);
  void window.aba.cancelGeneration(run.id);
}

/** "Dismiss": the finding leaves the list until the next review. */
export function dismissFinding(caseId: string, findingId: string): void {
  const run = byCase.get(caseId);
  if (!run) return;
  set({ ...run, dismissed: new Set([...run.dismissed, findingId]) });
}

/** "Fix with the AI" started a request for a finding: its status is that request's. */
export function markFixing(caseId: string, findingId: string, generationId: string): void {
  const run = byCase.get(caseId);
  if (!run) return;
  set({ ...run, fixes: new Map([...run.fixes, [findingId, generationId]]) });
}

export function useAiReview(caseId: string): AiReviewRun | null {
  useEffect(ensureSubscribed, []);
  useSyncExternalStore(subscribe, () => snapshot);
  return byCase.get(caseId) ?? null;
}
