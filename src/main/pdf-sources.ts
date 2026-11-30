/*
 * A PDF source's text (T9, PR 3; item 62's decisions 4 and 5): a PDF is never sent as a file. Its text is read once, when it is
 * added, by the PDF reading process (src/main/pdf-text/isolated.ts), and kept in the case beside the source with the reader's
 * version; a case read by a newer reader is read again. Only that text is sent: the pages with text of a partly scanned PDF,
 * nothing of a scan or of a PDF that could not be read. Pure functions: nothing here touches the disk or starts a process.
 */
import type { PdfTextResult } from "./pdf-text/extract.ts";
import type { PdfTextState, PdfUnreadableReason } from "../shared/sources.ts";
import { MAX_PDF_TEXT_LENGTH, type StoredPdfSource, type StoredPdfText } from "./case-file.ts";

/**
 * The reader's version: PDF.js's and the layout's. Raise it when either changes what a PDF's text reads (an upgrade of
 * pdfjs-dist, a change to layout.ts or extract.ts): every PDF is then read again before it is sent.
 */
export const PDF_TEXT_EXTRACTOR = "pdfjs-dist 6.5.438; layout 1";

/** Reads one PDF's text: in the app, in its own utility process. */
export type ReadPdfText = (bytes: Uint8Array) => Promise<PdfTextResult>;

const REASONS: ReadonlySet<string> = new Set<PdfUnreadableReason>(["not-a-pdf", "password", "damaged", "too-many-pages", "too-large", "timed-out", "crashed", "missing"]);

/** What is stored for a reading. */
export function pdfTextRecord(result: PdfTextResult | { status: "unreadable"; reason: PdfUnreadableReason }, extractor: string, now: string): StoredPdfText {
  if (result.status === "text") {
    return {
      extractor,
      extractedAt: now,
      status: "text",
      text: result.text.slice(0, MAX_PDF_TEXT_LENGTH),
      pageCount: result.pageCount,
      pagesWithoutText: result.pagesWithoutText,
      pagesNeedingReview: result.pagesNeedingReview,
    };
  }
  if (result.status === "no-text") return { extractor, extractedAt: now, status: "no-text", pageCount: result.pageCount };
  return { extractor, extractedAt: now, status: "unreadable", reason: result.reason };
}

/** Whether the source's text was read by this reader. A missing file is read again each time: it may be back. */
export function hasCurrentText(source: StoredPdfSource, extractor: string): boolean {
  return source.pdfText !== undefined && source.pdfText.extractor === extractor && source.pdfText.reason !== "missing";
}

/** The source's text as the interface shows it. */
export function pdfTextState(source: StoredPdfSource, extractor: string): PdfTextState {
  const record = source.pdfText;
  if (!record || record.extractor !== extractor) return { state: "reading" };
  if (record.status === "text" && typeof record.text === "string") {
    return {
      state: "text",
      pageCount: record.pageCount ?? 0,
      pagesWithoutText: record.pagesWithoutText ?? [],
      pagesNeedingReview: record.pagesNeedingReview ?? [],
      characters: record.text.length,
    };
  }
  if (record.status === "no-text") return { state: "scan", pageCount: record.pageCount ?? 0 };
  if (record.status === "unreadable" && record.reason && REASONS.has(record.reason)) return { state: "unreadable", reason: record.reason as PdfUnreadableReason };
  // A status or a reason a newer app wrote: read again.
  return { state: "reading" };
}

/** The text a request sends for this PDF, or null when nothing of it is sent (not read yet, a scan, unreadable). */
export function sendablePdfText(source: StoredPdfSource, extractor: string): string | null {
  const state = pdfTextState(source, extractor);
  return state.state === "text" ? (source.pdfText?.text ?? null) : null;
}
