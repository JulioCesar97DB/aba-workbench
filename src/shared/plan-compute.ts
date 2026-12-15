/*
 * What code computes in the plan instead of the AI (proposal §4.4; D10, D11, D12, D13).
 * Every value here is computed when it is shown or copied, never stored, so it cannot go
 * stale (coordinator's answer of 2026-11-28 to PR 1's question 4). The BCBA can override a
 * computed baseline, mastery or program target for a case: the override is the BCBA's value,
 * stored and marked hers, and wins; clearing it brings the computation back.
 *
 * When in doubt the code gives nothing and says so: a count that is not a plain number
 * gives no baseline, an age it cannot read gives no under-5 rule.
 */

import type { ClientAge } from "./api.ts";
import type { MasteryCategory, PlanParameter, ProgramItem } from "./plan.ts";
import { cutReviewMarks } from "./section-text.ts";

/**
 * A parameter's value as the checks read it: without its [REVIEW: ...] mark. Her usual values are written with one when the AI
 * proposes them (item 179, D5), and the number beside the mark is still the parameter. A [MISSING: ...] value stays no number.
 */
export function parameterValueText(value: string | null | undefined): string {
  return cutReviewMarks(value ?? "").trim();
}

/** A plain non-negative number, alone in its text ("12", "12.5", "20 %", "20%"): anything else is null. */
export function plainNumber(text: string | null | undefined, { percent = false }: { percent?: boolean } = {}): number | null {
  const trimmed = (text ?? "").trim();
  const match = (percent ? /^(\d+(?:[.,]\d+)?)\s*%?$/u : /^(\d+(?:[.,]\d+)?)$/u).exec(trimmed);
  return match ? Number(match[1].replace(",", ".")) : null;
}

/** A whole number, alone in its text: a count of correct responses or of opportunities. */
export function plainCount(text: string | null | undefined): number | null {
  const match = /^(\d{1,4})$/u.exec((text ?? "").trim());
  return match ? Number(match[1]) : null;
}

/** Rounded to the nearest 10% (D11): the BCBA's baselines are multiples of 10, from 10 opportunities. A half rounds up. */
export function roundToTen(percent: number): number {
  // A hair above, so an exact half that floating point left a hair below still rounds up (review of PR 1, finding 5).
  return Math.min(100, Math.max(0, Math.round(percent / 10 + 1e-9) * 10));
}

/**
 * The child's age in whole years: from the map's client age when it reads plainly ("6 years
 * 4 months", "6 años", "6;4", "6", and the Vineland-3's "4:2"), otherwise the case's own age;
 * null when neither says.
 */
export function ageInYears(mapAge: string | null | undefined, caseAge: ClientAge | null | undefined): number | null {
  const text = (mapAge ?? "").trim().toLowerCase();
  const match = /^(\d{1,2})(?:\s*(?:years?|yrs?|y|años?|a)(?![a-z])|\s*[;:]\s*\d{1,2}(?!\d)|\s*$)/u.exec(text);
  if (match) return Number(match[1]);
  return caseAge ? caseAge.years : null;
}

export type TargetRule = "under-5" | "hours" | "default" | "unreadable-hours" | "override";

export interface ProgramTarget {
  target: number;
  rule: TargetRule;
  /** No weekly hours from a child of 5 or more (or of unknown age): the app counts 30, the BCBA's usual plan, and says so as an open item. */
  openItem: boolean;
  ageYears: number | null;
  hours: number | null;
}

/** The BCBA's usual plan when the BCBA gives no weekly hours (programs.md). */
export const DEFAULT_PROGRAMS = 30;
export const UNDER_FIVE_PROGRAMS = 25;

/** Weekly hours of 97153 the BCBA typed: a number from 1 to 60, alone or with its unit ("20", "20 h", "20 horas"), or null. */
export function weeklyHours(text: string | null | undefined): number | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*(?:h|hrs?|hours?|horas?)?\.?$/iu.exec((text ?? "").trim());
  const hours = match ? Number(match[1].replace(",", ".")) : null;
  return hours !== null && hours >= 1 && hours <= 60 ? hours : null;
}

