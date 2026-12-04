/*
 * The fixed set's Word path (task 6 of the stable 1.0): each attempt is written into an invented .docx and read back by the
 * app's own Word reader (mammoth, then html-text.ts and extract.ts: src/main/docx-text/), so the core sees the text a Word
 * document of it would give: its headings, its list bullets and numbers, and its tables' " | " rows.
 *
 * Five layouts, in turn:
 * - "paragraphs": each line of the attempt a paragraph, its text cut into runs of three characters, every other one bold
 *   (Word's split runs: a name, a date or an ID in pieces of the XML);
 * - "table": each line a table row, its " | " and tab separated parts the row's cells (a name in a cell of its own);
 * - "list": the attempt as one item of a bulleted list, its lines kept as line breaks inside the item, after an invented
 *   numbered item;
 * - "headings": an invented heading, the attempt's lines as paragraphs under it, and an invented heading after it;
 * - "footnotes": each line a paragraph with a footnote's mark in its middle, even inside a word or a number (mammoth writes it
 *   as "[1]" where it stands; the reader drops it, review of task 6), the invented notes read at the end.
 * Every layout keeps the attempt's line breaks where Word would: a paragraph, a row or a break inside an item, never a list mark
 * in the middle of a word the attempt breaks across lines.
 * Characters XML cannot carry (most control characters, a lone surrogate) are left out, as Word would refuse them.
 */
import { extractDocxText } from "../../src/main/docx-text/extract.ts";
import type { DocxTextResult } from "../../src/main/docx-text/format.ts";
import { bullets, footnoteMark, heading, makeDocx, numbered, paragraph, splitRuns, table, type DocxBlock } from "../make-docx.ts";

export type DocxLayout = "paragraphs" | "table" | "list" | "headings" | "footnotes";
export const DOCX_LAYOUTS: readonly DocxLayout[] = ["paragraphs", "table", "list", "headings", "footnotes"];

const lineSplit = /\r\n|[\n\r\v\f\u{85}\u{2028}\u{2029}]/u;

/** The blocks of one attempt in one layout. */
export function docxBlocks(text: string, layout: DocxLayout): DocxBlock[] {
  const lines = text.split(lineSplit);
  switch (layout) {
    case "paragraphs":
      return lines.map((line) => paragraph(...splitRuns(line)));
    case "table": {
      const rows = lines.filter((line) => line.trim() !== "").map((line) => line.split(/ \| |\t/u));
      return rows.length ? [table(...rows)] : [paragraph("")];
    }
    case "list":
      return [numbered("Invented first item of this document"), bullets(lines.join("\n"))];
    case "headings":
      return [heading(1, "Invented heading of this document"), ...lines.map((line) => paragraph(line)), heading(2, "Invented closing heading")];
    case "footnotes":
      return lines.map((line) => {
        const chars = [...line];
        const middle = Math.floor(chars.length / 2);
        return paragraph(chars.slice(0, middle).join(""), footnoteMark("An invented note of this document."), chars.slice(middle).join(""));
      });
  }
}

/** One attempt as the app's Word reader gives it back once written in this layout. */
export function readAsDocx(text: string, layout: DocxLayout): Promise<DocxTextResult> {
  return extractDocxText(makeDocx(docxBlocks(text, layout)));
}
