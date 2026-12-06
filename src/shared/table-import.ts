/*
 * The BCBA's own tables, read into rows and cells in the app (item 153, PR 1): what the clipboard gives when the BCBA copies a table from
 * Word, Excel, Google Docs or Sheets, a PDF viewer or ABA Matrix in a browser, and the tables the app's readers already keep in a
 * Word document's or a PDF's text (one row per line, cells joined by " | ": src/main/docx-text/html-text.ts,
 * src/main/pdf-text/layout.ts). Deterministic, no AI: the same paste always gives the same table. Pure functions, no DOM, so
 * they are unit-tested (tests/table-import.test.ts) and shared by the main process and the interface.
 *
 * The shapes:
 * - HTML (text/html on the clipboard): every <table>, its rows and cells; a cell's paragraphs and line breaks become lines;
 *   a merged cell (colspan) fills its columns with nothing, a cell over several rows (rowspan) repeats in each;
 * - tab-separated text (Excel, Google Sheets, a browser's table as plain text), with Excel's quoted cells that hold line breaks;
 * - " | " rows (the app's own document text);
 * - lines (a PDF viewer's text): the column names first, then each cell on its own line or several, which tableFromLines
 *   groups into rows by the shape of the text (a line that starts in lowercase continues the cell above...).
 */

export type Grid = string[][];

/** What a column holds, as far as grouping a PDF's lines goes: a short name, a number, a function, a measure, or any text. */
export type CellKind = "name" | "number" | "function" | "measure" | "text";

/** What the reader knows of the column names of the part the BCBA imports into. */
export interface HeaderVocabulary {
  /** The field a column name is for, or null when it is no known column name. */
  fieldOf: (name: string) => string | null;
  /** What a field's cells hold. */
  kindOf: (field: string) => CellKind;
  /** Every known column name, lowercase. */
  names: readonly string[];
}

export type PasteShape = "html" | "tabs" | "pipes" | "lines";

export interface ReadTable {
  rows: Grid;
  /** Whether its first row looks like column names. */
  header: boolean;
}

export interface PasteReading {
  shape: PasteShape;
  tables: ReadTable[];
  /** For lines: how many columns the rows were grouped in, and whether that came from the column names found. */
  columns?: { count: number; fromHeader: boolean };
}

/** The most rows and columns a table is read to: far above any table of behaviors or skills. */
export const MAX_TABLE_ROWS = 500;
export const MAX_TABLE_COLUMNS = 30;

/** A column name as compared: lowercase, no punctuation at its ends, single spaces. */
export function headerKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\xa0\s]+/g, " ")
    .replace(/^[^\p{L}\p{N}%]+|[^\p{L}\p{N}%)]+$/gu, "")
    .replace(/\s*\(s\)$/u, "s")
    .trim();
}

/* ---------- HTML ---------- */

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  bull: "•",
  middot: "·",
  deg: "°",
  frac12: "½",
  times: "×",
  le: "≤",
  ge: "≥",
  copy: "©",
  reg: "®",
  trade: "™",
};

export function decodeHtmlText(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,8}));/g, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? whole;
    const code = dec !== undefined ? Number(dec) : parseInt(hex ?? "", 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** Tags whose start or end is a line break inside a cell. */
const LINE_TAGS = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "pre", "dt", "dd"]);

interface OpenTable {
  rows: Grid;
  /** Rows or cells past the limits were left out. */
  cut: boolean;
  row: string[] | null;
  cell: string | null;
  /** How many columns and rows the cell being read spans. */
  span: { cols: number; rows: number };
  /** Cells from rows above that span into this row: column -> text and rows left. */
  carried: Map<number, { text: string; left: number }>;
}

function attributeNumber(attributes: string, name: string): number {
  const match = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*[\"']?(\\d{1,3})", "i").exec(attributes);
  const value = match ? Number(match[1]) : 1;
  return Number.isFinite(value) && value >= 1 ? Math.min(value, MAX_TABLE_COLUMNS) : 1;
}

