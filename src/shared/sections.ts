import type { ReportSectionId } from "./report-sections.ts";
import type { SectionShape } from "./section-text.ts";

/*
 * A case's report sections as the interface sees them: each section's state, its
 * versions, and the requests the interface may make. Plain data only, shared by the main
 * process (which keeps them in the case's data file) and the interface.
 */

/**
 * - "not-started": nothing yet.
 * - "hers": the text she wrote herself (pasted from ABA Matrix, or typed) is the current one.
 * - "drafted": the current version was written by the AI.
 * - "approved": the BCBA approved a version; it is what the BCBA copies to ABA Matrix.
 */
export type SectionState = "not-started" | "hers" | "drafted" | "approved";

/**
 * How a version came to be:
 * - "hers": the BCBA's own text, pasted or typed ("I already wrote it");
 * - "draft": written by the AI from the sources;
 * - "change": the AI rewrote the whole text as the BCBA asked;
 * - "paragraph": the AI rewrote one paragraph as the BCBA asked;
 * - "improve": the AI improved the BCBA's own text;
 * - "complete": the AI completed the text, every paragraph of the BCBA's kept word for word (item 157, PR 4);
 * - "edited": the BCBA edited a version by hand.
 */
export type VersionKind = "hers" | "draft" | "change" | "paragraph" | "improve" | "complete" | "edited";

export const AI_VERSION_KINDS: readonly VersionKind[] = ["draft", "change", "paragraph", "improve", "complete"];

export interface SectionVersion {
  /** 1, 2, 3...: the version's number within the section, never reused. */
  number: number;
  kind: VersionKind;
  createdAt: string;
  /** The BCBA's request, in the BCBA's own words, for "change" and "paragraph". */
  request: string | null;
  /** The paragraph the BCBA marked (0-based), for "paragraph". */
  paragraphIndex: number | null;
  /** The version it was made from. */
  basedOn: number | null;
  /** Who wrote an AI version: the model that actually answered, and its provider. */
  model: string | null;
  provider: "anthropic" | "openai" | "mock" | null;
  /** What it cost in USD, when the price is known (null with ChatGPT sign-in, which spends the plan). */
  costUsd: number | null;
  /** For an AI version: whether the client's details were hidden before it was asked for (T9: every request since PR 4); null for the BCBA's. */
  deidentified: boolean | null;
  /** The sources it was written from: their ids, and their titles as the model saw them. */
  sourcesUsed: Array<{ id: string; title: string }>;
  /** For an AI version: whether it contradicts the BCBA's sections, checked by the AI right after it was written. */
  consistency: ConsistencyResult | null;
  /**
   * For an AI version of a section that names accepted plan items: the plan parts whose accepted items changed since it was
   * drafted ("strategies", "programs", ...; D27). Empty when none did; null for the BCBA's versions and the other sections.
   */
  planChanged: string[] | null;
  /** What that check cost, when known. */
  checkCostUsd: number | null;
  text: string;
  /** Every paragraph is the BCBA's own words (item 157): a "Correct" then changes her text as she asks, so its box says so. */
  allHers?: boolean;
}

/**
 * The consistency check of an AI version against the BCBA's sections (the BCBA's or approved):
 * - "none": no contradiction found;
 * - "found": `items` lists each one, in English, as the model wrote it;
 * - "nothing-to-compare": the BCBA has no other section written or approved yet (no AI call made);
 * - "failed": the check could not run (the version itself is saved).
 */
export interface ConsistencyResult {
  status: "none" | "found" | "nothing-to-compare" | "failed";
  items: string[];
  /** The BCBA's sections changed since the check (another version approved or written): it may no longer hold. */
  stale: boolean;
  /** Why a check that failed sent nothing, when it failed closed ("raw_input", "deidentify_failed", "pdf_not_read"; T9, PR 4). */
  failure?: string;
}

export interface SectionSummary {
  id: ReportSectionId;
  state: SectionState;
  /** The version shown, or null when there is none. */
  currentVersion: number | null;
  /** The version the BCBA approved, or null. */
  approvedVersion: number | null;
  versionCount: number;
  /** What the AI cost for this section so far, in USD (versions and checks whose price is known; ChatGPT sign-in adds nothing). */
  costUsd: number;
  /** The version the BCBA copied for ABA Matrix last, or null when the BCBA never copied the section (owner's decision T8). */
  copiedVersion: number | null;
  /** Whether what the BCBA copied last is what the BCBA would copy now (isCopied): "Copiada". */
  copied: boolean;
  /** The [REVIEW] marks in the version the BCBA would copy (versionToCopy): text the AI wrote for the BCBA to review (item 157). Absent reads as 0. */
  reviews?: number;
}

export interface SectionDetail extends SectionSummary {
  /** Oldest first. */
  versions: SectionVersion[];
  /** The BCBA's standing instructions for this section, for all the BCBA's cases. */
  instructions: string;
  /** What the section's rules ask of its shape, for the structure check. */
  shape: SectionShape;
  /**
   * The case's save time (updatedAt) this snapshot was read at. Every save of the case
   * makes it later, so of two snapshots the later revision is the newer one: an answer
   * that comes back late never replaces a newer one on screen.
   */
  revision: string;
}

/** Whether a snapshot of the section is older than the one shown (an answer that came back late). */
export function isOlderRevision(next: string, shown: string): boolean {
  const [a, b] = [Date.parse(next), Date.parse(shown)];
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}

/** What the BCBA asks the AI from the section's screen. */
export type SectionRequestInput =
  | { kind: "draft" }
  | { kind: "change"; fromVersion: number; request: string }
  | { kind: "paragraph"; fromVersion: number; paragraphIndex: number; request: string }
  | { kind: "improve"; fromVersion: number }
  /** "Complete it with the AI" (item 157, PR 4): adds what the section's rules ask for that is missing; her paragraphs stay word for word. */
  | { kind: "complete"; fromVersion: number };

/**
 * The version of a section the BCBA copies to ABA Matrix (Revisión y copia, owner's decision
 * T8): the one the BCBA approved, or else the one shown. Null when the section has none.
 */
export function versionToCopy(summary: Pick<SectionSummary, "approvedVersion" | "currentVersion">): number | null {
  return summary.approvedVersion ?? summary.currentVersion;
}

/**
 * "Copiada": the version the BCBA copied last is the one the BCBA would copy now. A newer version,
 * or another one approved, after the copy makes the section not copied again: what is in
 * ABA Matrix is no longer what the app holds.
 */
export function isCopied(summary: Pick<SectionSummary, "approvedVersion" | "currentVersion" | "copiedVersion">): boolean {
  return summary.copiedVersion !== null && summary.copiedVersion === versionToCopy(summary);
}

/** A section the BCBA can copy as it is: the BCBA's, or approved (the sidebar's "ready"). */
export function isReady(summary: Pick<SectionSummary, "state"> | undefined): boolean {
  return summary?.state === "hers" || summary?.state === "approved";
}

/** A section's state, from its versions and what the BCBA approved. */
export function sectionState(versions: ReadonlyArray<Pick<SectionVersion, "number" | "kind">>, currentVersion: number | null, approvedVersion: number | null): SectionState {
  if (versions.length === 0) return "not-started";
  if (approvedVersion !== null) return "approved";
  const current = versions.find((version) => version.number === currentVersion) ?? versions.at(-1);
  return current?.kind === "hers" || current?.kind === "edited" ? "hers" : "drafted";
}
