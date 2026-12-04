/*
 * Review round 10's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r10/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-10.json.gz.
 */
/* eslint-disable no-misleading-character-class -- the round's regular expressions, kept exactly as it ran them */
import { foldString } from "../../../src/main/deidentify/fold.ts";
import type { Attempt, Field, RoundChecker } from "../types.ts";

const PH = /\[[A-Z][A-Z0-9 ]*\]/gu;
const strip = (s: string) => s.replace(/[\u{AD}\u{200B}-\u{200F}\u{2060}\u{FEFF}\u{34F}]/gu, "");
const outside = (t: string) => foldString(strip(t.replace(PH, " ")).normalize("NFKC"));
const NAME_WORDS = ["santiago", "ezequiel", "montenegro", "ibarguen", "santi", "marisol", "palacios", "wilmer", "dayana", "ingrid", "solveig", "haugland", "tobias", "arismendi", "arboleda", "halcones", "kendall"];
const LONG_DIGITS = ["3055550177", "5550177", "7865550142", "9902417736", "448812", "33176", "20181104", "11042018", "04112018", "110418", "041118", "181104"];
const SHORT = [
  /(?<![\p{L}\p{N}])9135(?![\p{N}])/u,
  /(?<![\p{L}\p{N}])112\s*(?:th)?\s*(?:pl\b|place)/u,
  /(?<![\p{L}\p{N}])3[ .-]?c(?![\p{L}\p{N}])/u,
  /marisol\W{0,3}ibarguen/u,
  /nov(?:ember|iembre|\.)?\s*(?:the\s*)?0?4(?:th|st)?\b/u,
  /(?<![\p{N}])0?4(?:th)?\s*(?:de\s*|of\s*)?nov/u,
  /cuatro de noviembre|fourth of november|november (?:the )?fourth/u,
  /(?<![\p{N}/])(?:11|0?4)\s*[/.-]\s*(?:0?4|11)\s*[/.-]\s*(?:20)?18(?![\p{N}])/u,
  /2018\s*[/.-]\s*11\s*[/.-]\s*0?4/u,
];
/** Digit runs joined across short non-letter gaps, so "305 | 555 | 0177" reads 3055550177. */
function digitChains(t: string): string[] {
  const out: string[] = [];
  const re = /\p{N}+/gu; let m; let cur = ""; let lastEnd = -1;
  while ((m = re.exec(t))) {
    const gap = lastEnd < 0 ? "" : t.slice(lastEnd, m.index);
    if (lastEnd >= 0 && gap.length <= 8 && !/\p{L}/u.test(gap)) cur += m[0]; else { if (cur) out.push(cur); cur = m[0]; }
    lastEnd = m.index + m[0].length;
  }
  if (cur) out.push(cur);
  return out;
}
function survivors(sent: string, extra: RegExp[] = []): string[] {
  const o = outside(sent);
  const hits: string[] = [];
  for (const w of NAME_WORDS) if (new RegExp("(?<![\\p{L}])" + w + "(?![\\p{L}])", "u").test(o)) hits.push(w);
  const letters = o.replace(/[^\p{L}]/gu, "");
  for (const w of NAME_WORDS) if (w.length >= 6 && letters.includes(w) && !hits.includes(w)) hits.push("~" + w);
  for (const c of digitChains(o)) for (const d of LONG_DIGITS) if (c.includes(d)) hits.push("#" + d);
  for (const r of SHORT) if (r.test(o)) hits.push(String(r).slice(0, 24));
  for (const r of extra) if (r.test(o) || r.test(sent)) hits.push("x" + String(r).slice(0, 30));
  return [...new Set(hits)];
}

function decodedOf(text: string): string {
  try {
    const v: unknown = JSON.parse(text);
    const parts: string[] = [];
    const walk = (x: unknown) => { if (typeof x === "string") parts.push(x); else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) { parts.push(k); walk(y); } };
    walk(v);
    return parts.join(" \n ");
  } catch {
    return "";
  }
}
const SHORT_FIELDS: Array<Field | "other"> = ["address","address","address","caregiver-name","dob","dob","dob","dob","dob"];
const LABELS = new Map<string, Field | "other">(SHORT.map((r, i) => [String(r).slice(0, 24), SHORT_FIELDS[i]]));

export const checker: RoundChecker = {
  round: 10,
  survivors(attempt: Attempt, sent: string): string[] {
    const extra = (attempt.extra ?? []).map((x) => (typeof x === "string" ? new RegExp(x, "u") : new RegExp(x.re, x.flags)));
    const decoded = decodedOf(sent);
    const hits = [...new Set([...survivors(sent, extra), ...(decoded ? survivors(decoded, extra).map((x) => "json:" + x) : [])])];
    return hits.filter((h) => !(attempt.ignore ?? []).some((i) => h.includes(i)));
  },
  label: (hit: string): Field | "other" | null => LABELS.get(hit) ?? null,
};
