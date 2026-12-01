import type { TFunction } from "i18next";
import { failedClosedKind } from "./ai-errors.ts";

/**
 * A failed review's or check's line, with why when it sent nothing because the client's details could not be hidden first
 * (raw text, a failure, a PDF not read): she sees what to do (review round 1 of PR 4, S4).
 */
export function failedLine(line: string, failure: string | null | undefined, t: TFunction): string {
  const kind = failedClosedKind(failure);
  return kind ? `${line} ${t(`section.failedWhy.${kind}`)}` : line;
}
