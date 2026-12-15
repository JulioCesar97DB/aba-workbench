/*
 * The print-ready HTML of the whole assessment (owner's decisions of 2026-12-15), rendered to a PDF by Electron's
 * printToPDF in a hidden window (src/main/pdf-render.ts). Pure: no Electron, no disk, so it is unit-tested.
 *
 * Letter pages: a first page with the case, the export date, the 22 sections and their states, and, when the marks
 * are shown, how many of each are left; then each section from its number and ABA Matrix title. The texts are the
 * case's as the BCBA sees them in the app; with the marks on, each [REVIEW], [MISSING] and [CHECK] is highlighted,
 * with them off none is left (withoutExportMarks). Nothing is loaded from anywhere: the fonts come inline, and the
 * page's content security policy allows nothing else.
 *
 * The app's own words come from the screen's strings (src/renderer/src/i18n), in the screen language; the
 * assessment itself, its titles and ABA Matrix's box names stay in English.
 */

import type { Language } from "../shared/api.ts";
import { withoutExportMarks, type AssessmentExport, type ExportEntry, type ExportMarks, type ExportStatus } from "../shared/assessment-export.ts";
import type { MatrixNote } from "../shared/matrix-order.ts";
import { markerSpans, splitParagraphs } from "../shared/section-text.ts";
import { SOURCE_TYPE_NAMES, type SourceType } from "../shared/sources.ts";
import { en } from "../renderer/src/i18n/en.ts";
import { es } from "../renderer/src/i18n/es.ts";

type Messages = typeof en;

const MESSAGES: Record<Language, Messages> = { en, es };

