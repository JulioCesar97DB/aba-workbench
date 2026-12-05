import type { TFunction } from "i18next";
import type { WritingFinding } from "../../shared/writing-checks.ts";

/*
 * What a writing check found, as the screen says it (her answers of 2026-11-27, in the
 * second person): one line per finding, and the words it is about, short.
 */

/** The line that says what is wrong ("A quote: you always paraphrase…"). */
export function writingLine(t: TFunction, finding: Pick<WritingFinding, "group" | "detail">): string {
  return t(`writing.${finding.group}`, { detail: finding.detail ?? "" });
}

/** The words a finding is about, cut to a short excerpt. */
export function writingExcerpt(text: string, length = 90): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}
