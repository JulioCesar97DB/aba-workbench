import type { DraftingProvider, GenerationUpdateEvent, MapSaveResult, PlanStep } from "../../../shared/api.ts";
import { FILL_PARTS, namedProgramWaiting, waitingItem, type FillPart, type PlanPartId, type PlanView } from "../../../shared/plan.ts";

/*
 * Where one of the plan's AI runs is (the Plan step, PR 2): the proposal (three requests,
 * then the review), a "Cambio", or "Revisar el plan otra vez". Pure, so it is unit-tested;
 * the store in ai.ts holds one per case.
 */

/** "abc": "Proponer ejemplos ABC" (T6), one request of its own. */
export type PlanAiKind = "draft" | "change" | "review" | "abc";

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
  /** What a Complete or a Correct is about (`planFocusKey`), or the behavior of an ABC request for one behavior. */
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
  /** The parts a save wrote, all steps together: none after a focused request means nothing changed. */
  written: number;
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
    written: 0,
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
        next: { ...run, saved: [...run.saved, event.step], previews: run.previews.filter((preview) => preview.step !== event.step), problems: run.problems + event.problems, written: run.written + event.written.length, shortfall: event.shortfall !== undefined ? event.shortfall : run.shortfall },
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

/** The correction "Actualizar la entrada" sends (D14), as a Correct on the entry: the AI's requests are in English. */
export const UPDATE_ENTRY_REQUEST = "Bring this entry in line with its strategy's current name and parameters, and keep the rest as it is.";

/** The AI's replacement stubs still waiting: proposed, untouched, with no definition and no procedure. */
function aiStubs(plan: Pick<PlanView, "parts">): number {
  return plan.parts.programs.items.filter((item) => item.kind === "replacement" && item.decision === "proposed" && item.by !== "her" && typeof item.editedAt !== "string" && item.definition === null && item.procedure.length === 0).length;
}

/** Her items with an empty required field, by part (item 157): `waitingItem`. */
export function herWaitingByPart(plan: Pick<PlanView, "parts">): Record<FillPart, number> {
  const out = {} as Record<FillPart, number>;
  for (const part of FILL_PARTS) out[part] = ((plan.parts[part]?.items ?? []) as unknown as Array<Record<string, unknown>>).filter((item) => waitingItem(part, item)).length;
  return out;
}

/** Her items with empty required fields, in every part (item 157): the AI fills only what she left empty. */
export function herWaiting(plan: Pick<PlanView, "parts">): number {
  return Object.values(herWaitingByPart(plan)).reduce((sum, count) => sum + count, 0);
}

/**
 * The items still waiting for the AI (item 157): the AI's replacement stubs and every item with empty required fields, hers
 * included (a management entry with no text, a program with only its title, a caregiver goal with no procedure, a glossary
 * entry or an ABC example with a part missing). Read from the plan, not from a run, so the offer stays after "Entendido", a
 * restart, a failed retry or a block "Cambio" (review of PR 2, finding 6).
 */
export function stubsWaiting(plan: Pick<PlanView, "parts">): number {
  return aiStubs(plan) + herWaiting(plan);
}

/**
 * Where the offer starts the AI so it reaches every waiting item: the whole proposal when a management entry waits, the
 * programs request (and the glossary after it) for programs and caregiver goals, the glossary alone, or the ABC request.
 * Null when nothing waits.
 */
export function fillFrom(plan: Pick<PlanView, "parts">): "all" | "programs" | "glossary" | "abc" | null {
  const waiting = herWaitingByPart(plan);
  if (waiting.interventions + waiting.strategies > 0) return "all";
  if (aiStubs(plan) + waiting.programs + waiting.caregiverGoals > 0) return "programs";
  if (waiting.glossary > 0) return "glossary";
  if (waiting.abcExamples > 0) return "abc";
  return null;
}

/** Her programs named but not developed yet: the AI develops them, and fills only their empty fields (2026-12-04). */
export function namedWaiting(plan: Pick<PlanView, "parts">): number {
  return plan.parts.programs.items.filter((item) => namedProgramWaiting(item as unknown as Record<string, unknown>)).length;
}

/** Whether the offer shows ("Proponer los programas", or "Fill what you left empty"): items wait, and no run of the plan's AI is running. */
export function programsMissing(run: Pick<PlanAiRun, "phase"> | null, plan: Pick<PlanView, "parts">): boolean {
  return (run === null || run.phase === "done") && stubsWaiting(plan) > 0;
}
