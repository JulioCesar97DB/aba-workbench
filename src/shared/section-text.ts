/*
 * A section's text as the workspace handles it: paragraphs, the markers the model leaves
 * for missing or conflicting facts, the checks shown beside the text, and the text put on
 * the clipboard for ABA Matrix. Plain functions with no imports, shared by the main
 * process and the interface, so they are unit-tested.
 */

/** The longest section text the app keeps (the BCBA's pasted text, an AI version, an edit): about 30 pages. */
export const MAX_SECTION_TEXT_LENGTH = 100_000;
/** The longest request in the BCBA's own words, instruction or note. */
export const MAX_REQUEST_LENGTH = 4_000;
export const MAX_INSTRUCTIONS_LENGTH = 10_000;
export const MAX_NOTES_LENGTH = 10_000;

/** Line endings as "\n", whatever system or app the text came from. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** A section's paragraphs: the text split on blank lines, each trimmed, empty ones dropped. */
export function splitParagraphs(text: string): string[] {
  return normalizeLineEndings(text)
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
}

/** Paragraphs as the app writes them: one blank line between each, nothing around them. */
export function joinParagraphs(paragraphs: readonly string[]): string {
  return paragraphs.join("\n\n");
}

/** An AI version's text as it is kept: its paragraphs, separated by one blank line. */
export function tidySectionText(text: string): string {
  return joinParagraphs(splitParagraphs(text));
}

/**
 * Where each paragraph is in the text: its start and end, without the spaces around it.
 * The same paragraphs as splitParagraphs, in the text as it is (line endings made "\n").
 */
export function paragraphSpans(text: string): Array<{ start: number; end: number }> {
  const normalized = normalizeLineEndings(text);
  const spans: Array<{ start: number; end: number }> = [];
  const separator = /\n[ \t]*\n/g;
  let from = 0;
  const push = (start: number, end: number) => {
    while (start < end && /\s/u.test(normalized[start])) start++;
    while (end > start && /\s/u.test(normalized[end - 1])) end--;
    if (end > start) spans.push({ start, end });
  };
  for (let match = separator.exec(normalized); match !== null; match = separator.exec(normalized)) {
    push(from, match.index);
    from = match.index + match[0].length;
    // A run of blank lines: the next search starts on the last line break of this one.
    separator.lastIndex = from - 1;
    from = separator.lastIndex;
  }
  push(from, normalized.length);
  return spans;
}

/**
 * The text with one paragraph replaced by `replacement` (trimmed). Everything else is
 * kept exactly as it was, character for character: the other paragraphs and the spaces
 * and blank lines between them (review M2). Null when there is no paragraph at that
 * index or the replacement is empty.
 */
export function replaceParagraph(text: string, index: number, replacement: string): string | null {
  const normalized = normalizeLineEndings(text);
  const spans = paragraphSpans(normalized);
  if (!Number.isInteger(index) || index < 0 || index >= spans.length) return null;
  const next = joinParagraphs(splitParagraphs(replacement));
  if (next === "") return null;
  const { start, end } = spans[index];
  return normalized.slice(0, start) + next + normalized.slice(end);
}

/**
 * Whether a paragraph change's answer is that paragraph and not more (review M1): at most
 * two paragraphs, none of the section's other paragraphs repeated in it, and not much
 * longer than the paragraph it replaces. A model that returns the whole section anyway
 * would otherwise make a version that repeats the text around it.
 */
export function isParagraphAnswer(currentText: string, index: number, answer: string): boolean {
  const current = splitParagraphs(currentText);
  const marked = current[index];
  const answered = splitParagraphs(answer);
  if (marked === undefined || answered.length === 0 || answered.length > 2) return false;
  const others = current.filter((paragraph, at) => at !== index && paragraph.length >= 40);
  if (others.some((paragraph) => answer.includes(paragraph))) return false;
  const length = answered.join("\n\n").length;
  return length <= Math.max(4 * marked.length, marked.length + 1500);
}

