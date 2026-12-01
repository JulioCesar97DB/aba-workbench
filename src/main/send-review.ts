import { createHash, randomUUID } from "node:crypto";
import { cleanSheet, fullNameOf, MAX_SHEET_LIST, MAX_SHEET_PEOPLE, MAX_SHEET_VALUE_LENGTH, PERSON_GROUPS, type ClientSheet, type SheetPerson } from "../shared/client-sheet.ts";
import type { GenerationUpdateEvent } from "../shared/api.ts";
import type {
  FoundKind,
  HiddenGroup,
  HideTarget,
  ListedValue,
  ReviewReason,
  SendReviewAnswer,
  SendReviewAnswerResult,
  SendReviewUpdate,
  SendScreen,
  SendStarter,
  SentSourceResult,
  SheetPersonRef,
} from "../shared/send-review.ts";
import type { FoundValue, ListedFinding, OutgoingPrivacy } from "./outgoing-privacy.ts";
import { MAX_CONFIRMED_HASHES, type ConfirmationStore, type SendConfirmation } from "./send-review-store.ts";

/*
 * The screen before each send (T9, PR 5; item 62, decision 6, accepted 2026-11-29). Every request
 * about a case, once prepared (de-identified), passes here before it reaches a provider
 * (runSectionGeneration calls clearToSend):
 * - the first send in a case shows the full screen, and so does a send with something new since her
 *   last confirmation in the case: an edited sheet, a new or changed source, a value found that she
 *   has not seen, or a value listed for her review she has not decided on;
 * - otherwise it goes, and the window shows one line, "Se envía sin identificar · N datos ocultos ·
 *   Revisar", whose "Revisar" opens the screen of that send;
 * - a value listed for her review is never sent before she decides on it: she hides it (it joins the
 *   sheet, and the request is prepared again), or says it may go as it is. Until then the request waits.
 * A request the app starts by itself (the consistency check after a version, a repair, the second
 * request of a draft) follows the same rule: it goes only when nothing is new, and otherwise it waits
 * for her on the same screen, which says the app started it. There is no "do not show again".
 *
 * Which request is hers: the first send of a run (a button she pressed); every later send of that run
 * is the app's. A run is known by its AbortSignal, which the window's IPC handler attaches (run()).
 * A request whose run is not attached (the tests' and scripts' own calls, which have no window) is not
 * held: there is no one to ask. Her confirmation is kept per case (src/main/send-review-store.ts),
 * as hashes only.
 */

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

/** Why a request was not sent from the screen: she cancelled it, or she changed the sheet (it is prepared again, or, for the app's own request, not sent). */
export type SendHeldCode = "send_cancelled" | "prepare_again" | "sheet_changed";

export class SendHeld extends Error {
  readonly code: SendHeldCode;

  constructor(code: SendHeldCode) {
    super(
      code === "send_cancelled"
        ? "She cancelled the send on the screen before sending, so nothing was sent."
        : code === "prepare_again"
          ? "She changed what is hidden; the request is prepared again."
          : "She changed what is hidden while the app waited to send its own request, so it was not sent.",
    );
    this.name = "SendHeld";
    this.code = code;
  }
}

/** Whether an error is the screen's "prepare it again": a catch that swallows errors lets it through. */
export function isPrepareAgain(error: unknown): boolean {
  return error instanceof SendHeld && error.code === "prepare_again";
}

/* The confirmation rule */

const SEPARATOR = "\u{0}";

/** A value's hash for the case: salted with the case's id, never the value itself on disk. */
export function valueHash(caseId: string, what: "found" | "listed", text: string): string {
  return createHash("sha256").update([caseId, what, text].join(SEPARATOR)).digest("hex");
}

/** The sheet's fingerprint: its clean form, so saving the same sheet again changes nothing. */
export function sheetKeyOf(sheet: ClientSheet): string {
  return createHash("sha256").update(JSON.stringify(cleanSheet(sheet))).digest("hex");
}

/** What a request's confirmation is about, as hashes. */
export interface SendKeys {
  sheet: string;
  sources: string;
  /** Each value found, by its kind and value (however it was written). */
  found: string[];
  /** Each value listed for her review, by its text. */
  listed: Map<string, string>;
}

