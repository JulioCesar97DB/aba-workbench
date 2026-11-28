import type { DraftingProvider, GenerationUpdateEvent, MapSaveResult, PlanStep } from "../../../shared/api.ts";
import type { PlanPartId } from "../../../shared/plan.ts";

/*
 * Where one of the plan's AI runs is (the Plan step, PR 2): the proposal (three requests,
 * then the review), a "Cambio", or "Revisar el plan otra vez". Pure, so it is unit-tested;
 * the store in ai.ts holds one per case.
 */

export type PlanAiKind = "draft" | "change" | "review";

export interface PlanPreview {
  step: PlanStep;
  part: PlanPartId;
  id: string;
  title: string;
}

export type PlanAiOutcome = { kind: "saved" | "stopped" } | { kind: "partial" | "failed" | "refused"; code: string | null; message: string };

export interface PlanAiRun {
  id: string;
  caseId: string;
  provider: DraftingProvider;
  kind: PlanAiKind;
  /** What a "Cambio" is about: an item id, or "fn:<function>". */
  target: string | null;
  phase: "running" | "done";
  step: PlanStep | null;
  stepPhase: "writing" | "repairing" | "plain-json";
  characters: number;
  arrived: number;
  values: number;
  previews: PlanPreview[];
  saved: PlanStep[];
  reviewing: boolean;
  review: "done" | "failed" | null;
  findings: number;
  problems: number;
  shortfall: string | null;
  startedAt: number;
  stepStartedAt: number;
  error: { code: string; message: string } | null;
  refused: boolean;
  outcome: PlanAiOutcome | null;
}

export function freshPlanRun(id: string, caseId: string, provider: DraftingProvider, kind: PlanAiKind, target: string | null, now: number): PlanAiRun {
  return {
    id,
    caseId,
    provider,
    kind,
    target,
    phase: "running",
    step: null,
    stepPhase: "writing",
    characters: 0,
    arrived: 0,
    values: 0,
    previews: [],
    saved: [],
    reviewing: kind === "review",
    review: null,
    findings: 0,
    problems: 0,
    shortfall: null,
    startedAt: now,
    stepStartedAt: now,
    error: null,
    refused: false,
    outcome: null,
  };
}

/** The run after one event, and the plan as saved when the event saved it (the screen takes it at once). */
export function reducePlanRun(run: PlanAiRun, event: GenerationUpdateEvent, now: number): { next: PlanAiRun; saved: Extract<MapSaveResult, { outcome: "saved" }> | null } {
  switch (event.type) {
    case "plan-progress": {
      const changed = event.step !== run.step;
      return {
        next: { ...run, step: event.step, stepPhase: event.phase, characters: event.characters, arrived: changed ? (event.arrived ?? 0) : (event.arrived ?? run.arrived), values: event.values ?? 0, stepStartedAt: changed ? now : run.stepStartedAt },
        saved: null,
      };
    }
    case "plan-preview":
      return { next: { ...run, previews: [...run.previews, { step: event.step, part: event.part, id: event.id, title: event.title }] }, saved: null };
    case "plan-saved":
      return {
        next: { ...run, saved: [...run.saved, event.step], previews: run.previews.filter((preview) => preview.step !== event.step), problems: run.problems + event.problems, shortfall: event.shortfall !== undefined ? event.shortfall : run.shortfall },
        saved: event.result.outcome === "saved" ? event.result : null,
      };
    case "plan-review":
      return { next: { ...run, reviewing: true, step: null }, saved: null };
    case "plan-review-saved":
      return { next: { ...run, reviewing: false, review: event.status, findings: event.findings }, saved: event.result.outcome === "saved" ? event.result : null };
    case "error":
      return { next: { ...run, error: { code: event.code, message: event.message } }, saved: null };
    case "refusal":
      return { next: { ...run, refused: true }, saved: null };
    case "finished": {
      let outcome: PlanAiOutcome;
      if (event.cancelled) outcome = { kind: "stopped" };
      else if (run.refused && !run.error) outcome = { kind: "refused", code: null, message: "" };
      else if (run.error) outcome = { kind: run.saved.length > 0 ? "partial" : "failed", code: run.error.code, message: run.error.message };
      else outcome = { kind: "saved" };
      return { next: { ...run, phase: "done", reviewing: false, outcome }, saved: null };
    }
    default:
      return { next: run, saved: null };
  }
}

/** Whether a finished proposal saved the blocks but not the programs: "Proponer los programas" is offered. */
export function programsMissing(run: Pick<PlanAiRun, "kind" | "phase" | "saved">): boolean {
  return run.kind === "draft" && run.phase === "done" && run.saved.includes("plan-interventions") && !run.saved.includes("plan-programs");
}
