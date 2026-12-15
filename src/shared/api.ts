import type { GenerationEvent } from "../lib/generation-events.ts";
import type { TextAssistInput, TextAssistResult } from "./text-assist.ts";
import type { ClientSheetCountResult, ClientSheetReadResult, ClientSheetSaveResult } from "./client-sheet.ts";
import type { CaseMapSummary, CaseMapView, MapCollection, MapPartId, MapRunRequest, MapUnitId } from "./case-map.ts";
import type { DecidedPart, PlanFocus, PlanInstructionsView, PlanPartId, PlanSummary, PlanView } from "./plan.ts";
import type { ReportSectionId } from "./report-sections.ts";
import type { AiReviewFinding } from "./ai-review.ts";
import type { SendReviewAnswer, SendReviewAnswerResult, SendReviewUpdate, SentSourceResult } from "./send-review.ts";
import type { SectionDetail, SectionRequestInput, SectionSummary } from "./sections.ts";
import type { ExportSummary } from "./assessment-export.ts";
import type { AddPdfsResult, CaseSources, DroppedPdf, FailedSave, NewTextSource, ReadDocumentTablesResult, ReadSourceTextResult, SourceChange, SourceSaveResult } from "./sources.ts";

/*
 * The contract between the interface (renderer) and the main process. The preload
 * exposes exactly these functions as window.aba; the interface has no other way in.
 * Rules for growing it: one narrow function per action, plain data in and out, no
 * generic "invoke", and never a key, a token or a file path the user did not choose.
 */

export interface AppInfo {
  name: string;
  version: string;
  /** Which system's words to use ("Show in Finder", "Show in Explorer"). */
  platform: "mac" | "windows" | "linux";
  /**
   * True when the app runs from the repository (pnpm dev, pnpm preview, the built window
   * tests); false in a packaged app. The interface shows its development screens' links
   * only when it is true.
   */
  developmentBuild: boolean;
}

/**
 * An update of the app (src/main/updates.ts). "ready": Windows has downloaded a newer stable
 * version, which installs when the BCBA closes the app or now ("Actualizar ahora"). "available":
 * the Mac found a newer stable release, which the BCBA downloads from its page.
 */
export type UpdateNotice = { kind: "none" } | { kind: "ready"; version: string } | { kind: "available"; version: string };

export interface UpdateState {
  notice: UpdateNotice;
  /** The BCBA chose "Más tarde": the notice is not shown again in this run (Settings still says it). */
  dismissed: boolean;
  /** "Actualizar ahora" passed its checks and the app is closing to install it. */
  restarting: boolean;
}

/**
 * "Actualizar ahora": "restarting" when the app is closing to install; otherwise why it did
 * not: an AI request is running, a change could not be saved, saving has not finished, or
 * there is no update ready.
 */
export type InstallUpdateResult = { outcome: "restarting" | "ai-running" | "not-saved" | "still-saving" | "not-ready" };

/** The languages the screens can be shown in. The assessment itself is always English. */
export const LANGUAGES = ["en", "es"] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

/** The user's settings, kept by the main process in its own data folder (src/main/settings.ts). */
export interface Settings {
  language: Language;
}

/**
 * Whether the cases folder can be used (src/main/cases-folder.ts): "ready"; the default
 * folder not made yet ("not-created-yet", made with the first case); or a problem the
 * interface explains, offering to choose another folder. "inside-app": the folder is in
 * the app's own install folder, which an update or uninstalling deletes whole (owner's
 * decision, 2026-11-23); it is never read or written.
 */
export type CasesFolderState = "ready" | "not-created-yet" | CasesFolderProblem;
export type CasesFolderProblem = "missing" | "not-a-folder" | "not-allowed" | "not-writable" | "inside-app";

/**
 * A cloud service that syncs the cases folder (src/main/synced-folder.ts). "other": a
 * provider in macOS's ~/Library/CloudStorage that is none of these.
 */
export type SyncService = "OneDrive" | "Google Drive" | "Dropbox" | "iCloud Drive" | "Box" | "other";

export interface CasesFolderInfo {
  /**
   * The folder's full path, to show the user where their cases are (owner's decision,
   * 2026-11-22). Display text only: no function of window.aba accepts a path.
   */
  displayPath: string;
  /** ABA Workbench in the home folder, not a folder chosen in Settings. */
  isDefault: boolean;
  state: CasesFolderState;
  /**
   * The cloud service that syncs this folder, read from its path, or null: Settings warns
   * beside the folder for as long as it is synced (owner's decision 8 of the T9 plan).
   */
  syncedWith: SyncService | null;
}

/** The outcome of choosing the cases folder in the system's dialog. */
export type ChooseCasesFolderResult =
  | { outcome: "chosen"; folder: CasesFolderInfo }
  | { outcome: "cancelled" }
  /** The folder chosen cannot be used; the setting is unchanged. */
  | { outcome: "unusable"; problem: CasesFolderProblem }
  /**
   * The folder is inside the app's own install folder, which an update or uninstalling
   * deletes whole (owner's decision, 2026-11-23); the setting is unchanged.
   */
  | { outcome: "inside-app" }
  /** The folder is usable but the settings file could not be saved; the setting is unchanged. */
  | { outcome: "not-saved" };

/* Cases. Each case is a folder inside the cases folder, holding its data file
 * (aba-case.json, src/main/case-file.ts) and its PDFs. The interface names a case by its
 * id, never by its folder or a path. */

/** A case's id: a version 4 UUID, written in lowercase in its data file. */
export function isCaseId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

/** The client's age, as reports give it: "4 years 2 months". */
export interface ClientAge {
  years: number;
  /** 0 to 11; left out when the user gave only years. */
  months?: number;
}
export const MAX_CLIENT_AGE_YEARS = 120;

export const MAX_CASE_LABEL_LENGTH = 100;
export type CaseLabelProblem = "empty" | "too-long" | "control-characters";

/**
 * The label the user typed, as it is saved: Unicode NFC, without spaces at either end.
 * 1 to 100 characters (code points), and no control or text-direction characters, which
 * could hide or reorder what the label shows.
 */