/**
 * How many programs, by the BCBA's rule (D10; programs.md): about 25 under age 5; from 5, about one
 * per weekly hour of direct therapy; 30 with an open item when the BCBA gives no hours. The BCBA
 * override, a plain whole number from 1 to 99, wins.
 */
export function programTarget(input: { ageYears: number | null; hoursText: string | null | undefined; overrideText?: string | null }): ProgramTarget {
  const hours = weeklyHours(input.hoursText);
  const override = plainCount(input.overrideText);
  if (override !== null && override >= 1 && override <= 99) return { target: override, rule: "override", openItem: false, ageYears: input.ageYears, hours };
  if (input.ageYears !== null && input.ageYears < 5) return { target: UNDER_FIVE_PROGRAMS, rule: "under-5", openItem: false, ageYears: input.ageYears, hours };
  if (hours !== null) return { target: Math.round(hours), rule: "hours", openItem: false, ageYears: input.ageYears, hours };
  // Hours the BCBA typed that the app cannot read are said so, not taken for none (review nit 12).
  const typed = (input.hoursText ?? "").trim() !== "";
  return { target: DEFAULT_PROGRAMS, rule: typed ? "unreadable-hours" : "default", openItem: true, ageYears: input.ageYears, hours: null };
}

/** One session's percent, correct over opportunities; null when either is not a plain count, there is no opportunity, or more correct than opportunities. */
export function sessionPercent(correct: string | null | undefined, opportunities: string | null | undefined): number | null {
  const read = sessionCounts(correct, opportunities);
  return read === "none" || read === null ? null : (read.correct / read.opportunities) * 100;
}

/**
 * One session's counts: "none" when the session gave no opportunity (0 of 0: the skill did
 * not come up), null when it cannot be read (not plain whole numbers, or more correct than
 * opportunities).
 */