export function sendKeysOf(caseId: string, sheet: ClientSheet, sourcesKey: string, found: readonly FoundValue[], listed: readonly ListedFinding[]): SendKeys {
  return {
    sheet: sheetKeyOf(sheet),
    sources: sourcesKey,
    found: [...new Set(found.map((value) => valueHash(caseId, "found", value.kind + SEPARATOR + value.key)))],
    listed: new Map(listed.map((value) => [value.text, valueHash(caseId, "listed", value.text)])),
  };
}

/** Whether the confirmation still holds for this sheet and these sources (an edit of either starts over). */
function sameBasis(confirmation: SendConfirmation | null, keys: SendKeys): confirmation is SendConfirmation {
  return confirmation !== null && confirmation.sheet === keys.sheet && confirmation.sources === keys.sources;
}

/**
 * Why the full screen shows for a send, or nothing when it may go with the one-line summary: never confirmed in the case
 * ("first"), the sheet or the sources changed since, a value found she has not confirmed, or a value listed for her review she
 * has not said may go as it is.
 */
export function reviewReasons(confirmation: SendConfirmation | null, keys: SendKeys): ReviewReason[] {
  if (confirmation === null) return ["first"];
  const reasons: ReviewReason[] = [];
  if (confirmation.sheet !== keys.sheet) reasons.push("sheet");
  if (confirmation.sources !== keys.sources) reasons.push("sources");
  const same = sameBasis(confirmation, keys);
  const found = new Set(same ? confirmation.found : []);
  if (keys.found.some((hash) => !found.has(hash))) reasons.push("found");
  if (pendingListed(confirmation, keys).length > 0) reasons.push("listed");
  return reasons;
}

/** The listed texts she has not decided on: every one when the sheet or the sources changed since her confirmation. */
export function pendingListed(confirmation: SendConfirmation | null, keys: SendKeys): string[] {
  const asIs = new Set(sameBasis(confirmation, keys) ? confirmation.asIs : []);
  return [...keys.listed].filter(([, hash]) => !asIs.has(hash)).map(([text]) => text);
}

/**
 * Her confirmation after she sends from the screen: this sheet and these sources, every value found so far (with what she
 * confirmed before on the same sheet and sources: a request of another kind sends other texts, and they were seen), and the listed
 * values she said may go as they are.
 */
export function confirmationAfter(previous: SendConfirmation | null, keys: SendKeys, asIs: readonly string[], now: string): SendConfirmation {
  const same = sameBasis(previous, keys);
  const union = (before: readonly string[], added: readonly string[]) => [...new Set([...before, ...added])].slice(-MAX_CONFIRMED_HASHES);
  const asIsHashes = asIs.flatMap((text) => {
    const hash = keys.listed.get(text);
    return hash ? [hash] : [];
  });
  return {
    sheet: keys.sheet,
    sources: keys.sources,
    found: union(same ? previous.found : [], keys.found),
    asIs: union(same ? previous.asIs : [], asIsHashes),
    confirmedAt: now,
  };
}

/* What the screen shows */

const PERSON_KINDS: ReadonlySet<FoundKind> = new Set(["client", "caregiver", "family", "professional", "unlisted-name"]);
const KIND_ORDER: readonly FoundKind[] = ["client", "caregiver", "family", "professional", "unlisted-name", "dob", "address", "city", "school", "phone", "email", "id", "date", "other"];
/** A person's own words in a placeholder: "[CAREGIVER 1 LAST NAME]" is caregiver 1's, "[CLIENT FIRST NAME 1]" the client's. */
const PERSON_LABEL = /^[A-Z]+(?: \d+)?/u;

/** The person a placeholder belongs to ("CLIENT", "CAREGIVER 1"), or the placeholder itself for a value of another kind. */
function groupKeyOf(value: FoundValue): string {
  if (!PERSON_KINDS.has(value.kind)) return value.placeholder;
  const inner = value.placeholder.replace(/^\[|\]$/gu, "");
  return PERSON_LABEL.exec(inner)?.[0] ?? inner;
}

/**
 * The values hidden, grouped by person and value; every written form folded under its value (a value with a placeholder of its own
 * for one way of writing it, "VALERIA FICTICIA" as [CLIENT FULL NAME 1], is one row with both).
 */
