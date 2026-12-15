/*
 * The plan (step 3, "Plan"; owner's decisions of 2026-11-28 on the Plan step proposal,
 * D1 to D32). The plan lives in the case map (D1): six more parts inside caseMap.parts,
 * with the same versions, history, provenance, autosave and failed saves as the map's
 * parts, listed apart from the map's own (PLAN_PARTS) so the map's screen and counts do not
 * change. Plain data and plain functions only, shared by the main process and the interface.
 *
 * - strategies: every named strategy or teaching procedure, with its structured parameters
 *   (D13). An antecedent strategy names the function blocks it is preventive in.
 * - interventions: the management entries of the function blocks, one item each: the
 *   "Positive" paragraph of a block, or one "Maladaptive" entry per behavior or group.
 * - programs: the replacement and skills acquisition programs. A replacement belongs to the
 *   block of its own function.
 * - glossary: one entry per strategy, by its strategy's id; its name is the strategy's (D15).
 * - caregiverGoals: the goal blocks of Family/Caregiver Involvement (D9).
 * - abcExamples: the ABC examples of Assessments Conducted (T6), one item per example, by behavior.
 * - behaviorGoals: the BCBA's weekly baseline, its three points, STO#1 and the period, one item per behavior of the map (T7,
 *   schema version 11). Not decided item by item: each value is the app's proposal until the BCBA accepts or types it. Never
 *   sent to the AI.
 * - programGoals: STO#1 and the period of each replacement, skill and caregiver goal, one item per program or goal (item 178,
 *   schema version 15), as behaviorGoals: STO#1 is the app's proposal (the baseline plus 10, never above the mastery level) until
 *   the BCBA accepts or types it, and the period is the BCBA's only. Never sent to the AI.
 * - planInputs: one item, "plan": the weekly hours the BCBA types (D10), the BCBA's override of the
 *   program target, and (T7) the agency's step for STO#1.
 *
 * The function blocks themselves are never stored: which blocks exist and which behaviors
 * each lists are computed by code from the map's primary and secondary functions, in the BCBA
 * order (D7). Every item carries a decision (D2): proposed, accepted or rejected. Editing an
 * item accepts it (D3); a rejected item stays, under "Rechazadas", and can be recovered (D4).
 */

import type { PlanReviewView } from "./plan-review.ts";
import { FUNCTION_NAMES, type BehaviorItem, type CaseMapView, type FunctionName, type MapPartVersionInfo, type RiskItem, type TextClaim } from "./case-map.ts";

export const PLAN_PARTS = ["strategies", "interventions", "programs", "glossary", "caregiverGoals", "abcExamples", "behaviorGoals", "programGoals", "planInputs"] as const;
export type PlanPartId = (typeof PLAN_PARTS)[number];

export function isPlanPartId(value: unknown): value is PlanPartId {
  return typeof value === "string" && (PLAN_PARTS as readonly string[]).includes(value);
}

/** The id prefix of each plan part's items; planInputs has one item, "plan". */
export const PLAN_ID_PREFIX: Readonly<Record<PlanPartId, string>> = {
  strategies: "stg",
  interventions: "hbi",
  programs: "prg",
  glossary: "glo",
  caregiverGoals: "cgg",
  abcExamples: "abc",
  behaviorGoals: "bgl",
  programGoals: "pgl",
  planInputs: "plan",
};

/** How many items each plan part may hold (proposal §3.3). */
export const PLAN_PART_LIMITS: Readonly<Record<PlanPartId, number>> = {
  strategies: 60,
  // Five blocks, each a Positive and up to 30 Maladaptive entries.
  interventions: 155,
  programs: 60,
  glossary: 80,
  caregiverGoals: 6,
  // Up to 30 behaviors, a few examples each (T6: at least one per behavior).
  abcExamples: 90,
  // One per behavior of the map (T7). Goals of behaviors that left the map stay in the part (earlier versions keep them),
  // so the limit leaves room for a map redrafted a few times, as abcExamples (review of T7, S4).
  behaviorGoals: 90,
  // One per program (60) and caregiver goal (6); those of items removed since stay, as behaviorGoals.
  programGoals: 90,
  planInputs: 1,
};
/** Steps and targets of a program, parameters of a strategy or a program, sessions of a baseline. */
export const MAX_PROGRAM_STEPS = 20;
export const MAX_PROGRAM_TARGETS = 30;
export const MAX_PARAMETERS = 12;
export const MAX_BASELINE_SESSIONS = 10;

export const PLAN_DECISIONS = ["proposed", "accepted", "rejected"] as const;
export type PlanDecision = (typeof PLAN_DECISIONS)[number];

