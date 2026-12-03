/*
 * What the Word reader (extract.ts, in its own process) and the main process (isolated.ts, the case library) share: the limits,
 * the result, and how a file's first bytes say what it is. Nothing here loads mammoth, so the main process never does.
 */
import { DOCX_UNREADABLE_REASONS, type DocxUnreadableReason } from "../../shared/sources.ts";

export { DOCX_UNREADABLE_REASONS };

export interface DocxReadLimits {
  /** The largest file read, in bytes. */
  maxBytes: number;
  /** Characters of text in the whole document. */
  maxCharacters: number;
  /** Milliseconds for the whole document. */
  timeoutMs: number;
}

export const DEFAULT_DOCX_LIMITS: DocxReadLimits = { maxBytes: 20 * 1024 * 1024, maxCharacters: 2_000_000, timeoutMs: 30_000 };

/** Why a Word document's text cannot be sent, as the reader finds it. */
export type DocxReadReason = Exclude<DocxUnreadableReason, "missing" | "cannot-read">;

export type DocxTextResult = { status: "text"; text: string } | { status: "unreadable"; reason: DocxReadReason };

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const startsWith = (bytes: Uint8Array, magic: readonly number[]) => bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);

/** A .docx is a zip archive: it starts with a zip entry's header. */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return startsWith(bytes, ZIP);
}

/** An OLE compound file: an old Word document (.doc), or a password-protected .docx (Office wraps the encrypted package in one). */
export function looksLikeOle(bytes: Uint8Array): boolean {
  return startsWith(bytes, OLE);
}

/** Whether an OLE file holds an encrypted Office package: its "EncryptionInfo" stream's name, in UTF-16, in the directory. */
export function isEncryptedPackage(bytes: Uint8Array): boolean {
  const name = Buffer.from("EncryptionInfo", "utf16le");
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(name);
}