/** A string of the screen's, by its path ("exportPdf.pdf.title"), with {{name}} filled in and _one/_other chosen by count. */
export function say(language: Language, key: string, values: Record<string, string | number> = {}): string {
  const find = (path: string) => path.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), MESSAGES[language]);
  const plural = typeof values.count === "number" ? find(`${key}_${values.count === 1 ? "one" : "other"}`) : undefined;
  const text = plural ?? find(key);
  if (typeof text !== "string") throw new Error(`No string ${key}.`);
  return text.replace(/\{\{\s*(\w+)\s*\}\}/gu, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

export function escapeHtml(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

export interface AssessmentHtmlOptions {
  /** Whether the marks are shown, highlighted (the default), or removed. */
  marks: boolean;
  language: Language;
  /** The case's label, as the BCBA named it. */
  label: string;
  /** The export's date, YYYY-MM-DD. */
  date: string;
  /** @font-face rules with the fonts inline (data: URLs); empty where there are none (the tests). */
  fontFaces?: string;
}

/** A text with its marks highlighted, or taken out. */
export function markedHtml(text: string, marks: boolean): string {
  if (!marks) return escapeHtml(withoutExportMarks(text));
  let out = "";
  let at = 0;
  for (const span of markerSpans(text)) {
    // A [REVIEW] span takes the spaces before it: they stay plain.
    const start = span.kind === "review" ? Math.max(span.start, text.indexOf("[", span.start)) : span.start;
    out += escapeHtml(text.slice(at, start)) + `<mark class="m-${span.kind}">${escapeHtml(text.slice(start, span.end))}</mark>`;
    at = span.end;
  }
  return out + escapeHtml(text.slice(at));
}

function paragraphs(text: string, marks: boolean): string {
  return splitParagraphs(text)
    .map((paragraph) => markedHtml(paragraph, marks))
    .filter((html) => html.trim() !== "")
    .map((html) => `<p>${html}</p>`)
    .join("");
}

const STATUS_CLASS: Record<ExportStatus, string> = { approved: "s-approved", written: "s-written", "not-written": "s-missing", template: "s-template" };

function statusBadge(language: Language, status: ExportStatus): string {
  return `<span class="badge ${STATUS_CLASS[status]}">${escapeHtml(say(language, `exportPdf.status.${status}`))}</span>`;
}

/** A note's sentence, as Revisión y copia says it; box and behavior names in English. */
export function noteText(language: Language, note: MatrixNote): string {
  const items = (note.items ?? []).map((item) => (note.kind === "no-box" ? (item === "other" ? say(language, "sources.typeOther") : (SOURCE_TYPE_NAMES[item as Exclude<SourceType, "other">] ?? item)) : item));
  return say(language, `review.matrix.${note.key}`, { items: items.join(", "), label: note.label ?? "" });
}

const placeholder = (text: string) => `<p class="placeholder">${escapeHtml(text)}</p>`;

function entryHtml(entry: ExportEntry, options: AssessmentHtmlOptions): string {
  const { language, marks } = options;
  const parts: string[] = [];
  if (entry.text !== null) parts.push(`<div class="text" lang="en">${paragraphs(entry.text, marks)}</div>`);
  else if (entry.section !== null && entry.groups.length === 0) parts.push(placeholder(say(language, "exportPdf.pdf.notWritten")));
  if (entry.status === "not-written" && entry.section === null) {
    parts.push(placeholder(`${say(language, "exportPdf.pdf.notWritten")} ${say(language, entry.number === 10 ? "exportPdf.pdf.noBehaviors" : "exportPdf.pdf.noFields")}`));
  }
  for (const group of entry.groups) {
    const rows = [...group.fields.map((field) => ({ label: field.label, text: field.text })), ...group.values.map((item) => ({ label: item.label, text: item.value }))];
    const fields = rows
      .map((row) => {
        const html = markedHtml(row.text, marks);
        return `<div class="field"><div class="field-label">${escapeHtml(row.label)}</div><div class="field-text">${html.trim() === "" ? "—" : html}</div></div>`;
      })
      .join("");
    parts.push(`<div class="group" lang="en"><h3>${escapeHtml(group.label)}</h3>${fields}</div>`);
  }
  if (entry.notes.length > 0) {
    const items = entry.notes
      .map((note) => {
        const check = note.check && marks ? ` <mark class="m-check" lang="en">[CHECK: ${escapeHtml(note.check)}]</mark>` : "";
        return `<li>${escapeHtml(noteText(language, note))}${check}</li>`;
      })
      .join("");
    parts.push(`<aside class="notes"><p class="notes-title">${escapeHtml(say(language, "exportPdf.pdf.inAbaMatrix"))}</p><ul>${items}</ul></aside>`);
  }
  return `<section class="entry" data-number="${entry.number}"><h2><span class="num">${entry.number}</span> <span lang="en">${escapeHtml(entry.title)}</span></h2>${parts.join("")}</section>`;
}

function marksHtml(language: Language, marks: ExportMarks): string {
  const heading = `<h2 class="small">${escapeHtml(say(language, "exportPdf.marksHeading"))}</h2>`;
  if (marks.review + marks.missing + marks.check === 0) return `<div class="marks">${heading}<p>${escapeHtml(say(language, "exportPdf.marksNone"))}</p></div>`;
  const rows = (["review", "missing", "check"] as const)
    .map((kind) => `<li><mark class="m-${kind}">${escapeHtml(say(language, `exportPdf.${kind}`, { count: marks[kind] }))}</mark> ${escapeHtml(say(language, `exportPdf.${kind}Hint`))}</li>`)
    .join("");
  return `<div class="marks">${heading}<p>${escapeHtml(say(language, "exportPdf.pdf.marksIntro"))}</p><ul>${rows}</ul></div>`;
}

const CSS = `
@page { size: Letter; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 10.5pt; line-height: 1.5; color: #16202a; }
p { margin: 0 0 7pt; }
.cover { break-after: page; }
.cover .eyebrow { font-size: 8.5pt; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: #9a4a05; margin: 0 0 4pt; }
.cover h1 { font-size: 22pt; line-height: 1.2; font-weight: 600; margin: 0 0 4pt; }
.cover .date { color: #46535f; margin-bottom: 16pt; }
.contents { list-style: none; margin: 4pt 0 12pt; padding: 0; columns: 2; column-gap: 18pt; font-size: 9pt; line-height: 1.3; }
.contents li { display: flex; align-items: baseline; gap: 5pt; padding: 3pt 0; border-bottom: 1px solid #e3e8ed; break-inside: avoid; }
.contents .n { flex: none; width: 14pt; text-align: right; font-family: "IBM Plex Mono", ui-monospace, monospace; color: #46535f; }
.contents .t { flex: 1; min-width: 0; }
.contents .s { flex: none; }
h2.small { font-size: 11pt; margin: 0 0 6pt; border: 0; padding: 0; }
.badge { display: inline-block; font-size: 7.5pt; font-weight: 600; padding: 1pt 5pt; border-radius: 3pt; }
.s-approved { background: #dff2e5; color: #1f5f35; }
.s-written { background: #e6ecf2; color: #2d3b48; }
.s-missing { background: #fff; color: #46535f; border: 1px dashed #7a8794; }
.s-template { background: #f3f5f7; color: #46535f; }
.marks { border: 1px solid #cfd6dd; border-radius: 6pt; padding: 10pt 12pt; margin-bottom: 12pt; break-inside: avoid; }
.marks ul { list-style: none; padding: 0; margin: 0; }
.marks li { margin: 3pt 0; }
.made { color: #46535f; font-size: 8.5pt; margin-top: 10pt; }
mark { border-radius: 2pt; padding: 0 2pt; font-weight: 500; }
mark.m-review { background: #ffe3b3; color: #5c3200; }
mark.m-missing { background: #fbd9d5; color: #8f1d16; }
mark.m-check { background: #fff1b8; color: #5a4300; }
.entry { margin: 0 0 16pt; }
.entry h2 { font-size: 13.5pt; font-weight: 600; margin: 0 0 7pt; padding-bottom: 3pt; border-bottom: 1.5px solid #16202a; break-after: avoid; }
.entry h2 .num { font-family: "IBM Plex Mono", ui-monospace, monospace; font-weight: 500; color: #9a4a05; margin-right: 4pt; }
.text p { white-space: pre-line; }
.group { margin: 8pt 0 10pt; padding-left: 9pt; border-left: 2px solid #cfd6dd; }
.group h3 { font-size: 11pt; font-weight: 600; margin: 0 0 4pt; break-after: avoid; }
.field { margin: 0 0 5pt; break-inside: avoid; }
.field-label { font-size: 7.5pt; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #46535f; }
.field-text { white-space: pre-line; }
.placeholder { border: 1px dashed #7a8794; border-radius: 4pt; padding: 5pt 9pt; color: #46535f; font-style: italic; }
.notes { background: #f3f5f7; border-radius: 4pt; padding: 6pt 10pt; margin: 6pt 0; font-size: 9.5pt; break-inside: avoid; }
.notes-title { font-size: 7.5pt; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #46535f; margin: 0 0 2pt; }
.notes ul { margin: 0; padding-left: 14pt; }
`;

/** The whole document: first page, then the 22 sections. */
export function assessmentHtml(doc: AssessmentExport, options: AssessmentHtmlOptions): string {
  const { language } = options;
  const contents = doc.entries
    .map((entry) => `<li><span class="n">${entry.number}</span><span class="t" lang="en">${escapeHtml(entry.title)}</span><span class="s">${statusBadge(language, entry.status)}</span></li>`)
    .join("");
  const title = `${options.label} - ${say(language, "exportPdf.pdf.title")}`;
  return [
    "<!doctype html>",
    `<html lang="${language}"><head><meta charset="utf-8">`,
    // Nothing from anywhere: inline styles and inline fonts only.
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">`,
    `<title>${escapeHtml(title)}</title><style>${options.fontFaces ?? ""}${CSS}</style></head><body>`,
    `<div class="cover"><p class="eyebrow">${escapeHtml(say(language, "exportPdf.pdf.title"))}</p><h1>${escapeHtml(options.label)}</h1>`,
    `<p class="date">${escapeHtml(say(language, "exportPdf.pdf.exported", { date: options.date }))}</p>`,
    options.marks ? marksHtml(language, doc.marks) : "",
    `<h2 class="small">${escapeHtml(say(language, "exportPdf.pdf.contents"))}</h2><ol class="contents">${contents}</ol>`,
    `<p class="made">${escapeHtml(say(language, "exportPdf.pdf.madeHere"))}</p></div>`,
    doc.entries.map((entry) => entryHtml(entry, options)).join(""),
    "</body></html>",
  ].join("");
}

/** printToPDF's header (the case and the date) and footer (the page number). They are drawn apart from the page, in the system's fonts. */
export function headerFooter(options: Pick<AssessmentHtmlOptions, "language" | "label" | "date">): { headerTemplate: string; footerTemplate: string } {
  const style = "width:100%;margin:0 0.75in;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:8px;color:#46535f;display:flex;justify-content:space-between;";
  const page = escapeHtml(say(options.language, "exportPdf.pdf.page", { page: "%%PAGE%%", total: "%%TOTAL%%" }))
    .replace("%%PAGE%%", '<span class="pageNumber"></span>')
    .replace("%%TOTAL%%", '<span class="totalPages"></span>');
  return {
    headerTemplate: `<div style="${style}"><span>${escapeHtml(options.label)}</span><span>${escapeHtml(say(options.language, "exportPdf.pdf.exported", { date: options.date }))}</span></div>`,
    footerTemplate: `<div style="${style}justify-content:center;"><span>${page}</span></div>`,
  };
}
