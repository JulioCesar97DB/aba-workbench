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
import { openEngine, type FoundValue, type ListedFinding, type OutgoingPrivacy } from "./outgoing-privacy.ts";
import type { RestoreMap } from "./deidentify/index.ts";
import { nicknamePlaceholder } from "./deidentify/placeholders.ts";
import type { PersonGroup } from "./deidentify/sheet.ts";
import { MAX_CONFIRMED_HASHES, type ConfirmationStore, type SendConfirmation } from "./send-review-store.ts";

/*
 * The screen before each send (T9, PR 5; item 62, decision 6, accepted 2026-11-29). Every request
 * about a case, once prepared (de-identified), passes here before it reaches a provider
 * (runSectionGeneration calls clearToSend):
 * - the first send in a case shows the full screen, and so does a send with something new since the BCBA
 *   last confirmation in the case: an edited sheet, a new or changed source, a value found that the BCBA
 *   has not seen, or a value listed for the BCBA's review the BCBA has not decided on;
 * - otherwise it goes, and the window shows one line, "Se envía sin identificar · N datos ocultos ·
 *   Revisar", whose "Revisar" opens the screen of that send;
 * - a value listed for the BCBA's review is never sent before the BCBA decides on it: the BCBA hides it (it joins the
 *   sheet, and the request is prepared again), or says it may go as it is. Until then the request waits.
 * A request the app starts by itself (the consistency check after a version, a repair, the second
 * request of a draft) follows the same rule: it goes only when nothing is new, and otherwise it waits
 * for the BCBA on the same screen, which says the app started it. There is no "do not show again".
 *
 * Which request is hers: the first send of a run (a button she pressed); every later send of that run
 * is the app's. A run is known by its AbortSignal, which the window's IPC handler attaches (run()).
 * A request whose run is not attached (the tests' and scripts' own calls, which have no window) is not
 * held: there is no one to ask. The BCBA's confirmation is kept per case (src/main/send-review-store.ts),
 * as hashes only.
 */

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

/** Why a request was not sent from the screen: the BCBA cancelled it, or the BCBA changed the sheet (it is prepared again, or, for the app's own request, not sent). */
export type SendHeldCode = "send_cancelled" | "prepare_again" | "sheet_changed" | "not_reviewed";

export class SendHeld extends Error {
  readonly code: SendHeldCode;

