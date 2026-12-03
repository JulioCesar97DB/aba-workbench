/*
 * Reads a Word document's text in a separate process, as a PDF's is (src/main/pdf-text/isolated.ts; owner's decision for the
 * stable 1.0, task 6): one process per document, with its own heap cap and a memory limit the parent enforces, killed at a hard
 * time limit. A crash, an out-of-memory, too much memory or a hang ends only that process, and the document is reported
 * unreadable ("crashed", "too-large", "timed-out"). PDFs and Word documents share the same reading slots (MAX_READERS).
 */
import { readInChild, type SpawnChild } from "../pdf-text/isolated.ts";
import { DEFAULT_DOCX_LIMITS, DOCX_UNREADABLE_REASONS, looksLikeOle, looksLikeZip, type DocxReadLimits, type DocxReadReason, type DocxTextResult } from "./format.ts";

const REASONS: ReadonlySet<string> = new Set(DOCX_UNREADABLE_REASONS.filter((r) => r !== "missing" && r !== "cannot-read"));

/** The child's answer, checked: anything malformed counts as a crash. */
function checked(message: unknown): DocxTextResult {
  const m = message as Record<string, unknown> | null;
  if (m?.status === "text" && typeof m.text === "string") return { status: "text", text: m.text };
  if (m?.status === "unreadable" && typeof m.reason === "string" && REASONS.has(m.reason)) return { status: "unreadable", reason: m.reason as DocxReadReason };
  return { status: "unreadable", reason: "crashed" };
}

export function extractDocxTextIsolated(bytes: Uint8Array, spawn: SpawnChild, limits: DocxReadLimits = DEFAULT_DOCX_LIMITS): Promise<DocxTextResult> {
  if (bytes.length > limits.maxBytes) return Promise.resolve({ status: "unreadable", reason: "too-large" });
  // Nothing to start a process for: an OLE file is answered in the child too, but a file that is neither is damaged here.
  if (!looksLikeZip(bytes) && !looksLikeOle(bytes)) return Promise.resolve({ status: "unreadable", reason: "damaged" });
  return readInChild(spawn, { bytes, limits: { ...limits, timeoutMs: Math.max(1, limits.timeoutMs - 2_000) } }, limits.timeoutMs, checked, (reason) => ({ status: "unreadable", reason }));
}