export const STRATEGY_KINDS = ["antecedent", "teaching", "consequence"] as const;
export const MANAGEMENT_KINDS = ["positive", "maladaptive"] as const;
export const PROGRAM_KINDS = ["replacement", "skill"] as const;
/** What a replacement gets the child (programs.md; proposal §5.2): a closed list. */
export const OUTCOMES = ["break", "help", "item", "waiting", "attention", "competing-activity", "other"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const PROGRAM_AREAS = ["communication", "daily-living", "toileting", "safety", "social-play", "waiting-tolerance", "community", "other"] as const;
export const PROGRAM_MEASURES = ["percent-opportunities", "task-analysis-steps", "duration"] as const;
/** The mastery categories (D12): 90%, 95% for safety skills, 100% for crossing the street. */
export const MASTERY_CATEGORIES = ["general", "safety", "street-crossing"] as const;
export type MasteryCategory = (typeof MASTERY_CATEGORIES)[number];
export const CAREGIVER_GOAL_KINDS = ["interventions", "programs", "reinforcement", "extra"] as const;

/**
 * What a parameter is for (coordinator's answer of 2026-11-28 to PR 1's question 3): a closed,
 * short list, so the clash check (D20) reads the role the BCBA or the AI chose and never guesses it
 * from the label's words.
 */
export const PARAMETER_ROLES = ["prompt-delay", "calm-before-delivery", "proximity", "interval", "duration", "count", "other"] as const;
export type ParameterRole = (typeof PARAMETER_ROLES)[number];
export const PARAMETER_UNITS = ["s", "min", "ft", "count", "%", "other"] as const;

/** Which outcomes are functionally equivalent for each function (proposal §5.2; programs.md). */
export const EQUIVALENT_OUTCOMES: Readonly<Record<FunctionName, readonly Outcome[]>> = {
  tangibles: ["item", "waiting"],
  attention: ["attention"],
  escape: ["break", "help"],
  sensory: ["competing-activity"],
  automatic: ["competing-activity"],
};

/* The items, as the interface gets them (every field filled in). */

export interface PlanDecisionFields {
  decision: string;
  decidedAt: string | null;
  /** Who wrote the item: "her" (added by hand) or "ai" (proposed by the AI, from PR 2 on). */
  by: string;
  editedAt: string | null;
  /**
   * The fields the AI filled in an item the BCBA owns, because the BCBA left them empty (item 157, D1; schema version 13): each is a
   * proposal of its own, which the BCBA accepts, edits or removes, while the BCBA's decision on the item stays. Absent when none.
   */
  aiFilled?: string[];
  /** The AI-filled fields the BCBA removed: left empty, and never filled by the AI again (item 157). Absent when none. */
  aiDeclined?: string[];
}

export interface PlanParameter {
  label: string;
  role: string;
  value: TextClaim | null;
  unit: string;
}

export interface StrategyItem extends PlanDecisionFields {
  id: string;
  name: TextClaim | null;
  kind: string;
  /** The blocks it is preventive in (an antecedent strategy). */
  functions: string[];
  parameters: PlanParameter[];
  /** The map antecedents it answers. */
  tracesTo: Array<{ behaviorId: string; antecedent: TextClaim | null }>;
}

export interface ManagementItem extends PlanDecisionFields {
  id: string;
  function: string;
  kind: string;
  behaviorIds: string[];
  groupId: string | null;
  text: TextClaim | null;
  /** The strategies it names (for the glossary and the clash check). */
  strategyIds: string[];
  safetyFirst: boolean;
}

export interface BaselineSession {
  date: TextClaim | null;
  correct: TextClaim | null;
  opportunities: TextClaim | null;
}

export interface ProgramItem extends PlanDecisionFields {
  id: string;
  kind: string;
  title: TextClaim | null;
  function: string | null;
  outcome: string | null;
  area: string | null;
  answers: TextClaim[];
  definition: TextClaim | null;
  procedure: TextClaim[];
  targets: TextClaim[];
  measure: string;
  parameters: PlanParameter[];
  baseline: {
    sessions: BaselineSession[];
    /** The caregiver's report, quoted, when the sessions gave no opportunity. */
    caregiverReport: TextClaim | null;
    /** The percent that report gives. */
    caregiverPercent: TextClaim | null;
    /** The BCBA's value in place of the computed one (coordinator's answer of 2026-11-28). */
    override: TextClaim | null;
  };
  mastery: { category: string; override: TextClaim | null };
}

export interface GlossaryItem extends PlanDecisionFields {
  id: string;
  strategyId: string;
  definition: TextClaim | null;
  implementation: TextClaim | null;
  /** The strategy's fingerprint when the entry was last written: a changed strategy marks the entry out of date. */
  writtenFrom: string | null;
}

export interface CaregiverGoalItem extends PlanDecisionFields {
  id: string;
  kind: string;
  title: TextClaim | null;
  procedure: TextClaim | null;
  baselinePercent: TextClaim | null;
  masteryOverride: TextClaim | null;
}

/**
 * One ABC example of a behavior for Assessments Conducted (section 13; T6, the owner's decision of 2026-12-02): what came
 * before, what the child did and what came after, each with the place it was taken from (refs with their quotes). The AI
 * proposes it from what the BCBA recorded; only what the BCBA accepts or edits reaches the section. Never invented: a behavior with no
 * recorded example has none, and the section marks it [MISSING].
 */
export interface AbcExampleItem extends PlanDecisionFields {
  id: string;
  behaviorId: string;
  antecedent: TextClaim | null;
  response: TextClaim | null;
  consequence: TextClaim | null;
}

export interface PlanInputsItem extends PlanDecisionFields {
  id: "plan";
  weeklyHours: TextClaim | null;
  targetOverride: TextClaim | null;
  /** The agency's step for STO#1 (T7): "5" (the default when empty) or "10". */
  stoStep: TextClaim | null;
}

/**
 * What the BCBA accepted or typed for one maladaptive behavior (T7): the weekly baseline, its three points, STO#1 and the
 * period. A value left empty is the app's proposal, computed when shown (src/shared/weekly-baseline.ts) and never stored;
 * "Accept" or an edit stores it as the BCBA's, and clearing it brings the proposal back. The period is the BCBA's only.
 */
export interface BehaviorGoalItem extends PlanDecisionFields {
  id: string;
  behaviorId: string;
  weekly: TextClaim | null;
  point1: TextClaim | null;
  point2: TextClaim | null;
  point3: TextClaim | null;
  sto1: TextClaim | null;
  period: TextClaim | null;
}

/**
 * STO#1 and the period of a replacement, a skill or a caregiver goal (item 178), by the program's or the goal's id. As behaviorGoals:
 * STO#1 left empty is the app's proposal, computed when shown (src/shared/program-goals.ts) and never stored; "Accept" or an edit
 * stores it as the BCBA's, and clearing it brings the proposal back. The period is the BCBA's only. Never sent to the AI.
 */
export interface ProgramGoalItem extends PlanDecisionFields {
  id: string;
  /** The program's or the caregiver goal's id. */
  itemId: string;
  sto1: TextClaim | null;
  period: TextClaim | null;
}

export interface PlanItemByPart {
  strategies: StrategyItem;
  interventions: ManagementItem;
  programs: ProgramItem;
  glossary: GlossaryItem;
  caregiverGoals: CaregiverGoalItem;
  abcExamples: AbcExampleItem;
  behaviorGoals: BehaviorGoalItem;
  programGoals: ProgramGoalItem;
  planInputs: PlanInputsItem;
}

export interface PlanPartView<P extends PlanPartId = PlanPartId> {
  id: P;
  currentVersion: number | null;
  outOfDate: { since: string; reasons: string[] } | null;
  versions: MapPartVersionInfo[];
  items: Array<PlanItemByPart[P]>;
}

/** A field copied for ABA Matrix (D23): when, the plan parts' versions then, and a fingerprint of the text copied. */
export interface PlanCopiedMark {
  copiedAt: string;
  fingerprint: string;
  versions: Record<string, number | null>;
}

export interface PlanView {
  parts: { [P in PlanPartId]: PlanPartView<P> };
  copied: Record<string, PlanCopiedMark>;
  revision: string;
  /** The newest AI review of the plan (PR 2, D19), or null when none ran. */
  review: PlanReviewView | null;
  /** Why the newest programs proposal proposed fewer than the target, as the AI said (programs.md); null when it did not say. */
  shortfall: string | null;
}

/** For the sidebar: items decided (accepted or rejected), out of the plan's items (planInputs not counted). */
export interface PlanSummary {
  decided: number;
  total: number;
  /**
   * The fields to copy for ABA Matrix (plan-copy.ts: the behaviors' blocks and the accepted plan's fields), and how many are
   * copied as they are now (item 178): Revisión y copia is done only once they are too. Absent where it is not known (read as none).
   */
  fields?: { copied: number; total: number };
}

/** The BCBA's plan standing instructions (D17) and the HBI intro (D16), from instructions.json. */
export interface PlanInstructionsView {
  text: string;
  /** The intro the BCBA confirmed, or null while it is still our draft. */
  hbiIntro: { text: string; confirmedAt: string } | null;
}

/**
 * Our draft of the two fixed sentences at the top of section 14 (D16; reading 15): not the BCBA
 * confirmed practice, so it shows as a proposal until the BCBA confirms or replaces it once. What
 * it says follows rules/plan.md ("The intro of section 14"); never "hypothesized" (item 179).
 */
export const HBI_INTRO_DRAFT =
  "The interventions below address the patterns of maladaptive behavior identified in this assessment, organized by the function that maintains each behavior. The strategies were chosen because they match those functions and are the least intrusive effective options for the settings where services take place.";

/** Items that count for the decisions: every plan part but planInputs. */
export const DECIDED_PARTS = ["strategies", "interventions", "programs", "glossary", "caregiverGoals", "abcExamples"] as const satisfies readonly PlanPartId[];
export type DecidedPart = (typeof DECIDED_PARTS)[number];

export function planSummary(parts: { [P in PlanPartId]: { items: ReadonlyArray<{ decision: string }> } }): PlanSummary {
  let decided = 0;
  let total = 0;
  for (const part of DECIDED_PARTS) {
    for (const item of parts[part].items) {
      total++;
      if (item.decision === "accepted" || item.decision === "rejected") decided++;
    }
  }
  return { decided, total };
}

/** A decision as written; one this version does not know (a newer app's) counts as proposed: the BCBA's to decide. */
export function decisionOf(item: { decision: string }): PlanDecision {
  return item.decision === "accepted" || item.decision === "rejected" ? item.decision : "proposed";
}

export const isRejected = (item: { decision: string }) => decisionOf(item) === "rejected";
export const isAccepted = (item: { decision: string }) => decisionOf(item) === "accepted";

const filledText = (claim: unknown) => typeof (claim as { value?: unknown } | null)?.value === "string" && (claim as { value: string }).value.trim() !== "";

/**
 * The parts whose items the BCBA can start and leave for the AI to finish (item 157): the owner's principle that every part works
 * all by the AI, all by hand, or mixed. In the mixed way the BCBA starts an item and the AI fills only what the BCBA left empty.
 */
export const FILL_PARTS = ["strategies", "interventions", "programs", "glossary", "caregiverGoals", "abcExamples"] as const satisfies readonly PlanPartId[];
export type FillPart = (typeof FILL_PARTS)[number];

/**
 * The fields the AI may fill in an item the BCBA owns, by part, as stored. Never what names the item (a strategy's name, a program's
 * or a goal's title, a management entry's block and unit, a glossary entry's strategy, an example's behavior), its kind, or
 * what code computes. A program's function and outcome are a replacement's only; a strategy's functions an antecedent's only.
 */
export const FILLABLE_FIELDS: Readonly<Record<FillPart, readonly string[]>> = {
  strategies: ["functions", "parameters", "tracesTo"],
  interventions: ["text", "strategyIds"],
  programs: ["function", "outcome", "area", "answers", "definition", "procedure", "targets", "measure", "parameters", "baseline", "mastery"],
  glossary: ["definition", "implementation"],
  caregiverGoals: ["procedure", "baselinePercent"],
  abcExamples: ["antecedent", "response", "consequence"],
};

/** The fields an item needs before it is complete: an item of the BCBA's with one of them empty waits for the AI (`waitingItem`). */
export const REQUIRED_FIELDS: Readonly<Record<FillPart, readonly string[]>> = {
  strategies: [],
  interventions: ["text"],
  programs: ["definition", "procedure"],
  glossary: ["definition", "implementation"],
  caregiverGoals: ["procedure"],
  abcExamples: ["antecedent", "response", "consequence"],
};

export function isFillPart(part: string): part is FillPart {
  return (FILL_PARTS as readonly string[]).includes(part);
}

/**
 * Whether a field is empty: nothing written (null, "", [], no steps, a claim with no text), or still the blank item's own
 * value (a program's measure `percent-opportunities`, its mastery `general` with no override, a baseline with nothing in it).
 * A parameter row or a baseline session, even an empty one, is something the BCBA wrote.
 */
export function emptyPlanField(field: string, value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.every((entry) => emptyPlanField("", entry));
  if (typeof value !== "object") return field === "measure" && value === "percent-opportunities";
  const record = value as Record<string, unknown>;
  if ("label" in record || "date" in record) return false;
  // A trace to the map: written when it names a behavior.
  if ("behaviorId" in record) return typeof record.behaviorId !== "string" || record.behaviorId === "";
  if ("value" in record) return typeof record.value !== "string" || record.value.trim() === "";
  if (field === "mastery") return (record.category === undefined || record.category === "general") && emptyPlanField("", record.override);
  if (field === "baseline") return ["sessions", "caregiverReport", "caregiverPercent", "override"].every((key) => emptyPlanField("", record[key]));
  return false;
}

/** An item the BCBA owns: one the BCBA added, edited or accepted, not rejected (an undecided proposal of the AI is the AI's own). */
export function ownedByHer(item: Record<string, unknown>): boolean {
  if (isRejected(item as { decision: string })) return false;
  return item.by === "her" || typeof item.editedAt === "string" || isAccepted(item as { decision: string });
}

/** The fields of an item that apply to it: a replacement's function and outcome, an antecedent strategy's functions. */
function fieldsOf(part: FillPart, item: Record<string, unknown>, list: readonly string[]): string[] {
  return list.filter((field) => {
    if (part === "programs" && (field === "function" || field === "outcome")) return item.kind === "replacement";
    if (part === "strategies" && field === "functions") return item.kind === undefined || item.kind === "antecedent";
    return true;
  });
}

const declinedOf = (item: Record<string, unknown>) => new Set(Array.isArray(item.aiDeclined) ? (item.aiDeclined as string[]) : []);

/**
 * The fields the AI may fill in an item of the BCBA's (item 157): those of `FILLABLE_FIELDS` that apply to it and are empty, except the
 * ones the BCBA removed after the AI filled them. Empty for an item that is not the BCBA's, and for a program or goal with no title (nothing
 * names what to write) or an entry of the glossary or an example with nothing to name it.
 */
export function emptyFieldsOf(part: FillPart, item: Record<string, unknown>): string[] {
  if (!ownedByHer(item)) return [];
  if ((part === "programs" || part === "caregiverGoals") && !filledText(item.title)) return [];
  if (part === "strategies" && !filledText(item.name)) return [];
  const declined = declinedOf(item);
  return fieldsOf(part, item, FILLABLE_FIELDS[part]).filter((field) => !declined.has(field) && emptyPlanField(field, item[field]));
}

/**
 * An item of the BCBA's that waits for the AI (item 157): one of its required fields is empty, and the BCBA has not removed what the AI
 * filled there. "Fill what you left empty" is offered while one waits.
 */
export function waitingItem(part: FillPart, item: Record<string, unknown>): boolean {
  const empty = new Set(emptyFieldsOf(part, item));
  if (part === "programs") {
    // A program waits until it has a definition or a procedure: either is the BCBA's start of it (2026-12-04).
    const procedure = Array.isArray(item.procedure) ? (item.procedure as unknown[]) : [];
    return (item.kind === "replacement" || item.kind === "skill") && empty.has("definition") && !procedure.some(filledText) && !declinedOf(item).has("procedure");
  }
  return REQUIRED_FIELDS[part].some((field) => empty.has(field));
}

/**
 * A program the BCBA added, edited or accepted that waits to be developed (the owner's decision of 2026-12-04): a replacement or a
 * skill, not rejected, whose name is filled in and whose definition and procedure are empty (an AI stub the BCBA accepted as it was
 * counts too: accepting it is naming it). "Proponer los programas" develops it,
 * filling only its empty fields; the BCBA's title and every field the BCBA filled stay as the BCBA wrote them.
 */
export function namedProgramWaiting(item: Record<string, unknown>): boolean {
  return waitingItem("programs", item);
}

/* Complete and Correct on the plan (item 157, PR 3; the owner's decisions of 5 and 6 Dec 2026: one mode, she and the AI work together) */

/**
 * One field, one item, or one view's AI result:
 * - a field of an item (`itemId` and one field), "Complete this item" (`itemId`, no fields: every field the AI may fill), or the
 *   AI result of one view of the plan (`itemId` null and `view`: a function's block, "programs", "glossary", "goals" or "abc";
 *   Correct only);
 * - "complete" fills empty fields; "correct" applies her correction to the fields the AI wrote, pending or kept, and keeps the rest;
 * - never a field of hers, and never hours, units or the estimated date of mastery (in no list the AI fills).
 * Her correction is sent, de-identified, and never stored.
 */
export interface PlanFocus {
  /** The item's part; null for a view. */
  part: FillPart | null;
  itemId: string | null;
  view: string | null;
  fields: string[];
  action: "complete" | "correct";
  correction: string | null;
  /** She confirmed a request on an item of the AI's she accepted as it was (D3): what the AI changes in it is a proposal again. */
  acceptedConfirmed: boolean;
}

/** The views a correction of the AI's result works on (the per-part Correct): each function's block, and the plan's other lists. */
export const PLAN_FOCUS_VIEWS = [...FUNCTION_NAMES.map((fn) => `fn:${fn}`), "programs", "glossary", "goals", "abc"] as const;

/** What names an item, which "Correct" may change in an item of the AI's (never in one of hers: she edits it). */
export const PLAN_NAME_FIELD: Readonly<Partial<Record<FillPart, string>>> = { strategies: "name", programs: "title", caregiverGoals: "title" };

/** An item she wrote or edited (shown "Written by you" or "Corrected by you"): the AI changes only its empty fields or its own. */
export function isHerPlanItem(item: Record<string, unknown>): boolean {
  return item.by === "her" || typeof item.editedAt === "string";
}

/**
 * An item of the AI's she accepted as it was (shown "Accepted"): Complete or Correct on it asks first, and what the AI then changes
 * makes the item a proposal again (D3; coordinator's answer of 6 Dec 2026).
 */
export function acceptedAsItWas(item: Record<string, unknown>): boolean {
  return isAccepted(item as { decision: string }) && !isHerPlanItem(item);
}

/** Whether an item holds what names it, so the AI knows what to write (a strategy's name, a program's or a goal's title). */
function namedPlanItem(part: FillPart, item: Record<string, unknown>): boolean {
  if (part === "programs" || part === "caregiverGoals") return filledText(item.title);
  if (part === "strategies") return filledText(item.name);
  return true;
}

/**
 * The fields "Complete" may fill in an item now: in an item of hers, the fields she left empty (`emptyFieldsOf`; with `explicit`,
 * a field she asked for by name also when she once removed the AI's value there); in an item of the AI's, every fillable field that
 * is empty. Never in a rejected item.
 */
export function planCompletableFields(part: FillPart, item: Record<string, unknown>, explicit = false): string[] {
  if (isRejected(item as { decision: string }) || !namedPlanItem(part, item)) return [];
  const declined = explicit ? new Set<string>() : declinedOf(item);
  return fieldsOf(part, item, FILLABLE_FIELDS[part]).filter((field) => !declined.has(field) && emptyPlanField(field, item[field]));
}

/** Whether a value holds a claim the AI took from her own text (origin her): hers, never offered for Correct. */
function holdsHerValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsHerValue);
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.origin === "her" && filledText(record)) return true;
  return Object.values(record).some(holdsHerValue);
}

