import type { ClientSheet, SheetPerson } from "../main/deidentify/sheet.ts";

/*
 * The client sheet (T9, PR 2): what the BCBA types, per case, for the app to hide before
 * anything about the case reaches the AI. Its shape is the de-identification core's own
 * (ClientSheet in src/main/deidentify/sheet.ts); this file holds what both sides need:
 * the limits, the clean-up a save applies, the full name the core builds, and the address
 * written as the one line the core reads.
 *
 * The sheet holds real client data and stays on the BCBA's disk, in aba-case.json. Nothing here
 * logs it, puts it in an error, or sends it anywhere. PR 2 stores and edits it only: no
 * request uses it until the wiring (PR 4).
 */

export type { ClientSheet, SheetPerson };

/** The most characters one value holds (a name, an address, a phone, an "other" line). */
export const MAX_SHEET_VALUE_LENGTH = 300;
/** The most values one list holds (nicknames, schools, addresses, phones, emails, IDs, others). */
export const MAX_SHEET_LIST = 50;
/** The most people in one group (caregivers, family, professionals). */
export const MAX_SHEET_PEOPLE = 30;

export type PersonGroupKey = "caregivers" | "family" | "professionals";
export const PERSON_GROUPS: readonly PersonGroupKey[] = ["caregivers", "family", "professionals"];
export type SheetListKey = "schools" | "addresses" | "phones" | "emails" | "ids" | "other";
export const SHEET_LISTS: readonly SheetListKey[] = ["schools", "addresses", "phones", "emails", "ids", "other"];

/** A sheet with nothing in it: what a new case has, and what a version 6 case gains. */
export function emptySheet(): ClientSheet {
  return { client: {} };
}

/** A real calendar date written YYYY-MM-DD, as the core reads the date of birth. */
export function isSheetDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1900 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function cleanValue(value: string | undefined): string | undefined {
  const trimmed = value?.replace(/\s+/gu, " ").trim();
  return trimmed ? trimmed : undefined;
}

function cleanList(values: readonly string[] | undefined): string[] | undefined {
  const kept = (values ?? []).map(cleanValue).filter((value): value is string => value !== undefined);
  return kept.length > 0 ? kept : undefined;
}

/** A person's fields in a fixed order, only those with something in them. */
function cleanPerson(person: SheetPerson): SheetPerson {
  const out: SheetPerson = {};
  const firstName = cleanValue(person.firstName);
  const lastName = cleanValue(person.lastName);
  const nicknames = cleanList(person.nicknames);
  const preferredName = cleanValue(person.preferredName);
  const relation = cleanValue(person.relation);
  if (firstName) out.firstName = firstName;
  if (lastName) out.lastName = lastName;
  if (nicknames) out.nicknames = nicknames;
  if (preferredName) out.preferredName = preferredName;
  if (relation) out.relation = relation;
  return out;
}

/** Whether a person has a name of some kind: a relation alone hides nothing. */
function hasName(person: SheetPerson): boolean {
  return Boolean(person.firstName || person.lastName || person.preferredName || person.nicknames?.length);
}

/**
 * The sheet as it is stored: each value with its spaces folded and trimmed, empty values,
 * lists and people left out, and the keys in a fixed order, so the same sheet is always
 * written the same way. A person with only a relation is kept (the BCBA may be about to type the
 * name); the core skips a person with no name.
 */
export function cleanSheet(sheet: ClientSheet): ClientSheet {
  const client: ClientSheet["client"] = cleanPerson(sheet.client ?? {});
  const dateOfBirth = cleanValue(sheet.client?.dateOfBirth);
  if (dateOfBirth) client.dateOfBirth = dateOfBirth;
  const out: ClientSheet = { client };
  for (const group of PERSON_GROUPS) {
    const people = (sheet[group] ?? []).map(cleanPerson).filter((person) => hasName(person) || person.relation);
    if (people.length > 0) out[group] = people;
  }
  for (const list of SHEET_LISTS) {
    const values = cleanList(sheet[list]);
    if (values) out[list] = values;
  }
  return out;
}

/** Whether a sheet holds nothing to hide. */
export function isEmptySheet(sheet: ClientSheet): boolean {
  const clean = cleanSheet(sheet);
  return Object.keys(clean).length === 1 && Object.keys(clean.client).length === 0;
}

/** How many values a sheet holds, for the line on Documentos ("12 datos"). */
export function countSheetValues(sheet: ClientSheet): number {
  const clean = cleanSheet(sheet);
  const person = (p: SheetPerson) => [p.firstName, p.lastName, p.preferredName].filter(Boolean).length + (p.nicknames?.length ?? 0);
  let count = person(clean.client) + (clean.client.dateOfBirth ? 1 : 0);
  for (const group of PERSON_GROUPS) for (const p of clean[group] ?? []) count += person(p);
  for (const list of SHEET_LISTS) count += clean[list]?.length ?? 0;
  return count;
}

