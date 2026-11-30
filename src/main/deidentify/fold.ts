/*
 * Folding: a lowercase, accent-free, compatibility-normalized copy of a text that still
 * knows where each of its characters came from, so a match found in the copy maps back
 * to the exact original span. "Lucía", "LUCIA", "lucia", "Ｌｕｃｉａ" (fullwidth) and "Soﬁa"
 * (with the "ﬁ" ligature) fold to plain lowercase letters; typographic apostrophes and
 * dashes fold to "'" and "-"; invisible format characters (a soft hyphen, a zero-width
 * joiner, a word joiner) and stray combining marks fold to nothing; an HTML character
 * reference pasted with a text ("Luc&iacute;a", "&#237;") and a percent-encoded URL
 * character ("Mat%C3%A9o") fold to their letter; a Cyrillic or Greek letter that looks
 * Latin ("Valeriа" with a Cyrillic а) folds to the Latin one; a decimal digit of another script
 * ("٣") folds to its ASCII digit.
 *
 * Review round 10: every line break (CR, CRLF, VT, FF, NEL, U+2028, U+2029) folds to one "\n", so every
 * reader sees one kind; inside a double-quoted run on one line (a JSON string), a JSON escape folds to the
 * character it stands for ("Monte-\\nnegro" in the case map's JSON reads "Monte-⏎negro"; an escaped soft
 * hyphen is a soft hyphen, an escaped "S" an "s"); an inline HTML tag inside a word folds to nothing
 * ("Monte<b>negro</b>"), a tag that breaks a line to a line break; small-capital letters ("Sᴀɴᴛɪ") fold to their letter.
 */

export interface Folded {
  /** The folded text. */
  text: string;
  /** For each folded character, the index of the original character it came from. */
  from: number[];
  /** For each folded character, the index just after that original character. */
  to: number[];
}

const APOSTROPHES = /[\u{2018}\u{2019}\u{02BC}\u{0060}\u{00B4}\u{FF07}]/u;
const DASHES = /[\u{2010}-\u{2015}\u{2043}\u{2212}\u{FE58}\u{FE63}\u{FF0D}]/u;
const SPACES = /[\u{00A0}\u{2000}-\u{200A}\u{202F}\u{205F}\u{3000}]/u;
/** Format characters (soft hyphen, zero-width space and joiners, word joiner, bidi marks...): invisible, so they never split a name. */
// Private-use and control characters too, other than tab and line breaks: PDF.js gives them for glyphs with no Unicode mapping
// ("Del" + U+E001 + "mas", a NUL inside a word; review round 16, M7).
// The Braille blank and the Hangul fillers draw nothing either (review round 17, nit).
const INVISIBLE = /[\p{Cf}\p{Co}\u{2800}\u{3164}\u{115F}\u{1160}\u{FFA0}]/u;
/** A control character other than a tab or a line break (by its code, as the linter wants no control character in a regex). */
const isControl = (code: number) => code < 9 || (code > 13 && code < 32) || (code >= 127 && code <= 159);

