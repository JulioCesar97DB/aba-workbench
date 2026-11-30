import {
  cleanSheet,
  EMPTY_ADDRESS,
  isSheetDate,
  joinAddress,
  MAX_SHEET_LIST,
  MAX_SHEET_PEOPLE,
  MAX_SHEET_VALUE_LENGTH,
  PERSON_GROUPS,
  splitAddress,
  type AddressParts,
  type ClientSheet,
  type PersonGroupKey,
  type SheetPerson,
} from "../../shared/client-sheet.ts";

/*
 * The client sheet's form, as plain data (no React, so it is unit-tested): what each field
 * holds while she types, built from a stored sheet (formOf) and turned back into one
 * (sheetOf). Lists are typed one per line. An address is its parts, or, when the stored
 * line does not split back into the very same parts, the whole line (shared/client-sheet.ts).
 */

export interface PersonForm {
  key: number;
  firstName: string;
  lastName: string;
  preferredName: string;
  /** One per line. */
  nicknames: string;
  relation: string;
}

export type AddressForm = { key: number; mode: "parts"; parts: AddressParts } | { key: number; mode: "full"; line: string };

export type ListField = "schools" | "phones" | "emails" | "ids" | "other";
export const LIST_FIELDS: readonly ListField[] = ["schools", "phones", "emails", "ids", "other"];

export interface SheetForm {
  client: Omit<PersonForm, "key" | "relation"> & {
    /** What the date field holds, as she typed it: it may not be a date the sheet takes (dateOfBirthProblem). */
    dateOfBirth: string;
    /** The last date of birth the sheet takes ("" for none): what is saved while the field holds one it does not. */
    savedDateOfBirth: string;
  };
  caregivers: PersonForm[];
  family: PersonForm[];
  professionals: PersonForm[];
  addresses: AddressForm[];
  schools: string;
  phones: string;
  emails: string;
  ids: string;
  other: string;
}

let nextKey = 1;
/** A key for a new row, so React keeps each row's fields with it when one is removed. */
export function rowKey(): number {
  return nextKey++;
}

export function emptyPerson(): PersonForm {
  return { key: rowKey(), firstName: "", lastName: "", preferredName: "", nicknames: "", relation: "" };
}

export function emptyAddress(): AddressForm {
  return { key: rowKey(), mode: "parts", parts: { ...EMPTY_ADDRESS } };
}

const lines = (values: readonly string[] | undefined) => (values ?? []).join("\n");

function personForm(person: SheetPerson): PersonForm {
  return {
    key: rowKey(),
    firstName: person.firstName ?? "",
    lastName: person.lastName ?? "",
    preferredName: person.preferredName ?? "",
    nicknames: lines(person.nicknames),
    relation: person.relation ?? "",
  };
}

/** The form for a stored sheet. */
export function formOf(sheet: ClientSheet): SheetForm {
  const { key: _key, relation: _relation, ...client } = personForm(sheet.client ?? {});
  void _key;
  void _relation;
  return {
    client: { ...client, dateOfBirth: sheet.client?.dateOfBirth ?? "", savedDateOfBirth: sheet.client?.dateOfBirth ?? "" },
    caregivers: (sheet.caregivers ?? []).map(personForm),
    family: (sheet.family ?? []).map(personForm),
    professionals: (sheet.professionals ?? []).map(personForm),
    addresses: (sheet.addresses ?? []).map((line): AddressForm => {
      const parts = splitAddress(line);
      return parts ? { key: rowKey(), mode: "parts", parts } : { key: rowKey(), mode: "full", line };
    }),
    schools: lines(sheet.schools),
    phones: lines(sheet.phones),
    emails: lines(sheet.emails),
    ids: lines(sheet.ids),
    other: lines(sheet.other),
  };
}

/**
 * Whether the date field holds a date the sheet does not take: the native field gives
 * "0019-03-14" for a year typed with two digits. Such a date is never sent (the main process
 * would refuse the whole sheet): the form says so under the field and keeps her text, and the
 * rest of the sheet saves with the last date it took (setDateOfBirth).
 */
export function dateOfBirthProblem(value: string): boolean {
  return value !== "" && !isSheetDate(value);
}

/** The form with the date field changed: a date the sheet takes, or an emptied field, becomes the one saved. */
export function setDateOfBirth(form: SheetForm, value: string): SheetForm {
  return { ...form, client: { ...form.client, dateOfBirth: value, savedDateOfBirth: dateOfBirthProblem(value) ? form.client.savedDateOfBirth : value } };
}

/** What may be wrong with a list typed one per line: too many lines, or a line too long. */
export function listProblem(text: string): "too-many-lines" | "line-too-long" | null {
  const values = text.split("\n").filter((line) => line.trim() !== "");
  if (values.length > MAX_SHEET_LIST) return "too-many-lines";
  if (values.some((line) => line.trim().length > MAX_SHEET_VALUE_LENGTH)) return "line-too-long";
  return null;
}

/** A list typed one per line, as the sheet holds it: within the limits the main process checks again. */
function listOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim().slice(0, MAX_SHEET_VALUE_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_SHEET_LIST);
}

function personOf(form: Omit<PersonForm, "key" | "relation"> & { relation?: string }): SheetPerson {
  return {
    firstName: form.firstName,
    lastName: form.lastName,
    preferredName: form.preferredName,
    nicknames: listOf(form.nicknames),
    relation: form.relation,
  };
}

/** The sheet the form holds, clean (shared/client-sheet.ts), as it is saved. */
export function sheetOf(form: SheetForm): ClientSheet {
  const sheet: ClientSheet = {
    client: { ...personOf(form.client), dateOfBirth: dateOfBirthProblem(form.client.dateOfBirth) ? form.client.savedDateOfBirth : form.client.dateOfBirth },
    addresses: form.addresses.map((address) => (address.mode === "parts" ? joinAddress(address.parts) : address.line)),
    schools: listOf(form.schools),
    phones: listOf(form.phones),
    emails: listOf(form.emails),
    ids: listOf(form.ids),
    other: listOf(form.other),
  };
  for (const group of PERSON_GROUPS) sheet[group] = form[group].slice(0, MAX_SHEET_PEOPLE).map(personOf);
  delete sheet.client.relation;
  return cleanSheet(sheet);
}

/** What the autosave box holds: the clean sheet as JSON text, so the same sheet is always the same text. */
export function sheetText(form: SheetForm): string {
  return JSON.stringify(sheetOf(form));
}

export type { PersonGroupKey };
