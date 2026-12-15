import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ExportPdfResult, ExportPreviewResult, Language } from "../shared/api.ts";
import { assessmentExport, EXPORT_FOLDER, exportSummary, type AssessmentExport } from "../shared/assessment-export.ts";
import type { MatrixInput } from "../shared/matrix-order.ts";
import { caseCopyGroups, planItemNames } from "../shared/plan-copy.ts";
import { planMapInputOf } from "../shared/plan.ts";
import { versionToCopy } from "../shared/sections.ts";
import type { SourceType } from "../shared/sources.ts";
import { assessmentHtml, headerFooter } from "./assessment-html.ts";
import { copyPdfIntoFolder, writeNewFile } from "./case-pdfs.ts";
import { caseFolderName } from "./case-folder-name.ts";
import type { CaseData } from "./case-file.ts";
import { caseMapView, planView } from "./case-map.ts";
import { sectionSummaries, versionText } from "./case-sections.ts";
import { FolderPdfNameSchema } from "./case-sources.ts";
import type { CaseReader } from "./cases.ts";

/*
 * Export of the whole assessment to a PDF (owner's decisions of 2026-12-15). Nothing here imports Electron: the PDF
 * is made by a function the app gives (src/main/pdf-render.ts, printToPDF in a hidden window), so it is unit-tested.
 *
 * - What goes in it is the case as the BCBA sees it in the app (src/shared/assessment-export.ts). Nothing is sent
 *   anywhere: no AI provider, no network.
 * - It is saved in the case's folder, in EXPORT_FOLDER (made when missing; never a link), named
 *   "<case label> - Assessment - <date>.pdf" with the case folders' naming rules (case-folder-name.ts), " 2", " 3"
 *   when the name is taken, and an exclusive create, so nothing is ever overwritten (copyPdfIntoFolder).
 * - The interface gives a case id and a choice, never a path: the path is made here from the case's folder.
 * - Exported PDFs never become sources: the case's scans and adds leave EXPORT_FOLDER out (src/main/cases.ts).
 */

export interface AssessmentExportOptions {
  cases: CaseReader;
  /** The HBI intro the BCBA confirmed (instructions.json), or null: the copy's draft is used, marked. */
  hbiIntro: () => Promise<string | null>;
  language: () => Promise<Language>;
  /** Makes the PDF from the page's HTML, with its header and footer. */
  render: (html: string, templates: { headerTemplate: string; footerTemplate: string }) => Promise<Uint8Array>;
  /** @font-face rules with the app's fonts inline. */
  fontFaces?: () => string;
  now?: () => Date;
  /** Creates a new file (never replacing one); tests pass a failing one. */
  writeFile?: (file: string, bytes: Uint8Array) => Promise<void>;
  log?: (message: string) => void;
}

const ExportOptionsSchema = z.strictObject({ marks: z.boolean() });

/** The export of a case as it is saved now. */
export function caseExport(data: CaseData, hbiIntro: string | null): AssessmentExport {
  const plan = planView(data);
  const map = caseMapView(data);
  const behaviors = planMapInputOf(map).behaviors;
  return assessmentExport({
    sections: sectionSummaries(data).map((summary) => {
      const version = versionToCopy(summary);
      return { summary, text: version === null ? null : versionText(data, summary.id, version) };
    }),
    groups: caseCopyGroups(plan, map, hbiIntro),
    names: planItemNames(plan, behaviors),
    // A type a newer app wrote matches no box: it is listed by its name.
    sources: data.sources.map((source) => ({ type: source.type as SourceType, removedAt: source.removedAt ?? null })),
    behaviors: map.parts.behaviors.items as unknown as MatrixInput["behaviors"],
    behaviorsApproved: map.parts.behaviors.status === "approved",
  });
}

/** A date as YYYY-MM-DD, on this computer's calendar. */
export function localDate(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** The PDF's name before the folder's rules: the case's label made safe as a case folder's, "Assessment" and the date. */
export function exportFileName(label: string, date: string): string {
  return `${caseFolderName(label)} - Assessment - ${date}.pdf`;
}

/** What the interface is told when a save fails: a full disk, a folder it may not write in, or anything else. */
export function exportProblem(error: unknown): "disk-full" | "not-allowed" | "failed" {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return "disk-full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "not-allowed";
  return "failed";
}

/** The case folder's export folder, made when missing. A link or a file by that name is refused: nothing is written through it. */
export async function exportFolder(caseFolder: string): Promise<string> {
  const folder = path.join(caseFolder, EXPORT_FOLDER);
  await mkdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Object.assign(new Error("The export folder is not a folder."), { code: "ENOTDIR" });
  return folder;
}

export class AssessmentExportService {
  private readonly options: AssessmentExportOptions;

  constructor(options: AssessmentExportOptions) {
    this.options = options;
  }

  private async read(caseId: unknown): Promise<{ data: CaseData; folder: string } | null> {
    const result = await this.options.cases.changeCase(caseId, () => ({ save: null, value: null }));
    return result.kind === "unchanged" || result.kind === "saved" ? { data: result.data, folder: result.folder } : null;
  }

  /** The panel's summary: each section's state, and the marks left. */
  async preview(caseId: unknown): Promise<ExportPreviewResult> {
    const read = await this.read(caseId);
    if (!read) return { outcome: "case-unavailable" };
    return { outcome: "read", summary: exportSummary(caseExport(read.data, await this.options.hbiIntro())) };
  }

  /** Makes the PDF and saves it in the case's export folder. */
  async export(caseId: unknown, options: unknown): Promise<ExportPdfResult> {
    const parsed = ExportOptionsSchema.safeParse(options);
    if (!parsed.success) throw new Error("Refused: not the export's options.");
    const read = await this.read(caseId);
    if (!read) return { outcome: "case-unavailable" };
    const { data, folder } = read;
    const date = localDate((this.options.now ?? (() => new Date()))());
    const language = await this.options.language();
    const doc = caseExport(data, await this.options.hbiIntro());
    const html = assessmentHtml(doc, { marks: parsed.data.marks, language, label: data.label, date, fontFaces: this.options.fontFaces?.() ?? "" });
    let bytes: Uint8Array;
    try {
      bytes = await this.options.render(html, headerFooter({ language, label: data.label, date }));
    } catch (error) {
      this.options.log?.(`The PDF could not be made (${(error as Error).message}).`);
      return { outcome: "failed", problem: "failed" };
    }
    try {
      const target = await exportFolder(folder);
      const fileName = await copyPdfIntoFolder(target, exportFileName(data.label, date), bytes, this.options.writeFile ?? writeNewFile);
      return { outcome: "saved", fileName };
    } catch (error) {
      this.options.log?.(`The PDF could not be saved (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}).`);
      return { outcome: "failed", problem: exportProblem(error) };
    }
  }

  /** An exported PDF's path, to show it in Finder or Explorer: only a plain file of that name in the case's export folder. */
  async exportedFile(caseId: unknown, fileName: unknown): Promise<string | null> {
    const name = FolderPdfNameSchema.safeParse(fileName);
    if (!name.success || !/\.pdf$/iu.test(name.data)) throw new Error("Refused: not an exported PDF's name.");
    const read = await this.read(caseId);
    if (!read) return null;
    const folder = path.join(read.folder, EXPORT_FOLDER);
    const file = path.join(folder, name.data);
    if (path.dirname(file) !== folder) return null;
    try {
      const [dir, info] = await Promise.all([lstat(folder), lstat(file)]);
      return dir.isDirectory() && info.isFile() ? file : null;
    } catch {
      return null;
    }
  }
}
