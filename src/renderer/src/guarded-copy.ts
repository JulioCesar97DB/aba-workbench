import type { CopyMissingResult } from "../../shared/api.ts";

/*
 * A copy that asks first about [MISSING] (item 178), with no React, so it is tested on its own
 * (tests/guarded-copy.test.ts). The main process checks the exact text it is about to copy and,
 * when a [MISSING] is in it, copies nothing and answers which; the BCBA is asked, and the same copy
 * is sent again with the notes she chose to copy anyway. Should the text have changed meanwhile
 * with other [MISSING], she is asked again about those.
 */

/** Asks the BCBA about these [MISSING] notes: true to copy anyway. */
export type AskMissing = (missing: string[]) => Promise<boolean>;

/** She chose to go back and fill it in: nothing was copied. */
export const DECLINED = "declined";

/** At most this many questions for one copy: a text changing under every answer stops asking and copies nothing. */
const MAX_ROUNDS = 3;

export async function copyAsking<R extends { outcome: string }>(ask: AskMissing, attempt: (confirmedMissing: string[] | null) => Promise<R | CopyMissingResult>): Promise<Exclude<R, CopyMissingResult> | typeof DECLINED> {
  let result = await attempt(null);
  for (let round = 0; isMissing(result); round++) {
    if (round === MAX_ROUNDS || !(await ask(result.missing))) return DECLINED;
    result = await attempt(result.missing);
  }
  return result as Exclude<R, CopyMissingResult>;
}

function isMissing(result: { outcome: string }): result is CopyMissingResult {
  return result.outcome === "missing";
}
