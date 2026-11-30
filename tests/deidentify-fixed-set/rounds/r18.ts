/*
 * Review round 18's leak checker, ported unchanged from the round's harness (harnesses/reviewers/r18/harness.ts in the
 * T9 handoff): the forms of its invented sheet's values that it looked for in a de-identified text. Only the code that reads
 * the sent text is here; the round's sheets and attempts are in fixtures/deidentify-fixed-set/round-18.json.gz.
 */
/* eslint-disable no-control-regex, no-misleading-character-class, no-useless-escape -- the round's regular expressions, kept exactly as it ran them */
import type { Attempt, Field, RoundChecker } from "../types.ts";

const NAME_WORDS = ["carolina","djenika","kaufman","dimanche","kaki","avril","hector","domingo","rosario","woodley","mirlande","mimi","yolanda","yoli","gwendolyn","gesell","ramon","woodcock","fabiola","boehm","marcus","griffiths","nadine","secord","wisly","gilliam","ileana","rossetti","kerline","zimmerman","naranja","homestead","lakou"];
const DIGITS = ["3055550143","5550143","50947216630","47216630","7719305528","19305528","3048817","40926","14820","33033"];
const SEP = String.fromCharCode(1);
const bytesToUtf8 = (b: number[]) => { try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(b)); } catch { return String.fromCharCode(...b); } };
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
      .replace(/(?:=[0-9A-F]{2})+/g, (m) => bytesToUtf8(m.split("=").filter(Boolean).map((h) => parseInt(h, 16))))
      .replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
  }
  return t;
}
const PH = /\[[A-Z][A-Z0-9 ]*\]/g;
const SMALLCAPS: Record<string,string> = { "ᴀ":"a","ʙ":"b","ᴄ":"c","ᴅ":"d","ᴇ":"e","ꜰ":"f","ɢ":"g","ʜ":"h","ɪ":"i","ᴊ":"j","ᴋ":"k","ʟ":"l","ᴍ":"m","ɴ":"n","ᴏ":"o","ᴘ":"p","ʀ":"r","ꜱ":"s","ᴛ":"t","ᴜ":"u","ᴠ":"v","ᴡ":"w","ʏ":"y","ᴢ":"z","а":"a","е":"e","о":"o","р":"p","с":"c","і":"i","к":"k","м":"m","н":"h","т":"t","х":"x","у":"y","ı":"i","ℓ":"l" };
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").replace(/./gu, (c) => SMALLCAPS[c] ?? SMALLCAPS[c.toLowerCase()] ?? c).toLowerCase();
const strip = (p: string) => p.replace(/<[^<>]*>/g, "").replace(/&[A-Za-z][A-Za-z0-9]*;?/g, "").replace(/\\[a-z]+-?\d* ?/g, "").replace(/[{}*_~^=\\|\x60\x00-\x08\x0b-\x1f\x7f-\x9f\xad\u{2028}\u{2029}\u{200b}-\u{200f}\u{2060}-\u{2064}\u{feff}\u{e000}-\u{f8ff}\u{fe00}-\u{fe0f}\u{2800}\u{3164}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{180e}\u{34f}\u{61c}\u{fff9}-\u{fffb}\u{e0000}-\u{e007f}\u{115f}\u{1160}\u{ffa0}]/gu, "");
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
  // A name word cut at a line end by a hyphen and finished on a later line (a page marker or a running header between).
  const lines = fold(decodeAll(sent)).split(/\n/);
  for (const w of NAME_WORDS) {
    if (allow.includes(w) || w.length < 5) continue;
    for (let k = 2; k <= w.length - 2; k++) {
      const pre = w.slice(0, k), suf = w.slice(k);
      const i = lines.findIndex((l) => new RegExp("(^|[^a-z])" + pre + "[-\u{ad}\u{2010}]\s*$", "u").test(l));
      if (i >= 0 && lines.slice(i + 1, i + 8).some((l) => new RegExp("^\s*" + suf + "([^a-z]|$)").test(l))) { out.push("split:" + w); break; }
    }
  }
  const digitParts = stripped.map((p) => p.replace(/o/g, "0").replace(/[l|]/g, "1").replace(/\D/g, ""));
  for (const x of DIGITS) {
    if (allow.includes(x)) continue;
    if (x.length >= 7) {
      for (let i = 0; i + 5 <= x.length; i++) { const win = x.slice(i, i + 5); if (digitParts.some((p) => p.includes(win))) { out.push("win:" + x + ":" + win); break; } }
    } else if (stripped.some((p) => new RegExp("(^|\\D)" + x + "(\\D|$)").test(p.replace(/(\d)[ .\-\u{a0}\u{2009}]+(?=\d)/gu, "$1")))) out.push("num:" + x);
  }
  const n = stripped.join(" " + SEP + " ");
  const MON = "(april|abril|avril|avr|apr|abr)";
  const dob = [
    /\b0?4\s*[\/.\-]\s*17\s*[\/.\-]\s*(20)?20\b/, /\b17\s*[\/.\-]\s*0?4\s*[\/.\-]\s*(20)?20\b/, /\b2020\s*[\/.\-]?\s*0?4\s*[\/.\-]?\s*17\b/,
    new RegExp("\\b(17|17th|diecisiete|diset|dis-set|dix-sept|seventeen|seventeenth|dezessete)\\s*(th|th of|de|of|d')?\\s*" + MON + "\\b"),
    new RegExp("\\b" + MON + "\\.?\\s*(the\\s*)?(17)(th)?\\b"),
    new RegExp("\\b" + MON + "\\w*\\.?[ ,.\\-\\/']*(de |del |of )?(2020|'20|dos mil veinte)\\b"), /\b0?4\s*\/\s*2020\b/,
    /\b04172020\b|\b17042020\b|\b20200417\b|\b041720\b|\b170420\b|\b43938\b/, /\b17\s*[.\/\-]\s*iv\s*[.\/\-]\s*(20)?20\b|\biv\s*[.\/\-]\s*17\s*[.\/\-]\s*(20)?20\b/];
  dob.forEach((r, i) => { if (!allow.includes("dob" + i) && r.test(n)) out.push("dob" + i); });
  if (!allow.includes("unit") && /\b(unit|apt|apartment|apto|apartamento|#|apatman|inite|ste|suite|lot)\W{0,3}7\W?c\b/.test(n)) out.push("unit");
  if (!allow.includes("street") && /\b288\s*(th|e|vo)?\.?\W{0,3}(st|street|calle|ri|rue|terrace|ter)\b|\b(calle|ri|rue)\s+288\b|\bsw\W{0,3}288/.test(n)) out.push("street");
  if (!allow.includes("email") && /avril\.?dimanche|dimanche@example|@example\.org/.test(n)) out.push("email");
  if (!allow.includes("mrn") && /\bhm\W{0,2}[4a][0o][9g][2z][6b]/.test(n)) out.push("mrn");
  return out;
}

export const checker: RoundChecker = {
  round: 18,
  survivors: (attempt: Attempt, sent: string) => survivors(sent, attempt.allow),
  label: (hit: string): Field | "other" | null => (/^dob\d+$/.test(hit) ? "dob" : hit === "unit" || hit === "street" || hit === "city" ? "address" : hit === "email" || hit === "mrn" ? "other" : null),
};