/** The named character references a clinician's pasted text can carry. */
const ENTITIES: Record<string, string> = {
  amp: "&", nbsp: " ", quot: '"', apos: "'", lt: "<", gt: ">",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", uuml: "ü",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", Uuml: "Ü",
  agrave: "à", egrave: "è", ccedil: "ç", ordf: "ª", ordm: "º", rsquo: "'", lsquo: "'", ndash: "-", mdash: "-", shy: "",
};
const ENTITY = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));/u;
/** One or more percent-encoded bytes: "%C3%A9". */
const PERCENT = /^(?:%[0-9A-Fa-f]{2})+/u;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Cyrillic and Greek letters drawn like Latin ones, folded to the Latin letter (lowercase). */
const HOMOGLYPHS: Record<string, string> = {
  "\u{0430}": "a", "\u{0435}": "e", "\u{043E}": "o", "\u{0440}": "p", "\u{0441}": "c", "\u{0443}": "y", "\u{0445}": "x",
  "\u{0456}": "i", "\u{0458}": "j", "\u{0455}": "s", "\u{04CF}": "l", "\u{0501}": "d", "\u{051B}": "q", "\u{051D}": "w",
  // Lowercase forms of Cyrillic capitals drawn like Latin ones: М, Н, Т, К, В.
  "\u{043C}": "m", "\u{043D}": "h", "\u{0442}": "t", "\u{043A}": "k", "\u{0432}": "b",
  // Greek, by the Latin letter the capital looks like: Ο, Α, Ε, Ι, Κ, Ν, Ρ, Τ, Υ, Χ, Β, Ζ, Η, Μ.
  "\u{03BF}": "o", "\u{03B1}": "a", "\u{03B5}": "e", "\u{03B9}": "i", "\u{03BA}": "k", "\u{03BD}": "n", "\u{03C1}": "p", "\u{03C4}": "t", "\u{03C5}": "y", "\u{03C7}": "x",
  "\u{03B2}": "b", "\u{03B6}": "z", "\u{03B7}": "h", "\u{03BC}": "m",
  // Dotless i, and Cherokee letters drawn like Latin capitals, with their lowercase forms (review round 11, M6).
  "\u{131}": "i", "\u{13A1}": "r", "\u{AB71}": "r", "\u{13A2}": "t", "\u{AB72}": "t", "\u{13A5}": "i", "\u{AB75}": "i", "\u{13AA}": "a", "\u{AB7A}": "a", "\u{13AB}": "j", "\u{AB7B}": "j", "\u{13AC}": "e", "\u{AB7C}": "e", "\u{13B3}": "w", "\u{AB83}": "w", "\u{13B7}": "m", "\u{AB87}": "m", "\u{13BB}": "h", "\u{AB8B}": "h", "\u{13C3}": "z", "\u{AB93}": "z", "\u{13CB}": "g", "\u{AB9B}": "g", "\u{13D9}": "v", "\u{ABA9}": "v", "\u{13DA}": "s", "\u{ABAA}": "s", "\u{13DE}": "l", "\u{ABAE}": "l", "\u{13DF}": "c", "\u{ABAF}": "c", "\u{13E2}": "p", "\u{ABB2}": "p", "\u{13E6}": "k", "\u{ABB6}": "k", "\u{13F4}": "b",
  // Small capitals, which NFKC leaves alone (review round 10, M16).
  "\u{1D00}": "a", "\u{0299}": "b", "\u{1D04}": "c", "\u{1D05}": "d", "\u{1D07}": "e", "\u{A730}": "f", "\u{0262}": "g", "\u{029C}": "h", "\u{026A}": "i",
  "\u{1D0A}": "j", "\u{1D0B}": "k", "\u{029F}": "l", "\u{1D0D}": "m", "\u{0274}": "n", "\u{1D0F}": "o", "\u{1D18}": "p", "\u{A7AF}": "q", "\u{0280}": "r",
  "\u{A731}": "s", "\u{1D1B}": "t", "\u{1D1C}": "u", "\u{1D20}": "v", "\u{1D21}": "w", "\u{028F}": "y", "\u{1D22}": "z",
};

/** Letterlike symbols (U+2100 to U+214F) and the squared "c/o", whose NFKC forms are letters. */
const LETTERLIKE = /[\u{2100}-\u{214F}\u{33C7}\u{33C2}\u{33D8}\u{33DA}]/u;
/** Every line break folds to one "\n" (CRLF as one). */
const LINE_BREAK = /[\n\r\v\f\u{85}\u{2028}\u{2029}]/u;
/**
 * Markup, read two ways (review round 15, M1 to M5). In the plain fold every tag by its syntax, namespaced ones included
 * ("<span class=…>", "<nobr>", "<o:p>", "<w:t>"), folds to nothing inside a word, or to a line break for a block tag, and so do
 * comments, CDATA markers and XML declarations; escaped markup ("&lt;b&gt;") is decoded first, and paired Markdown emphasis inside
 * a word ("**Jéré**mie") folds to nothing. In the text fold markup is text, so a value inside angle brackets or an attribute
 * ("<Carolina Sarmiento>", title="…") is read. The engine reads both and keeps every span either finds.
 */