export function sessionCounts(correct: string | null | undefined, opportunities: string | null | undefined): { correct: number; opportunities: number } | "none" | null {
  const right = plainCount(correct);
  const chances = plainCount(opportunities);
  if (right === null || chances === null || right > chances) return null;
  return chances === 0 ? "none" : { correct: right, opportunities: chances };
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * The mean of sessions' percents rounded to the nearest 10%, exactly: as a fraction over a
 * common denominator, with a half rounding up, so no floating point error rounds 25% down
 * (review of PR 1, finding 5).
 */
function meanToTen(sessions: ReadonlyArray<{ correct: number; opportunities: number }>): number {
  const common = sessions.reduce((lcm, session) => (lcm * session.opportunities) / gcd(lcm, session.opportunities), 1);
  // mean percent / 10 = (sum of correct * (common / opportunities)) * 10 / (common * n)
  const numerator = sessions.reduce((sum, session) => sum + session.correct * (common / session.opportunities), 0) * 10;
  const denominator = common * sessions.length;
  return Math.min(100, Math.floor((2 * numerator + denominator) / (2 * denominator)) * 10);
}

export interface SkillBaseline {
  /** The baseline as a percent, or null when nothing gives one ([MISSING]). */
  percent: number | null;
  source: "sessions" | "caregiver" | "override" | "none";
  /** The caregiver's report gives it: marked [CHECK] for the BCBA (D11). */
  check: boolean;
  /** Each session's percent, unrounded, or null when that session cannot be read. */
  sessions: Array<number | null>;
  /** Sessions were entered, but one cannot be read: no mean (the app never guesses). */
  unreadable: boolean;
  /** Every session entered gave no opportunity: the caregiver's report stands in (proposal §9.3). */
  noOpportunity: boolean;
}

/**
 * A skill's baseline (D11): the mean of its sessions' percents, rounded to the nearest 10%. A
 * session that gave no opportunity (0 of 0) is left out of the mean; when every session gave
 * none, or there are none, the caregiver's report gives it, rounded the same way, with a
 * [CHECK] (proposal §9.3; review of PR 1, finding 4). When a session cannot be read, there is
 * no baseline from the sessions and the report is not used in their place: the BCBA fixes the
 * session. The BCBA's override wins.
 */
export function skillBaseline(baseline: ProgramItem["baseline"]): SkillBaseline {
  const counts = baseline.sessions.map((session) => sessionCounts(session.correct?.value, session.opportunities?.value));
  const sessions = counts.map((read) => (read === null || read === "none" ? null : (read.correct / read.opportunities) * 100));
  const base = { sessions, unreadable: false, noOpportunity: false };
  const override = plainNumber(baseline.override?.value, { percent: true });
  if (override !== null && override <= 100) return { ...base, percent: override, source: "override", check: false };
  if (counts.some((read) => read === null)) return { ...base, percent: null, source: "none", check: false, unreadable: true };
  const readable = counts.filter((read): read is { correct: number; opportunities: number } => read !== null && read !== "none");
  if (readable.length > 0) return { ...base, percent: meanToTen(readable), source: "sessions", check: false };
  const noOpportunity = counts.length > 0;
  const reported = plainNumber(baseline.caregiverPercent?.value, { percent: true });
  if (reported !== null && reported <= 100) return { ...base, noOpportunity, percent: roundToTen(reported), source: "caregiver", check: true };
  return { ...base, noOpportunity, percent: null, source: "none", check: false };
}

export const MASTERY_PERCENT: Readonly<Record<MasteryCategory, number>> = { general: 90, safety: 95, "street-crossing": 100 };
/** Caregiver goals' mastery, by the BCBA's patterns' LTO (reading 4). */
export const CAREGIVER_MASTERY = 95;

/** A mastery criterion from its category (D12), or the BCBA's override. An unknown category reads as general. */
export function masteryPercent(category: string, overrideText?: string | null): { percent: number; source: "category" | "override" } {
  const override = plainNumber(overrideText, { percent: true });
  if (override !== null && override > 0 && override <= 100) return { percent: override, source: "override" };
  return { percent: MASTERY_PERCENT[category as MasteryCategory] ?? MASTERY_PERCENT.general, source: "category" };
}

/** A caregiver goal's mastery: the BCBA's override when it reads, otherwise 95% (review nit 15). */
export function caregiverMastery(overrideText?: string | null): number {
  const override = plainNumber(overrideText, { percent: true });
  return override !== null && override > 0 && override <= 100 ? override : CAREGIVER_MASTERY;
}

/** A caregiver goal's baseline: 0, 10 or 20 (programs.md). Above 0 means earlier training, marked [CHECK]. Null when not given. */
export function caregiverBaseline(text: string | null | undefined): { percent: number; check: boolean } | null {
  const percent = plainNumber(text, { percent: true });
  if (percent === null || percent > 100) return null;
  return { percent, check: percent > 0 };
}

/** "Immediately", "at once", "right away" and their Spanish: 0 seconds (proposal §5.1). */
const AT_ONCE = /^(?:immediately|at once|right away|inmediatamente|de inmediato|enseguida|al instante)$/iu;

/** A parameter as seconds: a plain number in s or min, or "immediately" (0). Null otherwise. */
export function parameterSeconds(parameter: Pick<PlanParameter, "value" | "unit">): number | null {
  const text = parameterValueText(parameter.value?.value);
  if (AT_ONCE.test(text)) return 0;
  const value = plainNumber(text);
  if (value === null) return null;
  if (parameter.unit === "s") return value;
  if (parameter.unit === "min") return value * 60;
  return null;
}

/** A parameter as feet: a plain number in ft. Null otherwise. */
export function parameterFeet(parameter: Pick<PlanParameter, "value" | "unit">): number | null {
  if (parameter.unit !== "ft") return null;
  return plainNumber(parameterValueText(parameter.value?.value));
}

/** Alphabetical order of names, case and accents aside (D15). */
export function byName<T>(items: readonly T[], nameOf: (item: T) => string): T[] {
  const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
  return [...items].sort((a, b) => collator.compare(nameOf(a), nameOf(b)));
}
