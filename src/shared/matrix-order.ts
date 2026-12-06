/*
 * Revisión y copia in ABA Matrix's order (T5): the 22 sections of the ABA Matrix template,
 * each with what the BCBA does there. A report section is copied whole (its own copied mark,
 * T8); the plan's and the behaviors' blocks are copied field by field (src/shared/plan-copy.ts,
 * marks per field, D23); what ABA Matrix has as boxes or template text shows what to tick or
 * that there is nothing to write (the BCBA's answers p3q1, p6q3, p8q7, p8q8, p12q6, p13q10, p14q16).
 * Nothing here is invented: a box is named only when the case supports it.
 *
 * Plain data, no React: tests/matrix-order.test.ts checks it. The screen translates the notes'
 * keys; the box names stay in English, as ABA Matrix writes them.
 */

import { TEMPLATE_SECTIONS, type FunctionName } from "./case-map.ts";
import { FUNCTION_TITLES, type CopyGroup } from "./plan-copy.ts";
import type { ReportSectionId } from "./report-sections.ts";
import type { SourceType } from "./sources.ts";

/** ABA Matrix's Documents Reviewed boxes, in its order (the BCBA's exports). */
export const DOCUMENT_BOXES = ["Medical records", "Diagnostic report", "Psychological evaluation", "IEP", "Caregiver reports", "Prescription", "FAI", "FAST", "MAS", "Vineland-3", "BASC-3"] as const;
export type DocumentBox = (typeof DOCUMENT_BOXES)[number];

/**
 * The box each document type ticks (reading T5-4): the CDE is the diagnostic report, the parent
 * interview the caregiver reports, the FBA questionnaire the FAI. Direct observation, ABLLS-R
 * and other documents have no box.
 */
const BOX_OF: Partial<Record<SourceType, DocumentBox>> = {
  cde: "Diagnostic report",
  iep: "IEP",
  "parent-interview": "Caregiver reports",
  "fba-questionnaire": "FAI",
  "vineland-3": "Vineland-3",
  "basc-3": "BASC-3",
  // The BCBA's answer p2q9: the prescription or physician order has a box of its own. The medication list and a prior ABA assessment have none.
  prescription: "Prescription",
};

/** The score reports the BCBA uploads as an image or PDF in Assessments Conducted (p8q7). */
const SCORE_REPORTS: ReadonlyArray<{ type: SourceType; name: string }> = [
  { type: "vineland-3", name: "Vineland-3" },
  { type: "basc-3", name: "BASC-3" },
];

/** Where in the template each report section of the app goes. */
export const REPORT_SECTION_NUMBER: Readonly<Record<ReportSectionId, number>> = {
  "background-information": 3,
  "medical-necessity": 4,
  "strengths-and-weaknesses": 6,
  "environmental-changes": 7,
  "assessments-conducted": 13,
  "family-caregiver-involvement": 16,
  "generalization-and-maintenance": 17,
  "discharge-and-service-fading-plan": 18,
  "risk-assessment": 19,
  "crisis-plan": 20,
  "summary-and-recommendations": 21,
};

/**
 * A note on what ABA Matrix expects, by kind:
 * - "generated": ABA Matrix fills it (Recipient Information, its tables 8 and 9);
 * - "template": template text or boxes, nothing to write (Diagnosis Code, Intensity Keys, the crisis blocks, Consent and signature);
 * - "tick": boxes to tick, named in `items` (label: whose boxes, a behavior's name);
 * - "untick": boxes the case gives no reason to tick (`items`);
 * - "no-box": the case's documents with no box (`items`);
 * - "upload": a score report to upload (`items`), or "no-upload" when the case has none;
 * - "unknown": what the case cannot tell yet (a behavior with no function).
 */
export type MatrixNoteKey =
  | "recipient"
  | "summaryTable"
  | "intensityKeys"
  | "diagnosis"
  | "documentsTick"
  | "documentsNone"
  | "documentsUntick"
  | "documentsNoBox"
  | "functionsTick"
  | "functionsNone"
  | "scoresUpload"
  | "scoresNone"
  | "crisisBlocks"
  | "consent";

export interface MatrixNote {
  key: MatrixNoteKey;
  kind: "generated" | "template" | "tick" | "untick" | "no-box" | "upload" | "no-upload" | "unknown";
  label?: string;
  items?: string[];
  /** A doubt on the boxes, shown after them as [CHECK: ...]: the map's behaviors not approved, or the function's own check. */
  check?: string;
}

export interface MatrixEntry {
  number: number;
  title: string;
  /** The app's report section copied here, whole. */
  section: ReportSectionId | null;
  /** Field groups copied here (plan-copy.ts), in order. */
  groups: CopyGroup[];
  notes: MatrixNote[];
}

