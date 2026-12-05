/*
 * A Word document's (.docx) text, extracted on the clinician's computer (owner's decision for the stable 1.0, task 6): the
 * file itself is never sent. mammoth (BSD-2-Clause, bundled like the other packages) turns the document's body into simple
 * HTML, and html-text.ts turns that into plain text that keeps headings, lists and tables readable. Headers, footers, comments
 * and pictures are not read.
 *
 * Fails closed: an old Word document (.doc), a password-protected or damaged .docx, a document with no text, and text that
 * looks raw or encoded (looksRawOrEncoded, the input boundary of de-identification: HTML or RTF source, email encodings,
 * mojibake, odd glyphs) are "unreadable", with the reason, and nothing of them is ever sent; the Documents step asks the BCBA to
 * paste the text instead.
 *
 * In the app this runs in a separate process (isolated.ts), which the main process kills at a hard time limit or above a
 * memory limit (a zip bomb ends there); the limits here refuse a large file before it is opened and a long text after.
 */
import mammoth from "mammoth";
import { looksRawOrEncoded } from "../deidentify/raw-input.ts";
import { DEFAULT_DOCX_LIMITS, isEncryptedPackage, looksLikeOle, looksLikeZip, type DocxReadLimits, type DocxTextResult } from "./format.ts";
import { htmlToText } from "./html-text.ts";

/** mammoth's options: headings of a document's title and subtitle too, and pictures left out (never decoded into the text). */
const OPTIONS = {
  styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"],
  convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
};

export async function extractDocxText(bytes: Uint8Array, limits: DocxReadLimits = DEFAULT_DOCX_LIMITS): Promise<DocxTextResult> {
  if (bytes.length > limits.maxBytes) return { status: "unreadable", reason: "too-large" };
  if (looksLikeOle(bytes)) return { status: "unreadable", reason: isEncryptedPackage(bytes) ? "password" : "old-word" };
  if (!looksLikeZip(bytes)) return { status: "unreadable", reason: "damaged" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A soft limit: it can only fire between mammoth's steps. The hard one is the process kill (isolated.ts).
  const timeout = new Promise<"timed-out">((resolve) => {
    timer = setTimeout(() => resolve("timed-out"), limits.timeoutMs);
  });
  try {
    const html = await Promise.race([mammoth.convertToHtml({ buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) }, OPTIONS).then((result) => result.value), timeout]);
    if (html === "timed-out") return { status: "unreadable", reason: "timed-out" };
    return docxTextOf(html, limits);
  } catch {
    // Not a Word document inside (no word/document.xml), a broken archive or broken XML.
    return { status: "unreadable", reason: "damaged" };
  } finally {
    clearTimeout(timer);
  }
}

/** The text of mammoth's HTML, refused when there is none, too much, or when it looks raw or encoded. */
export function docxTextOf(html: string, limits: Pick<DocxReadLimits, "maxCharacters"> = DEFAULT_DOCX_LIMITS): DocxTextResult {
  if (html.length > limits.maxCharacters * 20) return { status: "unreadable", reason: "too-large" };
  const text = htmlToText(html).normalize("NFC");
  if (text.length > limits.maxCharacters) return { status: "unreadable", reason: "too-large" };
  if (!/[\p{L}\p{N}]/u.test(text)) return { status: "unreadable", reason: "no-text" };
  if (looksRawOrEncoded(text).raw) return { status: "unreadable", reason: "raw-text" };
  return { status: "text", text };
}
