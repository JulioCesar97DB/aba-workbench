/*
 * Open items as questions she answers (item 155, owner's decisions of 2026-12-04). An open
 * item may carry, besides its kind, text, home section and status:
 * - `question`: one short question (the text is then its details);
 * - `choices`: the answers the documents offer, when there are clear ones;
 * - `group`: "answer-now" (she can answer from what she knows), "missing-document" (a
 *   document is missing) or "check-outside" (to check outside the app);
 * - `weight`: "blocks" (blocks the report), "changes" (changes it) or "detail";
 * - `itemRef.field`: the map value it is about (a client field, a caregiver's...), or the
 *   client sheet's name (part "client-sheet");
 * - `answer`: her answer, `{ kind, value, at }`.
 * All optional, in the open items part as stored (a loose object: no schema version change).
 * An item from before (no question, no group) reads with the fallbacks below; nothing is
 * rewritten on load. Plain data and plain functions, shared by the main process and the screen.
 */

export const OPEN_ITEM_GROUPS = ["answer-now", "missing-document", "check-outside"] as const;
export type OpenItemGroup = (typeof OPEN_ITEM_GROUPS)[number];
export const OPEN_ITEM_WEIGHTS = ["blocks", "changes", "detail"] as const;
export type OpenItemWeight = (typeof OPEN_ITEM_WEIGHTS)[number];
/** "choice": one of the item's choices; "typed": her own words; "not-applicable": it does not apply; "later": she checks later (the item stays open). */
export const ANSWER_KINDS = ["choice", "typed", "not-applicable", "later"] as const;
export type AnswerKind = (typeof ANSWER_KINDS)[number];

export const OPEN_ITEM_LIMITS = { question: 200, choice: 120, choices: 6, answer: 1_500 } as const;

/** The part name of the client sheet's name, as an open item's itemRef names it (not a map part). */
export const CLIENT_SHEET_PART = "client-sheet";
export const CLIENT_NAME_FIELDS = ["firstName", "lastName", "preferredName"] as const;
export type ClientNameField = (typeof CLIENT_NAME_FIELDS)[number];

/**
 * The map values an answer may write, by part: single values (a claim) and lists of claims
 * (an answer adds an entry). Choices, ids and nested rows are not written by an answer, nor is
 * anything of a behavior: its name and definition are clinical texts a one-line answer must not
 * replace (the real run of 2026-12-04 aimed yes/no questions at definitions).
 */
export const ANSWER_TARGETS: Readonly<Record<string, { single: readonly string[]; lists: readonly string[] }>> = {
  client: { single: ["age", "diagnosis", "evaluator", "evaluationDate", "school", "grade", "schedule", "iep"], lists: ["medications", "languages"] },
  caregivers: { single: ["role", "language", "availability", "participation", "limits", "mitigation"], lists: [] },
  settings: { single: ["name", "by", "dates"], lists: [] },
  deficits: { single: ["area", "impact"], lists: ["evidence"] },
  strengths: { single: ["text", "setting"], lists: [] },
  risks: { single: ["what", "level"], lists: ["evidence"] },
  facts: { single: ["text"], lists: [] },
};

export function isAnswerTarget(part: string, field: string): boolean {
  if (part === CLIENT_SHEET_PART) return (CLIENT_NAME_FIELDS as readonly string[]).includes(field);
  const fields = ANSWER_TARGETS[part];
  return fields !== undefined && (fields.single.includes(field) || fields.lists.includes(field));
}

export interface OpenItemAnswer {
  kind: AnswerKind;
  value: string;
  at: string;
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
  /** The map value (or the client's name) the answer writes, when there is one. */
  target: { part: string; itemId: string; field: string } | null;
  answer: OpenItemAnswer | null;
  /** Answered, or marked as not applying, by hand or before (status resolved or dismissed). */
  done: boolean;
  /** She will check it later: still open, shown last in its group. */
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
  return { kind: answer.kind as AnswerKind, value: str(answer.value), at: typeof answer.at === "string" ? answer.at : "" };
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
  const target = ref && typeof ref.part === "string" && typeof ref.itemId === "string" && typeof ref.field === "string" && isAnswerTarget(ref.part, ref.field) ? { part: ref.part, itemId: ref.itemId, field: ref.field } : null;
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