/** Text whose paragraphs are separated by single line breaks, as many text boxes copy it: one paragraph with lines inside. */
export function hasLinesInParagraphs(text: string): boolean {
  return splitParagraphs(text).some((paragraph) => paragraph.includes("\n"));
}

/** Each non-empty line as its own paragraph ("Treat each line as a paragraph", review M3). */
export function linesAsParagraphs(text: string): string {
  return joinParagraphs(
    normalizeLineEndings(text)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
  );
}

export interface SectionMarker {
  /**
   * missing: a fact or a number the BCBA must supply; check: a doubt for the BCBA to resolve; review:
   * clinical content the AI wrote because the documents lack it (owner's decision of
   * 2026-12-04, item 157), shown and counted like a [CHECK], never copied, never blocking.
   */
  kind: "missing" | "check" | "review";
  /** What the marker says after "MISSING:", "CHECK:" or "REVIEW:". */
  note: string;
  /** The paragraph it is in (0-based). */
  paragraph: number;
}

/**
 * A [MISSING: ...] or [CHECK: ...] marker, in any case and with spaces after its bracket ("[ check: x]"), or a bare
 * [MISSING] or [CHECK] (rules/style.md). Its note holds at most one level of brackets ("[CHECK: is [CLIENT] right]").
 */
const MARKER = /\[[ \t]*(MISSING|CHECK)(?:\s*:\s*((?:[^[\]]|\[[^[\]]*\])*)|[ \t]*)\]/giu;

/** A marker in a text: where it is, its kind and its note. */
export interface MarkerSpan {
  kind: SectionMarker["kind"];
  start: number;
  end: number;
  note: string;
}

/** Where a [REVIEW] mark starts: "[", spaces, "review" in any case and a word's end ("[Review: x]", "[ REVIEW - x]"; never "[Reviewed]"). */
const REVIEW_START = /\[[ \t]*review\b/giu;

/**
 * Every [REVIEW] mark in a text, in order (item 157; review S1). Read by its brackets, not by a
 * pattern, so no form of it can reach the clipboard: from its "[" to the "]" that closes it at
 * any depth ("[REVIEW: a [b [c]]]"); one never closed, or closed only after a blank line, runs to
 * the end of its line. The span takes the spaces before it, a stray "]" right after it
 * ("[REVIEW: x]]") and emphasis left empty around it ("**[REVIEW: x]**").
 */
export function reviewSpans(text: string): MarkerSpan[] {
  const spans: MarkerSpan[] = [];
  let from = 0;
  for (const match of text.matchAll(REVIEW_START)) {
    if (match.index < from) continue;
    const open = match.index;
    const lineEnd = text.indexOf("\n", open) === -1 ? text.length : text.indexOf("\n", open);
    const paragraphEnd = text.indexOf("\n\n", open) === -1 ? text.length : text.indexOf("\n\n", open);
    let depth = 0;
    let close = -1;
    for (let at = open; at < paragraphEnd; at++) {
      if (text[at] === "[") depth++;
      else if (text[at] === "]" && --depth === 0) {
        close = at + 1;
        break;
      }
    }
    let end = close === -1 ? lineEnd : close;
    const note = text
      .slice(open, end)
      .replace(/^\[[ \t]*review\b[ \t]*[:\-–—]?/iu, "")
      .replace(/\]$/u, "")
      .trim();
    while (text[end] === "]") end++;
    let start = open;
    const emphasis = /(\*{1,3}|_{1,3})$/u.exec(text.slice(Math.max(0, start - 3), start));
    if (emphasis && text.startsWith(emphasis[1], end)) {
      start -= emphasis[1].length;
      end += emphasis[1].length;
    }
    while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) start--;
    spans.push({ kind: "review", start, end, note });
    from = end;
  }
  return spans;
}

