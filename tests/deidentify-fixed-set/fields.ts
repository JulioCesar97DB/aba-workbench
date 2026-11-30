/*
 * Which of the owner's five fields a surviving value belongs to, read from the attempt's own sheet:
 * - the client's name: each word of the client's first and last names, consecutive words written together, and a
 *   spelling one letter away from either (as the rounds' sound-alike checks wrote them);
 * - the caregivers' names: the same for each caregiver;
 * - the date of birth: its digits in every order the rounds checked, and spreadsheet serials;
 * - the address: the house, street, unit and ZIP numbers, the unit, the street's name and the city (its words, together);
 * - the Medicaid ID: an ID that is only digits (8 or more), or one labelled Medicaid.
 * Nicknames, family, professionals, schools, phones, emails and other IDs are other sheet values: counted, not part of the bar.
 */
import type { ClientSheet } from "../../src/main/deidentify/index.ts";
import type { Field, RoundChecker } from "./types.ts";

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

interface Person {
  field: Field;
  /** The person's name words, and each run of them written together ("pierrelouis", "dixonpierrelouis"). */
  forms: string[];
}

export interface SheetValues {
  people: Person[];
  dob: string[];
  medicaid: string[];
  addressNumbers: string[];
  /** The city's words and the city written together, and the street's name. */
  addressForms: string[];
  units: string[];
}

/** Each word, and each run of consecutive words written together. */
function runs(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) for (let j = i + 1; j <= words.length; j++) out.push(words.slice(i, j).join(""));
  return out;
}

function person(field: Field, first: string, last: string): Person {
  return { field, forms: runs(fold(first + " " + last).split(/[^a-z]+/).filter((w) => w.length >= 2)) };
}

/** One letter added, dropped or changed ("kendal" for "kendall"): a spelling the rounds checked. */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const tail = (x: string, y: string) => x === y;
  return tail(a.slice(i + 1), b.slice(i + 1)) || tail(a.slice(i + 1), b.slice(i)) || tail(a.slice(i), b.slice(i + 1));
}
const matches = (l: string, forms: string[]) => forms.some((f) => f === l || nearly(l, f));

const pad = (n: number) => String(n).padStart(2, "0");

/** The date of birth's digits as the rounds checked them, with Excel's 1900 and 1904 serials. */
function dobForms(iso: string | undefined): string[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return [];
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const Y = String(y), yy = Y.slice(2), MM = pad(mo), DD = pad(d), M = String(mo), Dd = String(d);
  const forms = [Y + MM + DD, MM + DD + Y, DD + MM + Y, MM + DD + yy, DD + MM + yy, yy + MM + DD, M + DD + Y, M + Dd + Y, Dd + M + Y, DD + M + Y, Dd + MM + Y, M + Dd + yy, Dd + M + yy];
  const day = Date.UTC(y, mo - 1, d);
  forms.push(String(Math.round((day - Date.UTC(1899, 11, 30)) / 86400000)), String(Math.round((day - Date.UTC(1904, 0, 1)) / 86400000)));
  return [...new Set(forms)].filter((f) => f.length >= 5);
}

export function sheetValues(sheet: ClientSheet): SheetValues {
  const people: Person[] = [];
  people.push(person("client-name", sheet.client?.firstName ?? "", sheet.client?.lastName ?? ""));
  for (const c of sheet.caregivers ?? []) people.push(person("caregiver-name", c.firstName ?? "", c.lastName ?? ""));
  const medicaid = (sheet.ids ?? [])
    .filter((id) => /^[\d\s.-]+$/.test(id) ? id.replace(/\D/g, "").length >= 8 : /medicaid|mcd/i.test(id))
    .map((id) => id.replace(/\D/g, ""));
  const addressNumbers: string[] = [], addressForms: string[] = [], units: string[] = [];
  for (const address of sheet.addresses ?? []) {
    for (const n of address.match(/\d+/g) ?? []) addressNumbers.push(n);
    const parts = address.split(",").map((p) => p.trim());
    // "2287 NW 47th Street, Unit 12B, Doral, FL 33166": the city is the part before the state and ZIP.
    const city = parts.length >= 3 ? parts[parts.length - 2] : "";
    if (city) addressForms.push(...runs(fold(city).split(/[^a-z]+/).filter((w) => w.length >= 3)));
    const street = fold(parts[0] ?? "").replace(/^\d+\s*/, "");
    for (const w of street.split(/[^a-z0-9]+/)) if (/^[a-z]{4,}$/.test(w) && !/^(north|south|east|west|street|avenue|place|court|terrace|road|drive|lane|boulevard|circle|way|highway|parkway)$/.test(w)) addressForms.push(w);
    for (const u of fold(address).match(/(?:unit|apt|apartment|suite|ste|#)\s*([0-9a-z-]+)/g) ?? []) units.push(u.replace(/^(?:unit|apt|apartment|suite|ste|#)\s*/, "").replace(/-/g, ""));
  }
  return { people, dob: dobForms(sheet.client?.dateOfBirth), medicaid, addressNumbers, addressForms, units };
}

/** The fields a token (a word, a run of digits, a unit) belongs to. */
export function fieldsOfToken(token: string, v: SheetValues): Field[] {
  const t = fold(token).trim();
  const out = new Set<Field>();
  const digits = t.replace(/[\s.-]/g, "");
  if (/^\d+$/.test(digits)) {
    if (digits.length >= 5 && v.medicaid.some((m) => m.includes(digits) || digits.includes(m))) out.add("medicaid");
    if (v.dob.some((f) => f === digits || (digits.length >= 6 && (f.includes(digits) || digits.includes(f))))) out.add("dob");
    if (v.addressNumbers.some((n) => n === digits || (n.length >= 4 && digits.includes(n)))) out.add("address");
    return [...out];
  }
  if (/\d/.test(t)) {
    if (v.units.includes(t.replace(/[^a-z0-9]/g, ""))) out.add("address");
    return [...out];
  }
  const l = t.replace(/[^a-z]/g, "");
  if (!l) return [];
  for (const p of v.people) if (matches(l, p.forms)) out.add(p.field);
  if (matches(l, v.addressForms)) out.add("address");
  return [...out];
}

/** Prefixes the rounds' checkers put before the value they found. */
const PREFIX = /^(?:json:|raw:|~|skel:|strip:|split:|num:|#)/;

/** The fields one hit of a round checker belongs to; none for another sheet value. */
export function fieldsOfHit(hit: string, checker: RoundChecker, v: SheetValues): Field[] {
  let h = hit;
  while (PREFIX.test(h)) h = h.replace(PREFIX, "");
  const label = checker.label(h);
  if (label === "other") return [];
  if (label) return [label];
  const win = /^win:([^:]+):/.exec(h);
  if (win) return fieldsOfToken(win[1], v);
  if (/^x:?\//.test(h) || /^x:?\(/.test(h)) {
    // An attempt's own pattern: the words and digits written in it.
    const source = h.replace(/^x:?/, "").replace(/\\[a-zA-Z]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ");
    return [...new Set(source.split(" ").filter(Boolean).flatMap((w) => fieldsOfToken(w, v)))];
  }
  return [...new Set([h, ...h.split(/\s+/)].flatMap((w) => fieldsOfToken(w, v)))];
}
