/*
 * The input boundary (the owner's decision of 2026-11-29): text that looks raw or encoded is never sent. HTML or XML source,
 * HTML references, HTML inside JSON strings, RTF, transfer encodings (quoted-printable, MIME words, base64 runs, percent
 * encoding, byte escapes), mojibake and markup inside a word are not the BCBA's normal text; de-identification refuses them, and the
 * screen asks the BCBA to paste the text as normal text. Normal pasted prose, the BCBA's sections (Markdown included), the case map's and the
 * plan's JSON, PDF text with " | " tables, the app's own prompt tags, and Spanish, French and Haitian Creole accents never trip it.
 *
 * Each test is a plain regular expression over the text, so the check is linear.
 */

/** Why a text was refused. */
export type RawReason =
  | "html-markup"
  | "html-reference"
  | "html-in-json"
  | "rtf"
  | "quoted-printable"
  | "mime-encoded-word"
  | "base64"
  | "percent-encoding"
  | "escape-sequence"
  | "mojibake"
  | "markup-in-word";

export interface RawCheck {
  raw: boolean;
  reasons: RawReason[];
  /** The first piece of the text that tripped each reason, for the screen. */
  samples: Partial<Record<RawReason, string>>;
}

/** Thrown by de-identification for raw or encoded input: nothing is sent and there is no partial result. */
export class RawInputError extends Error {
  readonly code = "raw-input";
  readonly reasons: RawReason[];
  readonly samples: Partial<Record<RawReason, string>>;
  constructor(check: RawCheck) {
    super("The text looks raw or encoded (" + check.reasons.join(", ") + "): paste it as normal text.");
    this.name = "RawInputError";
    this.reasons = check.reasons;
    this.samples = check.samples;
  }
}

/**
 * HTML and Office element names, in lowercase as source writes them. Not the app's own prompt tags (section, source, rubric, unit,
 * part and the hyphenated ones); in capitals only with attributes or closing, so a name in angle brackets stays text
 * ("<Mark Sattler>", "<Li>").
 */
const HTML_NAMES =
  "html|head|body|meta|link|style|script|title|div|span|p|br|hr|font|center|b|i|u|s|em|strong|small|big|tt|sup|sub|a|img|table|thead|tbody|tfoot|tr|td|th|caption|col|colgroup|ul|ol|li|dl|dt|dd|h[1-6]|blockquote|pre|code|kbd|nobr|wbr|abbr|mark|del|ins|ruby|rt|rp|input|option|select|textarea|button|label|form|iframe|object|embed|nav|main|aside|header|footer|article|figure|figcaption|time|q|cite|var|samp|bdi|bdo";
/** A tag: an HTML name in lowercase, opening (with or without attributes, closed or not) or closing; any namespaced tag; comments. */
const HTML_TAG = new RegExp("<\\/(?:" + HTML_NAMES + ")\\s*>|<(?:" + HTML_NAMES + ")(?:\\s[^<>]*?=|\\s*\\/>)|<\\/?[A-Za-z][\\w.-]*:[A-Za-z][\\w.-]*(?=[\\s>/])|<!--|<!\\[(?:if|endif|CDATA)|<\\?(?:xml|php)\\b|<%[=@-]?|<!DOCTYPE", "u");
/** A bare opening tag with no attribute ("<b>", "<time>"): markup only with its closing tag in the text; alone it is a form's placeholder ("<select one>", "<name of child>"; review round 17, S3). */
const BARE_TAG = new RegExp("<(" + HTML_NAMES + ")(?=[\\s>])[^<>=]*>", "gu");
/** Old HTML in capitals, with attributes or closing: "<TD WIDTH=3>", "</TD>". */
const HTML_TAG_CAPS = new RegExp("<\\/(?:" + HTML_NAMES.toUpperCase() + ")>|<(?:" + HTML_NAMES.toUpperCase() + ")\\s+[A-Za-z-]+=", "u");
/** A tag-like run inside a word: "Del<abcdefgh>mas", "Del< span>mas", "Del<%= x %>mas". */
const TAG_IN_WORD = /\p{L}<[^<>\n]{0,400}>\p{L}/u;

