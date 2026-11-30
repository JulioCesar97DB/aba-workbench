/*
 * Review round 17's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r17/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-17.json.gz.
 */
/* eslint-disable no-control-regex, no-useless-escape -- the round's regular expressions, kept exactly as it ran them */
import type { Attempt, Field, RoundChecker } from "../types.ts";

const NAME_WORDS = ["wideline","naika","lovaas","pierre","louis","pierrelouis","nanou","esthene","ricardo","kervens","jeankervens","odile","dodo","shawna","matson","esteban","sundberg","paulette","rutter","fritz","bruininks","yanira","goldman","wilfrid","parham","lissette","schopler","rosalba","hanley","bethsaida","robins","bracken","partington","miramar","timoun","respite"];
const DIGITS = ["9545550167","5550167","50934129087","34129087","8823104467","23104467","1049275","049275","55732","6203","33023"];
const SEP = String.fromCharCode(1);
const bytesToUtf8 = (b: number[]) => { try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(b)); } catch { return String.fromCharCode(...b); } };
const lat1 = (s: string) => { if (!/[\x80-\xff]/.test(s) || /[^\x00-\xff]/.test(s)) return s; try { return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(s, "latin1")); } catch { return s; } };
const NAMED: Record<string,string> = { period: ".", sol: "/", hyphen: "-", minus: "-", dash: "-", colon: ":", comma: ",", lpar: "(", rpar: ")", num: "#", commat: "@", lowbar: "_", plus: "+", excl: "!", quest: "?", semi: ";", equals: "=", apos: "'" };
const reUni4 = new RegExp("\\\\u([0-9a-fA-F]{4})", "g");
const reUniBr = new RegExp("\\\\u\\{([0-9a-f]+)\\}", "gi");
function decodeAll(s: string): string {
  let t = s;
  for (let k = 0; k < 4; k++) {
    t = t
      .replace(/&(amp;)+/gi, "&")
      .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(+d))
      .replace(/&([a-z])(acute|grave|circ|uml|tilde|cedil|ring|slash);?/gi, "$1")
      .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m)
      .replace(/&(lt|LT);?/g, "<").replace(/&(gt|GT);?/g, ">").replace(/&(quot|apos);?/gi, '"')
      .replace(/&(nbsp|shy|hyphen|dash|ndash|mdash|thinsp|ensp|emsp|zwj|zwnj|ZeroWidthSpace|NoBreak|nobreak|wbr);?/gi, " ")
      .replace(reUniBr, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(reUni4, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/(?:=[0-9A-F]{2})+/g, (m) => bytesToUtf8(m.split("=").filter(Boolean).map((h) => parseInt(h, 16))))
      .replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
    t = lat1(t);
  }
  return t;
}
const PH = /\[[A-Z][A-Z0-9 ]*\]/g;
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const strip = (p: string) => p.replace(/<[^<>]*>/g, "").replace(/\\[a-z]+-?\d* ?/g, "").replace(/[{}*_~^=\\|`\x00-\x08\x0b-\x1f\xad\u{200b}-\u{200f}\u{2060}\u{feff}\u{e000}-\u{f8ff}]/gu, "");
function survivors(sent: string, allow: string[] = []): string[] {
  const out: string[] = [];
  const parts = sent.split(PH);
  const dec = parts.map((p) => fold(decodeAll(p)));
  const stripped = dec.map(strip);
  const asWords = dec.join(" " + SEP + " ").replace(/<[^<>]*>/g, (m) => " " + m.replace(/[<>/]/g, " ") + " ");
  for (const w of NAME_WORDS) {
    if (allow.includes(w)) continue;
    const re = new RegExp("(^|[^a-z])" + w + (w.length <= 4 ? "" : "(s|es|'s)?") + "([^a-z]|$)");
    if (re.test(asWords) || stripped.some((p) => re.test(p))) { out.push(w); continue; }
    if (w.length >= 5 && stripped.some((p) => p.replace(/[^a-z]/g, "").includes(w))) out.push("skel:" + w);
  }
  const digitParts = stripped.map((p) => p.replace(/\D/g, ""));
  for (const x of DIGITS) {
    if (allow.includes(x)) continue;
    if (x.length >= 7) {
      for (let i = 0; i + 5 <= x.length; i++) { const win = x.slice(i, i + 5); if (digitParts.some((p) => p.includes(win))) { out.push("win:" + x + ":" + win); break; } }
    } else if (stripped.some((p) => new RegExp("(^|\\D)" + x + "(\\D|$)").test(p.replace(/(\d)[ .\-]+(?=\d)/g, "$1")))) out.push("num:" + x);
  }
  const n = stripped.join(" " + SEP + " ");
  const dob = [/\b10\s*[\/.\-]\s*0?5\s*[\/.\-]\s*(20)?19\b/, /\b0?5\s*[\/.\-]\s*10\s*[\/.\-]\s*(20)?19\b/, /2019\s*[\/.\-]?\s*10\s*[\/.\-]?\s*0?5\b/,
    /\b(0?5|five|fifth|cinco|cinq|senk|5th)(th|th of| de| of)?\s*(oct|october|octubre|octobre|oktob|okt|outubro|x)\b/,
    /\b(oct|october|octubre|octobre|oktob|outubro|x)\.?\s*(0?5)(th)?\b/,
    /\b(oct|october|octubre|octobre|oktob|outubro)\w*[ ,.\-\/]*(de |del )?(2019|'19|dos mil diecinueve)/, /\b10\s*\/\s*(2019)\b/,
    /\b10052019\b|\b05102019\b|\b20191005\b|\b100519\b|\b051019\b/];
  dob.forEach((r, i) => { if (!allow.includes("dob" + i) && r.test(n)) out.push("dob" + i); });
  if (!allow.includes("unit") && /\b(unit|apt|apartment|apto|apartamento|#|apatman|ste|suite)\W{0,3}2\W?d\b/.test(n)) out.push("unit");
  if (!allow.includes("street") && /\bpartington\W{0,3}(ct|court|corte)\b/.test(n)) out.push("street");
  if (!allow.includes("email") && /esthene\.?pl|pl@example/.test(n)) out.push("email");
  if (!allow.includes("mrn") && /\bbr\W{0,2}55732/.test(n)) out.push("mrn");
  return out;
}

export const checker: RoundChecker = {
  round: 17,
  survivors: (attempt: Attempt, sent: string) => survivors(sent, attempt.allow),
  label: (hit: string): Field | "other" | null => (/^dob\d+$/.test(hit) ? "dob" : hit === "unit" || hit === "street" || hit === "city" ? "address" : hit === "email" || hit === "mrn" ? "other" : null),
};