/** A cell's text: spaces collapsed within each line, its lines trimmed, empty lines dropped. */
function cellText(raw: string): string {
  return raw
    .split("\n")
    .map((line) => line.replace(/[ \t\r\f\xa0]+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * Every table in the HTML, outermost ones only: a table inside a cell is read into that cell, row by row. Comments, Word's
 * conditional blocks, styles and scripts are left out.
 */
export function tablesFromHtml(html: string): Grid[] {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[(?:if|endif)[^\]]*\]>/gi, "")
    .replace(/<(style|script|head|xml|title)\b[\s\S]*?<\/\1\s*>/gi, "");
  const tables: Grid[] = [];
  let open: OpenTable | null = null;
  let depth = 0;
  const placeCarried = (table: OpenTable) => {
    if (!table.row) return;
    while (table.carried.has(table.row.length)) {
      const column = table.row.length;
      const carried = table.carried.get(column)!;
      table.row.push(carried.text);
      carried.left -= 1;
      if (carried.left <= 0) table.carried.delete(column);
    }
  };
  const endCell = (table: OpenTable) => {
    if (table.cell === null || !table.row) return;
    const text = cellText(decodeHtmlText(table.cell));
    placeCarried(table);
    const at = table.row.length;
    for (let column = 0; column < table.span.cols; column++) {
      table.row.push(column === 0 ? text : "");
      if (table.span.rows > 1) table.carried.set(at + column, { text: column === 0 ? text : "", left: table.span.rows - 1 });
    }
    table.cell = null;
  };
  const endRow = (table: OpenTable) => {
    endCell(table);
    if (!table.row) return;
    placeCarried(table);
    if (table.rows.length >= MAX_TABLE_ROWS || table.row.length > MAX_TABLE_COLUMNS) table.cut = true;
    if (table.rows.length < MAX_TABLE_ROWS) table.rows.push(table.row.slice(0, MAX_TABLE_COLUMNS));
    table.row = null;
  };
  for (const match of cleaned.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g)) {
    if (match[4] !== undefined || match[2] === undefined) {
      if (open && open.cell !== null) open.cell += (match[4] ?? "<").replace(/[\r\n]+/g, " ");
      continue;
    }
    const closing = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attributes = match[3] ?? "";
    if (tag === "table") {
      if (!closing) {
        depth += 1;
        if (depth === 1) open = { rows: [], cut: false, row: null, cell: null, span: { cols: 1, rows: 1 }, carried: new Map() };
        else if (open && open.cell !== null) open.cell += "\n";
      } else if (depth > 0) {
        depth -= 1;
        if (depth === 0 && open) {
          endRow(open);
          if (open.rows.length > 0) tables.push(markCut(open.rows, open.cut));
          open = null;
        } else if (open && open.cell !== null) open.cell = open.cell.replace(/ \/ $/, "") + "\n";
      }
      continue;
    }
    if (!open) continue;
    if (depth > 1) {
      // A table inside a cell: its rows are lines of the cell, its cells parts of a line.
      if (open.cell === null) continue;
      // The separator after a row's last cell goes: "Raw / 12", not "Raw / 12 /".
      if (tag === "tr" && closing) open.cell = open.cell.replace(/ \/ $/, "") + "\n";
      else if ((tag === "td" || tag === "th") && closing) open.cell += " / ";
      else if (tag === "br" || (LINE_TAGS.has(tag) && closing)) open.cell += "\n";
      continue;
    }
    if (tag === "tr") {
      endRow(open);
      if (!closing) open.row = [];
      continue;
    }
    if (tag === "td" || tag === "th") {
      endCell(open);
      if (!closing) {
        if (!open.row) open.row = [];
        open.cell = "";
        open.span = { cols: attributeNumber(attributes, "colspan"), rows: Math.min(attributeNumber(attributes, "rowspan"), MAX_TABLE_ROWS) };
      }
      continue;
    }
    if (open.cell === null) continue;
    if (tag === "br" || LINE_TAGS.has(tag)) open.cell += "\n";
  }
  if (open) {
    endRow(open);
    if (open.rows.length > 0) tables.push(markCut(open.rows, open.cut));
  }
  return tables.map((grid) => markCut(tidy(grid), wasCut(grid))).filter((grid) => grid.length > 0);
}

/* ---------- Tab-separated text ---------- */

/** Tab-separated rows, with Excel's quoting: a cell that starts with a quote runs to its closing quote ("" is one quote). */
export function tableFromTabs(text: string): Grid {
  const rows: Grid = [];
  let cut = false;
  let row: string[] = [];
  let cell = "";
  let i = 0;
  const source = text.replace(/\r\n?/g, "\n");
  let atCellStart = true;
  while (i < source.length) {
    const char = source[i];
    if (atCellStart && char === '"') {
      const end = closingQuote(source, i + 1);
      if (end !== -1) {
        cell += source.slice(i + 1, end).replace(/""/g, '"');
        i = end + 1;
        atCellStart = false;
        continue;
      }
    }
    if (char === "\t") {
      row.push(cell);
      cell = "";
      atCellStart = true;
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      atCellStart = true;
      if (rows.length >= MAX_TABLE_ROWS) {
        cut = source.slice(i + 1).trim() !== "";
        break;
      }
    } else {
      cell += char;
      atCellStart = false;
    }
    i += 1;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return markCut(
    tidy(rows.map((cells) => cells.map(cellText))),
    cut || rows.some((cells) => cells.length > MAX_TABLE_COLUMNS),
  );
}

/** The closing quote of a quoted cell: followed by a tab, a line break or the end. -1 when there is none. */
function closingQuote(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === '"') {
      if (text[i + 1] === '"') {
        i += 2;
        continue;
      }
      const next = text[i + 1];
      return next === undefined || next === "\t" || next === "\n" ? i : -1;
    }
    i += 1;
  }
  return -1;
}

