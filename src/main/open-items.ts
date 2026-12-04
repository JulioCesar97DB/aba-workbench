import { cleanSheet, MAX_SHEET_LIST, MAX_SHEET_VALUE_LENGTH, type ClientSheet } from "../shared/client-sheet.ts";
import { CLIENT_NAME_FIELDS, CLIENT_SHEET_PART, isNameLike, OPEN_ITEM_LIMITS, openItemDisplay, type AnswerKind, type AnswerNote, type ClientNameField } from "../shared/open-items.ts";
import type { CaseData } from "./case-file.ts";
import { removeAnsweredEntry, setOpenItemAnswer, storedOpenItem, writeAnswerToMap } from "./case-map.ts";
import { clientSheetOf, setClientSheet } from "./client-sheet.ts";

/*
 * Her answer to an open item (item 155, owner's decisions of 2026-12-04), in one change of the
 * case: the answer is recorded on the item as hers, and when the item is about a value of the
 * map, the answer becomes that value, marked as hers. When it is about the client's name, the
 * client sheet takes the name she chose (only a name: never "Yes", "Not sure" or a full name),
 * and every other name the item offered (and the name the sheet held before) joins the
 * client's nicknames, so the de-identification the sheet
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

/**
 * Whether a typed or chosen value may become the client's name in the sheet (review of item 155, M1): a choice the item
 * offered or a typed value, that is a name (isNameLike), and, for a first or preferred name, not a full name (no word of the
 * sheet's last name in it).
 */
export function nameAnswerOk(sheet: ClientSheet, field: ClientNameField, kind: AnswerKind, value: string, choices: readonly string[]): boolean {
  if (!isNameLike(value)) return false;
  if (kind === "choice" && !choices.some((choice) => fold(choice) === fold(value))) return false;
  if (field !== "lastName") {
    const surname = new Set((sheet.client.lastName ?? "").split(/[\s-]+/).map(fold).filter((word) => word !== ""));
    if (value.split(/[\s-]+/).some((word) => surname.has(fold(word)))) return false;
  }
  return true;
}

/** Each part's editing pass, by part: the open items' and the part an answer writes. */
export type AnswerEditing = Partial<Record<string, number | null>>;

/**
 * Answers an open item, in one change of the case: the case as changed, the open items' version written, and the version of
 * each part it wrote (`versions`, for her editing passes: answers given in one sitting land in one version of each part, S4).
 * Her answer is always recorded on the item; when its value cannot be written where the item points (not a name, too long, no
 * longer in the map), it stays on the item only and says why (M1, M2). A new answer or "Change" takes back the entry an earlier
 * answer added to a list (S2).
 */
export function answerOpenItem(
  data: CaseData,
  itemId: string,
  input: OpenItemAnswerInput | null,
  editing: AnswerEditing,
  now: string,
): { data: CaseData; version: number; versions: Record<string, number> } | "item-not-found" {
  const before = storedOpenItem(data, itemId);
  if (!before) return "item-not-found";
  const shown = openItemDisplay(before);
  const target = shown.target;
  const versions: Record<string, number> = {};
  const pass = (part: string) => versions[part] ?? editing[part] ?? null;
  let next = data;
  const valued = input !== null && (input.kind === "choice" || input.kind === "typed");
  const value = valued ? input.value.trim().slice(0, OPEN_ITEM_LIMITS.answer) : "";

  const earlier = shown.answer;
  if (target && target.part !== CLIENT_SHEET_PART && earlier?.wrote === "map" && earlier.value !== value) {
    const taken = removeAnsweredEntry(next, target, earlier.value, pass(target.part), now);
    if (taken) {
      next = taken.data as CaseData;
      versions[target.part] = taken.version;
    }
  }

  let wrote: "map" | "sheet" | null = null;
  let note: AnswerNote | null = null;
  // About the client's name, with no names to choose from: kept on the item, never written, never sent (check of fa4f977).
  if (valued && value !== "" && !target && shown.aboutName) note = "name-kept";
  if (valued && value !== "" && target) {
    if (target.part === CLIENT_SHEET_PART) {
      const field = target.field as ClientNameField;
      const sheet = clientSheetOf(next);
      if (!nameAnswerOk(sheet, field, input.kind, value, shown.choices)) note = "not-a-name";
      else {
        const changed = sheetWithChosenName(sheet, field, value, shown.choices);
        if (changed) next = setClientSheet(next, changed, now) ?? next;
        wrote = "sheet";
      }
    } else {
      const written = writeAnswerToMap(next, target, value, pass(target.part), now);
      if (typeof written === "object") {
        next = written.data as CaseData;
        versions[target.part] = written.version;
        wrote = "map";
      } else if (written === "unchanged") wrote = "map";
      else note = written;
    }
  }

  const answer = input === null ? null : { kind: input.kind, value, wrote, note };
  const saved = setOpenItemAnswer(next, itemId, answer, editing.openItems ?? null, now);
  if (saved === "item-not-found") return saved;
  versions.openItems = saved.version;
  return { data: saved.data as CaseData, version: saved.version, versions };
}