/**
 * The fields "Correct" may change in an item: those the AI wrote. In an item of hers, the AI's fields, pending or kept
 * (`aiFilled`); in an item of the AI's, what names it and every fillable field that holds something, but a value taken from her text.
 */
export function planCorrectableFields(part: FillPart, item: Record<string, unknown>): string[] {
  if (isRejected(item as { decision: string })) return [];
  const has = (field: string) => !emptyPlanField(field, item[field]);
  if (isHerPlanItem(item)) {
    const filled = new Set(Array.isArray(item.aiFilled) ? (item.aiFilled as string[]) : []);
    return fieldsOf(part, item, FILLABLE_FIELDS[part]).filter((field) => filled.has(field) && has(field));
  }
  const name = PLAN_NAME_FIELD[part];
  return [...(name ? [name] : []), ...fieldsOf(part, item, FILLABLE_FIELDS[part])].filter((field) => has(field) && !holdsHerValue(item[field]));
}

/**
 * The items of a view a correction of its AI result can change: those of the parts the AI fills, not rejected. In a function's block, a
 * preventive strategy shared with another block is left out (a correction of one block never reaches another); in the glossary, only
 * the entries (the strategies in no block it lists are corrected where they are). Review of PR 3, S4 and S5.
 */
export function planFocusItems(plan: PlanView, view: string): Array<{ part: FillPart; item: Record<string, unknown> & { id: string } }> {
  const fn = view.startsWith("fn:") ? view.slice(3) : null;
  return viewItems(plan, view)
    .filter((entry) => isFillPart(entry.part) && !isRejected(entry.item))
    .filter((entry) => (fn === null || entry.part !== "strategies" || (entry.item as { functions: string[] }).functions.every((name) => name === fn)) && (view !== "glossary" || entry.part === "glossary"))
    .map((entry) => ({ part: entry.part as FillPart, item: entry.item as unknown as Record<string, unknown> & { id: string } }));
}