export function hiddenGroups(found: readonly FoundValue[]): HiddenGroup[] {
  const groups = new Map<string, HiddenGroup>();
  const rows = new Map<string, HiddenGroup["values"][number]>();
  for (const value of found) {
    const key = groupKeyOf(value);
    const group = groups.get(key) ?? { key, kind: value.kind, title: "", values: [] };
    groups.set(key, group);
    const rowKey = [key, value.kind, value.key].join(SEPARATOR);
    const row = rows.get(rowKey);
    if (row) {
      row.placeholders.push(value.placeholder);
      row.count += value.count;
      row.forms = [...new Set([...row.forms, ...value.forms])].sort();
      if (row.value === row.value.toUpperCase() && value.value !== value.value.toUpperCase()) row.value = value.value;
      continue;
    }
    const added = { placeholders: [value.placeholder], value: value.value, kind: value.kind, source: value.source, count: value.count, forms: [...value.forms].sort() };
    rows.set(rowKey, added);
    group.values.push(added);
  }
  const out = [...groups.values()];
  for (const group of out) {
    group.values.sort((a, b) => b.value.length - a.value.length || a.placeholders[0].localeCompare(b.placeholders[0]));
    // The person's longest name (the full name when it was found), or the value.
    group.title = group.values[0]?.value ?? "";
  }
  const rank = (group: HiddenGroup) => KIND_ORDER.indexOf(group.kind);
  return out.sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key, "en", { numeric: true }));
}

function listedValue(finding: ListedFinding): ListedValue {
  return { text: finding.text, reasons: [...finding.reasons], placeholder: finding.placeholder, kind: finding.kind, count: finding.count };
}

/** The people "¿Algo más que ocultar?" can add a name to, as the sheet names them. */
export function sheetPeople(sheet: ClientSheet): SheetPersonRef[] {
  const label = (person: SheetPerson) => [fullNameOf(person) || person.nicknames?.[0] || "", person.relation ? `(${person.relation})` : ""].filter(Boolean).join(" ");
  const out: SheetPersonRef[] = [];
  const client = sheet.client ?? {};
  if (fullNameOf(client) || client.nicknames?.length) out.push({ group: "client", index: 0, label: label(client) });
  for (const group of PERSON_GROUPS) {
    (sheet[group] ?? []).forEach((person, index) => {
      if (fullNameOf(person) || person.nicknames?.length) out.push({ group, index, label: label(person) });
    });
  }
  return out;
}

/* "Ocultar" and "¿Algo más que ocultar?": the sheet changed */

/**
 * The sheet with `text` added where she chose: the "other" list, a new person (a professional: "el nombre de la maestra"; first word
 * the first name, the rest the last name), or another name of a person already on it. Null when it cannot be added: empty, too
 * long, or the list is full. Already there: the sheet as it is.
 */
export function addToSheet(sheet: ClientSheet, text: string, target: HideTarget): ClientSheet | null {
  const value = text.replace(/\s+/gu, " ").trim();
  if (value === "" || value.length > MAX_SHEET_VALUE_LENGTH) return null;
  const next = structuredClone(cleanSheet(sheet));
  if (target.to === "other") {
    const other = next.other ?? [];
    if (other.some((known) => known.toLowerCase() === value.toLowerCase())) return next;
    if (other.length >= MAX_SHEET_LIST) return null;
    next.other = [...other, value];
    return next;
  }
  if (target.to === "new-person") {
    const people = next.professionals ?? [];
    if (people.length >= MAX_SHEET_PEOPLE) return null;
    const [firstName, ...rest] = value.split(" ");
    next.professionals = [...people, { firstName, ...(rest.length > 0 ? { lastName: rest.join(" ") } : {}) }];
    return next;
  }
  const person = target.group === "client" ? next.client : next[target.group]?.[target.index];
  if (!person || (target.group === "client" && target.index !== 0)) return null;
  const nicknames = person.nicknames ?? [];
  if (nicknames.some((known) => known.toLowerCase() === value.toLowerCase())) return next;
  if (nicknames.length >= MAX_SHEET_LIST) return null;
  person.nicknames = [...nicknames, value];
  return next;
}

/* The gate */

type Answer = { kind: "send"; asIs: string[] } | { kind: "cancel" } | { kind: "changed" } | { kind: "stopped" };

interface RunState {
  owner: number;
  notify: (update: SendReviewUpdate) => void;
  /** How many of the run's requests have gone: the first is hers, the others the app's. */
  sends: number;
  /** A screen left "preparing" (she changed the sheet): closed when the run ends without a new one. */
  preparing: string | null;
}