export function checkCaseLabel(raw: string): { ok: true; label: string } | { ok: false; problem: CaseLabelProblem } {
  const label = raw.normalize("NFC").trim();
  if (label === "") return { ok: false, problem: "empty" };
  if (/[\p{Cc}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u.test(label)) return { ok: false, problem: "control-characters" };
  if ([...label].length > MAX_CASE_LABEL_LENGTH) return { ok: false, problem: "too-long" };
  return { ok: true, label };
}

export interface NewCaseInput {
  label: string;
  clientAge?: ClientAge | null;
}

/** A case as Home lists it. Times are ISO 8601, in UTC. */
export interface CaseSummary {
  id: string;
  label: string;
  clientAge: ClientAge | null;
  createdAt: string;
  updatedAt: string;
  /** How many PDFs the case's folder held when it was last opened. */
  pdfCount: number;
}

/**
 * How far a case is, as Home shows it (owner's decisions T7 and P8: computed from the case's
 * data each time it is listed, nothing stored): its documents, its case map and its sections.
 */
export interface CaseProgress {
  /** Its documents, not counting removed ones. */
  sources: number;
  /** Its case map: parts with something in them, and how many of those are approved (src/shared/case-progress.ts). */
  caseMap: CaseMapSummary;
  /** The first part of the map, in the map's order, with something in it and not approved; null when none. */
  mapPartToApprove: MapPartId | null;
  /** Each section's state and whether it is copied for ABA Matrix (T8), in the report's order. */
  sections: Array<Pick<SectionSummary, "id" | "state" | "copied">>;
  /** Its plan (step 3): items decided, out of its items. */
  plan: PlanSummary;
}

/** A case as Home lists it, with how far it is; null when that could not be read (the case is still listed). */
export interface ListedCase extends CaseSummary {
  progress: CaseProgress | null;
}

/** A PDF in the case's folder: its name only, never a path. */
export interface CaseFile {
  name: string;
  bytes: number;
  modifiedAt: string;
}

/** An opened case. */
export interface CaseDetail extends CaseSummary {
  files: CaseFile[];
  /** Its sources (src/shared/sources.ts), and the PDFs in its folder again. */
  sources: CaseSources;
  /** Its report's sections, in the report's order (src/shared/sections.ts). */
  sections: SectionSummary[];
  /** The BCBA's notes for this session: the AI takes them into account in everything it drafts. */
  notes: string;
  /** Its case map (src/shared/case-map.ts): parts approved, out of parts with something in them. */
  caseMap: CaseMapSummary;
  /** Its plan (src/shared/plan.ts): items decided, out of its items. */
  plan: PlanSummary;
  /** How far it is when it was opened, as Home lists it; null when that could not be read. */
  progress: CaseProgress | null;
}

/* A case's map (src/shared/case-map.ts). */

/** Why a change to the case map could not be saved: as for a section, or the item is gone (another version is shown, say). */
export type MapSaveFailure = { outcome: "case-unavailable" } | { outcome: "not-saved" } | { outcome: "case-full" } | { outcome: "version-not-found" } | { outcome: "item-not-found" };

/**
 * A change to the case map, saved: the whole map as saved, its summary for the sidebar,
 * the version of the part the change wrote (the BCBA's editing pass, which the BCBA's next change
 * names), and the id of an item just added. version is null when nothing changed.
 */
export type MapSaveResult =
  | {
      outcome: "saved";
      map: CaseMapView;
      summary: CaseMapSummary;
      version: number | null;
      itemId: string | null;
      /** The plan (step 3), which lives in the case map, as saved, and its summary for the sidebar. */
      plan: PlanView;
      planSummary: PlanSummary;
      /** Decisions on plan items, and an answer to an open item, write several parts: each part's editing pass now. */
      versions?: Partial<Record<PlanPartId | MapPartId, number>>;
    }
  | MapSaveFailure;

/** A part of the case map or of the plan, as the interface names it. */
export type AnyPartId = MapPartId | PlanPartId;

/** The plan (step 3), the map it is built from, and the BCBA's plan standing instructions and confirmed intro. */
export type GetPlanResult = { outcome: "read"; plan: PlanView; map: CaseMapView; instructions: PlanInstructionsView } | { outcome: "case-unavailable" };

/** One decision on a plan item: accept, reject, or bring back to undecided ("Recuperar"). */
export interface PlanDecisionInput {
  part: DecidedPart;
  itemId: string;
  decision: "accepted" | "rejected" | "proposed";
  /** A decision on fields the AI filled in the BCBA's item (item 157): "accepted" keeps them, "rejected" removes them. */
  fields?: string[];
}

/**
 * Plan fields copied for ABA Matrix (plain text only), and marked: `markers` counts the
 * [MISSING] and [CHECK] in what was copied, `reviews` the [REVIEW] marks taken out of it (the
 * AI's text went without its mark: the BCBA is warned); `result` is the plan as saved with its marks
 * (null when the mark could not be saved, though the clipboard holds the text).
 */
export type PlanCopyResult = { outcome: "copied"; markers: number; reviews: number; result: MapSaveResult | null } | CopyMissingResult | { outcome: "field-not-found" } | { outcome: "case-unavailable" };

/**
 * [MISSING] on copy (item 178): the text a copy would put on the clipboard still has [MISSING: ...] the BCBA has not
 * confirmed. Nothing was copied; `missing` names each (missingNotes). The same copy sent again with these notes as
 * `confirmedMissing` copies, unless the text changed meanwhile and has others: then this answer comes again.
 */
export type CopyMissingResult = { outcome: "missing"; missing: string[] };

/** The HBI intro confirmed: the BCBA's plan instructions as saved now. */
export type HbiIntroResult = { outcome: "saved"; instructions: PlanInstructionsView } | { outcome: "not-saved" };

/** The map, and the BCBA's standing instructions for it (the BCBA's thresholds, D16): empty until the BCBA confirms them. */
export type GetCaseMapResult = { outcome: "read"; map: CaseMapView; instructions: string } | { outcome: "case-unavailable" };

/* A case's report sections (src/shared/sections.ts). */

/** Why a change to a section could not be saved: the case is gone or unreadable, the disk refused, or the file would be too large. */
export type SectionSaveFailure =
  | { outcome: "case-unavailable" }
  | { outcome: "not-saved" }
  | { outcome: "case-full" }
  | { outcome: "version-not-found" }
  /** The AI's answer is longer than a section can be (MAX_SECTION_TEXT_LENGTH): nothing was saved. */
  | { outcome: "too-long" }
  /** A paragraph change answered with more than the paragraph (the whole section, say): nothing was saved. */
  | { outcome: "not-one-paragraph" }
  /** A "Correct" changed a paragraph of the BCBA's own words (item 157): nothing was saved. */
  | { outcome: "her-text-changed" }
  /** A "Complete" that found nothing missing came back with her text as it was (item 157, PR 4): nothing saved, the approval kept. */
  | { outcome: "unchanged" };

/** A change to a section, saved: the section as saved, and every section's summary for the sidebar. */
export type SectionSaveResult = { outcome: "saved"; section: SectionDetail; sections: SectionSummary[] } | SectionSaveFailure;

export type GetSectionResult = { outcome: "read"; section: SectionDetail } | { outcome: "case-unavailable" };

export type NotesSaveResult = { outcome: "saved"; notes: string } | { outcome: "case-unavailable" } | { outcome: "not-saved" } | { outcome: "case-full" };

export type InstructionsSaveResult = { outcome: "saved" } | { outcome: "not-saved" };

/** The providers a section can be drafted with: the ones connected in Settings. */
export type DraftingProvider = "anthropic" | "openai";

export type StartSectionResult =
  | { outcome: "started" }
  /** That provider is not connected (or needs attention). */
  | { outcome: "not-connected" }
  /** The version the request names is not in the section. */
  | { outcome: "version-not-found" }
  | { outcome: "case-unavailable" }
  /** A generation is already running in this window. */
  | { outcome: "busy" }
  /** The plan's AI proposal needs the map's behaviors part approved (the Plan step's D6). */
  | { outcome: "map-not-approved" };

/** The model used on each provider (chosen in Settings, or the default), and the provider the BCBA drafted with last. */
export interface AiPreferences {
  models: { anthropic: string; openai: string };
  lastProvider: DraftingProvider | null;
}

/**
 * A copy for ABA Matrix. `markers` counts the [MISSING]/[CHECK] markers in what was put on
 * the clipboard, and `allMissing` says whether every one is [MISSING] (the copied line's
 * words, P2). `reviews` counts the [REVIEW] marks taken out of what was copied: the AI's text
 * went without its mark, so the copied line warns the BCBA (item 157). Once the clipboard holds it, the copy is marked in the case (owner's
 * decision T8): `marked` is the section and the sections as saved, or null when the mark
 * could not be saved (the clipboard holds the text all the same).
 */
export type CopySectionResult =
  | { outcome: "copied"; markers: number; allMissing: boolean; reviews: number; marked: { section: SectionDetail; sections: SectionSummary[] } | null }
  | CopyMissingResult
  | { outcome: "version-not-found" }
  | { outcome: "case-unavailable" };

/** The export panel's summary (src/shared/assessment-export.ts): each section's state and the marks left. */
export type ExportPreviewResult = { outcome: "read"; summary: ExportSummary } | { outcome: "case-unavailable" };

/**
 * An export of the whole assessment to a PDF, saved in the case folder's Exportaciones: the file's name (never a path),
 * or why it was not saved: a full disk, a folder the app may not write in, the case not readable, or anything else.
 */
export type ExportPdfResult = { outcome: "saved"; fileName: string } | { outcome: "case-unavailable" } | { outcome: "failed"; problem: "disk-full" | "not-allowed" | "failed" };

/** A section as Revisión y copia shows it: its summary and the text of the version the BCBA would copy (versionToCopy), null when none. */
export interface ReportSectionText {
  summary: SectionSummary;
  version: number | null;
  text: string | null;
}

/** Every section of the report, in ABA Matrix's order (Revisión y copia and "Leer todo"). */
export type ReadReportResult = { outcome: "read"; sections: ReportSectionText[] } | { outcome: "case-unavailable" };

/**
 * Why a folder inside the cases folder cannot be opened as a case:
 * - "not-a-case": it has no data file (aba-case.json).
 * - "damaged": its data file is not one this app can read (not JSON, a value missing or wrong).
 * - "newer-version": a newer version of the app wrote it; updating the app opens it.
 * - "duplicate": its data file has the same id as another case's (a copied folder).
 * - "cannot-read": the system did not let the app read it.
 * - "link": a symbolic link to a folder elsewhere, which the app never follows. (A Finder
 *   alias or a Windows shortcut is a file, not a folder: it is not listed at all.)
 * - "unfinished": a case the app was creating when it stopped (a crash, a power cut): it
 *   holds the temporary data file of that creation, and the app could not finish it.
 * The app never changes such a folder. The one thing it does in a case folder with no
 * data file is finish an interrupted creation: when the folder holds only the complete
 * temporary data file of a case, that file becomes its aba-case.json (src/main/cases.ts).
 */
export type UnreadableReason = "not-a-case" | "damaged" | "newer-version" | "duplicate" | "cannot-read" | "link" | "unfinished";

export interface UnreadableFolder {
  /** The folder's name inside the cases folder (not a path), to show and to reveal it. */
  folderName: string;
  reason: UnreadableReason;
}

export interface CaseList {
  folder: CasesFolderInfo;
  /** The case saved last first (updatedAt, then created, then folder name). Empty when the folder cannot be read. */
  cases: ListedCase[];
  /** By folder name. */
  unreadable: UnreadableFolder[];
}

export type CreateCaseResult =
  | { outcome: "created"; case: CaseSummary }
  | { outcome: "folder-problem"; problem: CasesFolderProblem }
  /** The folder or the data file could not be written; nothing was left behind. */
  | { outcome: "not-saved" };

export type OpenCaseResult =
  | { outcome: "opened"; case: CaseDetail }
  | { outcome: "not-found" }
  | { outcome: "unreadable"; reason: UnreadableReason }
  | { outcome: "folder-problem"; problem: CasesFolderProblem };

/**
 * What the main process reports about a generation, in order. A section's generation
 * that finished on its own ends with "saved" (the new version, or why it could not be
 * saved) before "finished". "finished" is always last.
 */
export type GenerationUpdateEvent =
  | GenerationEvent
  | { type: "saved"; result: SectionSaveResult }
  /** Complete or Correct on the HBI intro or the map's thresholds (item 157, PR 4): the text for the open box, never saved by the app. */
  | { type: "assist"; result: TextAssistResult }
  /** The consistency check that runs after each new AI version, saved with it. */
  | { type: "checked"; result: SectionSaveResult }
  /**
   * A case map draft at work (step 1, pull request 2): which of its two requests, what it is
   * doing (writing, asked again to fix its answer, asked again as plain JSON), and how much
   * of the answer has arrived.
   */
  | {
      type: "map-progress";
      /** The part request at work (item 153, PR 2). */
      step: MapUnitId;
      /** "waiting": the provider's rate limit; the part tries again in retryInSeconds. */
      phase: "writing" | "repairing" | "plain-json" | "waiting";
      characters: number;
      retryInSeconds?: number;
      /** While it writes: how many items of the answer have arrived, and how many of them passed their checks (case map speed). */
      arrived?: number;
      shown?: number;
      /** While it repairs: how many values the checks flagged, which the repair is asked to fix. */
      values?: number;
      /** While it repairs: what it asks for again, those values only, the items that hold them, or the whole answer (review round 1 of case map speed, S5). */
      scope?: "values" | "items" | "whole";
    }
  /**
   * An item of the answer that arrived and passed its own checks (case map speed, 2026-11-23):
   * shown at once, read-only and marked "checked, not saved yet", until its request saves
   * (then the saved map replaces it) or ends without saving (then it goes). Nothing is saved
   * by this event. `id` is the preview's own ("preview:…"), never an item id of the map.
   * `replaces` is the id of the saved item it is a new version of (an update), or null.
   * Nothing is sent for a part the BCBA approved or for an item the BCBA changed by hand.
   */
  | { type: "map-preview"; step: MapUnitId; part: MapPartId; id: string; item: Record<string, unknown>; replaces: string | null }
  /** One part request's parts saved: the whole map as saved, the parts written, and how many problems the checks still found. */
  | { type: "map-saved"; step: MapUnitId; result: MapSaveResult; written: MapPartId[]; kept: MapPartId[]; problems: number }
  /** The part requests of a map run (item 153, PR 2), sent when it starts and each time a part is added to it, and how many go at a time. */
  /** The run's parts, how many go at a time, and the one document a part reads alone ("Only this document"), kept for Try again. */
  | { type: "map-plan"; units: MapUnitId[]; concurrency: number; onlySources?: Partial<Record<MapUnitId, string>> }
  /** A part request that failed: the run goes on with the others; the screen offers to try that part again. */
  | { type: "map-unit-failed"; step: MapUnitId; code: string; message: string; status: number | null }
  /** The review of the behaviors' definitions at work (T3): after a draft's behaviors, or on its own; asked again as plain JSON when a route refuses its schema. */
  | { type: "map-review"; phase: "reviewing" | "plain-json" }
  /** The review's record saved (done, or failed: it could not run): the whole map, and how many findings it has. */
  | { type: "map-review-saved"; result: MapSaveResult; status: "done" | "failed"; findings: number }
  /**
   * The plan's AI proposal at work (the Plan step, PR 2; D8): which request ("plan-change" for
   * a Complete or a Correct, item 157 PR 3), what it is doing, how much has arrived and how many items passed so far.
   */
  | { type: "plan-progress"; step: PlanStep; phase: "writing" | "repairing" | "plain-json"; characters: number; arrived?: number; values?: number }
  /** An item of the answer that arrived and reads (D8: items show as they arrive), shown by its title until its request saves. Nothing is saved by this event. */
  | { type: "plan-preview"; step: PlanStep; part: PlanPartId; id: string; title: string }
  /** One request's parts saved: the whole plan as saved, the parts written, and how many problems the checks still found. */
  | { type: "plan-saved"; step: PlanStep; result: MapSaveResult; written: PlanPartId[]; problems: number; shortfall?: string | null }
  /** The AI review of the plan at work (D19). */
  | { type: "plan-review"; phase: "reviewing" | "plain-json" }
  /** The review's record saved (done, or failed: it could not run), and how many findings it has. */
  | { type: "plan-review-saved"; result: MapSaveResult; status: "done" | "failed"; findings: number }
  /** The review of the whole assessment at work (item 157, PR 5): how many requests it takes, and how many have ended. */
  | { type: "ai-review"; phase: "reviewing" | "plain-json"; requests: number; done: number }
  /** Its findings, never saved; `failed` requests found nothing (`failure`: the first one's code). */
  | { type: "ai-review-done"; findings: AiReviewFinding[]; requests: number; failed: number; failure: string | null; unreviewed: ReportSectionId[] }
  | { type: "finished"; cancelled: boolean };

/** A request of the plan's AI: the three of the proposal, the ABC examples, or a Complete or a Correct (item 157, PR 3). */
export type PlanStep = "plan-interventions" | "plan-programs" | "plan-glossary" | "plan-abc" | "plan-change";


export interface GenerationUpdate {
  generationId: string;
  event: GenerationUpdateEvent;
}


/* The AI connections (src/main/connections.ts). The interface only ever learns states, the
 * account's display name when the provider gives one, and safe messages: never a key, a
 * token or anything else from the credentials file. */

/** Why the credentials file could not be used. Both connections then show as not connected. */
export type CredentialsProblem = "damaged" | "newer-version" | "cannot-read";

export type ClaudeConnection =
  | { state: "not-connected" }
  | { state: "connected" }
  /** A key is saved, but Anthropic no longer accepts it (revoked or deleted in the Console). */
  | { state: "needs-attention"; reason: "key-rejected" };

export type ChatGptConnection =
  /**
   * `savedAccount`: a ChatGPT account signed in before and signed out; the next sign-in
   * goes back to it, and "Use a different ChatGPT account" forgets it.
   */
  | { state: "not-connected"; savedAccount: boolean }
  /**
   * The browser is open at OpenAI's sign-in page; the app waits for it to come back.
   * `otherPort`: another app held the usual port (1455), so the app listens on another one,
   * which OpenAI may refuse for a first sign-in.
   */
  | { state: "signing-in"; otherPort: boolean }
  /**
   * `showWelcome`: plan use was allowed for the first time on this computer and the user has
   * not dismissed "You're using your ChatGPT plan" yet (OpenAI's UI guidelines).
   */
  | { state: "connected"; displayName: string | null; showWelcome: boolean }
  /**
   * Signed in, but it cannot be used as it is:
   * - "plan-not-allowed": OpenAI gave no permission to use the ChatGPT plan (it was not
   *   allowed in the browser, or the account cannot use its plan in apps; OpenAI does not
   *   say which);
   * - "plan-not-eligible": OpenAI said the account's plan, workspace or a policy does not let
   *   it be used in apps (kept across restarts until the next sign-in or sign-out);
   * - "session-ended": revoked, disconnected in ChatGPT's settings, or unused for 30 days;
   *   it needs a new sign-in;
   * - "not-saved": it works, but its renewed sign-in could not be written to the disk, so
   *   it would be lost when the app quits.
   */
  | { state: "needs-attention"; reason: "plan-not-allowed" | "plan-not-eligible" | "session-ended" | "not-saved"; displayName: string | null };

export interface Connections {
  chatgpt: ChatGptConnection;
  claude: ClaudeConnection;
  /** Set when the credentials file could not be read: nothing in it is used, and nothing overwrites it. */
  problem: CredentialsProblem | null;
}

/** The longest text saveClaudeKey looks at; a real key is about a hundred characters. */
export const MAX_API_KEY_INPUT_LENGTH = 1000;

/** The outcome of pasting a Claude key: it is saved only when Anthropic accepted it. */
export type SaveClaudeKeyResult =
  | { outcome: "saved" }
  /** Empty, or not shaped like a Claude key (they start with sk-ant-); nothing was sent. */
  | { outcome: "not-a-key"; problem: "empty" | "not-a-claude-key" }
  /** Anthropic said this key is not valid. */
  | { outcome: "rejected" }
  /** Anthropic could not be reached (no internet, say); nothing was saved. */
  | { outcome: "unreachable" }
  /** Anthropic answered with another error; nothing was saved. */
  | { outcome: "provider-error" }
  /** Accepted, but the credentials file could not be written; nothing was saved. */
  | { outcome: "not-saved" }
  /** The credentials file could not be read; it is left as it is. */
  | { outcome: "credentials-problem"; problem: CredentialsProblem };

/** The outcome of checking a saved connection with a free call (the provider's model list). */
export type CheckConnectionResult =
  | { outcome: "working" }
  | { outcome: "not-connected" }
  /** The provider no longer accepts the key or the sign-in: the connection needs attention. */
  | { outcome: "rejected" }
  /** ChatGPT only: OpenAI said this account cannot use its plan in apps; the connection needs attention. */
  | { outcome: "not-eligible" }
  | { outcome: "unreachable" }
  | { outcome: "provider-error" };

export type RemoveConnectionResult = { outcome: "removed" } | { outcome: "not-saved" } | { outcome: "credentials-problem"; problem: CredentialsProblem };

/** How a ChatGPT sign-in ended. */
export type ChatGptSignInResult =
  /** Signed in with plan use allowed. */
  | { outcome: "signed-in" }
  /** Signed in, but OpenAI gave no permission to use the ChatGPT plan. */
  | { outcome: "plan-not-allowed" }
  /**
   * OpenAI ended the attempt with access_denied: it was not allowed in the browser, or the
   * account cannot use its plan in apps (OpenAI's answer does not say which); nothing was saved.
   */
  | { outcome: "access-denied" }
  /** Cancelled in the app. */
  | { outcome: "cancelled" }
  /** Nothing came back from the browser in time (closed, say). */
  | { outcome: "timed-out" }
  /** The app could not listen for the browser's answer: another app holds the port. */
  | { outcome: "port-in-use" }
  /** The browser signed in to another ChatGPT account than the one saved; nothing changed. */
  | { outcome: "different-account" }
  | { outcome: "unreachable" }
  /** OpenAI refused, or answered with something the app cannot verify; nothing was saved. */
  | { outcome: "failed" }
  | { outcome: "already-signing-in" }
  | { outcome: "not-saved" }
  | { outcome: "credentials-problem"; problem: CredentialsProblem };

/** The outcome of "Start over" when the credentials file could not be used. */
export type StartOverResult = { outcome: "started-over" } | { outcome: "not-needed" } | { outcome: "not-saved" };

export type ChatGptSignOutResult =
  /** Signed out here. `revocationConfirmed` false: OpenAI did not confirm it ended the session (offline, say). */
  | { outcome: "signed-out"; revocationConfirmed: boolean }
  | { outcome: "not-saved" }
  | { outcome: "credentials-problem"; problem: CredentialsProblem };

export interface AbaApi {
  getAppInfo(): Promise<AppInfo>;
  /** The update's state (src/main/updates.ts); none in development and tests. */
  getUpdateState(): Promise<UpdateState>;
  /** Called with each change of the update's state; returns the function that stops it. */
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  /** "Actualizar ahora" (Windows): quits and installs, unless an AI request runs or a change is unsaved. */
  installUpdateNow(): Promise<InstallUpdateResult>;
  /** "Más tarde": hides the notice for this run. */
  dismissUpdate(): Promise<void>;
  /** Mac: opens the newer release's page in the browser; false when there is none. */
  openUpdatePage(): Promise<boolean>;
  /**
   * Development check: runs the mock provider (no AI call, no key, no cost) with the real
   * prompt builder and rules. The interface picks the id (see isGenerationId) so it can
   * match the updates that may arrive before this promise settles.
   */
  startMockGeneration(generationId: string): Promise<void>;
  /** Stops a running generation; unknown or finished ids are ignored. */
  cancelGeneration(generationId: string): Promise<void>;
  /** Subscribes to generation updates; returns the function that unsubscribes. */
  onGenerationUpdate(listener: (update: GenerationUpdate) => void): () => void;
  /** The saved settings, or the defaults on a first run or when the file could not be used. */
  getSettings(): Promise<Settings>;
  /** Saves the screen language and returns the settings as saved. Anything but "en" or "es" is refused. */
  setLanguage(language: Language): Promise<Settings>;
  /** Where the cases are kept, and whether that folder can be used now. */
  getCasesFolder(): Promise<CasesFolderInfo>;
  /** Opens the system's folder dialog; a usable folder chosen there becomes the cases folder and is remembered. */
  chooseCasesFolder(): Promise<ChooseCasesFolderResult>;
  /** Opens the cases folder in Finder or Explorer. False when it cannot be opened (missing, say). */
  showCasesFolder(): Promise<boolean>;
  /**
   * The service that syncs the cases folder, when Home has not yet shown its notice for this
   * folder, and remembers it as shown; null otherwise. Home shows the notice once.
   */
  takeSyncedFolderNotice(): Promise<SyncService | null>;
  /** The cases in the cases folder, and the folders in it that cannot be opened. */
  listCases(): Promise<CaseList>;
  /** Makes the case's folder and data file. A label the checks refuse (checkCaseLabel) is refused. */
  createCase(input: NewCaseInput): Promise<CreateCaseResult>;
  /** Reads a case, and saves its list of PDFs if the folder's PDFs changed. */
  openCase(caseId: string): Promise<OpenCaseResult>;
  /** Shows a folder Home last listed as unreadable in Finder or Explorer, selected. False for any other name, or when it is gone. */
  showUnreadableFolder(folderName: string): Promise<boolean>;

  /** The state of each AI connection. */
  getConnections(): Promise<Connections>;
  /** Called whenever a connection's state changes (a sign-in, a refresh that failed...); returns the function that unsubscribes. */
  onConnectionsChange(listener: (connections: Connections) => void): () => void;
  /** Checks the pasted Claude key with Anthropic (a free call: the model list) and saves it only if it is accepted. */
  saveClaudeKey(key: string): Promise<SaveClaudeKeyResult>;
  /** Checks the saved Claude key again. */
  checkClaudeKey(): Promise<CheckConnectionResult>;
  /** Removes the saved Claude key from this computer. */
  removeClaudeKey(): Promise<RemoveConnectionResult>;
  /** Opens OpenAI's sign-in page in the system browser and waits for it to come back. */
  signInToChatGpt(): Promise<ChatGptSignInResult>;
  /** Stops a sign-in that is waiting for the browser. */
  cancelChatGptSignIn(): Promise<void>;
  /** Checks the ChatGPT sign-in with a free call (the account's model list). */
  checkChatGpt(): Promise<CheckConnectionResult>;
  /** Ends the ChatGPT session with OpenAI and removes its tokens from this computer. */
  signOutOfChatGpt(): Promise<ChatGptSignOutResult>;
  /** Signed out: forgets the saved ChatGPT account, so the next sign-in can use another one. */
  forgetChatGptAccount(): Promise<RemoveConnectionResult>;
  /** Opens ChatGPT's usage settings (chatgpt.com/settings/usage) in the system browser. */
  openChatGptUsage(): Promise<void>;
  /** Remembers that "You're using your ChatGPT plan" was seen, so it is never shown again. */
  dismissChatGptWelcome(): Promise<void>;
  /**
   * When the credentials file could not be used: renames it aside (never deleting it)
   * and starts with no saved connections. The interface asks the user to confirm first.
   */
  startOverConnections(): Promise<StartOverResult>;
  /*
   * A case's sources (src/shared/sources.ts). Each change is saved at once and answers
   * with the case's sources as saved. Nothing is deleted: removing a source marks it.
   */
  /** Adds a pasted text. */
  addTextSource(caseId: string, input: NewTextSource): Promise<SourceSaveResult>;
  /** Changes a source's type, title, date or (a pasted text's) text. */
  changeSource(caseId: string, sourceId: string, change: SourceChange): Promise<SourceSaveResult>;
  /** Removes a source from the case (marked removed; its text and its PDF are kept). */
  removeSource(caseId: string, sourceId: string): Promise<SourceSaveResult>;
  /** Makes a removed source one of the case's sources again. */
  restoreSource(caseId: string, sourceId: string): Promise<SourceSaveResult>;
  /** A pasted text's whole text. */
  readSourceText(caseId: string, sourceId: string): Promise<ReadSourceTextResult>;
  /** The tables kept in a Word document's or a PDF's text, for "Use a table from a document" on the case map (read only, nothing sent). */
  readDocumentTables(caseId: string, sourceId: string): Promise<ReadDocumentTablesResult>;
  /** Opens the system's file dialog; the PDFs chosen are copied into the case's folder and added. */
  choosePdfs(caseId: string): Promise<AddPdfsResult>;
  /** Copies a PDF dropped onto the window (its bytes, never a path) into the case's folder and adds it. */
  addDroppedPdf(caseId: string, pdf: DroppedPdf): Promise<AddPdfsResult>;
  /** Adds a PDF already in the case's folder (put there in Finder or Explorer) as a source. */
  addFolderPdf(caseId: string, fileName: string): Promise<AddPdfsResult>;
  /** Opens a PDF source's copy in the system's PDF viewer. False when it is not in the folder any more. */
  openSourcePdf(caseId: string, sourceId: string): Promise<boolean>;
  /**
   * Reads the text of the case's PDFs this version has not read yet (T9, PR 3), or of one PDF again ("Volver a leer el PDF").
   * Null when the case cannot be used.
   */
  readPdfTexts(caseId: string, sourceId?: string): Promise<CaseSources | null>;
  /**
   * Before the window closes or the app quits, the main process asks the interface to
   * save everything still waiting; `listener` answers once nothing is under way, `ok`
   * false when a change could not be saved (src/main/close-guard.ts). Returns the
   * function that stops listening.
   */
  onFlushSaves(listener: () => Promise<{ ok: boolean }>): () => void;
  /** The changes to sources that could not be saved, kept by the main process while the app runs (a reload does not forget them). */
  listFailedSaves(): Promise<FailedSave[]>;
  /** The interface put a kept text back in its box: that box's next save is built on it, so it may replace the kept one. */
  failedSaveShown(id: string): Promise<void>;
  /** Runs a change that could not be saved again (a source's, or what was typed in a section, its instructions or the notes). */
  retryFailedSave(id: string): Promise<SourceSaveResult | SectionSaveResult | NotesSaveResult | InstructionsSaveResult | MapSaveResult | ClientSheetSaveResult>;

  /*
   * The client sheet (src/shared/client-sheet.ts; T9, PR 2): what the BCBA types for the app to
   * hide. Real client data, kept in the case's file on the BCBA's disk only; every request of the case is de-identified with it (T9, PR 4).
   */
  /** The case's sheet. */
  readClientSheet(caseId: string): Promise<ClientSheetReadResult>;
  /** How many values the sheet holds, for the card on Documentos: no value is sent to the window. */
  countClientSheet(caseId: string): Promise<ClientSheetCountResult>;
  /** Saves the whole sheet as the BCBA types (`sheet`: a ClientSheet as JSON text). */
  saveClientSheet(caseId: string, sheet: string): Promise<ClientSheetSaveResult>;

  /*
   * A case's report sections (src/shared/sections.ts). Nothing is ever deleted: every
   * change by the AI or by the BCBA is a new version, and the BCBA can go back to any of them.
   */
  /** A section with all its versions and the BCBA's standing instructions for it. */
  getSection(caseId: string, sectionId: ReportSectionId): Promise<GetSectionResult>;
  /**
   * Saves the text the BCBA writes (pasted from ABA Matrix, or an edit). `editing` is
   * the version this editing pass made and keeps updating; null starts a new version.
   * `pasted`: a box of "Pegar lo que ya escribiste", always saved as her own text ("hers"),
   * also over an AI draft (UX-6 review B1). Left out (false) for the section screen's saves.
   */
  saveSectionText(caseId: string, sectionId: ReportSectionId, text: string, editing: number | null, pasted?: boolean): Promise<SectionSaveResult>;
  /** Shows another version: nothing is lost, only which one is current changes. */
  setCurrentVersion(caseId: string, sectionId: ReportSectionId, version: number): Promise<SectionSaveResult>;
  /** Approves a version (null takes the approval back). */
  approveSection(caseId: string, sectionId: ReportSectionId, version: number | null): Promise<SectionSaveResult>;
  /**
   * Asks the AI for a draft, a change, a paragraph change or an improvement. The text
   * streams in as generation updates; the new version arrives in the "saved" update.
   */
  startSectionGeneration(caseId: string, sectionId: ReportSectionId, generationId: string, provider: DraftingProvider, request: SectionRequestInput): Promise<StartSectionResult>;
  /** Runs the consistency check again on one version (it failed, was stopped, or the BCBA's sections changed since). Updates arrive like a request's; the result in "checked". */
  checkSection(caseId: string, sectionId: ReportSectionId, generationId: string, provider: DraftingProvider, version: number): Promise<StartSectionResult>;
  /**
   * Saves the BCBA's standing instructions for a section, or for the case map ("case-map": the BCBA
   * definition thresholds, D16), for all the BCBA's cases. `caseId` is the case the BCBA typed them in:
   * where a save that failed is shown again.
   */
  saveSectionInstructions(caseId: string, sectionId: ReportSectionId | "case-map" | "plan", text: string): Promise<InstructionsSaveResult>;
  /** Saves the BCBA's notes for this session, in the case. */
  saveSessionNotes(caseId: string, text: string): Promise<NotesSaveResult>;
  /** "Start a new session": archives the notes (kept in the case, never sent again) and empties the box. */
  startNewSession(caseId: string): Promise<NotesSaveResult>;
  /** The model used on each provider and the provider the BCBA drafted with last. */
  getAiPreferences(): Promise<AiPreferences>;
  /** Chooses the model for a provider among the ones offered (src/shared/models.ts). */
  setModel(provider: DraftingProvider, model: string): Promise<AiPreferences>;
  /** Puts a version on the clipboard the way ABA Matrix takes it; says how many markers are left. */
  /** `confirmedMissing`: the [MISSING] notes the BCBA chose to copy anyway (item 178); null asks first. */
  copySection(caseId: string, sectionId: ReportSectionId, version: number, confirmedMissing: string[] | null): Promise<CopySectionResult>;
  /** Every section's summary and the text of the version the BCBA would copy, in ABA Matrix's order (Revisión y copia). Read only. */
  readReport(caseId: string): Promise<ReadReportResult>;
  /**
   * Development only, for pnpm eval (docs/evaluation.md): the evaluation's judge scores one
   * section against the rubric. The main process answers it only in a development build
   * started with --hidden; anywhere else the call is refused. `input` is a JudgeInput
   * (src/lib/judge.ts). The answer streams as generation updates ("text", then "done"); nothing is saved.
   */
  judgeSection(caseId: string, sectionId: ReportSectionId, generationId: string, provider: DraftingProvider, input: unknown): Promise<StartSectionResult>;
  /**
   * Development only, for pnpm eval-plan (docs/evaluation.md): the plan judge scores one part
   * of the case's plan against the plan rubric. Answered only in a development build started
   * with --hidden, like judgeSection. `input` is a PlanJudgeInput (src/lib/plan-judge.ts).
   */
  judgePlan(caseId: string, generationId: string, provider: DraftingProvider, input: unknown): Promise<StartSectionResult>;

  /*
   * The case map (src/shared/case-map.ts). Nothing is ever deleted: each part keeps every
   * version, and the BCBA can go back to any of them. `editing` is the version of the part the BCBA
   * editing pass made and keeps updating (the last answer's `version`); null starts a new one.
   */
  /** The whole map, every part with its versions and the items of the version shown. */
  getCaseMap(caseId: string): Promise<GetCaseMapResult>;
  /** Saves the BCBA's change to an item or a group as the BCBA types. `item` is the item's fields as JSON: values and [CHECK]s only. */
  saveMapItem(caseId: string, part: AnyPartId, collection: MapCollection, itemId: string, item: string, editing: number | null): Promise<MapSaveResult>;
  /** Adds an item or a group (the BCBA's own), with what the BCBA typed so far (JSON); the answer names its id. */
  addMapItem(caseId: string, part: AnyPartId, collection: MapCollection, item: string, editing: number | null): Promise<MapSaveResult>;
  /**
   * Answers an open item (item 155): `answer` is `{ kind, value }` (null opens it again). The answer is the BCBA's, closes the item
   * (or keeps it for later), and is written into the map value, or the client sheet's name, the item is about.
   */
  answerOpenItem(caseId: string, itemId: string, answer: { kind: "choice" | "typed" | "not-applicable" | "later"; value: string } | null, editing: Partial<Record<MapPartId, number | null>>): Promise<MapSaveResult>;
  /**
   * The BCBA's decision on fields the AI filled in an item the BCBA started (item 157, PR C): "accepted" keeps them as they are,
   * "rejected" removes them (each back to empty, and the AI does not fill it again). Written in the BCBA's editing pass.
   */
  decideMapFields(caseId: string, part: MapPartId, collection: MapCollection, itemId: string, fields: string[], decision: "accepted" | "rejected", editing: number | null): Promise<MapSaveResult>;
  /** Removes an item or a group from the version the BCBA works in; earlier versions keep it. */
  removeMapItem(caseId: string, part: MapPartId, collection: MapCollection, itemId: string, editing: number | null): Promise<MapSaveResult>;
  /** Shows another version of a part: nothing is lost, only which one is current changes. */
  setMapPartVersion(caseId: string, part: MapPartId, version: number): Promise<MapSaveResult>;
  /** Approves a version of a part (null takes the approval back). */
  approveMapPart(caseId: string, part: MapPartId, version: number | null): Promise<MapSaveResult>;
  /** The plan (step 3), with the map it is built from and the BCBA's plan instructions. */
  getPlan(caseId: string): Promise<GetPlanResult>;
  /**
   * The BCBA's decisions on plan items (accept, reject, recover), each part in its editing pass.
   * `onlyUndecided`: "Aceptar lo que queda", which never accepts an item the BCBA rejected.
   */
  decidePlanItems(caseId: string, changes: PlanDecisionInput[], editing: Partial<Record<PlanPartId, number | null>>, onlyUndecided: boolean): Promise<MapSaveResult>;
  /** Copies plan fields for ABA Matrix, by id (several: "the whole block"), as plain text, and marks them copied. */
  copyPlanFields(caseId: string, fieldIds: string[], confirmedMissing: string[] | null): Promise<PlanCopyResult>;
  /** Confirms (or replaces) the HBI intro, once for all the BCBA's cases. */
  confirmHbiIntro(text: string): Promise<HbiIntroResult>;
  /**
   * "Draft the map" / "Update the map" (step 1, pull request 2): the AI's two requests, one
   * after the other. Progress arrives as "map-progress" updates, each request's saved parts
   * as "map-saved"; Stop is cancelGeneration.
   */
  startMapDraft(caseId: string, generationId: string, provider: DraftingProvider, request?: MapRunRequest): Promise<StartSectionResult>;
  /**
   * "Propose this part with the AI" (or "Try again" on a part) while a run of the map works: the parts join that run. False when
   * the run has ended: the screen then starts a new one.
   */
  addMapDraftParts(generationId: string, request: MapRunRequest): Promise<boolean>;
  /**
   * "Review the definitions again" (T3): the AI's review of the behaviors' definitions on its
   * own, one request. Progress arrives as "map-review", its saved record as "map-review-saved";
   * Stop is cancelGeneration.
   */
  startMapReview(caseId: string, generationId: string, provider: DraftingProvider): Promise<StartSectionResult>;
  /**
   * "Proponer el plan con la IA" (the Plan step, PR 2; D8): the three requests, then the review.
   * `from` "programs" runs only the programs request and what follows it ("Proponer los
   * programas", after it failed). Progress arrives as "plan-progress", each request's saved
   * parts as "plan-saved", the review as "plan-review-saved"; Stop is cancelGeneration.
   */
  /** `behaviorId` with "abc": the examples of that behavior only (item 157, PR 3). */
  startPlanDraft(caseId: string, generationId: string, provider: DraftingProvider, from: "all" | "programs" | "glossary" | "abc", behaviorId?: string | null): Promise<StartSectionResult>;
  /** "Cambio" (D18): one small request for one item, or one for a function's block, in the BCBA's words; it comes back as a new proposed version. */
  /** Complete or Correct on a field, an item or a view's AI result of the plan (item 157, PR 3). */
  startPlanFocus(caseId: string, generationId: string, provider: DraftingProvider, focus: PlanFocus): Promise<StartSectionResult>;
  /** Complete or Correct on the HBI intro or the map's thresholds (item 157, PR 4): the answer comes back as an "assist" event, never saved. */
  startTextAssist(caseId: string, generationId: string, provider: DraftingProvider, input: TextAssistInput): Promise<StartSectionResult>;
  /** "Revisar el plan otra vez" (D19): the AI review of the plan on its own, one request. */
  startPlanReview(caseId: string, generationId: string, provider: DraftingProvider): Promise<StartSectionResult>;
  /**
   * "Review the whole assessment with the AI" (item 157, PR 5): every section with text, the accepted Plan, the documents and the
   * shared context, in one request or a few. Progress arrives as "ai-review", the findings as "ai-review-done"; nothing is saved.
   */
  startAiReview(caseId: string, generationId: string, provider: DraftingProvider): Promise<StartSectionResult>;

  /*
   * The screen before each send (src/shared/send-review.ts; T9, PR 5). A request with something new waits for the BCBA's answer;
   * one with nothing new goes, and the window is told so (the one-line summary).
   */
  /** What the main process says about the requests of the window's cases: a screen to show, a request prepared again, a screen closed, a request sent. Returns the function that stops listening. */
  onSendReview(listener: (update: SendReviewUpdate) => void): () => void;
  /** The BCBA's answer on the screen of a request that waits: send (with the listed values the BCBA let go as they are), cancel, or hide a text. */
  answerSendReview(reviewId: string, answer: SendReviewAnswer): Promise<SendReviewAnswerResult>;
  /** "Ver el texto tal como se envía": one source of a send, exactly as sent. */
  readSentSource(reviewId: string, sourceId: string): Promise<SentSourceResult>;
  /** The export panel's summary of the whole assessment: what goes in the PDF, and the marks left. */
  previewAssessmentExport(caseId: string): Promise<ExportPreviewResult>;
  /** Saves the whole assessment as a PDF in the case folder's Exportaciones (the main process names the file); `marks`: the marks shown highlighted, or removed. */
  exportAssessmentPdf(caseId: string, options: { marks: boolean }): Promise<ExportPdfResult>;
  /** Shows an exported PDF in Finder or Explorer: a file name the export gave, found again in the case's Exportaciones. */
  showExportedPdf(caseId: string, fileName: string): Promise<boolean>;
}

export const IPC_CHANNELS = {
  getAppInfo: "app:get-info",
  getUpdateState: "updates:get-state",
  updateStateChanged: "updates:state-changed",
  installUpdateNow: "updates:install-now",
  dismissUpdate: "updates:dismiss",
  openUpdatePage: "updates:open-page",
  startMockGeneration: "generation:start-mock",
  cancelGeneration: "generation:cancel",
  generationUpdate: "generation:update",
  getSettings: "settings:get",
  setLanguage: "settings:set-language",
  getCasesFolder: "cases-folder:get",
  chooseCasesFolder: "cases-folder:choose",
  showCasesFolder: "cases-folder:show",
  takeSyncedFolderNotice: "cases-folder:take-sync-notice",
  listCases: "cases:list",
  createCase: "cases:create",
  openCase: "cases:open",
  showUnreadableFolder: "cases:show-unreadable",
  getConnections: "connections:get",
  connectionsChanged: "connections:changed",
  saveClaudeKey: "connections:claude-save",
  checkClaudeKey: "connections:claude-check",
  removeClaudeKey: "connections:claude-remove",
  signInToChatGpt: "connections:chatgpt-sign-in",
  cancelChatGptSignIn: "connections:chatgpt-cancel",
  checkChatGpt: "connections:chatgpt-check",
  signOutOfChatGpt: "connections:chatgpt-sign-out",
  forgetChatGptAccount: "connections:chatgpt-forget",
  openChatGptUsage: "connections:chatgpt-usage",
  dismissChatGptWelcome: "connections:chatgpt-welcome-seen",
  startOverConnections: "connections:start-over",
  addTextSource: "sources:add-text",
  changeSource: "sources:change",
  removeSource: "sources:remove",
  restoreSource: "sources:restore",
  readSourceText: "sources:read-text",
  readDocumentTables: "sources:read-document-tables",
  choosePdfs: "sources:choose-pdfs",
  addDroppedPdf: "sources:add-dropped-pdf",
  addFolderPdf: "sources:add-folder-pdf",
  openSourcePdf: "sources:open-pdf",
  readPdfTexts: "sources:read-pdf-texts",
  flushSaves: "saves:flush",
  savesFlushed: "saves:flushed",
  listFailedSaves: "saves:list-failed",
  retryFailedSave: "saves:retry-failed",
  failedSaveShown: "saves:failed-shown",
  getSection: "sections:get",
  saveSectionText: "sections:save-text",
  setCurrentVersion: "sections:set-current",
  approveSection: "sections:approve",
  startSectionGeneration: "sections:generate",
  checkSection: "sections:check",
  saveSectionInstructions: "sections:save-instructions",
  saveSessionNotes: "sections:save-notes",
  startNewSession: "sections:new-session",
  readClientSheet: "client-sheet:read",
  countClientSheet: "client-sheet:count",
  saveClientSheet: "client-sheet:save",
  copySection: "sections:copy",
  readReport: "sections:read-report",
  judgeSection: "eval:judge-section",
  judgePlan: "eval:judge-plan",
  getCaseMap: "case-map:get",
  saveMapItem: "case-map:save-item",
  addMapItem: "case-map:add-item",
  removeMapItem: "case-map:remove-item",
  decideMapFields: "case-map:decide-fields",
  answerOpenItem: "case-map:answer-open-item",
  setMapPartVersion: "case-map:set-current",
  approveMapPart: "case-map:approve",
  getPlan: "plan:get",
  decidePlanItems: "plan:decide",
  copyPlanFields: "plan:copy",
  confirmHbiIntro: "plan:confirm-intro",
  startMapDraft: "case-map:draft",
  addMapDraftParts: "case-map:draft-add",
  startMapReview: "case-map:review",
  startPlanDraft: "plan:draft",
  startPlanFocus: "plan:focus",
  startTextAssist: "text:assist",
  startPlanReview: "plan:review",
  startAiReview: "review:assessment",
  getAiPreferences: "settings:get-ai",
  setModel: "settings:set-model",
  sendReviewUpdate: "send-review:update",
  answerSendReview: "send-review:answer",
  readSentSource: "send-review:read-source",
  previewAssessmentExport: "export:preview",
  exportAssessmentPdf: "export:pdf",
  showExportedPdf: "export:show",
} as const;

/** Generation ids are UUIDs (crypto.randomUUID()); anything else is refused. */
export function isGenerationId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}