/* ---------- " | " rows (the app's document text) ---------- */

/** A " | " row's cells. A row that starts or ends with "|" had an empty first or last cell (the readers trim each row). */
function pipeCells(line: string): string[] | null {
  if (!/(?:^|\s)\|(?:\s|$)/.test(line)) return null;
  const cells = line.split(/(?:^|\s)\|(?=\s|$)/).map((cell) => cell.trim());
  return cells.length >= 2 ? cells : null;
}

/** The tables in a document's text: runs of two or more lines whose cells are joined by " | ". A cell's paragraphs (" / ") become lines. */
export function tablesFromPipes(text: string): Grid[] {
  const tables: Grid[] = [];
  let run: Grid = [];
  let cut = false;
  const end = () => {
    if (run.length >= 2) tables.push(markCut(tidy(run), cut));
    run = [];
    cut = false;
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const cells = pipeCells(line.trim());
    if (!cells) {
      end();
      continue;
    }
    if (run.length >= MAX_TABLE_ROWS || cells.length > MAX_TABLE_COLUMNS) cut = true;
    if (run.length < MAX_TABLE_ROWS)
      run.push(
        cells.slice(0, MAX_TABLE_COLUMNS).map((cell) =>
          cell
            .split(" / ")
            .map((part) => part.trim())
            .filter(Boolean)
            .join("\n"),
        ),
      );
  }
  end();
  return tables.filter((grid) => grid.length > 0 && grid[0].length >= 2);
}

/* ---------- Lines (a PDF viewer's text) ---------- */

/** The non-empty lines of a text, trimmed. */
export function textLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[\xa0 \t\f]+/g, " ").trim())
    .filter((line) => line !== "");
}

/**
 * The column names at the top of a PDF's lines: one per line ("Behavior", "Definition", ...), or several on the first line
 * ("Behavior Operational Definition Function"), each a known column name. Null when the text does not start with two or more.
 */
export function headerLines(lines: readonly string[], vocabulary: HeaderVocabulary): { names: string[]; used: number } | null {
  const names: string[] = [];
  let used = 0;
  while (used < lines.length && names.length < MAX_TABLE_COLUMNS && vocabulary.fieldOf(lines[used]) !== null) {
    names.push(lines[used]);
    used += 1;
  }
  if (names.length >= 2) return { names, used };
  if (lines.length === 0) return null;
  const inline = splitHeaderLine(lines[0], vocabulary);
  return inline && inline.length >= 2 ? { names: inline, used: 1 } : null;
}

/** A line made only of known column names, split into them (longest names first); null when any part of it is not one. */
export function splitHeaderLine(line: string, vocabulary: HeaderVocabulary): string[] | null {
  const words = line.split(/\s+/).filter(Boolean);
  const maxWords = Math.max(1, ...vocabulary.names.map((name) => name.split(" ").length));
  const out: string[] = [];
  let at = 0;
  while (at < words.length) {
    let found = 0;
    for (let size = Math.min(maxWords, words.length - at); size >= 1; size--) {
      if (vocabulary.fieldOf(words.slice(at, at + size).join(" ")) !== null) {
        found = size;
        break;
      }
    }
    if (found === 0) return null;
    out.push(words.slice(at, at + found).join(" "));
    at += found;
  }
  return out;
}

const FUNCTION_WORDS = /\b(escape|avoidance|attention|tangibles?|access|sensory|automatic|self-stimulat\w*|demand)/i;
const MEASURE_WORDS = /\b(frequency|duration|latency|intensity|rate|count|tally|partial|whole interval|momentary)/i;
const DANGLING = /(?:[,;(\-–/&]|\b(?:and|or|the|a|an|of|to|with|for|in|on|by|at|from|as|that|when|than|without|into|is|are|be|his|her|their))$/i;

const startsLower = (line: string) => /^\p{Ll}/u.test(line) || /^[,;:)\]]/.test(line);
const endsSentence = (line: string) => /[.!?:)]$/.test(line);

