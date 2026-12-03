/*
 * A Word document's text, from the simple HTML mammoth makes of it (owner's decision for the stable 1.0, task 6): plain text the
 * de-identification reads like a pasted text, with the document's structure kept readable:
 * - a heading starts with "#" marks, one per level ("## Background"), on a paragraph of its own;
 * - a list item keeps its bullet ("- ") or its number ("2. "), two spaces of indent per level of nesting; a line break inside an
 *   item continues it on the next line with that indent only;
 * - a table keeps one line per row, its cells joined by " | " as the PDF text does (src/main/pdf-text/layout.ts); a cell's
 *   paragraphs are joined by " / ", and a table inside a cell is read the same way, row after row;
 * - one line break between paragraphs, headings, lists and tables, as Word itself puts on the clipboard when its text is
 *   copied as plain text, so a document's text reads as the same text pasted would; a line break inside a paragraph stays one.
 * Pictures, footnote back-links ("↑") and every attribute are left out. Only mammoth's output is read here, never HTML from
 * anywhere else: its tags are a small known set, always closed, its text escaped with &amp; &lt; &gt; &quot;. A tag this does not
 * know is read for its text. Pure functions: tested without mammoth.
 */

interface Element {
  tag: string;
  attributes: string;
  children: Node[];
}
type Node = Element | string;

const VOID = new Set(["br", "img", "hr", "col", "wbr"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u{A0}" };

/** The text of HTML escapes: the named ones mammoth writes, and numeric ones. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]{2,6}));/gu, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name] ?? whole;
    const code = dec !== undefined ? Number(dec) : parseInt(hex ?? "", 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** mammoth's HTML as a tree. A closing tag with no opening one is ignored; one left open is closed at the end. */
export function parseHtml(html: string): Element {
  const root: Element = { tag: "#root", attributes: "", children: [] };
  const stack: Element[] = [root];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</gu)) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined || m[2] === undefined) {
      top.children.push(decodeEntities(m[4] ?? "<"));
      continue;
    }
    const tag = m[2].toLowerCase();
    if (m[1] === "/") {
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const element: Element = { tag, attributes: m[3] ?? "", children: [] };
    top.children.push(element);
    if (!VOID.has(tag) && !/\/\s*$/u.test(element.attributes)) stack.push(element);
  }
  return root;
}

const BLOCK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "div", "blockquote", "pre", "dl", "hr"]);
const attribute = (element: Element, name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "u").exec(element.attributes)?.[1] ?? null;

/**
 * A note's mark ("[1]", a link to a footnote, an endnote or a comment) and the link back to it ("↑" at the end of the note): not
 * text of the document. The mark is dropped (review of task 6): mammoth writes it where Word puts it, which can be inside a word
 * or a number ("Jan[1]vier", "01/09/[1]2021"), and left there it would cut a value in two; the note itself is still read, at the end.
 */
function isNoteLink(element: Element): boolean {
  return element.tag === "a" && /^#(?:footnote|endnote|comment)-(?:ref-)?[\w-]+$/u.test(attribute(element, "href") ?? "");
}

/** The inline text of these nodes: line breaks kept, pictures left out. */
function inline(nodes: readonly Node[]): string {
  let out = "";
  for (const node of nodes) {
    if (typeof node === "string") out += node;
    else if (node.tag === "br") out += "\n";
    else if (node.tag === "img" || isNoteLink(node)) continue;
    else if (BLOCK.has(node.tag) || node.tag === "li" || node.tag === "tr") out += "\n" + blocks(node.children, 0).join("\n") + "\n";
    else out += inline(node.children);
  }
  return out;
}

/** A paragraph's lines: spaces at their ends dropped, runs of spaces kept as Word wrote them, empty lines dropped. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t\u{A0}]+$/u, "").replace(/^[ \u{A0}]+/u, ""))
    .filter((line) => line.trim() !== "");
}

/** A list's lines: each item's bullet or number, its text, then its nested lists one level in. */
function list(element: Element, depth: number): string[] {
  const out: string[] = [];
  const ordered = element.tag === "ol";
  let number = Number(attribute(element, "start") ?? "1");
  if (!Number.isSafeInteger(number)) number = 1;
  for (const item of element.children) {
    if (typeof item === "string") continue;
    if (item.tag !== "li") {
      out.push(...blocks([item], depth));
      continue;
    }
    const own: Node[] = [];
    const nested: Element[] = [];
    for (const child of item.children) {
      if (typeof child !== "string" && (child.tag === "ul" || child.tag === "ol")) nested.push(child);
      else own.push(child);
    }
    const indent = "  ".repeat(depth);
    const mark = ordered ? `${number++}. ` : "- ";
    const text = lines(own.map((n) => (typeof n === "string" ? n : n.tag === "p" ? inline(n.children) + "\n" : inline([n]))).join(""));
    if (text.length === 0) out.push(indent + mark.trimEnd());
    text.forEach((line, i) => out.push((i === 0 ? indent + mark : indent) + line));
    for (const child of nested) out.push(...list(child, depth + 1));
  }
  return out;
}

/** A cell's text on one line: its paragraphs, list items and inner rows joined by " / ". */
function cell(element: Element): string {
  return blocks(element.children, 0)
    .flatMap((block) => block.split("\n"))
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" / ");
}

/** A table's lines: one per row, cells joined by " | ". Rows inside thead, tbody and tfoot are read in order. */
function tableRows(element: Element): string[] {
  const out: string[] = [];
  for (const child of element.children) {
    if (typeof child === "string") continue;
    if (child.tag === "tr") {
      const cells = child.children.filter((c): c is Element => typeof c !== "string" && (c.tag === "td" || c.tag === "th")).map(cell);
      if (cells.some((c) => c !== "")) out.push(cells.join(" | ").trim());
    } else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot") out.push(...tableRows(child));
  }
  return out;
}

/** The blocks of these nodes, each a paragraph, a heading, a list or a table (several lines for the last two). */
function blocks(nodes: readonly Node[], depth: number): string[] {
  const out: string[] = [];
  let pending: Node[] = [];
  const flush = () => {
    const text = lines(inline(pending)).join("\n");
    if (text !== "") out.push(text);
    pending = [];
  };
  for (const node of nodes) {
    if (typeof node === "string" || !(BLOCK.has(node.tag) || node.tag === "li" || node.tag === "tr")) {
      pending.push(node);
      continue;
    }
    flush();
    const heading = /^h([1-6])$/u.exec(node.tag);
    if (heading) {
      const text = lines(inline(node.children)).join(" ");
      if (text !== "") out.push("#".repeat(Number(heading[1])) + " " + text);
    } else if (node.tag === "ul" || node.tag === "ol") {
      const items = list(node, depth);
      if (items.length > 0) out.push(items.join("\n"));
    } else if (node.tag === "table") {
      const rows = tableRows(node);
      if (rows.length > 0) out.push(rows.join("\n"));
    } else if (node.tag === "hr") {
      continue;
    } else if (node.tag === "p" || node.tag === "pre") {
      const text = lines(inline(node.children)).join("\n");
      if (text !== "") out.push(text);
    } else {
      out.push(...blocks(node.children, depth));
    }
  }
  flush();
  return out;
}

/** The plain text of mammoth's HTML: one block after another, a line break between them. */
export function htmlToText(html: string): string {
  return blocks(parseHtml(html).children, 0).join("\n");
}
