import { lstat, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { documentKind, looksLikePdf, MAX_PDF_BYTES } from "../shared/sources.ts";
import { isExportFolderName } from "../shared/assessment-export.ts";
import { CASE_FILE_NAME } from "./case-file.ts";
import { pdfFileNames } from "./case-folder-name.ts";
import { flushFolder } from "./durable-write.ts";

/*
 * Copying a PDF into a case's folder, as it is: the bytes are never converted, and the
 * original is only ever read (a PDF chosen in the dialog) or never opened at all (a PDF
 * dropped onto the window arrives as bytes). Nothing here imports Electron, so it is
 * unit-tested.
 *
 * The copy gets the original's name made safe (pdfFileNames), " 2" when that name is
 * taken, and is made with an exclusive create, so no file in the folder is ever
 * overwritten. A copy that fails while the app is running (a full disk) removes the
 * partial file this same call created, and only that one: the same rule as a failed save
 * (src/main/durable-write.ts). A crash mid-copy can leave a partial PDF in the folder;
 * it is not one of the case's sources (the data file is saved after the copy), and the
 * Sources step lists it with the folder's other PDFs, never as a source.
 *
 * A Word document (.docx) is copied the same way (task 6 of the stable 1.0): its kind is told from its first bytes and its name
 * (documentKind), and an old Word document (.doc) is refused, since its text cannot be read.
 */

export { looksLikePdf };

/** Whether `file` is a plain file (never a link) whose first 1024 bytes look like a PDF, or like a Word document of that name. Reads only those bytes. */
export async function isDocumentFile(file: string, kind: "pdf" | "docx"): Promise<boolean> {
  try {
    if (!(await lstat(file)).isFile()) return false;
    const handle = await open(file, "r");
    try {
      const head = new Uint8Array(1024);
      const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
      return documentKind(head.subarray(0, bytesRead), path.basename(file)) === kind;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/** Whether `file` is a plain file (never a link) whose first 1024 bytes look like a PDF. Reads only those bytes. */
export async function isPdfFile(file: string): Promise<boolean> {
  try {
    if (!(await lstat(file)).isFile()) return false;
    const handle = await open(file, "r");
    try {
      const head = new Uint8Array(1024);
      const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
      return looksLikePdf(head.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

export type LoadedPdf = { ok: true; bytes: Uint8Array } | { ok: false; problem: "too-large" | "cannot-read" | "not-a-pdf" };

/** Reads a PDF the user chose in the system's dialog. Only reads: the original is never changed. */
export async function readChosenPdf(file: string): Promise<LoadedPdf> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return { ok: false, problem: "cannot-read" };
    if (info.size > MAX_PDF_BYTES) return { ok: false, problem: "too-large" };
    const bytes = await readFile(file);
    if (bytes.byteLength > MAX_PDF_BYTES) return { ok: false, problem: "too-large" };
    return looksLikePdf(bytes) ? { ok: true, bytes } : { ok: false, problem: "not-a-pdf" };
  } catch {
    return { ok: false, problem: "cannot-read" };
  }
}

/** Checks dropped bytes the same way. */
export function checkDroppedPdf(bytes: Uint8Array): LoadedPdf {
  if (bytes.byteLength > MAX_PDF_BYTES) return { ok: false, problem: "too-large" };
  return looksLikePdf(bytes) ? { ok: true, bytes } : { ok: false, problem: "not-a-pdf" };
}

/** A PDF or a Word document to add: its bytes and its kind, or why it cannot be added. */
export type LoadedDocument = { ok: true; bytes: Uint8Array; kind: "pdf" | "docx" } | { ok: false; problem: "too-large" | "cannot-read" | "not-a-pdf" | "word-doc" | "exported-pdf" };

/**
 * Whether these bytes are a PDF in the case folder's Exportaciones (any case of the name): a dropped file arrives with
 * no path, and an export copied elsewhere keeps its bytes, so an export is told by them too. Only files of the same size are read.
 */
export async function isExportedBytes(caseFolder: string, bytes: Uint8Array): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(caseFolder);
  } catch {
    return false;
  }
  for (const name of names.filter(isExportFolderName)) {
    const folder = path.join(caseFolder, name);
    try {
      const info = await lstat(folder);
      if (!info.isDirectory()) continue;
      const candidates: Array<{ name: string; bytes: number }> = [];
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const size = await stat(path.join(folder, entry.name)).then((s) => s.size, () => -1);
        if (size === bytes.byteLength) candidates.push({ name: entry.name, bytes: size });
      }
      if ((await findSamePdf(folder, bytes, candidates)) !== null) return true;
    } catch {
      // Unreadable: nothing in it can be told apart.
    }
  }
  return false;
}

/**
 * Whether a file is one the app exported: inside a folder named Exportaciones (any case) whose parent folder holds a
 * case's data file. Checked on the path as given and on the file's real path, so a link to an export is caught too.
 * An export never becomes a source (owner's decision of 2026-12-15).
 */
export async function isExportedFile(file: string): Promise<boolean> {
  const inExport = async (start: string) => {
    for (let dir = path.dirname(path.resolve(start)); ; dir = path.dirname(dir)) {
      if (isExportFolderName(path.basename(dir))) {
        const caseFile = path.join(path.dirname(dir), CASE_FILE_NAME);
        if (await lstat(caseFile).then(() => true, () => false)) return true;
      }
      if (path.dirname(dir) === dir) return false;
    }
  };
  if (await inExport(file)) return true;
  const real = await realpath(file).catch(() => null);
  return real !== null && real !== file && (await inExport(real));
}

/** Bytes checked as a document named `name`: a PDF, a Word document (.docx), or refused (an old .doc, anything else). */
export function checkDocument(bytes: Uint8Array, name: string): LoadedDocument {
  if (bytes.byteLength > MAX_PDF_BYTES) return { ok: false, problem: "too-large" };
  const kind = documentKind(bytes.subarray(0, 1024), name);
  if (kind === "word-doc") return { ok: false, problem: "word-doc" };
  return kind === null ? { ok: false, problem: "not-a-pdf" } : { ok: true, bytes, kind };
}

/** Reads a PDF or a Word document the user chose in the system's dialog (or one at the top of the case's folder). Only reads. */
export async function readChosenDocument(file: string): Promise<LoadedDocument> {
  const loaded = await readFileBytes(file);
  return loaded.ok ? checkDocument(loaded.bytes, path.basename(file)) : loaded;
}

/** A file's bytes, up to MAX_PDF_BYTES, whatever they hold (a Word document's reader tells what it is). */
export async function readFileBytes(file: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; problem: "too-large" | "cannot-read" }> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return { ok: false, problem: "cannot-read" };
    if (info.size > MAX_PDF_BYTES) return { ok: false, problem: "too-large" };
    const bytes = await readFile(file);
    if (bytes.byteLength > MAX_PDF_BYTES) return { ok: false, problem: "too-large" };
    return { ok: true, bytes };
  } catch {
    return { ok: false, problem: "cannot-read" };
  }
}

/**
 * The PDF at the top of the folder with exactly these bytes, if there is one: adding a
 * file already there makes no second copy. Only files of the same size are read.
 */
export async function findSamePdf(folder: string, bytes: Uint8Array, candidates: ReadonlyArray<{ name: string; bytes: number }>): Promise<string | null> {
  for (const candidate of candidates) {
    if (candidate.bytes !== bytes.byteLength) continue;
    try {
      const existing = await readFile(path.join(folder, candidate.name));
      if (Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(existing)) return candidate.name;
    } catch {
      // Gone or unreadable: not the same file.
    }
  }
  return null;
}

/**
 * Writes `bytes` as a new PDF in `folder`, named from `originalName`, and returns the
 * name it got. Never replaces a file: each name is created exclusively ("wx"), and a
 * taken one, even one that appeared a moment ago, moves on to the next.
 */
export async function copyPdfIntoFolder(folder: string, originalName: string, bytes: Uint8Array, write = writeNewFile, extension: "pdf" | "docx" = "pdf"): Promise<string> {
  const taken = await readdir(folder);
  let attempts = 0;
  for (const name of pdfFileNames(path.basename(originalName.replaceAll("\\", "/")), taken, extension)) {
    try {
      await write(path.join(folder, name), bytes);
      await flushFolder(folder);
      return name;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || ++attempts > 1000) throw error;
    }
  }
  throw new Error("No free name for the PDF.");
}

/** Creates `file` (it must not exist), writes `bytes` and flushes them to the disk. */
export async function writeNewFile(file: string, bytes: Uint8Array): Promise<void> {
  const handle = await open(file, "wx");
  let complete = false;
  try {
    await handle.writeFile(bytes);
    await handle.datasync();
    complete = true;
  } finally {
    await handle.close().catch(() => undefined);
    // Only the file this call created, and only when its copy failed.
    if (!complete) await rm(file, { force: true }).catch(() => undefined);
  }
}
