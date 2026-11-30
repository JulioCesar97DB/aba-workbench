/*
 * Finds dates in any usual written form, on folded text (lowercase, no accents), by
 * reading a stream of tokens (numbers, words, separators) rather than matching a list
 * of formats:
 *   numbers: 03/14/2020, 3-14-20, 03 . 14 . 2020, 03/14/ 2020, 3/14/'20, 2020/03/14, 14-III-2020;
 *   a month name or abbreviation (English or Spanish), with a day as a number, an
 *   ordinal or a word, before or after it, "the", "of" or "de" between, and a year of
 *   four digits or "'20": March 14, 2020; March the 14th, 2020; Mar-14-2020; 14Mar2020;
 *   14th of March, 2020; 5 Jan 24; Jan 5 '24; el catorce de marzo de 2020;
 *   a month with its year (March 2020, marzo de 2020, 03/2020);
 *   a month with its day (March 14, 14th March, 14 de marzo), and a bare 3/14 or 14/3
 *   (`pair`), which only matter when they are the date of birth;
 *   six or eight digits (031420, 03142020) (`compact`), which only matter when they are
 *   the date of birth.
 * Linear: each token is looked at a bounded number of times, and overlaps are resolved
 * with a sorted structure.
 */
import type { Folded } from "./fold.ts";
import { Spans } from "./spans.ts";

export interface YMD {
  year: number;
  month: number;
  day?: number;
}

export interface DateMatch {
  start: number;
  end: number;
  /** What the date can mean: two readings when 04/05/2020 could be April 5 or May 4 (US first). */
  readings: YMD[];
  /** "full" has a day, a month and a year. */
  precision: "full" | "month-year" | "month-day";
  /** Six or eight digits with no separator: only a date when it is the date of birth. */
  compact?: boolean;
  /** Two numbers ("3/14"): only a date when it is the date of birth. */
  pair?: boolean;
  /** Three numbers apart only by spaces or table bars ("03 14 2020", "03 | 14 | 2020"): a date only when it is the date of birth or a date label stands just before it. */
  loose?: boolean;
  /** A date label ("DOB", "date of birth", "fecha", "born") stands just before it. */
  labelled?: boolean;
  /** A Roman month between the day and the year ("27 VIII 20"): no score row reads so, so the birth date is hidden even with two digits. */
  roman?: boolean;
  /** Labelled fields ("Month: 03 Day: 14 Year: 2020"): where each value is, so only the values are hidden, never the labels. */
  fields?: { month: [number, number]; day: [number, number]; year: [number, number] };
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  ene: 1, abr: 4, ago: 8, dic: 12, set: 9,
  // French, Haitian Creole and Portuguese, folded (review round 11, M2).
  janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12,
  janv: 1, fevr: 2, fev: 2, avr: 4, juil: 7,
  janvye: 1, fevriye: 2, mas: 3, me: 5, jen: 6, jiye: 7, out: 8, dawou: 8, daou: 8, dawout: 8, septanm: 9, oktob: 10, novanm: 11, desanm: 12,
  janeiro: 1, fevereiro: 2, marco: 3, maio: 5, junho: 6, julho: 7, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};
/** Month names that are also everyday words ("me", "out", "mai", "mars", "Marco", "Avril"): a month only with a day and a year, or after a birth word. */
const AMBIGUOUS_MONTHS = new Set(["me", "out", "mas", "jen", "mai", "mars", "marco", "avril", "set"]);
/** Month words that are everyday words in lowercase ("Scores of 8 may indicate", "two weeks ago 8", "jun 8 items"): written so, ambiguous (review round 12, S2). */
const LOWERCASE_AMBIGUOUS_MONTHS = new Set(["may", "ago", "sep", "march", "jun", "jan", "ene", "abr", "mar"]);
/** Month words read only after a birth word: the Portuguese "set" is the English "set" ("target set 8", "Set 8, 2020 edition"). */
const BIRTH_ONLY_MONTHS = new Set(["set"]);
/** A count noun right after a day-sized number: "Jan 8 trials", "jun 8 items" are counts, not dates. */
const COUNT_NOUN = /^(?:trials?|items?|times?|steps?|cards?|goals?|tantrums?|targets?|sessions?|minutes?|mins?|points?|responses?|probes?|ensayos?|veces|pasos|metas|sesiones|minutos|fwa)$/u;
/** Birth words in French, Haitian Creole and Portuguese, folded, besides the English and Spanish ones. */
const BIRTH_WORDS = new Set(["turns", "turn", "turned", "cumple", "bday", "dob", "born", "birth", "birthdate", "birthday", "nacimiento", "nacio", "nacido", "nacida", "ne", "nee", "naissance", "anniversaire", "fet", "nesans", "anivese", "nascido", "nascida", "nascimento", "aniversario", "cumpleanos"]);
const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };
/** Words that announce a date: three numbers apart only by spaces after one of these are read as a date. */
const DATE_LABELS = new Set(["dob", "date", "born", "birth", "birthdate", "birthday", "fecha", "nacimiento", "nacio", "fdn", "evaluated", "diagnosed", "seen", "on", "el", "le", "dat", "data", "naissance", "nesans", "nascimento", "fet", "ne", "nee"]);
const ORDINAL_SUFFIXES = new Set(["st", "nd", "rd", "th", "o", "a", "ro", "er", "do", "to", "vo", "no"]);

