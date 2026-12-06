import type { FoundKind } from "../main/deidentify/sheet.ts";

/*
 * The screen before each send (T9, PR 5; item 62, decision 6): what the interface is told about
 * a request the main process prepared, and what the BCBA answers. The main process side is
 * src/main/send-review.ts.
 *
 * The screen shows real values (what is hidden, and what is listed for the BCBA's review): they come
 * from the BCBA's own case and stay in the BCBA's window and the BCBA's computer. Nothing here is ever sent.
 */

export type { FoundKind };

/** Who started a request: the BCBA pressed a button, or the app sends it on its own (the consistency check, a repair). */
export type SendStarter = "her" | "app";

/** One value hidden, with every way it was written folded under it. */
export interface HiddenValue {
  /** What is sent in its place: "[CLIENT]", "[DOB]"; more than one when a way of writing it has its own ("[CLIENT FULL NAME 1]" for it in capitals). */
  placeholders: string[];
  /** The value, as it is restored. */
  value: string;
  kind: FoundKind;
  /** "sheet": on the client sheet; "pattern": found by its shape (a phone, a date). */
  source: "sheet" | "pattern";
  /** How many times it was replaced. */
  count: number;
  /** Each way it was written in the case, as written. */
  forms: string[];
}

/** The values of one person (the client, a caregiver, ...), or one value of another kind on its own. */
export interface HiddenGroup {
  /** "client", "caregiver 1", or the placeholder for a value of another kind. */
  key: string;
  kind: FoundKind;
  /** What names the group: the person's full name, or the value. */
  title: string;
  values: HiddenValue[];
}

/** Why a value was listed for the BCBA's review (the core's reasons: docs/deidentification.md). */
export type ListedReason = "common-word-name" | "name-inside-word" | "school-word" | "other-word" | "possible-nickname" | "sound-alike" | "shared-name" | "split-name" | "possible-sheet-value";

/** A value listed for the BCBA's review: left as it is unless the BCBA hides it, and never sent before the BCBA decides. */
export interface ListedValue {
  text: string;
  reasons: ListedReason[];
  /** The placeholder it would get if hidden. */
  placeholder: string;
  kind: FoundKind;
  count: number;
  /**
   * What "Ocultar" would do: hide it as another name of the person the row names (sent as that person's placeholder), hide it
   * as another detail everywhere in the case (sent as [OTHER n]), or nothing: a part of a longer word cannot be hidden alone.
   */
  hide: { as: "person"; placeholder: string } | { as: "other" } | null;
  /** For a part of a longer word: the whole words it was found in ("Automatic" for «mati»). */
  words: string[];
}

/** A PDF of the case whose pages are not all sent as read: left out whole, some pages without text, or pages worth a look. */
export interface PdfNote {
  sourceId: string;
  /** The BCBA's title for it, or its file name. */
  name: string;
  /**
   * "left-out": nothing of it is sent (a scan, unreadable); "left-out-raw": nothing of it is sent, its text looks raw or encoded;
   * "left-out-password": nothing of it is sent, it is protected by a password; "partial": pages without text are not sent;
   * "check": pages rebuilt, worth a look.
   */
  state: "left-out" | "left-out-raw" | "left-out-password" | "partial" | "check";
  pages: number[];
}

/** Why the full screen shows: the first send of the case, or what is new since the BCBA's last confirmation. */
export type ReviewReason = "first" | "sheet" | "sources" | "found" | "listed";

/** A person on the sheet "¿Algo más que ocultar?" can add a name to (as another name they are called by). */
export interface SheetPersonRef {
  group: "client" | "caregivers" | "family" | "professionals";
  index: number;
  /** Their name and relation, as on the sheet. */
  label: string;
}

/** What the screen shows about one request. */
export interface SendScreen {
  reviewId: string;
  caseId: string;
  startedBy: SendStarter;
  /** Empty when nothing is new (the one-line summary's "Revisar"). */
  reasons: ReviewReason[];
  groups: HiddenGroup[];
  /** Listed for the BCBA's review and not yet confirmed: the BCBA hides each one or says it may go as it is. */
  listed: ListedValue[];
  /** Listed values the BCBA already said may go as they are in this case. */
  confirmedAsIs: ListedValue[];
  pdfs: PdfNote[];
  /** The sources sent, in order: "Ver el texto tal como se envía" reads one. */
  sources: Array<{ id: string; title: string }>;
  /** How many values are hidden (each value once, however it was written). */
  hiddenCount: number;
  people: SheetPersonRef[];
}

/** What the main process tells the window about the requests of a case. */
export type SendReviewUpdate =
  /** The full screen: the request waits for the BCBA's answer. */
  | { type: "review"; screen: SendScreen }
  /** The BCBA hid something or added to the sheet: the request is being prepared again. */
  | { type: "preparing"; reviewId: string; caseId: string }
  /** The request the BCBA was asked about is answered or stopped: the screen closes. */
  | { type: "closed"; reviewId: string }
  /** Nothing new: the request went with the one-line summary; its "Revisar" shows this screen. */
  | { type: "sent"; screen: SendScreen };

/** Where "¿Algo más que ocultar?" or "Ocultar" puts a text on the sheet. */
export type HideTarget = { to: "other" } | { to: "new-person" } | { to: "person"; group: SheetPersonRef["group"]; index: number };

/** The BCBA's answer on the screen. */
export type SendReviewAnswer =
  | { kind: "send"; asIs: string[] }
  | { kind: "cancel" }
  | { kind: "hide"; text: string; target: HideTarget }
  /** "Ocultar" on a value listed for the BCBA's review: the main process picks where on the sheet it goes, and checks that it is hidden. */
  | { kind: "hide-listed"; text: string };

export type SendReviewAnswerResult =
  | { outcome: "ok" }
  /** The request is no longer waiting (it was stopped, or answered already). */
  | { outcome: "not-waiting" }
  /** "Enviar" with a listed value the BCBA has not decided on. */
  | { outcome: "undecided" }
  /** The text could not be added to the sheet: empty, too long, or the sheet's list is full. */
  | { outcome: "not-added" }
  /** "Ocultar" on a listed value that no change of the sheet hides (a part of a longer word, a number spread over score cells): nothing was written. */
  | { outcome: "cannot-hide" }
  | { outcome: "not-saved" };

/** One source exactly as it is sent (placeholders in place of what is hidden). */
export type SentSourceResult = { outcome: "read"; title: string; text: string } | { outcome: "not-found" };
