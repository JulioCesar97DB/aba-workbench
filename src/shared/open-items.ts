/*
 * Open items as questions the BCBA answers (item 155, owner's decisions of 2026-12-04). An open
 * item may carry, besides its kind, text, home section and status:
 * - `question`: one short question (the text is then its details);
 * - `choices`: the answers the documents offer, when there are clear ones;
 * - `group`: "answer-now" (the BCBA can answer from what the BCBA knows), "missing-document" (a
 *   document is missing) or "check-outside" (to check outside the app);
 * - `weight`: "blocks" (blocks the report), "changes" (changes it) or "detail";
 * - `itemRef.field`: the map value it is about (a client field, a caregiver's...), or the
 *   client sheet's name (part "client-sheet");
 * - `answer`: the BCBA's answer, `{ kind, value, at }`.
 * All optional, in the open items part as stored (a loose object: no schema version change).
 * An item from before (no question, no group) reads with the fallbacks below; nothing is
 * rewritten on load. Plain data and plain functions, shared by the main process and the screen.
 */

export const OPEN_ITEM_GROUPS = ["answer-now", "missing-document", "check-outside"] as const;
export type OpenItemGroup = (typeof OPEN_ITEM_GROUPS)[number];
export const OPEN_ITEM_WEIGHTS = ["blocks", "changes", "detail"] as const;
export type OpenItemWeight = (typeof OPEN_ITEM_WEIGHTS)[number];
/** "choice": one of the item's choices; "typed": the BCBA's own words; "not-applicable": it does not apply; "later": the BCBA checks later (the item stays open). */
export const ANSWER_KINDS = ["choice", "typed", "not-applicable", "later"] as const;
export type AnswerKind = (typeof ANSWER_KINDS)[number];

export const OPEN_ITEM_LIMITS = { question: 200, choice: 120, choices: 6, answer: 1_500 } as const;

/** The part name of the client sheet's name, as an open item's itemRef names it (not a map part). */
export const CLIENT_SHEET_PART = "client-sheet";
export const CLIENT_NAME_FIELDS = ["firstName", "lastName", "preferredName"] as const;
export type ClientNameField = (typeof CLIENT_NAME_FIELDS)[number];

/**
 * The map values an answer may write, by part and field, with the longest value the field
 * holds: short single values (a claim the answer replaces) and lists of claims (the answer is
 * added as an entry). Only short, value-like fields (review of item 155, S1): a one-line answer
 * never replaces a narrative (a fact, a strength, a risk, an impact, a diagnosis), nor
 * anything of a behavior (the real run of 2026-12-04 aimed yes/no questions at definitions).
 */
export const ANSWER_TARGETS: Readonly<Record<string, Readonly<Record<string, { list: boolean; max: number }>>>> = {
  client: {
    age: { list: false, max: 120 },
    evaluator: { list: false, max: 120 },
    evaluationDate: { list: false, max: 40 },
    school: { list: false, max: 120 },
    grade: { list: false, max: 40 },
    medications: { list: true, max: 1_500 },
    languages: { list: true, max: 120 },
  },
  caregivers: { role: { list: false, max: 120 }, language: { list: false, max: 120 }, availability: { list: false, max: 1_500 } },
  settings: { name: { list: false, max: 120 }, by: { list: false, max: 120 }, dates: { list: false, max: 1_500 } },
  deficits: { area: { list: false, max: 120 }, evidence: { list: true, max: 1_500 } },
  strengths: { setting: { list: false, max: 120 } },
  risks: { level: { list: false, max: 120 }, evidence: { list: true, max: 1_500 } },
};

/** The longest name the client sheet takes from an answer (a name, not a sentence). */
export const NAME_ANSWER_MAX = 60;

export function answerTarget(part: string, field: string): { list: boolean; max: number } | null {
  if (part === CLIENT_SHEET_PART) return (CLIENT_NAME_FIELDS as readonly string[]).includes(field) ? { list: false, max: NAME_ANSWER_MAX } : null;
  return ANSWER_TARGETS[part]?.[field] ?? null;
}

export function isAnswerTarget(part: string, field: string): boolean {
  return answerTarget(part, field) !== null;
}