/** Whether a view holds an AI result Correct can work on: an item of the AI's, or an AI field in an item of hers. */
export function planViewHasAiResult(plan: PlanView, view: string): boolean {
  return planFocusItems(plan, view).some(({ part, item }) => planCorrectableFields(part, item).length > 0);
}

/** Whether a view's AI result holds an item of the AI's she accepted as it was: a correction there asks first (D3). */
export function planViewHasAccepted(plan: PlanView, view: string): boolean {
  return planFocusItems(plan, view).some(({ part, item }) => acceptedAsItWas(item) && planCorrectableFields(part, item).length > 0);
}

/** FNV-1a, 32 bits, as hex: a short fingerprint of a text (the same in both processes). */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** What a glossary entry is written from: the strategy's name and parameters. */
export function strategyFingerprint(strategy: { name?: { value: string } | null; parameters?: ReadonlyArray<{ label?: string; value?: { value: string } | null; unit?: string }> } | undefined): string {
  if (!strategy) return "";
  const parameters = (strategy.parameters ?? []).map((parameter) => [parameter.label ?? "", parameter.value?.value ?? "", parameter.unit ?? ""]);
  return fingerprint(JSON.stringify([strategy.name?.value ?? "", parameters]));
}

/* The function blocks (D7), computed from the map. */

