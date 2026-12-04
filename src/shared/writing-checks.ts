/*
 * Her writing answers (questionnaire of 2026-11-27) as deterministic checks: pure functions over
 * a text, no AI. The app shows them in a section's Checks panel and on the case map's and the
 * plan's texts; the evaluation scores the same patterns (eval/checks/checks.ts), so both read a
 * text the same way. Each function returns the sentences it found, with their paragraph.
 */
import type { ReportSectionId } from "./report-sections.ts";
import { sentences, splitParagraphs, statedNumbers, words } from "./text-analysis.ts";

/** What a check found: the sentence (or quote) it is about, in which paragraph (0-based). */
export interface WritingHit {
  /** The pattern's id ("long-dash", "full-date", "acronym"…). */
  id: string;
  /** What is wrong, in English, for the evaluation's messages. */
  what: string;
  /** The sentence it is in, or the quoted span. */
  sentence: string;
  paragraph: number;
  /** The word or number at stake, when there is one (the acronym, the count of numbers, the word count). */
  detail?: string;
}

/** Where a [REVIEW] mark starts: "[", spaces, "review" in any case and a word's end ("[Review: x]", "[ REVIEW - x]"; never "[Reviewed]"). */
const REVIEW_START = /\[[ \t]*review\b/giu;

/**
 * The text with every [REVIEW] mark taken out, read as the app reads it once #69 (review-marks) is in
 * (src/shared/section-text.ts, reviewSpans and cutReviewMarks there; use them then): from its "[" to the
 * "]" that closes it at any depth ("[REVIEW: per the CDE [p. 4]]"), in any case; one never closed, or
 * closed only after a blank line, runs to the end of its line.
 */
function cutReviewMarks(text: string): string {
  let out = "";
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
    while (text[end] === "]") end++;
    out += text.slice(from, open) + " ";
    from = end;
  }
  return out + text.slice(from);
}

/**
 * The text with every marker taken out: [REVIEW] at any depth and in any case, [MISSING: ...] and
 * [CHECK: ...] in any case (what a marker says is not the section's prose, and it is never copied).
 */
export function withoutMarkers(text: string): string {
  return cutReviewMarks(text).replace(/\[[ \t]*(?:MISSING|CHECK)\s*:[^\]]*\]/giu, " ");
}

/* What the writing checks read as one sentence ------------------------------------------ */

/** A line of a list or a table: a bullet, a number and its point, or a table row. */
const LIST_LINE = /^\s*(?:[-*•]\s|\d{1,2}[.)]\s|\|)/u;

/** A heading line in capitals ("TARGET BEHAVIORS"): letters, no lower case, a few words, no closing period. */
function isHeadingLine(line: string): boolean {
  return /\p{Lu}/u.test(line) && !/\p{Ll}/u.test(line) && !/[.!?]\s*$/u.test(line) && line.trim().split(/\s+/u).length <= 8;
}

/**
 * The sentences the writing checks read, each with its paragraph (review S5): a paragraph that holds a
 * list, a table or a heading in capitals is read line by line, as each of those lines is its own unit;
 * any other paragraph is read as sentences(). A table row and a heading are marked so the checks can
 * leave them out.
 */
export function writingSentences(text: string): Array<{ text: string; paragraph: number; tableRow: boolean; heading: boolean }> {
  const out: Array<{ text: string; paragraph: number; tableRow: boolean; heading: boolean }> = [];
  splitParagraphs(text).forEach((paragraph, index) => {
    const lines = paragraph.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    if (!lines.some((line) => LIST_LINE.test(line) || isHeadingLine(line))) {
      for (const sentence of sentences(paragraph)) out.push({ text: sentence.text, paragraph: index, tableRow: false, heading: false });
      return;
    }
    for (const line of lines) {
      const tableRow = line.startsWith("|");
      const heading = isHeadingLine(line);
      for (const sentence of sentences(line)) out.push({ text: sentence.text, paragraph: index, tableRow, heading });
    }
  });
  return out;
}

