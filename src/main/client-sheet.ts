import { z } from "zod";
import {
  cleanSheet,
  emptySheet,
  isEmptySheet,
  isSheetDate,
  MAX_SHEET_LIST,
  MAX_SHEET_PEOPLE,
  MAX_SHEET_VALUE_LENGTH,
  type ClientSheet,
  countSheetValues,
  type ClientSheetCountResult,
  type ClientSheetReadResult,
  type ClientSheetSaveResult,
} from "../shared/client-sheet.ts";
import type { CaseData } from "./case-file.ts";
import type { CaseLibrary } from "./cases.ts";

/*
 * The client sheet in the case's file (schema version 7; T9, PR 2): what the BCBA types for the
 * app to hide, in the de-identification core's own shape (ClientSheet,
 * src/main/deidentify/sheet.ts). It is saved like the BCBA's session notes: through the case's save
 * queue, durably, and through FailedSaves when a save fails, so "Try again" and a reload
 * keep what the BCBA typed. Each editing pass's earlier sheet goes into its history, as the BCBA
 * standing instructions do (src/main/instructions.ts).
 *
 * It holds real client data and only ever sits on the BCBA's disk. Nothing here logs it or puts any
 * of it in an error message: a refusal says what was wrong in general words only. No request
 * reads it yet (the wiring is PR 4). Nothing here imports Electron, so it is unit-tested.
 */

/** Saves closer together than this are one editing pass: one entry in the history. */
export const SHEET_EDITING_PASS_MS = 10 * 60 * 1000;
/** Earlier sheets kept: as many as the BCBA's standing instructions keep (MAX_HISTORY in instructions.ts). */
export const MAX_SHEET_HISTORY = 1000;

const TimestampSchema = z.iso.datetime();
const ValueSchema = z.string().max(MAX_SHEET_VALUE_LENGTH);
const ListSchema = z.array(ValueSchema).max(MAX_SHEET_LIST);
const DateSchema = z.string().refine(isSheetDate);

const PersonShape = {
  firstName: ValueSchema.optional(),
  lastName: ValueSchema.optional(),
  nicknames: ListSchema.optional(),
  preferredName: ValueSchema.optional(),
  relation: ValueSchema.optional(),
};
const ListsShape = {
  schools: ListSchema.optional(),
  addresses: ListSchema.optional(),
  phones: ListSchema.optional(),
  emails: ListSchema.optional(),
  ids: ListSchema.optional(),
  other: ListSchema.optional(),
};

/** A sheet as stored: a key a later version adds is kept, like everywhere else in the file. */
const StoredPersonSchema = z.looseObject(PersonShape);
export const StoredSheetSchema = z.looseObject({
  client: z.looseObject({ ...PersonShape, dateOfBirth: DateSchema.optional() }),
  caregivers: z.array(StoredPersonSchema).max(MAX_SHEET_PEOPLE).optional(),
  family: z.array(StoredPersonSchema).max(MAX_SHEET_PEOPLE).optional(),
  professionals: z.array(StoredPersonSchema).max(MAX_SHEET_PEOPLE).optional(),
  ...ListsShape,
});

/** A sheet as the interface sends it: only the core's keys, nothing else. */
const PersonInputSchema = z.strictObject(PersonShape);
const SheetInputSchema = z.strictObject({
  client: z.strictObject({ ...PersonShape, dateOfBirth: DateSchema.optional() }),
  caregivers: z.array(PersonInputSchema).max(MAX_SHEET_PEOPLE).optional(),
  family: z.array(PersonInputSchema).max(MAX_SHEET_PEOPLE).optional(),
  professionals: z.array(PersonInputSchema).max(MAX_SHEET_PEOPLE).optional(),
  ...ListsShape,
});

/** The sheet's place in the file: the sheet, when it was last saved, and the earlier sheets. */
export const StoredClientSheetSchema = z.looseObject({
  sheet: StoredSheetSchema,
  /** Absent until the BCBA first saves it (a new case, or one migrated from version 6). */
  updatedAt: TimestampSchema.optional(),
  /** Earlier sheets, oldest first, each with the time it was last saved. */
  history: z.array(z.looseObject({ sheet: StoredSheetSchema, savedAt: TimestampSchema })).max(MAX_SHEET_HISTORY),
});

export type StoredClientSheet = z.infer<typeof StoredClientSheetSchema>;
type StoredSheet = StoredClientSheet["sheet"];

/** A new case's sheet, and what a version 6 case gains: nothing in it, no history. */
export function emptyStoredSheet(): StoredClientSheet {
  return { sheet: emptySheet() as StoredSheet, history: [] };
}

const SHEET_KEYS = new Set(["client", "caregivers", "family", "professionals", "schools", "addresses", "phones", "emails", "ids", "other"]);
const CLIENT_KEYS = new Set(["firstName", "lastName", "nicknames", "preferredName", "relation", "dateOfBirth"]);