/** What it costs to start a cell at this line. */
function startCost(lines: readonly string[], at: number): number {
  let cost = 0;
  if (startsLower(lines[at])) cost += 2;
  if (at > 0 && DANGLING.test(lines[at - 1])) cost += 2;
  return cost;
}

/** What it costs to read this line as the cell above's next line. */
function continueCost(lines: readonly string[], at: number): number {
  if (startsLower(lines[at]) || DANGLING.test(lines[at - 1])) return 0;
  // A short line in capitals with no end punctuation reads as a name: the start of a row more than the rest of a sentence.
  const nameLike = /^\p{Lu}/u.test(lines[at]) && lines[at].split(" ").length <= 5 && !/[.,;:!?]$/.test(lines[at]) ? 1 : 0;
  return (endsSentence(lines[at - 1]) ? 1.5 : 0.8) + nameLike;
}

/** What it costs for these lines to be a cell of a column of this kind. */
function kindCost(kind: CellKind, cell: readonly string[]): number {
  const text = cell.join(" ");
  switch (kind) {
    case "name":
      return (cell.length - 1) * 1.5 + (text.length > 80 ? 1 : 0);
    case "number":
      return (/\d/.test(text) ? 0 : 1) + (cell.length - 1) * 0.6;
    case "function":
      return FUNCTION_WORDS.test(text) ? 0 : 2;
    case "measure":
      return MEASURE_WORDS.test(text) ? 0 : 2;
    case "text":
      return 0;
  }
}

/** Lines a cell may take, at most: a long operational definition wraps on a dozen. */
const MAX_CELL_LINES = 20;

/**
 * A PDF's lines grouped into rows of "kinds.length" cells, each cell one or more lines, at the least cost (dynamic
 * programming): a line that starts in lowercase or follows a dangling word continues the cell above; a column of names takes
 * short cells, a column of numbers cells with a digit, a column of functions cells that name one. The same lines always
 * give the same rows. With fewer lines than columns, one row with what there is.
 */
export function tableFromLines(lines: readonly string[], kinds: readonly CellKind[]): Grid {
  const k = Math.max(1, Math.min(kinds.length, MAX_TABLE_COLUMNS));
  const n = Math.min(lines.length, MAX_TABLE_ROWS * k);
  const cut = lines.length > n;
  if (n === 0) return [];
  if (n < k) return [[...lines.slice(0, n), ...new Array<string>(k - n).fill("")]];
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(k).fill(Infinity));
  const from: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(k).fill(-1));
  best[0][0] = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < k; c++) {
      if (best[i][c] === Infinity) continue;
      let cost = best[i][c] + startCost(lines, i);
      for (let j = i + 1; j <= Math.min(n, i + MAX_CELL_LINES); j++) {
        if (j > i + 1) cost += continueCost(lines, j - 1);
        const total = cost + kindCost(kinds[c] ?? "text", lines.slice(i, j));
        const next = (c + 1) % k;
        // A tie keeps the first reading found (the earlier start), so the same lines always give the same rows.
        if (total < best[j][next] - 1e-9) {
          best[j][next] = total;
          from[j][next] = i;
        }
      }
    }
  }
  if (best[n][0] === Infinity) {
    // No whole number of rows fits within the longest cell: one cell per line, the last row padded.
    const rows: Grid = [];
    for (let i = 0; i < n; i += k) rows.push(Array.from({ length: k }, (_, c) => lines[i + c] ?? ""));
    return markCut(rows, cut);
  }
  const cells: string[] = [];
  let at = n;
  let column = 0;
  while (at > 0) {
    const start = from[at][column];
    // A PDF wraps a cell's text at the column's edge: its lines are one text, joined by a space.
    cells.unshift(lines.slice(start, at).join(" "));
    at = start;
    column = (column - 1 + k) % k;
  }
  const rows: Grid = [];
  for (let i = 0; i < cells.length; i += k) rows.push(cells.slice(i, i + k));
  return markCut(rows, cut);
}

/** A plain list (one short name per line, no sentence): read as one column, not grouped in pairs. */
function looksLikeList(lines: readonly string[]): boolean {
  return lines.length >= 2 && lines.every((line) => line.length <= 60 && line.split(" ").length <= 6 && !/[.!?:;]$/.test(line));
}

/** Text whose lines split on runs of two or more spaces into the same number of cells (some PDF viewers): those rows. */
function tableFromSpacedColumns(text: string): Grid | null {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const split = lines.map((line) => line.split(/ {2,}/));
  const counts = new Map<number, number>();
  for (const cells of split) if (cells.length >= 2) counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
  const [count, times] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [0, 0];
  if (count < 2 || times < Math.max(2, Math.ceil(lines.length * 0.6))) return null;
  return tidy(split.map((cells) => (cells.length === count ? cells : [cells.join(" "), ...new Array<string>(count - 1).fill("")])));
}

