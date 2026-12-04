/*
 * The fixed set's PDF path: each attempt is typeset into an invented PDF and read back by the app's own PDF reader
 * (PDF.js through pdfjs-reader.ts, then layout.ts and extract.ts), so the core sees the text a PDF of it would give:
 * its page markers, its paragraph and page joins, its columns and its " | " table rows.
 *
 * - A line of the attempt is a line of the page; its " | " and tab separated parts are cells far apart on one baseline
 *   (the reader joins them back with " | "). A long line wraps onto the next line at a space, as a word processor does.
 * - Lines sit 12 points apart, so the reader joins consecutive one-cell lines into a paragraph, as it does in real
 *   reports; an empty line is a paragraph break.
 * - Every page has an invented running header and footer, so no page reads as a scan. They, the filler and the right
 *   column hold no digits and no word the core reads as context (a "set" before a date is one: see the fixed-set docs).
 * - Four layouts, in turn: "page" (the attempt from the top of a page), "page-break" (its first line ends a page
 *   and the rest continues on the next one), "columns" (the attempt in a left column, a short invented cell in the right
 *   one), and "prose-columns" (a page of two columns of prose: invented prose, then the attempt, in the left column, and a
 *   column of invented prose on the right, so the reader's column reading runs on the set; review round 1 of PR 3, M1).
 * - The font is a Type0 font whose ToUnicode map gives each glyph its character, so any character of an attempt
 *   (accents, look-alike letters, zero-width ones) reaches the reader the way a PDF carries it.
 */
import { deflateSync } from "node:zlib";
import { extractPdfText, type PdfReader, type PdfTextResult } from "../../src/main/pdf-text/extract.ts";
import { pdfjsReader } from "../../src/main/pdf-text/pdfjs-reader.ts";

export type Layout = "page" | "page-break" | "columns" | "prose-columns";
export const LAYOUTS: readonly Layout[] = ["page", "page-break", "columns", "prose-columns"];

export const HEADER = "Header of an invented document";
export const FOOTER = "Footer of an invented document";
const COLUMN_TEXT = "Invented right column";
/** The prose-columns layout's invented prose: no digit, no name, no word the core reads as context. */
const LEFT_PROSE = ["Invented opening prose of the left column,", "written so that this page reads in two", "columns, before the text this page is about:"];
const RIGHT_PROSE = ["Invented prose of the other column only,", "written to fill a page as a leaflet would,", "with words that name nobody and say little", "about anything that could matter here at all."];

const SIZE = 10;
/** The font's advance: 500 thousandths of the size. */
const ADVANCE = SIZE / 2;
const LEADING = 12;
const LEFT = 50;
const TOP = 740;
const BOTTOM = 70;
const FOOTER_Y = 40;
const WIDTH_CHARS = 100;
const COLUMN_CHARS = 44;
const RIGHT_COLUMN = 340;
const CELL_GAP = 3 * SIZE;

interface Run {
  str: string;
  x: number;
  y: number;
}

/** The attempt's lines, each a list of cells; null for an empty line. */
function rows(text: string, width: number): Array<string[] | null> {
  const out: Array<string[] | null> = [];
  for (const line of text.split(/\r\n|[\n\r\v\f\u{85}\u{2028}\u{2029}]/u)) {
    const cells = line.split(/ \| |\t/).filter((c) => c.trim() !== "");
    if (cells.length === 0) out.push(null);
    else if (cells.length > 1) out.push(cells);
    else out.push(...wrap(cells[0], width).map((part) => [part]));
  }
  return out;
}

/** A line cut at spaces into parts of at most "width" characters; a longer word is cut where it must. */
function wrap(line: string, width: number): string[] {
  const parts: string[] = [];
  let rest = line;
  while ([...rest].length > width) {
    const head = [...rest].slice(0, width).join("");
    const space = head.lastIndexOf(" ");
    const cut = space > 0 ? space : head.length;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^ /, "");
  }
  parts.push(rest);
  return parts;
}

/** The pages of one attempt in one layout. */
export function typeset(text: string, layout: Layout): Run[][] {
  const pages: Run[][] = [];
  let page: Run[] = [];
  let y = 0;
  const newPage = () => {
    page = [{ str: HEADER, x: LEFT, y: TOP }, { str: FOOTER, x: LEFT, y: FOOTER_Y }];
    pages.push(page);
    y = TOP - 2 * LEADING;
  };
  newPage();
  const lines: Array<string[] | null> = [...(layout === "prose-columns" ? LEFT_PROSE.map((l) => [l]) : []), ...rows(text, layout === "columns" || layout === "prose-columns" ? COLUMN_CHARS : WIDTH_CHARS)];
  let row = 0;
  if (layout === "page-break") {
    // Invented lines down to the last line of the page, where the attempt's first line goes.
    const filler = Math.floor((y - BOTTOM) / LEADING);
    for (let i = 0; i < filler; i++, y -= LEADING) page.push({ str: "Invented filler text of this page.", x: LEFT, y });
  }
  let first = true;
  for (const cells of lines) {
    if (y < BOTTOM || (layout === "page-break" && !first && pages.length === 1)) newPage();
    if (cells) {
      let x = LEFT;
      for (const cell of cells) {
        page.push({ str: cell, x, y });
        x += [...cell].length * ADVANCE + CELL_GAP;
      }
      if (layout === "columns") page.push({ str: COLUMN_TEXT, x: Math.max(RIGHT_COLUMN, x), y });
    }
    if (layout === "prose-columns") page.push({ str: RIGHT_PROSE[row++ % RIGHT_PROSE.length], x: RIGHT_COLUMN, y });
    y -= LEADING;
    first = false;
  }
  return pages;
}