/**
 * The full name the core hides as [CLIENT FULL NAME]: the first name (or, without one, the
 * preferred name) and the last name. Not stored: the core builds it the same way
 * (src/main/deidentify/deidentify.ts), so the form only shows it.
 */
export function fullNameOf(person: SheetPerson): string {
  return [cleanValue(person.firstName) ?? cleanValue(person.preferredName), cleanValue(person.lastName)].filter(Boolean).join(" ");
}

/*
 * Addresses. The core reads each address as one line, "4471 SW 12th Terrace, Apt 3, Miami,
 * FL 33135" (parseAddress in src/main/deidentify/deidentify.ts): the street first, a unit
 * starting with a unit word, the city, and the state with the ZIP code last. The form asks
 * for the parts and stores that line (joinAddress); a stored line is shown in its parts only
 * when they give the very same line back (splitAddress). Any other line (typed by hand in
 * the full-address field, or written by hand in the file) is shown whole, never guessed at.
 */

export interface AddressParts {
  street: string;
  unit: string;
  city: string;
  state: string;
  zip: string;
}

export const EMPTY_ADDRESS: AddressParts = { street: "", unit: "", city: "", state: "", zip: "" };

/** A unit that already starts with a unit word the core knows ("Apt 3", "Suite 200", "#4"). */
const UNIT_WORD = /^(?:(?:apt|apartment|apto|apartamento|unit|suite|ste)(?![\p{L}])|#)/iu;
const ZIP = /^\d{5}(?:-\d{4})?$/u;
const STATE_CODE = /^[A-Z]{2}$/u;

/** The unit as the line holds it: "Apt 3" for a bare "3", as typed when it has its own unit word. */
function unitSegment(unit: string): string {
  return UNIT_WORD.test(unit) ? unit : `Apt ${unit}`;
}

/** The one line the core reads, from the form's parts; "" when every part is empty. */
export function joinAddress(parts: AddressParts): string {
  const [street, unit, city, state, zip] = [parts.street, parts.unit, parts.city, parts.state, parts.zip].map((part) => cleanValue(part) ?? "");
  const last = [state, zip].filter(Boolean).join(" ");
  return [street, unit ? unitSegment(unit) : "", city, last].filter(Boolean).join(", ");
}

/**
 * The form's parts of a stored line, or null when no parts give that very line back: then
 * the form shows it in one full-address field. Lossless by construction: a result is
 * returned only when joinAddress gives back exactly `line`.
 */
export function splitAddress(line: string): AddressParts | null {
  if (line === "") return { ...EMPTY_ADDRESS };
  const segments = line.split(", ");
  const parts: AddressParts = { ...EMPTY_ADDRESS };
  // The state and the ZIP code come off the end: "FL 33135", "33135", "FL".
  const tail = segments.at(-1) ?? "";
  const tailWords = tail.split(" ");
  if (segments.length > 1 || ZIP.test(tail)) {
    if (ZIP.test(tailWords.at(-1) ?? "")) {
      parts.zip = tailWords.pop()!;
      parts.state = tailWords.join(" ");
      segments.pop();
    } else if (STATE_CODE.test(tail)) {
      parts.state = tail;
      segments.pop();
    }
  }
  // A single place with no number ("Miami, FL") is the city: an address typed with no street opens as the BCBA typed it.
  if (segments.length === 1 && !/\d/u.test(segments[0])) {
    parts.city = segments[0];
    if (parts.city.includes(",")) return null;
    return joinAddress(parts) === line ? parts : null;
  }
  parts.street = segments.shift() ?? "";
  if (segments.length > 0 && UNIT_WORD.test(segments[0])) {
    const unit = segments.shift()!;
    // "Apt 3" is shown as "3" when that gives the same line back (joinAddress adds "Apt").
    const bare = unit.startsWith("Apt ") ? unit.slice(4) : unit;
    parts.unit = unitSegment(bare) === unit ? bare : unit;
  }
  if (segments.length > 1) return null;
  parts.city = segments[0] ?? "";
  // A part holding a comma would read as two parts in the core: shown whole instead.
  if (Object.values(parts).some((part) => part.includes(","))) return null;
  return joinAddress(parts) === line ? parts : null;
}

/* What the interface is answered. */

export type ClientSheetReadResult = { outcome: "read"; sheet: ClientSheet } | { outcome: "case-unavailable" };

/** For the card on Documentos: how many values the sheet holds, never what they are. */
export type ClientSheetCountResult = { outcome: "read"; count: number } | { outcome: "case-unavailable" };

export type ClientSheetSaveResult =
  | { outcome: "saved"; sheet: ClientSheet }
  | { outcome: "case-unavailable" }
  | { outcome: "not-saved" }
  | { outcome: "case-full" };