export interface MatrixInput {
  groups: readonly CopyGroup[];
  /** The case's documents (not removed). */
  sources: ReadonlyArray<{ type: SourceType; removedAt: string | null }>;
  /** The map's behaviors: their names, functions (primary and secondary) and the tools behind them. */
  behaviors: ReadonlyArray<{
    id: string;
    name: { value: string } | null;
    function: { primary: readonly string[]; secondary: readonly string[]; check?: string | null; evidence?: ReadonlyArray<{ tool: string; result?: { value: string } | null }> };
  }>;
  /** Whether the case map's behaviors part is approved: when false, every function line carries a [CHECK] (never ticked silently). Absent reads as approved. */
  behaviorsApproved?: boolean;
}

/** The 22 sections, each with what is copied, ticked or left to ABA Matrix there. */
export function matrixOrder(input: MatrixInput): MatrixEntry[] {
  const active = input.sources.filter((source) => source.removedAt === null);
  const types = new Set(active.map((source) => source.type));
  const tools = new Set(input.behaviors.flatMap((behavior) => (behavior.function.evidence ?? []).filter((item) => item.result?.value.trim()).map((item) => item.tool)));
  const sectionAt = new Map(Object.entries(REPORT_SECTION_NUMBER).map(([id, number]) => [number, id as ReportSectionId]));

  return TEMPLATE_SECTIONS.map((title, index) => {
    const number = index + 1;
    const notes: MatrixNote[] = [];
    if (number === 1) notes.push({ key: "recipient", kind: "generated" });
    if (number === 2) {
      // Documents Reviewed (p3q1): the boxes the case's documents support; FAST and MAS when a behavior's function rests on them.
      const ticked = new Set<DocumentBox>();
      for (const type of types) {
        const box = BOX_OF[type];
        if (box) ticked.add(box);
      }
      if (tools.has("fast")) ticked.add("FAST");
      if (tools.has("mas")) ticked.add("MAS");
      const tick = DOCUMENT_BOXES.filter((box) => ticked.has(box));
      notes.push(tick.length > 0 ? { key: "documentsTick", kind: "tick", items: tick } : { key: "documentsNone", kind: "unknown" });
      const untick = DOCUMENT_BOXES.filter((box) => !ticked.has(box));
      if (untick.length > 0) notes.push({ key: "documentsUntick", kind: "untick", items: untick });
      const noBox = [...new Set(active.filter((source) => !BOX_OF[source.type]).map((source) => source.type))];
      if (noBox.length > 0) notes.push({ key: "documentsNoBox", kind: "no-box", items: noBox });
    }
    if (number === 5) notes.push({ key: "diagnosis", kind: "template" });
    if (number === 8) notes.push({ key: "summaryTable", kind: "generated" }, { key: "intensityKeys", kind: "template" });
    if (number === 9) notes.push({ key: "summaryTable", kind: "generated" });
    if (number === 13) {
      // The function matrix (p8q8): per behavior, the boxes of its functions as the map holds them.
      for (const behavior of input.behaviors) {
        const name = behavior.name?.value.trim() || behavior.id;
        const functions = [...behavior.function.primary, ...behavior.function.secondary].filter((fn, at, all) => all.indexOf(fn) === at);
        const titles = functions.map((fn) => FUNCTION_TITLES[fn as FunctionName] ?? fn);
        const checks = [input.behaviorsApproved === false ? "the behaviors are not approved in the case map yet" : null, behavior.function.check?.trim() || null].filter((text): text is string => text !== null);
        const check = checks.length > 0 ? { check: checks.join("; ") } : {};
        notes.push(titles.length > 0 ? { key: "functionsTick", kind: "tick", label: name, items: titles, ...check } : { key: "functionsNone", kind: "unknown", label: name, ...check });
      }
      // The score reports (p8q7): uploaded, never typed.
      const present = SCORE_REPORTS.filter((report) => types.has(report.type)).map((report) => report.name);
      const absent = SCORE_REPORTS.filter((report) => !types.has(report.type)).map((report) => report.name);
      if (present.length > 0) notes.push({ key: "scoresUpload", kind: "upload", items: present });
      if (absent.length > 0) notes.push({ key: "scoresNone", kind: "no-upload", items: absent });
    }
    if (number === 20) notes.push({ key: "crisisBlocks", kind: "template" });
    if (number === 22) notes.push({ key: "consent", kind: "template" });
    return { number, title, section: sectionAt.get(number) ?? null, groups: input.groups.filter((group) => group.section === number), notes };
  });
}

/** The fields: how many, how many copied as they are now, their [MISSING]/[CHECK] markers and their [REVIEW] marks. */
export function fieldTotals(groups: readonly CopyGroup[], isCopied: (field: CopyGroup["fields"][number]) => boolean): { fields: number; copied: number; markers: number; reviews: number } {
  const fields = groups.flatMap((group) => group.fields);
  return { fields: fields.length, copied: fields.filter(isCopied).length, markers: fields.reduce((sum, item) => sum + item.markers, 0), reviews: fields.reduce((sum, item) => sum + item.reviews, 0) };
}