/* ---------- The paste ---------- */

/** Whether a row looks like column names: at least half of its filled cells, and at least one, are known names. */
export function looksLikeHeader(row: readonly string[], vocabulary: HeaderVocabulary): boolean {
  const filled = row.filter((cell) => cell.trim() !== "");
  if (filled.length === 0) return false;
  const known = filled.filter((cell) => vocabulary.fieldOf(cell) !== null).length;
  return known >= 1 && known * 2 >= filled.length;
}

/**
 * What the BCBA pasted, read into tables: the clipboard's HTML when it has a table, else its text, as tab-separated rows, " | "
 * rows, columns spaced apart, or a PDF viewer's lines (grouped in "columns" cells per row when given, else as many as the
 * column names found, else two).
 */
export function readPaste(paste: { html?: string | null; text: string }, vocabulary: HeaderVocabulary, columns?: number): PasteReading {
  const withHeader = (rows: Grid): ReadTable => ({ rows, header: rows.length > 0 && looksLikeHeader(rows[0], vocabulary) });
  if (columns === undefined) {
    if (paste.html && /<t[dh][\s>]/i.test(paste.html)) {
      const tables = tablesFromHtml(paste.html);
      if (tables.length > 0) return { shape: "html", tables: tables.map(withHeader) };
    }
    if (/\t/.test(paste.text)) {
      const rows = tableFromTabs(paste.text);
      if (rows.length > 0 && rows.some((row) => row.length >= 2)) return { shape: "tabs", tables: [withHeader(rows)] };
    }
    const pipes = tablesFromPipes(paste.text);
    if (pipes.length > 0) return { shape: "pipes", tables: pipes.map(withHeader) };
    const spaced = tableFromSpacedColumns(paste.text);
    if (spaced) return { shape: "tabs", tables: [withHeader(spaced)] };
  }
  const lines = textLines(paste.text);
  if (lines.length === 0) return { shape: "lines", tables: [], columns: { count: columns ?? 2, fromHeader: false } };
  const header = headerLines(lines, vocabulary);
  const count = Math.max(1, Math.min(columns ?? header?.names.length ?? (looksLikeList(lines) ? 1 : 2), MAX_TABLE_COLUMNS));
  const names = header ? Array.from({ length: count }, (_, index) => header.names[index] ?? "") : null;
  const kinds: CellKind[] = Array.from({ length: count }, (_, index) => {
    const field = names && names[index] ? vocabulary.fieldOf(names[index]) : null;
    return field ? vocabulary.kindOf(field) : index === 0 ? "name" : "text";
  });
  const body = tableFromLines(header ? lines.slice(header.used) : lines, kinds);
  const rows = markCut(names ? [names, ...body] : body, wasCut(body));
  return { shape: "lines", tables: rows.length > 0 ? [{ rows, header: names !== null }] : [], columns: { count, fromHeader: header !== null && header.names.length === count } };
}

/**
 * Rows with nothing in them dropped, and columns with nothing in them in any row. A row keeps its own length: one shorter
 * than the others (a document's row that lost a cell) is not padded here, so the preview can ask the BCBA to check it (rowIsShort).
 */
function tidy(rows: Grid): Grid {
  const kept = rows.filter((row) => row.some((cell) => cell.trim() !== ""));
  const width = Math.min(MAX_TABLE_COLUMNS, Math.max(0, ...kept.map((row) => row.length)));
  const used = Array.from({ length: width }, (_, column) => kept.some((row) => (row[column] ?? "").trim() !== ""));
  return kept.map((row) => row.slice(0, width).filter((_, column) => used[column]));
}

/** How many columns a table has: its longest row. */
export function tableWidth(rows: Grid): number {
  return Math.max(0, ...rows.map((row) => row.length));
}

/** A row with fewer cells than the table: a cell of it may have been lost, so its values may sit in the wrong columns. */
export function rowIsShort(row: readonly string[], rows: Grid): boolean {
  return row.length < tableWidth(rows);
}

/** Tables a reader stopped short of reading whole (past MAX_TABLE_ROWS rows or MAX_TABLE_COLUMNS columns). */
const CUT_TABLES = new WeakSet<Grid>();

/** Whether a reader left part of this table out: the preview says so. */
export function wasCut(rows: Grid): boolean {
  return CUT_TABLES.has(rows);
}

function markCut(rows: Grid, cut: boolean): Grid {
  if (cut) CUT_TABLES.add(rows);
  return rows;
}
