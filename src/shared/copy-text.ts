import { cutReviewMarks, markerSpans } from "./section-text.ts";

/*
 * What a copied text must never carry into ABA Matrix (task 8, step 2; owner's decision,
 * 2026-12-03, after the end-to-end walk):
 *
 * - a step's own number before the number the copy gives it ("1. 1. ..."): stepWithoutNumber;
 * - the app's item ids ("(stg-6)", "(prg-1)", "(stg-4, stg-5, stg-8)"): each becomes its
 *   name, or goes when it has none or the sentence already names it (resolveItemIds);
 * - [CHECK: ...] notes: they stay on screen, and the clipboard gets the text without them
 *   (withoutCheckNotes). [MISSING: ...] stays: it is the gap the BCBA fills when the BCBA pastes;
 * - [REVIEW: ...] marks (owner's decision of 2026-12-04, item 157): what the AI wrote because
 *   the documents lack it stays on screen, marked, and goes to the clipboard without its
 *   mark (withoutCopyNotes); the copy counts them, so the BCBA is warned, never blocked.
 * - [MISSING: ...] (owner's decision for item 178): it still goes to the clipboard as it is, but
 *   every copy asks first, naming what is missing (missingNotes), so the BCBA can fill it first
 *   or copy anyway. One path in the interface (copy-guard.tsx) asks for every copy.
 *
 * What is sent to the AI is never changed here: these run on the copy only (the step's
 * number also when a proposed step is stored).
 */

/** A step's leading number ("1. ", "2) ", "Step 3: "), as many times as it is repeated. */
const STEP_NUMBER = /^\s*(?:step\s+)?\d{1,2}\s*[.):-]\s+/iu;

/** A step without the number it starts with; the step itself when nothing else is left. */
export function stepWithoutNumber(step: string): string {
  let text = step.trim();
  while (STEP_NUMBER.test(text)) {
    const next = text.replace(STEP_NUMBER, "").trim();
    if (next === "") break;
    text = next;
  }
  return text;
}

/** The ids of the app's items: the plan's parts and the case map's parts and groups. */
const ID = "(?:stg|hbi|prg|glo|cgg|abc|bgl|beh|def|str|grp)-\\d+";
/** Between two ids in a list: a comma, a semicolon or the word "and". */
const BETWEEN = "(?:\\s*[,;]\\s*|\\s+and\\s+)";
const ID_LIST = new RegExp(`[ \\t]*\\(\\s*(${ID}(?:${BETWEEN}${ID})*)\\s*\\)`, "giu");
const BARE_ID = new RegExp(`\\b${ID}\\b`, "giu");
const ONE_ID = new RegExp(ID, "giu");

/** How far back a sentence is read for a name it already gives. */
const NAMED_BEFORE = 160;

/**
 * Every item id in the text resolved to its name: "(stg-4, stg-5)" becomes "(Name A, Name B)",
 * leaving out a name the text just before already says; a list with no name left goes, with
 * the space before it. An id outside parentheses becomes its name, or goes.
 */
export function resolveItemIds(text: string, names: ReadonlyMap<string, string>): string {
  const nameOf = (id: string) => names.get(id.toLowerCase())?.trim() ?? "";
  const resolved = text.replace(ID_LIST, (_whole, list: string, offset: number) => {
    const before = text.slice(Math.max(0, offset - NAMED_BEFORE), offset).toLowerCase();
    const shown = [...new Set((list.match(ONE_ID) ?? []).map(nameOf))].filter((name) => name !== "" && !before.includes(name.toLowerCase()));
    return shown.length === 0 ? "" : ` (${shown.join(", ")})`;
  });
  return tidy(resolved.replace(BARE_ID, (id) => nameOf(id)));
}

/** A [CHECK] or [CHECK: ...] note, its text holding at most one level of brackets ("[CHECK: is [CLIENT]]"). */
const CHECK_NOTE = /[ \t]*\[CHECK(?:\s*:[^[\]]*(?:\[[^[\]]*\][^[\]]*)*)?\]/gu;

/** The text without its [CHECK] notes, as it goes on the clipboard. */
export function withoutCheckNotes(text: string): string {
  return tidy(text.replace(CHECK_NOTE, ""));
}

/** Spaces left where something was taken out: doubled spaces, a space before punctuation, spaces at a line's ends. */
function tidy(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/(\S)[ \t]{2,}/gu, "$1 ").replace(/[ \t]+([.,;:!?)])/gu, "$1").replace(/\(\s*\)/gu, "").trimEnd())
    .join("\n")
    .trim();
}

/** The text without its [REVIEW] marks: the AI's text stays, its mark goes. */
export function withoutReviewNotes(text: string): string {
  return tidy(cutReviewMarks(text));
}

/** The text without the notes that are for the BCBA's eyes only: [CHECK] notes and [REVIEW] marks. [MISSING] stays. */
export function withoutCopyNotes(text: string): string {
  return withoutReviewNotes(withoutCheckNotes(text));
}

/** The text a copy puts on the clipboard: item ids resolved, and no [CHECK] note or [REVIEW] mark. */
export function clipboardText(text: string, names: ReadonlyMap<string, string>): string {
  return withoutCopyNotes(resolveItemIds(text, names));
}

/**
 * What each [MISSING: ...] in a text says is missing, in order, each said once ("" for a bare
 * "[MISSING:]" or a bare "[MISSING]"). One inside a [REVIEW] mark is not counted: the mark goes whole from the clipboard.
 */
export function missingNotes(text: string): string[] {
  // A note written over several lines is named on one.
  return [...new Set(markerSpans(text).filter((span) => span.kind === "missing").map((span) => span.note.replace(/\s+/gu, " ").trim()))];
}

/**
 * The [MISSING] a copy must ask about before it puts `text` on the clipboard (item 178), or null when it may copy: none
 * left, or every one is among the notes the BCBA chose to copy anyway (`confirmed`). The main process runs it on the
 * exact text it is about to copy, so no copy reaches the clipboard with a [MISSING] the BCBA was not asked about.
 */
export function missingToConfirm(text: string, confirmed: readonly string[] | null): string[] | null {
  const notes = missingNotes(text);
  if (notes.length === 0) return null;
  return confirmed !== null && notes.every((note) => confirmed.includes(note)) ? null : notes;
}

/** `confirmedMissing` as the interface sent it: null, or a list of notes; anything else is refused. */
export function confirmedMissingOf(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value) && value.length <= 500 && value.every((note) => typeof note === "string" && note.length <= 2000)) return value as string[];
  throw new Error("Refused: not the [MISSING] notes of a copy.");
}
