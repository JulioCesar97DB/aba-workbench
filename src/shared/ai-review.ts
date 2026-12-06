import type { ReportSectionId } from "./report-sections.ts";
import type { FillPart } from "./plan.ts";
import type { DraftingProvider, GenerationUpdateEvent } from "./api.ts";
import { planCorrectableFields } from "./plan.ts";
import { versionToCopy, type SectionSummary } from "./sections.ts";

type CorrectableItem = Parameters<typeof planCorrectableFields>[1];

/*
 * "Review the whole assessment with the AI" (item 157, PR 5; the audit's G8): one review over every section with text, the accepted
 * Plan, the case documents and the shared context, in Review and copy. Its findings say where each problem is (a section and a
 * paragraph, or a Plan item and field) and what would fix it. They are kept in the window only, per case, until the next review or
 * until the app starts again: never saved in the case file. "Fix with the AI" sends a focused correction through the paths that
 * already exist (a section's paragraph change or Correct, the Plan's Correct); her paragraphs change only when she presses it,
 * after a confirmation that quotes them.
 */

/** What a finding is about, in the order the review's rules list them. */
export const AI_REVIEW_KINDS = ["contradiction", "missing-part", "payer", "open-mark", "writing"] as const;
export type AiReviewKind = (typeof AI_REVIEW_KINDS)[number];

/** Where a finding is: a section (one paragraph, 0-based, or the whole section), or a Plan item (one field, or the whole item). */
export type AiReviewTarget =
  | { kind: "section"; sectionId: ReportSectionId; paragraph: number | null }
  | { kind: "plan"; part: FillPart; itemId: string; field: string | null };

export interface AiReviewFinding {
  /** The window's own id, for Dismiss and Fix. */
  id: string;
  kind: AiReviewKind;
  target: AiReviewTarget;
  /** What is wrong, in English, as the AI wrote it. */
  problem: string;
  /** What would fix it, in English: the correction "Fix with the AI" sends. */
  fix: string;
  /** For a section: the version the review read (the one she would copy). Null for the Plan. */
  version: number | null;
  /** For a paragraph: its text as the review read it (shown, and quoted in the confirmation). */
  paragraphText: string | null;
  /** For a paragraph: whether it is her own words. For a whole section: whether every paragraph is hers. */
  hers: boolean;
}

/**
 * How much one review request may carry before the report is split, in characters (the coordinator's decisions of 6 Dec 2026, the
 * second after the review of PR 5, S5): everything the request carries, the cached system rules, the review's rules, the documents,
 * the Plan, the notes and the summary, plus each section's text and its rules; about 55,000 tokens. Past it, the sections go in a
 * few requests, each with all of the rest.
 */
export const AI_REVIEW_BUDGET = 200_000;
/** At most this many requests in one review: past it, the sections are packed evenly into this many, in order. */
export const AI_REVIEW_MAX_REQUESTS = 6;
/** How many review requests run at once, as the case map's parts. */
export const AI_REVIEW_CONCURRENCY = 3;

/**
 * The sections in groups that fit the budget, in their order: `base` is what every request carries (the rules, the documents, the
 * Plan, the notes, the summary), each section's `size` its text and rules. A section larger than the room left still goes, alone.
 * One group when everything fits; never more than `most` groups, packed evenly by size when the budget would make more.
 */
export function reviewGroups<T extends { size: number }>(sections: readonly T[], base: number, budget: number = AI_REVIEW_BUDGET, most: number = AI_REVIEW_MAX_REQUESTS): T[][] {
  const groups: T[][] = [];
  let current: T[] = [];
  let used = base;
  for (const section of sections) {
    if (current.length > 0 && used + section.size > budget) {
      groups.push(current);
      current = [];
      used = base;
    }
    current.push(section);
    used += section.size;
  }
  if (current.length > 0) groups.push(current);
  return groups.length <= most ? groups : packEvenly(sections, most);
}

