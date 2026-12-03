/*
 * The weekly baseline and STO#1 of a maladaptive behavior (T7; her questionnaire answers of
 * 2026-11-27, p6q4 to p6q10). Code computes them, never the AI. ABA Matrix generates the STO
 * ladder and the LTO itself from STO#1 and the period, so the app gives only these numbers
 * and never a ladder, an LTO, hours, units or a date of mastery. The period is hers alone:
 * nothing here proposes it.
 *
 * Her formula, and the readings chosen where her answers leave room (each one is said on
 * screen in one plain line next to the value, so she can correct it):
 *
 * - Frequency. She observes three sessions of 2 hours. "The total" is read as the session
 *   mean: her weekly schedule puts the RBT on five days a week, one session a day, so
 *   mean x 5 is a week (the sum x 5 would count 15 sessions). Weekly baseline = mean x 5,
 *   rounded to a whole number. The three baseline points are each session's count x 5 (a
 *   week at that session's rate), so the weekly baseline is their mean.
 * - The cap. The weekly baseline never goes above 90. When mean x 5 passes 90, every point is
 *   scaled down by the same factor (90 / (mean x 5)) and rounded, and the weekly baseline is 90.
 * - A caregiver's count, for a behavior not seen in the three sessions (p6q10): the first
 *   count in the caregiver's lines with its period, "4 a day" (x 5, one session a day) or
 *   "12 a week" (as it is); the three points are that weekly value. No period, no proposal.
 * - Duration (p6q8). Total minutes per session: as frequency (x 5, a week), with no cap, since
 *   the 90 counts incidents. Duration per incident: the weekly value is the mean per incident,
 *   not multiplied, and the points are the sessions' values. A duration that does not say per
 *   incident or total gives nothing.
 * - STO#1, by the agency's step (p6q5): with a step of 5, the weekly baseline minus 5 (93 to
 *   88); with a step of 10, the weekly baseline minus 10 rounded down to a multiple of 10
 *   (93 to 80). Whole numbers, never below 0; a weekly baseline at or below the step gives 0,
 *   said on screen.
 *
 * When in doubt the code gives nothing and says why: a count that is not one plain number
 * gives no baseline (baselineMean's reading), and she types the value herself.
 */

import { baselineDurationMean, baselineMean } from "./case-map.ts";
import type { BehaviorGoalItem, PlanMapInput } from "./plan.ts";

/** Her week: one 2-hour session a day, five days. */
export const SESSIONS_PER_WEEK = 5;
/** The weekly baseline never passes 90 incidents (p6q4). */
export const WEEKLY_CAP = 90;
export const AGENCY_STEPS = [5, 10] as const;
export type AgencyStep = (typeof AGENCY_STEPS)[number];
export const DEFAULT_STEP: AgencyStep = 5;

export function agencyStep(text: string | null | undefined): AgencyStep {
  return (text ?? "").trim() === "10" ? 10 : DEFAULT_STEP;
}

/** Why the app proposes nothing. */
export type NoProposal =
  /** No sessions and no caregiver's count with a period. */
  | "no-baseline"
  /** A session's value is not one plain number (or not one duration). */
  | "unreadable"
  /** A duration that does not say per incident or total per session. */
  | "duration-per"
  /** Measured by latency or intensity: her formula says nothing for them. */
  | "measure";

/** Which reading gave the values: the line shown next to them. */
export type WeeklyReading = "frequency" | "frequency-capped" | "caregiver-day" | "caregiver-week" | "caregiver-capped" | "duration-session" | "duration-incident";

export interface WeeklyProposal {
  /** The weekly baseline (per incident for a duration per incident), a whole number; null when none. */
  weekly: number | null;
  /** The three baseline points (one per session; the caregiver's weekly value three times), whole numbers. */
  points: number[];
  unit: "incidents" | "minutes" | "seconds";
  reading: WeeklyReading | null;
  none: NoProposal | null;
}

