/*
 * Complete and Correct on the two texts of hers that are kept once for all her cases (item 157, PR 4; the audit's G9): the HBI intro
 * at the top of section 14 and her thresholds for behavior definitions on the case map. The owner's decisions of 6 Dec 2026: the
 * request carries only the rules, never the case's context, and says the text must stay general; the AI's answer goes into the open
 * box, not saved, and she saves or confirms it as before; a threshold's number nothing gives stays [MISSING: ...] (D5). Her lines
 * stay word for word: the app does not use an answer that changes, drops or moves one. Her words are never stored.
 */

export type TextAssistTarget = "hbi-intro" | "map-thresholds";

export interface TextAssistInput {
  target: TextAssistTarget;
  /** "complete": add what the text is missing; "correct": apply her correction to what the AI wrote. */
  action: "complete" | "correct";
  /** What the box holds now. */
  text: string;
  /** The lines of `text` (assistLines, 0-based) that are hers: kept word for word and in order. */
  hers: number[];
  /** Her correction, for "correct" only. */
  correction: string | null;
}

/**
 * What came back, never saved by the app:
 * - "ready": the text for the box;
 * - "her-text-changed": a line of hers was changed, dropped or moved, so the answer is not used;
 * - "not-saved": no usable text came back.
 */
export type TextAssistResult = { outcome: "ready"; text: string } | { outcome: "her-text-changed" } | { outcome: "not-saved" };

export const MAX_ASSIST_TEXT_LENGTH = 8000;

/** The lines of a text that count, trimmed: a blank line is not one. */
export function assistLines(text: string): string[] {
  return text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** The lines of a text that are hers: every line but those in `notHers` (the app's draft, what the AI wrote). */
export function herLineIndexes(text: string, notHers: ReadonlySet<string>): number[] {
  return assistLines(text).flatMap((line, index) => (notHers.has(line) ? [] : [index]));
}

/** Whether an answer still holds each line of hers, word for word and in the same order. */
export function keepsHerLines(before: string, hers: readonly number[], after: string): boolean {
  const lines = assistLines(before);
  const kept = assistLines(after);
  let at = 0;
  for (const index of [...hers].sort((a, b) => a - b)) {
    const line = lines[index];
    if (line === undefined) continue;
    const found = kept.indexOf(line, at);
    if (found === -1) return false;
    at = found + 1;
  }
  return true;
}