  constructor(code: SendHeldCode) {
    super(
      code === "send_cancelled"
        ? "You cancelled the send on the screen before sending, so nothing was sent."
        : code === "prepare_again"
          ? "You changed what is hidden; the request is prepared again."
          : code === "not_reviewed"
            ? "The request did not come through the screen before sending, so nothing was sent."
            : "You changed what is hidden while the app waited to send its own request, so it was not sent.",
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
  /** Each value listed for the BCBA's review, by its text. */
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
 * ("first"), the sheet or the sources changed since, a value found the BCBA has not confirmed, or a value listed for the BCBA's review the BCBA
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

/** Whether the BCBA's "Puede ir tal cual" choices still hold: the same sheet. A new or changed source keeps them (each is the same text of the same case). */
function sameSheet(confirmation: SendConfirmation | null, keys: SendKeys): confirmation is SendConfirmation {
  return confirmation !== null && confirmation.sheet === keys.sheet;
}

/** The listed texts the BCBA has not decided on: every one when the sheet changed since the BCBA's confirmation. */
export function pendingListed(confirmation: SendConfirmation | null, keys: SendKeys): string[] {
  const asIs = new Set(sameSheet(confirmation, keys) ? confirmation.asIs : []);
  return [...keys.listed].filter(([, hash]) => !asIs.has(hash)).map(([text]) => text);
}

/**
 * The BCBA's confirmation after the BCBA sends from the screen: this sheet and these sources, every value found so far (with what the BCBA
 * confirmed before on the same sheet and sources: a request of another kind sends other texts, and they were seen), and the listed
 * values the BCBA said may go as they are (with those the BCBA let go before on the same sheet, whatever the sources).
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
    asIs: union(sameSheet(previous, keys) ? previous.asIs : [], asIsHashes),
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

function listedValue(finding: ListedFinding, hide: ListedValue["hide"]): ListedValue {
  return { text: finding.text, reasons: [...finding.reasons], placeholder: finding.placeholder, kind: finding.kind, count: finding.count, hide, words: [...finding.words] };
}

/* "Ocultar" on a value listed for the BCBA's review */

const PERSON_GROUP_OF: Partial<Record<FoundKind, SheetPersonRef["group"]>> = { client: "client", caregiver: "caregivers", family: "family", professional: "professionals" };
/**
 * The reasons that make a listed value a form of one person's name: added as another name of that person, it is hidden as that
 * person's placeholder, the one the screen shows. A sheet name in lowercase that is a common word ("rosa") is not: the core leaves a
 * person's common-word names in lowercase alone, so only "other" hides it (measured, T9 PR 5 review round 1).
 */
const NAME_FORM_REASONS: ReadonlySet<string> = new Set(["possible-nickname", "sound-alike"]);

const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();

/** The sheet's person a placeholder names ("[CAREGIVER 1]": the caregiver whose name the request restores it as), or null. */
export function personOf(placeholder: string, kind: FoundKind, sheet: ClientSheet, map: RestoreMap): { group: SheetPersonRef["group"]; index: number } | null {
  const group = PERSON_GROUP_OF[kind];
  if (!group) return null;
  if (group === "client") return { group, index: 0 };
  const label = PERSON_LABEL.exec(placeholder.replace(/^\[|\]$/gu, ""))?.[0];
  if (!label) return null;
  const values = new Set(map.entries.filter((entry) => PERSON_LABEL.exec(entry.placeholder.replace(/^\[|\]$/gu, ""))?.[0] === label).map((entry) => folded(entry.value)));
  const index = (sheet[group] ?? []).findIndex((person) => [person.firstName, person.lastName, person.preferredName, fullNameOf(person), ...(person.nicknames ?? [])].some((name) => name && values.has(folded(name))));
  return index === -1 ? null : { group, index };
}

/**
 * Where "Ocultar" may put a listed value on the sheet, best first: as another name of the person the row names (a form of that
 * person's name), then as another detail of the case. None for a part of a longer word: the core hides whole words only, so no
 * change of the sheet hides "mati" in "Automatic" (review round 1 of PR 5, M1).
 */
export function hidePlans(finding: ListedFinding, sheet: ClientSheet, map: RestoreMap): Array<{ target: HideTarget; shown: NonNullable<ListedValue["hide"]> }> {
  if (finding.reasons.every((reason) => reason === "name-inside-word")) return [];
  const plans: Array<{ target: HideTarget; shown: NonNullable<ListedValue["hide"]> }> = [];
  const person = finding.reasons.every((reason) => NAME_FORM_REASONS.has(reason)) ? personOf(finding.placeholder, finding.kind, sheet, map) : null;
  if (person) {
    // The placeholder it really goes as: one more nickname of that person, numbered as the core numbers them (review round 2, R2-1).
    const known = (person.group === "client" ? sheet.client : sheet[person.group]?.[person.index])?.nicknames?.length ?? 0;
    const placeholder = nicknamePlaceholder(finding.kind as PersonGroup, person.index, known, known + 1);
    plans.push({ target: { to: "person", ...person }, shown: { as: "person", placeholder } });
  }
  plans.push({ target: { to: "other" }, shown: { as: "other" } });
  return plans;
}

/** Whether a text holds `value` as a word of its own (letters and digits around it are another word). */
function holdsWord(text: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp("(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])", "u").test(text);
}

/**
 * Whether `sheet` hides `value` in every text of the request that holds it: it is no longer listed, and no longer there as a word.
 * Checked with the request's own engine before anything is written to the BCBA's sheet, so "Ocultar" never adds what hides nothing.
 */
export async function sheetHides(sheet: ClientSheet, value: string, texts: readonly string[], today: Date): Promise<boolean> {
  const lower = value.toLowerCase();
  const relevant = texts.filter((text) => text.toLowerCase().includes(lower));
  let engine: ReturnType<typeof openEngine> | null = null;
  try {
    // Inside the try: an engine that cannot start answers "cannot hide", never a save failure (review round 2, R2-3).
    engine = openEngine(sheet, today);
    for (const text of relevant) {
      const result = await engine.deidentify(text);
      if (result.possible.some((possible) => !possible.hidden && possible.text === value) || holdsWord(result.text, value)) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    await engine?.close().catch(() => undefined);
  }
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
 * The sheet with `text` added where the BCBA chose: the "other" list, a new person (a professional: "el nombre de la maestra"; first word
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
  /** How many of the run's requests have gone: the first is the BCBA's, the others the app's. */
  sends: number;
  /** A screen left "preparing" (the BCBA changed the sheet): closed when the run ends without a new one. */
  preparing: string | null;
  /** The BCBA pressed Cancel on one of its screens (the map's run, by parts): no request of the run goes after it (M1). */
  cancelled?: boolean;
}

interface Waiting {
  owner: number;
  caseId: string;
  keys: SendKeys;
  pending: string[];
  /** What "Ocultar" on a listed value needs: the request's sheet, restore map, texts as written, date and listed values. */
  privacy: OutgoingPrivacy;
  sheet: ClientSheet;
  /** The run it belongs to: Cancel on one screen of the map's run closes the run's other screens (review of item 153 PR 2, M1). */
  signal: AbortSignal;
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

  /** The run started by a window: its requests are held for the BCBA's answer. */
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
   * A run from a window, its requests held for the BCBA's answer. When the BCBA changes the sheet on the screen of the run's first request,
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
   * Before a prepared request is sent: returns when it may go; throws SendHeld when the BCBA cancelled it or changed the sheet. A
   * request whose run no window attached is not held (a script's, a test's).
   */
  async clear(privacy: OutgoingPrivacy, signal: AbortSignal): Promise<void> {
    const run = this.#runs.get(signal);
    const review = privacy.review;
    // Fail closed (review round 1 of PR 5, S3): with the screen in the app, a request about a case goes only through it. One whose run
    // no window attached, or with no case to review, is a path that skipped the screen: nothing is sent.
    if (!run || !review) throw new SendHeld("not_reviewed");
    if (run.cancelled) throw new SendHeld("send_cancelled");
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
      listed: listed.filter((value) => pending.has(value.text)).map((value) => listedValue(value, hidePlans(value, review.sheet, privacy.map)[0]?.shown ?? null)),
      confirmedAsIs: listed.filter((value) => !pending.has(value.text)).map((value) => listedValue(value, null)),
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
        pending: [...pending],
        privacy,
        sheet: review.sheet,
        signal,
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

  /** The BCBA's answer on the screen of a request that waits. */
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
      // Read again now: another request of the case may have been confirmed while this one waited (review round 1 of PR 5, N7).
      const latest = await this.#store.get(waiting.caseId);
      const saved = await this.#store.set(waiting.caseId, confirmationAfter(latest, waiting.keys, answer.asIs, this.#now()));
      if (!saved) return { outcome: "not-saved" };
      // Answered twice while the save ran: the first answer counts.
      if (!this.#waiting.has(reviewId)) return { outcome: "not-waiting" };
      waiting.resolve({ kind: "send", asIs: answer.asIs });
      return { outcome: "ok" };
    }
    if (answer.kind === "hide-listed") return this.#hideListed(reviewId, waiting, answer.text);
    const changed = await this.#changeSheet(waiting.caseId, (sheet) => addToSheet(sheet, answer.text, answer.target));
    if (changed !== "saved") return { outcome: changed === "not-added" ? "not-added" : "not-saved" };
    if (!this.#waiting.has(reviewId)) return { outcome: "not-waiting" };
    waiting.resolve({ kind: "changed" });
    return { outcome: "ok" };
  }

  /**
   * "Ocultar" on a listed value: the first place on the sheet that really hides it in the request's texts (checked with the engine),
   * then the request is prepared again. When none does (a part of a longer word, a number spread over score cells), nothing is
   * written and the screen says why (review round 1 of PR 5, M1).
   */
  async #hideListed(reviewId: string, waiting: Waiting, text: string): Promise<SendReviewAnswerResult> {
    const finding = waiting.privacy.listedFindings.find((value) => value.text === text && waiting.pending.includes(value.text));
    if (!finding) return { outcome: "cannot-hide" };
    for (const plan of hidePlans(finding, waiting.sheet, waiting.privacy.map)) {
      const next = addToSheet(waiting.sheet, finding.text, plan.target);
      if (!next || !(await sheetHides(next, finding.text, waiting.privacy.originalTexts, waiting.privacy.today))) continue;
      const changed = await this.#changeSheet(waiting.caseId, (sheet) => addToSheet(sheet, finding.text, plan.target));
      if (changed !== "saved") return { outcome: changed === "not-added" ? "not-added" : "not-saved" };
      if (!this.#waiting.has(reviewId)) return { outcome: "not-waiting" };
      waiting.resolve({ kind: "changed" });
      return { outcome: "ok" };
    }
    return { outcome: "cannot-hide" };
  }

  /** One source of a send exactly as it is sent ("Ver el texto tal como se envía"), for the window that was shown it. */
  sentSource(owner: number, reviewId: string, sourceId: string): SentSourceResult {
    const kept = this.#sent.get(reviewId);
    const source = kept && kept.owner === owner ? kept.sources.find((s) => s.id === sourceId) : undefined;
    return source ? { outcome: "read", title: source.title, text: source.text } : { outcome: "not-found" };
  }

  /** Closes every screen of a run that waits for the BCBA's answer, as Cancel does, and refuses the run's later requests: none is sent. */
  cancelRun(signal: AbortSignal): void {
    const run = this.#runs.get(signal);
    if (run) run.cancelled = true;
    for (const waiting of [...this.#waiting.values()]) if (waiting.signal === signal) waiting.resolve({ kind: "cancel" });
  }

  /** How many requests wait for the BCBA's answer (tests). */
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

/** Cancel on one screen of a run stops the whole run: its other waiting screens close and send nothing (SendReviews.cancelRun). */
export function cancelSends(signal: AbortSignal): void {
  installed?.cancelRun(signal);
}

/** Before a prepared request is sent (runSectionGeneration): see SendReviews.clear. */
export async function clearToSend(privacy: OutgoingPrivacy, signal: AbortSignal): Promise<void> {
  if (installed) await installed.clear(privacy, signal);
}