/** The keys of `value` this version does not know, with their values. */
function unknownOf(value: Record<string, unknown>, known: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !known.has(key)));
}

/** A refusal of what the interface sent. Its message never holds any of the sheet's values. */
export class SheetInputError extends Error {}

/**
 * Reads what the interface sent (the sheet as JSON text) into a clean sheet. Throws a
 * SheetInputError, in general words, for anything else.
 */
export function sheetInput(text: unknown): ClientSheet {
  if (typeof text !== "string" || text.length > 2_000_000) throw new SheetInputError("Refused: the client sheet must be JSON text.");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SheetInputError("Refused: the client sheet must be JSON text.");
  }
  const parsed = SheetInputSchema.safeParse(json);
  // Never zod's own message: it can quote a value.
  if (!parsed.success) throw new SheetInputError("Refused: the client sheet is not in the shape the app saves.");
  return cleanSheet(parsed.data as ClientSheet);
}

/** The sheet the case holds (an empty one if, somehow, it has none). */
export function clientSheetOf(data: CaseData): ClientSheet {
  return (data.clientSheet?.sheet as ClientSheet | undefined) ?? emptySheet();
}

/**
 * The case with its sheet replaced by `next`; null when nothing changed. The earlier sheet
 * joins the history when a new editing pass starts. Keys a later version added to the stored
 * sheet, or to its client, are kept.
 */
export function setClientSheet(data: CaseData, next: ClientSheet, now: string): CaseData | null {
  const stored = data.clientSheet ?? emptyStoredSheet();
  const current = stored.sheet;
  const unknownKeys = unknownOf(current, SHEET_KEYS);
  const unknownClientKeys = unknownOf(current.client, CLIENT_KEYS);
  const sheet = { ...next, client: { ...next.client, ...unknownClientKeys }, ...unknownKeys } as StoredSheet;
  if (JSON.stringify(sheet) === JSON.stringify(current)) return null;
  const newPass = !stored.updatedAt || Date.parse(now) - Date.parse(stored.updatedAt) >= SHEET_EDITING_PASS_MS;
  let history = stored.history;
  if (newPass && stored.updatedAt && !isEmptySheet(current as ClientSheet)) history = [...history, { sheet: current, savedAt: stored.updatedAt }].slice(-MAX_SHEET_HISTORY);
  return { ...data, clientSheet: { ...stored, sheet, updatedAt: now, history } };
}

/** Reads and saves a case's sheet, through the case's save queue (CaseLibrary.changeCase). */
export class ClientSheetService {
  private readonly cases: Pick<CaseLibrary, "changeCase">;

  constructor(cases: Pick<CaseLibrary, "changeCase">) {
    this.cases = cases;
  }

  async read(caseId: unknown): Promise<ClientSheetReadResult> {
    const result = await this.cases.changeCase(caseId, (data) => ({ save: null, value: clientSheetOf(data) }));
    if (result.kind !== "unchanged" && result.kind !== "saved") return { outcome: "case-unavailable" };
    return { outcome: "read", sheet: result.value };
  }

  /** How many values the sheet holds: all the card on Documentos needs, so no value crosses to the window for it. */
  async count(caseId: unknown): Promise<ClientSheetCountResult> {
    const result = await this.cases.changeCase(caseId, (data) => ({ save: null, value: countSheetValues(clientSheetOf(data)) }));
    if (result.kind !== "unchanged" && result.kind !== "saved") return { outcome: "case-unavailable" };
    return { outcome: "read", count: result.value };
  }

  /**
   * Changes the sheet from the screen before sending ("Ocultar", "¿Algo más que ocultar?"; T9, PR 5): `change` gets the sheet as
   * saved and returns the new one, or null when the text cannot be added (then nothing is saved).
   */
  async change(caseId: string, change: (sheet: ClientSheet) => ClientSheet | null): Promise<"saved" | "not-added" | "not-saved" | "unavailable"> {
    let added = true;
    const result = await this.cases.changeCase(caseId, (data, _folder, now) => {
      const next = change(clientSheetOf(data));
      if (next === null) {
        added = false;
        return { save: null, value: null };
      }
      return { save: setClientSheet(data, cleanSheet(next), now), value: null };
    });
    if (!added) return "not-added";
    if (result.kind === "unavailable") return "unavailable";
    if (result.kind === "failed") return "not-saved";
    return "saved";
  }

  /** Saves the sheet the BCBA typed (JSON text): the whole sheet, as the form holds it. */
  async save(caseId: unknown, text: unknown): Promise<ClientSheetSaveResult> {
    const sheet = sheetInput(text);
    const result = await this.cases.changeCase(caseId, (data, _folder, now) => ({ save: setClientSheet(data, sheet, now), value: null }));
    if (result.kind === "unavailable") return { outcome: "case-unavailable" };
    if (result.kind === "failed") return { outcome: result.outcome };
    return { outcome: "saved", sheet: clientSheetOf(result.data) };
  }
}