const none = (why: NoProposal, unit: WeeklyProposal["unit"] = "incidents"): WeeklyProposal => ({ weekly: null, points: [], unit, reading: null, none: why });

/** An observation as the computation reads it: its value only. */
type Observation = { value: { value: string } | null };

/** Each session's count, or null when one is not a plain number (the reading of baselineMean, one value at a time). */
function counts(observations: readonly Observation[]): number[] | null {
  const values = observations.map((observation) => baselineMean([observation]));
  return values.every((count): count is number => count !== null) ? values : null;
}

/** Points x 5 and the weekly baseline, capped at 90 when cap is set. */
function weekOf(values: readonly number[], cap: boolean): { weekly: number; points: number[]; capped: boolean } {
  const mean = values.reduce((sum, count) => sum + count, 0) / values.length;
  const raw = mean * SESSIONS_PER_WEEK;
  const factor = cap && raw > WEEKLY_CAP ? WEEKLY_CAP / raw : 1;
  return {
    weekly: factor < 1 ? WEEKLY_CAP : Math.round(raw),
    points: values.map((count) => Math.round(count * SESSIONS_PER_WEEK * factor)),
    capped: factor < 1,
  };
}

const DAY = /^(?:day|días?|dias?)$/iu;
const WEEK = /^(?:weeks?|semanas?)$/iu;

/**
 * A caregiver's count with its period, in English or Spanish: "4 a day", "about 4 per day",
 * "12 times a week", "3 veces al día", "10 por semana". The first line that gives one wins.
 * Null when none does: no period, no guess.
 */
export function caregiverCount(lines: ReadonlyArray<{ value: string } | null>): { count: number; per: "day" | "week" } | null {
  for (const line of lines) {
    const match = /(\d+(?:[.,]\d+)?)\s+(?:[\p{L}]+\s+){0,2}?(?:a|an|per|each|every|por|al|a la|cada)\s+(\p{L}+)/iu.exec(line?.value ?? "");
    if (!match) continue;
    const count = Number(match[1].replace(",", "."));
    if (DAY.test(match[2])) return { count, per: "day" };
    if (WEEK.test(match[2])) return { count, per: "week" };
  }
  return null;
}

/**
 * The weekly baseline and its three points, proposed from the behavior's measure, its
 * sessions and, when it has no sessions, the caregiver's count.
 */
export function weeklyBaseline(input: { measure: string | null | undefined; observations: readonly Observation[]; caregiver?: ReadonlyArray<{ value: string } | null> }): WeeklyProposal {
  const measure = input.measure ?? "frequency";
  if (measure === "duration") {
    if (input.observations.length === 0) return none("no-baseline", "minutes");
    const duration = baselineDurationMean(input.observations);
    if (!duration) return none("unreadable", "minutes");
    if (duration.per === null) return none("duration-per", duration.unit);
    const values = input.observations.map((observation) => Number(/^\d+(?:\.\d+)?/u.exec((observation.value?.value ?? "").trim())![0]));
    if (duration.per === "incident") {
      return { weekly: Math.round(duration.mean), points: values.map((value) => Math.round(value)), unit: duration.unit, reading: "duration-incident", none: null };
    }
    const week = weekOf(values, false);
    return { weekly: week.weekly, points: week.points, unit: duration.unit, reading: "duration-session", none: null };
  }
  if (measure !== "frequency" && measure !== "") return none("measure");
  if (input.observations.length > 0) {
    const values = counts(input.observations);
    if (!values) return none("unreadable");
    const week = weekOf(values, true);
    return { weekly: week.weekly, points: week.points, unit: "incidents", reading: week.capped ? "frequency-capped" : "frequency", none: null };
  }
  const reported = caregiverCount(input.caregiver ?? []);
  if (!reported) return none("no-baseline");
  const raw = reported.per === "day" ? reported.count * SESSIONS_PER_WEEK : reported.count;
  const weekly = Math.min(WEEKLY_CAP, Math.round(raw));
  return { weekly, points: [weekly, weekly, weekly], unit: "incidents", reading: raw > WEEKLY_CAP ? "caregiver-capped" : reported.per === "day" ? "caregiver-day" : "caregiver-week", none: null };
}