/** A behavior as the blocks read it from the map. */
export interface BlockBehavior {
  id: string;
  name: string;
  primary: string[];
  secondary: string[];
  dangerous: boolean;
}

/** What a block's management entries cover: one behavior, or a group of the map (one entry per group). */
export interface BlockUnit {
  key: string;
  behaviorIds: string[];
  groupId: string | null;
  name: string;
  dangerous: boolean;
}

export interface FunctionBlock {
  function: FunctionName;
  behaviors: BlockBehavior[];
  units: BlockUnit[];
}

/** The map's behaviors and groups, as the plan reads them. */
export interface PlanMapInput {
  behaviors: ReadonlyArray<{
    id: string;
    name: { value: string; check?: string | null } | null;
    function: { primary: readonly string[]; secondary: readonly string[] };
    risks?: ReadonlyArray<{ value: string }>;
    barriers?: { value: readonly string[]; check?: string | null } | null;
    /** For the weekly baseline and STO#1 (T7) and their copy fields. */
    measure?: { value: string; check?: string | null } | null;
    baseline?: { observations: ReadonlyArray<{ date: { value: string } | null; value: { value: string } | null }>; other: ReadonlyArray<{ value: string }> };
    intensity?: { value: string; check?: string | null } | null;
    /** For the behavior's ABA Matrix fields (T5): Topography and the function boxes. */
    definition?: { value: string; check?: string | null } | null;
    onset?: { value: string; check?: string | null } | null;
    offset?: { value: string; check?: string | null } | null;
    examples?: ReadonlyArray<{ value: string; check?: string | null }>;
    nonExamples?: ReadonlyArray<{ value: string; check?: string | null }>;
  }>;
  groups: ReadonlyArray<{ id: string; behaviorIds: readonly string[]; nature: string; function: string | null }>;
  /** The map's risks part: a behavior it names is dangerous (reading 13). */
  risks: ReadonlyArray<{ behaviorIds: readonly string[] }>;
}

