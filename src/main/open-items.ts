import { cleanSheet, MAX_SHEET_LIST, MAX_SHEET_VALUE_LENGTH, type ClientSheet } from "../shared/client-sheet.ts";
import { CLIENT_NAME_FIELDS, CLIENT_SHEET_PART, OPEN_ITEM_LIMITS, openItemDisplay, type AnswerKind, type ClientNameField } from "../shared/open-items.ts";
import type { CaseData } from "./case-file.ts";
import { setOpenItemAnswer, writeAnswerToMap } from "./case-map.ts";
import { clientSheetOf, setClientSheet } from "./client-sheet.ts";

/*
 * Her answer to an open item (item 155, owner's decisions of 2026-12-04), in one change of the
 * case: the answer is recorded on the item as hers, and when the item is about a value of the
 * map, the answer becomes that value, marked as hers. When it is about the client's name, the
 * client sheet takes the name she chose, and every other name the item offered (and the name
 * the sheet held before) joins the client's nicknames, so the de-identification the sheet
 * drives hides every spelling before anything is sent. Nothing else in the sheet changes.
 * Nothing here imports Electron, so it is unit-tested.
 */

export interface OpenItemAnswerInput {
  kind: AnswerKind;
  value: string;
}

const fold = (text: string) => text.normalize("NFC").trim().toLowerCase();

/**
 * The sheet with the client's name field set to `chosen` and the other names among the
 * nicknames (each once, whatever its case), within the sheet's limits. Null when nothing changes.
 */
export function sheetWithChosenName(sheet: ClientSheet, field: ClientNameField, chosen: string, others: readonly string[]): ClientSheet | null {
  const name = chosen.trim().slice(0, MAX_SHEET_VALUE_LENGTH);
  if (name === "") return null;
  const before = (sheet.client[field] ?? "").trim();
  const nicknames = [...(sheet.client.nicknames ?? [])];
  const known = new Set([fold(name), ...nicknames.map(fold), ...CLIENT_NAME_FIELDS.filter((key) => key !== field).map((key) => fold(sheet.client[key] ?? ""))]);
  for (const other of [before, ...others]) {
    const value = other.trim().slice(0, MAX_SHEET_VALUE_LENGTH);
    if (value === "" || known.has(fold(value)) || nicknames.length >= MAX_SHEET_LIST) continue;
    known.add(fold(value));
    nicknames.push(value);
  }
  const next: ClientSheet = { ...sheet, client: { ...sheet.client, [field]: name, nicknames } };
  return JSON.stringify(cleanSheet(next)) === JSON.stringify(cleanSheet(sheet)) ? null : cleanSheet(next);
}

/** Answers an open item: the case as changed, the open items' version written, or "item-not-found". */
export function answerOpenItem(data: CaseData, itemId: string, input: OpenItemAnswerInput | null, editing: number | null, now: string): { data: CaseData; version: number } | "item-not-found" {
  const value = input ? input.value.trim().slice(0, OPEN_ITEM_LIMITS.answer) : "";
  const answer = input === null ? null : { kind: input.kind, value: input.kind === "choice" || input.kind === "typed" ? value : "" };
  const saved = setOpenItemAnswer(data, itemId, answer, editing, now);
  if (saved === "item-not-found") return saved;
  let next = saved.data as CaseData;
  if (answer && (answer.kind === "choice" || answer.kind === "typed") && answer.value !== "") {
    const item = openItemDisplay(saved.item);
    const target = item.target;
    if (target?.part === CLIENT_SHEET_PART) {
      const sheet = sheetWithChosenName(clientSheetOf(next), target.field as ClientNameField, answer.value, item.choices);
      if (sheet) next = setClientSheet(next, sheet, now) ?? next;
    } else if (target) {
      next = (writeAnswerToMap(next, target, answer.value, now)?.data as CaseData | undefined) ?? next;
    }
  }
  return { data: next, version: saved.version };
}
