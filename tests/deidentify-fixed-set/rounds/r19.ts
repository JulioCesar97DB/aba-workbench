/*
 * Review round 19's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r19/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-19.json.gz.
 */
/* eslint-disable no-control-regex, no-useless-escape -- the round's regular expressions, kept exactly as it ran them */
import type { Attempt, Field, RoundChecker } from "../types.ts";

const NAME_WORDS = ["abril","patience","janvier","constantino","pachi","abi","florida","yanelis","ruiz","wilfrid","fito","june","juju","constant","kon","clotilde","saint","fleur","clo","virginia","vivi","odette","saulnier","ivan","lord","keisha","dunn","rafael","mullen","marjorie","brigance","esther","achenbach","jean","robert","beery","lourdes","peabody","dakota","bracken","toussaint","ficticia","kominote"];
const DIGITS = ["7865550198","5550198","50934127788","34127788","8803125579","03125579","0612894","551208","1045","33034"];
const SEP = String.fromCharCode(1);
const NAMED: Record<string,string> = { period: ".", sol: "/", hyphen: "-", minus: "-", dash: "-", colon: ":", comma: ",", lpar: "(", rpar: ")", num: "#", commat: "@", lowbar: "_", plus: "+", excl: "!", quest: "?", semi: ";", equals: "=", apos: "'", amp: "&", lt: "<", gt: ">", quot: '"' };
const UNI4 = new RegExp(String.fromCharCode(92,92) + "u([0-9a-fA-F]{4})", "g");
function decodeAll(s: string): string {
  let t = s;
  for (let k = 0; k < 3; k++) {
    t = t
      .replace(/&#x([0-9a-f]+);?/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return m; } })
      .replace(/&#(\d+);?/g, (m, d) => { try { return String.fromCodePoint(+d); } catch { return m; } })
      .replace(/&([a-z])(acute|grave|circ|uml|tilde|cedil|ring|slash);?/gi, "$1")
      .replace(/&([A-Za-z][A-Za-z0-9]*);/g, (m, n) => NAMED[n] ?? NAMED[n.toLowerCase()] ?? "")
      .replace(UNI4, (m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
  }
  return t;
}
const PH = /\[[A-Z][A-Z0-9 ]*\]/g;
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const strip = (p: string) => p.replace(/<[^<>]*>/g, "").replace(/&[A-Za-z][A-Za-z0-9]*;?/g, "").replace(/[{}*_~^=\\|\x60\x00-\x08\x0b-\x1f\x7f-\x9f\xad\u{2028}\u{2029}\u{200b}-\u{200f}\u{2060}-\u{2064}\u{feff}\u{e000}-\u{f8ff}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu, "");
function survivors(sent: string, allow: string[] = []): string[] {
  const out: string[] = [];
  const parts = sent.split(PH);
  const dec = parts.map((p) => fold(decodeAll(p)));
  const stripped = dec.map(strip);
  for (const w of NAME_WORDS) {
    if (allow.includes(w)) continue;
    const re = new RegExp("(^|[^a-z])" + w + (w.length <= 4 ? "(s|'s)?" : "(s|es|'s)?") + "([^a-z]|$)");
    if (stripped.some((p) => re.test(p))) { out.push(w); continue; }
    if (w.length >= 6 && stripped.some((p) => p.replace(/[^a-z]/g, "").includes(w))) out.push("skel:" + w);
  }
  const lines = fold(decodeAll(sent)).split(/\n/);
  for (const w of NAME_WORDS) {
    if (allow.includes(w) || w.length < 5) continue;
    for (let k = 2; k <= w.length - 2; k++) {
      const pre = w.slice(0, k), suf = w.slice(k);
      const i = lines.findIndex((l) => new RegExp("(^|[^a-z])" + pre + "[-\u{ad}\u{2010}]\\s*$", "u").test(l));
      if (i >= 0 && lines.slice(i + 1, i + 8).some((l) => new RegExp("^\\s*" + suf + "([^a-z]|$)").test(l))) { out.push("split:" + w); break; }
    }
  }
  const digitParts = stripped.map((p) => p.replace(/o/g, "0").replace(/[l]/g, "1").replace(/\D/g, ""));
  for (const x of DIGITS) {
    if (allow.includes(x)) continue;
    if (x.length >= 7) {
      for (let i = 0; i + 5 <= x.length; i++) { const win = x.slice(i, i + 5); if (digitParts.some((p) => p.includes(win))) { out.push("win:" + x + ":" + win); break; } }
    } else if (stripped.some((p) => new RegExp("(^|\\D)" + x + "(\\D|$)").test(p.replace(/(\d)[ .\-\u{a0}\u{2009}]+(?=\d)/gu, "$1")))) out.push("num:" + x);
  }
  const n = stripped.join(" " + SEP + " ");
  const MON = "(january|jan|enero|ene|janvier|janv|janvye|jen)";
  const dob = [
    /\b0?1\s*[\/.\-]\s*0?9\s*[\/.\-]\s*(20)?21\b/, /\b0?9\s*[\/.\-]\s*0?1\s*[\/.\-]\s*(20)?21\b/, /\b2021\s*[\/.\-]?\s*0?1\s*[\/.\-]?\s*0?9\b/,
    new RegExp("\\b(9|09|9th|nueve|nef|nèf|neuf|nine|ninth)\\s*(th|th of|de|of)?\\s*" + MON + "\\b"),
    new RegExp("\\b" + MON + "\\.?\\s*(the\\s*)?(0?9)(th)?\\b"),
    new RegExp("\\b" + MON + "\\w*\\.?[ ,.\\-\\/']*(de |del |of )?(2021|'21|dos mil veintiuno)\\b"), /\b0?1\s*\/\s*2021\b/,
    /\b01092021\b|\b09012021\b|\b20210109\b|\b010921\b|\b090121\b|\b44205\b/, /\b0?9\s*[.\/\-]\s*i\s*[.\/\-]\s*(20)?21\b/];
  dob.forEach((r, i) => { if (!allow.includes("dob" + i) && r.test(n)) out.push("dob" + i); });
  if (!allow.includes("unit") && /\b(unit|apt|apartment|apto|apartamento|#|apatman|inite|ste|suite)\W{0,3}3\W?d\b/.test(n)) out.push("unit");
  if (!allow.includes("street") && /\b9\s*(th|na|e)?\.?\W{0,3}(ave|avenue|avenida|av)\b|\bnw\W{0,3}9(th)?\W/.test(n)) out.push("street");
  if (!allow.includes("email") && /florida\.?constantino|constantino@example|@example\.net/.test(n)) out.push("email");
  if (!allow.includes("mrn") && /\bjm\W{0,2}[5s][5s][1l][2z][0o][8b]/.test(n)) out.push("mrn");
  if (!allow.includes("city") && /florida\W*city|fla\W*city/.test(n)) out.push("city");
  return out;
}

export const checker: RoundChecker = {
  round: 19,
  survivors: (attempt: Attempt, sent: string) => survivors(sent, attempt.allow),
  label: (hit: string): Field | "other" | null => (/^dob\d+$/.test(hit) ? "dob" : hit === "unit" || hit === "street" || hit === "city" ? "address" : hit === "email" || hit === "mrn" ? "other" : null),
};