/** The map's behaviors (the version shown), groups and risks, for the blocks, the checks and the copy. */
export function planMapInputOf(map: Pick<CaseMapView, "parts">) {
  return {
    behaviors: map.parts.behaviors.items as unknown as BehaviorItem[],
    groups: map.parts.behaviors.groups,
    risks: (map.parts.risks.items as unknown as RiskItem[]).map((risk) => ({ behaviorIds: risk.behaviorIds })),
  };
}

export function blockBehaviors(map: PlanMapInput): BlockBehavior[] {
  const risky = new Set(map.risks.flatMap((risk) => risk.behaviorIds));
  return map.behaviors.map((behavior) => ({
    id: behavior.id,
    name: behavior.name?.value.trim() || behavior.id,
    primary: [...behavior.function.primary],
    secondary: [...behavior.function.secondary],
    dangerous: risky.has(behavior.id) || (behavior.risks ?? []).some((risk) => risk.value.trim() !== "") || (behavior.barriers?.value ?? []).includes("safety"),
  }));
}

/**
 * One block for each of the BCBA's five functions that is primary or secondary for at least one
 * behavior, in the BCBA's order (D7). A behavior sits in every block of its functions. Its units:
 * a group of the map whose members are all in the block is one unit (one management entry
 * per group); every other behavior is its own unit.
 */