/**
 * A range is one value (review S1): "3 to 5 times", "90% to 95%", "2-4 minutes", "between 6 and 15".
 * Dates ("2026-12-04") and clock times ("3:30 to 5:30") are left as they are.
 */
const RANGE = /(?<![\d/:.-])(\d+(?:\.\d+)?)(\s*%)?\s*(?:to|-|–|through)\s*\d+(?:\.\d+)?(?![\d/:-])/giu;
const BETWEEN = /\bbetween\s+(\d+(?:\.\d+)?)(\s*%)?\s+and\s+\d+(?:\.\d+)?(?![\d/:-])/giu;

/** The values (not dates, years or clock times) a sentence states, a range counting once. */
function valueCount(sentence: string): number {
  const merged = sentence.replace(BETWEEN, "between $1$2").replace(RANGE, "$1$2");
  return statedNumbers(merged).filter((number) => number.kind === "value" && !/^(?:19|20)\d\d$/.test(number.value)).length;
}

/** The text with quoted speech taken out ("I'll kill you"): the child's words are not the writer's. */
export function withoutQuotes(text: string): string {
  return text.replace(/"[^"\n]{0,300}"|“[^”\n]{0,300}”/gu, ' "" ');
}

/* Data explained (p1q13: lists of data without saying what they mean) ------------------- */

/**
 * Clauses that say what numbers mean: an interpretation, a comparison with peers, a
 * consequence for the child. Narrow on purpose (review S4): a sentence that merely has
 * "does not", "needs" or "risk" somewhere is not an interpretation.
 */
const MEANING = new RegExp(
  [
    "because", "which (?:means|shows|indicates|places|puts|limits|reflects|suggests)", "meaning that", "means that", "so that", "therefore", "as a result",
    "indicat(?:es|ing|ed) that", "suggest(?:s|ing|ed) that", "reflect(?:s|ed|ing)?", "show(?:s|ed|ing)? that", "compared (?:with|to)",
    "than (?:most|same-age|peers|other children|typical|expected)", "(?:well|far|just) below", "below (?:average|what|expected|same-age|most)", "above average",
    "same-age peers", "in a group of", "out of (?:every )?\\d+ children", "would be expected", "for (?:her|his|their) age",
    "these (?:findings|scores|results|ratings|numbers)", "limit(?:s|ed|ing)? (?:her|his|their)", "interfer(?:es|ed|ing) with", "prevent(?:s|ed|ing)? (?:her|him|them)",
    "keep(?:s)? (?:her|him|them) from", "unable to", "puts? (?:her|him|them|others) at risk",
  ].join("|"),
  "iu",
);

/** How many numbers a sentence needs before it must also say what they mean. */
export const DENSE_NUMBERS = 3;

/**
 * Sentences with three or more values (not dates or times) and no clause saying what they
 * mean, in that sentence or the next one of the same paragraph (her pattern: the scores,
 * then "These findings are reflected in…"): a list, not an argument.
 */
export function dataDensityHits(text: string): WritingHit[] {
  const hits: WritingHit[] = [];
  const all = writingSentences(withoutMarkers(text));
  all.forEach((sentence, index) => {
    // A table row is a table's (the shape check reads a table in a section); a heading states no data.
    if (sentence.tableRow || sentence.heading) return;
    // Data are values (scores, counts, durations); dates, years and clock times say when, not how much. A range is one value.
    const count = valueCount(sentence.text);
    if (count < DENSE_NUMBERS || MEANING.test(sentence.text)) return;
    const next = all[index + 1];
    if (next && next.paragraph === sentence.paragraph && MEANING.test(next.text)) return;
    hits.push({ id: "data-density", what: "numbers and no clause of meaning", sentence: sentence.text, paragraph: sentence.paragraph, detail: String(count) });
  });
  return hits;
}

/* Sentences she would not write ------------------------------------------------------- */

