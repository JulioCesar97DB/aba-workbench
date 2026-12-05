/*
 * deidentify(text, sheet): the text with every value of the client sheet and every
 * identifying pattern replaced by a stable placeholder, the list of what was found,
 * and the map that puts the values back (reidentify.ts). Runs on the clinician's
 * computer only; the map and the findings never leave it.
 *
 * One Deidentifier keeps its placeholders across calls, so every source of one
 * request (the notes, each PDF's text) uses the same [CAREGIVER 1] for the same person.
 *
 * When two findings overlap, the longer wins ("1234 Ficticio Street" is one address);
 * at equal length the sheet wins over a pattern. Any part of the shorter one left
 * outside the longer is hidden too, so nothing is left half-hidden.
 *
 * The days part of an age ("6;8;8") is dropped, not replaced: with a test date it would
 * give the date of birth (owner's decision, 2026-11-22). It is listed in `dropped`.
 */
import { isCommonWordName, isEverydayWord } from "./common-words.ts";
import { findDates, monthWords, parseIsoDate, ymdKey, type YMD } from "./dates.ts";
import { fold, foldString, originalRange, type Folded } from "./fold.ts";
import { COMPOUND_PARTICLES, findBrokenNames, findJoinedNames, findNames, findOcrNames, isCommonName, looseKey, peopleOf, soundKey, soundSkeleton, withinOne, type NameForm, type Person } from "./names.ts";
import { numberInWords, ordinalInWords } from "./number-words.ts";
import { looksRawOrEncoded, RawInputError } from "./raw-input.ts";
import { isCalendarWord, isKnownPlace, isProtectedTerm } from "./protected-words.ts";
import { ADDRESS_WORDS, findAgeDays, findPatterns, FOLDED_TITLE_BEFORE, KREYOL_RELATION_BEFORE, phoneKey, type PatternMatch } from "./patterns.ts";
import { birthDatePlaceholder, BRACKETED, looksLikePlaceholder, nicknamePlaceholder, numberedPlaceholder, personPlaceholder, type BirthDateForm, type NumberedKind } from "./placeholders.ts";
import type { ClientSheet, FoundKind } from "./sheet.ts";
import { findSequences, type SequenceValue } from "./sequences.ts";
import { Spans } from "./spans.ts";

export interface DeidentifyOptions {
  /** Today, for the date rule. */
  today?: Date;
  /**
   * A sheet name that is also an everyday word ("Will", "Rosa"), standing alone:
   * "capitalized" hides it when it starts with a capital and reports a lowercase one
   * as possible; "always" hides it in any case.
   */
  commonWordNames?: "capitalized" | "always";
  /**
   * Full dates other than the date of birth: "older-than-a-year" hides those more than
   * 12 months before today (they could be a birth date), "all" hides every one.
   */
  dates?: "older-than-a-year" | "all";
}

export interface MapEntry {
  placeholder: string;
  /** What the placeholder is restored as. */
  value: string;
  kind: FoundKind;
  /** It was a bare JSON number, sent in quotes ("[ADDRESS 2]"): restored without the quotes. */
  unquote?: boolean;
  /** The value as a JSON string decodes it, when it was written with JSON escapes (an escaped "í"): what reidentifyJson puts back in a parsed string. */
  decoded?: string;
}

/** What reidentify needs. Stays on the clinician's computer. */
export interface RestoreMap {
  entries: MapEntry[];
}

export interface Finding {
  placeholder: string;
  kind: FoundKind;
  /** "sheet": a value on the client sheet; "pattern": found by its shape. */
  source: "sheet" | "pattern";
  /** How many times it was replaced in this text. */
  count: number;
  /** Each different way it was written, as in the text. */
  originals: string[];
}

/**
 * Something for the review screen to show:
 * - left as it is but may identify: a sheet name that is also a common word, in lowercase
 *   ("common-word-name"); a sheet name inside a longer word ("name-inside-word", "Luciana");
 *   a distinctive word of the school alone ("school-word", "Martí"); a distinctive word of an "other" value in lowercase
 *   ("other-word", "delfines" for Club Delfines); a word that could be
 *   a shortened sheet name ("possible-nickname", "Vale" for Valeria);
 * - hidden, but the BCBA should check who it is: a name two people on the sheet share
 *   ("shared-name"), or a sheet name split by a space next to a short word that may be two
 *   ordinary words ("split-name", "mate o"), sent as [NAME n] and restored as written;
 * - left as it is, to check: a short sheet value (a date of birth with a two-digit year, a
 *   house number, a ZIP code with separators) met where it may be a score ("possible-sheet-value",
 *   "Raw scores | 19 | 3 | 14"): hidden only next to a label or written as a date.
 */
export interface Possible {
  text: string;
  start: number;
  end: number;
  reason: "common-word-name" | "name-inside-word" | "school-word" | "other-word" | "possible-nickname" | "sound-alike" | "shared-name" | "split-name" | "possible-sheet-value";
  /** The placeholder it has (hidden) or would get if the BCBA chooses to hide it. */
  placeholder: string;
  kind: FoundKind;
  hidden: boolean;
}

/** Removed from what is sent, with no placeholder: the days part of an age. */
export interface Dropped {
  text: string;
  start: number;
  end: number;
  reason: "age-days";
}

export interface DeidentifyResult {
  text: string;
  found: Finding[];
  possible: Possible[];
  dropped: Dropped[];
  map: RestoreMap;
}

/** The longest text one call accepts: what a PDF can give (2M characters); a typed source is far shorter. */
export const MAX_TEXT_LENGTH = 2_000_000;

interface Candidate {
  start: number;
  end: number;
  key: string;
  kind: FoundKind;
  source: "sheet" | "pattern";
  /** Lower wins at equal length. */
  rank: number;
  /** For a surname alone: which of the sheet's surname words it used. */
  surnameWords?: string;
  /** Assigns the placeholder, once the span is kept: numbers follow the reading order and only kept values enter the map. */
  create: () => void;
  /** Cut from a longer value that another span partly covers. */
  piece?: boolean;
  /** Removed, not replaced (the days part of an age). */
  drop?: boolean;
  /** A name that several people on the sheet share. */
  sharedWith?: Person[];
  /** A sheet name split by a space next to a short word: maybe two words. */
  split?: boolean;
}

interface Slot {
  placeholder: string;
  value: string;
  kind: FoundKind;
  /** Sent in quotes for a bare JSON number: restored without them. */
  unquote?: boolean;
}

const SCHOOL_GENERIC = new Set(
  `elementary middle high school academy preparatory prep preschool pre k prek vpk k8 8 center centre charter montessori learning
  early childhood primary senior junior escuela colegio daycare day care institute of the de la el and kindergarten program magnet
  christian catholic community public private international bilingual elem el sr jr`.split(/\s+/u),
);

const ARTICLES = new Set(["of", "the", "de", "la", "el", "and"]);

/**
 * A school's or an "other" value's words written as one, as handles, hashtags and file names write them (review round 14, M5):
 * every run of two or more of its words in order, generic words included, one word skipped at most ("CoralLakes",
 * "CoralLakesAcademy", "RitmoKids", "ritmo_kids"), with nothing, "_", "-" or "." between. Not a run of generic words alone, and
 * eight letters or more.
 */
function joinedRuns(tokens: string[], generic: Set<string>): RegExp[] {
  const words = tokens.filter((t) => !ARTICLES.has(t) && /^\p{L}+$/u.test(t));
  const runs = new Set<string>();
  for (let a = 0; a < words.length; a++) {
    for (let b = a + 2; b <= words.length; b++) {
      const run = words.slice(a, b);
      const skips = [run, ...run.slice(1, -1).map((_, k) => run.filter((__, j) => j !== k + 1))];
      for (const r of skips) if (r.length >= 2 && r.join("").length >= 8 && r.some((w) => !generic.has(w))) runs.add(r.map(escape).join("[_.-]?"));
    }
  }
  return [...runs].map((r) => new RegExp(`(?<![\\p{L}\\p{N}])${r}(?![\\p{L}\\p{N}])`, "gu"));
}

/** Every way of writing each canonical street word ("ter": terrace, terr, trce, ter). */
const ADDRESS_SPELLINGS = new Map<string, Set<string>>();
for (const [word, canonical] of Object.entries(ADDRESS_WORDS)) {
  if (!ADDRESS_SPELLINGS.has(canonical)) ADDRESS_SPELLINGS.set(canonical, new Set([canonical]));
  ADDRESS_SPELLINGS.get(canonical)!.add(word);
}
const DIRECTIONS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw"]);
const STREET_TYPES = new Set(["st", "ave", "rd", "blvd", "dr", "ln", "ct", "pl", "ter", "cir", "hwy", "pkwy", "trl", "plz", "sq", "way", "loop", "path", "row", "pike", "cl", "camino"]);
const TYPE_FIRST = new Set(["cl", "ave", "camino", "carrera", "paseo"]);
/** A street type's Spanish names, folded, by its canonical abbreviation. */
const SPANISH_TYPES: Record<string, string> = {
  ter: "terraza|terr\\.?", st: "calle|ri", ave: "avenida|av\\.?|avni", ct: "corte|kou", rd: "camino|carretera", blvd: "bulevar|boulevard",
  pl: "plaza|pl\\.?", cir: "circulo", dr: "paseo|via", ln: "callejon", way: "via", pkwy: "autopista", hwy: "autopista|carretera",
};
/** A street direction in Spanish, folded: "NO" or "noroeste" for NW. */
// After "la" alone: the long forms, and "SO" and "NE", which are no Spanish words; "NO" and "SE" are read with their capitals elsewhere.
const SPANISH_DIRECTIONS_LONG: Record<string, string> = { n: "norte", s: "sur", e: "este", w: "oeste", ne: "(?:ne|noreste|nordeste)", nw: "noroeste", se: "(?:sureste|sudeste)", sw: "(?:so|suroeste|sudoeste)" };
const SPANISH_DIRECTIONS: Record<string, string> = { n: "norte", s: "sur", e: "este", w: "(?:oeste|o)", ne: "(?:ne|noreste|nordeste)", nw: "(?:no|noroeste)", se: "(?:se|sureste|sudeste)", sw: "(?:so|suroeste|sudoeste)" };
const UNIT_WORD = "(?:apt|apartment|apto|apartamento|unit|suite|ste|no|#)\\.?";
/** City names that are also ordinary words: hidden only when capitalized. */
const COMMON_PLACE_WORDS = new Set(["sunrise", "plantation", "homestead", "sweetwater", "weston", "davie", "bay", "beach", "lakes", "gardens", "springs", "point", "park", "city", "village", "island", "key", "keys", "palm", "palms", "lake", "west", "north", "south", "east", "coral", "pines", "hollywood", "victoria", "paradise"]);

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SEPARATOR = "[\\s\\-.,'/#]+";
/** Between the words of the sheet's address: also nothing ("4471SW12th", from PDF text with lost spaces). */
const ADDRESS_SEPARATOR = "[\\s\\-.,'/#]*";
/** Between the cells of a form with one box per field: "9135 | SW | 112th | Pl" (review round 10, M5). */
const CELL_SEPARATOR = "[\\s\\-.,'/#|]*";
/** Before the house number: no digit (a letter may touch it: "at4471"). */
const NUMBER_START = "(?<![\\p{N}])";
const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";

