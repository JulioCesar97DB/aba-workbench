/*
 * Export of the whole assessment to a PDF (owner's decisions of 2026-12-15): what goes in it, in ABA Matrix's
 * order (matrix-order.ts), and the marks it holds. Plain data, no Electron and no React: the main process builds
 * the PDF from it (src/main/assessment-export.ts) and the panel shows its summary, so both count the same marks.
 *
 * - The 22 sections, each with its number and ABA Matrix title: a report section's text (the version the BCBA
 *   would copy, the app's item ids resolved to names), the plan's and the behaviors' fields (plan-copy.ts, as the
 *   copy view shows them), and the notes on what to tick or what ABA Matrix fills. A section with nothing written
 *   yet stays, marked "not written".
 * - Marks: [REVIEW], [MISSING] and [CHECK] stay, highlighted, unless the BCBA turns them off; then they all go
 *   (withoutExportMarks), so nothing that looks like a code is left.
 * - Exported PDFs live in the case folder's EXPORT_FOLDER and never become sources (isExportedPath).
 */

import { resolveItemIds, withoutCopyNotes } from "./copy-text.ts";
import { matrixOrder, type MatrixInput, type MatrixNote } from "./matrix-order.ts";
import type { CopyGroup } from "./plan-copy.ts";
import type { ReportSectionId } from "./report-sections.ts";
import { markerSpans } from "./section-text.ts";
import { versionToCopy, type SectionSummary } from "./sections.ts";

/** The subfolder of a case's folder the PDFs are saved in. */
export const EXPORT_FOLDER = "Exportaciones";

/** How names compare on macOS's and Windows's usual file systems: case and Unicode form ignored. */
const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

/** Whether a name is the export folder's. */
export function isExportFolderName(name: string): boolean {
  return nameKey(name.trim()) === nameKey(EXPORT_FOLDER);
}

/** Whether a path relative to a case's folder ("Exportaciones/x.pdf", "exportaciones\\x.pdf") is the export folder or inside it. */
export function isExportedPath(relative: string): boolean {
  return relative.split(/[/\\]/u).some(isExportFolderName);
}

/** A section's state in the export: a report section is approved, written or not written; a section of notes only is template text. */
export type ExportStatus = "approved" | "written" | "not-written" | "template";

export interface ExportMarks {
  review: number;
  missing: number;
  check: number;
}

export interface ExportEntry {
  number: number;
  /** ABA Matrix's title, in English. */
  title: string;
  status: ExportStatus;
  section: ReportSectionId | null;
  /** The report section's text, its item ids resolved; null when it has none. */
  text: string | null;
  groups: CopyGroup[];
  notes: MatrixNote[];
}

export interface AssessmentExport {
  entries: ExportEntry[];
  marks: ExportMarks;
}

/** What the panel shows before saving: each section's state, and the marks left. */
export interface ExportSummary {
  entries: Array<{ number: number; title: string; status: ExportStatus }>;
  marks: ExportMarks;
}

export interface ExportInput extends Omit<MatrixInput, "groups"> {
  /** The report's sections, each with the text of the version the BCBA would copy. */
  sections: ReadonlyArray<{ summary: SectionSummary; text: string | null }>;
  /** The plan's copy groups (caseCopyGroups). */
  groups: readonly CopyGroup[];
  /** The names the app's item ids stand for (planItemNames). */
  names: ReadonlyMap<string, string>;
}

/** The sections copied field by field: with no field yet they are "not written". */
const FIELD_SECTIONS = new Set([10, 11, 12, 14, 15]);

/** The whole assessment, in ABA Matrix's order, with the marks it holds. */
export function assessmentExport(input: ExportInput): AssessmentExport {
  const byId = new Map(input.sections.map((row) => [row.summary.id, row]));
  const entries = matrixOrder({ ...input, groups: input.groups }).map((entry): ExportEntry => {
    const row = entry.section ? byId.get(entry.section) : undefined;
    const raw = row && row.summary.state !== "not-started" && versionToCopy(row.summary) !== null ? (row.text ?? "") : "";
    const text = raw.trim() === "" ? null : resolveItemIds(raw, input.names);
    let status: ExportStatus;
    if (entry.section) status = text === null ? (entry.groups.length > 0 ? "written" : "not-written") : row?.summary.state === "approved" ? "approved" : "written";
    else if (entry.groups.length > 0) status = "written";
    else status = FIELD_SECTIONS.has(entry.number) ? "not-written" : "template";
    return { number: entry.number, title: entry.title, status, section: entry.section, text, groups: entry.groups, notes: entry.notes };
  });
  return { entries, marks: countMarks(entries) };
}

/** Every text of an entry the PDF shows, marks and all. */
export function entryTexts(entry: ExportEntry): string[] {
  return [
    ...(entry.text === null ? [] : [entry.text]),
    ...entry.groups.flatMap((group) => [...group.fields.map((field) => field.text), ...group.values.map((item) => item.value)]),
    ...entry.notes.flatMap((note) => (note.check ? [`[CHECK: ${note.check}]`] : [])),
  ];
}

/** How many marks of each kind the export holds. */
export function countMarks(entries: readonly ExportEntry[]): ExportMarks {
  const marks: ExportMarks = { review: 0, missing: 0, check: 0 };
  for (const text of entries.flatMap(entryTexts)) for (const span of markerSpans(text)) marks[span.kind]++;
  return marks;
}

export function exportSummary(doc: AssessmentExport): ExportSummary {
  return { entries: doc.entries.map(({ number, title, status }) => ({ number, title, status })), marks: doc.marks };
}

/** A [MISSING: ...] marker, with the spaces before it; its note may hold one level of brackets ("[MISSING: a [b]]"), so nothing of it is left. */
const MISSING = /[ \t]*\[[ \t]*MISSING\s*:[^[\]]*(?:\[[^[\]]*\][^[\]]*)*\]/giu;

/**
 * The text as the clean PDF shows it: no [REVIEW] mark and no [CHECK] note (as a copy, copy-text.ts), and each
 * [MISSING: ...] a blank to fill in (" ______"), so a sentence never reads as complete when it is not. What is left is tidied: doubled spaces, a space before punctuation, empty brackets, and
 * a line left with nothing but a label's colon.
 */
export function withoutExportMarks(text: string): string {
  return withoutCopyNotes(text)
    .replace(MISSING, " ______")
    .split("\n")
    .map((line) => line.replace(/(\S)[ \t]{2,}/gu, "$1 ").replace(/[ \t]+([.,;:!?)])/gu, "$1").replace(/\(\s*\)/gu, "").replace(/^[ \t]*[.,;:]+[ \t]*$/u, "").trimEnd())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