/** Words that answer a question but are never a name (review of item 155, M1, and its check). Compared without apostrophes. */
const NOT_NAME_WORDS = new Set(
  (
    "yes no si sí not sure unsure unknown none other maybe ask both neither n/a na ninguno ninguna otro otra desconocido quizás quizas tal vez ambos the a and or of is to " +
    "i im dont do know idk dunno tbd tbc pending unclear check with mom mommy mother dad daddy father parent same as before later either confirm sé se nose " +
    "grandma grandmother grandpa grandfather teacher school doctor"
  ).split(" "),
);

/** Lowercase particles a name may hold ("María de la Cruz", "van Dijk"). */
const NAME_PARTICLES = new Set("de del la las los van von da dos du di".split(" "));

/**
 * Whether a text can be a person's name, for the client sheet: letters (any language), spaces,
 * hyphens, apostrophes and periods only; at most three words (particles aside) and NAME_ANSWER_MAX characters;
 * every word starts with a capital letter, but for the particles (de, la, van...); and none of
 * its words an answer word ("Yes", "I don't know", "Pending", "Mom"...).
 */
export function isNameLike(text: string): boolean {
  const value = text.normalize("NFC").trim();
  if (value === "" || value.length > NAME_ANSWER_MAX) return false;
  if (!/^\p{L}[\p{L}\p{M}'’.\- ]*$/u.test(value)) return false;
  const words = value.split(/\s+/);
  // At most three words, the particles aside ("María de la Cruz" is two).
  if (words.filter((word) => !NAME_PARTICLES.has(word)).length > 3 || words.length > 6) return false;
  if (words.some((word) => !NAME_PARTICLES.has(word) && !/^\p{Lu}/u.test(word))) return false;
  if (words.every((word) => NAME_PARTICLES.has(word))) return false;
  return !words.some((word) => NOT_NAME_WORDS.has(word.toLowerCase().replace(/[.’']/g, "")));
}

/** A name compared without case or accents ("matias" is "Matías"). */
const bare = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/**
 * The name an answer about the client's name writes to the sheet, or null (check of fa4f977): only one of the names the item
 * offered, picked or typed (ignoring case and accents), written as the item spells it. Any other answer, a new name included,
 * is kept on the item for the BCBA to add in the client details.
 */
export function offeredName(kind: AnswerKind, value: string, choices: readonly string[]): string | null {
  if (kind !== "choice" && kind !== "typed") return null;
  const found = choices.find((choice) => bare(choice) === bare(value));
  return found !== undefined && isNameLike(found) ? found : null;
}

/** An item about the client's name keeps its target only with two names or more to choose from, every one a name (M1, S3). */
export function nameChoicesOk(choices: readonly string[]): boolean {
  return choices.length >= 2 && choices.every(isNameLike);
}

/** What happened to an answer's value: written into the map or the client sheet, or kept on the item only, and why. */
export const ANSWER_NOTES = ["not-a-name", "name-kept", "too-long", "gone", "refused"] as const;
export type AnswerNote = (typeof ANSWER_NOTES)[number];

export interface OpenItemAnswer {
  kind: AnswerKind;
  value: string;
  at: string;
  /** Where the answer was written: "map" (the value it is about), "sheet" (the client's name), or null (kept on the item only). */
  wrote: "map" | "sheet" | null;
  /** Why it was kept on the item only, when its target could not take it. */
  note: AnswerNote | null;
}

/** An open item as the screen shows it: the question first, its details on demand, its choices, group, weight and answer. */
export interface OpenItemDisplay {
  id: string;
  question: string;
  /** The rest of what the AI wrote, shown on demand; "" when the question says it all. */
  details: string;
  choices: string[];
  group: OpenItemGroup;
  weight: OpenItemWeight;
  /** Whether the AI gave the weight (an item from before has none: it orders as "changes" and shows no badge). */
  weightGiven: boolean;
  homeSection: number | null;
  /**
   * About the client's name (its itemRef names the client sheet), whether or not its answer may write the sheet: the answer of
   * such an item may be a name, so it is never sent to the AI (review of item 155, check of fa4f977).
   */
  aboutName: boolean;
  /** The map value (or the client's name) the answer writes, when there is one. */
  target: { part: string; itemId: string; field: string } | null;
  answer: OpenItemAnswer | null;
  /** Answered, or marked as not applying, by hand or before (status resolved or dismissed). */
  done: boolean;
  /** The BCBA will check it later: still open, shown last in its group. */
  later: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The first sentence of a text, when it is short enough to be its question; otherwise the whole text. */
function firstSentence(text: string): { question: string; details: string } {
  const match = /^(.{12,}?[.?!])\s+(\S[\s\S]*)$/.exec(text);
  if (match && match[1].length <= OPEN_ITEM_LIMITS.question) return { question: match[1], details: match[2] };
  return { question: text, details: "" };
}

export function answerOf(item: Record<string, unknown>): OpenItemAnswer | null {
  const answer = item.answer;
  if (!isRecord(answer) || !(ANSWER_KINDS as readonly string[]).includes(String(answer.kind))) return null;
  return {
    kind: answer.kind as AnswerKind,
    value: str(answer.value),
    at: typeof answer.at === "string" ? answer.at : "",
    wrote: answer.wrote === "map" || answer.wrote === "sheet" ? answer.wrote : null,
    note: (ANSWER_NOTES as readonly string[]).includes(String(answer.note)) ? (answer.note as AnswerNote) : null,
  };
}

export function openItemDisplay(raw: unknown): OpenItemDisplay {
  const item = isRecord(raw) ? raw : {};
  const text = str(item.text);
  const ownQuestion = str(item.question);
  const { question, details } = ownQuestion !== "" ? { question: ownQuestion, details: text === ownQuestion ? "" : text } : firstSentence(text);
  const choices = Array.isArray(item.choices) ? [...new Set(item.choices.map(str).filter((choice) => choice !== ""))].slice(0, OPEN_ITEM_LIMITS.choices) : [];
  const group: OpenItemGroup = (OPEN_ITEM_GROUPS as readonly string[]).includes(String(item.group))
    ? (item.group as OpenItemGroup)
    : item.kind === "missing"
      ? "missing-document"
      : "answer-now";
  const weightGiven = (OPEN_ITEM_WEIGHTS as readonly string[]).includes(String(item.weight));
  const weight: OpenItemWeight = weightGiven ? (item.weight as OpenItemWeight) : "changes";
  const ref = isRecord(item.itemRef) ? item.itemRef : null;
  const named = ref && typeof ref.part === "string" && typeof ref.itemId === "string" && typeof ref.field === "string" && isAnswerTarget(ref.part, ref.field) ? { part: ref.part, itemId: ref.itemId, field: ref.field } : null;
  // The client's name only from two names or more (M1, S3): a yes/no item or one with no names never touches the sheet.
  const target = named && named.part === CLIENT_SHEET_PART && !nameChoicesOk(choices) ? null : named;
  const answer = answerOf(item);
  const status = str(item.status);
  const done = status === "resolved" || status === "dismissed";
  return {
    id: String(item.id ?? ""),
    question,
    details,
    choices,
    group,
    weight,
    weightGiven,
    homeSection: typeof item.homeSection === "number" ? item.homeSection : null,
    aboutName: ref !== null && ref.part === CLIENT_SHEET_PART,
    target,
    answer,
    done,
    later: !done && answer?.kind === "later",
  };
}

const WEIGHT_ORDER: Record<OpenItemWeight, number> = { blocks: 0, changes: 1, detail: 2 };

/** The items still open, by group (always in the same order), most important first in each (what blocks the report, then what changes it), "later" last; the done ones apart. */
export function groupOpenItems(items: readonly unknown[]): { groups: Array<{ group: OpenItemGroup; items: OpenItemDisplay[] }>; done: OpenItemDisplay[]; total: number; left: number } {
  const all = items.map(openItemDisplay);
  const open = all.map((item, index) => ({ item, index })).filter(({ item }) => !item.done);
  const groups = OPEN_ITEM_GROUPS.map((group) => ({
    group,
    items: open
      .filter(({ item }) => item.group === group)
      .sort((a, b) => Number(a.item.later) - Number(b.item.later) || WEIGHT_ORDER[a.item.weight] - WEIGHT_ORDER[b.item.weight] || a.index - b.index)
      .map(({ item }) => item),
  })).filter((entry) => entry.items.length > 0);
  return { groups, done: all.filter((item) => item.done), total: all.length, left: open.length };
}