interface Waiting {
  owner: number;
  caseId: string;
  keys: SendKeys;
  confirmation: SendConfirmation | null;
  pending: string[];
  resolve: (answer: Answer) => void;
}

export type ChangeSheet = (caseId: string, change: (sheet: ClientSheet) => ClientSheet | null) => Promise<"saved" | "not-added" | "not-saved" | "unavailable">;

/** What the screen of a send keeps for "Ver el texto tal como se envía", by review id: the last few sends only. */
const KEPT_SCREENS = 20;

export class SendReviews {
  readonly #store: ConfirmationStore;
  readonly #changeSheet: ChangeSheet;
  readonly #now: () => string;
  readonly #runs = new WeakMap<AbortSignal, RunState>();
  readonly #waiting = new Map<string, Waiting>();
  readonly #sent = new Map<string, { owner: number; sources: ReadonlyArray<{ id: string; title: string; text: string }> }>();

  constructor(options: { store: ConfirmationStore; changeSheet: ChangeSheet; now?: () => string }) {
    this.#store = options.store;
    this.#changeSheet = options.changeSheet;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** The run started by a window: its requests are held for her answer. */
  attach(signal: AbortSignal, owner: number, notify: (update: SendReviewUpdate) => void): void {
    this.#runs.set(signal, { owner, notify, sends: 0, preparing: null });
  }

  /** The run ended: a screen still "preparing" closes. */
  detach(signal: AbortSignal): void {
    const run = this.#runs.get(signal);
    if (run?.preparing) run.notify({ type: "closed", reviewId: run.preparing });
    this.#runs.delete(signal);
  }

  /**
   * A run from a window, its requests held for her answer. When she changes the sheet on the screen of the run's first request,
   * the run is prepared again (`again`: the case read anew, with the new sheet) and started over; nothing was sent before it.
   */
  async *run(options: {
    owner: number;
    notify: (update: SendReviewUpdate) => void;
    signal: AbortSignal;
    start: (signal: AbortSignal) => AsyncIterable<RunEvent>;
    again: () => Promise<((signal: AbortSignal) => AsyncIterable<RunEvent>) | null>;
  }): AsyncGenerator<RunEvent> {
    const { signal } = options;
    this.attach(signal, options.owner, options.notify);
    try {
      let start = options.start;
      for (;;) {
        try {
          yield* start(signal);
          return;
        } catch (error) {
          if (!isPrepareAgain(error)) throw error;
        }
        if (signal.aborted) return;
        const next = await options.again();
        if (!next) {
          yield { type: "error", code: "case_unavailable", message: "The case could not be read to prepare the request again.", status: null };
          return;
        }
        const run = this.#runs.get(signal);
        if (run) run.sends = 0;
        start = next;
      }
    } finally {
      this.detach(signal);
    }
  }

  /**
   * Before a prepared request is sent: returns when it may go; throws SendHeld when she cancelled it or changed the sheet. A
   * request whose run no window attached is not held (a script's, a test's).
   */
  async clear(privacy: OutgoingPrivacy, signal: AbortSignal): Promise<void> {
    const run = this.#runs.get(signal);
    const review = privacy.review;
    if (!run || !review) return;
    const startedBy: SendStarter = run.sends === 0 ? "her" : "app";
    const found = privacy.foundValues;
    const listed = privacy.listedFindings;
    const keys = sendKeysOf(review.caseId, review.sheet, review.sourcesKey, found, listed);
    const confirmation = await this.#store.get(review.caseId);
    const reasons = reviewReasons(confirmation, keys);
    const pending = new Set(pendingListed(confirmation, keys));
    const reviewId = randomUUID();
    const screen: SendScreen = {
      reviewId,
      caseId: review.caseId,
      startedBy,
      reasons,
      groups: hiddenGroups(found),
      listed: listed.filter((value) => pending.has(value.text)).map(listedValue),
      confirmedAsIs: listed.filter((value) => !pending.has(value.text)).map(listedValue),
      pdfs: review.pdfs,
      sources: privacy.sentSources.map(({ id, title }) => ({ id, title })),
      hiddenCount: new Set(found.map((value) => value.kind + SEPARATOR + value.key)).size,
      people: sheetPeople(review.sheet),
    };
    this.#keep(reviewId, run.owner, privacy.sentSources);
    if (signal.aborted) throw new SendHeld("send_cancelled");
    if (reasons.length === 0) {
      run.sends++;
      run.preparing = null;
      run.notify({ type: "sent", screen });
      return;
    }
    const answer = await new Promise<Answer>((resolve) => {
      const stop = () => resolve({ kind: "stopped" });
      signal.addEventListener("abort", stop, { once: true });
      this.#waiting.set(reviewId, {
        owner: run.owner,
        caseId: review.caseId,
        keys,
        confirmation,
        pending: [...pending],
        resolve: (value) => {
          signal.removeEventListener("abort", stop);
          resolve(value);
        },
      });
      run.preparing = null;
      run.notify({ type: "review", screen });
    });
    this.#waiting.delete(reviewId);
    if (answer.kind === "send") {
      run.sends++;
      run.notify({ type: "closed", reviewId });
      run.notify({ type: "sent", screen: { ...screen, reasons: [], listed: [], confirmedAsIs: [...screen.confirmedAsIs, ...screen.listed] } });
      return;
    }
    if (answer.kind === "changed" && startedBy === "her") {
      run.preparing = reviewId;
      run.notify({ type: "preparing", reviewId, caseId: review.caseId });
      throw new SendHeld("prepare_again");
    }
    run.notify({ type: "closed", reviewId });
    throw new SendHeld(answer.kind === "changed" ? "sheet_changed" : "send_cancelled");
  }

  /** Her answer on the screen of a request that waits. */
  async answer(owner: number, reviewId: string, answer: SendReviewAnswer): Promise<SendReviewAnswerResult> {
    const waiting = this.#waiting.get(reviewId);
    if (!waiting || waiting.owner !== owner) return { outcome: "not-waiting" };
    if (answer.kind === "cancel") {
      waiting.resolve({ kind: "cancel" });
      return { outcome: "ok" };
    }
    if (answer.kind === "send") {
      const asIs = new Set(answer.asIs);
      if (waiting.pending.some((text) => !asIs.has(text))) return { outcome: "undecided" };
      const saved = await this.#store.set(waiting.caseId, confirmationAfter(waiting.confirmation, waiting.keys, answer.asIs, this.#now()));
      if (!saved) return { outcome: "not-saved" };
      // Answered twice while the save ran: the first answer counts.
      if (!this.#waiting.has(reviewId)) return { outcome: "not-waiting" };
      waiting.resolve({ kind: "send", asIs: answer.asIs });
      return { outcome: "ok" };
    }
    const changed = await this.#changeSheet(waiting.caseId, (sheet) => addToSheet(sheet, answer.text, answer.target));
    if (changed !== "saved") return { outcome: changed === "not-added" ? "not-added" : "not-saved" };
    if (!this.#waiting.has(reviewId)) return { outcome: "not-waiting" };
    waiting.resolve({ kind: "changed" });
    return { outcome: "ok" };
  }

  /** One source of a send exactly as it is sent ("Ver el texto tal como se envía"), for the window that was shown it. */
  sentSource(owner: number, reviewId: string, sourceId: string): SentSourceResult {
    const kept = this.#sent.get(reviewId);
    const source = kept && kept.owner === owner ? kept.sources.find((s) => s.id === sourceId) : undefined;
    return source ? { outcome: "read", title: source.title, text: source.text } : { outcome: "not-found" };
  }

  /** How many requests wait for her answer (tests). */
  get waiting(): number {
    return this.#waiting.size;
  }

  #keep(reviewId: string, owner: number, sources: ReadonlyArray<{ id: string; title: string; text: string }>): void {
    this.#sent.set(reviewId, { owner, sources: [...sources] });
    while (this.#sent.size > KEPT_SCREENS) this.#sent.delete(this.#sent.keys().next().value as string);
  }
}

/* The app's one gate */

let installed: SendReviews | null = null;

/** The app installs its gate once (src/main/index.ts); tests install their own. Returns what puts the previous one back. */
export function installSendReviews(reviews: SendReviews | null): () => void {
  const before = installed;
  installed = reviews;
  return () => {
    installed = before;
  };
}

/** Before a prepared request is sent (runSectionGeneration): see SendReviews.clear. */
export async function clearToSend(privacy: OutgoingPrivacy, signal: AbortSignal): Promise<void> {
  if (installed) await installed.clear(privacy, signal);
}
