/*
 * STO#1 and the period of a replacement, a skill or a caregiver goal (item 178; the owner's decisions of 2026-12-15). ABA Matrix
 * builds the STO ladder and the LTO itself from STO#1 and the period, so the app gives only these two. Code computes STO#1, never
 * the AI, and nothing here is ever sent to it:
 *
 * - STO#1 is the baseline plus 10 (percentage points: a skill or a caregiver goal rises 10% per step), a whole number, never above
 *   the mastery level of the program or the goal. A baseline already at the mastery level or above gives the mastery level, and
 *   the screen says so. No baseline (or one that is not a plain percent), no proposal.
 * - The period is the BCBA's only: the app never proposes it, nor hours, units or a date of mastery.
 *
 * As a behavior's goal (weekly-baseline.ts): a value the BCBA has not accepted or typed is the app's proposal, computed when shown and
 * never stored; the copy marks it with a [CHECK].
 */

import { caregiverBaseline, caregiverMastery, masteryPercent, skillBaseline } from "./plan-compute.ts";
import type { CaregiverGoalItem, ProgramGoalItem, ProgramItem } from "./plan.ts";
import type { GoalValue } from "./weekly-baseline.ts";

/** How far STO#1 rises above the baseline, in percentage points. */
export const STO_RISE = 10;

export interface ProgramGoalView {
  /** The program's or the goal's id. */
  itemId: string;
  /** The baseline STO#1 is proposed from, a whole percent, or null when there is none. */
  baseline: number | null;
  /** The mastery level, a whole percent. */
  mastery: number;
  /** capped: the proposal stopped at the mastery level. */
  sto1: GoalValue & { capped: boolean };
  period: string | null;
}

const hersOf = (claim: { value: string } | null | undefined) => {
  const text = claim?.value.trim() ?? "";
  return text === "" ? null : text;
};

/** STO#1 from a baseline and a mastery level, both percents: the baseline plus 10, never above the mastery level; whole numbers. */
export function firstStoUp(baseline: number | null, mastery: number): { sto1: number; capped: boolean } | null {
  if (baseline === null || !Number.isFinite(baseline) || baseline < 0) return null;
  const top = Math.round(mastery);
  const raised = Math.round(baseline) + STO_RISE;
  return raised > top ? { sto1: top, capped: true } : { sto1: raised, capped: false };
}

type Stored = Pick<ProgramGoalItem, "sto1" | "period"> | undefined;

function view(itemId: string, baseline: number | null, mastery: number, stored: Stored): ProgramGoalView {
  const sto = firstStoUp(baseline, mastery);
  return {
    itemId,
    baseline: baseline === null ? null : Math.round(baseline),
    mastery: Math.round(mastery),
    sto1: { proposed: sto?.sto1 ?? null, hers: hersOf(stored?.sto1), capped: sto?.capped ?? false },
    period: hersOf(stored?.period),
  };
}

/** A replacement's or a skill's STO#1 and period: the BCBA's where the BCBA gave them, the app's proposal elsewhere. */
export function programGoalView(program: Pick<ProgramItem, "id" | "baseline" | "mastery">, stored: Stored): ProgramGoalView {
  const mastery = masteryPercent(program.mastery.category, program.mastery.override?.value);
  return view(program.id, skillBaseline(program.baseline).percent, mastery.percent, stored);
}

/** A caregiver goal's STO#1 and period: the BCBA's where the BCBA gave them, the app's proposal elsewhere. */
export function caregiverGoalView(goal: Pick<CaregiverGoalItem, "id" | "baselinePercent" | "masteryOverride">, stored: Stored): ProgramGoalView {
  return view(goal.id, caregiverBaseline(goal.baselinePercent?.value)?.percent ?? null, caregiverMastery(goal.masteryOverride?.value), stored);
}

/** The stored STO#1 and period of a program or goal, by its id. */
export function storedGoalOf(items: readonly ProgramGoalItem[] | undefined, itemId: string): ProgramGoalItem | undefined {
  return (items ?? []).find((item) => item.itemId === itemId);
}
