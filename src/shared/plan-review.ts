/*
 * The AI review of the plan (the Plan step, PR 2; D19): one request after each proposal, and
 * again when the BCBA asks for it ("Revisar el plan otra vez"). It reads the plan as saved with the
 * behaviors' definitions and reports, for the subtle cases the code checks cannot read:
 * - a clash between a definition's parameters and an intervention or a procedure;
 * - a function whose replacement does not really get the same outcome;
 * - extinction or punishment described without its name (or named);
 * - a dangerous behavior whose management does not start with the safety step.
 * It never rewrites an item. Its findings sit beside the code's, soft, on the item, in the
 * rail and in "Antes de QA", marked as the AI's. A finding on an item changed after the
 * review read it says so, by the item's fingerprint, as T3's do.
 *
 * Plain data and plain functions, shared by the main process and the interface.
 */

import { FUNCTION_NAMES, type FunctionName } from "./case-map.ts";
import { fingerprint, isRejected, type PlanItemByPart, type PlanPartId, type PlanView } from "./plan.ts";

export type PlanReviewFinding =
  | { kind: "clash"; behaviorId: string; itemIds: string[]; why: string }
  | { kind: "not-equivalent"; function: FunctionName; itemIds: string[]; why: string }
  | { kind: "aversive"; itemId: string; procedure: string; why: string }
  | { kind: "safety-missing"; behaviorId: string; itemId: string | null; why: string };

export interface PlanReviewView {
  at: string;
  status: "done" | "failed";
  failure: string | null;
  /** The fingerprint of each item the review read, by id. */
  fingerprints: Record<string, string>;
  findings: PlanReviewFinding[];
}

/** The parts the review reads (the caregiver goals are not its matter). */
export const REVIEWED_PARTS = ["strategies", "interventions", "programs", "glossary"] as const satisfies readonly PlanPartId[];

/** What of an item the review reads: everything but who decided it and when. */
export function planItemFingerprint(item: Record<string, unknown>): string {
  const { decision: _decision, decidedAt: _decidedAt, by: _by, editedAt: _editedAt, ...rest } = item;
  void _decision;
  void _decidedAt;
  void _by;
  void _editedAt;
  return fingerprint(JSON.stringify(rest));
}

/** Each reviewed item's fingerprint, by id (the items not rejected). */
export function reviewFingerprints(plan: Pick<PlanView, "parts">): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of REVIEWED_PARTS) for (const item of plan.parts[part].items as ReadonlyArray<PlanItemByPart[typeof part]>) if (!isRejected(item)) out[item.id] = planItemFingerprint(item as unknown as Record<string, unknown>);
  return out;
}

/** The ids a finding is about. */
export function reviewFindingIds(finding: PlanReviewFinding): string[] {
  if (finding.kind === "clash" || finding.kind === "not-equivalent") return finding.itemIds;
  if (finding.kind === "aversive") return [finding.itemId];
  return finding.itemId ? [finding.itemId] : [];
}

/** Whether an item the finding is about changed since the review read it ("Revisado antes de tu edición"). */
export function reviewedBeforeEdit(review: Pick<PlanReviewView, "fingerprints">, plan: Pick<PlanView, "parts">, finding: PlanReviewFinding): boolean {
  const now = reviewFingerprints(plan);
  return reviewFindingIds(finding).some((id) => review.fingerprints[id] !== undefined && now[id] !== undefined && review.fingerprints[id] !== now[id]);
}

/** Which part holds an item id, in the plan shown; null when no part does (an item removed since). */
export function partOfItem(plan: Pick<PlanView, "parts">, id: string): PlanPartId | null {
  for (const part of REVIEWED_PARTS) if (plan.parts[part].items.some((item) => item.id === id)) return part;
  return null;
}

export const isFunctionName = (value: unknown): value is FunctionName => typeof value === "string" && (FUNCTION_NAMES as readonly string[]).includes(value);