const ANY_TAG = /^<\/?([A-Za-z][\w:.-]{0,30})((?:\s+[\w:.@-]+(?:\s*=\s*(?:"[^"\n]{0,400}"|'[^'\n]{0,400}'|[^\s"'<>=`]{1,200}))?){0,40})\s*\/?>/u;
const COMMENT = /^<!--[\s\S]{0,4000}?-->/u;
const CDATA = /^(?:<!\[CDATA\[|\]\]>)/u;
const DECLARATION = /^<[?!][^<>\n]{0,200}>/u;
const CELL_TAGS = new Set(["td", "th", "w:tc"]);
const BLOCK_TAGS = new Set(["p", "div", "br", "hr", "td", "th", "tr", "table", "thead", "tbody", "tfoot", "li", "ul", "ol", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "section", "article", "header", "footer", "img", "center", "caption", "html", "body", "head", "title", "label", "input", "nav", "main", "aside", "figure", "figcaption", "w:p", "w:br", "w:cr", "w:tab", "w:tc", "w:tr", "text:p", "text:h"]);
/**
 * Paired Markdown emphasis on one line (bold italic, highlight and code marks too): the delimiters, when a letter or a digit
 * touches one from outside, or a hyphen joins it to one ("***Opa***-locka"; the fixed set, 2026-11-30), fold to nothing.
 */
const EMPHASIS = /(\*\*\*|\*\*|__|~~|==|\*|_|\x60)(?=[^\s*_~=\x60])[^\n]{0,80}?[^\s*_~=\x60\\]\1/gu;
/** A backslash escape read anywhere in the plain fold: four hex digits after "u", two after "x" (not a quote or a backslash). */
const BACKSLASH_HEX = /^\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))/u;
/** A JSON escape: one character, or a backslash-u escape of four hex digits (a surrogate pair as one). */
const JSON_ESCAPE = /^\\(?:u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|(["\\/bfnrt]))/u;
const ESCAPED: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "", f: "\n", n: "\n", r: "\n", t: "\t" };

/** The character a JSON escape at `text[i]` stands for, and its length (an escaped CRLF as one line break). */
function jsonEscapeAt(text: string, i: number): { value: string; length: number } | null {
  const m = JSON_ESCAPE.exec(text.slice(i, i + 12));
  if (!m) return null;
  if (m[4] !== undefined) {
    if (m[4] === "r" && text.startsWith("\\n", i + 2)) return { value: "\n", length: 4 };
    return { value: ESCAPED[m[4]], length: 2 };
  }
  const value = m[1] !== undefined ? String.fromCharCode(parseInt(m[1], 16), parseInt(m[2], 16)) : String.fromCharCode(parseInt(m[3], 16));
  return { value: LINE_BREAK.test(value) ? "\n" : value, length: m[0].length };
}

/** Folded forms of the characters met so far: most texts use a few hundred distinct ones. */
const FOLDED = new Map<string, string>();

/** One character folded: compatibility form, lowercase, accents removed. */
export function foldChar(ch: string): string {
  const code = ch.charCodeAt(0);
  // Plain ASCII: only capitals change (and the backtick, an apostrophe); a control character other than a tab or a line break is
  // nothing (review round 16, M7).
  if (ch.length === 1 && isControl(code)) return "";
  if (ch.length === 1 && code < 128) return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : code === 96 ? "'" : ch;
  const known = FOLDED.get(ch);
  if (known !== undefined) return known;
  const folded = foldUncached(ch);
  if (FOLDED.size < 50_000) FOLDED.set(ch, folded);
  return folded;
}

/** The zero of each Unicode block of decimal digits NFKC leaves alone (Arabic-Indic, Devanagari, Bengali, Thai...). */
const DIGIT_ZEROS = [0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0de6, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x17e0, 0x1810];

function foldUncached(ch: string): string {
  // A decimal digit of another script reads as its ASCII digit: "٠٣/١٤/٢٠٢٠".
  const code = ch.codePointAt(0)!;
  for (const zero of DIGIT_ZEROS) if (code >= zero && code <= zero + 9) return String(code - zero);
  if (APOSTROPHES.test(ch)) return "'";
  if (DASHES.test(ch)) return "-";
  if (SPACES.test(ch)) return " ";
  if (INVISIBLE.test(ch) || (ch.length === 1 && isControl(ch.charCodeAt(0)))) return "";
  // A letterlike symbol whose compatibility form is letters ("™", "℠", "℡", "№", "㏇") is no part of a word: a separator
  // ("Thiago™", "Nadège№1"; review round 12, M8). "ª" and "º" stay, for "1º" and "2ª".
  if (LETTERLIKE.test(ch)) return " ";
  const compatible = ch.normalize("NFKC");
  let out = "";
  for (const c of compatible) {
    if (APOSTROPHES.test(c)) out += "'";
    else if (DASHES.test(c)) out += "-";
    else if (SPACES.test(c)) out += " ";
    else {
      const lower = c.toLowerCase();
      out += HOMOGLYPHS[lower] ?? lower.normalize("NFD").replace(/\p{M}/gu, "").replace(/\u{00DF}/gu, "ss");
    }
  }
  return out;
}

/** The text a run of percent-encoded bytes at `text[i]` stands for (valid UTF-8 only), and its length. */
function percentAt(text: string, i: number): { value: string; length: number } | null {
  const m = PERCENT.exec(text.slice(i, i + 48));
  if (!m) return null;
  const bytes = new Uint8Array(m[0].length / 3);
  for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(m[0].slice(k * 3 + 1, k * 3 + 3), 16);
  try {
    return { value: UTF8.decode(bytes), length: m[0].length };
  } catch {
    return null;
  }
}

/** The character an HTML reference at `text[i]` stands for, and its length. */
function entityAt(text: string, i: number, depth = 0): { value: string; length: number } | null {
  const one = entityOnce(text, i);
  // "&amp;eacute;": an escaped reference, up to two levels (review round 15, M6).
  if (one && one.value === "&" && depth === 0) {
    const next = entityAt("&" + text.slice(i + one.length, i + one.length + 12), 0, 1);
    if (next) return { value: next.value, length: one.length + next.length - 1 };
  }
  return one;
}

function entityOnce(text: string, i: number): { value: string; length: number } | null {
  const m = ENTITY.exec(text.slice(i, i + 12));
  if (m) {
    if (m[3] !== undefined) return m[3] in ENTITIES ? { value: ENTITIES[m[3]], length: m[0].length } : null;
    const code = m[1] !== undefined ? Number(m[1]) : parseInt(m[2], 16);
    if (!Number.isFinite(code) || code < 32 || code > 0x10ffff) return null;
    return { value: String.fromCodePoint(code), length: m[0].length };
  }
  // Without the ";", as HTML allows: a numeric reference, or a legacy name of a letter or a sign ("&eacuter", "&#232ge").
  const numeric = /^&#(?:(\d{2,7})|[xX]([0-9a-fA-F]{2,6}))/u.exec(text.slice(i, i + 12));
  if (numeric) {
    const code = numeric[1] !== undefined ? Number(numeric[1]) : parseInt(numeric[2], 16);
    return Number.isFinite(code) && code >= 32 && code <= 0x10ffff ? { value: String.fromCodePoint(code), length: numeric[0].length } : null;
  }
  const named = /^&([A-Za-z]{2,8})/u.exec(text.slice(i, i + 10));
  if (!named) return null;
  for (let k = named[1].length; k >= 2; k--) {
    const name = named[1].slice(0, k);
    if (LEGACY.has(name) && name in ENTITIES) return { value: ENTITIES[name], length: k + 1 };
  }
  return null;
}

/** The references HTML reads without a ";": accented letters and the usual signs. */
const LEGACY = new Set(
  `amp lt gt quot nbsp copy reg aacute eacute iacute oacute uacute yacute Aacute Eacute Iacute Oacute Uacute Yacute agrave egrave igrave
  ograve ugrave Agrave Egrave Igrave Ograve Ugrave acirc ecirc icirc ocirc ucirc Acirc Ecirc Icirc Ocirc Ucirc auml euml iuml ouml uuml yuml
  Auml Euml Iuml Ouml Uuml atilde ntilde otilde Atilde Ntilde Otilde ccedil Ccedil aring Aring aelig AElig oslash Oslash szlig`.split(/\s+/u),
);

/**
 * The plain fold's first pass (review round 15, M4, M6): escaped markup ("&lt;b&gt;", "&amp;lt;b&amp;gt;") decoded to its "<" and
 * ">", and backslash escapes of a code, a "u" and four hex digits or an "x" and two, read anywhere (a Python dict, a log line),
 * with the position map. Other references are read by the fold itself.
 */
function decodeMarkup(original: string): { text: string; from: number[]; to: number[]; changed: boolean } {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  let changed = false;
  for (let i = 0; i < original.length; ) {
    const c = original[i];
    let value: string | null = null;
    let length = 1;
    if (c === "&") {
      const entity = entityAt(original, i);
      if (entity && (entity.value === "<" || entity.value === ">")) [value, length] = [entity.value, entity.length];
    } else if (c === "\\") {
      const m = BACKSLASH_HEX.exec(original.slice(i, i + 6));
      const code = m ? parseInt(m[1] ?? m[2], 16) : -1;
      if (m && code >= 32 && code !== 0x22 && code !== 0x5c) [value, length] = [String.fromCharCode(code), m[0].length];
    }
    if (value === null) [value, length] = [c, 1];
    else changed = true;
    text += value;
    from.push(i);
    to.push(i + length);
    i += length;
  }
  return { text, from, to, changed };
}

/** Folds a string with no position map: for comparing values. */
export function foldString(text: string): string {
  return fold(text.normalize("NFC")).text;
}

/**
 * Folds `original` (which should already be NFC) keeping the position map. `markup: "plain"` (the default) reads the text with
 * its markup removed; `"text"` reads markup as text. `stripped` says whether the plain fold removed any markup, so whether the
 * text fold reads anything more.
 */
export function fold(original: string, options: { markup?: "plain" | "text" } = {}): Folded & { stripped: boolean } {
  if ((options.markup ?? "plain") === "text") return { ...foldPass(original, false), stripped: false };
  const decoded = decodeMarkup(original);
  const pass = foldPass(decoded.text, true);
  if (!decoded.changed) return pass;
  return {
    text: pass.text,
    from: pass.from.map((k) => decoded.from[k]),
    to: pass.to.map((k) => decoded.to[k - 1]),
    stripped: true,
  };
}

function foldPass(original: string, plain: boolean): Folded & { stripped: boolean } {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  let stripped = false;
  // Markdown emphasis delimiters inside a word, folded to nothing in the plain fold.
  const emphasis = new Set<number>();
  if (plain && /[*_~=\x60]/u.test(original)) {
    const word = (k: number) => /[\p{L}\p{N}]/u.test(original[k] ?? "");
    for (const m of original.matchAll(EMPHASIS)) {
      const open = m.index;
      const close = m.index + m[0].length - m[1].length;
      const after = close + m[1].length;
      if (!word(open - 1) && !word(after) && !(original[open - 1] === "-" && word(open - 2)) && !(original[after] === "-" && word(after + 1))) continue;
      for (let k = 0; k < m[1].length; k++) emphasis.add(open + k).add(close + k);
    }
  }
  let i = 0;
  // Inside a double-quoted run on one line: a JSON string, whose escapes are read.
  let quoted = false;
  let inQuery = false;
  while (i < original.length) {
    let length: number;
    let folded: string;
    const c = original[i];
    const escape = quoted && c === "\\" ? jsonEscapeAt(original, i) : null;
    const window = c === "<" && plain ? original.slice(i, i + 4200) : "";
    const markup = window ? (COMMENT.exec(window) ?? DECLARATION.exec(window) ?? CDATA.exec(window)) : c === "]" && plain ? CDATA.exec(original.slice(i, i + 3)) : null;
    const tag = window && !markup ? ANY_TAG.exec(window) : null;
    const entity = escape ?? (c === "&" ? entityAt(original, i) : c === "%" ? percentAt(original, i) : null);
    if (c === "\r" && original[i + 1] === "\n") {
      length = 2;
      folded = "\n";
      quoted = false;
    } else if (LINE_BREAK.test(c)) {
      length = 1;
      folded = "\n";
      quoted = false;
    } else if ((c === "ª" || c === "º") && /\p{L}/u.test(original[i - 1] ?? "")) {
      // After a letter, "ª" and "º" are no ordinal: a separator ("Ximenaª"); after a digit they stay ("1º", "2ª").
      length = 1;
      folded = " ";
    } else if (markup) {
      length = markup[0].length;
      folded = "";
      stripped = true;
    } else if (tag) {
      length = tag[0].length;
      // A table cell opens as a PDF row's cell does, " | ", so a cell after a label is read in its context ("<td>Unit</td><td>12C</td>";
      // review round 16, M10); a row or another block breaks the line.
      const name = tag[1].toLowerCase();
      folded = (name === "td" || name === "th" || name === "w:tc") && !tag[0].startsWith("</") ? " | " : BLOCK_TAGS.has(name) && !CELL_TAGS.has(name) ? "\n" : "";
      stripped = true;
    } else if (c === "+" && inQuery && /[\p{L}\p{N}]/u.test(original[i - 1] ?? "") && /[\p{L}\p{N}]/u.test(original[i + 1] ?? "")) {
      // A space in a URL's query, in both readings: "?q=15402+NW+7th+Ct" (review round 16, M10).
      length = 1;
      folded = " ";
    } else if (plain && c === "=" && /^\r?\n/u.test(original.slice(i + 1, i + 3)) && /[\p{L}\p{N}]/u.test(original[i - 1] ?? "") && /[\p{L}\p{N}]/u.test(original[i + (original[i + 1] === "\r" ? 3 : 2)] ?? "")) {
      // A soft line break left inside a word or a number ("Lov=⏎aas"): nothing, the word read whole (review round 17, S2).
      length = original[i + 1] === "\r" ? 3 : 2;
      folded = "";
      stripped = true;
    } else if (plain && !quoted && c === "\\" && /\p{L}/u.test(original[i - 1] ?? "") && /\p{L}/u.test(original[i + 1] ?? "")) {
      // A backslash between two letters ("Jan\vier"): nothing in the plain reading, the word read whole; the text reading still reads
      // it as written, so a Windows path is read both ways (the fixed set, 2026-11-30).
      length = 1;
      folded = "";
      stripped = true;
    } else if (plain && c === "\u{FFFD}" && /\p{L}/u.test(original[i - 1] ?? "") && /\p{L}/u.test(original[i + 1] ?? "")) {
      // A replacement character added between two letters: nothing in the plain reading; the text reading keeps it, where it may stand
      // for a letter PDF.js could not map (review round 16, M7; the fixed set, 2026-11-30).
      length = 1;
      folded = "";
      stripped = true;
    } else if (plain && quoted && c === '"' && /\p{L}/u.test(original[i - 1] ?? "") && /^"[ \t]*\+[ \t]*"(?=\p{L})/u.test(original.slice(i, i + 12))) {
      // Two strings joined in code between letters ('"Del" + "mas"'): nothing, the word read whole (the fixed set, 2026-11-30).
      length = /^"[ \t]*\+[ \t]*"/u.exec(original.slice(i, i + 12))![0].length;
      folded = "";
      stripped = true;
    } else if (plain && !quoted && c === "\\" && /^[_*~`#[\]()]/u.test(original[i + 1] ?? "") && /\p{L}/u.test(original[i - 1] ?? "")) {
      // A Markdown escape inside a word ("ABA\_Intake", "Del\_mas"): an escaped underscore between letters is nothing, the word
      // read whole; another escape's backslash is nothing (review round 18, S1).
      // An escaped emphasis mark between letters ("Ab\*ril") is nothing too (the fixed set, 2026-11-30).
      const underscore = /[_*~]/u.test(original[i + 1]) && /\p{L}/u.test(original[i + 2] ?? "");
      length = underscore ? 2 : 1;
      folded = "";
      stripped = true;
    } else if (emphasis.has(i)) {
      length = 1;
      folded = "";
      stripped = true;
    } else if (escape && original[i + 1] === "u" && /\p{L}/u.test(escape.value) && /\p{L}/u.test(original[i + escape.length] ?? "")) {
      // A letter written as a JSON escape glued to the next word (an escaped "e" acute before "Hialeah"): read as written in the plain
      // reading, and as a word boundary in the text reading, so the word after it is read alone (the fixed set, 2026-11-30).
      length = escape.length;
      folded = plain ? foldChar(escape.value) : " ";
      stripped = true;
    } else if (entity) {
      length = entity.length;
      folded = [...entity.value].map((ch) => (LINE_BREAK.test(ch) ? "\n" : foldChar(ch))).join("");
    } else {
      if (c === '"') quoted = !quoted;
      const ch = String.fromCodePoint(original.codePointAt(i)!);
      length = ch.length;
      folded = foldChar(ch);
    }
    for (let k = 0; k < folded.length; k++) {
      from.push(i);
      to.push(i + length);
    }
    // Inside a URL's query: from a "?" after a link's start, to the next space or quote.
    if (/[\s"'<>]/u.test(c)) inQuery = false;
    else if (c === "?" && /(?:https?:\/\/|www\.)\S*$/u.test(original.slice(Math.max(0, i - 200), i))) inQuery = true;
    text += folded;
    i += length;
  }
  return { text, from, to, stripped };
}

/** The original range of the folded range [start, end). */
export function originalRange(folded: Folded, start: number, end: number): [number, number] {
  return [folded.from[start], folded.to[end - 1]];
}
