import type { ReportSectionId } from "./report-sections.ts";
import type { FillPart } from "./plan.ts";
import type { DraftingProvider, GenerationUpdateEvent } from "./api.ts";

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
 * How much one review request may carry before the report is split (the coordinator's decision of 6 Dec 2026): the case documents,
 * plus each section's text and its rules, about 40,000 tokens. Past it, the sections go in a few requests, each with the documents,
 * the Plan and the summary.
 */
export const AI_REVIEW_BUDGET = 120_000;
/** How many review requests run at once, as the case map's parts. */
export const AI_REVIEW_CONCURRENCY = 3;

/**
 * The sections in groups that fit the budget, in their order: `base` is what every request carries (the documents), each section's
 * `size` its text and rules. A section larger than the room left still goes, alone. One group when everything fits.
 */
export function reviewGroups<T extends { size: number }>(sections: readonly T[], base: number, budget: number = AI_REVIEW_BUDGET): T[][] {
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
  return groups;
}

/** A finding's place, for sorting and for "the same finding twice": its section or Plan item, then its paragraph or field. */
export function findingKey(finding: Pick<AiReviewFinding, "target">): string {
  const target = finding.target;
  return target.kind === "section" ? "section:" + target.sectionId + ":" + (target.paragraph ?? "*") : "plan:" + target.itemId + ":" + (target.field ?? "*");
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
  /** Requests that found nothing because they failed, and the first one's code. */
  failed: number;
  failure: string | null;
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
      return { ...run, requests: update.requests, done: update.requests, findings: update.findings, failed: update.failed, failure: update.failure };
    case "error":
      return { ...run, error: { code: update.code, message: update.message } };
    case "finished": {
      const outcome: AiReviewOutcome =
        run.findings !== null ? { kind: "done" } : update.cancelled ? { kind: "stopped" } : { kind: "failed", code: run.error?.code ?? "incomplete", message: run.error?.message ?? "" };
      return { ...run, phase: "done", outcome };
    }
    default:
      return run;
  }
}