/**
 * STO#1 from the weekly baseline and the agency's step: minus 5 with a step of 5; minus 10,
 * rounded down to a multiple of 10, with a step of 10. Never below 0. `floor` is true when
 * the baseline is at or below the step, so STO#1 is 0: the screen says so.
 */
export function firstSto(weekly: number | null, step: AgencyStep): { sto1: number; floor: boolean } | null {
  if (weekly === null || !Number.isFinite(weekly) || weekly < 0) return null;
  const whole = Math.round(weekly);
  const next = step === 10 ? Math.floor((whole - 10) / 10) * 10 : whole - step;
  return { sto1: Math.max(0, next), floor: whole <= step };
}

/** A whole number she typed, alone (spaces around are fine): anything else is not read. */
export function wholeNumber(text: string | null | undefined): number | null {
  const match = /^(\d{1,5})$/u.exec((text ?? "").trim());
  return match ? Number(match[1]) : null;
}

/** One value of a behavior's goal: hers when she accepted or typed it, otherwise the app's proposal (or none). */
export interface GoalValue {
  proposed: number | null;
  hers: string | null;
}

export interface BehaviorGoalView {
  behaviorId: string;
  name: string;
  measure: string | null;
  proposal: WeeklyProposal;
  weekly: GoalValue;
  /** Always three, each with its session's date when the map gives one. */
  points: Array<GoalValue & { date: string | null }>;
  /** STO#1 proposed from her weekly baseline when she gave one, otherwise from the proposal. */
  sto1: GoalValue & { floor: boolean };
  period: string | null;
  step: AgencyStep;
}

const hersOf = (claim: { value: string } | null | undefined) => {
  const text = claim?.value.trim() ?? "";
  return text === "" ? null : text;
};

type MapBehavior = PlanMapInput["behaviors"][number];

/** A behavior's weekly baseline, points, STO#1 and period: hers where she gave them, the app's proposal elsewhere. */
type GoalValues = Pick<BehaviorGoalItem, "weekly" | "point1" | "point2" | "point3" | "sto1" | "period">;

export function behaviorGoalView(behavior: MapBehavior, goal: GoalValues | undefined, step: AgencyStep): BehaviorGoalView {
  const observations = behavior.baseline?.observations ?? [];
  const proposal = weeklyBaseline({ measure: behavior.measure?.value ?? null, observations, caregiver: behavior.baseline?.other ?? [] });
  const weeklyHers = hersOf(goal?.weekly);
  // STO#1 follows the weekly baseline she accepted or typed; one she typed that is not a whole number gives none.
  const weeklyUsed = weeklyHers === null ? proposal.weekly : wholeNumber(weeklyHers);
  const sto = firstSto(weeklyUsed, step);
  const pointsHers = [goal?.point1, goal?.point2, goal?.point3].map(hersOf);
  return {
    behaviorId: behavior.id,
    name: behavior.name?.value.trim() || behavior.id,
    measure: behavior.measure?.value ?? null,
    proposal,
    weekly: { proposed: proposal.weekly, hers: weeklyHers },
    points: [0, 1, 2].map((index) => ({ proposed: proposal.points[index] ?? null, hers: pointsHers[index], date: observations[index]?.date?.value.trim() || null })),
    sto1: { proposed: sto?.sto1 ?? null, hers: hersOf(goal?.sto1), floor: sto?.floor ?? false },
    period: hersOf(goal?.period),
    step,
  };
}

/** A value as copied for ABA Matrix: hers; the proposal marked to check; or missing. */
export function goalValueText(value: GoalValue, missing: string): string {
  if (value.hers !== null) return value.hers;
  if (value.proposed !== null) return `${value.proposed} [CHECK: proposed by the app; accept or correct it]`;
  return `[MISSING: ${missing}]`;
}
