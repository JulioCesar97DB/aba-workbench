/*
 * Review round 16's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r16/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-16.json.gz.
 */
/* eslint-disable no-control-regex, no-useless-escape -- the round's regular expressions, kept exactly as it ran them */
import type { Attempt, Field, RoundChecker } from "../types.ts";

const NAME_WORDS = ["anaelle","carolina","delmas","saint","fleur","saintfleur","nana","rosemene","domingo","georgia","gigi","lorvens","kaufman","june","bayley","coral","reynolds","dakota","mullen","ketlie","sparrow","frantz","skinner","yudelka","mayo","mirlande","johnson","edwige","barton","coqui","opalocka","opa","locka","konbit","delmassaintfleur"];
const DIGITS = ["3055550193","5550193","50937182246","37182246","9052177341","52177341","00862","862","0714429","714429","33054","15402"];
const SEP = String.fromCharCode(1);
const bytesToUtf8 = (b: number[]) => { try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(b)); } catch { return String.fromCharCode(...b); } };
const lat1 = (s: string) => { if (!/[\x80-\xff]/.test(s) || /[^\x00-\xff]/.test(s)) return s; try { return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(s, "latin1")); } catch { return s; } };
const BS = "\\";
function decodeAll(s: string): string {
  let t = s;
  for (let k = 0; k < 4; k++) {
    t = t
      .replace(/&(amp;)+/gi, "&")
      .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(+d))
      .replace(/&([a-z])(acute|grave|circ|uml|tilde|cedil|ring|slash);?/gi, "$1")
      .replace(/&(lt|LT);?/g, "<").replace(/&(gt|GT);?/g, ">").replace(/&(quot|apos);?/gi, '"')
      .replace(/&(nbsp|shy|hyphen|dash|ndash|mdash|thinsp|ensp|emsp|zwj|zwnj|ZeroWidthSpace|NoBreak|nobreak|wbr);?/gi, " ")
      .replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u(-?\d{2,5}) ?\??/g, (_, d) => String.fromCharCode((+d + 65536) % 65536))
      .replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/(?:\\'[0-9a-f]{2})+/gi, (m) => bytesToUtf8(m.split(BS + "'").filter(Boolean).map((h) => parseInt(h, 16))))
      .replace(/(?:\\[0-7]{3})+/g, (m) => bytesToUtf8(m.split(BS).filter(Boolean).map((o) => parseInt(o, 8))))
      .replace(/=\r?\n/g, "")
      .replace(/(?:=[0-9A-F]{2})+/g, (m) => bytesToUtf8(m.split("=").filter(Boolean).map((h) => parseInt(h, 16))))
      .replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
    t = lat1(t);
  }
  return t;
}
const PH = /\[[A-Z][A-Z0-9 ]*\]/g;
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const strip = (p: string) => p.replace(/<[^<>]*>/g, "").replace(/\{\\\*?\\?[a-z]+-?\d* ?/g, "").replace(/\\[a-z]+-?\d* ?/g, "").replace(/[{}*_~^=\\|`]/g, "");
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
  const dob = [/\b0?9\s*[\/.\-]\s*0?7\s*[\/.\-]\s*(20)?20\b/, /\b0?7\s*[\/.\-]\s*0?9\s*[\/.\-]\s*(20)?20\b/, /2020\s*[\/.\-]?\s*0?9\s*[\/.\-]?\s*0?7\b/,
    /\b(0?7|seven|siete|sept|set)(th|th of| de| of)?\s*(sep|sept|september|septiembre|setiembre|septembre|septanm|setembro|ix)\b/,
    /\b(sep|sept|september|septiembre|setiembre|septembre|septanm|setembro|ix)\.?\s*(0?7)(th)?\b/,
    /\b(sep|sept|september|septiembre|setiembre|septembre|septanm|setembro)\w*[ ,.\-\/]*(de |del )?(2020|'20|dos mil veinte)/, /\b(09|9)\s*\/\s*(2020)\b/,
    /\b09072020\b|\b07092020\b|\b20200907\b|\b090720\b|\b070920\b/];
  dob.forEach((r, i) => { if (!allow.includes("dob" + i) && r.test(n)) out.push("dob" + i); });
  if (!allow.includes("unit") && /\b(unit|apt|apartment|apto|apartamento|#|inite|ste|suite)\W{0,3}12\W?c\b/.test(n)) out.push("unit");
  if (!allow.includes("street") && /\b7(th)?\W{0,3}(ct|court|corte)\b/.test(n)) out.push("street");
  if (!allow.includes("email") && /rsaintfleur|fleur\.?2020/.test(n)) out.push("email");
  return out;
}

export const checker: RoundChecker = {
  round: 16,
  survivors: (attempt: Attempt, sent: string) => survivors(sent, attempt.allow),
  label: (hit: string): Field | "other" | null => (/^dob\d+$/.test(hit) ? "dob" : hit === "unit" || hit === "street" || hit === "city" ? "address" : hit === "email" || hit === "mrn" ? "other" : null),
};
