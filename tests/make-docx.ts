/*
 * Invented Word documents (.docx) for the tests and the fixed de-identification set: a small writer of the parts Word itself
 * writes (document.xml with paragraphs, runs, headings, lists and tables; styles.xml; numbering.xml; footnotes.xml when a run is
 * a footnote's mark), zipped with deflate.
 * A paragraph's text can be split into several runs, even mid-word, as Word does after an edit or a spell check ("split runs").
 * Nothing here is real client data: every document the tests build is invented.
 */
import { crc32, deflateRawSync } from "node:zlib";

/** A run of text; "bold" and "italic" only change how Word shows it. With "footnote", the run is a footnote's mark where it stands (its text unused) and "footnote" the note's text. */
export interface DocxRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  footnote?: string;
}

export type Runs = Array<DocxRun | string>;

export type DocxBlock =
  | { kind: "paragraph"; runs: Runs; style?: "Heading1" | "Heading2" | "Heading3" | "Title" }
  | { kind: "list"; ordered: boolean; items: Array<{ runs: Runs; level?: number }> }
  | { kind: "table"; rows: Runs[][] }
  | { kind: "page-break" };

export const paragraph = (...runs: Runs): DocxBlock => ({ kind: "paragraph", runs });
export const heading = (level: 1 | 2 | 3, ...runs: Runs): DocxBlock => ({ kind: "paragraph", style: `Heading${level}`, runs });
const items = (list: Array<string | Runs>) => list.map((item) => ({ runs: typeof item === "string" ? [item] : item }));
export const bullets = (...list: Array<string | Runs>): DocxBlock => ({ kind: "list", ordered: false, items: items(list) });
export const numbered = (...list: Array<string | Runs>): DocxBlock => ({ kind: "list", ordered: true, items: items(list) });
export const table = (...rows: Array<Array<string | Runs>>): DocxBlock => ({ kind: "table", rows: rows.map((row) => row.map((cell) => (typeof cell === "string" ? [cell] : cell))) });

/** The text cut into runs of at most "size" characters (whole characters only), every other one bold: Word's split runs. */
export function splitRuns(text: string, size = 3): DocxRun[] {
  const chars = [...text];
  const out: DocxRun[] = [];
  for (let i = 0; i < chars.length; i += size) out.push({ text: chars.slice(i, i + size).join(""), ...((i / size) % 2 === 1 ? { bold: true } : {}) });
  return out;
}

const escapeXml = (text: string) => text.replace(/[&<>"]/gu, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));
/** XML 1.0 cannot carry most control characters nor a lone surrogate: they are left out, as Word would refuse them. */
// eslint-disable-next-line no-control-regex -- the control characters XML 1.0 cannot carry, left out on purpose
export const xmlSafe = (text: string) => text.toWellFormed().replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\u{FFFE}\u{FFFF}\u{FFFD}]/gu, "");

/** The footnotes of the document being written, in order: each mark refers to its note by its place here (ids from 1). */
let footnotes: string[] = [];

/** A footnote's mark at this place of the text: "[1]" in mammoth's text, the note itself at the end. */
export const footnoteMark = (note: string): DocxRun => ({ text: "", footnote: note });

function runXml(run: DocxRun | string): string {
  const r = typeof run === "string" ? { text: run } : run;
  if (r.footnote !== undefined) {
    footnotes.push(r.footnote);
    return `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${footnotes.length}"/></w:r>`;
  }
  const props = r.bold || r.italic ? `<w:rPr>${r.bold ? "<w:b/>" : ""}${r.italic ? "<w:i/>" : ""}</w:rPr>` : "";
  // A tab is Word's <w:tab/>, a line break inside a paragraph its <w:br/>; the rest is text with its spaces kept.
  const lines = xmlSafe(r.text).split(/\r\n|\n|\r/u).map((line) =>
    line
      .split("\t")
      .map((part) => (part === "" ? "" : `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`))
      .join("<w:tab/>"),
  );
  return `<w:r>${props}${lines.join("<w:br/>")}</w:r>`;
}

function paragraphXml(runs: Runs, props = ""): string {
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${runs.map(runXml).join("")}</w:p>`;
}

function blockXml(block: DocxBlock): string {
  switch (block.kind) {
    case "paragraph":
      return paragraphXml(block.runs, block.style ? `<w:pStyle w:val="${block.style}"/>` : "");
    case "list":
      return block.items.map((item) => paragraphXml(item.runs, `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${item.level ?? 0}"/><w:numId w:val="${block.ordered ? 2 : 1}"/></w:numPr>`)).join("");
    case "table": {
      const rows = block.rows.map((row) => `<w:tr>${row.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraphXml(cell)}</w:tc>`).join("")}</w:tr>`);
      return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr>${rows.join("")}</w:tbl><w:p/>`;
    }
    case "page-break":
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  }
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const styleXml = (id: string, name: string, extra = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${extra}</w:style>`;
const outline = (n: number) => `<w:pPr><w:outlineLvl w:val="${n}"/></w:pPr>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${styleXml("Title", "Title")}${styleXml("Heading1", "heading 1", outline(0))}${styleXml("Heading2", "heading 2", outline(1))}${styleXml("Heading3", "heading 3", outline(2))}${styleXml("ListParagraph", "List Paragraph")}<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>`;

const level = (ilvl: number, format: string, text: string) => `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${[0, 1, 2].map((i) => level(i, "bullet", "•")).join("")}</w:abstractNum><w:abstractNum w:abstractNumId="1">${[0, 1, 2].map((i) => level(i, "decimal", `%${i + 1}.`)).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOCUMENT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`;

/** The document part of these blocks. */
export function documentXml(blocks: readonly DocxBlock[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>${blocks.map(blockXml).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`;
}

/** A zip of these entries, deflated (or stored), with its central directory. */
export function zip(entries: ReadonlyArray<{ name: string; data: Uint8Array | string; store?: boolean }>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = typeof entry.data === "string" ? Buffer.from(entry.data, "utf8") : Buffer.from(entry.data);
    const body = entry.store ? data : deflateRawSync(data);
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(data);
    const method = entry.store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0x00210000, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt32LE(0x00210000, 12);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(header, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
}

const FOOTNOTES_TYPE = `<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>`;
const FOOTNOTES_REL = `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>`;
const footnotesXml = (notes: readonly string[]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${notes.map((note, i) => `<w:footnote w:id="${i + 1}">${paragraphXml([note])}</w:footnote>`).join("")}</w:footnotes>`;

/** The parts of an invented .docx of these blocks (a test can change one before zipping). */
export function docxParts(blocks: readonly DocxBlock[]): Array<{ name: string; data: string }> {
  footnotes = [];
  const document = documentXml(blocks);
  const notes = footnotes;
  footnotes = [];
  return [
    { name: "[Content_Types].xml", data: notes.length ? CONTENT_TYPES.replace("</Types>", FOOTNOTES_TYPE + "</Types>") : CONTENT_TYPES },
    { name: "_rels/.rels", data: ROOT_RELS },
    { name: "word/document.xml", data: document },
    { name: "word/_rels/document.xml.rels", data: notes.length ? DOCUMENT_RELS.replace("</Relationships>", FOOTNOTES_REL + "</Relationships>") : DOCUMENT_RELS },
    { name: "word/styles.xml", data: STYLES },
    { name: "word/numbering.xml", data: NUMBERING },
    ...(notes.length ? [{ name: "word/footnotes.xml", data: footnotesXml(notes) }] : []),
  ];
}

/** An invented .docx of these blocks. */
export function makeDocx(blocks: readonly DocxBlock[]): Uint8Array {
  return zip(docxParts(blocks));
}