function tokensOf(value: string): string[] {
  return foldString(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * Across a page: a dash or a soft hyphen (folded to nothing) at a line's end, any page furniture, the reader's page marker and
 * more furniture, then the rest of the word at a line's start (review round 19, M2). The marker is what the PDF reader writes;
 * the furniture around it is read by lines, whatever their length.
 */
const PAGE_BREAK = "(?:-?[ \\t]*\\r?\\n(?:[^\\n]*\\r?\\n){0,8}?[ \\t]*-{3}[ \\t]*page[ \\t]+\\d+[ \\t]+of[ \\t]+\\d+[ \\t]*-{3}[ \\t]*\\r?\\n(?:[^\\n]*\\r?\\n){0,8}?[ \\t]*)";

/** A word of 4 letters or more, also hyphenated or broken across a line or a page ("Mar-tí", "Mia-⏎mi", "Touss-⏎--- Page 3 of 7 ---⏎aint"). */
function brokenWord(word: string): string {
  if (word.length < 4 || !/^\p{L}+$/u.test(word)) return escape(word);
  return [...word].map(escape).join(`(?:-[ \\t]*(?:\\r?\\n[ \\t]*)?|[ \\t]*\\r?\\n[ \\t]*|${PAGE_BREAK})?`);
}

/** Matches the words of a value with any punctuation, spacing or line break between them; `broken` also takes each word hyphenated. */
function phraseRegex(tokens: string[][], broken = false): RegExp | null {
  if (tokens.length === 0) return null;
  const body = tokens.map((alternatives) => `(?:${alternatives.map(broken ? brokenWord : escape).join("|")})`).join(SEPARATOR);
  return new RegExp(`${B}${body}${E}`, "gu");
}

/** The key of a value found in a text: the same written form shares a placeholder; any other form has its own. */
function valueKey(kind: FoundKind, original: string): string {
  // Each written form has its own placeholder and restores exactly as written: "(305) 555-0142" and "305.555.0142" are two,
  // and so are "305-555-⏎0142" and "305-555- 0142".
  return `${kind}:${original}`;
}

/** Matches a number or a code with or without spaces, dashes, dots, slashes or brackets: "305 555 0142", "FL 123 - 456 - 789". */
function compactRegex(value: string): RegExp | null {
  const chars = foldString(value).replace(/[^\p{L}\p{N}]/gu, "");
  if (chars.length < 4) return null;
  // Digits at an end may touch letters ("fl9876543210", "ID9876543210x"), never other digits.
  const start = /^\p{N}/u.test(chars) ? "(?<![\\p{N}])" : B;
  const end = /\p{N}$/u.test(chars) ? "(?![\\p{N}])" : E;
  return new RegExp(`${start}${[...chars].map(escape).join("[\\s\\-.()/]{0,4}")}${end}`, "gu");
}

function canonicalAddressWord(word: string): string {
  return ADDRESS_WORDS[word] ?? word.replace(/^(\d+)(?:st|nd|rd|th)$/u, "$1");
}

/** A regex fragment for every way of writing one canonical street word, on folded text. */
function streetWord(canonical: string): string {
  if (/^\d+$/u.test(canonical)) {
    const words = Object.entries(ADDRESS_WORDS).filter(([, c]) => c === canonical).map(([w]) => w);
    // And in words: "One Hundred Twelfth", "forty-seventh" (review round 10, M16).
    const spelled = [ordinalInWords(Number(canonical)), numberInWords(Number(canonical))].filter((w): w is string => w !== null);
    return `(?:${[`${canonical}(?:st|nd|rd|th)?`, ...words, ...spelled].join("|")})`;
  }
  if (DIRECTIONS.has(canonical)) {
    const words = Object.entries(ADDRESS_WORDS).filter(([, c]) => c === canonical).map(([w]) => w);
    return `(?:${[...words, [...canonical].join("\\.?\\s?") + "\\.?"].join("|")})`;
  }
  return `(?:${[...(ADDRESS_SPELLINGS.get(canonical) ?? [canonical])].map(escape).join("|")})`;
}

interface SheetAddress {
  regexes: RegExp[];
  places: string[];
  /** A numbered street with its direction ("NW 47th Street" is 47, nw), for "la 47 NO", read with its capitals. */
  numbered: { name: string; dir: string; number: string; type: string } | null;
}

/** Reads a sheet address: "4471 SW 12th Terrace, Apt 3, Miami, FL 33135". */
function parseAddress(address: string): SheetAddress {
  const segments = address.split(",").map((s) => s.trim()).filter(Boolean);
  const places: string[] = [];
  let unit: string[] = [];
  let state = "";
  let zip = "";
  let streetTokens: string[] = [];
  segments.forEach((segment, i) => {
    const tokens = tokensOf(segment);
    if (i === 0 && tokens.some((t) => /\d/u.test(t))) {
      streetTokens = tokens.map(canonicalAddressWord);
      return;
    }
    // A unit word as a whole word, and a unit after it: a number, or one or two letters alone or before a digit ("Apt 4", "Ste 4B",
    // "Unit A", "Suite PH1"). "Steinhatchee", "Unity" and "Aptos" are cities, and so are "Ste. Genevieve", "Ste-Agathe" and
    // "Ste Marie" (client-sheet review, item 6; PR #44 check, F1).
    if (/^\s*(?:(?:apt|apartment|apto|apartamento|unit|suite|ste)(?![\p{L}])\.?[\s#-]*(?=\p{N}|\p{L}{1,2}(?![\p{L}])|\p{L}{1,2}\p{N})|#)/iu.test(segment)) {
      unit = tokens.slice(1);
      return;
    }
    // "FL 33135", "Miami FL 33135", "Florida": the state and the ZIP code come off the end.
    const last = tokens.at(-1);
    if (last && /^\d{5}$/u.test(last)) zip = tokens.pop()!;
    if (tokens.length && /^(?:[a-z]{2}|florida|georgia|texas)$/u.test(tokens.at(-1)!) && (zip || tokens.length === 1 || i === segments.length - 1)) state = tokens.pop()!;
    if (tokens.length) places.push(segment.replace(/\s+(?:[A-Z]{2}|Florida|Georgia|Texas)?\s*\d{5}(?:-\d{4})?$/u, "").replace(/\s+(?:[A-Z]{2}|Florida)$/u, "").trim());
  });
  const rest = [...streetTokens];
  const number = rest[0] && /^\d+[a-z]?$/u.test(rest[0]) ? rest.shift()! : "";
  const dir = rest[0] && DIRECTIONS.has(rest[0]) ? rest.shift()! : "";
  let typeFirst = "";
  let type = "";
  if (rest.length > 1 && TYPE_FIRST.has(rest[0])) typeFirst = rest.shift()!;
  else if (rest.length > 1 && STREET_TYPES.has(rest.at(-1)!)) type = rest.pop()!;
  const name = rest;
  const regexes: RegExp[] = [];
  if (name.length) {
    const nameBody = name.map(streetWord).join(SEPARATOR);
    const dirPart = dir ? `(?:${streetWord(dir)}${ADDRESS_SEPARATOR})?` : "";
    const tail = [
      unit.length ? `(?:${ADDRESS_SEPARATOR}${UNIT_WORD}[\\s#]*${unit.map(escape).join(SEPARATOR)})?` : "",
      ...places.map((p) => `(?:${ADDRESS_SEPARATOR}${tokensOf(p).map(escape).join(SEPARATOR)})?`),
      state ? `(?:${ADDRESS_SEPARATOR}(?:${escape(state)}|${state === "fl" ? "florida" : escape(state)}))?` : "",
      zip ? `(?:${ADDRESS_SEPARATOR}${escape(zip)}(?:-\\d{4})?)?` : "",
    ].join("");
    if (typeFirst) {
      const body = `${streetWord(typeFirst)}${ADDRESS_SEPARATOR}${nameBody}`;
      // "15 Calle del Mar", "C/ del Mar", and the number after the street: "c. del Mar #15", "Calle del Mar no. 15".
      const numberAfter = number ? `(?:${ADDRESS_SEPARATOR}(?:#|no\\.?|num\\.?|numero)?${ADDRESS_SEPARATOR}${escape(number)})?` : "";
      regexes.push(new RegExp(`${B}${number ? `(?:${escape(number)}(?![\\p{N}])${ADDRESS_SEPARATOR})?` : ""}${body}${numberAfter}${tail}${E}`, "gu"));
    } else {
      const typePart = type ? `(?:${ADDRESS_SEPARATOR}${streetWord(type)})` : "";
      // With its number, the type may be left out ("4471 SW 12th"); without it, the type must be there ("SW 12th Terrace").
      // The number ends before the street ("201 5th", never "2015").
      if (number) regexes.push(new RegExp(`${NUMBER_START}${escape(number)}(?![\\p{N}])${ADDRESS_SEPARATOR}${dirPart}${nameBody}${typePart}?${tail}${E}`, "gu"));
      // The street split into table cells, its words in order and its direction or its type there ("Street | SW | 112th | Pl"): a
      // number and a name alone in cells ("Raw | 102 | 5") are as often scores (review round 10, M5).
      if (dir || type) {
        const cells = (parts: string[]) => parts.join(CELL_SEPARATOR);
        const numberCell = number ? `(?:${escape(number)}(?![\\p{N}])${CELL_SEPARATOR})?` : "";
        const nameCells = name.map(streetWord);
        if (dir) regexes.push(new RegExp(`${NUMBER_START}${numberCell}${cells([streetWord(dir), ...nameCells])}${type ? `(?:${CELL_SEPARATOR}${streetWord(type)})?` : ""}${E}`, "gu"));
        if (type) regexes.push(new RegExp(`${NUMBER_START}${numberCell}${dir ? `(?:${streetWord(dir)}${CELL_SEPARATOR})?` : ""}${cells([...nameCells, streetWord(type)])}${E}`, "gu"));
      }
      // Without its number before it, the number may come after ("NW 47th Street 2287", "NW 47th St #2287"; review round 9, M3).
      const numberAfter = number ? `(?:${ADDRESS_SEPARATOR}(?:#|no\\.?|num\\.?|numero)?${ADDRESS_SEPARATOR}${escape(number)}(?![\\p{N}]))?` : "";
      if (type) regexes.push(new RegExp(`${B}${dirPart}${nameBody}${typePart}${numberAfter}${tail}${E}`, "gu"));
      // A numbered street in Spanish word order, its direction in Spanish or English: "Calle 47 NO", "calle 47 del noroeste",
      // "la 47 NW", "C/ 47 SW #2287", "2287 de la calle 47 del noroeste" (review round 9, M3).
      if (dir && name.length === 1 && /^\d+$/u.test(name[0])) {
        // After "la" alone, only a direction that is no ordinary word ("la 47 NW", "la 47 del noroeste"; "la 47 no fue" is Spanish for "was not").
        const esDir = (short: boolean) => `(?:del${ADDRESS_SEPARATOR})?(?:${short ? SPANISH_DIRECTIONS[dir] : SPANISH_DIRECTIONS_LONG[dir]}|${streetWord(dir)})`;
        // The street's type may stand before or after the number: "Calle 112 Pl. SO", "la Place 112 SO" (review round 10, M14).
        // And its Spanish names: Terrace is "Terraza", Street "Calle", Avenue "Avenida" (review round 11, M4).
        const typeWord = type ? `(?:${streetWord(type)}${SPANISH_TYPES[type] ? `|${SPANISH_TYPES[type]}` : ""})` : "";
        const number47 = typeWord
          ? `(?:${typeWord}${ADDRESS_SEPARATOR})?${name[0]}(?:st|nd|rd|th|a|o)?(?:${ADDRESS_SEPARATOR}${typeWord})?`
          : `${name[0]}(?:st|nd|rd|th|a|o)?`;
        const typeFirstWord = typeWord ? `|${typeWord}` : "";
        const body = `(?:(?:calle|c/|cll\\.?|cl\\.?${typeFirstWord})${ADDRESS_SEPARATOR}${number47}${ADDRESS_SEPARATOR}${esDir(true)}|la${ADDRESS_SEPARATOR}${number47}${ADDRESS_SEPARATOR}${esDir(false)})`;
        // The number and direction first, then the Spanish type and the street's number: "4418 NE Terraza 154".
        if (typeWord && number) regexes.push(new RegExp(`${NUMBER_START}${escape(number)}(?![\\p{N}])${ADDRESS_SEPARATOR}${esDir(true)}${ADDRESS_SEPARATOR}${typeWord}${ADDRESS_SEPARATOR}${name[0]}(?:st|nd|rd|th|a|o)?${tail}${E}`, "gu"));
        const before = number ? `(?:${escape(number)}${ADDRESS_SEPARATOR}(?:de${ADDRESS_SEPARATOR}(?:la${ADDRESS_SEPARATOR}(?=calle|c/|cll|cl|${type && SPANISH_TYPES[type] ? SPANISH_TYPES[type] : "(?!)"})|(?=la)))?)?` : "";
        regexes.push(new RegExp(`${B}${before}${body}${numberAfter}${tail}${E}`, "gu"));
      }
      // With its type in Spanish or Haitian Creole and no direction needed: the type word is the evidence ("la 27 corte",
      // "la corte 27", "27 corte del noroeste", "27yèm Kou NW"; review round 12, M4).
      if (type && SPANISH_TYPES[type] && name.length === 1 && /^\d+$/u.test(name[0])) {
        const es = `(?:${SPANISH_TYPES[type]})`;
        const num = `${name[0]}(?:st|nd|rd|th|a|o|yem|em|e)?`;
        const dirOpt = dir ? `(?:${ADDRESS_SEPARATOR}(?:del${ADDRESS_SEPARATOR})?(?:${SPANISH_DIRECTIONS_LONG[dir]}|${streetWord(dir)}))?` : "";
        const lead = number ? `(?:${escape(number)}(?![\\p{N}])${ADDRESS_SEPARATOR}(?:de${ADDRESS_SEPARATOR})?)?` : "";
        regexes.push(new RegExp(`${B}${lead}(?:la${ADDRESS_SEPARATOR})?(?:${es}${ADDRESS_SEPARATOR}${num}|${num}${ADDRESS_SEPARATOR}${es})${dirOpt}${numberAfter}${tail}${E}`, "gu"));
      }
    }
  }
  return { regexes, places, numbered: dir && name.length === 1 && /^\d+$/u.test(name[0]) ? { name: name[0], dir, number, type: type ? streetWord(type) : "" } : null };
}

/** A URL, a query string, an email address or a file name. */
// Each open-ended part starts where its run of characters starts, so a long run ("a.b.c.d…") is read once, not once per character.
const LINKS = /(?:https?:\/\/|www\.)[^\s<>"'()[\]]+|mailto:[^\s<>"']+|(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|(?<![^\s/\\<>"'|])[^\s/\\<>"'|]+\.(?:pdf|docx?|xlsx?|csv|txt|rtf|jpe?g|png|heic|gif|mp4|mov|m4a|zip)\b|\?[^\s?]*=[^\s]*|(?<!\S)[^\s]*%[0-9A-Fa-f]{2}[^\s]*/gu;

/**
 * Whether a sheet sequence could be scores rather than the value: a short one (a two-digit
 * year, a house number, a ZIP code written apart), one spread over table cells, and a date of
 * birth not written as a date ("2 | 0 | 1 | 2 | 1 | 2" in an item-score row is not 2012-01-02).
 */
function needsContext(match: { tag: string; short: boolean; whole: boolean; dateLike: boolean; gaps: string[]; pieces: number[] }): boolean {
  // A date of birth written as a date ("3/14/20"): the value. A house number written so ("1-0-2") is still a score's form.
  if (match.tag === "dob" && match.dateLike) return false;
  if (match.short) return !(match.whole && match.tag === "zip");
  if (match.whole) return false;
  if (match.tag !== "dob" && match.tag !== "address" && match.tag !== "zip") return false;
  if (match.tag === "dob") {
    // Written as a date with its four-digit year, in any layout and with any label or none ("Client: Mateo | 03 | 14 | 2020"): the value.
    // No score row holds a month, a day and a matching birth year in a row. Single digits apart ("2 | 0 | 1 | 2 | 1 | 2") can be scores.
    const p = match.pieces;
    const asDate = (p.length === 3 && ((p[2] === 4 && p[0] <= 2 && p[1] <= 2) || (p[0] === 4 && p[1] <= 2 && p[2] <= 2))) || (p.length === 2 && (p[0] === 4 || p[1] === 4));
    return !asDate;
  }
  return match.gaps.some((g) => g.includes("|"));
}

/** A birthday, birth or date-of-birth word, in English or Spanish. */
const BIRTHDAY_WORD = /(?<![\p{L}])(?:dob|d\.o\.b\.?|b-?day|birthday|birthdate|date[ \t]+of[ \t]+birth|cumple\p{L}*|naci[oó]|nacid[oa][ \t]+el|nacimiento|f\.?[ \t]?nac\.?)(?![\p{L}])/iu;
/** Words that make the next number pair a birthday only right before it: "born on 3/14", "b. 3/14", "turns 7 on 3/14". */
const BIRTHDAY_RIGHT_BEFORE = /(?<![\p{L}])(?:born(?:[ \t]+on)?|b\.|turns?[ \t]+\d{1,2}[ \t]+(?:on|el))[ \t]*:?[ \t]*$/iu;

/** Whether a birthday word stands before `start` in the same clause, or in the first cell of its table row. */
function birthdayBefore(text: string, start: number): boolean {
  const from = Math.max(0, start - 120);
  const lineStart = from + text.slice(from, start).lastIndexOf("\n") + 1;
  const before = text.slice(lineStart, start);
  const clause = before.slice(Math.max(before.lastIndexOf(". "), before.lastIndexOf(";"), before.lastIndexOf("?"), before.lastIndexOf("!")) + 1);
  if (BIRTHDAY_WORD.test(clause) || BIRTHDAY_RIGHT_BEFORE.test(before)) return true;
  return before.includes("|") && BIRTHDAY_WORD.test(before.split("|").find((c) => c.trim() !== "") ?? "");
}

/** Whether a number pair reads as a ratio: one of a list of them, or next to a trial word ("8/10 correct", "accuracy 9/10"). */
function ratioContext(text: string, start: number, end: number): boolean {
  // One of a list of ratios: another ratio right before or after it, apart only by a comma, a bar, a semicolon or "and" ("8/10, 9/10").
  const RATIO = "\\d{1,3}[ \\t]*\\/[ \\t]*\\d{1,3}";
  const JOIN = "[ \\t]*(?:[,;|]|and|y|or)[ \\t]*";
  if (new RegExp(`(?<![\\d/])${RATIO}${JOIN}$`, "u").test(text.slice(Math.max(0, start - 20), start))) return true;
  if (new RegExp(`^${JOIN}${RATIO}(?![\\d/])`, "u").test(text.slice(end, end + 20))) return true;
  if (/^[ \t]*(?:\(?\d+[ \t]*%|correct\p{L}*|incorrect|trials?|opportunit\p{L}*|prompt\p{L}*|independ\p{L}*|responses?|ioa|apgar|ensayos?|oportunidades|aciertos|correctas?|intentos|on[ \t]+(?:mands?|tacts?|intraverbals?|echoics?|listener|probes?|targets?|programs?|goals?|trials?))/iu.test(text.slice(end, end + 25))) return true;
  return /(?<![\p{L}])(?:of|per|de|rate|rates|accuracy|score|scored|scores|got|earned|reached|apgar|mands?|tacts?|ioa|trials?|ensayos?|aciertos|precisi[oó]n|data)[ \t]*[:=]?[ \t]*$/iu.test(text.slice(Math.max(0, start - 25), start));
}

/**
 * Whether three numbers that read as the date of birth with its four-digit year belong to
 * something else: an age range before a year ("ages 2-5, 2019 edition", "Ages 3–14 (2020
 * norms)"), a list of numbers ("Trials by year: 3 14 2018 2019"), a score or norm word before
 * or after them ("Raw 11 | 5 | 2019 norm table", "Score table: 3 | 14 | 2020 | norms"). Then
 * they are hidden only in context, like the short forms. The birthday's own month and day
 * after them ("3 14 2020 3 14") is no list.
 */
function numbersListContext(text: string, start: number, end: number, original: string, dob: YMD | null): boolean {
  if (/^\d{1,2}[ \t]*[-\u{2013}\u{2014}][ \t]*\d{1,2}[ \t]*[,(]/u.test(original) || /[()[\]]/u.test(original)) return true;
  const after = text.slice(end, end + 40);
  const before = text.slice(Math.max(0, start - 40), start);
  const pair = /^[ \t|,;]*(\d{1,2})[ \t|/.-]+(\d{1,2})(?!\d)/u.exec(after);
  const birthday = pair && dob && ((+pair[1] === dob.month && +pair[2] === dob.day) || (+pair[2] === dob.month && +pair[1] === dob.day));
  // Another reading of the date of birth right after ("03 14 2020 2020 3 14") is no list either.
  const triple = /^[ \t|,;]*(\d{1,4})[ \t|/.-]+(\d{1,2})[ \t|/.-]+(\d{1,4})(?!\d)/u.exec(after);
  const again = triple && dob && [[triple[1], triple[2], triple[3]], [triple[3], triple[1], triple[2]], [triple[3], triple[2], triple[1]]].some(([y, m, d]) => +y === dob.year && ((+m === dob.month && +d === dob.day) || (+d === dob.month && +m === dob.day)));
  // The first item of a list of years that starts at the birth year ("Seen 3 14 2020 2021 2022 for evaluations"): the date of birth.
  const years = /^(?:[ \t|,;]+(?:19|20)\d{2}(?!\d))+/u.exec(after);
  const yearList = years !== null && !/^[ \t|,;]*\d/u.test(after.slice(years[0].length)) && !/\d/u.test(before) && !/(?:trials?|years?|by)[ \t:]*$/iu.test(before);
  if (/^[ \t|,;]*\(?\d/u.test(after) && !birthday && !again && !yearList) return true;
  const noun = /^[ \t|,;)\]]*(norm|edition|ed\.|version|table|cohort|session|trial|item|student|point|score|standard|scaled|percentile|%|raw|ensayo|edici)/iu.exec(after);
  // "3 14 2020 trials." with no other number around: the date of birth, then a word.
  const lone = noun !== null && /^(?:session|trial)/iu.test(noun[1]) && !/\d/u.test(before) && !/\d/u.test(after.slice(noun[0].length, noun[0].length + 20));
  if (noun && !lone) return true;
  return /(?<![\p{L}])(?:ages?|edad(?:es)?|grades?|raw|scores?|tables?|norms?|items?|trials?|years?|percentiles?|standard|scaled|range|rango|puntuaci\p{L}*)(?![\p{L}])[^|\n\d]{0,12}[|:]?[ \t]*$/iu.test(before);
}

/** A house-number word right before a number ("dirección 4471", "house number 4471", "lives at # 4471"). */
// A JSON key counts too ("house":"4471", "address_number": 4471, "number":"4471"; review round 9, M4).
const HOUSE_BEFORE =
  /(?:(?<![\p{L}])(?:address|addr\.?|direcci[oó]n|domicilio|house(?:[ \t]+(?:number|no\.?|#))?|casa|lives[ \t]+at|vive[ \t]+en(?:[ \t]+el)?|street[ \t]+number|n[uú]mero(?:[ \t]+de[ \t]+casa)?|calle)|"[\p{L}_-]*(?:house|address|addr|street|casa|direcci[oó]n|domicilio)[\p{L}_-]*"|"(?:number|num|no|nro|n[uú]mero)")[ \t]*"?[ \t]*(?:[:#|]|no\.?|n[º°]\.?)?[ \t]*"?[ \t]*#?[ \t]*$/iu;
/** A count noun right after a number: "102 trials", "102 correct responses", "102 ensayos". */
const COUNT_AFTER = /^[ \t]*(?:%|x\b|trials?|responses?|correct|incorrect|ensayos?|times|minutes?|mins?|sessions?|items?|points?|opportunit\p{L}*|prompts?|units?|targets?|veces|respuestas|aciertos)/iu;
/** A street direction or a street after a number: "4471 SW 12th", "102 NW 5th St", "4471 Main Street". */
const STREET_AFTER = /^[ \t]+(?:(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West)\.?(?=[ \t,]|$)|\S+[ \t]+(?:street|st|avenue|ave|av|terrace|terr|ter|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|way|place|pl|circle|cir|highway|hwy|parkway|pkwy)\b\.?)/iu;

/** Whether a house number written on its own is the house number: right after a house word or right before its street, never a count or part of a code. */
function houseInContext(text: string, start: number, end: number, unit = false): boolean {
  if (/[\p{L}\p{N}]/u.test(text[start - 1] ?? "") || /[\p{L}\p{N}]/u.test(text[end] ?? "")) return false;
  const after = text.slice(end, end + 40);
  if (COUNT_AFTER.test(after)) return false;
  return HOUSE_BEFORE.test(text.slice(Math.max(0, start - 40), start)) || (unit && UNIT_BEFORE.test(text.slice(Math.max(0, start - 40), start))) || STREET_AFTER.test(after);
}

/** A hyphen, maybe a line break, and a word in lowercase after a name word: "Ana-⏎lysis". */
const HYPHEN_TAIL = /^-[ \t]*(?:(?:\r\n|[\n\r\v\f\u{85}\u{2028}\u{2029}])[ \t]*)?(\p{Ll}\p{L}*)/u;
/** Words that make a compound after a name and a hyphen: "Ana-led", "Eva-related goals". */
const COMPOUND_TAILS = new Set(
  `related led like based focused specific centered centred directed initiated preferred approved friendly style type shaped sized owned made chosen
  selected driven only free oriented appropriate level aged years year time times day days prompted mediated implemented delivered`.split(/\s+/u),
);
/** Words a coined token-economy or glossary word glues to a name: "Santiagotime", "QUINOBOARD", "Mateobucks". */
const COINED_TAILS = new Set(
  `board boards time times bucks buck tokens token points point power star stars chart charts card cards book books bot coins coin cash money bank
  club day days land world zone corner box jar ville fest party cam pad show style mode way rules check list plan team buddy pal pals squad crew
  pass ticket tickets reward rewards bingo game games dollars bux`.split(/\s+/u),
);

/** Ordinary words of these texts that start with a short given name, hyphenated at a line end: kept without a report ("Ana-⏎lysis"). */
const KNOWN_HYPHENATED = new Set(
  `analysis analyses analyst analysts analytic analytical analytics analyze analyzed analyzes analyzing analisis analista analistas analizar
  evaluation evaluations evaluate evaluated evaluates evaluating evaluator evaluators evaluative evaluacion evaluaciones evaluar evaluado evaluada
  anatomy anatomical anaphylaxis anamnesis analog analogous analogue animal animals animated anniversary annual maximum minimum sample samples
  benefit benefits benefited danger dangerous teoria teorico teorica teorias martes market margin marginal marking solution solutions solucion
  soluciones solicitud solid tomorrow evident everything evening leopard leotard`.split(/\s+/u),
);

/** A unit word right before a number, or a "#" standing alone before it: "Unit 1405", "Apt. 1405", "suite #1405", "#1405". For the sheet's unit number only ("clinic suite 102" is not the house number 102). */
const UNIT_BEFORE = /(?:(?<![\p{L}])(?:apt|apartment|apto|apartamento|unit|suite|ste)\.?[ \t]*(?:#|no\.?|n[º°]\.?)?|(?:^|[\s(,;])#)[ \t]*$/iu;

/**
 * Right before the sheet's unit, in folded text: a unit word ("Apt.", "unidad", "the BCBA's apartment is"), a JSON key naming a unit
 * ("unit":"12B", "apt_no": "12B"), or a lone "#", with an optional colon, "#" or "no." between.
 */
function unitContext(homeOnly: boolean): string {
  // Kreyòl and French too: apatman, aptman, ap, appartement, appt, app, dpto, logement, chanm, porte (review round 13, M4).
  const home = "apt|apartment|apto|apartamento|depto|departamento|dpto|apatman|aptman|appartement|appt|app|ap|logement|chanm";
  const words = homeOnly ? home : `${home}|unit|suite|ste|unidad|inite|rm|room|porte|number`;
  const keys = homeOnly ? "apt|apartment|apto" : "unit|apt|apartment|suite|unidad|apto";
  return `(?<=(?:(?<![\\p{L}])(?:${words})\\.?(?:[ \\t]+(?:is|es|number|no\\.?|num\\.?))?|"[\\p{L}_\\-]*(?:${keys})[\\p{L}_\\-]*")[ \\t]*"?[ \\t]*:?[ \\t]*"?[ \\t]*(?:\\|[ \\t]*)?(?:-[ \\t]*)?(?:#|no\\.?|n[oº°]\\.?)?[ \\t]*|(?:^|[\\s(,;|"])#[ \\t]*)`;
}

interface SchoolToken {
  word: string;
  core: boolean;
  regex: RegExp;
}

/** How district systems abbreviate a school's generic words. */
const SCHOOL_ABBREVIATIONS: Record<string, string[]> = {
  center: ["ctr", "cntr", "cent"], centre: ["ctr"], elementary: ["elem", "el", "elm"], academy: ["acad", "aca"], school: ["sch", "schl"],
  middle: ["mid", "ms"], high: ["hs"], preparatory: ["prep"], senior: ["sr"], junior: ["jr"], community: ["comm", "cmty"], international: ["intl"],
};

/** A school's words with their abbreviated forms: each word whole, cut to 3 or more letters, or as its consonants; "K-8" as one word. */
function schoolTokenForms(tokens: string[]): SchoolToken[] {
  const words: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === "k" && /^\d+$/u.test(tokens[i + 1] ?? "")) words.push(`k${tokens[++i]}`);
    else words.push(tokens[i]);
  }
  return words.map((word) => {
    const core = !SCHOOL_GENERIC.has(word) && !/^k\d+$/u.test(word);
    const forms = [escape(word)];
    if (/^k\d+$/u.test(word)) forms.push(`k[\\s-]?${word.slice(1)}`);
    for (const abbreviation of SCHOOL_ABBREVIATIONS[word] ?? []) forms.push(`${abbreviation}\\.?`);
    if (core && word.length >= 4) {
      for (let k = word.length - 1; k >= 3; k--) forms.push(`${escape(word.slice(0, k))}\\.?`);
      const consonants = word[0] + word.slice(1).replace(/[aeiouy]/gu, "");
      if (consonants.length >= 3 && consonants !== word) forms.push(`${escape(consonants)}\\.?`);
    }
    return { word, core, regex: new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.join("|")})(?![\\p{L}\\p{N}])`, "gu") };
  });
}

/** A school's type words, as they stand before its name in Spanish: "Escuela Arboleda", "Colegio Almendros". */
const SCHOOL_TYPES = "escuela|colegio|academia|instituto|centro|school|academy|preescolar|kinder|jardin";

/** The words of an "other" sheet value that are not its own: what kind of place it is, articles. */
const OTHER_GENERIC = new Set(
  `club church iglesia team equipo clinic clinica center centre centro academy academia gym gimnasio liga league school escuela program programa
  camp campamento group grupo the of de del la las los el and y san santa saint
  therapy therapies terapia terapi behavior behavioral behaviour conducta autism autismo learning aprendizaje speech language services
  servicios care daycare kids children pediatric pediatrics development developmental desarrollo health salud aba family familia
  eglise legliz temple tanp chapel chapelle paroisse parroquia capilla ministry ministerio mission
  respite waiver program programa programs`.split(/\s+/u),
);

/**
 * The digit strings an international sheet phone is written as: its whole number with the country code, its national number,
 * that number with a trunk "0", and the number without its first group (the area code) when 7 or more digits remain.
 * Empty for a US or Canadian number, which phoneKey already covers.
 */
export function internationalForms(phone: string): string[] {
  const trimmed = phone.trim();
  const prefix = /^(?:\+|00|011)[ \t.-]*\(?/u.exec(trimmed);
  if (!prefix) return [];
  const groups = trimmed.slice(prefix[0].length).split(/[^\d]+/u).filter(Boolean);
  if (groups.length < 2 || groups[0] === "1") return [];
  const [country, ...rest] = groups;
  const national = rest.join("");
  const out = new Set([country + national, "00" + country + national, "011" + country + national, national, "0" + national]);
  if (rest.length >= 2 && rest.slice(1).join("").length >= 7) out.add(rest.slice(1).join(""));
  return [...out].filter((d) => d.length >= 7);
}

/** The value decoded as the inside of a JSON string, when it holds a JSON escape and decodes to something else. */
function jsonDecoded(value: string): { decoded: string } | Record<string, never> {
  if (!value.includes("\\")) return {};
  try {
    const decoded = JSON.parse(`"${value}"`) as string;
    return decoded !== value ? { decoded } : {};
  } catch {
    return {};
  }
}

/** How forms write a word of a multi-word city: directions abbreviated or in Spanish and French, USPS city-word abbreviations. */
const CITY_WORD_FORMS: Record<string, string[]> = {
  north: ["n\\.?", "no\\.?", "nort?h?\\.?", "norte(?:[ \\t]+de)?", "nord"],
  south: ["s\\.?", "so\\.?", "sur(?:[ \\t]+de)?", "sud"],
  east: ["e\\.?", "este(?:[ \\t]+de)?", "est"],
  west: ["w\\.?", "oeste(?:[ \\t]+de)?", "ouest"],
  beach: ["bch\\.?", "bea\\.?"],
  heights: ["hts\\.?", "hgts\\.?"],
  springs: ["spgs\\.?", "spg\\.?"],
  gardens: ["gdns\\.?"],
  lakes: ["lks\\.?"],
  lake: ["lk\\.?"],
  // A state's name inside a city's ("Florida City" as "Fla. City"; the fixed set, 2026-11-30); so the state alone is not hidden as the city.
  florida: ["fla\\.?"],
  point: ["pt\\.?", "pte\\.?"],
  village: ["vlg\\.?", "vil\\.?"],
  island: ["is\\.?", "isl\\.?"],
  park: ["pk\\.?"],
  fort: ["ft\\.?"],
  saint: ["st\\.?", "ste\\.?"],
  mount: ["mt\\.?"],
  city: ["cy\\.?"],
};

/** Name words that are function words in Kreyòl, Spanish or French, or Kreyòl everyday words: hidden only with a title, a label, an initial or the full name. */
const FUNCTION_WORD_NAMES = new Set([
  "li", "la", "le", "de", "se", "mi", "ki", "pa", "ou", "nou", "yo", "an", "a", "e", "o", "y", "lo", "su", "tu", "te", "ne", "en", "du",
  // Kreyòl everyday words that are also pet names: "fè dodo" (sleep), "kè" (heart), "grann", "ti" (review round 17, O1).
  "dodo", "ke", "grann", "gran", "ti", "manman", "papa", "tonton", "matant", "bebe",
]);

/** A name with a title or a label before it ("Ms. Li", "Case manager: Li", "<Li>"), or an initial after it ("Li, M."). */
function titledName(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 30), start);
  const after = text.slice(end, end + 6);
  return /(?:(?<![\p{L}])(?:mr|mrs|ms|mx|miss|dr|sr|sra|srta|madan|msye|mme|mlle|mr|prof|lic|dra|doña|don|teacher|maestra)\.?|[:|<"'(@])[ \t]*$/iu.test(before) || /^,?[ \t]*\p{Lu}\./u.test(after) || /^>/u.test(after);
}

/** Degrees whose letters are also a person's initials ("M.S.", "M.A.", "B.S."), dotted or not. */
const DEGREE = /^(?:m\.?[ \t]?s|m\.?[ \t]?a|b\.?[ \t]?s|b\.?[ \t]?a|m\.?[ \t]?d|r\.?[ \t]?n|m\.?[ \t]?ed|ph\.?[ \t]?d|psy\.?[ \t]?d|ed\.?[ \t]?d|m\.?[ \t]?s\.?[ \t]?w|l\.?[ \t]?c\.?[ \t]?s\.?[ \t]?w)\.?$/iu;
/** Credentials after a degree in a signature. */
const CREDENTIAL = /^[ \t]*,?[ \t]*(?:bcba-?d?|bcaba|rbt|ccc-slp|slp|lmhc|lcsw|otr\/l|ot|pt|dpt|psyd|phd|lmft|np|aprn|faap|m\.?ed\.?)(?![\p{L}])/iu;

/**
 * Whether the initials at [start, end) are a degree in a signature, not a person: after a name and a comma ("Ana Paz, M.S."),
 * before a credential ("M.S., BCBA"), or in brackets after a degree's name ("Master of Science (M.S.)"). "M.S. picked him up"
 * is still a person.
 */
function isCredential(text: string, start: number, end: number): boolean {
  if (!DEGREE.test(text.slice(start, end).trim())) return false;
  const before = text.slice(Math.max(0, start - 40), start);
  const after = text.slice(end, end + 20);
  return /\p{L}[.)]?[ \t]*,[ \t]*$/u.test(before) || CREDENTIAL.test(after) || (/(?:master|bachelor|doctor|science|arts|education)\p{L}*[^()\n]{0,30}\($/iu.test(before) && /^\)/u.test(after));
}

/** A name as said, to compare a pet name's syllables with it: dj and g before e or i as j, gu as g, no h. */
function sayAs(folded: string): string {
  return folded.replace(/dj/gu, "j").replace(/gu(?=[ei])/gu, "g").replace(/g(?=[ei])/gu, "j").replace(/h/gu, "");
}

/** A counting word right before a number: "Room 33135" is a room. */
const COUNT_BEFORE = /(?<![\p{L}])(?:room|page|pages|total|code|item|items|score|scores|raw|trials?|session|cpt|claim|invoice|units?\s+of|count|n)[ \t]*[:=#]?[ \t]*$/iu;

/** Labels that make a short number on their line or in their cell a sheet value, not a score. */
const VALUE_LABEL = /(?<![\p{L}])(?:house(?:\s+number)?|casa|lives\s+at|vive\s+en|n[uú]mero|sw|nw|ne|se|street|st|avenue|ave|av|terrace|terr|ter|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|apt|apto|suite|unit|calle|cll|dob|d\.o\.b|birth\w*|born|bday|cumple\w*|nacimiento|naci[oó]|fecha\s+de\s+nac\w*|f\.?\s?nac\w*|address\w*|addr|street|calle|direcci[oó]n|domicilio|zip|zip\s*code|postal|c[oó]digo\s+postal|phone|tel\w*|cell\w*|cel|mobile|celular|m[oó]vil|medicaid|member|mrn|policy|ssn|record|id)(?![\p{L}])/iu;

/**
 * Whether a short sheet value found at [start, end) is in its context: written with one date
 * separator throughout ("03/14/20"), or next to a label on its line (prose) or in its row's first
 * cell or its own cell (a table). A table row whose first cell is not such a label is a score row.
 */
function shortInContext(text: string, start: number, end: number, match: { dateLike: boolean }, names?: RegExp | null): boolean {
  if (match.dateLike) return true;
  // "b." (born) right before it: "Mateo b. 3 14 20".
  if (/(?<![\p{L}])b\.?[ \t]*$/iu.test(text.slice(Math.max(0, start - 6), start))) return true;
  // The line around it, at most 200 characters each way (a text without line breaks stays linear).
  const from = Math.max(0, start - 200);
  const lineStart = from + text.slice(from, start).lastIndexOf("\n") + 1;
  const after = text.slice(end, end + 200);
  const lineEnd = after.includes("\n") ? end + after.indexOf("\n") : end + after.length;
  const line = text.slice(lineStart, lineEnd);
  // The client's name on the line or the row: "Mateo, 3 14 20".
  if (names && names.test(foldString(line))) return true;
  // A label alone up to three lines above, past blank lines and rule lines ("Date of Birth:" over "-----" over its boxes).
  const above = text.slice(Math.max(0, lineStart - 300), Math.max(0, lineStart - 1)).split("\n").slice(-3).reverse();
  for (const previous of above) {
    if (/^[-_=.\s|]*$/u.test(previous)) continue;
    if (previous.length <= 40 && !/\d/u.test(previous) && VALUE_LABEL.test(previous)) return true;
    // A header row of a date's three parts over the values: "Month | Day | Year", "Mes | Día | Año", "MM/DD/YY" (review round 10, M13).
    if (previous.length <= 60 && DATE_HEADER.test(previous)) return true;
    break;
  }
  if (!line.includes("|")) return VALUE_LABEL.test(line);
  const first = line.split("|").find((c) => c.trim() !== "") ?? "";
  const own = text.slice(lineStart + text.slice(lineStart, start).lastIndexOf("|") + 1, start);
  return VALUE_LABEL.test(first) || (VALUE_LABEL.test(own) && !/\d/u.test(own));
}

/** A header row naming a date's three parts, in any order. */
const DATE_HEADER = /^[\s|]*(?:(?:month|mes|mm|day|d[ií]a|dd|year|a[ñn]o|yyyy|yy)(?:[\s|/.-]+|$)){3}[\s|]*$/iu;

/** An age label right before a number: "Age", "CA =", "Chronological age |", "Edad:". */
const AGE_BEFORE = /(?:\bages?|\baged|\bchronological\s+age|\bc\.?a\.?|\bedad(?:\s+cronol[oó]gica)?)\s*(?:at\s+testing|al\s+evaluar)?\s*(?:\([^)\n]{0,15}\))?\s*[:=|]?\s*$/iu;

const NAME_FORMS: NameForm[] = ["first", "full", "last", "initials"];

function isPerson(kind: FoundKind): boolean {
  return kind === "client" || kind === "caregiver" || kind === "family" || kind === "professional";
}

function personKey(person: Person, form: NameForm): string {
  return `person:${person.priority}:${form}`;
}

interface Literal {
  regex: RegExp;
  kind: NumberedKind;
  capitalizedOnly: boolean;
  /** Matched on the original text, case-sensitive (school acronyms). */
  original?: boolean;
  /** Reported as possible, not hidden. */
  possible?: Possible["reason"];
}

export class Deidentifier {
  readonly #sheet: ClientSheet;
  readonly #people: Person[];
  readonly #today: Date;
  readonly #commonWordNames: "capitalized" | "always";
  readonly #dates: "older-than-a-year" | "all";
  readonly #dob: YMD | null;
  /** key -> placeholder, value and kind, once assigned. */
  readonly #slots = new Map<string, Slot>();
  readonly #counters = new Map<NumberedKind, number>();
  /** Keys of the values that come from the sheet. */
  readonly #sheetKeys = new Set<string>();
  readonly #literals: Literal[] = [];
  /** Sheet values read as a sequence of characters, whatever separates them. */
  readonly #sequences: SequenceValue[] = [];
  /** How many written forms of each part of the date of birth have a placeholder. */
  readonly #birthCounts = new Map<BirthDateForm, number>();
  /** The client's name words, folded: context for a short date of birth ("Mateo, 3 14 20"). */
  #clientNames: RegExp | null = null;
  /** The sheet addresses' unit numbers ("1405" of "Unit 1405"): hidden after a unit word too. */
  #unitNumbers = new Set<string>();
  /** The sheet's IDs and phones as digits, for their masked forms. */
  #maskedValues: Array<{ digits: string; kind: "phone" | "id" }> = [];
  /** The sheet's units that hold a letter, for a unit alone on its line inside an address block. */
  #unitValues: string[] = [];
  /** The sheet's numbered streets with a direction. */
  #laStreets: Array<{ name: string; dir: string; number: string; type: string }> = [];
  /** The distinctive words of the sheet's multi-word cities and "other" values, read by sound for review. */
  /** The DOB as spreadsheet serials (the 1900 and 1904 systems). */
  #dobSerials: string[] = [];
  /** The sheet's units of one or two digits: hidden after a unit word only on a line of the same address. */
  #shortUnits: string[] = [];
  #placeWords: Array<{ word: string; kind: "city" | "other" }> = [];
  /** Each sheet school's words, each with the forms a district header abbreviates it to. */
  #schoolTokens: SchoolToken[][] = [];
  /** The sheet addresses' house numbers, ZIP codes and city words, to tell an address block. */
  #addressAnchors: string[] = [];
  /** The sheet streets' names ("112th"), to tell an address block. */
  #streetAnchors: RegExp[] = [];
  /** Each sheet address's house number, with its street and unit: a house number beside them is that address's (review round 1 of PR 3, S5). */
  #houseStreets: Array<{ house: string; streets: RegExp[]; unit: string | null }> = [];

  constructor(sheet: ClientSheet, options: DeidentifyOptions = {}) {
    this.#sheet = sheet;
    this.#people = peopleOf(sheet);
    this.#today = options.today ?? new Date();
    this.#commonWordNames = options.commonWordNames ?? "capitalized";
    this.#dates = options.dates ?? "older-than-a-year";
    this.#dob = parseIsoDate(sheet.client.dateOfBirth);
    this.#prepareSheetValues();
  }

  #prepareSheetValues(): void {
    const sheet = this.#sheet;
    // Each match gets a placeholder for its own written value (restored exactly as written); the same value written
    // the same way, or in another format of the same value, shares it. No value of the sheet is reserved in advance.
    const literal = (regex: RegExp | null, kind: NumberedKind, capitalizedOnly = false) => {
      if (regex) this.#literals.push({ regex, kind, capitalizedOnly });
    };
    const sequence = (chars: string, tag: string, minGaps = 0, uniform = false, more: { short?: boolean; capitals?: boolean; sentences?: boolean } = {}) => {
      const clean = foldString(chars).replace(/[^\p{L}\p{N}]/gu, "");
      if (clean.length >= 3 && !this.#sequences.some((s) => s.chars === clean && s.tag === tag)) this.#sequences.push({ chars: clean, minGaps, uniform, tag, ...more });
    };
    const client = this.#people.find((p) => p.group === "client");
    if (client) {
      const { firstName, lastName, nicknames, preferredName } = client.sheet;
      const words = [firstName, lastName, preferredName, ...(nicknames ?? [])].flatMap((n) => tokensOf(n ?? "")).filter((w) => /^\p{L}{3,}$/u.test(w) && !["del", "las", "los", "van", "von", "der", "den", "dos", "das"].includes(w));
      if (words.length) this.#clientNames = new RegExp(`(?<![\\p{L}])(?:${[...new Set(words)].join("|")})(?![\\p{L}])`, "u");
    }
    const dob = this.#dob;
    if (dob) {
      const p = (n: number) => String(n).padStart(2, "0");
      const [y4, y2, mm, dd, m1, d1] = [String(dob.year), String(dob.year).slice(2), p(dob.month), p(dob.day!), String(dob.month), String(dob.day)];
      // Each order of its parts. A form with a one-digit month or day needs a separator between every two parts: "1 2 2019" is a date,
      // "12 2019" ("Session 12 — 2019 plan") is not.
      const forms = (parts: string[][], more: { short?: boolean }) => {
        for (const p of parts) {
          const oneDigit = p.some((x) => x.length === 1);
          const apart = oneDigit ? [p[0].length, p[0].length + p[1].length] : undefined;
          sequenceParts(p.join(""), { sentences: true, apart, ...more });
        }
      };
      const sequenceParts = (chars: string, more: { short?: boolean; sentences?: boolean; apart?: number[] }) => {
        if (!this.#sequences.some((s) => s.chars === chars && s.tag === "dob" && String(s.apart) === String(more.apart))) this.#sequences.push({ chars, minGaps: 0, uniform: false, tag: "dob", ...more });
      };
      forms([[mm, dd, y4], [m1, d1, y4], [dd, mm, y4], [d1, m1, y4], [y4, mm, dd], [y4, m1, d1]], {});
      // Its ISO week date anywhere ("2018-W44-7", "2018W447"), and after a birth word its spreadsheet serial (the 1900 and 1904
      // systems: "DOB: 43408"; review round 10, M16).
      const utc = Date.UTC(dob.year, dob.month - 1, dob.day!);
      const weekday = new Date(utc).getUTCDay() || 7;
      const thursday = new Date(utc + (4 - weekday) * 86_400_000);
      const isoYear = thursday.getUTCFullYear();
      const week = Math.ceil(((thursday.getTime() - Date.UTC(isoYear, 0, 1)) / 86_400_000 + 1) / 7);
      literal(new RegExp(`(?<![\\p{L}\\p{N}])${isoYear}-?w${String(week).padStart(2, "0")}-?${weekday}(?![\\p{L}\\p{N}])`, "gu"), "date");
      const serials = [Math.round((utc - Date.UTC(1899, 11, 30)) / 86_400_000), Math.round((utc - Date.UTC(1904, 0, 1)) / 86_400_000)];
      // Within a few characters after it, a note in brackets included ("DOB (Excel): 44081"; review round 16, M11).
      literal(new RegExp(`(?<=(?<![\\p{L}])(?:dob|d\\.o\\.b\\.?|birth\\p{L}*|born|nacimiento|nac\\.?|fecha[ \\t]+de[ \\t]+nac\\p{L}*)(?:[^\\p{L}\\p{N}\\n]|\\([^()\\n]{0,16}\\)){0,8})(?:${serials.join("|")})(?![\\p{N}])`, "gu"), "date");
      this.#dobSerials = serials.map(String);
      // With a two-digit year the digits are few enough to occur by chance in a score row: hidden in a date's or a label's context only.
      forms([[mm, dd, y2], [dd, mm, y2], [m1, d1, y2], [d1, m1, y2]], { short: true });
    }
    // The last four digits of a sheet phone or ID after "ends", "ending", "ext." or "extension" ("ID ends 3210", "ext 0142").
    for (const [values, kind] of [[sheet.phones ?? [], "phone"], [sheet.ids ?? [], "id"]] as const) {
      for (const value of values) {
        const last4 = foldString(value).replace(/\D/gu, "").slice(-4);
        if (last4.length === 4) literal(new RegExp(`(?<=(?<![\\p{L}])(?:ends|ending|ext\\.?|extension)[ \\t]*[:#]?[ \\t]*)${last4}(?![\\p{N}])`, "gu"), kind);
        // Its last four after an ID or a phone label ("Medicaid (last four): 7736", "Phone ... 0177"; review round 10, M3).
        if (last4.length === 4) literal(new RegExp(`(?<=(?<![\\p{L}])(?:${kind === "phone" ? "phone|tel|telefono|cel|cell|celular|mobile|movil" : "medicaid|member|id|mrn|policy|record|case|numero de miembro"}|last[ \\t]+(?:4|four)|ultimos[ \\t]+(?:4|cuatro)|termina[ \\t]+en)[^\\p{L}\\p{N}\\n]{0,12}(?:\\([^)\\n]{0,20}\\)[^\\p{L}\\p{N}\\n]{0,6})?)${last4}(?![\\p{N}])`, "gu"), kind);
        this.#maskedValues.push({ digits: foldString(value).replace(/\D/gu, ""), kind });
        if (kind === "phone") this.#maskedValues.push({ digits: phoneKey(value), kind });
      }
    }
    for (const phone of sheet.phones ?? []) {
      const digits = phoneKey(phone);
      sequence(digits, "phone");
      if (digits.length === 10) sequence(digits.slice(3), "phone");
      // An international number (not +1): its whole digits, its national number, with the trunk "0" too, and the subscriber
      // number without its area code ("+509 3755 0142" read as "37 55 01 42", "(509) 3755-0142"; "+55 11 91234-5678" as
      // "(11) 91234-5678" and "91234-5678"; review round 12, M1).
      for (const form of internationalForms(phone)) {
        sequence(form, "phone");
        this.#maskedValues.push({ digits: form, kind: "phone" });
        const last4 = form.slice(-4);
        literal(new RegExp(`(?<=(?<![\\p{L}])(?:phone|tel|telefono|cel|cell|celular|mobile|movil|whatsapp|wa)[^\\p{L}\\p{N}\\n]{0,12})${last4}(?![\\p{N}])`, "gu"), "phone");
      }
    }
    for (const id of sheet.ids ?? []) {
      sequence(id, "id");
      const digitsPart = foldString(id).replace(/[^\p{L}\p{N}]/gu, "").replace(/^\p{L}+/u, "");
      if (digitsPart.length >= 6) sequence(digitsPart, "id");
      // Without its label, with any separator between its letters and its digits or none ("BR–55732", "BR/55732", "br55732" for
      // "MRN BR-55732"; review round 17, M3).
      const unlabelled = foldString(id).replace(/^(?:mrn|medical record(?: number)?|record|chart|student id|student|id|medicaid|member|case|account|patient)(?:[ \t]*(?:no\.?|number|#))?[ \t]*[:#]?[ \t]*/u, "");
      if (unlabelled !== foldString(id) && /\p{L}/u.test(unlabelled) && /\p{N}{4}/u.test(unlabelled)) sequence(unlabelled, "id");
      // Without its leading zeros, as records print it, when its letters come with it ("471-JD" for "MRN 00471-JD"; review round 15, M8).
      const noZeros = digitsPart.replace(/^0+/u, "");
      if (noZeros !== digitsPart && /\p{L}/u.test(noZeros) && /\p{N}{3}/u.test(noZeros)) sequence(noZeros, "id");
      // A numeric ID without its leading zeros, as a spreadsheet prints it ("612894" for "Student ID 0612894"), six digits or more:
      // the sheet's own number, hidden wherever it stands as a whole number (review round 19, M5).
      if (noZeros !== digitsPart && /^\d{6,}$/u.test(noZeros)) sequence(noZeros, "id");
    }
    for (const address of sheet.addresses ?? []) {
      const line = address.split(",")[0];
      sequence(line, "address", 3);
      // The ZIP code: whole anywhere ("33135", "FL,33135", "33135-0000"); with separators, in context only.
      const zips: string[] = address.match(/\b\d{5}\b/gu) ?? [];
      for (const m of address.matchAll(/(?<![\p{L}])(?:apt|apartment|apto|apartamento|unit|suite|ste|unidad|depto|departamento)\.?[ \t]*#?[ \t]*(\p{N}[\p{L}\p{N}-]*)|#[ \t]*(\p{N}[\p{L}\p{N}-]*)/giu)) {
        const unit = foldString(m[1] ?? m[2]).replace(/[^\p{L}\p{N}]/gu, "");
        if (/^\d{3,}$/u.test(unit)) this.#unitNumbers.add(unit);
        // The unit, letters and short ones included ("12B", "12-B", "12 B", "3"), after a unit word, a JSON unit key or a lone "#" (review round 9, M1).
        // A unit of one or two characters only after a home word or "#": "Unit 3" and "Suite 2" are as often a curriculum unit or a clinic's suite.
        // A short unit with a letter ("3C", "B2") is as distinctive as a long one: after any unit word, a table bar or a JSON key (review round 10, M4).
        const digitsOnly = /^\d+$/u.test(unit);
        // Not a curriculum's or a book's unit: "Unit 4B of the curriculum" (review round 15, S6).
        if (unit) literal(new RegExp(`${unitContext(unit.length < 3 && digitsOnly)}${[...unit].map(escape).join("[ \\t.\\-]?")}(?![\\p{L}\\p{N}])(?![ \\t]+(?:of|del?)[ \\t]+(?:the[ \\t]+|el[ \\t]+|la[ \\t]+)?(?:curriculum|curr[ií]culo|program|programa|book|libro|course|curso|module|m[oó]dulo|manual|lesson|plan|series|workbook|textbook))`, "gu"), "address");
        if (unit && !digitsOnly) this.#unitValues.push(unit);
        if (unit && digitsOnly && unit.length < 3) this.#shortUnits.push(unit);
        // Or right before a unit word in brackets: "7C (apartment)".
        if (unit && !digitsOnly) literal(new RegExp(`(?<![\\p{L}\\p{N}])${[...unit].map(escape).join("[ \\t.\\-]?")}(?=[ \\t]*\\((?:apartment|apt\\.?|apto|apatman|appartement|unit|unidad)\\))`, "gu"), "address");
        // Its floor and its door apart: "piso 3, apto C", "3rd floor, apartment C".
        const parts = /^(\d{1,3})([a-z])$/u.exec(unit);
        if (parts) {
          const [, floor, door] = parts;
          const doorWord = "(?:apt|apto|apartment|apartamento|unit|unidad|puerta|door|suite)\\.?";
          literal(new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:piso|floor|planta)[ \\t]*${floor}(?:st|nd|rd|th|o|er)?|${floor}(?:st|nd|rd|th|o|er)?[ \\t]+(?:floor|piso|planta))[ \\t]*[,;]?[ \\t]*${doorWord}[ \\t]*#?[ \\t]*${door}(?![\\p{L}\\p{N}])`, "gu"), "address");
        }
      }
      for (const zip of zips) sequence(zip, "zip", 0, false, { short: true });
      // The house number: with separators and in context only ("4 4 7 1 SW…").
      for (const n of address.match(/\b\d{3,}\b/gu) ?? []) {
        if (zips.includes(n)) continue;
        // The house number in words: "nine thousand one hundred thirty-five", "nueve mil ciento treinta y cinco" (review round 10, M16).
        const spelled = numberInWords(Number(n));
        if (spelled && Number(n) >= 100) literal(new RegExp(`(?<![\\p{L}])${spelled}(?![\\p{L}])`, "gu"), "address");
        sequence(n, "address", 2, true, { short: true });
        // Written whole: after an address word only ("dirección 4471", "house number 4471", "lives at # 4471").
        sequence(n, "house", 0, false, { short: true });
      }
      for (const place of address.split(",").slice(1)) for (const word of tokensOf(place).filter((w) => /^\p{L}{4,}$/u.test(w))) sequence(word, "city", 2, true);
      this.#addressAnchors.push(...(address.match(/\b\d{3,}\b/gu) ?? []), ...address.split(",").slice(1).flatMap((p) => tokensOf(p).filter((w) => /^\p{L}{4,}$/u.test(w))));
    }
    for (const school of sheet.schools ?? []) {
      const tokens = tokensOf(school);
      const core = tokens.filter((w) => !SCHOOL_GENERIC.has(w));
      for (const word of core.filter((w) => w.length >= 4)) sequence(word, "school", 2, true);
      // The distinctive words written as one ("sanjuanbosco"), and the initials, with dots or spaces, in capitals ("S.J.B.", "E S J B").
      if (core.length >= 2) sequence(core.join(""), "school");
      const initials = (words: string[]) => words.filter((w) => !ARTICLES.has(w)).map((w) => w[0]).join("");
      for (const acronym of [initials(tokens), initials(core), initials(tokens.slice(0, -1))]) if (acronym.length >= 3) sequence(acronym, "school", 0, false, { capitals: true });
    }
    const genericWords = [...SCHOOL_GENERIC].filter((w) => !ARTICLES.has(w)).map(brokenWord).join("|");
    (sheet.schools ?? []).forEach((school) => {
      const tokens = tokensOf(school);
      literal(phraseRegex(tokens.map((t) => [t]), true), "school");
      for (const regex of joinedRuns(tokens, SCHOOL_GENERIC)) literal(regex, "school");
      this.#schoolTokens.push(schoolTokenForms(tokens));
      const core = tokens.filter((t) => !SCHOOL_GENERIC.has(t));
      if (core.length && core.length < tokens.length) {
        // The distinctive words alone ("José Martí"), with any generic words after them ("José Martí Elementary"); two or more of them
        // in a row in any case, since two sheet words in a row are evidence enough ("goes to coral marsh"; review round 12, M6).
        literal(new RegExp(`${B}${core.map(brokenWord).join(SEPARATOR)}(?:${SEPARATOR}(?:${genericWords}))*${E}`, "gu"), "school", core.length < 2);
        // Two or more distinctive words in a row ("Juan Bosco", "San Juan"): hidden; one alone: reported.
        for (let a = 0; a < core.length; a++) {
          for (let b = a + 2; b <= core.length; b++) {
            if (b - a === core.length) continue;
            literal(new RegExp(`${B}${core.slice(a, b).map(brokenWord).join(SEPARATOR)}(?:${SEPARATOR}(?:${genericWords}))*${E}`, "gu"), "school");
          }
        }
        for (const word of core.filter((w) => w.length >= 4)) {
          // One distinctive word with a generic word after it ("Martí Elementary"): hidden. Alone ("Martí."): possible.
          literal(new RegExp(`${B}${brokenWord(word)}(?:${SEPARATOR}(?:${genericWords}))+${E}`, "gu"), "school", true);
          // A school's type word before it, Spanish order ("Escuela Arboleda", "el colegio Almendros", "Escuela Arboleda Norte"; review round 10, M10).
          literal(new RegExp(`${B}(?:${SCHOOL_TYPES})${SEPARATOR}(?:(?:${genericWords})${SEPARATOR})*${brokenWord(word)}(?:${SEPARATOR}(?:${core.filter((w) => w !== word).map(brokenWord).join("|") || "(?!)"}))*${E}`, "gu"), "school");
          this.#literals.push({ regex: new RegExp(`${B}${brokenWord(word)}${E}`, "gu"), kind: "school", capitalizedOnly: true, possible: "school-word" });
          // In any case, plural, possessive or inside a longer word ("the toussaint notes", "The Toussaints' home", "MiniToussaint",
          // "toussaint_cde_2026.pdf"): listed, never hidden (review round 19).
          if (word.length >= 6) this.#literals.push({ regex: new RegExp(escape(word), "gu"), kind: "school", capitalizedOnly: false, possible: "school-word" });
        }
      }
      // Its initials, in capitals: "JMES", "JME".
      const initials = tokens.filter((t) => !ARTICLES.has(t)).map((t) => t[0].toUpperCase());
      const acronyms = new Set([
        initials.join(""),
        initials.slice(0, -1).join(""),
        core.length ? core.map((t) => t[0].toUpperCase()).join("") + (tokens.find((t) => SCHOOL_GENERIC.has(t) && !ARTICLES.has(t))?.[0].toUpperCase() ?? "") : "",
        // The distinctive words alone: "SJB" for Escuela San Juan Bosco.
        core.map((t) => t[0].toUpperCase()).join(""),
      ]);
      for (const acronym of [...acronyms].filter((a) => a.length >= 3)) {
        this.#literals.push({ regex: new RegExp(`(?<![\\p{L}\\p{N}])${acronym}(?![\\p{L}\\p{N}])`, "gu"), kind: "school", capitalizedOnly: false, original: true });
      }
    });
    const places = new Map<string, string>();
    (sheet.addresses ?? []).forEach((address) => {
      const parsed = parseAddress(address);
      for (const regex of parsed.regexes) literal(regex, "address");
      if (parsed.numbered) this.#laStreets.push(parsed.numbered);
      this.#streetAnchors.push(...parsed.regexes.map((r) => new RegExp(r.source, "u")));
      const house = /^\s*(\d{3,})\b/u.exec(address)?.[1];
      // The unit after its own word, never "ste" of "Westerly" or "unit" of "Community" (review round 2 of PR 3, N-d).
      const unit = /(?:(?<![\p{L}\p{N}])(?:apt|apto|apartment|apartamento|unit|unidad|suite|ste)\.?|#)[ \t]*#?[ \t]*([0-9a-z][0-9a-z-]{0,5})\b/iu.exec(address)?.[1] ?? null;
      if (house && parsed.regexes.length) this.#houseStreets.push({ house, streets: parsed.regexes.map((r) => new RegExp(r.source, "u")), unit: unit ? foldString(unit) : null });
      literal(phraseRegex(tokensOf(address).map((t) => [...(ADDRESS_SPELLINGS.get(canonicalAddressWord(t)) ?? [t]), t])), "address");
      for (const place of parsed.places) if (!places.has(foldString(place))) places.set(foldString(place), place);
    });
    // The city or neighborhood of each sheet address, also alone ("lives in Hialeah"): HIPAA Safe Harbor counts it (owner's decision, 2026-11-22).
    for (const place of places.values()) {
      const tokens = tokensOf(place);
      const common = tokens.every((t) => isCommonWordName(t) || COMMON_PLACE_WORDS.has(t));
      literal(phraseRegex(tokens.map((t) => [t]), true), "city", common);
      // A one-word city by sound, listed ("Omsted" for Homestead; review round 18, M6).
      if (tokens.length === 1 && tokens[0].length >= 5) this.#placeWords.push({ word: tokens[0], kind: "city" });
      // A city that is an everyday word, in lowercase: listed ("the homestead"; review round 18, O4).
      if (common) this.#literals.push({ regex: phraseRegex(tokens.map((t) => [t]), true)!, kind: "city", capitalizedOnly: false, possible: "common-word-name" });
      // A city of two or more words as forms cut it, split it or join it (review round 11, M3): each direction word abbreviated or
      // in Spanish or French ("N. Miami Beach", "No. Miami Beach", "Norte de Miami Beach", "Nord Miami Beach"), the USPS
      // abbreviation of a city word ("North Miami Bch"), and the words joined, in snake case or in table cells
      // ("NorthMiamiBeach", "north_miami_beach", "City | North | Miami | Beach"). Every word must be there, in order: "Miami Beach"
      // and "North Miami" are other cities.
      if (tokens.length >= 2) {
        const forms = tokens.map((t) => `(?:${[escape(t), ...(CITY_WORD_FORMS[t] ?? [])].join("|")})`);
        literal(new RegExp(`(?<![\\p{L}\\p{N}])${forms.join("[\\s|_\\-.,]*")}(?![\\p{L}\\p{N}])`, "gu"), "city");
        // Its initials in capitals, three or more letters ("NMB", "N.M.B."): too short to hide everywhere, listed for review.
        const initials = tokens.map((t) => t[0].toUpperCase());
        // Its distinctive words alone (not a direction, a common place word or a place of their own, as "Miami" of "Miami Beach"):
        // hidden when capitalized, listed in lowercase; with up to four letters joined ("Cutler", "Cutler B.", "Cutlerbey"; the
        // owner's decision of 2026-11-22, review round 13, M3). And read by sound for review ("Kotlè Be", "Kutler").
        // A place of its own counts when the city's other word is only a common place word: "Hialeah" of "Hialeah Gardens", "Miami" of
        // "Miami Beach" (the fixed set, 2026-11-30: an over-hide of the other city, never a leak of hers).
        const ownPlaceOk = (w: string) => tokens.length === 2 && tokens.every((x) => x === w || COMMON_PLACE_WORDS.has(x));
        for (const t of tokens.filter((w) => w.length >= 4 && !COMMON_PLACE_WORDS.has(w) && !CITY_WORD_FORMS[w] && (!isKnownPlace(w) || ownPlaceOk(w)) && !isCommonWordName(w))) {
          // Joined to the start of the city's next word only ("Cutlerbey"), so an ordinary longer word stays ("Cutlery").
          const next = tokens[tokens.indexOf(t) + 1];
          literal(new RegExp(`${B}${brokenWord(t)}${next ? `(?:${escape(next[0])}\\p{L}{0,3})?` : ""}${E}`, "gu"), "city", true);
          this.#literals.push({ regex: new RegExp(`${B}${brokenWord(t)}${E}`, "gu"), kind: "city", capitalizedOnly: false, possible: "possible-sheet-value" });
          this.#placeWords.push({ word: t, kind: "city" });
        }
        if (initials.length >= 3) this.#literals.push({ regex: new RegExp(`(?<![\\p{L}\\p{N}])${initials.join("\\.?[ ]?")}\\.?(?![\\p{L}\\p{N}])`, "gu"), kind: "city", capitalizedOnly: false, original: true, possible: "possible-sheet-value" });
      }
    }
    (sheet.phones ?? []).forEach((phone) => {
      const digits = phoneKey(phone);
      literal(compactRegex(digits), "phone");
      // The number without its area code: "555-0142".
      if (digits.length === 10) literal(compactRegex(digits.slice(3)), "phone");
    });
    (sheet.emails ?? []).forEach((email) => {
      literal(new RegExp(`${B}${escape(foldString(email.trim()))}${E}`, "gu"), "email");
    });
    (sheet.ids ?? []).forEach((id) => {
      const compact = id.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      literal(compactRegex(id), "id");
      // An ID with letters and digits read by OCR: its letters as written, each digit or letter with its usual misreadings
      // ("QB774O2I5", "OB774O215", "qb77402l5" for QB7740215), with or without separators (review round 12, M5).
      if (/\p{L}/u.test(compact) && /\d{4,}/u.test(compact)) {
        const OCR: Record<string, string> = { "0": "[0odq]", "1": "[1il!|]", "2": "[2z]", "5": "[5s]", "8": "[8b]", "3": "[3з]", "6": "[6b]", q: "[qo0]", o: "[o0q]", b: "[b8]", i: "[i1l]", l: "[l1i]", s: "[s5]", z: "[z2]" };
        const body = [...compact].map((c) => OCR[c] ?? escape(c)).join("[ \\t.\\-]?");
        literal(new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "gu"), "id");
      }
      // The digits without a letter prefix: "123456789" for "FL123456789".
      const digitsPart = compact.replace(/^\p{L}+/u, "");
      if (digitsPart !== compact && digitsPart.length >= 6) literal(compactRegex(digitsPart), "id");
    });
    (sheet.other ?? []).forEach((other) => {
      literal(phraseRegex(tokensOf(other).map((t) => [t]), true), "other");
      // Its distinctive words, as a school's (review round 9, M7): capitalized, alone or beside a generic word ("Club Delfines",
      // "los Delfines", "the Delfines club"), hidden; in lowercase, where they are as often ordinary words ("delfines"), reported.
      // Its words joined, in any case: a handle or a file name ("Bonberger", "BONBERGER", "RitmoKids"; review rounds 13, M6, and 14, M5).
      const own = tokensOf(other).filter((t) => !OTHER_GENERIC.has(t) && !/^\d+$/u.test(t));
      for (let a = 0; a + 1 < own.length; a++) literal(new RegExp(`${B}${own.slice(a, a + 2).map(escape).join("[_.-]?")}${E}`, "gu"), "other");
      for (const regex of joinedRuns(tokensOf(other), OTHER_GENERIC)) literal(regex, "other");
      for (const word of tokensOf(other).filter((t) => t.length >= 4 && !OTHER_GENERIC.has(t) && !/^\d+$/u.test(t))) {
        this.#placeWords.push({ word, kind: "other" });
        literal(new RegExp(`${B}${brokenWord(word)}${E}`, "gu"), "other", true);
        this.#literals.push({ regex: new RegExp(`${B}${brokenWord(word)}${E}`, "gu"), kind: "other", capitalizedOnly: false, possible: "other-word" });
      }
    });
  }

  /** The placeholders assigned so far and what each is restored as. */
  get map(): RestoreMap {
    const seen = new Set<string>();
    const entries: MapEntry[] = [];
    for (const slot of this.#slots.values()) {
      if (seen.has(slot.placeholder)) continue;
      seen.add(slot.placeholder);
      entries.push({ placeholder: slot.placeholder, value: slot.value, kind: slot.kind, ...(slot.unquote ? { unquote: true } : {}), ...jsonDecoded(slot.value) });
    }
    return { entries };
  }

  /** How many numbered variants each person's forms have, for their numbers. */
  readonly #variantCounts = new Map<string, number>();

  /** A base form: the sheet's preferred name (or first name), whole name, whole surname, initials. */
  #baseSlot(person: Person, form: NameForm): void {
    const key = personKey(person, form);
    if (this.#slots.has(key)) return;
    const { firstName, lastName, nicknames, preferredName } = person.sheet;
    const first = (preferredName ?? firstName ?? nicknames?.[0] ?? lastName ?? "").trim();
    const full = [firstName ?? preferredName, lastName].filter(Boolean).join(" ").trim();
    const value = { first, full: full || first, last: (lastName ?? first).trim(), initials: person.initials?.toUpperCase() ?? first }[form];
    this.#slots.set(key, { placeholder: personPlaceholder(person.group, person.index, form), value, kind: person.group });
  }

  /** A form written otherwise ("José" of "María José", "la Fuente", "Gómez-Ficticio", "Lucy"): its own number, restored as those words. */
  #variantSlot(person: Person, form: NameForm, key: string, value: string): void {
    if (this.#slots.has(key)) return;
    const counter = `${person.priority}:${form}`;
    const n = (this.#variantCounts.get(counter) ?? 0) + 1;
    this.#variantCounts.set(counter, n);
    this.#slots.set(key, { placeholder: personPlaceholder(person.group, person.index, form, String(n)), value, kind: person.group });
  }

  /** Whether the words found are the sheet's own whole form: the whole given name or a whole nickname, the whole name, the whole surname. */
  /**
   * Whether the text wrote the sheet's own whole form exactly, case, accents and spaces included:
   * the preferred (or first) name, the whole name, the whole surname. "MATEO", "Lucia",
   * "ficticio gómez" and "Mateo⏎Ficticio Gómez" are other forms, each restored as written.
   */
  #isBase(person: Person, form: NameForm, original: string): boolean {
    // The initials as the sheet's canonical form ("R.T."); written otherwise ("R. T.") they are a form of their own, restored as written (review round 11, S2).
    if (form === "initials") return original === person.initials?.toUpperCase();
    const clean = (s: string | undefined) => (s ? s.normalize("NFC").trim().replace(/\s+/gu, " ") : undefined);
    const used = original.normalize("NFC");
    const { firstName, lastName, preferredName } = person.sheet;
    // [CLIENT] is the preferred name the model writes in its own prose, restored as such: the base form is that name exactly.
    if (form === "first") return used === clean(preferredName ?? firstName);
    if (form === "last") return used === clean(lastName);
    return used === clean([firstName ?? preferredName, lastName].filter(Boolean).join(" "));
  }

  #nameCandidate(person: Person, form: NameForm, start: number, end: number, original: string, _words: string[], asWritten: boolean): Candidate {
    // A sheet nickname written exactly as the sheet writes it: [CLIENT NICKNAME], restored as written.
    const nicknames = (person.sheet.nicknames ?? []).filter((n) => n.trim() !== person.sheet.preferredName?.trim());
    const nickname = form === "first" && !asWritten ? nicknames.findIndex((n) => n.normalize("NFC").trim().replace(/\s+/gu, " ") === original.normalize("NFC")) : -1;
    if (nickname !== -1) {
      const key = `person:${person.priority}:nickname:${nickname}`;
      const value = nicknames[nickname].trim();
      return { start, end, key, kind: person.group, source: "sheet", rank: 0, create: () => this.#slots.has(key) || this.#slots.set(key, { placeholder: nicknamePlaceholder(person.group, person.index, nickname, nicknames.length), value, kind: person.group }) };
    }
    if (!asWritten && this.#isBase(person, form, original)) {
      return { start, end, key: personKey(person, form), kind: person.group, source: "sheet", rank: 0, create: () => this.#baseSlot(person, form) };
    }
    // Written otherwise: its own number, restored byte for byte as written ("Del Rio de la Fuente", "Fic-⏎ticio": line breaks kept).
    const value = original;
    const key = asWritten ? `person:${person.priority}:${form}:w:${original}` : `person:${person.priority}:${form}:v:${original}`;
    return { start, end, key, kind: person.group, source: "sheet", rank: 0, create: () => this.#variantSlot(person, form, key, value) };
  }

  /** The same value written inside square brackets, or as a bare JSON number: its own written form, restored exactly as written. */
  #writtenSlot(prefix: string, key: string, kind: FoundKind, written: string, unquote: boolean): Slot {
    const bracketed = `${prefix}:${key}:${written}`;
    if (!this.#slots.has(bracketed)) {
      const person = /^person:([^:]+):(first|full|last|initials|nickname)/u.exec(key);
      const dob = /^dob:([a-z-]+):/u.exec(key);
      const owner = person ? this.#people.find((p) => String(p.priority) === person[1]) : undefined;
      if (owner) this.#variantSlot(owner, person![2] === "nickname" ? "first" : (person![2] as NameForm), bracketed, written);
      else if (dob) this.#birthSlot(bracketed, dob[1] as BirthDateForm, written);
      else this.#numberedSlot(bracketed, isPerson(kind) ? "unlisted-name" : kind === "dob" ? "date" : (kind as NumberedKind), written);
    }
    const slot = this.#slots.get(bracketed)!;
    if (unquote) slot.unquote = true;
    return slot;
  }

  #numberedSlot(key: string, kind: NumberedKind, original: string): void {
    if (!this.#slots.has(key)) {
      const n = (this.#counters.get(kind) ?? 0) + 1;
      this.#counters.set(kind, n);
      this.#slots.set(key, { placeholder: numberedPlaceholder(kind, n), value: original, kind });
    }
  }

  /**
   * Short forms of a sheet school: a distinctive word or the distinctive words' initials before
   * a school word ("Marti ES", "Martí MS", "JM Elementary", "J.M. Elem.", "SJB Escuela"). "ES",
   * "MS", "HS" and the initials count in capitals only ("Martí es" is Spanish for "Martí is").
   */
  #schoolShortForms(text: string, folded: Folded, candidates: Candidate[]): void {
    const schools = this.#sheet.schools ?? [];
    if (schools.length === 0) return;
    const after = "(?:es|ms|hs|k-?8|elem\\.?|elementary|middle|high|school|academy|esc\\.?|escuela|colegio|prep|charter)";
    for (const school of schools) {
      const core = tokensOf(school).filter((t) => !SCHOOL_GENERIC.has(t) && !ARTICLES.has(t));
      if (core.length === 0) continue;
      const initials = core.length >= 2 ? core.map((t) => `${t[0]}\\.?[ \\t]?`).join("") : "";
      const words = core.filter((w) => w.length >= 4);
      const heads = [...words, ...(initials ? [initials] : [])];
      if (heads.length === 0) continue;
      const regex = new RegExp(`(?<![\\p{L}\\p{N}])(${heads.join("|")})[ \\t]+(${after})(?![\\p{L}\\p{N}])`, "gdu");
      for (const m of folded.text.matchAll(regex)) {
        if (!m.indices) continue;
        const [start, end] = originalRange(folded, m.index, m.index + m[0].length);
        const [hs, he] = originalRange(folded, m.indices[1][0], m.indices[1][1]);
        const [gs, ge] = originalRange(folded, m.indices[2][0], m.indices[2][1]);
        const head = text.slice(hs, he);
        const generic = text.slice(gs, ge);
        const isInitials = !words.includes(m[1]);
        if (isInitials && head.replace(/[^\p{L}]/gu, "") !== head.replace(/[^\p{L}]/gu, "").toUpperCase()) continue;
        if (!isInitials && !/^\p{Lu}/u.test(head)) continue;
        if (/^(?:es|ms|hs)$/iu.test(generic) && generic !== generic.toUpperCase()) continue;
        const original = text.slice(start, end);
        const key = valueKey("school", original);
        candidates.push({ start, end, key, kind: "school", source: "sheet", rank: 1, create: () => this.#numberedSlot(key, "school", original) });
      }
    }
  }

  /**
   * The birthday's month and day written right next to a date of birth ("3 14 2020 3 14",
   * "3 14 | 03 14 2020"): hidden as [DOB MONTH AND DAY], whatever reading of the numbers wins.
   */
  #adjacentBirthdays(text: string, candidates: Candidate[]): void {
    const dob = this.#dob;
    if (!dob) return;
    const isBirthday = (a: string, b: string) => (+a === dob.month && +b === dob.day) || (+b === dob.month && +a === dob.day);
    const extra: Candidate[] = [];
    for (const c of candidates) {
      if (c.kind !== "dob" || !c.key.startsWith("dob:full:")) continue;
      const after = /^(?:[ \t|,;]|\r?\n|(?<![\p{L}])(?:and|y|or|o|then|also)(?![\p{L}])){1,6}(\d{1,2})[ \t|/.-]{1,3}(\d{1,2})(?![\d/.-]*\d)/iu.exec(text.slice(c.end, c.end + 20));
      if (after && isBirthday(after[1], after[2])) {
        const start = c.end + after[0].indexOf(after[1]);
        const end = c.end + after[0].length;
        extra.push(this.#dobCandidate(start, end, "month-day", text.slice(start, end), 0));
      }
      const before = /(?<![\d/.-])(\d{1,2})[ \t|/.-]{1,3}(\d{1,2})(?:[ \t|,;]|\r?\n|(?<![\p{L}])(?:and|y|or|o|then|also)(?![\p{L}])){1,6}$/u.exec(text.slice(Math.max(0, c.start - 20), c.start));
      if (before && isBirthday(before[1], before[2])) {
        const start = c.start - before[0].length;
        const end = start + before[0].length - (before[0].length - before[0].lastIndexOf(before[2]) - before[2].length);
        extra.push(this.#dobCandidate(start, end, "month-day", text.slice(start, end), 0));
      }
    }
    candidates.push(...extra);
  }

  /** The date of birth, or a part of it, as written: each written form its own placeholder, restored exactly as written. */
  #dobCandidate(start: number, end: number, form: BirthDateForm, original: string, rank: number): Candidate {
    const key = `dob:${form}:${original}`;
    return { start, end, key, kind: "dob", source: "sheet", rank, create: () => this.#birthSlot(key, form, original) };
  }

  /** [DOB] for the first written form met, [DOB 2], [DOB 3] for the others ("03/14/2020", then "March 14, 2020"); the same for each part. */
  #birthSlot(key: string, form: BirthDateForm, original: string): void {
    if (this.#slots.has(key)) return;
    const n = (this.#birthCounts.get(form) ?? 0) + 1;
    this.#birthCounts.set(form, n);
    this.#slots.set(key, { placeholder: birthDatePlaceholder(form, n), value: original, kind: "dob" });
  }

  /**
   * A page laid out in two columns, as a PDF line joins them with " | ": a phone or an ID that wraps from one line's cell to the
   * same cell on the next line ("(786) 555- | Grade: K⏎0148 | Room 104"; review round 15, M10). Each column is read on its own,
   * and the value's pieces are hidden on each line, the other column's text left as it is.
   */
  #columnCandidates(folded: Folded, candidates: Candidate[]): void {
    // Columns joined by " | " (the PDF reader's own), or laid out with a tab or three spaces or more (a fixed-width export,
    // "copy with layout" from a viewer; review round 17, M2).
    const CELL_GAP = /\||\t+| {3,}/gu;
    if (!/\||\t| {3}/u.test(folded.text) || !folded.text.includes("\n")) return;
    const lines: Array<{ start: number; end: number; cells: Array<[number, number]> }> = [];
    let at = 0;
    for (const line of folded.text.split("\n")) {
      const cells: Array<[number, number]> = [];
      let s = 0;
      for (const gap of line.matchAll(CELL_GAP)) {
        cells.push([at + s, at + gap.index]);
        s = gap.index + gap[0].length;
      }
      cells.push([at + s, at + line.length]);
      lines.push({ start: at, end: at + line.length, cells });
      at += line.length + 1;
    }
    const columns = Math.max(...lines.map((l) => l.cells.length));
    if (columns < 2) return;
    const values = this.#sequences.filter((v) => v.tag === "phone" || v.tag === "id");
    if (values.length === 0) return;
    for (let c = 0; c < columns; c++) {
      // The column as a text of its own, each character mapped to its place in the fold.
      let columnText = "";
      const at: number[] = [];
      for (const line of lines) {
        const cell = line.cells[c];
        if (!cell) continue;
        for (let p = cell[0]; p < cell[1]; p++) {
          columnText += folded.text[p];
          at.push(p);
        }
        // The line's own break (or the text's end), so the reader sees a line break between the pieces.
        columnText += "\n";
        at.push(line.end < folded.text.length ? line.end : -1);
      }
      // Read as a text of its own: the separators between the pieces are the column's, not the other column's.
      const column: Folded = { text: columnText, from: [...columnText].map((_, k) => k), to: [...columnText].map((_, k) => k + 1) };
      for (const match of findSequences(column, columnText, values)) {
        if (!columnText.slice(match.start, match.end).includes("\n") || match.short) continue;
        // One piece a line.
        let s = match.start;
        for (let k = match.start; k <= match.end; k++) {
          if (k === match.end || columnText[k] === "\n") {
            const piece = columnText.slice(s, k).replace(/[^\p{L}\p{N}]+$/u, "");
            if (piece.trim()) {
              const first = s + (columnText.slice(s, k).length - columnText.slice(s, k).trimStart().length);
              const [start, end] = [folded.from[at[first]], folded.to[at[s + piece.length - 1]]];
              candidates.push({ start, end, key: "", kind: match.tag as NumberedKind, source: "sheet", rank: 1, create: () => {}, piece: true });
            }
            s = k + 1;
          }
        }
      }
    }
  }

  /**
   * The DOB as a spreadsheet serial in a table's column under a birth-date header ("Name,DOB⏎A. D.,44081"; review round 16, M11):
   * comma, semicolon, tab or bar separated, within 50 rows of the header.
   */
  #serialColumnCandidates(text: string, candidates: Candidate[], possible: Possible[]): void {
    if (this.#dobSerials.length === 0 || !this.#dobSerials.some((s) => text.includes(s))) return;
    // The serial as a whole number elsewhere ("44205", "| 44205 |"): listed for the BCBA's review, not hidden, as "Total 44081" is as often a
    // count (the fixed set, 2026-11-30). Hidden only under a birth-date header or after a birth label, below.
    for (const serial of this.#dobSerials) {
      for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}.,])${serial}(?![\\p{L}\\p{N}]|[.,]\\p{N})`, "gu"))) possible.push({ text: serial, start: m.index, end: m.index + serial.length, reason: "possible-sheet-value", placeholder: "[DOB]", kind: "dob", hidden: false });
    }
    const lines = text.split("\n");
    let offset = 0;
    let header: { column: number; separator: RegExp; until: number } | null = null;
    for (let k = 0; k < lines.length; k++) {
      const line = lines[k];
      const separator = /\t/u.test(line) ? /\t/u : /\|/u.test(line) ? /\|/u : /;/u.test(line) ? /;/u : /,/u;
      const cells = line.split(separator);
      const column = cells.findIndex((c) => /^[ \t"]*(?:dob|d\.o\.b\.?|date of birth|birth ?date|fecha de nacimiento|f\. ?nac\.?|dat nesans)[ \t"]*$/iu.test(c));
      if (cells.length >= 2 && column !== -1) header = { column, separator, until: k + 50 };
      else if (header && k <= header.until) {
        const parts = line.split(header.separator);
        const cell = parts[header.column];
        if (cell !== undefined && this.#dobSerials.includes(cell.trim().replace(/^"|"$/gu, ""))) {
          const at = offset + parts.slice(0, header.column).reduce((n, p) => n + p.length + 1, 0) + cell.indexOf(cell.trim().replace(/^"|"$/gu, ""));
          const value = cell.trim().replace(/^"|"$/gu, "");
          candidates.push(this.#dobCandidate(at, at + value.length, "full", value, 1));
        }
      }
      offset += line.length + 1;
    }
  }

  /**
   * Whether the word at folded [start, end) stands next to another name word of `person` (as written, or the same by sound), or
   * after a Kreyòl relation ("papa l", "manman l", "grann li", with or without a comma).
   */
  #besideOwnName(folded: Folded, start: number, end: number, person: Person, notTitle = false): boolean {
    // A name word of the person as written, the same by sound, or the same by the looser key ("Makis Grifit" for Marcus Griffiths).
    const own = (w: string | undefined) =>
      !!w && w.length >= 3 && (person.roles.has(w) || person.longWords.some((l) => l.word.length >= 4 && (soundKey(l.word) === soundKey(w) || (w.length >= 4 && looseKey(l.word) === looseKey(w)))));
    // Across a comma, a bar, a slash, a semicolon or a hyphen ("Sen-Flè" for Saint-Fleur; review round 19, M3).
    const next = /^[ \t]*[,|/;-]?[ \t]*(\p{L}+)/u.exec(folded.text.slice(end, end + 40))?.[1];
    const before = folded.text.slice(Math.max(0, start - 40), start);
    const prev = /(\p{L}+)[ \t]*[,|/;-]?[ \t]*$/u.exec(before)?.[1];
    // A Kreyòl relation with "l" or "li" ("manman l", "kouzin li"; review round 19, M3: "kouzin", "kouzen", "bòpè", "bèlmè",
    // "nyès", "neve").
    const relation = KREYOL_RELATION_BEFORE.test(before);
    // Or after a title or "fanmi": "Madan Dimanch", "Msye Kofman", "Doktè Sonye", "fanmi Dimanch" (the titles of TITLED_NAME).
    const titled = FOLDED_TITLE_BEFORE.test(before);
    // A match one letter apart is that person beside another of its names or after a relation, never after a title alone
    // ("Doktè Jeanty" is no Janvier; review round 19).
    return own(next) || own(prev) || relation || (!notTitle && titled);
  }

  /** Every candidate span and every possible one in `text`, read through `folded`. */
  #detect(text: string, folded: Folded, candidates: Candidate[], possible: Possible[]): void {
    const range = (start: number, end: number) => originalRange(folded, start, end);
    const capitalized = (start: number) => /^\p{Lu}/u.test(text.slice(start, start + 2));

    // Inside a URL, an email address or a file name a name is restored byte for byte, never respelled.
    const links = [...text.matchAll(LINKS)].map((m) => [m.index, m.index + m[0].length] as const);
    const inLink = (start: number, end: number) => links.some(([a, b]) => a < end && start < b);
    for (const match of findNames(folded, this.#people)) {
      const [start, end] = range(match.start, match.end);
      const { person, form } = match;
      // A two-letter sheet name that is a Kreyòl, Spanish or French function word ("Li", "La", "De"): hidden with a title, a label,
      // an initial or the full name; alone, even capitalized at a sentence's start ("Li fèt nan Jackson"), listed (review round 15, S3).
      if (match.words.length === 1 && FUNCTION_WORD_NAMES.has(foldString(text.slice(start, end))) && !titledName(text, start, end)) {
        possible.push({ text: text.slice(start, end), start, end, reason: "common-word-name", placeholder: personPlaceholder(person.group, person.index, form), kind: person.group, hidden: false });
        continue;
      }
      // The first word of a compound surname alone ("Saint" of Saint-Fleur): listed, so "Saint Patrick's Day" stays (review round 19, O2).
      // With a hyphen after it, it is the compound being written ("Saint-" at a line's or a chunk's end): hidden.
      if (match.words.length === 1 && person.surnames.length > 1 && COMPOUND_PARTICLES.has(foldString(text.slice(start, end))) && !/^[ \t]*[-\u{2010}\u{2011}\u{AD}]/u.test(text.slice(end, end + 3))) {
        possible.push({ text: text.slice(start, end), start, end, reason: "common-word-name", placeholder: personPlaceholder(person.group, person.index, form), kind: person.group, hidden: false });
        continue;
      }
      // A degree is no person's initials where a signature writes it (review round 14, S2).
      if (form === "initials" && isCredential(text, start, end)) continue;
      // A sheet value is always hidden, whatever list it is also on: a calendar word, a state, a test or an author (the
      // coordinator's rule, review round 18, M1, M3, M4). Over-hiding a month or a state that is a sheet value is accepted.
      if (match.ambiguous && this.#commonWordNames === "capitalized" && !capitalized(start)) {
        possible.push({ text: text.slice(start, end), start, end, reason: "common-word-name", placeholder: personPlaceholder(person.group, person.index, form), kind: person.group, hidden: false });
        continue;
      }
      if (match.shared) {
        // Two people on the sheet fit: sent as a neutral [NAME n], restored as written, and shown for review.
        const original = text.slice(start, end);
        const key = `shared:${foldString(original)}`;
        candidates.push({ start, end, key, kind: "unlisted-name", source: "sheet", rank: 0, create: () => this.#numberedSlot(key, "unlisted-name", original), sharedWith: match.shared });
        continue;
      }
      // A name word that is the first piece of an ordinary hyphenated word ("Applied Behavior Ana-⏎lysis", "eva-⏎luation"): not the name.
      // A compound with a word after the hyphen ("Ana-led", "Eva-related") is the name.
      const tail = match.words.length === 1 ? HYPHEN_TAIL.exec(text.slice(end, end + 40)) : null;
      if (tail) {
        const head = foldString(text.slice(start, end));
        const rest = foldString(tail[1]);
        // On one line, a whole name word with a word after the hyphen is a coined compound ("Santi-bucks", "Mateo-board"), unless the two
        // pieces are an ordinary word written with a hyphen ("Ana-lysis"; review round 10, M9).
        const sameLine = !/[\n\r\v\f\u{85}\u{2028}\u{2029}]/u.test(tail[0]);
        const coined = sameLine && head.length >= 3 && !KNOWN_HYPHENATED.has(head + rest);
        if (!coined && !isEverydayWord(rest) && !COMPOUND_TAILS.has(rest) && !person.roles.has(rest) && !person.roles.has(head + rest)) {
          if (!KNOWN_HYPHENATED.has(head + rest)) possible.push({ text: text.slice(start, end + tail[0].length), start, end: end + tail[0].length, reason: "split-name", placeholder: personPlaceholder(person.group, person.index, form), kind: person.group, hidden: false });
          continue;
        }
      }
      candidates.push(this.#nameCandidate(person, form, start, end, text.slice(start, end), match.words, inLink(start, end)));
    }
    // A name word glued to an everyday or token-economy word, in any case: "Santiagotime", "QUINOBOARD", "Joaquinboard"
    // (review round 10, M15). The name part is hidden, the word kept.
    for (const m of folded.text.matchAll(/\p{L}{6,}/gu)) {
      const word = m[0];
      for (const person of this.#people) {
        if (person.roles.has(word)) continue;
        // The longest name word the rest of which is a word: "santitokens" is "santi" + "tokens", not "santito" + "kens".
        const name = [...person.roles.keys()]
          .filter((w) => w.length >= 4 && word.startsWith(w) && !isCommonName(w, this.#people))
          .sort((a, b) => b.length - a.length)
          .find((w) => word.length - w.length >= 3 && (COINED_TAILS.has(word.slice(w.length)) || isEverydayWord(word.slice(w.length))));
        if (!name) continue;
        const [start, end] = range(m.index, m.index + name.length);
        const roles = person.roles.get(name)!;
        candidates.push(this.#nameCandidate(person, roles.has("given") ? "first" : "last", start, end, text.slice(start, end), [name], true));
        break;
      }
    }
    this.#soundAlikeCandidates(text, folded, candidates, possible);
    for (const part of [...findJoinedNames(folded, text, this.#people), ...findBrokenNames(folded, text, this.#people), ...findOcrNames(folded, this.#people)]) {
      const [start, end] = range(part.start, part.end);
      const form: NameForm = part.role === "given" ? "first" : "last";
      if (part.uncertain) {
        // "a dam", "no el", "mate o": two ordinary words as likely as a split name. Left as written, shown for review.
        possible.push({ text: text.slice(start, end), start, end, reason: "split-name", placeholder: personPlaceholder(part.person.group, part.person.index, form), kind: part.person.group, hidden: false });
        continue;
      }
      if (!part.joined) {
        possible.push({ text: text.slice(start, end), start, end, reason: "name-inside-word", placeholder: personPlaceholder(part.person.group, part.person.index, form), kind: part.person.group, hidden: false });
        continue;
      }
      candidates.push(this.#nameCandidate(part.person, form, start, end, text.slice(start, end), [part.word], true));
    }
    // A letter lost to "?" or U+FFFD inside a word ("L?rvens", "Ana\u{FFFD}lle"; review round 16, M7): read as any one letter
    // against the sheet's name words of five letters or more; hidden before a sheet surname or after a label, listed elsewhere.
    for (const m of folded.text.matchAll(/(?<![\p{L}\p{N}?\u{FFFD}])\p{L}*[?\u{FFFD}][\p{L}?\u{FFFD}]*(?![\p{L}\p{N}])/gu)) {
      const written = m[0];
      if (written.length < 5 || !/\p{L}{2}/u.test(written) || (written.match(/[?\u{FFFD}]/gu)?.length ?? 0) > 2) continue;
      const pattern = new RegExp(`^${[...written].map((ch) => (ch === "?" || ch === "\u{FFFD}" ? "\\p{L}" : escape(ch))).join("")}$`, "u");
      const person = this.#people.find((p) => p.longWords.some((w) => w.word.length >= 5 && pattern.test(w.word)));
      if (!person) continue;
      const role = person.longWords.find((w) => w.word.length >= 5 && pattern.test(w.word))!.role;
      const [start, end] = range(m.index, m.index + written.length);
      const nextWord = /^[ \t]+(\p{L}+)/u.exec(folded.text.slice(m.index + written.length, m.index + written.length + 40))?.[1];
      const labelled = /:[ \t]*$/u.test(folded.text.slice(Math.max(0, m.index - 4), m.index));
      if ((nextWord && this.#people.some((p) => p.roles.get(nextWord)?.has("surname"))) || labelled) {
        candidates.push(this.#nameCandidate(person, role === "given" ? "first" : "last", start, end, text.slice(start, end), [written], true));
      } else {
        possible.push({ text: text.slice(start, end), start, end, reason: "sound-alike", placeholder: personPlaceholder(person.group, person.index, role === "given" ? "first" : "last"), kind: person.group, hidden: false });
      }
    }
    // A sheet ID with letters, its digits read with OCR's confusions ("HM-4O926" for "MRN HM-40926"; review round 18, M5): after the
    // ID's letters or an ID label.
    for (const id of this.#sheet.ids ?? []) {
      const clean = foldString(id).replace(/^(?:mrn|medical record(?: number)?|record|chart|student id|student|id|medicaid|member|case|account|patient)(?:[ \t]*(?:no\.?|number|#))?[ \t]*[:#]?[ \t]*/u, "");
      const parts = /^(\p{L}{1,4})[ \t./-]*(\d{5,})$/u.exec(clean.replace(/[–—]/gu, "-"));
      if (!parts) continue;
      const OCR: Record<string, string> = { "0": "[0odq]", "1": "[1li!|]", "2": "[2z]", "5": "[5s]", "8": "[8b]", "6": "[6g]" };
      const digits = [...parts[2]].map((d) => OCR[d] ?? d).join("");
      const regex = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escape(parts[1])}[ \\t]*[-./]?[ \\t]*|(?:mrn|chart|record|id|medicaid|patient(?:[ \\t]+no\\.?)?)[ \\t]*[#:]?[ \\t]*)(${digits})(?![\\p{L}\\p{N}])`, "gdu");
      for (const m of folded.text.matchAll(regex)) {
        if (/^\d+$/u.test(m[1])) continue;
        const [start, end] = range(m.index, m.index + m[0].length);
        const original = text.slice(start, end);
        const key = valueKey("id", original);
        candidates.push({ start, end, key, kind: "id", source: "sheet", rank: 1, create: () => this.#numberedSlot(key, "id", original) });
      }
    }
    // A sheet name word cut in two by ".", "/", "·" or "•", next to another name of the same person ("Wide.line Lovaas", "Wide/line
    // Lovaas"; review round 17, M6): hidden. Alone, two everyday words ("wide line") stay as they are.
    for (const m of folded.text.matchAll(/(?<![\p{L}\p{N}])(\p{L}{2,})(?:[./\u{B7}\u{2022}']|\u{2026}|\.{3})(\p{L}{2,})(?![\p{L}\p{N}])/gu)) {
      const word = m[1] + m[2];
      const person = this.#people.find((p) => p.longWords.some((w) => w.word === word));
      if (!person) continue;
      const nextWord = /^[ \t]+(\p{L}+)/u.exec(folded.text.slice(m.index + m[0].length, m.index + m[0].length + 40))?.[1];
      const prevWord = /(\p{L}+)[ \t]+$/u.exec(folded.text.slice(Math.max(0, m.index - 40), m.index))?.[1];
      // Alone, only when a piece is no everyday word ("Kauf/man"; "wide.line" stays).
      if (![nextWord, prevWord].some((w) => w && w !== word && person.roles.has(w)) && (isEverydayWord(m[1]) && isEverydayWord(m[2]) || word.length < 6)) continue;
      const role = person.longWords.find((w) => w.word === word)!.role;
      const [start, end] = range(m.index, m.index + m[0].length);
      candidates.push(this.#nameCandidate(person, role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
    }
    // A sheet name word with its end in brackets ("Kauf[man]", "Kauf(man)"; review round 18, R2).
    for (const m of folded.text.matchAll(/(?<![\p{L}\p{N}])(\p{L}{2,})[[(](\p{L}{2,})[\])](?![\p{L}\p{N}])/gu)) {
      const word = m[1] + m[2];
      const person = word.length >= 5 ? this.#people.find((p) => p.longWords.some((w) => w.word === word)) : undefined;
      if (!person) continue;
      const role = person.longWords.find((w) => w.word === word)!.role;
      const [start, end] = range(m.index, m.index + m[0].length);
      candidates.push(this.#nameCandidate(person, role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
    }
    // A name written in dotted or dashed syllables, two letters or fewer each: "Pe.a.bo.dy", "Jé-ré-mie" (review round 15, M11).
    for (const m of folded.text.matchAll(/(?<![\p{L}\p{N}.\-·])\p{L}{1,3}(?:[.\-·][\p{L}]{1,3}){2,}(?![\p{L}\p{N}])/gu)) {
      const pieces = m[0].split(/[.\-·]/u);
      if (pieces.every((p) => p.length === 1)) continue;
      const word = pieces.join("");
      if (word.length < 5) continue;
      const person = this.#people.find((p) => p.longWords.some((w) => w.word === word));
      if (!person) continue;
      const role = person.longWords.find((w) => w.word === word)!.role;
      const [start, end] = range(m.index, m.index + m[0].length);
      candidates.push(this.#nameCandidate(person, role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
    }
    this.#nicknameCandidates(text, folded, possible);
    for (const literal of this.#literals) {
      const haystack = literal.original ? text : folded.text;
      for (const m of haystack.matchAll(literal.regex)) {
        const [start, end] = literal.original ? [m.index, m.index + m[0].length] : range(m.index, m.index + m[0].length);
        if (literal.capitalizedOnly && !capitalized(start)) continue;
        if (literal.possible) {
          possible.push({ text: text.slice(start, end), start, end, reason: literal.possible, placeholder: numberedPlaceholder(literal.kind, (this.#counters.get(literal.kind) ?? 0) + 1), kind: literal.kind, hidden: false });
          continue;
        }
        let from = start;
        if (literal.kind === "phone" && text[start - 1] === "(" && text.slice(start, end).includes(")")) from--;
        const original = text.slice(from, end);
        const key = valueKey(literal.kind, original);
        candidates.push({ start: from, end, key, kind: literal.kind, source: "sheet", rank: 1, create: () => this.#numberedSlot(key, literal.kind, original) });
      }
    }
    // Where a possible sheet value is already listed: one report for overlapping matches.
    const reportedValue = new Uint8Array(text.length);
    for (const match of findSequences(folded, text, this.#sequences).sort((a, b) => b.end - b.start - (a.end - a.start))) {
      // An ID's label never takes a JSON key with it ({"mrn":"00862-AD"}): the value alone is read by its own sequence, and the
      // JSON stays JSON (review round 16, S2).
      if (match.tag === "id" && match.gaps.some((g) => /"[ \t]*:/u.test(g))) continue;
      const [found, foundEnd] = range(match.start, match.end);
      // "(305)555-0142": the opening bracket goes with the number, so the text keeps no lone "(".
      // The same for "[305] 555 0142" and "{305}5550142": the bracket goes with the number, never left to pair with the placeholder's.
      const opening = text[found - 1];
      const closing = opening === "(" ? ")" : opening === "[" ? "]" : opening === "{" ? "}" : "";
      const start = match.tag === "phone" && closing && text.slice(found, foundEnd).includes(closing) ? found - 1 : found;
      // A ZIP code takes its +4: "33135-0000".
      const plus4 = match.tag === "zip" ? /^[-\u{2013}]\d{4}(?!\d)/u.exec(text.slice(foundEnd, foundEnd + 6)) : null;
      const end = plus4 ? foundEnd + plus4[0].length : foundEnd;
      const original = text.slice(start, end);
      // A value that can occur by chance in a score row: hidden in a date's or a label's context only, otherwise listed for review.
      // A whole ZIP code after a counting word ("Room 33135", "Total 33135") is that count; anywhere else it is the ZIP.
      const counted = (match.tag === "zip" || match.tag === "house") && match.whole && !plus4 && COUNT_BEFORE.test(text.slice(Math.max(0, start - 20), start));
      const house = match.tag === "house" || (match.tag === "address" && match.short);
      const listed = match.tag === "dob" && !match.dateLike && numbersListContext(text, start, end, original, this.#dob);
      const inContext = house ? houseInContext(text, start, end, this.#unitNumbers.has(original.replace(/\D/gu, ""))) || this.#houseLabelInBlock(text, start, end) || this.#houseBesideStreet(text, start, end, original) : shortInContext(text, start, end, { dateLike: match.tag === "dob" && match.dateLike }, this.#clientNames);
      if (counted || ((needsContext(match) || listed) && !inContext)) {
        if (reportedValue.subarray(start, end).some((v) => v === 1)) continue;
        reportedValue.fill(1, start, end);
        possible.push({ text: original, start, end, reason: "possible-sheet-value", placeholder: match.tag === "dob" ? "[DOB]" : numberedPlaceholder("address", (this.#counters.get("address") ?? 0) + 1), kind: match.tag === "dob" ? "dob" : "address", hidden: false });
        continue;
      }
      if (match.tag === "dob") {
        candidates.push(this.#dobCandidate(start, end, "full", original, 1));
        continue;
      }
      const kind = (match.tag === "zip" || match.tag === "house" ? "address" : match.tag) as NumberedKind;
      const key = valueKey(kind, original);
      candidates.push({ start, end, key, kind, source: "sheet", rank: 1, create: () => this.#numberedSlot(key, kind, original) });
    }
    this.#columnCandidates(folded, candidates);
    this.#serialColumnCandidates(text, candidates, possible);
    this.#dateCandidates(text, folded, candidates, possible);
    this.#maskedCandidates(text, folded, candidates);
    this.#unitLineCandidates(text, folded, candidates, possible);
    this.#listedShortValues(text, folded, possible);
    this.#laStreetCandidates(text, candidates, possible);
    this.#schoolAbbreviationCandidates(text, folded, candidates);
    for (const match of findPatterns(text)) candidates.push(this.#patternCandidate(text, match));
    for (const { start, end } of findAgeDays(text)) {
      candidates.push({ start, end, key: "", kind: "date", source: "pattern", rank: -1, create: () => {}, drop: true });
    }

    // Bracketed text that reads as a placeholder ("[DOB]" in a blank form, "[Client]"): sent as [OTHER n], restored as written,
    // so the model never sees, and never echoes, a placeholder that was not issued.
    for (const m of text.matchAll(BRACKETED)) {
      if (!looksLikePlaceholder(m[1])) continue;
      // "[CHECK: is [CLIENT]]": the last bracket closes the marker around it, not a doubled bracket of this one.
      const original = /^\[(?!\[)/u.test(m[0]) && m[0].endsWith("]]") ? m[0].slice(0, -1) : m[0];
      const key = `bracket:${original}`;
      candidates.push({ start: m.index, end: m.index + original.length, key, kind: "other", source: "pattern", rank: -2, create: () => this.#numberedSlot(key, "other", original) });
    }
    this.#schoolShortForms(text, folded, candidates);
    this.#adjacentBirthdays(text, candidates);
  }

  deidentify(input: string): DeidentifyResult {
    if (input.length > MAX_TEXT_LENGTH) throw new RangeError(`A text to de-identify is limited to ${MAX_TEXT_LENGTH} characters.`);
    const text = input.normalize("NFC");
    // The input boundary (the owner's decision of 2026-11-29): raw or encoded text is refused whole, and nothing of it is sent.
    const raw = looksRawOrEncoded(text);
    if (raw.raw) throw new RawInputError(raw);
    const candidates: Candidate[] = [];
    const possible: Possible[] = [];
    // The text read with its markup removed, and, when it had any, read again with its markup as text: every span either reading
    // finds is a candidate (review round 15, M1 to M5).
    const plain = fold(text);
    this.#detect(text, plain, candidates, possible);
    if (plain.stripped) this.#detect(text, fold(text, { markup: "text" }), candidates, possible);
    const accepted = resolve(text, pickDates(candidates));

    let out = "";
    let at = 0;
    const found = new Map<string, Finding>();
    const dropped: Dropped[] = [];
    for (const span of accepted.items) {
      const original = text.slice(span.start, span.end);
      if (span.drop) {
        out += text.slice(at, span.start);
        at = span.end;
        dropped.push({ text: original, start: span.start, end: span.end, reason: "age-days" });
        continue;
      }
      // A value written inside its own square brackets ("[Mateo]", "[2020,3,14]" in a JSON array): the brackets go
      // inside the placeholder, as a written form of their own, so "[[CLIENT]]" is never read back as a doubled
      // bracket and the brackets come back with the value (review round 9, R2).
      let [start, end] = [span.start, span.end];
      for (;;) {
        if (start - 1 >= at && text[start - 1] === "[" && text[end] === "]") [start, end] = [start - 1, end + 1];
        // An escaped pair ("\\[Mateo\\]", a regex or Markdown escape): the same, backslashes included (review round 10, R1).
        else if (start - 2 >= at && text.slice(start - 2, start) === "\\[" && text.slice(end, end + 2) === "\\]") [start, end] = [start - 2, end + 2];
        else break;
      }
      const bracketed = start !== span.start;
      // A hidden JSON value that is not a whole string ("house":4471, "dob":[2020,3,14], or a phone from a number to a string:
      // "area":305,"prefix":555,"line":"0142"): sent as one string, so the JSON stays JSON, and restored without the quotes it was
      // sent in (review round 9, N1). A lone quote at one end goes inside it.
      let bareJson = false;
      if (/"[ \t]*:[ \t]*"?$/u.test(text.slice(Math.max(0, start - 20), start))) {
        const [open, close] = [text[start - 1] === '"', text[end] === '"'];
        const ends = /^[ \t\r\n]*[,}\]]/u.test(text.slice(end + (close ? 1 : 0), end + 12));
        if (ends && !open && !close && /^(?:-?\d[\d.]*|\[[\d \t,.-]*\])$/u.test(text.slice(start, end))) bareJson = true;
        // A lone quote at one end only when the hidden text crosses a string boundary itself ("305","prefix":555): otherwise the
        // comma, "}" or "]" after it is inside the string ("Kesner Altidor, MD") and the plain placeholder keeps the JSON valid
        // (review round 11, S1).
        else if (ends && open !== close && text.slice(start, end).includes('"')) {
          if (open) start--;
          else end++;
          bareJson = true;
        }
      }
      // A value ending in a period right before another one ("N.W.."): the second goes with it, so the text keeps its two periods
      // where "[ADDRESS 1]." would be read back as one.
      if (!bracketed && !bareJson && text[end - 1] === "." && text[end] === ".") end++;
      const dotted = end !== span.end && !bracketed && !bareJson;
      const own = bracketed || bareJson || dotted;
      if (span.piece) {
        // A piece is restored as itself, under a placeholder of its own.
        const kind: NumberedKind = span.kind === "dob" ? "date" : isPerson(span.kind) ? "unlisted-name" : (span.kind as NumberedKind);
        span.key = `piece:${kind}:${original}`;
        if (!own) this.#numberedSlot(span.key, kind, original);
      } else {
        if (!own) span.create();
        if (span.source === "sheet") this.#sheetKeys.add(span.key);
        // Once a person is mentioned, the model may use any form of their name: all of them restore.
        const person = this.#people.find((p) => span.key.startsWith(`person:${p.priority}:`));
        if (person) for (const form of NAME_FORMS) if (form !== "initials" || person.initials) this.#baseSlot(person, form);
      }
      const slot = own ? this.#writtenSlot(bareJson ? "json" : dotted ? "dotted" : "bracketed", span.key, span.kind, text.slice(start, end), bareJson) : this.#slots.get(span.key)!;
      out += text.slice(at, start) + (bareJson ? `"${slot.placeholder}"` : slot.placeholder);
      at = end;
      const finding = found.get(slot.placeholder) ?? { placeholder: slot.placeholder, kind: slot.kind, source: span.source, count: 0, originals: [] };
      finding.count++;
      if (!finding.originals.includes(original)) finding.originals.push(original);
      found.set(slot.placeholder, finding);
      if (span.sharedWith) possible.push({ text: original, start: span.start, end: span.end, reason: "shared-name", placeholder: slot.placeholder, kind: "unlisted-name", hidden: true });
    }
    out += text.slice(at);
    const reported = possible.filter((p) => p.hidden || accepted.overlapping(p.start, p.end).length === 0);
    const seen = new Set<string>();
    const unique = reported
      .filter((p) => {
        const at = `${p.start}:${p.end}`;
        if (seen.has(at)) return false;
        seen.add(at);
        return true;
      })
      .sort((a, b) => a.start - b.start);
    return { text: out, found: [...found.values()], possible: unique, dropped, map: this.map };
  }

  /**
   * A sheet ID or phone written with a mask ("******7736", "•••• 7736", "xxx-xxx-7736", "(305) ***-0177", "990*****36",
   * "…7736"): two or more mask characters (*, x, •, ·, ●, #, or three dots) next to digits that are the value's own first
   * and last digits, three or more of them in all. The whole masked token is hidden as that kind (review round 10, M3).
   */
  #maskedCandidates(text: string, folded: Folded, candidates: Candidate[]): void {
    if (this.#maskedValues.length === 0) return;
    const RUN = /(?<![\p{L}\p{N}*•·●#])[(\d*x•·●#.][\d*x•·●#.()\- ]{2,40}(?<=[\d*x•·●#.)])(?![\p{L}\p{N}])/gu;
    for (const m of folded.text.matchAll(RUN)) {
      const run = m[0].replace(/\.{3,}/gu, (dots) => "*".repeat(dots.length));
      const masks = (run.match(/[*x•·●#]/gu) ?? []).length;
      if (masks < 2 || /x/u.test(run) && !/^[\d\sx().-]*$/u.test(run)) continue;
      const lead = /^[(\s]*([\d\s().-]*?)[*x•·●#]/u.exec(run)?.[1].replace(/\D/gu, "") ?? "";
      const tail = /[*x•·●#]([\d\s().-]*)$/u.exec(run)?.[1].replace(/\D/gu, "") ?? "";
      if (lead.length + tail.length < 3 || (tail.length === 0 && lead.length < 3)) continue;
      const match = this.#maskedValues.find((v) => v.digits.length > lead.length + tail.length && v.digits.startsWith(lead) && v.digits.endsWith(tail));
      if (!match) continue;
      const trimmed = m[0].replace(/[\s-]+$/u, "");
      const [start, end] = originalRange(folded, m.index, m.index + trimmed.length);
      const original = text.slice(start, end);
      const key = `masked:${match.kind}:${original}`;
      candidates.push({ start, end, key, kind: match.kind, source: "sheet", rank: 1, create: () => this.#numberedSlot(key, match.kind, original) });
    }
  }

  /**
   * "la 47 NO", "la 112 SO" (review round 10, M11): after "la" alone the short Spanish direction is read with its capitals.
   * "SO" (southwest) is no Spanish word and is hidden in any case; "NO" and "SE" ("no", "se" are words) when written in capitals
   * in a text that is not all capitals. In lowercase, or in an all-capitals text, it is listed for review.
   */
  #laStreetCandidates(text: string, candidates: Candidate[], possible: Possible[]): void {
    const SHORT: Record<string, string> = { nw: "no", sw: "so", ne: "ne", se: "se" };
    const allCaps = !/\p{Ll}/u.test(text);
    for (const street of this.#laStreets) {
      const short = SHORT[street.dir];
      if (!short) continue;
      const after = street.number ? `(?:[ \\t]*[,#]?[ \\t]*(?:#|no\\.?|n[ºo°]\\.?)?[ \\t]*${escape(street.number)}(?![\\p{N}]))?` : "";
      const type = street.type ? `(?:${street.type}[ \\t.]+)?` : "";
      const typeAfter = street.type ? `(?:[ \\t.]+${street.type})?` : "";
      const regex = new RegExp(`(?<![\\p{L}\\p{N}])la[ \\t]+${type}${street.name}(?:st|nd|rd|th|a|o)?${typeAfter}[ \\t.]+(${short})(?![\\p{L}\\p{N}])${after}`, "giu");
      for (const m of text.matchAll(regex)) {
        const written = m[1];
        const sure = short === "so" || short === "ne" ? !allCaps || written === written.toUpperCase() : written === written.toUpperCase() && !allCaps;
        const [start, end] = [m.index + 3, m.index + m[0].length];
        const original = text.slice(start, end);
        if (!sure) {
          possible.push({ text: original, start, end, reason: "possible-sheet-value", placeholder: numberedPlaceholder("address", (this.#counters.get("address") ?? 0) + 1), kind: "address", hidden: false });
          continue;
        }
        const key = valueKey("address", original);
        candidates.push({ start, end, key, kind: "address", source: "sheet", rank: 1, create: () => this.#numberedSlot(key, "address", original) });
      }
    }
  }

  /**
   * The sheet school with its words abbreviated, as district systems print it (review round 12, M6): "CORAL MARSH FICT K-8 CTR",
   * "Crl Marsh K-8", "Coral Mrsh Fict K8". Two or more of its words in order, each whole, cut to 3 or more letters or written
   * as its consonants, with only separators between; at least one distinctive word whole, or three words in all.
   */
  #schoolAbbreviationCandidates(text: string, folded: Folded, candidates: Candidate[]): void {
    for (const school of this.#schoolTokens) {
      const hits: Array<{ start: number; end: number; index: number; whole: boolean; core: boolean }> = [];
      school.forEach((token, index) => {
        for (const m of folded.text.matchAll(token.regex)) hits.push({ start: m.index, end: m.index + m[0].length, index, whole: m[0].replace(/[^\p{L}\p{N}]/gu, "") === token.word, core: token.core });
      });
      hits.sort((a, b) => a.start - b.start || b.end - a.end);
      for (let i = 0; i < hits.length; i++) {
        const chain = [hits[i]];
        for (let j = i + 1; j < hits.length; j++) {
          const last = chain.at(-1)!;
          if (hits[j].start < last.end || hits[j].index <= last.index) continue;
          if (!/^[\s.,|-]{0,3}$/u.test(folded.text.slice(last.end, hits[j].start))) break;
          chain.push(hits[j]);
        }
        const strong = chain.some((h) => h.core && h.whole) || chain.length >= 3;
        if (chain.length < 2 || !chain.some((h) => h.core) || !strong) continue;
        const [start, end] = originalRange(folded, chain[0].start, chain.at(-1)!.end);
        const original = text.slice(start, end);
        const key = valueKey("school", original);
        candidates.push({ start, end, key, kind: "school", source: "sheet", rank: 1, create: () => this.#numberedSlot(key, "school", original) });
        i += chain.length - 1;
      }
    }
  }

  /**
   * Spellings by sound and short endings of a sheet name (review round 12, M9). A capitalized word of five letters or more that is
   * no common or everyday word: hidden when it sounds the same as a sheet name word of five letters or more ("Nadèj", "Makenson",
   * "Kinyonès", "Tiyago", "Ksimena", "Lafontan"), or is the last five or more letters of a sheet given name of seven or more
   * ("Kenson" for Mackenson); listed for review ("sound-alike") when only its vowels differ ("Bobren", "Dovilis", "Rafayèl").
   */
  /**
   * A sheet name of two words, a compound surname above all ("Saint-Fleur"), spelled by sound as one word or two: "Sen Fle",
   * "Sen-Fle", "Sentfle", "Sainfleur". The French "saint" is "sen" in Kreyòl. Listed, never hidden (review round 14, M4).
   */
  #compoundAlikes(text: string, folded: Folded, possible: Possible[], candidates: Candidate[]): void {
    // French name parts as Kreyòl writes them: "saint" as "sen", "Pierre" as "Pyè", "Louis" as "Lwi", "Jean" as "Jan"
    // (review round 15, M7).
    const saint = (s: string) =>
      s
        .replace(/^(?:sainte|saint|sain|sant|sent|sen|ste|st)(?=\p{L}{2})/u, "sen")
        .replace(/pierre|pyer|pier/gu, "pye")
        .replace(/louis|loui|lwis/gu, "lwi")
        .replace(/jean/gu, "jan")
        .replace(/joseph/gu, "jozef")
        .replace(/jacques/gu, "jak")
        .replace(/baptiste/gu, "batis")
        .replace(/marie/gu, "mari");
    const pairs: Array<{ words?: [string, string]; key: string; split?: string; joined: string; person: Person | null; role: "given" | "surname" | "city" }> = [];
    // The sheet's cities of two words too: "Kendal Leyk" for Kendall Lakes.
    for (const address of this.#sheet.addresses ?? []) {
      for (const place of address.split(",").slice(1)) {
        const words = foldString(place).split(/[\s-]+/u).filter((w) => /^\p{L}{3,}$/u.test(w));
        for (let k = 0; k + 1 < words.length; k++) pairs.push({ key: looseKey(words[k] + words[k + 1]), split: looseKey(words[k].replace(/ll/gu, "l")) + looseKey(words[k + 1].replace(/ll/gu, "l")), joined: words[k] + words[k + 1], person: null, role: "city" });
      }
    }
    for (const person of this.#people) {
      for (const [name, role] of [[person.sheet.lastName, "surname"], [person.sheet.firstName, "given"]] as const) {
        const words = name ? foldString(name).split(/[\s-]+/u).filter(Boolean) : [];
        for (let k = 0; k + 1 < words.length; k++) {
          const joined = words[k] + words[k + 1];
          if (joined.length >= 7) pairs.push({ words: [words[k], words[k + 1]], key: looseKey(saint(joined)), split: looseKey(saint(words[k]).replace(/ll/gu, "l")) + looseKey(saint(words[k + 1]).replace(/ll/gu, "l")), joined, person, role });
        }
      }
    }
    if (!pairs.length) return;
    const words = [...folded.text.matchAll(/\p{L}{2,20}/gu)];
    for (let k = 0; k < words.length; k++) {
      const first = words[k];
      const runs = [[first]];
      const next = words[k + 1];
      if (next && /^[ \t-]{1,2}$/u.test(folded.text.slice(first.index + first[0].length, next.index))) runs.push([first, next]);
      for (const run of runs) {
        const joined = run.map((w) => w[0]).join("");
        if (joined.length < 5) continue;
        const startF = run[0].index;
        const endF = run[run.length - 1].index + run[run.length - 1][0].length;
        const [start, end] = originalRange(folded, startF, endF);
        if (!/^\p{Lu}/u.test(text.slice(start, end))) continue;
        // Two words in a row are compared word by word as well: joining them makes letters meet ("Kendal Leyk").
        const split = run.length === 2 ? looseKey(saint(run[0][0]).replace(/ll/gu, "l")) + looseKey(saint(run[1][0]).replace(/ll/gu, "l")) : null;
        const pair = pairs.find((p) => p.joined !== joined && (withinOne(p.key, looseKey(saint(joined))) || (split !== null && p.split !== undefined && withinOne(p.split, split))));
        // Two words of a compound name, one of them the same by sound as its sheet word ("Jan Kèvens" for Jean-Kervens, "Kèvens"
        // read as Kervens): hidden, both words (review round 17, M6).
        const sameSound = pair?.person && pair.words && run.length === 2 && run.some((w, i) => w[0].length >= 4 && soundKey(w[0]) === soundKey(pair.words![i]));
        if (pair && pair.person && sameSound) {
          candidates.push(this.#nameCandidate(pair.person, pair.role === "given" ? "first" : "last", start, end, text.slice(start, end), run.map((w) => w[0]), true));
        } else if (pair && pair.person) possible.push({ text: text.slice(start, end), start, end, reason: "sound-alike", placeholder: personPlaceholder(pair.person.group, pair.person.index, pair.role === "given" ? "first" : "last"), kind: pair.person.group, hidden: false });
        else if (pair) possible.push({ text: text.slice(start, end), start, end, reason: "sound-alike", placeholder: "[CITY]", kind: "city", hidden: false });
      }
    }
  }

  #soundAlikeCandidates(text: string, folded: Folded, candidates: Candidate[], possible: Possible[]): void {
    const keys = new Map<string, { person: Person; role: "given" | "surname" }>();
    const gatedKeys = new Map<string, { person: Person; role: "given" | "surname" }>();
    const skeletons = new Map<string, { person: Person; role: "given" | "surname" }>();
    const endings: Array<{ ending: string; person: Person }> = [];
    const givenStarts = this.#people.flatMap((person) => [...person.roles].filter(([, set]) => set.has("given")).map(([w]) => ({ person, said: sayAs(w) })));
    const loose: Array<{ key: string; word: string; long: boolean; near: { person: Person; role: "given" | "surname" } }> = [];
    for (const person of this.#people) {
      for (const { word, role } of person.longWords) {
        // The looser listing key takes every sheet word of four letters or more, everyday names too ("Mercedes", "Peña").
        if (word.length >= 4 && !person.derived.has(word)) loose.push({ key: looseKey(word), word, long: word.length >= 6, near: { person, role } });
        // And without its initial h, as Kreyòl writes it ("Ektò" for Héctor; review round 18, M6).
        if (word.length >= 5 && word.startsWith("h") && !person.derived.has(word)) loose.push({ key: looseKey(word.slice(1)), word, long: word.length >= 6, near: { person, role } });
        // A sheet word that is a calendar word is a name too ("Dimanch"): its sound reaches "Dimanche" (review round 18, M3). A
        // common-word sheet name ("Patience") has its sound key too, gated: a word with it is that name only beside another name
        // of the person, a title or a relation ("Abril Pasyans Janvye"), and listed alone (review round 19, M3).
        if (word.length < 5) continue;
        if (isCommonName(word, this.#people) && !isCalendarWord(word)) {
          if (!gatedKeys.has(soundKey(word))) gatedKeys.set(soundKey(word), { person, role });
          continue;
        }
        if (!keys.has(soundKey(word))) keys.set(soundKey(word), { person, role });
        if (soundKey(word).length >= 5 && !skeletons.has(soundSkeleton(word))) skeletons.set(soundSkeleton(word), { person, role });
        if (role === "given" && word.length >= 7) for (let k = 5; k <= word.length - 2; k++) endings.push({ ending: word.slice(-k), person });
      }
    }
    // A compound surname written as one word, as Kreyòl writes it ("Senflè" for Saint-Fleur; review round 19, M3).
    for (const person of this.#people) {
      const surnames = person.surnameSequence.split(" ").filter(Boolean);
      for (let k = 0; k + 1 < surnames.length; k++) {
        const joined = soundKey(surnames[k] + surnames[k + 1]);
        if (joined.length >= 5 && !keys.has(joined)) keys.set(joined, { person, role: "surname" });
      }
    }
    this.#compoundAlikes(text, folded, possible, candidates);
    // A compound surname with a hyphen, each part in its Kreyòl spelling ("Sen-Flè" for Saint-Fleur): its joined sound.
    for (const m of folded.text.matchAll(/(?<![\p{L}\p{N}])(\p{L}{2,12})-(\p{L}{2,12})(?![\p{L}\p{N}])/gu)) {
      const hit = keys.get(soundKey(m[1] + m[2]));
      if (!hit || hit.role !== "surname" || this.#people.some((p) => p.roles.has(m[1] + m[2]))) continue;
      const [start, end] = originalRange(folded, m.index, m.index + m[0].length);
      if (!/^\p{Lu}/u.test(text.slice(start, end))) continue;
      candidates.push(this.#nameCandidate(hit.person, "last", start, end, text.slice(start, end), [m[1] + m[2]], true));
    }
    for (const m of folded.text.matchAll(/\p{L}{3,20}/gu)) {
      const word = m[0];
      // A three-letter word is read only beside another name of its person ("Fabyola Bem" for Boehm; review round 18, M6).
      if (word.length === 3) {
        const [s3, e3] = originalRange(folded, m.index, m.index + 3);
        if (!/^\p{Lu}/u.test(text.slice(s3, e3)) || this.#people.some((p) => p.roles.has(word)) || isEverydayWord(word) || isCommonName(word, this.#people)) continue;
        const k3 = looseKey(word);
        const hit = loose.find((l) => l.key === k3 && this.#besideOwnName(folded, m.index, m.index + 3, l.near.person));
        if (hit) candidates.push(this.#nameCandidate(hit.near.person, hit.near.role === "given" ? "first" : "last", s3, e3, text.slice(s3, e3), [word], true));
        continue;
      }
      // A calendar word goes on: it may be a sheet name's sound spelling ("Dimanch" for Dimanche; review round 18, M3).
      // A sheet name with a plural s is read by the name pass ("the Ficticios"), never as a sound spelling of it.
      if (this.#people.some((p) => p.roles.has(word) || p.roles.has(word.replace(/e?s$/u, "")))) continue;
      // A title or a relation word is no sound spelling ("Kouzin", "Madan").
      if (FOLDED_TITLE_BEFORE.test(word + " ") || KREYOL_RELATION_BEFORE.test(word + " l")) continue;
      const [start, end] = originalRange(folded, m.index, m.index + word.length);
      if (!/^\p{Lu}/u.test(text.slice(start, end)) || /[\p{L}\p{N}]/u.test(text[start - 1] ?? "") || /[\p{L}\p{N}]/u.test(text[end] ?? "")) continue;
      // The gate: an everyday word never matches a sheet name alone. Capitalized beside another name of the person it sounds like,
      // a title or a relation, it is that name ("Estè Achenbach" for Esther; review round 19, M3).
      if ((isCommonName(word, this.#people) || isEverydayWord(word)) && !isCalendarWord(word)) {
        const sk = soundKey(word);
        const lk0 = looseKey(word);
        const mine = word.length >= 4 ? loose.find((l) => (l.key === lk0 || soundKey(l.word) === sk) && this.#besideOwnName(folded, m.index, m.index + word.length, l.near.person)) : undefined;
        if (mine) candidates.push(this.#nameCandidate(mine.near.person, mine.near.role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
        continue;
      }
      // A word with the sound key of a common-word sheet name: that name beside the person, listed alone ("Pasyans").
      const gated = word.length < 5 ? undefined : gatedKeys.get(soundKey(word));
      if (gated) {
        if (this.#besideOwnName(folded, m.index, m.index + word.length, gated.person)) candidates.push(this.#nameCandidate(gated.person, gated.role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
        else possible.push({ text: text.slice(start, end), start, end, reason: "sound-alike", placeholder: personPlaceholder(gated.person.group, gated.person.index, gated.role === "given" ? "first" : "last"), kind: gated.person.group, hidden: false });
        continue;
      }
      // A stop-list word with the sound key of a sheet name is that name, hidden like any other (review round 18, M3: "Dimanch"
      // for Dimanche); its weaker matches (the skeleton, the looser key) stay noise and are skipped below.
      const protectedWord = isProtectedTerm(word);
      // A pet name that repeats the start of a sheet given name ("Yoyo" for Yohandry, "Gege", "Djodjo", "Jhonjhon"; review round 13,
      // M2): listed. The halves are compared as said (dj as j, gu as g, no h, y as i).
      const said = sayAs(word);
      // The same syllable twice, or with its last vowel changed ("Yoyi").
      const same = /^(\p{L}{2,4})\1$/u.exec(said);
      const changed = /^(\p{L}{1,3})([aeiouy])\1[aeiouy]$/u.exec(said);
      const syllable = same ? same[1] : changed ? changed[1] + changed[2] : null;
      if (syllable && word.length <= 9) {
        const owner = givenStarts.find((g) => g.said.startsWith(syllable));
        if (owner) {
          possible.push({ text: text.slice(start, end), start, end, reason: "possible-nickname", placeholder: personPlaceholder(owner.person.group, owner.person.index, "first"), kind: owner.person.group, hidden: false });
          continue;
        }
      }
      // A four-letter word is only ever listed ("Jevè"); hiding takes five letters or more.
      const exact = word.length < 5 ? undefined : (keys.get(soundKey(word)) ?? endings.find((e) => e.ending === word));
      if (exact) {
        const person = "person" in exact ? exact.person : exact;
        const role = "role" in exact ? exact.role : "given";
        candidates.push(this.#nameCandidate(person, role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
        continue;
      }
      // Or by the looser listing key: the same, or one letter apart for a sheet name of six letters or more; or the word itself one
      // letter away from such a name ("Senció", "Dieuvent").
      const lk = looseKey(word);
      const near = (word.length >= 5 ? skeletons.get(soundSkeleton(word)) : undefined) ?? loose.find((l) => l.key === lk || (l.long && (lk.length >= 4 || (lk.length === 3 && lk[0] === l.key[0] && /[òèà]|dj/u.test(text.slice(start, end).toLowerCase()))) && withinOne(l.key, lk)) || (l.long && withinOne(l.word, word)))?.near;
      // Next to another name of the same person, or after a Kreyòl relation ("papa l, Ektò", "manman l"), a sound spelling is that
      // person: hidden, also when it is a stop-list word ("Avril Dimanch", "Ektò Kaufman", "Nadin Sekò"; review round 18, M3, M6).
      // The person whose name it sounds like and who stands beside it: of the sheet words with the same looser key, the one next
      // to another name of its person, or after a title.
      const beside = (l: { key: string }, person: Person) => this.#besideOwnName(folded, m.index, m.index + word.length, person, l.key !== lk && soundKey(word) !== soundKey((l as { word?: string }).word ?? ""));
      const nearEntry = near ? loose.find((l) => l.near === near) : undefined;
      const owner = near ? (loose.find((l) => (l.key === lk || (l.long && withinOne(l.key, lk))) && beside(l, l.near.person))?.near ?? (nearEntry && beside(nearEntry, near.person) ? near : undefined)) : undefined;
      if (owner) {
        candidates.push(this.#nameCandidate(owner.person, owner.role === "given" ? "first" : "last", start, end, text.slice(start, end), [word], true));
        continue;
      }
      // Otherwise a stop-list word's weaker matches are noise ("Teacher" for Tucker).
      if (protectedWord) continue;
      const placeKeys = (p: string) => (p.startsWith("h") ? [looseKey(p), looseKey(p.slice(1))] : [looseKey(p)]);
      const place = near || word.length < 4 ? undefined : this.#placeWords.find((p) => p.word !== word && placeKeys(p.word).some((k) => k === lk || (p.word.length >= 6 && withinOne(k, lk))));
      if (place) {
        possible.push({ text: text.slice(start, end), start, end, reason: "sound-alike", placeholder: place.kind === "city" ? "[CITY]" : "[OTHER]", kind: place.kind, hidden: false });
        continue;
      }
      if (near) possible.push({ text: text.slice(start, end), start, end, reason: "sound-alike", placeholder: personPlaceholder(near.person.group, near.person.index, near.role === "given" ? "first" : "last"), kind: near.person.group, hidden: false });
    }
  }

  /**
   * A sheet house number beside its own street: touching it, through its unit or a hyphen ("1045-3D NW 9th Ave"), or on one
   * labelled line with it ("Home: SW 22nd Street (7731), Apt 4", "Street: Coral Way No.: 9135 Apt: 2B"); the street is hidden
   * there, so the number is the same address's (review round 1 of PR 3, S5). A number elsewhere stays listed ("Score 9135").
   */
  #houseBesideStreet(text: string, start: number, end: number, original: string): boolean {
    const digits = original.replace(/\D/gu, "");
    const own = this.#houseStreets.filter((h) => h.house === digits);
    if (own.length === 0) return false;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const lineEndAt = text.indexOf("\n", end);
    const lineEnd = lineEndAt === -1 ? text.length : lineEndAt;
    const line = foldString(text.slice(lineStart, lineEnd));
    const after = foldString(text.slice(end, lineEnd));
    // A labelled line of the address only ("Home:", "Street:", "Dirección:"), never a note that names the street and a score
    // ("Notes: SW 22nd Street is busy; … 7731 points"; review round 2 of PR 3, N-c).
    const labelled = /^[ \t]*(?:home|address|street|residence|mailing address|home address|direccion|domicilio|calle|residencia)[ \t]*:/u.test(line);
    return own.some((h) => {
      const unit = h.unit ? `(?:#?[ \\t]*${[...h.unit].map(escape).join("[ \\t.\\-]?")}[ \\t]*,?[ \\t]*)?` : "";
      return h.streets.some((street) => {
        if (labelled && street.test(line)) return true;
        const touching = new RegExp(`^[ \\t]*[-\\u{2013},]?[ \\t]*${unit}(?:${street.source})`, "u");
        return touching.test(after);
      });
    });
  }

  /** A house number after a "No.:", "Number:" or "#" field label, in a block of a few lines that also holds the sheet's street (review round 10, M14). */
  #houseLabelInBlock(text: string, start: number, end: number): boolean {
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    // After its label, with a colon or in the next cell of a table row ("Number | 1045"; review round 2 of PR 3, N-c).
    if (!/^[ \t]*(?:no\.?|nr\.?|number|num\.?|n[º°]\.?|#|n[uú]mero|house|house number)[ \t]*[:|]?[ \t]*$/iu.test(text.slice(lineStart, start))) return false;
    if (/[\p{L}\p{N}]/u.test(text[end] ?? "")) return false;
    const block = text.slice(Math.max(0, lineStart - 200), Math.min(text.length, end + 200));
    const folded = foldString(block);
    return this.#streetAnchors.some((anchor) => anchor.test(folded));
  }

  /**
   * The fixed set's safety net (review e, the owner's decision of 2026-11-30): short sheet values that a PDF's columns or page
   * breaks can cut from their label or unit word are listed for the BCBA's review wherever they stand: the sheet's unit with a letter
   * alone ("3C", "7-C"), the birth day beside a month word that is also an everyday word ("27 out"), a sheet name split by a
   * soft line break that a PDF's reflow left as "= " ("Jan= vier"), a piece of a sheet ID alone, and a sheet city word cut at a
   * line or cell end. Listed, never hidden: the text is sent as written.
   */
  #listedShortValues(text: string, folded: Folded, possible: Possible[]): void {
    const add = (start: number, end: number, kind: FoundKind, placeholder: string, reason: Possible["reason"] = "possible-sheet-value") => {
      const [s, e] = originalRange(folded, start, end);
      possible.push({ text: text.slice(s, e), start: s, end: e, reason, placeholder, kind, hidden: false });
    };
    for (const unit of this.#unitValues) {
      const regex = new RegExp(`(?<![\\p{L}\\p{N}])${[...unit].map(escape).join("[ .\\-]?")}(?![\\p{L}\\p{N}])`, "gu");
      for (const m of folded.text.matchAll(regex)) add(m.index, m.index + m[0].length, "address", "[ADDRESS]");
    }
    const dob = this.#dob;
    if (dob) {
      const words = monthWords(dob.month).map(escape).join("|");
      const day = `0?${dob.day}(?:st|nd|rd|th)?`;
      const regex = new RegExp(`(?<![\\p{L}\\p{N}])(?:${day}[ \\t]*(?:(?:de|of)[ \\t]+)?(?:${words})|(?:${words})\\.?[ \\t]*${day})(?![\\p{L}\\p{N}])`, "gu");
      for (const m of folded.text.matchAll(regex)) add(m.index, m.index + m[0].length, "dob", "[DOB MONTH AND DAY]");
    }
    // A piece of five digits or more of a sheet ID standing alone ("77341" of 9052177341 after a page break), and a sheet city word
    // cut by a hyphen at the end of a line or a cell ("Opa- | …" of Opa-locka; review round 1 of PR 3's fourth layout).
    const ids = this.#maskedValues.filter((v) => v.kind === "id" && v.digits.length >= 8).map((v) => v.digits);
    if (ids.length) {
      // The start or the end of the ID, as a page break cuts it; never a number from its middle ("Total 31255"; review round 2, N-e).
      for (const m of folded.text.matchAll(/(?<![\p{L}\p{N}])\p{N}{5,12}(?![\p{L}\p{N}])/gu)) if (ids.some((id) => id !== m[0] && (id.startsWith(m[0]) || id.endsWith(m[0])))) add(m.index, m.index + m[0].length, "id", "[ID]");
    }
    const cityWords = (this.#sheet.addresses ?? []).flatMap((address) => address.split(",").slice(1).flatMap((part) => tokensOf(part)));
    for (const word of new Set(cityWords.filter((w) => /^\p{L}{3,}$/u.test(w) && !/^(?:unit|apt|apartment|suite|ste|unidad|apto|floor|piso)$/u.test(w)))) {
      for (const m of folded.text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escape(foldString(word))}-(?=[ \\t]*(?:\\||\\n|$))`, "gu"))) add(m.index, m.index + m[0].length, "city", "[CITY]");
    }
    for (const m of folded.text.matchAll(/(?<!\p{L})(\p{L}{2,40})=[ \t]+(\p{L}{2,40})(?!\p{L})/gu)) {
      const person = this.#people.find((p) => p.roles.has(m[1] + m[2]));
      if (person) add(m.index, m.index + m[0].length, person.group, personPlaceholder(person.group, person.index, "full"), "split-name");
    }
  }

  /** The sheet's unit with a letter alone on its line, next to a line of the same address ("9135 SW 112th Place⏎3C⏎Kendall, FL"; review round 10, M4). */
  #unitLineCandidates(text: string, folded: Folded, candidates: Candidate[], possible: Possible[]): void {
    if (this.#unitValues.length === 0 && this.#shortUnits.length === 0) return;
    const lines = folded.text.split("\n");
    const anchored = (line: string | undefined) => line !== undefined && this.#addressAnchors.some((a) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(foldString(a))}(?![\\p{L}\\p{N}])`, "u").test(line));
    let at = 0;
    lines.forEach((line, k) => {
      // The sheet's short unit after any unit word or a unit key ("Unit 12", "unidad 12", "inite 12", "unit": "12"), on a line or a
      // table row that holds another piece of the same address: the house number, the city or the ZIP (review round 14, M7).
      // Alone, "Unit 3" stays: it is as often a curriculum unit.
      const placeAnchored = this.#addressAnchors.some((a) => !/^(?:unit|suite|apt|apartment|apto|unidad|apartamento)$/iu.test(a) && new RegExp(`(?<![\\p{L}\\p{N}])${escape(foldString(a))}(?![\\p{L}\\p{N}])`, "u").test(line));
      // Elsewhere it stays as written, and is listed for the BCBA's review (the fixed set, 2026-11-30).
      if (this.#shortUnits.length && !placeAnchored) {
        for (const unit of this.#shortUnits) {
          for (const m of line.matchAll(new RegExp(`${unitContext(false)}${escape(unit)}(?![\\p{L}\\p{N}])`, "gu"))) {
            const [start, end] = originalRange(folded, at + m.index, at + m.index + m[0].length);
            possible.push({ text: text.slice(start, end), start, end, reason: "possible-sheet-value", placeholder: "[ADDRESS]", kind: "address", hidden: false });
          }
        }
      }
      if (this.#shortUnits.length && placeAnchored) {
        for (const unit of this.#shortUnits) {
          for (const m of line.matchAll(new RegExp(`${unitContext(false)}${escape(unit)}(?![\\p{L}\\p{N}])`, "gu"))) {
            const [start, end] = originalRange(folded, at + m.index, at + m.index + m[0].length);
            const original = text.slice(start, end);
            const key = valueKey("address", original);
            candidates.push({ start, end, key, kind: "address", source: "sheet", rank: 1, create: () => this.#numberedSlot(key, "address", original) });
          }
        }
      }
      const value = line.trim().replace(/^(?:#|apt\.?|unit)[ \t]*/u, "");
      if (this.#unitValues.includes(value.replace(/[ .-]/gu, "")) && (anchored(lines[k - 1]) || anchored(lines[k + 1]))) {
        const offset = at + line.indexOf(value);
        const [start, end] = originalRange(folded, offset, offset + value.length);
        const original = text.slice(start, end);
        const key = valueKey("address", original);
        candidates.push({ start, end, key, kind: "address", source: "sheet", rank: 1, create: () => this.#numberedSlot(key, "address", original) });
      }
      at += line.length + 1;
    });
  }

  /** A capitalized word that is the start of a long sheet given name ("Vale" for Valeria): possible. */
  #nicknameCandidates(text: string, folded: Folded, possible: Possible[]): void {
    const prefixes = new Map<string, Person>();
    const endings = new Map<string, Person>();
    for (const person of this.#people) {
      for (const { word, role } of person.longWords) {
        if (role !== "given" || word.length < 6) continue;
        for (let n = 3; n <= word.length - 2; n++) if (!person.roles.has(word.slice(0, n))) prefixes.set(word.slice(0, n), person);
        // The end of a long given name ("Lina" for Carolina; four letters: five or more are hidden by the sound pass).
        if (word.length >= 7 && !person.roles.has(word.slice(-4))) endings.set(word.slice(-4), person);
      }
    }
    if (prefixes.size === 0) return;
    for (const m of folded.text.matchAll(/\p{L}+/gu)) {
      // Or the start with a pet ending: "Macky", "Mackie" for Mackenson (review round 12, M9).
      // A doubled consonant before it too ("Roddy", "Tammy", "Carrie"), and a Spanish "-o" ("Santo"; review round 14, M6).
      // And a Spanish diminutive of the start ("Carito", "Rodito").
      const stem = m[0].replace(/(?:y|ie|i|o)$/u, "");
      const small = m[0].replace(/(?:cit[oa]|it[oa]|in)$/u, "");
      const person =
        prefixes.get(m[0]) ??
        (m[0].length >= 4 ? (prefixes.get(stem) ?? prefixes.get(stem.replace(/([^aeiou])\1$/u, "$1")) ?? (small !== m[0] ? prefixes.get(small) : undefined)) : undefined) ??
        (m[0].length >= 4 ? endings.get(m[0]) : undefined);
      if (!person) continue;
      const [start, end] = originalRange(folded, m.index, m.index + m[0].length);
      if (!/^\p{Lu}/u.test(text.slice(start, end))) continue;
      possible.push({ text: text.slice(start, end), start, end, reason: "possible-nickname", placeholder: personPlaceholder(person.group, person.index, "first"), kind: person.group, hidden: false });
    }
  }

  #dateCandidates(text: string, folded: Folded, candidates: Candidate[], possible: Possible[]): void {
    const dob = this.#dob;
    if (dob) {
      // The date of birth as a day of the year: "the 74th day of 2020", "2020-074", "día 74 de 2020".
      const doy = Math.round((Date.UTC(dob.year, dob.month - 1, dob.day!) - Date.UTC(dob.year, 0, 0)) / 86_400_000);
      const day = `0{0,2}${doy}(?:st|nd|rd|th|o)?`;
      const dayOfYear = new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${day}[ \\t]+day[ \\t]+of[ \\t]+(?:the[ \\t]+year[ \\t]+)?${dob.year}|${dob.year}[-/. ]?0{0,2}${doy}|dia[ \\t]+${day}[ \\t]+(?:del?[ \\t]+)?(?:ano[ \\t]+)?${dob.year})(?![\\p{N}])`,
        "gu",
      );
      for (const m of folded.text.matchAll(dayOfYear)) {
        const [start, end] = originalRange(folded, m.index, m.index + m[0].length);
        const original = text.slice(start, end);
        candidates.push(this.#dobCandidate(start, end, "full", original, 0));
      }
      // The month and day after a birthday word, with a space or a bar between them: "Bday 3 14", "cumple 14 3", "DOB | 3 | 14".
      const birthdayPair = /(?<![\p{L}])(?:dob|d\.o\.b\.?|b-?day|birthday|birthdate|born|b\.|cumple\p{L}*|nacid[oa]|nacimiento|f\.?\s?nac\.?)(?![\p{L}])[^.;!?\n\d]{0,25}?(?<!\d)(\d{1,2})(?:[ \t]+|[ \t]*\|[ \t]*)(\d{1,2})(?!\d)(?![ \t]*[|/.\-,]?[ \t]*\d)/dgu;
      for (const m of folded.text.matchAll(birthdayPair)) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        if (!((a === dob.month && b === dob.day) || (b === dob.month && a === dob.day)) || !m.indices) continue;
        const [start, end] = originalRange(folded, m.indices[1][0], m.indices[2][1]);
        const original = text.slice(start, end);
        candidates.push(this.#dobCandidate(start, end, "month-day", original, 0));
      }
    }
    const yearAgo = new Date(this.#today);
    yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
    const cutoff = ymdKey({ year: yearAgo.getUTCFullYear(), month: yearAgo.getUTCMonth() + 1, day: yearAgo.getUTCDate() });
    for (const date of findDates(folded, this.#today, text)) {
      const [start, end] = originalRange(folded, date.start, date.end);
      const original = text.slice(start, end);
      const isBirthDate =
        dob !== null &&
        date.readings.some((r) =>
          date.precision === "full"
            ? r.year === dob.year && r.month === dob.month && r.day === dob.day
            : date.precision === "month-year"
              ? r.year === dob.year && r.month === dob.month
              : r.month === dob.month && r.day === dob.day,
        );
      // Six or eight bare digits, or "3/14": only when they are the date of birth. Numbers apart only by spaces: also after a date label.
      if ((date.compact || date.pair) && !isBirthDate) continue;
      // A month and day in numbers ("3/14") equal to the birthday: only after a birthday word in the same clause. Alone it is as often a
      // trial ratio ("8/10, 9/10"): left as written, and listed for review unless it reads as a ratio.
      // The month and year of birth in numbers ("12/2012") only after a birth word or label: alone it is as often an edition or a session month.
      if (isBirthDate && date.precision === "month-year" && /^\d/u.test(original) && !birthdayBefore(text, start) && !/(?<![\p{L}])born(?:[ \t]+in)?[ \t]*:?[ \t]*$/iu.test(text.slice(Math.max(0, start - 12), start)) && !shortInContext(text, start, end, { dateLike: false }, null)) {
        possible.push({ text: original, start, end, reason: "possible-sheet-value", placeholder: "[DOB MONTH AND YEAR]", kind: "dob", hidden: false });
        continue;
      }
      // A ratio stays a ratio, birthday word or not: "Bday week data: 8/10, 3/14, 9/10", "On his birthday he scored 8/10".
      if (date.pair && (ratioContext(text, start, end) || !birthdayBefore(text, start))) {
        // Listed for review unless it is only a ratio; a ratio after a birthday word is listed too, never passed silently.
        if (!ratioContext(text, start, end) || birthdayBefore(text, start)) possible.push({ text: original, start, end, reason: "possible-sheet-value", placeholder: "[DOB MONTH AND DAY]", kind: "dob", hidden: false });
        continue;
      }
      if (date.loose && !isBirthDate && !date.labelled) continue;
      // Three numbers apart only by spaces or bars that read as the date of birth: in a label's context only ("DOB 03 14 2020"), never in a
      // score row ("Raw scores | 21 | 7 | 19 | 3 | 14 | 20"), where it is listed for review.
      if (date.loose && isBirthDate && !date.roman && (!/\d{4}/u.test(original) || numbersListContext(text, start, end, original, dob)) && !shortInContext(text, start, end, { dateLike: false }, this.#clientNames)) {
        possible.push({ text: original, start, end, reason: "possible-sheet-value", placeholder: "[DOB]", kind: "dob", hidden: false });
        continue;
      }
      // Labelled fields: only the values are hidden, the labels stay ("Birth month: [DOB MONTH]; birth day: [DOB DAY]; birth year: 2020").
      if (date.fields) {
        // Another date in labelled fields follows the rule for every date: hidden on the birthday or when older than 12 months.
        const r = date.readings[0];
        if (!isBirthDate && !((dob !== null && r.month === dob.month && r.day === dob.day) || this.#dates === "all" || ymdKey(r) < cutoff)) continue;
        const parts: Array<[[number, number], BirthDateForm]> = [[date.fields.month, "month"], [date.fields.day, "day"]];
        for (const [[a, b], form] of parts) {
          const [s, e] = originalRange(folded, a, b);
          const written = text.slice(s, e);
          if (isBirthDate) candidates.push(this.#dobCandidate(s, e, form, written, 0));
          else {
            const key = `date:${ymdKey(date.readings[0])}:${form}:${written}`;
            candidates.push({ start: s, end: e, key, kind: "date", source: "pattern", rank: 2, create: () => this.#numberedSlot(key, "date", written) });
          }
        }
        continue;
      }
      // "CA = 6-08-08" after an age label is an age (its days are dropped), not a date, unless it is the date of birth.
      if (!isBirthDate && AGE_BEFORE.test(text.slice(Math.max(0, start - 40), start))) continue;
      if (isBirthDate) {
        candidates.push(this.#dobCandidate(start, end, date.precision, original, 0));
        continue;
      }
      if (date.precision !== "full") continue;
      // A birthday in another year ("he turned 6 on 03/14/2026") gives the date of birth away: always hidden.
      // In this year or a later one, a numeric date is a session date read month first ("10/02/2026" is October 2), unless its day is over 12.
      const thisYear = this.#today.getUTCFullYear();
      const readings = date.readings.length > 1 && date.readings[0].year >= thisYear ? [date.readings[0]] : date.readings;
      const anniversary = dob !== null && readings.some((r) => r.month === dob.month && r.day === dob.day);
      const hide = anniversary || this.#dates === "all" || date.readings.some((r) => ymdKey(r) < cutoff);
      if (!hide) continue;
      // Each written form of a date has its own placeholder, restored as written ("Jan 5 '24" and "5 Jan 24" are two).
      const key = `date:${ymdKey(date.readings[0])}:${original}`;
      candidates.push({ start, end, key, kind: "date", source: "pattern", rank: 2, create: () => this.#numberedSlot(key, "date", original) });
    }
  }

  #patternCandidate(text: string, match: PatternMatch): Candidate {
    const original = text.slice(match.start, match.end);
    // Every kind by its written form, unlisted names too: "Dorvil", "DORVIL" and "Dorvil-Jean", "Dorvil Jean" each restore as
    // written (review round 19, T1).
    const key = valueKey(match.kind, original);
    return {
      start: match.start,
      end: match.end,
      key,
      kind: match.kind,
      source: this.#sheetKeys.has(key) ? "sheet" : "pattern",
      rank: 2,
      create: () => {
        if (!this.#slots.has(key)) this.#numberedSlot(key, match.kind, original);
      },
    };
  }
}

/**
 * Picks the spans to replace: longest first, the sheet before patterns at equal length,
 * never overlapping. The part of a shorter span left outside the longer ones is kept as
 * a span of its own, so a phone number half inside an address is still hidden whole.
 * Linear apart from the sort: overlaps are found by binary search.
 */
function resolve(text: string, candidates: Candidate[]): Spans<Candidate> {
  // Names found only after a label ("Examinee:") come last: the sheet's own reading of a name wins.
  const tier = (c: Candidate) => (c.kind === "unlisted-name" && !c.key.startsWith("shared:") ? 1 : 0);
  const ordered = [...candidates].sort((a, b) => tier(a) - tier(b) || b.end - b.start - (a.end - a.start) || a.rank - b.rank || a.start - b.start);
  const accepted = new Spans<Candidate>(text.length);
  for (const candidate of ordered) {
    if (candidate.end <= candidate.start) continue;
    const overlaps = accepted.overlapping(candidate.start, candidate.end);
    if (overlaps.length === 0) {
      accepted.add(candidate);
      continue;
    }
    // A losing date is dropped, never cut into new dates ("2020. 03 14" against "3 14 2020"): what it covered is someone else's.
    if (candidate.drop || candidate.kind === "date" || candidate.kind === "dob") continue;
    // Keep only the uncovered pieces that still hold a letter or a digit.
    let pieces: Array<[number, number]> = [[candidate.start, candidate.end]];
    for (const s of overlaps) {
      pieces = pieces.flatMap(([a, b]) => [
        [a, Math.min(b, s.start)],
        [Math.max(a, s.end), b],
      ]).filter(([a, b]) => b > a) as Array<[number, number]>;
    }
    for (const [a, b] of pieces) {
      const piece = text.slice(a, b);
      const lead = piece.length - piece.replace(/^[^\p{L}\p{N}]+/u, "").length;
      const trail = piece.length - piece.replace(/[^\p{L}\p{N}]+$/u, "").length;
      // A leftover that is only a particle ("de" of "Lucía Ficticio de Gómez") is not a name.
      if (a + lead < b - trail && !/^(?:de|del|la|las|los|y|e|da|di|do|du|van|von|le)$/iu.test(text.slice(a + lead, b - trail))) {
        accepted.add({ ...candidate, start: a + lead, end: b - trail, piece: true });
      }
    }
  }
  return accepted;
}

/**
 * Overlapping readings of dates, the date of birth included, are settled left to right: the
 * reading that starts first wins (at the same start, the longer one; one that holds the
 * other whole wins over it), and the others are dropped, never cut into pieces. So
 * "03 14 2020 | 03 14 2020" is two dates of birth, never "03 14 [DOB] 2020" through the
 * year-first reading "2020 | 03 14" that straddles them.
 */
function pickDates(candidates: Candidate[]): Candidate[] {
  const dates = candidates.filter((c) => c.kind === "dob" || c.kind === "date").sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || a.rank - b.rank);
  const lost = new Set<Candidate>();
  let last: Candidate | null = null;
  for (const c of dates) {
    if (last === null || c.start >= last.end) {
      last = c;
      continue;
    }
    if (c.start <= last.start && c.end >= last.end && c.end - c.start > last.end - last.start) {
      lost.add(last);
      last = c;
    } else lost.add(c);
  }
  return lost.size ? candidates.filter((c) => !lost.has(c)) : candidates;
}

/** De-identifies one text. For several texts of one request, use one Deidentifier. */
export function deidentify(text: string, sheet: ClientSheet, options?: DeidentifyOptions): DeidentifyResult {
  return new Deidentifier(sheet, options).deidentify(text);
}