const hex4 = (n: number) => n.toString(16).padStart(4, "0").toUpperCase();
const utf16 = (ch: string) => {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 0x10000) return hex4(cp);
  const v = cp - 0x10000;
  return hex4(0xd800 + (v >> 10)) + hex4(0xdc00 + (v & 0x3ff));
};

function pdfFile(objects: Array<string | Buffer>): Uint8Array {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  let length = parts[0].length;
  objects.forEach((body, i) => {
    const part = Buffer.concat([Buffer.from(i + 1 + " 0 obj\n"), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from("\nendobj\n")]);
    offsets.push(length);
    length += part.length;
    parts.push(part);
  });
  const xref = "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  parts.push(Buffer.from(xref + "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + length + "\n%%EOF\n"));
  return new Uint8Array(Buffer.concat(parts));
}

function stream(data: string): Buffer {
  const bytes = deflateSync(Buffer.from(data));
  return Buffer.concat([Buffer.from("<< /Filter /FlateDecode /Length " + bytes.length + " >>\nstream\n"), bytes, Buffer.from("\nendstream")]);
}

/** A PDF of these pages, with one Type0 font that maps each glyph to its character. */
export function makePdf(pages: Run[][]): Uint8Array {
  const codes = new Map<string, number>();
  const code = (ch: string) => {
    let c = codes.get(ch);
    if (c === undefined) {
      c = codes.size + 1;
      if (c > 0xfffe) throw new Error("Too many different characters for one PDF.");
      codes.set(ch, c);
    }
    return c;
  };
  const contents = pages.map((runs) =>
    runs.map((r) => "BT /F1 " + SIZE + " Tf " + r.x.toFixed(2) + " " + r.y.toFixed(2) + " Td <" + [...r.str].map((ch) => hex4(code(ch))).join("") + "> Tj ET").join("\n"),
  );
  const map = [...codes].map(([ch, c]) => "<" + hex4(c) + "> <" + utf16(ch) + ">");
  const blocks: string[] = [];
  for (let i = 0; i < map.length; i += 100) blocks.push(map.slice(i, i + 100).length + " beginbfchar\n" + map.slice(i, i + 100).join("\n") + "\nendbfchar");
  const cmap =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n" +
    "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
    blocks.join("\n") +
    "\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
  const objects: Array<string | Buffer> = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + pages.map((_, i) => 7 + 2 * i + " 0 R").join(" ") + "] /Count " + pages.length + " >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /InventedSans /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /InventedSans /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 6 0 R /DW 500 /CIDToGIDMap /Identity >>",
    stream(cmap),
    "<< /Type /FontDescriptor /FontName /InventedSans /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>",
  ];
  for (const content of contents) {
    const self = objects.length + 1;
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents " + (self + 1) + " 0 R >>");
    objects.push(stream(content));
  }
  return pdfFile(objects);
}

/** A reader that shows a few pages of an opened document as a document of their own. */
function pagesOf(doc: Awaited<ReturnType<PdfReader["open"]>>, first: number, count: number): PdfReader {
  return {
    async open() {
      return { pageCount: count, page: (n: number, max: number) => doc.page(first + n - 1, max), close: async () => {} };
    },
  };
}

/** Each text as the app's PDF reader gives it back once typeset in layout(i): many texts share one PDF, each read as its own document. */
export async function readAsPdf(texts: string[], layout: (i: number) => Layout): Promise<PdfTextResult[]> {
  const out: PdfTextResult[] = [];
  let start = 0;
  while (start < texts.length) {
    // About 2 MB of text, or 400 pages, per PDF.
    const batch: Array<{ first: number; count: number }> = [];
    const pages: Run[][] = [];
    let size = 0;
    let i = start;
    for (; i < texts.length && (i === start || (size < 2_000_000 && pages.length < 400)); i++) {
      const own = typeset(texts[i], layout(i));
      batch.push({ first: pages.length + 1, count: own.length });
      pages.push(...own);
      size += texts[i].length;
    }
    const bytes = makePdf(pages);
    const doc = await pdfjsReader.open(bytes, new AbortController().signal);
    try {
      for (const { first, count } of batch) out.push(await extractPdfText(bytes, pagesOf(doc, first, count)));
    } finally {
      await doc.close();
    }
    start = i;
  }
  return out;
}