/** HTML references: numeric ones, with or without ";", and named ones the HTML table has. */
const NUMERIC_REFERENCE = /&#(?:\d{2,7}|[xX][0-9a-fA-F]{2,6});?/u;
const NAMED_REFERENCE =
  /&(?:[A-Za-z](?:acute|grave|circ|uml|tilde|cedil|ring|slash)|(?:[A-Za-z]{1,2}lig|szlig|eth|thorn)(?![A-Za-z])|(?:amp|lt|gt|quot|apos|nbsp|shy|copy|reg|trade|hellip|[mn]dash|[lr]squo|[lrb]dquo|bull|middot|laquo|raquo|deg|times|divide|ensp|emsp|thinsp|zwnj|zwj|lrm|rlm|ZeroWidthSpace|NoBreak|LT|GT|AMP|QUOT|period|sol|bsol|hyphen|minus|dash|colon|semi|comma|lpar|rpar|lsqb|rsqb|lcub|rcub|lowbar|plus|equals|num|excl|quest|ast|commat|verbar|percnt|dollar|Tab|NewLine|nbsp);|(?:lt|gt|LT|GT)(?=[A-Za-z/!]))/u;

/** Any named reference between letters or digits, whatever its name ("Kauf&hairsp;man", "305&numsp;555"; review round 18, R1). */
const NAMED_REFERENCE_INSIDE = /(?<=[\p{L}\p{N}])&[A-Za-z][A-Za-z0-9]{1,31};(?=[\p{L}\p{N}])/u;
/** RTF: its header, a group opening with a control word, a hex or unicode escape, control words and symbols inside words. */
const RTF = /\{\\rtf|\{\\\*?\\?[a-z]{1,32}-?\d*[ \\{}]|\\'[0-9a-fA-F]{2}|\p{L}\\[-~](?=\p{L}|\d)/u;
/** A control word of RTF not in the list, touching a letter, a digit or a slash on its left, and followed by a space or a digit ("Lov\ul aas", "10/\up6 05"). */
const RTF_GENERIC = /(?<=[\p{L}\p{N}/])\\[a-z]{2,24}-?\d*(?=[ \d])/gu;
/** RTF control words; one that starts with a JSON escape's letter (b, f, n, r, t) counts only outside a JSON string ("\f12" there is a form feed and digits). */
const RTF_WORDS = /\\(?:par|pard|line|tab|cell|row|plain|b0|i0|ul0|super|nosupersub|rquote|lquote|ldblquote|rdblquote|emdash|endash|bullet|cf\d+|fs\d+|lang\d+|f\d+|highlight\d+)(?![a-z])/gu;

/** Quoted-printable: two bytes in a row with a hex letter ("=C3=AB"), three in a row, one between letters, a soft line break inside a word or a number, the header. */
const QUOTED_PRINTABLE = /(?=(?:=[0-9A-F]{2}){2})(?:=[0-9A-F]{2}){0,6}=(?:[A-F][0-9A-F]|[0-9][A-F])|(?:=[0-9A-F]{2}){3,}|\p{L}=(?:[89A-F][0-9A-F]|3D|20|09|0A)\p{L}|ENCODING=QUOTED-PRINTABLE|Content-Transfer-Encoding:/u;
/** A soft line break inside a word or a number: quoted-printable only when the text has an encoded byte too ("Raw Score=⏎Scaled Score=" is a form). */
const SOFT_BREAK = /[\p{L}\p{N}-]=\r?\n[\p{L}\p{N}]/u;
const QP_BYTE = /=(?:[89A-F][0-9A-F]|3D|20|09)/u;
/** RTF's unicode escape, a decimal code and its fallback: "\u235?", "\u232 ne"; not JSON's four hex digits in a string. */
const RTF_UNICODE = /(?<!\\)\\u(-?\d{2,5})(?=\?|[ \\]|\p{L})/gu;
/** A MIME encoded word: "=?UTF-8?Q?...?=", "=?utf-8?B?...?=". */
const MIME_WORD = /=\?[\w-]{2,20}\?[QqBb]\?[^?\s]{1,200}\?=/u;
/** A base64 run: 60 or more of its characters with capitals, small letters and digits, and no dot or dash. */
const BASE64 = /(?<![\w+/.-])(?=[A-Za-z0-9+/]{60,})(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*\d)(?=[A-Za-z0-9+/]{100,}|[A-Za-z0-9]*[+/]|[A-Za-z0-9+/]{60,}=)[A-Za-z0-9+/]{60,}={0,2}(?![\w+/.-])/u;
/** Percent encoding: bytes in a row, one after a letter ("Ana%EBlle", "MATEO%20FICTICIO"), a high byte or encoded punctuation in capitals after a digit ("555%3Cb%3E", not "80%de"), any in a URL. */
const PERCENT = /(?:%[0-9A-Fa-f]{2}){2,}|\p{L}%[0-9A-Fa-f]{2}(?=[\p{L}\p{N}]|$|[\s"'&])|\p{N}%[89A-F][0-9A-F](?=[\p{L}\p{N}]|$|[\s"'&])|[\p{L}\p{N}]%(?:2[0-9A-F]|3[A-F]|40|5[B-F]|60|7[B-F])|(?:https?:\/\/|www\.)[^\s"'<>]*%[0-9A-Fa-f]{2}/u;
/** Byte and code escapes: an escape escaped twice (a JSON string holding a backslash-u escape), a backslash-x byte, a braced code point, two octal bytes in a row, a LaTeX accent. */
const ESCAPES = /\\\\u[0-9a-fA-F]{4}|\\'[aeiouyAEIOUYcCnN](?![0-9a-fA-F])|\\x[0-9a-fA-F]{2}|\\u\{[0-9a-fA-F]{1,6}\}|(?:\\[0-3][0-7]{2}){2,}|\\[\x60^~][{]?\p{L}|(?<!\\)\p{L}\\"[{]?\p{L}|\\["'][{]\p{L}[}]/u;
/** A backslash-u escape of four hex digits: for a letter outside a JSON string, an encoding (a Python dict, a log line). */
const UNICODE_ESCAPE = /\\u([0-9a-fA-F]{4})/gu;
/** Escaped markup inside JSON: the escapes of "<" and ">", or a tag with escaped attribute quotes. */
const HTML_IN_JSON = /\\u003[cCeE]|<[a-z][\w:-]*\s[^<>]*=\\"/u;

/** UTF-8 read as Windows-1252 or Latin-1: an A-tilde or A-circumflex before a continuation byte, the doubled form, the curly quote. */
const MOJIBAKE_ALL_SOURCE = /[ÃÂ][\u{80}-\u{BF}\u{152}\u{153}\u{160}\u{161}\u{178}\u{17D}\u{17E}\u{192}\u{2C6}\u{2DC}\u{2013}\u{2014}\u{2018}-\u{201E}\u{2020}-\u{2022}\u{2026}\u{2030}\u{2039}\u{203A}\u{20AC}\u{2122}]|â€[\u{80}-\u{BF}\u{2018}-\u{201E}\u{2122}\u{153}\u{161}\u{17E}\u{178}]/u;
const MOJIBAKE_ALL = new RegExp(MOJIBAKE_ALL_SOURCE.source, "gu");

/**
 * Markup inside a word, which the BCBA's text never has: paired emphasis or code marks with a letter outside them ("D*el*mas",
 * "~Del~mas", "==Del==mas", "`Del`mas"), a double mark between letters ("Del**mas"), a numbered footnote mark ("Del[^1]mas"), braces or a template inside a word ("{Del}mas",
 * "Del{{ x }}mas"). Underscores are not counted: file names and handles have them ("nadege_pl_2021").
 */
const MARKUP_IN_WORD = /\p{L}(?:\*{2,3}|==)\p{L}|\p{L}(\*{1,3}|==|\^|~|\x60)(?=[^\s*=^~\x60]{0,40}\p{L})[^\s*=^~\x60]{1,40}?\1|(?<![\p{L}\p{N}])(\*{1,3}|==|\^|~|\x60)(?=[^\s*=^~\x60]{0,40}\p{L})[^\s*=^~\x60]{1,40}?\2\p{L}|\p{L}\[\^\d{1,4}\]\p{L}|\p{L}\{\{[^{}\n]{0,40}\}\}\p{L}|(?<![\p{L}\\])\{\p{L}+\}\p{L}|(?<!\\)\p{L}\{\p{L}+\}|\p{L}<[ \t]*\r?\n[ \t]*\/?>\p{L}|\p{L}<[ \t]*\r?\n[\s\S]{0,400}?\n[ \t]*\/?>\p{L}/u;

/** Whether position i is inside a Windows path on its line ("C:\Clients\tab\notes.docx"). */
function inWindowsPath(text: string, i: number): boolean {
  const lineStart = text.lastIndexOf("\n", i - 1) + 1;
  const before = text.slice(lineStart, i);
  // A drive ("C:\Clients\tab"), or a folder before it in the same run ("OneDrive\Cases\row 3").
  return /(?:^|[\s"'(])[A-Za-z]:\\[^\s"']*$/u.test(before) || /(?:^|[\s"'(])[\w.-]+\\[\w .-]*$/u.test(before);
}

/** Whether position i of the text is inside a double-quoted run on its line (a JSON string). */
function inDoubleQuotes(text: string, i: number): boolean {
  const lineStart = text.lastIndexOf("\n", i - 1) + 1;
  let open = false;
  for (let k = lineStart; k < i; k++) {
    if (text[k] === "\\") k++;
    else if (text[k] === '"') open = !open;
  }
  return open;
}

/** Whether a text looks raw or encoded, and why. */
export function looksRawOrEncoded(text: string): RawCheck {
  const reasons: RawReason[] = [];
  const samples: Partial<Record<RawReason, string>> = {};
  const add = (reason: RawReason, m: RegExpExecArray | RegExpMatchArray | null) => {
    if (!m || reasons.includes(reason)) return;
    reasons.push(reason);
    samples[reason] = m[0].slice(0, 40);
  };
  if (/[<&\\=%ÃÂâ*^~\x60{}[]/u.test(text)) {
    const json = HTML_IN_JSON.exec(text);
    add("html-in-json", json);
    if (!json) add("html-markup", HTML_TAG.exec(text) ?? HTML_TAG_CAPS.exec(text) ?? TAG_IN_WORD.exec(text));
    if (!json && !reasons.includes("html-markup")) {
      for (const m of text.matchAll(BARE_TAG)) {
        if (text.includes("</" + m[1])) {
          add("html-markup", m);
          break;
        }
      }
    }
    add("html-reference", NUMERIC_REFERENCE.exec(text) ?? NAMED_REFERENCE.exec(text) ?? NAMED_REFERENCE_INSIDE.exec(text));
    add("rtf", RTF.exec(text));
    if (!reasons.includes("rtf")) {
      for (const m of [...text.matchAll(RTF_WORDS), ...text.matchAll(RTF_GENERIC)]) {
        // Not a folder of a Windows path ("C:\Clients\tab\notes.docx"; review round 17, S5).
        if (inWindowsPath(text, m.index)) continue;
        if (!/^\\[bfnrt]/u.test(m[0]) || !inDoubleQuotes(text, m.index)) {
          add("rtf", m);
          break;
        }
      }
    }
    if (!reasons.includes("rtf")) {
      for (const m of text.matchAll(RTF_UNICODE)) {
        // Four hex digits are JSON's escape, read by the escape rule below, not RTF's.
        const jsonEscape = /^[0-9a-fA-F]{4}/u.test(text.slice(m.index + 2, m.index + 6));
        if (!jsonEscape) {
          add("rtf", m);
          break;
        }
      }
    }
    add("mime-encoded-word", MIME_WORD.exec(text));
    add("quoted-printable", QUOTED_PRINTABLE.exec(text) ?? (QP_BYTE.test(text) ? SOFT_BREAK.exec(text) : null));
    add("percent-encoding", PERCENT.exec(text));
    add("escape-sequence", ESCAPES.exec(text));
    if (!reasons.includes("escape-sequence")) {
      for (const m of text.matchAll(UNICODE_ESCAPE)) {
        if (parseInt(m[1], 16) >= 0x80 && !inDoubleQuotes(text, m.index)) {
          add("escape-sequence", m);
          break;
        }
      }
    }
    // Not a capital A-tilde ending a word in capitals before a no-break space ("IRMÃ" in Portuguese; review round 17, S5).
    for (const m of text.matchAll(MOJIBAKE_ALL)) {
      if (m[0] === "Ã\u{A0}" && /\p{Lu}/u.test(text[m.index - 1] ?? "")) continue;
      add("mojibake", m);
      break;
    }
    add("markup-in-word", MARKUP_IN_WORD.exec(text));
  }
  add("base64", BASE64.exec(text));
  return { raw: reasons.length > 0, reasons, samples };
}