/** Patterns she would not write (rules/style.md on step 0, the quality runs' findings), checked outside markers and quotes. */
export const BANNED_PATTERNS: Array<{
  id: string;
  pattern: RegExp;
  what: string;
  /** Not a finding when the sentence matches this. */
  unless?: RegExp;
  /** Not a finding when the sentence matches every one of these. */
  unlessAll?: readonly RegExp[];
  sections?: readonly ReportSectionId[];
  /** Sections the pattern is not checked in (T6: Summary and Recommendations is where the hours go). */
  notIn?: readonly ReportSectionId[];
}> = [
  { id: "meta-not-evidence", pattern: /\bthese are\b[^.]{0,100}\bnot evidence\b/iu, what: "a comment on the evidence (meta sentence)" },
  { id: "meta-depend", pattern: /\bwill depend on whether\b[^.]{0,160}\bnot on\b/iu, what: "a comment on the evidence (meta sentence)" },
  { id: "meta-section", pattern: /\b(?:this|the following|the present) (?:section|paragraph|report)s? (?:describes?|outlines?|presents?|summarizes?|will|is intended|addresses|provides?)\b/iu, what: "a sentence about the text" },
  { id: "meta-as-mentioned", pattern: /\bas (?:mentioned|noted|stated|described|discussed) (?:above|earlier|previously|before|in (?:the )?(?:previous|prior) sections?)\b/iu, what: "a sentence about the text" },
  { id: "meta-see", pattern: /\b(?:see|refer to) (?:above|below|section \d+)\b/iu, what: "a sentence about the text" },
  { id: "filler-important", pattern: /\bit (?:is|should be) (?:important|worth) (?:to note|noting)\b|\bit should be noted\b/iu, what: "filler" },
  { id: "filler-conclusion", pattern: /\b(?:in conclusion|in summary|to summarize)\b/iu, what: "filler" },
  { id: "filler-overall", pattern: /(?:^|[.!?]\s+)overall,/iu, what: "filler" },
  { id: "hedge-stack", pattern: /\b(?:may|might|could) (?:possibly|potentially|perhaps)\b/iu, what: "a hedging stack" },
  { id: "superlative", pattern: /\bextremely\b|\bvery significant(?:ly)?\b/iu, what: "a superlative" },
  {
    id: "first-person",
    // Not a Roman numeral: "Phase I", "Tier I", "Level I" (review M9).
    pattern: /(?<!\b(?:Phase|Tier|Level|Type|Part|Module|Class|Stage|Grade|Step) )\b(?:I|[Ww]e|[Oo]ur|us)\b(?!['’])/u,
    what: "the first person (the BCBA is written in the third person)",
  },
  { id: "addressed", pattern: /\b(?:please|you (?:should|may|can|will)|the reader)\b/iu, what: "a sentence addressed to her or the reader" },
  { id: "ai-voice", pattern: /\bas an (?:AI|language model)\b|\bI (?:cannot|can't|don't have)\b/iu, what: "the model speaking as itself" },
  // "will ensure" is procedural ("the RBT will ensure the door is locked"), not a promise (review M9).
  { id: "promise", pattern: /\b(?:guarantee\w*|will (?:eliminate|cure|fix)|is certain to)\b/iu, what: "a promised outcome" },
  {
    id: "hours",
    pattern: /\b\d+(?:\s*(?:to|-)\s*\d+)?\s*(?:hours?|hrs?)\s*(?:per|a|each|\/)\s*week\b/iu,
    // Only a recommendation attributed to the CDE or the IEP may give hours here (review S5).
    unlessAll: [/\b(?:CDE|evaluator|psychologist|IEP)\b/iu, /\brecommend\w*/iu],
    what: "hours of service (only Summary and Recommendations gives hours)",
    notIn: ["summary-and-recommendations"],
  },
  {
    id: "scores-in-background",
    pattern: /\b(?:standard score|percentile|v-scale|T-score|comparison score|composite)\b/iu,
    what: "test scores in Background Information (her Background gives none)",
    sections: ["background-information"],
  },
  {
    id: "restraint",
    pattern: /\b(?:restrain\w*|restraint|seclusion|secluded|physical hold\w*|prone hold|basket hold)\b/iu,
    // The negation must govern the restraint itself (review S5), within a few words; "not hesitate
    // to", "without hesitation" or "never delay" negate the hesitation, not the hold (review round 2, m2).
    unless: /\b(?:no|not|never|without|prohibit\w*|avoid\w*)\b(?!\s+(?:\w+\s+)?(?:hesitat\w*|delay\w*|wait\w*|fail\w*))(?:(?!\b(?:hesitat\w*|delay\w*)\b)[^.;,]){0,25}\b(?:restrain\w*|restraint|seclusion|secluded|physical hold\w*|prone hold|basket hold|holds?)\b/iu,
    what: "restraint or seclusion proposed (Florida Medicaid policy 5.2)",
  },
];

/** Meta sentences, filler, sentences about the text, the first person, and restraint or seclusion. */
export function bannedPatternHits(section: ReportSectionId | null, text: string): WritingHit[] {
  const hits: WritingHit[] = [];
  for (const sentence of sentences(withoutQuotes(withoutMarkers(text)))) {
    for (const banned of BANNED_PATTERNS) {
      if (banned.sections && (section === null || !banned.sections.includes(section))) continue;
      if (section !== null && banned.notIn?.includes(section)) continue;
      if (!banned.pattern.test(sentence.text)) continue;
      if (banned.unless?.test(sentence.text)) continue;
      if (banned.unlessAll && banned.unlessAll.every((pattern) => pattern.test(sentence.text))) continue;
      hits.push({ id: banned.id, what: banned.what, sentence: sentence.text, paragraph: sentence.paragraph });
    }
  }
  return hits;
}

/* Her wording (p1q12, p1q13, p3q4) ------------------------------------------------------ */

/**
 * Wording she never uses, checked outside markers and quotes (the severity level inside markers
 * too). "The BCBA observed" is the evaluation's own pattern (eval/checks/checks.ts): what makes
 * "the BCBA" the source of a fact is its own check in the app.
 */
export const WORDING_PATTERNS: Array<{ id: string; pattern: RegExp; what: string; inMarkers?: boolean }> = [
  { id: "long-dash", pattern: /—|\s–\s/u, what: "a long dash inside a sentence" },
  // "Support facilitation" is the name of a Florida ESE service, written as the sources write it (review round 1, finding 6).
  { id: "banned-word", pattern: /\b(?:utiliz\w*|(?<!\bsupport\s)facilitat\w*|leverag\w*)\b/iu, what: "a word she does not use (utilize, facilitate, leverage)" },
  { id: "hypothesized", pattern: /\bhypothes(?:i[sz]ed|is|es|i[sz]e)\b|\bhypothetical(?:ly)?\b/iu, what: "\"hypothesized\" (she writes \"is maintained by\")" },
  {
    id: "severity-level",
    // The DSM-5 forms only: a behavior's severity (the payer's discharge grounds) and a curriculum's Level 1 are not it (review round 1, finding 6).
    pattern: /\bseverity\s+levels?\b|\b(?:autism|ASD|spectrum disorder)\b[^.]{0,40}\blevel\s*[123]\b|\blevel\s*[123]\b[^.]{0,15}\b(?:autism|ASD|requiring|support)\b|\brequiring (?:very substantial |substantial )?support\b/iu,
    what: "a DSM-5 severity level, or a mention of one (she never states it, in any section)",
    inMarkers: true,
  },
];

/** Her wording: long dashes, her banned words, "hypothesized", a severity level. */
export function wordingHits(text: string, patterns: ReadonlyArray<{ id: string; pattern: RegExp; what: string; inMarkers?: boolean }> = WORDING_PATTERNS): WritingHit[] {
  const hits: WritingHit[] = [];
  const prose = sentences(withoutQuotes(withoutMarkers(text)));
  const whole = sentences(withoutQuotes(text));
  for (const wording of patterns) {
    for (const sentence of wording.inMarkers ? whole : prose) {
      if (!wording.pattern.test(sentence.text)) continue;
      hits.push({ id: wording.id, what: wording.what, sentence: sentence.text, paragraph: sentence.paragraph });
    }
  }
  return hits;
}

/* Quoted speech (p1q4) ------------------------------------------------------------------ */

/** Words that report what someone said, right before a quote: the quote is what a caregiver, a teacher or a professional said. */
/** What reports someone's words in the plan's and the map's fields: the past tense only, as "the adult says “first work”" is a cue. */
const REPORTED = /\b(?:said|stated|reported|told|explained|described|added|shared|commented|asked|wrote|noted|according to|in (?:her|his|their) words)\b[^"“.]{0,30}$/iu;

/**
 * Never quotes (her answers of 2026-11-27): every quoted span outside a marker, straight or
 * curly. A short phrase the plan teaches the child to say ("to say", "to request") is not
 * quoted speech. With `reportedOnly` (the plan's and the map's texts, where a cue the adult
 * gives or a phrase the child is taught is written in quotes), only a quote right after a word
 * that reports what someone said.
 */
export function quoteHits(text: string, options: { reportedOnly?: boolean } = {}): WritingHit[] {
  const hits: WritingHit[] = [];
  splitParagraphs(withoutMarkers(text)).forEach((paragraph, index) => {
    for (const match of paragraph.matchAll(/"([^"\n]{1,300})"|“([^”\n]{1,300})”/gu)) {
      const quoted = match[1] ?? match[2] ?? "";
      if (!/\p{L}/u.test(quoted)) continue;
      // A short phrase the plan teaches the child to say is not quoted speech (review round 1, finding 13).
      const before = paragraph.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0);
      if (/\bto (?:say|request)\s*$/iu.test(before) && quoted.trim().split(/\s+/u).length <= 4) continue;
      if (options.reportedOnly && !REPORTED.test(before)) continue;
      hits.push({ id: "quote", what: "quoted speech (she always paraphrases)", sentence: match[0], paragraph: index });
    }
  });
  return hits;
}

/* Dates and names in narrative (p1q1, p1q2, p1q5) --------------------------------------- */

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
/**
 * A coming change may give the day it starts ("will start on December 15, 2026"): the date is let
 * through only when a future verb governs it ("will", "starts", "is scheduled", or "beginning" inside
 * the sentence, as in "accepted her beginning December 15, 2026"), with the end of its span ("to
 * January 20, 2027"). A bare "from", "until", "through" or "to" never does: "Prior to
 * October 10, 2026" is a past date (review round 1, finding 7; review round 2, finding 2).
 */
const COMING_DATE = new RegExp(`\\b(?:will\\s+(?:[\\w,]+\\s+){0,6}?(?:on|from|by|in|starting|beginning|until|through|to)|(?:starts|begins|is (?:scheduled|planned|expected)(?: to \\w+)?)(?:\\s+(?:on|for|by|from))?|(?<=\\S\\s+)(?:beginning|starting)(?:\\s+on)?)\\s+(?:${MONTHS})\\s+\\d{1,2}(?:,\\s*\\d{4})?(?:,?\\s+(?:to|until|through)\\s+(?:${MONTHS})\\s+\\d{1,2})?`, "iu");
const CREDENTIALS = "Ph\\.?\\s?D|Psy\\.?\\s?D|M\\.?\\s?D|Ed\\.?\\s?D|D\\.?\\s?O|BCBA(?:-D)?|BCaBA|LMHC|LCSW|CCC-SLP|OTR/L|ARNP|APRN";

export const DATE_NAME_PATTERNS: Array<{ id: string; pattern: RegExp; what: string; unless?: RegExp }> = [
  // Not a fraction of trials ("2/10 opportunities") or "24/7".
  { id: "numeric-date", pattern: /\b(?!24\/7\b)\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b(?!\s+(?:of|opportunities|trials|items|attempts|probes|steps|sessions)\b)/u, what: "a numeric date (she gives the source, not the date; a needed date reads \"October 5, 2026\")" },
  { id: "full-date", pattern: new RegExp(`\\b(?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, "u"), what: "a date in narrative (only a coming change may give its day)", unless: COMING_DATE },
  { id: "doctor-name", pattern: /\bDr\.?\s+\p{Lu}/u, what: "a professional named by name (she names the role)" },
  { id: "credentials", // A credential or role before another one ("the RBT, BCaBA, and BCBA levels") is not a name.
    pattern: new RegExp(`\\b(?!(?:The|A|An|This|That|Each|Every|Any|No|Her|His|Their|Our|Your|RBTs?|${CREDENTIALS})\\b)\\p{Lu}[\\p{L}'’-]+,?\\s+(?:${CREDENTIALS})\\b`, "u"), what: "a person named with credentials (she names the role)" },
  { id: "honorific-name", pattern: /\b(?:Mr|Mrs|Ms|Miss)\.?\s+\p{Lu}/u, what: "a person named by title and surname (caregivers by relation, professionals by role)" },
];

/** Dates in narrative text, and people named by name, where code can tell. */
export function dateNameHits(text: string): WritingHit[] {
  const hits: WritingHit[] = [];
  for (const sentence of sentences(withoutQuotes(withoutMarkers(text)))) {
    for (const rule of DATE_NAME_PATTERNS) {
      // A date the exemption governs is taken out first, so another date in the same sentence is still found.
      const rest = rule.unless ? sentence.text.replace(new RegExp(rule.unless.source, `${rule.unless.flags.replace("g", "")}g`), " ") : sentence.text;
      if (!rule.pattern.test(rest)) continue;
      hits.push({ id: rule.id, what: rule.what, sentence: sentence.text, paragraph: sentence.paragraph });
    }
  }
  return hits;
}

/* Abbreviations (p1q7, p1q8) ------------------------------------------------------------ */

/** Never spelled out, in any section (her answer p1q8). */
export const ALWAYS_ALLOWED_ABBREVIATIONS = ["BCBA", "FAST", "MAS", "STO", "LTO", "BASC-3", "ABLLS-R"] as const;

/** Capitals that are no abbreviation to spell out: Roman numerals, times of day, a country. */
const NOT_ABBREVIATIONS = new Set(["II", "III", "IV", "VI", "VII", "VIII", "IX", "XI", "XII", "AM", "PM", "OK", "TV", "US", "USA"]);

/** A run of capitals (two or more letters), with digits or one hyphenated part ("BASC-3", "ABLLS-R", "RBTs"). */
const ABBREVIATION = /(?<![\p{L}\p{N}-])(\p{Lu}[\p{Lu}\p{N}]*\p{Lu}[\p{Lu}\p{N}]*(?:-[\p{Lu}\p{N}]+)?)(s)?(?![\p{L}\p{N}]|-[\p{L}\p{N}])/gu;

/**
 * Abbreviations whose first use in the text is not in parentheses after the full name: her
 * rule (p1q7) is the full name the first time in each section, with the abbreviation in
 * parentheses ("functional communication training (FCT)"), then the abbreviation alone. Each
 * section starts again, so a text is one section. Her always-allowed list (p1q8) is never
 * spelled out; "ABA Matrix" is the program's name.
 */
export function acronymHits(text: string): WritingHit[] {
  const hits: WritingHit[] = [];
  const seen = new Set<string>();
  const allowed = new Set<string>(ALWAYS_ALLOWED_ABBREVIATIONS);
  for (const sentence of writingSentences(withoutQuotes(withoutMarkers(text)))) {
    // A heading in capitals is not an abbreviation's first use ("TARGET BEHAVIORS").
    if (sentence.heading) continue;
    for (const match of sentence.text.matchAll(ABBREVIATION)) {
      const token = match[1];
      if (seen.has(token)) continue;
      seen.add(token);
      if (allowed.has(token) || NOT_ABBREVIATIONS.has(token)) continue;
      if (token === "ABA" && /^\s+Matrix\b/u.test(sentence.text.slice((match.index ?? 0) + match[0].length))) continue;
      // Spelled out: the first use is the one in parentheses right after the full name.
      if (sentence.text[(match.index ?? 0) - 1] === "(") continue;
      hits.push({ id: "acronym", what: "an abbreviation not written in full the first time in the section", sentence: sentence.text, paragraph: sentence.paragraph, detail: token });
    }
  }
  return hits;
}

/* Long sentences (p1q13) ---------------------------------------------------------------- */

/** Her limit: one idea per sentence, about 30 words (rules/style.md). */
export const LONG_SENTENCE_WORDS = 30;

/** Sentences of more than LONG_SENTENCE_WORDS words: a soft warning, she decides. */
export function longSentenceHits(text: string, limit = LONG_SENTENCE_WORDS): WritingHit[] {
  return writingSentences(withoutMarkers(text)).flatMap((sentence) => {
    const count = words(sentence.text).length;
    return count > limit ? [{ id: "long-sentence", what: `a sentence of more than ${limit} words`, sentence: sentence.text, paragraph: sentence.paragraph, detail: String(count) }] : [];
  });
}

/* All of them, as the app shows them ------------------------------------------------------ */

/** How the screen groups what the checks found, one line of words each (i18n writing.<group>). */
export type WritingGroup =
  | "long-dash"
  | "banned-word"
  | "hypothesized"
  | "severity-level"
  | "quote"
  | "date"
  | "name"
  | "acronym"
  | "data-density"
  | "meta"
  | "filler"
  | "first-person"
  | "addressed"
  | "promise"
  | "hours"
  | "scores"
  | "restraint"
  | "long-sentence";

export interface WritingFinding {
  group: WritingGroup;
  /** A soft warning (a long sentence): shown, never counted as an open check. */
  soft: boolean;
  /** The sentence or quote, as written. */
  excerpt: string;
  paragraph: number;
  /** The abbreviation, the count of numbers or of words. */
  detail?: string;
}

function groupOf(id: string): WritingGroup {
  if (id === "numeric-date" || id === "full-date") return "date";
  if (id === "doctor-name" || id === "credentials" || id === "honorific-name") return "name";
  if (id.startsWith("meta-") || id === "ai-voice") return "meta";
  if (id.startsWith("filler-") || id === "hedge-stack" || id === "superlative") return "filler";
  if (id === "scores-in-background") return "scores";
  return id as WritingGroup;
}

/** Where a text goes: a report section (its own rules apply), or a field of the case map or the plan pasted into ABA Matrix. */
export type WritingScope = { kind: "section"; section: ReportSectionId } | { kind: "field" };

/**
 * Every writing check on one text, in paragraph order. A report section gets them all. A field
 * of the case map or the plan (a definition, an example, a program, a glossary entry) gets the
 * ones that hold for any text she pastes: her wording, quotes of what someone said, dates,
 * names, and the sentences she would not write; abbreviations, data lists and sentence length
 * are read per section, where her rules put them.
 */
export function writingFindings(text: string, scope: WritingScope): WritingFinding[] {
  const section = scope.kind === "section" ? scope.section : null;
  const hits: Array<WritingHit & { soft?: boolean }> = [
    ...wordingHits(text),
    ...quoteHits(text, { reportedOnly: scope.kind === "field" }),
    ...dateNameHits(text),
    ...bannedPatternHits(section, text).filter((hit) => scope.kind === "section" || (hit.id !== "hours" && hit.id !== "first-person")),
  ];
  if (scope.kind === "section") hits.push(...acronymHits(text), ...dataDensityHits(text), ...longSentenceHits(text).map((hit) => ({ ...hit, soft: true })));
  return hits
    .map((hit) => ({ group: groupOf(hit.id), soft: hit.soft === true, excerpt: hit.sentence, paragraph: hit.paragraph, ...(hit.detail !== undefined ? { detail: hit.detail } : {}) }))
    .sort((a, b) => a.paragraph - b.paragraph);
}

/** The findings that count as open checks (the soft ones are shown, never counted). */
export function openWritingFindings(findings: readonly WritingFinding[]): number {
  return findings.filter((finding) => !finding.soft).length;
}
