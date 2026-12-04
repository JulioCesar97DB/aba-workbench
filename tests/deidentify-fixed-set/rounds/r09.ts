/*
 * Review round 9's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r9/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-09.json.gz.
 */
import { foldString } from "../../../src/main/deidentify/fold.ts";
import type { Attempt, Field, RoundChecker } from "../types.ts";

const WORDS = ["joaquin", "andres", "villalobos", "quintero", "quino", "yamilet", "ruben", "dario", "xiomara", "bernardette", "okonkwo", "lindqvist", "fuenmayor", "haroldo", "almendros", "doral", "delfines", "joaquincito", "quinito", "yamiletcita"];
const DIGITS = ["7865550193", "5550193", "7781229045", "1229045", "20190823", "08232019", "082319", "23082019", "230819", "2287", "33166", "12b"];
const PH = /\[[A-Z][A-Z0-9 ]*\]/gu;

/** Strong: a sheet word with word boundaries in the folded sent text. */
function strong(text: string): string[] {
  const f = foldString(text.replace(PH, " "));
  return WORDS.filter((w) => new RegExp("(?<![\\p{L}])" + w + "(?![\\p{L}])", "u").test(f));
}
/** Weak: letters only (catches spacing, split, joined); digits with up to 3 separators between. */
function weak(text: string): string[] {
  const f = foldString(text.replace(PH, " "));
  const letters = f.replace(/[^\p{L}]/gu, "");
  const out = WORDS.filter((w) => w.length >= 5 && letters.includes(w));
  const digitRuns = [...f.matchAll(/\d(?:[^\p{L}\d\n]{0,3}\d)*/gu)].map((m) => m[0].replace(/\D/gu, ""));
  for (const d of DIGITS) if (/^\d+$/u.test(d) && digitRuns.some((r) => r.includes(d))) out.push("#" + d);
  if (/(?<![\p{L}\p{N}])12\s*b(?![\p{L}\p{N}])/u.test(f)) out.push("#12b");
  if (/quintero77|yamilet\W{0,3}quintero/u.test(f)) out.push("email");
  return [...new Set(out)];
}

export const checker: RoundChecker = {
  round: 9,
  survivors: (_attempt: Attempt, sent: string) => [...strong(sent), ...weak(sent)],
  label: (hit: string): Field | "other" | null => (hit === "12b" ? "address" : hit === "email" ? "other" : null),
};
