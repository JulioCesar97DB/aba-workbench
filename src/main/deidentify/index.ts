/*
 * De-identification, main process only: see docs/deidentification.md.
 */
export { deidentify, Deidentifier, type DeidentifyOptions, type DeidentifyResult, type Finding, type MapEntry, type Possible, type RestoreMap } from "./deidentify.ts";
export { DEFAULT_TIMEOUT_MS, DEFAULT_WORKER_SCRIPT, DeidentifyThread, type DeidentifyState, type ThreadOptions } from "./off-thread.ts";
export { reidentify, reidentifyJson, type ReidentifyResult, type Restored, type Unrestored } from "./reidentify.ts";
export { BRACKETED, isLabelLike, labelKey, PLACEHOLDER_WORDS } from "./placeholders.ts";
export { looksRawOrEncoded, RawInputError, type RawCheck, type RawReason } from "./raw-input.ts";
export type { ClientSheet, FoundKind, PersonGroup, SheetPerson } from "./sheet.ts";