/** Every marker in a text, in order: [MISSING: ...], [CHECK: ...] and [REVIEW: ...]. */
export function markerSpans(text: string): MarkerSpan[] {
  const reviews = reviewSpans(text);
  const inReview = (at: number) => reviews.some((span) => at >= span.start && at < span.end);
  const others: MarkerSpan[] = [...text.matchAll(MARKER)]
    .filter((match) => !inReview(match.index))
    .map((match) => ({ kind: match[1].toUpperCase() === "MISSING" ? "missing" : "check", start: match.index, end: match.index + match[0].length, note: (match[2] ?? "").trim() }));
  return [...others, ...reviews].sort((a, b) => a.start - b.start);
}

/** The [MISSING: ...], [CHECK: ...] and [REVIEW: ...] markers in a text, in order. */
export function findMarkers(text: string): SectionMarker[] {
  return splitParagraphs(text).flatMap((paragraph, index) => markerSpans(paragraph).map((span) => ({ kind: span.kind, note: span.note, paragraph: index })));
}

/** The [REVIEW: ...] marks in a text: what the AI wrote for the BCBA to review, by their notes. */
export function reviewNotes(text: string): string[] {
  return reviewSpans(text).map((span) => span.note);
}

/** The text with every [REVIEW] mark taken out, and nothing else changed. */
export function cutReviewMarks(text: string): string {
  let out = "";
  let at = 0;
  for (const span of reviewSpans(text)) {
    out += text.slice(at, span.start);
    at = span.end;
  }
  return out + text.slice(at);
}

/**
 * The text with its review mark number `index` (0-based, in reviewNotes' order) taken out: "Reviewed".
 * Only that spot changes (review N4): the spaces left at the start of the text go, nothing else.
 */
export function withoutReviewMark(text: string, index: number): string {
  const span = reviewSpans(text)[index];
  if (!span) return text;
  const after = text.slice(span.end);
  return span.start === 0 ? after.replace(/^[ \t]+/u, "") : text.slice(0, span.start) + after;
}

/** Every [REVIEW: ...] note in a value of the map or the plan, anywhere in it (its strings, its claims, its lists), in field order. */
export function reviewNotesOf(value: unknown): string[] {
  if (typeof value === "string") return reviewNotes(value);
  if (Array.isArray(value)) return value.flatMap(reviewNotesOf);
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(reviewNotesOf);
}

/** The numbers written in a text ("4", "2.5", "30"), as written. */
function numbersOf(text: string): string[] {
  return [...text.matchAll(/\d+(?:[.,]\d+)?/gu)].map((match) => match[0]);
}

/**
 * The numbers a [REVIEW] note gives that the text outside its marks never does (item 157, review
 * S3): a note names what the content rests on, never a number of its own. Per paragraph, for the
 * section's checks; the map's and the plan's notes are checked against their quotes instead.
 */
export function reviewNumbers(text: string): Array<{ paragraph: number; numbers: string[] }> {
  const prose = new Set(numbersOf(cutReviewMarks(text).replace(MARKER, " ")));
  return splitParagraphs(text).flatMap((paragraph, index) => {
    const numbers = [...new Set(reviewNotes(paragraph).flatMap(numbersOf))].filter((number) => !prose.has(number));
    return numbers.length > 0 ? [{ paragraph: index, numbers }] : [];
  });
}

/** A sentence that gives "the BCBA" as the source of a fact ("The BCBA confirmed that ..."). */
export interface BcbaAttribution {
  /** The sentence, as written. */
  sentence: string;
  /** The paragraph it is in (0-based). */
  paragraph: number;
}

// The verbs of knowing, finding or reporting, past tense, and their participles after "has" or "had".
const KNOWING_PAST =
  "confirmed|reported|noted|noticed|verified|said|stated|indicated|saw|observed|watched|learned|learnt|heard|documented|recorded|obtained|gathered|identified|found|determined|concluded|established|reviewed|conducted|assessed|interviewed|counted|measured|listened|was told|was informed|was advised";
const KNOWING_PARTICIPLE =
  "confirmed|reported|noted|noticed|verified|said|stated|indicated|seen|observed|watched|learned|learnt|heard|documented|recorded|obtained|gathered|identified|found|determined|concluded|established|reviewed|conducted|assessed|interviewed|counted|measured|listened|been told|been informed|been advised";