export function functionBlocks(map: PlanMapInput): FunctionBlock[] {
  const behaviors = blockBehaviors(map);
  const blocks: FunctionBlock[] = [];
  for (const fn of FUNCTION_NAMES) {
    const members = behaviors.filter((behavior) => behavior.primary.includes(fn) || behavior.secondary.includes(fn));
    if (members.length === 0) continue;
    const inBlock = new Set(members.map((behavior) => behavior.id));
    const units: BlockUnit[] = [];
    const covered = new Set<string>();
    for (const group of map.groups) {
      const ids = group.behaviorIds.filter((id) => inBlock.has(id));
      if (ids.length < 2 || ids.length !== group.behaviorIds.length) continue;
      const names = ids.map((id) => members.find((behavior) => behavior.id === id)!.name);
      units.push({ key: group.id, behaviorIds: ids, groupId: group.id, name: names.join("; "), dangerous: ids.some((id) => members.find((behavior) => behavior.id === id)!.dangerous) });
      for (const id of ids) covered.add(id);
    }
    for (const behavior of members) {
      if (covered.has(behavior.id)) continue;
      units.push({ key: behavior.id, behaviorIds: [behavior.id], groupId: null, name: behavior.name, dangerous: behavior.dangerous });
    }
    blocks.push({ function: fn, behaviors: members, units });
  }
  return blocks;
}

