/*
 * Review round 15's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r15/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-15.json.gz.
 */
/* eslint-disable no-useless-escape -- the round's regular expressions, kept exactly as it ran them */
import type { Attempt, Field, RoundChecker } from "../types.ts";

const NAME_WORDS = ["jeremie","nathanael","dixon","pierre","louis","jeje","nadege","denver","montserrat","montse","altagracia","heron","batista","tata","lisandra","peabody","ingrid","achenbach","marisol","iwata","montana","squires","mark","sattler","wilner","kingston","mei","li","brisas","lago","ficticia","kendall","tambora","ficticio","pierrelouis","dixonpierrelouis"];
const DIGITS = ["7865550148","5550148","50946120377","46120377","8834106275","34106275","00471","0598812","598812","33183","7731"];
const decode = (s: string) => s
  .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&(amp;)+/g, "&")
  .replace(/&([aeiou])(acute|grave|circ|uml);?/gi, "$1")
  .replace(/&(nbsp|shy|hyphen|dash|ndash|mdash);?/gi, " ")
  .replace(/%([0-9a-f]{2})/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
const norm = (s: string) => decode(decode(s.replace(/\[[A-Z][A-Z0-9 ]*\]/g, " "))).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
function survivors(sent: string, allow: string[] = [], extra: string[] = []): string[] {
  const n = norm(sent);
  const out: string[] = [];
  const words = n.replace(/<[^<>]*>/g, (m) => " " + m.replace(/[<>/]/g, " ") + " ");
  for (const w of [...NAME_WORDS, ...extra]) {
    if (allow.includes(w)) continue;
    if (w.length <= 3 ? new RegExp("(^|[^a-z])" + w + "([^a-z]|$)").test(words) : new RegExp("(^|[^a-z])" + w + "(s|es|'s)?([^a-z]|$)").test(words)) out.push(w);
    else if (w.length >= 6 && n.replace(/[^a-z]/g, "").includes(w) && !allow.some((a) => a.length >= 4 && n.replace(/[^a-z]/g, "").includes(a))) out.push("skel:" + w);
  }
  // Round 15: the same words in a copy with markup, escapes and emphasis removed (a name split by a tag or by **).
  const strip = (s: string) => { let t = s.replace(/\[[A-Z][A-Z0-9 ]*\]/g, " \u{1} "); for (let k = 0; k < 3; k++) t = decode(t).replace(/&([a-z])(acute|grave|circ|uml)/gi, "$1").replace(/&#x?[0-9a-f]+/gi, (m) => { const c = m[2] === "x" || m[2] === "X" ? parseInt(m.slice(3), 16) : parseInt(m.slice(2), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : m; }).replace(/\\x([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'); return t.replace(/<[^<>]*>/g, "").replace(/[*_~\\]/g, "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase(); };
  const sk = strip(sent).split("\u{1}").map((p) => p.replace(/[^a-z]/g, ""));
  for (const w of [...NAME_WORDS, ...extra]) if (w.length >= 5 && !allow.includes(w) && !out.some((o) => o.endsWith(w)) && sk.some((p) => p.includes(w))) out.push("strip:" + w);
  const sd = strip(sent).split("\u{1}").map((p) => p.replace(/\D/g, ""));
  for (const x of DIGITS.filter((x) => x.length >= 7)) for (let i = 0; i + 5 <= x.length; i++) { const win = x.slice(i, i + 5); if (!allow.includes(x) && !out.includes("num:" + x) && sd.some((p) => p.includes(win))) { out.push("win:" + x + ":" + win); break; } }
  const d = n.replace(/\D/g, "");
  for (const x of DIGITS) if (!allow.includes(x) && (x.length >= 7 ? d.includes(x) : new RegExp("(^|\\D)" + x + "(\\D|$)").test(n.replace(/(\d)[ .\-]+(?=\d)/g, "$1")))) out.push("num:" + x);
  const dob = [/\b0?3\s*[\/.\-]\s*14\s*[\/.\-]\s*(20)?21\b/, /\b14\s*[\/.\-]\s*0?3\s*[\/.\-]\s*(20)?21\b/, /2021\s*[\/.\-]?\s*0?3\s*[\/.\-]?\s*14/, /\b(14|catorce|fourteen|katoz|quatorze)(th|th of| de| of)?\s*(mar|march|marzo|mars|mas|marco|iii)\b/, /\b(mar|march|marzo|mars|mas|marco|iii)\.?\s*(14|catorce|fourteen|katoz)/, /\b(mar|march|marzo|mars|mas|marco)\w*[ ,.\-\/]*(de |del )?(2021|'21|dos mil veintiuno)/, /\b(03|3)\s*\/\s*(2021)\b/, /\b03142021\b|\b14032021\b|\b20210314\b|\b031421\b|\b140321\b/];
  dob.forEach((r, i) => { if (!allow.includes("dob" + i) && r.test(n)) out.push("dob" + i); });
  if (!allow.includes("unit") && /\b(apt|apartment|unit|apto|apartamento|#|inite|ste)\W{0,3}4\W?b\b/.test(n)) out.push("unit");
  if (!allow.includes("street") && /\b142(nd)?\W{0,3}(ave|avenue|av|avenida)/.test(n)) out.push("street");
  if (!allow.includes("pl2021") && /pl2021/.test(n)) out.push("email");
  return out;
}

export const checker: RoundChecker = {
  round: 15,
  survivors(attempt: Attempt, sent: string): string[] {
    const surv = survivors(sent, attempt.allow, (attempt.extra ?? []).filter((x): x is string => typeof x === "string"));
    if (/\b14\s*(<[^>]*>)?\s*(th|st)?\s*(<[^>]*>)?\s*\[DOB MONTH AND YEAR\]|\[DOB MONTH AND YEAR\]\s*(<[^>]*>)?\s*14\b/.test(sent)) surv.push("dobday");
    return surv;
  },
  label: (hit: string): Field | "other" | null => (/^dob(\d+|day)$/.test(hit) ? "dob" : hit === "unit" || hit === "street" ? "address" : hit === "email" ? "other" : null),
};
