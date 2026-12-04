/*
 * A Word document source's text (task 6 of the stable 1.0), kept like a PDF's (src/main/pdf-sources.ts): a .docx is never sent
 * as a file. Its text is read once, when it is added, by the Word reading process (src/main/docx-text/isolated.ts), and kept in
 * the case beside the source as "docxText", with the reader's version; a case read by a newer reader is read again. Only that
 * text is sent, and nothing of a document that could not be read or whose text looks raw or encoded. Pure functions: nothing
 * here touches the disk or starts a process.
 */
import type { DocxTextResult } from "./docx-text/format.ts";
import { DOCX_UNREADABLE_REASONS, type DocxTextState, type DocxUnreadableReason } from "../shared/sources.ts";
import { MAX_PDF_TEXT_LENGTH, type StoredDocxSource, type StoredDocxText } from "./case-file.ts";
import type { ReadFile } from "./pdf-sources.ts";

/**
 * The reader's version: mammoth's and the text's (html-text.ts, extract.ts). Raise it when either changes what a document's text
 * reads (an upgrade of mammoth, a change to how headings, lists or tables are written): every Word document is then read again
 * before it is sent.
 */
export const DOCX_TEXT_EXTRACTOR = "mammoth 1.13.0; text 1";

/** Reads one Word document's text: in the app, in its own utility process. */
export type ReadDocxText = (bytes: Uint8Array) => Promise<DocxTextResult>;

const REASONS: ReadonlySet<string> = new Set<string>(DOCX_UNREADABLE_REASONS);

/** What is stored for a reading. */
export function docxTextRecord(result: DocxTextResult | { status: "unreadable"; reason: DocxUnreadableReason }, extractor: string, now: string, file: ReadFile = {}): StoredDocxText {
  const read = { ...(file.bytes === undefined ? {} : { fileBytes: file.bytes }), ...(file.modifiedAt === undefined ? {} : { fileModifiedAt: file.modifiedAt }) };
  if (result.status === "text") return { extractor, extractedAt: now, ...read, status: "text", text: result.text.slice(0, MAX_PDF_TEXT_LENGTH) };
  return { extractor, extractedAt: now, ...read, status: "unreadable", reason: result.reason };
}

/** Whether the document's text was read by this reader, from the file as it is now (as hasCurrentText for a PDF). */
export function hasCurrentDocxText(source: StoredDocxSource, extractor: string, file?: { bytes: number; modifiedAt: string }): boolean {
  const record = source.docxText;
  if (record === undefined || record.extractor !== extractor || record.reason === "missing" || record.reason === "cannot-read") return false;
  if (file && record.fileBytes !== undefined && (record.fileBytes !== file.bytes || record.fileModifiedAt !== file.modifiedAt)) return false;
  return true;
}

/** The document's text as the interface shows it. */
export function docxTextState(source: StoredDocxSource, extractor: string): DocxTextState {
  const record = source.docxText;
  if (!record || record.extractor !== extractor) return { state: "reading" };
  if (record.status === "text" && typeof record.text === "string") return { state: "text", characters: record.text.length };
  if (record.status === "unreadable" && record.reason && REASONS.has(record.reason)) return { state: "unreadable", reason: record.reason as DocxUnreadableReason };
  // A status or a reason a newer app wrote: read again.
  return { state: "reading" };
}

/** The text a request sends for this document, or null when nothing of it is sent (not read yet, unreadable). */
export function sendableDocxText(source: StoredDocxSource, extractor: string): string | null {
  return docxTextState(source, extractor).state === "text" ? (source.docxText?.text ?? null) : null;
}
