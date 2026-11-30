/*
 * Review round 12's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r12/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-12.json.gz.
 */
/* eslint-disable no-misleading-character-class -- the round's regular expressions, kept exactly as it ran them */
import { foldString } from "../../../src/main/deidentify/fold.ts";
import type { Attempt, Field, RoundChecker } from "../types.ts";

const PH = /\[[A-Z][A-Z0-9 ]*\]/gu;
const strip = (s: string) => s.replace(/[\u{AD}\u{200B}-\u{200F}\u{2060}\u{FEFF}\u{34F}]/gu, "");
const outside = (t: string) => foldString(strip(t.replace(PH, " ")).normalize("NFKC"));
const NAME_WORDS = ["thiago", "beaubrun", "quinones", "titi", "nadege", "rafael", "tavarez", "mackenson", "ofelia", "marjorie", "lafontant", "evens", "dorvilus", "ximena", "arocho", "velilla", "lakou", "soley"];
// emmanuel is a sheet given name too; checked on its own so "Emmanuel Church" probes can ignore it.
const NAME_WORDS2 = ["emmanuel"];
const SKELETON = ["thiago", "beaubrun", "quinones", "nadege", "mackenson", "tavarez", "lafontant", "dorvilus", "ximena", "arocho", "velilla", "coralmarsh", "opalocka", "lakouficticia", "ficticiasoley"];
const LONG_DIGITS = ["3055550193", "5550193", "50937550142", "37550142", "1092837465", "7740215", "33054", "15020", "20200508", "05082020", "08052020", "050820", "080520", "200508", "582020"];
const SHORT: RegExp[] = [
  /(?<![\p{L}\p{N}])15020(?![\p{N}])/u,
  /(?<![\p{L}\p{N}])27\s*(?:th)?\s*(?:ct\b|court|corte|crt)/u,
  /(?<![\p{L}\p{N}])12[ .-]?d(?![\p{L}\p{N}])/u,
  /coral\W{0,3}marsh/u,
  /opa\W{0,3}l\W{0,2}ocka/u,
  /qb\W{0,3}7/u,
  /(?<![\p{L}])(?:may|mayo|mai|me|maio|mei|maj)\.?\s*(?:the\s*)?(?:0?8|eight|ocho|huit|uit|oito)(?:th)?(?![\p{N}])/u,
  /(?<![\p{N}])(?:0?8|eight|ocho|huit|uit|oito)(?:th)?\s*(?:de\s*|of\s*|-)?(?:may|mayo|mai|me|maio|mei|maj)(?![\p{L}])/u,
  /(?:may|mayo|mai|me|maio|mei)\W{0,4}(?:de\W{0,2}|del\W{0,2})?(?:20)?20(?![\p{N}])/u,
  /(?<![\p{N}/])(?:0?5|0?8)\s*[/.\- ]\s*(?:0?8|0?5)\s*[/.\- ]\s*(?:20)?20(?![\p{N}])/u,
  /2020\s*[/.-]\s*0?5\s*[/.-]\s*0?8/u,
];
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
  for (const w of [...NAME_WORDS, ...NAME_WORDS2]) if (new RegExp("(?<![\\p{L}])" + w + "(?![\\p{L}])", "u").test(o)) hits.push(w);
  const letters = o.replace(/[^\p{L}]/gu, "");
  for (const w of SKELETON) if (letters.includes(w) && !hits.includes(w)) hits.push("~" + w);
  for (const c of digitChains(o)) for (const d of LONG_DIGITS) if (c.includes(d)) hits.push("#" + d);
  for (const r of SHORT) if (r.test(o)) hits.push("re:" + String(r).slice(0, 30));
  for (const r of extra) if (r.test(o) || r.test(sent)) hits.push("x:" + String(r).slice(0, 40));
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
const SHORT_FIELDS: Array<Field | "other"> = ["address","address","address","other","address","other","dob","dob","dob","dob","dob"];
const LABELS = new Map<string, Field | "other">(SHORT.map((r, i) => ["re:" + String(r).slice(0, 30), SHORT_FIELDS[i]]));

export const checker: RoundChecker = {
  round: 12,
  survivors(attempt: Attempt, sent: string): string[] {
    const extra = (attempt.extra ?? []).map((x) => (typeof x === "string" ? new RegExp(x, "u") : new RegExp(x.re, x.flags)));
    const decoded = attempt.j ? decodedOf(sent) : "";
    const hits = [...new Set([...survivors(sent, extra), ...(decoded ? survivors(decoded, extra).map((x) => "json:" + x) : [])])];
    return hits.filter((h) => !(attempt.ignore ?? []).some((i) => h.includes(i)));
  },
  label: (hit: string): Field | "other" | null => LABELS.get(hit) ?? null,
};