/** Day numbers written as words, English and Spanish, cardinal and ordinal, folded. */
const DAY_WORDS = new Map<string, number>();
{
  const units = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  const unitOrdinals = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth"];
  const teens = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const teenOrdinals = ["tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth"];
  for (let n = 1; n <= 9; n++) {
    DAY_WORDS.set(units[n], n);
    DAY_WORDS.set(unitOrdinals[n], n);
  }
  teens.forEach((w, i) => DAY_WORDS.set(w, 10 + i));
  teenOrdinals.forEach((w, i) => DAY_WORDS.set(w, 10 + i));
  DAY_WORDS.set("twenty", 20).set("twentieth", 20).set("thirty", 30).set("thirtieth", 30);
  for (let n = 1; n <= 9; n++) {
    DAY_WORDS.set(`twenty ${units[n]}`, 20 + n).set(`twenty ${unitOrdinals[n]}`, 20 + n);
  }
  DAY_WORDS.set("thirty one", 31).set("thirty first", 31);
  const es = ["", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciseis", "diecisiete", "dieciocho", "diecinueve", "veinte"];
  es.forEach((w, n) => n > 0 && DAY_WORDS.set(w, n));
  DAY_WORDS.set("veintiun", 21).set("primero", 1).set("primer", 1).set("un", 1).set("treinta", 30).set("treinta y uno", 31).set("treintaiuno", 31);
  ["segundo", "tercero", "cuarto", "quinto", "sexto", "septimo", "octavo", "noveno", "decimo"].forEach((w, i) => DAY_WORDS.set(w, 2 + i));
  DAY_WORDS.set("tercer", 3);
  ["veintiuno", "veintidos", "veintitres", "veinticuatro", "veinticinco", "veintiseis", "veintisiete", "veintiocho", "veintinueve"].forEach((w, i) => DAY_WORDS.set(w, 21 + i));
  // French (review round 11, M2): "vingt-trois" is read "vingt trois".
  const fr = ["", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix sept", "dix huit", "dix neuf", "vingt"];
  fr.forEach((w, n) => n > 0 && !DAY_WORDS.has(w) && DAY_WORDS.set(w, n));
  DAY_WORDS.set("premier", 1).set("vingt et un", 21).set("trente", 30).set("trente et un", 31);
  for (let n = 2; n <= 9; n++) DAY_WORDS.set(`vingt ${fr[n]}`, 20 + n);
  // Haitian Creole, the words that are no everyday Spanish or English word ("de", "en", "sis", "set" stay out), with their
  // ordinals in -yèm ("onzyèm"), and Portuguese (review round 13, M5).
  const ht: Array<[string, number]> = [["youn", 1], ["premye", 1], ["twa", 3], ["senk", 5], ["uit", 8], ["wit", 8], ["nef", 9], ["onz", 11], ["douz", 12], ["trez", 13], ["katoz", 14], ["kenz", 15], ["sez", 16], ["diset", 17], ["dizwit", 18], ["diznef", 19], ["venteyen", 21], ["vennde", 22], ["venntwa", 23], ["vennkat", 24], ["vennsenk", 25], ["vennsis", 26], ["vennset", 27], ["vennwit", 28], ["ventwit", 28], ["vennnef", 29], ["trant", 30], ["tranteyen", 31]];
  // And the short ones that are no English or Spanish day word next to a month: "sèt septanm 2020" (review round 16, M11).
  for (const [w, d] of [["kat", 4], ["sis", 6], ["set", 7], ["dis", 10], ["ven", 20]] as Array<[string, number]>) ht.push([w, d]);
  // The "vent-" spellings of 21 to 29 too ("ventset", "ventde"; review round 14, M2).
  for (const [w, d] of [["ventyen", 21], ["ventde", 22], ["ventwa", 23], ["ventkat", 24], ["ventsenk", 25], ["ventsis", 26], ["ventset", 27], ["vennset", 27], ["ventnef", 29]] as Array<[string, number]>) ht.push([w, d]);
  for (const [w, d] of ht) DAY_WORDS.set(w, d).set(`${w}yem`, d);
  for (const [w, d] of [["dezyem", 2], ["twazyem", 3], ["katyem", 4], ["sizyem", 6], ["setyem", 7], ["dizyem", 10], ["venyem", 20]] as Array<[string, number]>) DAY_WORDS.set(w, d);
  const pt: Array<[string, number]> = [["primeiro", 1], ["dois", 2], ["quatro", 4], ["sete", 7], ["oito", 8], ["nove", 9], ["dez", 10], ["doze", 12], ["catorze", 14], ["quatorze", 14], ["dezesseis", 16], ["dezessete", 17], ["dezoito", 18], ["dezenove", 19], ["vinte", 20], ["trinta", 30], ["trinta e um", 31]];
  for (const [w, d] of pt) if (!DAY_WORDS.has(w)) DAY_WORDS.set(w, d);
  ["um", "dois", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove"].forEach((w, k) => DAY_WORDS.set(`vinte e ${w}`, 21 + k));
  ["uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"].forEach((w, i) => DAY_WORDS.set(`veinte y ${w}`, 21 + i));
}

type Kind = "num" | "word" | "apos" | "sep" | "other";
interface Token {
  kind: Kind;
  text: string;
  start: number;
  end: number;
  /** Whitespace stands right before this token. */
  gap: boolean;
}

/** Full month names and day words: a word broken into two of these pieces is rejoined. */
const JOINABLE = new Set([...Object.keys(MONTHS).filter((m) => m.length > 4), ...[...DAY_WORDS.keys()].filter((w) => !w.includes(" "))]);

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let gap = false;
  for (const m of text.matchAll(/(\d+)|(\p{L}+)|(')|([/\-.,|])|(\s+)|([^])/gu)) {
    if (m[5]) {
      gap = true;
      continue;
    }
    const kind: Kind = m[1] ? "num" : m[2] ? "word" : m[3] ? "apos" : m[4] ? "sep" : "other";
    tokens.push({ kind, text: m[0], start: m.index, end: m.index + m[0].length, gap });
    gap = false;
  }
  // A month or day word hyphenated or split by a space or a line ("Mar-ch", "Mar-⏎ch", "Septem ber", "four teenth"): one word again.
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i];
    if (a.kind === "word") {
      const hyphen = tokens[i + 1]?.kind === "sep" && tokens[i + 1].text === "-" && !tokens[i + 1].gap;
      const b = tokens[hyphen ? i + 2 : i + 1];
      if (b && b.kind === "word" && (hyphen || b.gap) && JOINABLE.has(a.text + b.text) && !JOINABLE.has(b.text) && !(b.text in MONTHS)) {
        out.push({ kind: "word", text: a.text + b.text, start: a.start, end: b.end, gap: a.gap });
        i += hyphen ? 2 : 1;
        continue;
      }
    }
    out.push(a);
  }
  return out;
}

function valid({ year, month, day }: YMD): boolean {
  if (month < 1 || month > 12 || year < 1900 || year > 2200) return false;
  if (day === undefined) return true;
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function fullYear(text: string, thisYear: number): number {
  if (text.length === 4) return Number(text);
  const yy = Number(text);
  return 2000 + yy <= thisYear + 1 ? 2000 + yy : 1900 + yy;
}

/** A word label of a date's part, then its value: "month: 03", "birth year 2019", "dia 23", "month of birth | 08", "birth_day":23. */
const FIELD_WORD = /(?<![\p{L}\p{N}])(month|mes|day|dia|year|ano)(?:[ \t]+(?:of[ \t]+birth|de[ \t]+nacimiento))?["']?[ \t]*[:=|-]?[ \t]*["']?[ \t]*(\d{1,4}|\p{L}{3,})(?![\p{L}\p{N}])/dgu;
/** A short JSON key of a date's part, in quotes: "m":"08", "dd":23, "yyyy":"2019". */
const FIELD_KEY = /"(m|mm|d|dd|y|yy|yyyy)"[ \t]*:[ \t]*"?(\d{1,4})(?![\p{N}])/dgu;
const FIELD_PART: Record<string, "month" | "day" | "year"> = { month: "month", mes: "month", m: "month", mm: "month", day: "day", dia: "day", d: "day", dd: "day", year: "year", ano: "year", y: "year", yy: "year", yyyy: "year" };

interface Field {
  part: "month" | "day" | "year";
  value: string;
  start: number;
  end: number;
  /** Where the label starts, to measure the gap to the field before. */
  from: number;
}

/**
 * The month, day and year of one date written as labelled fields: at most 60 characters between two fields and no blank line,
 * each part once. A value of the wrong shape (a year of one digit, a day of three) is no field.
 */
function labelledFields(text: string): Array<Record<"month" | "day" | "year", Field>> {
  const all: Field[] = [];
  for (const regex of [FIELD_WORD, FIELD_KEY]) {
    for (const m of text.matchAll(regex)) {
      const part = FIELD_PART[m[1]];
      const value = m[2];
      const [start, end] = m.indices![2];
      const numeric = /^\d+$/u.test(value);
      if (part === "day" && !(numeric && value.length <= 2)) continue;
      if (part === "year" && !(numeric && (value.length === 4 || value.length === 2))) continue;
      if (part === "month" && numeric ? value.length > 2 : part === "month" && !(value in MONTHS)) continue;
      all.push({ part, value, start, end, from: m.index });
    }
  }
  all.sort((a, b) => a.from - b.from);
  const out: Array<Record<"month" | "day" | "year", Field>> = [];
  let group: Field[] = [];
  const flush = () => {
    const parts = Object.fromEntries(group.map((f) => [f.part, f])) as Record<"month" | "day" | "year", Field>;
    if (group.length === 3 && parts.month && parts.day && parts.year) out.push(parts);
  };
  for (const field of all) {
    const last = group.at(-1);
    const near = last && field.from - last.end <= 60 && !/\n[ \t]*\n/u.test(text.slice(last.end, field.from));
    if (!near || group.some((f) => f.part === field.part)) {
      flush();
      group = near ? group.filter((f) => f.part !== field.part).slice(-1) : [];
      if (near && group.length && group[0].from > field.from) group = [];
    }
    group.push(field);
    if (group.length === 3) {
      flush();
      group = [];
    }
  }
  flush();
  return out;
}

/** A month as its ordinal, before "month" or "mes": "the eleventh month", "el undécimo mes". */
const ORDINAL_MONTHS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
  primer: 1, primero: 1, segundo: 2, tercer: 3, tercero: 3, cuarto: 4, quinto: 5, sexto: 6, septimo: 7, octavo: 8, noveno: 9, decimo: 10, undecimo: 11, duodecimo: 12,
};

/** Years 2000 to 2039 in words, Spanish, English and French, folded, words joined by one space (review round 11, M8). */
const YEAR_WORDS = new Map<string, number>();
{
  const es = ["", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciseis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidos", "veintitres", "veinticuatro", "veinticinco", "veintiseis", "veintisiete", "veintiocho", "veintinueve", "treinta"];
  const en = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
  const fr = ["", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix sept", "dix huit", "dix neuf", "vingt"];
  const esN = (n: number) => (n <= 30 ? es[n] : `treinta y ${es[n - 30]}`);
  const enN = (n: number) => (n <= 20 ? en[n] : `${n < 30 ? "twenty" : "thirty"} ${en[n % 10]}`.trim());
  const frN = (n: number) => (n <= 20 ? fr[n] : n === 21 ? "vingt et un" : n === 31 ? "trente et un" : `${n < 30 ? "vingt" : "trente"} ${fr[n % 10]}`.trim());
  for (let n = 0; n <= 39; n++) {
    const year = 2000 + n;
    YEAR_WORDS.set(n ? `dos mil ${esN(n)}` : "dos mil", year);
    YEAR_WORDS.set(n ? `two thousand ${enN(n)}` : "two thousand", year);
    if (n) YEAR_WORDS.set(`two thousand and ${enN(n)}`, year);
    if (n >= 10) YEAR_WORDS.set(`twenty ${enN(n)}`, year);
    YEAR_WORDS.set(n ? `deux mille ${frN(n)}` : "deux mille", year);
  }
}

/** Every month word (English, Spanish, French, Kreyòl, Portuguese, folded) for a month number. */
export function monthWords(month: number): string[] {
  return Object.entries(MONTHS)
    .filter(([, m]) => m === month)
    .map(([word]) => word);
}

export function findDates(folded: Folded, today: Date, original?: string): DateMatch[] {
  const thisYear = today.getUTCFullYear();
  const t = tokenize(folded.text);
  const n = t.length;
  const found: DateMatch[] = [];
  const is = (i: number, kind: Kind, text?: string) => i >= 0 && i < n && t[i].kind === kind && (text === undefined || t[i].text === text);
  const sepChar = (i: number) => (is(i, "sep") ? t[i].text : "");
  const push = (startToken: number, endToken: number, readings: YMD[], precision: DateMatch["precision"], extra: Partial<DateMatch> = {}) => {
    const ok = readings.filter(valid);
    const unique = ok.filter((r, k) => ok.findIndex((o) => o.year === r.year && o.month === r.month && o.day === r.day) === k);
    if (unique.length) found.push({ start: t[startToken].start, end: t[endToken].end, readings: unique, precision, ...extra });
  };
  /** A month at token i: its number and the index of its last token (an abbreviation may take a period). */
  const monthAt = (i: number): { month: number; last: number } | null => {
    // "the eleventh month", "el undécimo mes" (review round 10, M16).
    if (is(i, "word") && t[i].text in ORDINAL_MONTHS) {
      if (is(i + 1, "word") && (t[i + 1].text === "month" || t[i + 1].text === "mes")) return { month: ORDINAL_MONTHS[t[i].text], last: i + 1 };
    }
    if (!is(i, "word") || !(t[i].text in MONTHS)) return null;
    if ((AMBIGUOUS_MONTHS.has(t[i].text) || (LOWERCASE_AMBIGUOUS_MONTHS.has(t[i].text) && lowercaseAt(i))) && !ambiguousOk(i)) return null;
    const abbreviation = t[i].text.length <= 4 && !["june", "july", "mayo"].includes(t[i].text);
    const last = abbreviation && is(i + 1, "sep", ".") && !t[i + 1].gap ? i + 1 : i;
    return { month: MONTHS[t[i].text], last };
  };
  /** A day starting at token i: "14", "14th", "14 th", "fourteenth", "twenty-first", "catorce", "treinta y uno". */
  const dayAt = (i: number): { day: number; last: number } | null => {
    if (is(i, "num") && t[i].text.length <= 2) {
      const day = Number(t[i].text);
      if (day < 1 || day > 31) return null;
      const suffix = is(i + 1, "word") && ORDINAL_SUFFIXES.has(t[i + 1].text) && !t[i + 1].gap;
      // "1.º", "1.ª" (folded "1.o", "1.a") and a period after the ordinal: "1ro.", "4o." (review round 10, M7).
      const dotted = !suffix && is(i + 1, "sep", ".") && !t[i + 1].gap && is(i + 2, "word") && ["o", "a", "er"].includes(t[i + 2].text) && !t[i + 2].gap;
      let last = suffix ? i + 1 : dotted ? i + 2 : i;
      if (last > i && is(last + 1, "sep", ".") && !t[last + 1].gap) last++;
      return { day, last };
    }
    if (!is(i, "word")) return null;
    for (let length = 3; length >= 1; length--) {
      const words: string[] = [];
      let j = i;
      for (; j < n && words.length < length; j++) {
        if (t[j].kind === "word") words.push(t[j].text);
        else if (!(t[j].kind === "sep" && t[j].text === "-")) break;
      }
      if (words.length !== length) continue;
      const day = DAY_WORDS.get(words.join(" "));
      if (day !== undefined) return { day, last: j - 1 };
    }
    return null;
  };
  /** A day ending at token i (for "14th of March"): walks back over a suffix or day words. */
  const dayEndingAt = (i: number): { day: number; first: number } | null => {
    for (let first = Math.max(0, i - 4); first <= i; first++) {
      const d = dayAt(first);
      if (d && d.last === i) return { day: d.day, first };
    }
    return null;
  };
  /** A year at token i: four digits, or "'20". `short` also takes two digits. */
  const yearAt = (i: number, short: boolean): { year: number; last: number } | null => {
    if (is(i, "apos") && is(i + 1, "num") && t[i + 1].text.length === 2 && !t[i + 1].gap) return { year: fullYear(t[i + 1].text, thisYear), last: i + 1 };
    if (is(i, "num") && t[i].text.length === 4) return { year: Number(t[i].text), last: i };
    if (short && is(i, "num") && t[i].text.length === 2) return { year: fullYear(t[i].text, thisYear), last: i };
    // In words: "dos mil diecinueve", "two thousand nineteen", "deux mille dix-neuf" (the longest phrase).
    if (is(i, "word")) {
      const words: string[] = [];
      let found: { year: number; last: number } | null = null;
      for (let j = i; j < n && words.length < 6; j++) {
        if (t[j].kind === "word") words.push(t[j].text);
        else if (t[j].kind === "sep" && t[j].text === "-") continue;
        else break;
        const year = YEAR_WORDS.get(words.join(" "));
        if (year !== undefined) found = { year, last: j };
      }
      return found;
    }
    return null;
  };
  /** Skips separators and the little words that can stand between parts of a date. */
  const skip = (i: number, words: string[]): number => {
    while (i < n && ((t[i].kind === "sep" && t[i].text !== ".") || (t[i].kind === "word" && words.includes(t[i].text)))) i++;
    return i;
  };
  /** Not part of a longer run of numbers ("1-305-555-0142", "1.2.3.4"). */
  const freeBefore = (i: number) => !(is(i - 1, "sep") && !t[i].gap && is(i - 2, "num") && !t[i - 1].gap);
  const freeAfter = (i: number) => !(is(i + 1, "sep") && !t[i + 1].gap && (is(i + 2, "num") || is(i + 2, "apos")) && !t[i + 2].gap);

  /** An everyday word read as a month ("me", "out", "mai"): with a day before or after it and a year, or a birth word before it. */
  // The year right after the month or the day: past a comma and the little words "de", "del", "an", "of", "em", "do" only
  // ("A los 8 me dijo en 2019" has no year right after "me": not a date; review round 12, S1).
  const yearRightAfter = (k: number): boolean => {
    let j = k;
    while (j < n && ((t[j].kind === "sep" && [",", ".", "-", "/"].includes(t[j].text.trim())) || (t[j].kind === "word" && ["de", "del", "an", "of", "em", "do"].includes(t[j].text)))) j++;
    return is(j, "num") && t[j].text.length === 4;
  };
  const ambiguousOk = (i: number): boolean => {
    for (let k = i - 1; k >= Math.max(0, i - 8); k--) if (t[k].kind === "word" && BIRTH_WORDS.has(t[k].text)) return true;
    if (BIRTH_ONLY_MONTHS.has(t[i].text)) return false;
    const dayBefore =
      (is(i - 1, "num") && t[i - 1].text.length <= 2) ||
      (is(i - 2, "num") && t[i - 2].text.length <= 2 && ((t[i - 1].kind === "word" && ["de", "of"].includes(t[i - 1].text)) || (t[i - 1].kind === "sep" && ["-", "/", "."].includes(t[i - 1].text.trim())))) ||
      (is(i - 1, "word") && ORDINAL_SUFFIXES.has(t[i - 1].text) && is(i - 2, "num")) ||
      // A day in words: "onz mas", "onze de março", "onzyèm jou mas".
      dayEndingAt(i - 1) !== null ||
      (is(i - 1, "word") && ["de", "jou"].includes(t[i - 1].text) && dayEndingAt(i - 2) !== null) ||
      (is(i - 3, "num") && t[i - 2].kind === "word" && ORDINAL_SUFFIXES.has(t[i - 2].text) && t[i - 1].kind === "word" && ["de", "of"].includes(t[i - 1].text));
    // The day after the month, past an abbreviation's period and a "/", "-" or "." between them ("ene. 9, 2021", "ene.09.2021",
    // "ene./09/2021"; review round 19, M1).
    let d = i + 1;
    while (d < n && d <= i + 2 && t[d].kind === "sep" && [".", "/", "-"].includes(t[d].text.trim())) d++;
    const dayAfter = is(d, "num") && t[d].text.length <= 2;
    return (dayBefore && yearRightAfter(i + 1)) || (dayAfter && yearRightAfter(d + 1));
  };
  /** A month word that is also an everyday word when written in lowercase ("may", "ago", "set", "jun"): ambiguous then. */
  const lowercaseAt = (i: number): boolean => original !== undefined && !/\p{Lu}/u.test(original[folded.from[t[i].start]] ?? "");
  /** A date label among the three tokens before token i ("DOB:", "Date of birth |"). */
  const labelledAt = (i: number) => {
    for (let k = i - 1; k >= Math.max(0, i - 4); k--) if (t[k].kind === "word" && DATE_LABELS.has(t[k].text)) return true;
    return false;
  };
  for (let i = 0; i < n; i++) {
    const tok = t[i];
    // Three numbers apart only by spaces or table bars: "03 14 2020", "Date of birth | 03 | 14 | 2020".
    if (tok.kind === "num" && tok.text.length <= 2 && freeBefore(i)) {
      // After token j: a table bar then the next token, or the next token after a space. -1 when neither.
      const after = (j: number) => (is(j + 1, "sep", "|") ? j + 2 : j + 1 < n && t[j + 1].gap && t[j + 1].kind !== "sep" ? j + 1 : -1);
      const b = after(i);
      const c = b === -1 ? -1 : after(b);
      if (b !== -1 && c !== -1 && is(b, "num") && t[b].text.length <= 2 && (is(c, "num") || is(c, "apos"))) {
        const year = yearAt(c, true);
        if (year && freeAfter(year.last) && !(is(year.last + 1, "num") && t[year.last + 1].gap)) {
          push(i, year.last, [{ year: year.year, month: +tok.text, day: +t[b].text }, { year: year.year, month: +t[b].text, day: +tok.text }], "full", { loose: true, labelled: labelledAt(i) });
        }
      }
      // A roman month between spaces: after a date label with any year ("DOB 23 VIII 19"; review round 9, M2), or anywhere with
      // a four-digit year, which makes it a date ("27 VIII 2020"; the pronoun "i" aside; review round 14, M3).
      if (b !== -1 && c !== -1 && is(b, "word") && t[b].text in ROMAN) {
        const labelled = labelledAt(i) || /(?:dob|d\.o\.b\.?|birth\p{L}*|nacimiento|nac\.?)[ \t:|]*$/u.test(folded.text.slice(Math.max(0, tok.start - 25), tok.start));
        const fourDigits = t[b].text.length >= 2 && is(c, "num") && t[c].text.length === 4;
        // With two digits and no label, only when it is the date of birth ("27 VIII 20"; fixed set, 2026-11-30): a loose date.
        const twoDigits = t[b].text.length >= 2 && is(c, "num") && t[c].text.length === 2;
        const year = labelled || fourDigits ? yearAt(c, false) : twoDigits ? yearAt(c, true) : null;
        if (year && freeAfter(year.last)) push(i, year.last, [{ year: year.year, month: ROMAN[t[b].text], day: +tok.text }], "full", { loose: true, labelled: labelled || fourDigits, roman: true });
      }
    }
    // A Roman month first: after a date label, "DOB: V-8-2020", "V/8/2020", "V.8.2020" (review round 12, M7); anywhere, with any
    // of those separators and a four-digit year, the month of two letters or more ("VIII-27-2020", not "Section V-8-2020"; review
    // round 14, M3).
    if (tok.kind === "word" && tok.text in ROMAN && (labelledAt(i) || tok.text.length >= 2) && is(i + 2, "num") && t[i + 2].text.length <= 2 && ["-", "/", "."].includes(sepChar(i + 1)) && sepChar(i + 3) === sepChar(i + 1) && (labelledAt(i) || (is(i + 4, "num") && t[i + 4].text.length === 4))) {
      const year = yearAt(i + 4, true);
      if (year && freeAfter(year.last)) push(i, year.last, [{ year: year.year, month: ROMAN[tok.text], day: +t[i + 2].text }], "full", { labelled: true });
    }
    // A day in words first: "catorce/03/2020".
    if (tok.kind === "word" && DAY_WORDS.has(tok.text) && (sepChar(i + 1) === "/" || sepChar(i + 1) === "-") && is(i + 2, "num") && sepChar(i + 3) === sepChar(i + 1)) {
      const year = yearAt(i + 4, true);
      if (year) push(i, year.last, [{ year: year.year, month: +t[i + 2].text, day: DAY_WORDS.get(tok.text)! }], "full");
    }
    // Numbers: a, sep, b, sep, c (the same separator, spaces allowed around it), or a, sep, b.
    if (tok.kind === "num" && freeBefore(i)) {
      if (tok.text.length === 6 || tok.text.length === 8) {
        const d = tok.text;
        const readings: YMD[] =
          d.length === 6
            ? [{ month: +d.slice(0, 2), day: +d.slice(2, 4), year: fullYear(d.slice(4), thisYear) }, { day: +d.slice(0, 2), month: +d.slice(2, 4), year: fullYear(d.slice(4), thisYear) }]
            : [
                { month: +d.slice(0, 2), day: +d.slice(2, 4), year: +d.slice(4) },
                { day: +d.slice(0, 2), month: +d.slice(2, 4), year: +d.slice(4) },
                { year: +d.slice(0, 4), month: +d.slice(4, 6), day: +d.slice(6) },
              ];
        push(i, i, readings, "full", { compact: true });
      }
      const s1 = sepChar(i + 1);
      if (tok.text.length <= 4 && (s1 === "/" || s1 === "-" || s1 === ".")) {
        const middleRoman = is(i + 2, "word") && t[i + 2].text in ROMAN;
        if (is(i + 2, "num") || middleRoman) {
          const b = t[i + 2].text;
          if (sepChar(i + 3) === s1) {
            const year = yearAt(i + 4, true);
            if (year && freeAfter(year.last)) {
              if (tok.text.length === 4 && !middleRoman && is(i + 4, "num") && t[i + 4].text.length <= 2) {
                push(i, i + 4, [{ year: +tok.text, month: +b, day: +t[i + 4].text }], "full");
              } else if (tok.text.length <= 2) {
                const readings = middleRoman ? [{ year: year.year, month: ROMAN[b], day: +tok.text }] : [{ year: year.year, month: +tok.text, day: +b }, { year: year.year, month: +b, day: +tok.text }];
                push(i, year.last, readings, "full");
              }
            } else if (!year && !middleRoman && tok.text.length <= 2 && b.length <= 2 && (s1 === "/" || s1 === "-") && /\n/u.test(folded.text.slice(t[i + 3].end, t[i + 4]?.start ?? folded.text.length) + (i + 4 >= n ? "\n" : ""))) {
              // "03/14/" at a line or page end, its year somewhere after: the month and day.
              push(i, i + 3, [{ year: 2000, month: +tok.text, day: +b }, { year: 2000, month: +b, day: +tok.text }], "month-day", { pair: true });
            }
          } else if (!middleRoman && tok.text.length <= 2 && b.length <= 2 && (s1 === "/" || s1 === "-") && freeAfter(i + 2)) {
            push(i, i + 2, [{ year: 2000, month: +tok.text, day: +b }, { year: 2000, month: +b, day: +tok.text }], "month-day", { pair: true });
          }
          // 03/2020
          if (s1 === "/" && is(i + 2, "num") && b.length === 4 && tok.text.length <= 2 && freeAfter(i + 2)) push(i, i + 2, [{ year: +b, month: +tok.text }], "month-year");
          // 03-2020, 03.2020 and year first, 2020-03, 2020/03, 2020.03: the caller hides them after a birth word only (review round 10, M6).
          else if ((s1 === "-" || s1 === ".") && is(i + 2, "num") && b.length === 4 && tok.text.length <= 2 && freeAfter(i + 2)) push(i, i + 2, [{ year: +b, month: +tok.text }], "month-year");
          else if (is(i + 2, "num") && tok.text.length === 4 && b.length <= 2 && !is(i + 3, "sep") && freeAfter(i + 2)) push(i, i + 2, [{ year: +tok.text, month: +b }], "month-year");
        }
      }
      continue;
    }
    // A month name: look for a day after it ("March the 14th, 2020") or before it ("14th of March"), and a year.
    const month = monthAt(i);
    if (!month) continue;
    let start = i;
    let end = month.last;
    let day: number | undefined;
    let shortYear = false;
    // After: [sep] [the|el] DAY. Before: [the|el] DAY [of|de] [sep].
    const j = skip(month.last + 1, ["the", "el"]);
    let after = j - month.last <= 3 ? dayAt(j) : null;
    // "July two thousand nineteen": the words are the year, not a day.
    if (after && is(j, "word") && yearAt(j, false)) after = null;
    let k = i - 1;
    // "the 14th day of March", "segundo día de julio", and the legal Spanish "a los cuatro días del mes de noviembre",
    // "al primer día del mes de marzo" (review round 10, M7): the little words between the day and the month are skipped.
    const BETWEEN = new Set(["of", "de", "del", "the", "el", "day", "days", "dia", "dias", "mes", "month", "jou"]);
    for (let steps = 0; k >= 0 && steps < 12; steps++) {
      if (t[k].kind === "sep" && t[k].text !== ".") k--;
      else if (t[k].kind === "word" && BETWEEN.has(t[k].text)) k--;
      else break;
    }
    const before = k >= 0 ? dayEndingAt(k) : null;
    const yearAfter = (last: number, short: boolean) => {
      // "ene.09.2021": a period between the day and a four-digit year, when the month was also followed by one (review round 19, M1).
      if (sepChar(last + 1) === "." && !t[last + 1].gap && is(last + 2, "num") && t[last + 2].text.length === 4 && !t[last + 2].gap && month.last > i) return yearAt(last + 2, false);
      const y = skip(last + 1, ["of", "de", "del", "ano", "in", "en", "do", "em"]);
      return y - last <= 4 ? yearAt(y, short) : null;
    };
    // "In March, 14 sessions were held": after a comma, a number that a word follows is a count, not the day ("March, 14th" and "March, 14 2020" are dates).
    if (after && t.slice(month.last + 1, j).some((x) => x.kind === "sep" && x.text.includes(",")) && !yearAfter(after.last, false)) {
      const next = t[after.last + 1];
      const word = next && next.kind === "sep" && /^[ \t]+$/u.test(next.text) ? t[after.last + 2] : next?.kind === "word" ? next : undefined;
      if (word && word.kind === "word" && !monthAt(after.last + 2)) after = null;
    }
    // "5 Jan 24", "14-mar-20": with a day before the month, two digits after it are the year, unless a year follows them.
    const afterIsYear = before && after && after.last === j && t[j].text.length === 2 && /^\d+$/u.test(t[j].text) && !yearAfter(after.last, false);
    if (after && !afterIsYear && (!before || yearAfter(after.last, true))) {
      day = after.day;
      end = after.last;
      // A day after the month takes a two-digit year only after a dash or a slash ("Mar-14-20").
      shortYear = sepChar(after.last + 1) === "-" || sepChar(after.last + 1) === "/";
    } else if (before && i - before.first <= 6) {
      day = before.day;
      start = before.first;
      // "5 Jan 24", "14-mar-20", "14MAR20": a two-digit year after a day and a month.
      shortYear = true;
    }
    // A day word before the month and a day after it, with no year: the day after is read too ("Reading set" on the line
    // before "January 9": the Kreyòl "set" is also a day word; fixed set, 2026-11-30).
    if (before && after && !afterIsYear && start === before.first && !yearAfter(end, shortYear) && !yearAfter(after.last, true) && !(is(after.last + 1, "word") && COUNT_NOUN.test(t[after.last + 1].text))) {
      push(start, after.last, [{ year: 2000, month: month.month, day: before.day }, { year: 2000, month: month.month, day: after.day }], "month-day");
    }
    // The year: [,] [of|de|del] [ano] YEAR
    const year = yearAfter(end, shortYear);
    if (year && freeAfter(year.last)) {
      push(start, year.last, [{ year: year.year, month: month.month, day }], day === undefined ? "month-year" : "full");
    } else if (day !== undefined && !(is(end + 1, "word") && COUNT_NOUN.test(t[end + 1].text))) {
      push(start, end, [{ year: 2000, month: month.month, day }], "month-day");
    }
  }

  // Labelled fields, in any order, on one line or in one JSON object: "Month: 03 Day: 14 Year: 2020", "Birth year 2019, month 8,
  // day 23", "Nacimiento: día 23, mes 08, año 2019", "Month of birth | 08 | Day | 23 | Year | 2019", {"birth_month":"March",
  // "birth_day":14,"birth_year":2020}, {"dob":{"m":"03","d":"14","y":"2020"}} (review round 9, M2).
  for (const cluster of labelledFields(folded.text)) {
    const month = /^\d+$/u.test(cluster.month.value) ? Number(cluster.month.value) : MONTHS[cluster.month.value];
    if (!month) continue;
    const reading = { year: fullYear(cluster.year.value, thisYear), month, day: Number(cluster.day.value) };
    if (!valid(reading)) continue;
    const parts = [cluster.month, cluster.day, cluster.year];
    found.push({
      start: Math.min(...parts.map((p) => p.start)),
      end: Math.max(...parts.map((p) => p.end)),
      readings: [reading],
      precision: "full",
      labelled: true,
      fields: { month: [cluster.month.start, cluster.month.end], day: [cluster.day.start, cluster.day.end], year: [cluster.year.start, cluster.year.end] },
    });
  }

  // The longest reading of any stretch wins; equal ones prefer full dates.
  const rank = { full: 0, "month-year": 1, "month-day": 2 };
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || rank[a.precision] - rank[b.precision] || a.start - b.start);
  const kept = new Spans<DateMatch>(folded.text.length);
  for (const date of found) if (kept.overlapping(date.start, date.end).length === 0) kept.add(date);
  return kept.items;
}

/** YYYY-MM-DD of a reading, for keys. */
export function ymdKey({ year, month, day }: YMD): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return day === undefined ? `${year}-${pad(month)}` : `${year}-${pad(month)}-${pad(day)}`;
}

export function parseIsoDate(text: string | undefined): YMD | null {
  const m = text?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const ymd = { year: +m[1], month: +m[2], day: +m[3] };
  return valid(ymd) ? ymd : null;
}