// What someone said or showed the BCBA: "her mother confirmed to the BCBA", "told the BCBA".
const TOLD_TO = "confirmed|reported|said|stated|explained|described|mentioned|indicated|shared|disclosed|expressed|added|admitted|noted|clarified|spoke|talked";
const ADVERB = "(?:also|further|then|later|first|again|previously|subsequently|\\w+ly)";
const BCBA = "(?:the\\s+)?BCBA";
// An aside after "the BCBA": "The BCBA, during the home visit, confirmed ...".
const ASIDE = "(?:\\s*,[^,]{1,60},)?";
// A passive or present form in front of a participle: "will be reviewed", "must be reported", "is reported" (plan text, not a source).
const NOT_PAST = "(?<!\\b(?:be|being|is|are)\\s+(?:\\w+ly\\s+)?)";
// What follows a report made to someone: "... to the BCBA that ...", "spoke to the BCBA about ...".
const CONTENT = "\\s*,?\\s+(?:that|about|how|what|when|where|whether|why|if)\\b";
/**
 * One sentence that gives the BCBA as the source of a fact. Read one sentence at a time (the
 * eval's wording check uses it too). Only past and perfect forms, and the present "reports
 * that": the plan's role sentences ("will be reviewed by the BCBA", "must be reported to the
 * BCBA within 24 hours", "weekly contact with the BCBA") are not a source.
 */
export const BCBA_AS_SOURCE = new RegExp(
  [
    // "The BCBA (also) confirmed ...", "the BCBA has noted ...", "the BCBA was told ...", "The BCBA, during the visit, confirmed ..."
    `\\b${BCBA}${ASIDE}(?:\\s+${ADVERB})?\\s+(?:(?:${KNOWING_PAST})|(?:has|had)\\s+(?:${ADVERB}\\s+)?(?:${KNOWING_PARTICIPLE}))\\b`,
    // "The BCBA reports that ...": the present only with "that", so "the BCBA reviews the data" stays the BCBA's practice.
    `\\b${BCBA}${ASIDE}(?:\\s+${ADVERB})?\\s+(?:reports|notes|confirms|states|indicates|observes|says|learns)\\s+that\\b`,
    // "the BCBA's finding", "the BCBA's observations", "the BCBA's behavior assessment identified", "identified in the BCBA's assessment"
    `\\b${BCBA}['’]s\\s+(?:findings?|observations?|impressions?|conclusions?|review|understanding|interview|report)\\b`,
    `\\b${BCBA}['’]s\\s+(?:[\\w-]+\\s+){0,3}?(?:identif(?:ied|ies)|indicat(?:ed|es)|show(?:ed|s)|found|finds|confirm(?:ed|s)|document(?:ed|s)|record(?:ed|s)|not(?:ed|es)|reveal(?:ed|s)|suggest(?:ed|s))\\b`,
    `\\b(?:identified|found|documented|noted|reported|recorded|described)\\s+in\\s+${BCBA}['’]s\\b`,
    // "... was observed by the BCBA", "as reported by the BCBA"; not "will be reviewed by the BCBA" or "is assessed by the BCBA"
    `${NOT_PAST}\\b(?:${KNOWING_PARTICIPLE}|told|informed|advised)\\s+by\\s+${BCBA}\\b`,
    // "her mother confirmed (by phone) to the BCBA that ...", "spoke to the BCBA about ..."; not "must be reported to the BCBA within 24 hours"
    `${NOT_PAST}\\b(?:${TOLD_TO})(?:\\s+[\\w-]+){0,3}?\\s+(?:to|with)\\s+${BCBA}${CONTENT}`,
    // "Incidents were reported to the BCBA", "had been described to the BCBA"
    `\\b(?:was|were|has\\s+been|have\\s+been|had\\s+been)\\s+(?:\\w+ly\\s+)?(?:${TOLD_TO})(?:\\s+[\\w-]+){0,3}?\\s+to\\s+${BCBA}\\b`,
    // "told the BCBA", "informed the BCBA"
    `\\b(?:told|informed|advised|assured)\\s+${BCBA}\\b`,
    // "In a later call with the BCBA, her mother confirmed ...": a report in the past follows; nothing before it says "will".
    `^(?:(?!\\b(?:will|would|shall)\\b).)*?\\b(?:call|conversation|discussion|interview|exchange|contact|visit|meeting)\\s+with\\s+${BCBA}\\b[\\s,]*(?:[\\w’'-]+[\\s,]+){0,6}?(?:${TOLD_TO}|told|reported|confirmed)\\b`,
    // "According to the BCBA, ...", "Per the BCBA, ..."
    `\\b(?:according\\s+to|per)\\s+${BCBA}\\b`,
  ].join("|"),
  "iu",
);