/** Whether a management entry covers a unit of its block. */
export function entryCovers(entry: Pick<ManagementItem, "behaviorIds" | "groupId">, unit: BlockUnit): boolean {
  if (unit.groupId !== null && entry.groupId === unit.groupId) return true;
  return unit.behaviorIds.length > 0 && unit.behaviorIds.every((id) => entry.behaviorIds.includes(id)) && entry.behaviorIds.every((id) => unit.behaviorIds.includes(id));
}

/** What a block holds, from the plan's items: its preventive strategies, replacements and management entries, rejected ones left out. */
export function blockContent(plan: PlanView, fn: string) {
  const live = <T extends { decision: string }>(items: readonly T[]) => items.filter((item) => !isRejected(item));
  return {
    preventive: live(plan.parts.strategies.items).filter((strategy) => strategy.kind === "antecedent" && strategy.functions.includes(fn)),
    replacements: live(plan.parts.programs.items).filter((program) => program.kind === "replacement" && program.function === fn),
    positive: live(plan.parts.interventions.items).filter((entry) => entry.function === fn && entry.kind === "positive"),
    maladaptive: live(plan.parts.interventions.items).filter((entry) => entry.function === fn && entry.kind === "maladaptive"),
  };
}

/** A strategy no function block shows: a teaching or consequence strategy, or an antecedent one with no block. The glossary view lists it. */
export function inNoBlock(strategy: Pick<StrategyItem, "kind" | "functions">): boolean {
  return strategy.kind !== "antecedent" || !strategy.functions.some((fn) => (FUNCTION_NAMES as readonly string[]).includes(fn));
}

/**
 * The items a view decides (its counts, "Aceptar lo que queda", "Siguiente paso"): a block's
 * preventive strategies, replacements and management entries; the programs; the glossary, with
 * the strategies no block shows; the goals. Every plan item is in at least one view (review of
 * PR 1, finding 8).
 */
export function viewItems(plan: PlanView, view: string): Array<{ part: DecidedPart; item: PlanItemByPart[DecidedPart] }> {
  if (view.startsWith("fn:")) {
    const fn = view.slice(3);
    return [
      ...plan.parts.strategies.items.filter((item) => item.kind === "antecedent" && item.functions.includes(fn)).map((item) => ({ part: "strategies" as const, item })),
      ...plan.parts.programs.items.filter((item) => item.kind === "replacement" && item.function === fn).map((item) => ({ part: "programs" as const, item })),
      ...plan.parts.interventions.items.filter((item) => item.function === fn).map((item) => ({ part: "interventions" as const, item })),
    ];
  }
  if (view === "programs") return plan.parts.programs.items.map((item) => ({ part: "programs" as const, item }));
  if (view === "glossary")
    return [
      ...plan.parts.glossary.items.map((item) => ({ part: "glossary" as const, item })),
      ...plan.parts.strategies.items.filter(inNoBlock).map((item) => ({ part: "strategies" as const, item })),
    ];
  if (view === "goals") return plan.parts.caregiverGoals.items.map((item) => ({ part: "caregiverGoals" as const, item }));
  if (view === "abc") return plan.parts.abcExamples.items.map((item) => ({ part: "abcExamples" as const, item }));
  return [];
}

/** Every view that decides items, in the screen's order. */
export const DECIDING_VIEWS = [...FUNCTION_NAMES.map((fn) => `fn:${fn}`), "programs", "glossary", "goals", "abc"] as const;

/**
 * What leaves the plan (proposal §3.2): the accepted items of the version shown, with the
 * references pruned. A management entry keeps only accepted strategies; a glossary entry goes
 * only when its strategy is accepted too. The copy view, and later the report and the
 * evaluation, read only this.
 */
export function acceptedPlan(plan: PlanView) {
  const strategies = plan.parts.strategies.items.filter(isAccepted);
  const accepted = new Set(strategies.map((strategy) => strategy.id));
  return {
    strategies,
    management: plan.parts.interventions.items.filter(isAccepted).map((entry) => ({ ...entry, strategyIds: entry.strategyIds.filter((id) => accepted.has(id)) })),
    programs: plan.parts.programs.items.filter(isAccepted),
    glossary: plan.parts.glossary.items.filter((entry) => isAccepted(entry) && accepted.has(entry.strategyId)),
    caregiverGoals: plan.parts.caregiverGoals.items.filter(isAccepted),
  };
}
export type AcceptedPlan = ReturnType<typeof acceptedPlan>;