/** The sections in `most` groups in order, each holding about the same size: a section goes where the middle of it falls. */
function packEvenly<T extends { size: number }>(sections: readonly T[], most: number): T[][] {
  const total = sections.reduce((sum, section) => sum + Math.max(section.size, 1), 0);
  const groups: T[][] = Array.from({ length: most }, () => []);
  let before = 0;
  for (const section of sections) {
    const size = Math.max(section.size, 1);
    groups[Math.min(most - 1, Math.floor(((before + size / 2) / total) * most))].push(section);
    before += size;
  }
  return groups.filter((group) => group.length > 0);
}

/**
 * What "Fix with the AI" can do with a finding now. A section's: only while the section's version to copy is still the one the review
 * read (a new version makes the finding stale). A Plan item's: only on the fields the AI wrote (planCorrectableFields), so a finding
 * on a field of hers, or on an item that is gone, offers Go there and Dismiss only. `why` names what the card says instead.
 */
export function findingFixOf(
  finding: Pick<AiReviewFinding, "target" | "version">,
  summary: SectionSummary | undefined,
  item: CorrectableItem | undefined,
): { canFix: boolean; planFields: string[]; why: "section-changed" | "item-gone" | "plan-hers" | null } {
  const target = finding.target;
  if (target.kind === "section") {
    const stale = !summary || versionToCopy(summary) !== finding.version;
    return { canFix: !stale, planFields: [], why: stale ? "section-changed" : null };
  }
  if (!item) return { canFix: false, planFields: [], why: "item-gone" };
  const correctable = planCorrectableFields(target.part, item);
  const planFields = target.field === null ? correctable : correctable.includes(target.field) ? [target.field] : [];
  return { canFix: planFields.length > 0, planFields, why: planFields.length > 0 ? null : "plan-hers" };
}

/* The window's state of a review (src/renderer/src/ai-review.ts keeps one per case) */

export type AiReviewOutcome = { kind: "done" } | { kind: "stopped" } | { kind: "failed"; code: string; message: string };

export interface AiReviewRun {
  id: string;
  caseId: string;
  provider: DraftingProvider;
  phase: "running" | "done";
  /** How many requests the review takes (more than one when the report is split), and how many have ended. */
  requests: number;
  done: number;
  plainJson: boolean;
  /** Null until the review ends with its findings. */
  findings: AiReviewFinding[] | null;
  /** Requests that found nothing because they failed, the first one's code, and the sections they held (not reviewed). */
  failed: number;
  failure: string | null;
  unreviewed: readonly ReportSectionId[];
  error: { code: string; message: string } | null;
  outcome: AiReviewOutcome | null;
  dismissed: ReadonlySet<string>;
  /** Each finding "Fix with the AI" was pressed on, and the id of the request it started. */
  fixes: ReadonlyMap<string, string>;
}

/** One update of the review's request (exported for the tests). */
export function reduceAiReview(run: AiReviewRun, update: GenerationUpdateEvent): AiReviewRun {
  switch (update.type) {
    case "ai-review":
      return { ...run, requests: update.requests, done: update.done, plainJson: run.plainJson || update.phase === "plain-json" };
    case "ai-review-done":
      return { ...run, requests: update.requests, done: update.requests, findings: update.findings, failed: update.failed, failure: update.failure, unreviewed: update.unreviewed };
    case "error":
      return { ...run, error: { code: update.code, message: update.message } };
    case "finished":
      return { ...run, phase: "done", outcome: outcomeOf(run, update.cancelled) };
    default:
      return run;
  }
}

/**
 * How a review ended. Every request failed: the review failed, with the first request's reason, or was stopped when she cancelled on
 * the screen before sending; never "nothing to fix" (the review of PR 5, M2). Some failed: done, and the window names the sections
 * that were not reviewed.
 */
function outcomeOf(run: AiReviewRun, cancelled: boolean): AiReviewOutcome {
  if (cancelled) return { kind: "stopped" };
  if (run.findings === null) return { kind: "failed", code: run.error?.code ?? "incomplete", message: run.error?.message ?? "" };
  if (run.failed > 0 && run.failed >= run.requests) return run.failure === SEND_CANCELLED ? { kind: "stopped" } : { kind: "failed", code: run.failure ?? "incomplete", message: "" };
  return { kind: "done" };
}

/** The code of a request she cancelled on the screen before sending (src/main/send-review.ts). */
const SEND_CANCELLED = "send_cancelled";