/**
 * The sentences that make "the BCBA" the source of a fact: the BCBA writes the report, so what the BCBA
 * knows is written as a fact or with its real source (the parent interview, direct
 * observation), never as something "the BCBA confirmed". Counted here, no AI call. Only past
 * tense and perfect forms are read, so the plan's "the BCBA will observe" and the BCBA's practice in the
 * present ("the BCBA reviews the data monthly") are not flagged.
 */
export function findBcbaAttributions(text: string): BcbaAttribution[] {
  const found: BcbaAttribution[] = [];
  splitParagraphs(text).forEach((paragraph, index) => {
    for (const sentence of paragraph.split(/(?<=[.!?])\s+(?=["“([]?[\p{Lu}\d])/u)) {
      // A [MISSING: ...], [CHECK: ...] or [REVIEW: ...] is a note to the BCBA, removed before pasting (the eval reads the text without them too).
      if (BCBA_AS_SOURCE.test(cutReviewMarks(sentence).replace(MARKER, " "))) found.push({ sentence: sentence.replace(/\s+/gu, " ").trim(), paragraph: index });
    }
  });
  return found;
}

/**
 * What "Copy for ABA Matrix" puts on the clipboard: plain text only, its paragraphs
 * separated by one blank line (owner's decision, 2026-12-03, replacing the plain text and
 * minimal HTML of 2026-11-22). Sections and the plan's fields take the same plain-text path.
 */
export function abaMatrixText(text: string): string {
  return joinParagraphs(splitParagraphs(text));
}

export function countWords(text: string): number {
  return text.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** What a section's rules declare about its shape (src/lib/rules.ts, loadSectionShape). */
export interface SectionShape {
  paragraphs: { min: number; max: number } | null;
  words: { min: number; max: number } | null;
}

export type StructureIssue =
  | { kind: "paragraphs"; count: number; min: number; max: number }
  | { kind: "words"; count: number; min: number; max: number }
  /** Headings, lists, bold or tables: ABA Matrix takes plain paragraphs. */
  | { kind: "formatting"; paragraph: number };

/**
 * The structure check beside the text: plain paragraphs only, and as many paragraphs and
 * words as the section's rules ask for, when they say. Counted here, no AI call.
 */
export function checkStructure(text: string, shape: SectionShape): StructureIssue[] {
  const issues: StructureIssue[] = [];
  const paragraphs = splitParagraphs(text);
  if (shape.paragraphs && (paragraphs.length < shape.paragraphs.min || paragraphs.length > shape.paragraphs.max)) {
    issues.push({ kind: "paragraphs", count: paragraphs.length, ...shape.paragraphs });
  }
  const words = countWords(text);
  if (shape.words && (words < shape.words.min || words > shape.words.max)) issues.push({ kind: "words", count: words, ...shape.words });
  paragraphs.forEach((paragraph, index) => {
    const formatted = paragraph
      .split("\n")
      .some((line) => /^\s*(#{1,6}\s|[-*•]\s|\d+[.)]\s|\|)/u.test(line) || /\*\*[^*]+\*\*|__[^_]+__/u.test(line));
    if (formatted) issues.push({ kind: "formatting", paragraph: index });
  });
  return issues;
}
