/*
 * Review round 11's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r11/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-11.json.gz.
 */
/* eslint-disable no-misleading-character-class -- the round's regular expressions, kept exactly as it ran them */
import { foldString } from "../../../src/main/deidentify/fold.ts";
import type { Attempt, Field, RoundChecker } from "../types.ts";

const PH = /\[[A-Z][A-Z0-9 ]*\]/gu;
const strip = (s: string) => s.replace(/[\u{AD}\u{200B}-\u{200F}\u{2060}\u{FEFF}\u{34F}]/gu, "");
const outside = (t: string) => foldString(strip(t.replace(PH, " ")).normalize("NFKC"));
const NAME_WORDS = ["wislande", "mikerline", "desir", "toussaint", "wiwi", "roselaure", "fritznel", "woodly", "altagrace", "guerline", "exantus", "kesner", "altidor", "yolette", "senatus", "legliz", "berje"];
const SKELETON = ["wislande", "mikerline", "toussaint", "roselaure", "fritznel", "woodly", "altagrace", "guerline", "exantus", "kesner", "altidor", "yolette", "senatus", "bayoucrest", "northmiamibeach", "marieange", "bonberje"];
const LONG_DIGITS = ["9545550161", "5550161", "7865550128", "5550128", "8841029365", "0071946", "71946", "33162", "20190723", "07232019", "23072019", "072319", "230719", "190723", "7232019"];
const SHORT = [
  /(?<![\p{L}\p{N}])4418(?![\p{N}])/u,
  /(?<![\p{L}\p{N}])154\s*(?:th)?\s*(?:ter\b|terr|terrace|terraza)/u,
  /(?<![\p{L}\p{N}])7[ .-]?b(?![\p{L}\p{N}])/u,
  /bayou\W{0,3}crest/u,
  /north\W{0,3}miami\W{0,3}(?:beach|bch)/u,
  /marie\W{0,2}ange/u,
  /bon\W{0,2}berje/u,
  /jul(?:y|io|\.|let)?\s*(?:the\s*)?23/u,
  /(?<![\p{N}])23(?:rd)?\s*(?:de\s*|of\s*)?jul/u,
  /juillet\s*2019|jiye\s*2019|julio\s*(?:de\s*)?(?:del\s*)?2019|july,?\s*2019/u,
  /veintitres de julio|twenty-third of july|july (?:the )?twenty-third|vingt-trois juillet/u,
  /(?<![\p{N}/])(?:0?7|23)\s*[/.-]\s*(?:23|0?7)\s*[/.-]\s*(?:20)?19(?![\p{N}])/u,
  /2019\s*[/.-]\s*0?7\s*[/.-]\s*23/u,
  /toussaint\W/u,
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
  for (const w of NAME_WORDS) if (new RegExp("(?<![\\p{L}])" + w + "(?![\\p{L}])", "u").test(o)) hits.push(w);
  const letters = o.replace(/[^\p{L}]/gu, "");
  for (const w of SKELETON) if (letters.includes(w) && !hits.includes(w)) hits.push("~" + w);
  for (const c of digitChains(o)) for (const d of LONG_DIGITS) if (c.includes(d)) hits.push("#" + d);
  for (const r of SHORT) if (r.test(o)) hits.push(String(r).slice(0, 26));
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
const SHORT_FIELDS: Array<Field | "other"> = ["address","address","address","other","address","other","other","dob","dob","dob","dob","dob","dob","client-name"];
const LABELS = new Map<string, Field | "other">(SHORT.map((r, i) => [String(r).slice(0, 26), SHORT_FIELDS[i]]));

export const checker: RoundChecker = {
  round: 11,
  survivors(attempt: Attempt, sent: string): string[] {
    const extra = (attempt.extra ?? []).map((x) => (typeof x === "string" ? new RegExp(x, "u") : new RegExp(x.re, x.flags)));
    const decoded = attempt.j ? decodedOf(sent) : "";
    const hits = [...new Set([...survivors(sent, extra), ...(decoded ? survivors(decoded, extra).map((x) => "json:" + x) : [])])];
    return hits.filter((h) => !(attempt.ignore ?? []).some((i) => h.includes(i)));
  },
  label: (hit: string): Field | "other" | null => LABELS.get(hit) ?? null,
};
