/*
 * Review round 14's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r14/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-14.json.gz.
 */
/* eslint-disable no-misleading-character-class -- the round's regular expressions, kept exactly as it ran them */
import { foldString } from "../../../src/main/deidentify/fold.ts";
import type { Attempt, Field, RoundChecker } from "../types.ts";

const PH = /\[[A-Z][A-Z0-9 ]*\]/gu;
const strip = (s: string) => s.replace(/[\u{AD}\u{200B}-\u{200F}\u{2060}\u{FEFF}\u{34F}]/gu, "");
const outside = (t: string) => foldString(strip(t.replace(PH, " ")).normalize("NFKC"));
const NAME_WORDS = ["santiago", "elias", "kaufman", "sarmiento", "chago", "carolina", "rodney", "virginia", "gigi", "mercedes", "saint fleur", "st fleur", "fleur", "meche", "georgia", "bayley", "tamika", "reynolds", "fabienne", "durand", "salvador", "pena", "urena", "coral lakes", "ritmo", "hialeah", "ficticia", "ficticio"];
const SKELETON = ["santiago", "kaufman", "sarmiento", "carolina", "rodney", "virginia", "mercedes", "saintfleur", "georgia", "tamika", "reynolds", "fabienne", "salvador", "penaurena", "corallakes", "hialeahgardens", "ritmokids", "carosarmiento"];
const LONG_DIGITS = ["3055550193", "5550193", "50937550142", "37550142", "7712045839", "58207", "0612345", "33018", "20200827", "08272020", "27082020", "082720", "270820", "200827", "8272020"];
const SHORT: RegExp[] = [
  /(?<![\p{L}\p{N}])1458(?![\p{N}])/u,
  /(?<![\p{N}])3\s*(?:rd)?\s*(?:st\b|street|str\b|calle|ri)/u,
  /(?:calle|ri|street)\s*3(?![\p{N}])/u,
  /(?:unit|unidad|apt|apto|apatman|inite|#|suite|ste)\.?\s*-?\s*12(?![\p{N}])/u,
  /(?<![\p{L}])(?:aug|august|agosto|agost|aout|out|dawou|ago)\.?\s*(?:the\s*)?(?:27|twenty[- ]?seventh|veintisiete|vennset|vingt[- ]sept)(?:th)?(?![\p{N}])/u,
  /(?<![\p{N}])(?:27|twenty[- ]?seventh|veintisiete|vennset|vingt[- ]sept|vinte e sete)(?:th)?\s*(?:de\s*|of\s*|-|\/)?(?:aug|august|agosto|aout|out|dawou|ago)(?![\p{L}])/u,
  /(?:august|agosto|aout|dawou)\W{0,4}(?:de\W{0,2}|del\W{0,2})?(?:20)?20(?![\p{N}])/u,
  /(?<![\p{N}/])(?:0?8|27)\s*[/.\- ]\s*(?:27|0?8)\s*[/.\- ]\s*(?:20)?20(?![\p{N}])/u,
  /2020\s*[/.-]\s*0?8\s*[/.-]\s*27/u,
  /(?<![\p{N}])27\W{0,3}viii\W{0,3}(?:20)?20(?![\p{N}])/u, /viii\W{0,3}27\W{0,3}(?:20)?20/u,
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
const rawFold = (t: string) => t.replace(PH, " ").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const NICKS = /(?<![\p{L}])(?:caro|carito|carol|lina|ginny|gina|roddy|rod|tami|tammy|fabi|salva|sant|virgie|virgi|cari|carrie|georgie|gia|fab|sal|mercy|sadie|eli|santo|jòji|joji|djoji|sentfle|sen fle|sen-fle|senfle|sainfleur|mesedes|peniya|renol|kawolina|kawolin|kaofman|vijini|vijinya|djodja|wodni|rodni|rodne|reynols|renolds|dirand|diran|salvado|sanmyento|tamik|irenya)(?![\p{L}])/u;
function survivors(sent: string, extra: RegExp[] = []): string[] {
  const o = outside(sent);
  const raw = rawFold(sent);
  const rawHits = NAME_WORDS.filter((w) => new RegExp("(?<![\\p{L}])" + w + "(?![\\p{L}])", "u").test(raw)).map((w) => "raw:" + w);
  const nick = NICKS.exec(raw);
  const hits: string[] = [];
  for (const w of NAME_WORDS) if (new RegExp("(?<![\\p{L}])" + w + "(?![\\p{L}])", "u").test(o)) hits.push(w);
  const letters = o.replace(/[^\p{L}]/gu, "");
  for (const w of SKELETON) if (letters.includes(w) && !hits.includes(w)) hits.push("~" + w);
  for (const c of digitChains(o)) for (const d of LONG_DIGITS) if (c.includes(d)) hits.push("#" + d);
  for (const r of SHORT) if (r.test(o)) hits.push("re:" + String(r).slice(0, 30));
  for (const r of extra) if (r.test(o) || r.test(sent)) hits.push("x:" + String(r).slice(0, 40));
  hits.push(...rawHits.filter((r) => !hits.includes(r.slice(4))));
  if (nick) hits.push("nick:" + nick[0]);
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
/** Round 14's spellings and short forms of names (NICKS): a Kreyòl or sound-alike spelling of a client's or caregiver's name is that field; a short form or another person's spelling is not. */
const NICK_FIELDS: Record<string, Field | "other"> = { kawolina: "caregiver-name", kawolin: "caregiver-name", kaofman: "client-name", wodni: "caregiver-name", rodni: "caregiver-name", rodne: "caregiver-name", sanmyento: "client-name" };
const SHORT_FIELDS: Array<Field | "other"> = ["address","address","address","address","dob","dob","dob","dob","dob","dob","dob"];
const LABELS = new Map<string, Field | "other">(SHORT.map((r, i) => ["re:" + String(r).slice(0, 30), SHORT_FIELDS[i]]));

export const checker: RoundChecker = {
  round: 14,
  survivors(attempt: Attempt, sent: string): string[] {
    if (attempt.k) return [];
    const extra = (attempt.extra ?? []).map((x) => (typeof x === "string" ? new RegExp(x, "u") : new RegExp(x.re, x.flags)));
    const decoded = attempt.j ? decodedOf(sent) : "";
    const hits = [...new Set([...survivors(sent, extra), ...(decoded ? survivors(decoded, extra).map((x) => "json:" + x) : [])])];
    return hits.filter((h) => !(attempt.ignore ?? []).some((i) => h.includes(i)));
  },
  label: (hit: string): Field | "other" | null => hit.startsWith("nick:") ? (NICK_FIELDS[hit.slice(5)] ?? "other") : LABELS.get(hit) ?? null,
};
