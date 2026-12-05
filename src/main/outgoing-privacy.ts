import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BRACKETED, DEFAULT_WORKER_SCRIPT, DeidentifyThread, isLabelLike, labelKey, PLACEHOLDER_WORDS, RawInputError, reidentify, type ClientSheet, type DeidentifyResult, type MapEntry, type Possible, type RestoreMap, type Unrestored } from "./deidentify/index.ts";
import type { FoundKind } from "./deidentify/sheet.ts";
import type { PdfNote } from "../shared/send-review.ts";

/*
 * The de-identification of one request about a case (T9, PR 4; owner's decisions of item 62):
 * one engine (a DeidentifyThread, with the case's client sheet and today's date) for the
 * request and everything it sends again (a plain-JSON resend, its repairs), so every text of it
 * shares one set of placeholders. src/main/outgoing.ts is its only caller: the sources go
 * first, in their order, so their placeholders never depend on the task and the cached prefix
 * stays byte for byte the same from one request to the next; then every other text.
 *
 * Fail closed (decision 7): any failure of the engine (raw or encoded text, a time-out, a
 * crash) is a PrivacyFailure, and the request is not sent. Nothing here logs a text or a value.
 */

/**
 * What the screen before sending needs to know about the case a request is about (T9, PR 5): which case, its sheet, what its
 * sources are (a fingerprint), and its PDFs whose pages are not all sent. Null for a request outside the app (a script).
 */
export interface ReviewContext {
  caseId: string;
  sheet: ClientSheet;
  /** A fingerprint of the case's sources as sent: a new, edited, removed or read-again source changes it. */
  sourcesKey: string;
  pdfs: PdfNote[];
}

/** One value hidden in a request, by placeholder: what the screen shows. */
export interface FoundValue {
  placeholder: string;
  /** The value as the screen shows it. */
  value: string;
  /** The value as the BCBA's confirmation knows it: the same in every request however it was written there (case and spaces ignored). */
  key: string;
  kind: FoundKind;
  source: "sheet" | "pattern";
  count: number;
  forms: string[];
}

/** One value listed for the BCBA's review in a request (left as it is), by its text. */
export interface ListedFinding {
  text: string;
  reasons: Possible["reason"][];
  placeholder: string;
  kind: FoundKind;
  count: number;
  /** For a value inside a longer word: each whole word it was found in ("Automatic" for "mati"). */
  words: string[];
}

/** The whole word around a stretch of a text (letters and digits on both sides). */
function wordAround(text: string, start: number, end: number): string {
  let from = start;
  let to = end;
  while (from > 0 && /[\p{L}\p{N}\p{M}]/u.test(text[from - 1])) from--;
  while (to < text.length && /[\p{L}\p{N}\p{M}]/u.test(text[to])) to++;
  return text.slice(from, to).slice(0, 80);
}

/** An engine for one check outside a request (the screen's "Ocultar": would this sheet hide that value?). The caller closes it. */
export function openEngine(sheet: ClientSheet, today: Date): DeidentifyEngine {
  return engineFactory(sheet, { today });
}

/** What de-identifies a request's texts: the worker thread in the app; tests and scripts may pass their own. */
export interface DeidentifyEngine {
  deidentify(text: string): Promise<DeidentifyResult>;
  close(): Promise<void>;
}

export type DeidentifyEngineFactory = (sheet: ClientSheet, options: { today: Date }) => DeidentifyEngine;

/**
 * The worker script: the built one next to the main process bundle (out/main/deidentify-worker.js), or, when the app runs from
 * its sources (the tests, pnpm eval, map-verify and plan-verify under Node), the thread's TypeScript source.
 */
export function deidentifyWorkerScript(): string | URL {
  if (existsSync(DEFAULT_WORKER_SCRIPT)) return DEFAULT_WORKER_SCRIPT;
  const source = new URL("./deidentify/thread.ts", import.meta.url);
  return existsSync(fileURLToPath(source)) ? source : DEFAULT_WORKER_SCRIPT;
}

const threadEngine: DeidentifyEngineFactory = (sheet, options) => new DeidentifyThread(sheet, options, deidentifyWorkerScript());

let engineFactory: DeidentifyEngineFactory = threadEngine;

/** Development and tests only: another engine (an in-process one, a failing one). Returns what puts the default back. */
export function setDeidentifyEngine(factory: DeidentifyEngineFactory | null): () => void {
  const before = engineFactory;
  engineFactory = factory ?? threadEngine;
  return () => {
    engineFactory = before;
  };
}

/** Why a request was not sent: the screen says it in the BCBA's words, by code (src/renderer/src/ai-errors.ts). */
export type PrivacyFailureCode = "raw_input" | "deidentify_failed" | "pdf_not_read";

export class PrivacyFailure extends Error {
  readonly code: PrivacyFailureCode;

  constructor(code: PrivacyFailureCode, message: string) {
    super(message);
    this.name = "PrivacyFailure";
    this.code = code;
  }
}

/** The error event a request that was not sent reports: a PrivacyFailure's own, or null for any other error. */
export function privacyFailureEvent(error: unknown): { type: "error"; code: PrivacyFailureCode; message: string; status: null } | null {
  return error instanceof PrivacyFailure ? { type: "error", code: error.code, message: error.message, status: null } : null;
}

/** What a placeholder the model invented or garbled becomes when restored: the app's own marker, which the BCBA resolves (M1). */
export const INVENTED_MARK = "[CHECK: the AI left a placeholder here]";
/** A value that is a bracketed label as written (what the engine sends as [OTHER n]). */
const BRACKETED_VALUE = /^\s*\\?[[{<\u{3010}\u{00AB}][\s\S]*[\]}>\u{3011}\u{00BB}]\s*$/u;
/** A stretch that starts with a bracket (or an escaped one). */
const OPENS_BRACKET = /^\\?[[{<\u{3010}\u{00AB}]/u;
const OPENS_ANYWHERE = /[[{<\u{3010}\u{00AB}]/u;
/**
 * The first words of what reads as a placeholder the model made up: the core's own placeholder words, and the words models use for
 * one ([CHILD], [CLIENTE], [NOMBRE DEL CLIENTE]). Any other bracketed term in capitals is the text's own ([PECS], [CPT 97153]) and is
 * left as written (review round 2 of PR 4, S1).
 */
const MADE_UP_WORDS = new Set([...PLACEHOLDER_WORDS, "CHILD", "CLIENTE", "NOMBRE", "CUIDADOR", "NINO", "NINA", "PARENT", "INSERT", "REDACTED"]);
/**
 * Every word a made-up placeholder is written with: placeholder and label words, a possessive's S, OF ("[name of child]"), the Spanish
 * DE, DEL, LA, EL, and numbers. A bracketed phrase with any other word is the text's own ("[CAREGIVER TRAINING]", "[FAMILY GOALS]",
 * "[DATE OF SERVICE]"; review round 3 of PR 4, S2).
 */
const MADE_UP_LABEL_WORDS = new Set([...MADE_UP_WORDS, "FULL", "LAST", "FIRST", "INITIALS", "NICKNAME", "MONTH", "DAY", "YEAR", "AND", "NAME", "S", "OF", "DE", "DEL", "LA", "EL"]);
/** The words after a label's own that make it another placeholder ("CLIENT FULL NAME", "DOB MONTH AND YEAR"). */
const LABEL_MORE = /(?:^|\s)(?:FULL|LAST|FIRST|INITIALS|NICKNAME|MONTH|DAY|YEAR)(?:\s|$)/u;
/** A bracketed stretch in one of the pairs a model writes a placeholder in (not angle brackets, which tags of the text use). */
const PAIRED = /^(?:\[\[[^\]]*\]\]|\{\{[^}]*\}\}|\{[^}]*\}|\\\[[^\]]*\\\]|\u{3010}[^\u{3011}]*\u{3011}|\u{00AB}[^\u{00BB}]*\u{00BB}|\[[^\]]*\])$/u;

/** An id the app made (randomUUID): never case content, and never de-identified (the core's ID pattern can take one). */
const APP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export function isAppId(text: string): boolean {
  return APP_ID.test(text);
}

/**
 * One request's de-identification. Every text goes through `text` (or `json` and `value` for structured content); the
 * same text gives the same result for the whole request, so a resend or a repair sends what the first try sent.
 */
export class OutgoingPrivacy {
  readonly #engine: DeidentifyEngine;
  readonly #results = new Map<string, Promise<string>>();
  #map: RestoreMap = { entries: [] };
  #decoded: RestoreMap = { entries: [] };
  #closed = false;
  #failure: PrivacyFailure | null = null;
  #sources = false;
  #listed = 0;
  readonly #possible: string[] = [];
  /** Every value hidden, by placeholder, and every value listed for the BCBA's review, by text: what the screen before sending shows (PR 5). */
  readonly #hidden = new Map<string, { kind: FoundKind; source: "sheet" | "pattern"; count: number; forms: Set<string> }>();
  readonly #listedFound = new Map<string, { reasons: Set<Possible["reason"]>; placeholder: string; kind: FoundKind; count: number; words: Set<string> }>();
  readonly #today: Date;
  /** The sources as sent, in order: "Ver el texto tal como se envía". */
  readonly #sentSources: Array<{ id: string; title: string; text: string }> = [];
  /** The case the request is about, for the screen before sending; null outside the app. */
  readonly review: ReviewContext | null;
  /**
   * Placeholders issued when a repair de-identified the model's own text again for a bracketed label it made up ("[CLIENT NAME]"
   * sent back as "[OTHER 1]"): never a placeholder of the case's, so still a problem wherever the model writes it, and never
   * restored as written (review round 1 of PR 4, M1).
   */
  readonly #invented = new Set<string>();
  /** Every text as sent (placeholder form): a bare label written there is the text's own, never a placeholder the model dropped brackets from. */
  readonly #sent = new Set<string>();

  /**
   * Whether [CLIENT] stands for the child's first name in this case: the sheet has the client's first name or the name the BCBA goes by.
   * Only then are the requests told to write [CLIENT] for it (review r1 M1): with neither, [CLIENT] restores to nothing (a [CHECK])
   * or to the last name.
   */
  readonly clientNamed: boolean;

  private constructor(engine: DeidentifyEngine, review: ReviewContext | null, today: Date, clientNamed: boolean) {
    this.#engine = engine;
    this.review = review;
    this.#today = today;
    this.clientNamed = clientNamed;
  }

  /** A new request's de-identification, with the case's sheet and today's date. */
  static open(sheet: ClientSheet, options: { today?: Date; review?: ReviewContext } = {}): OutgoingPrivacy {
    let engine: DeidentifyEngine;
    const today = options.today ?? new Date();
    try {
      engine = engineFactory(sheet, { today });
    } catch {
      throw new PrivacyFailure("deidentify_failed", "De-identification could not start.");
    }
    const named = [sheet.client?.firstName, sheet.client?.preferredName].some((name) => typeof name === "string" && name.trim() !== "");
    return new OutgoingPrivacy(engine, options.review ?? null, today, named);
  }

  /** Placeholder to value, for restoring what comes back. Stays on the BCBA's computer. */
  get map(): RestoreMap {
    return this.#map;
  }

  /** Whether the sources were de-identified first (outgoing.ts checks it before any other text). */
  get sourcesDone(): boolean {
    return this.#sources;
  }

  markSourcesDone(): void {
    this.#sources = true;
  }

  /** How many values of the request were listed for the BCBA's review and sent as they are (PR 5's screen shows them). */
  get listedForReview(): number {
    return this.#listed;
  }

  /** The texts listed for the BCBA's review (each once): the screen before sending holds the request until the BCBA decides on each (PR 5). */
  get listedTexts(): readonly string[] {
    return this.#possible;
  }

  /**
   * One text of the case, de-identified. `where` names it in the reason, never its content. What it sends is what the request sent
   * from the case: a bare label there is the text's own (#sentBare); what a repair sends back (again) is not (review round 3, S1).
   */
  async text(text: string, where = "a text of the case"): Promise<string> {
    const sent = await this.#deidentify(text, where);
    this.#sent.add(sent);
    return sent;
  }

  #deidentify(text: string, where: string): Promise<string> {
    if (this.#failure) return Promise.reject(this.#failure);
    if (this.#closed) return Promise.reject(new PrivacyFailure("deidentify_failed", "De-identification was closed before the request was ready."));
    if (text === "" || isAppId(text)) return Promise.resolve(text);
    let pending = this.#results.get(text);
    if (!pending) {
      pending = this.#engine.deidentify(text).then(
        (result) => {
          this.#map = mergeMaps(this.#map, result.map);
          this.#decoded = { entries: this.#map.entries.map((e) => (e.decoded !== undefined ? { ...e, value: e.decoded } : e)) };
          for (const f of result.found) {
            const known = this.#hidden.get(f.placeholder);
            if (known) {
              known.count += f.count;
              for (const form of f.originals) known.forms.add(form);
            } else this.#hidden.set(f.placeholder, { kind: f.kind, source: f.source, count: f.count, forms: new Set(f.originals) });
          }
          for (const p of result.possible) {
            if (p.hidden) continue;
            this.#listed++;
            if (!this.#possible.includes(p.text)) this.#possible.push(p.text);
            const known = this.#listedFound.get(p.text) ?? { reasons: new Set<Possible["reason"]>(), placeholder: p.placeholder, kind: p.kind, count: 0, words: new Set<string>() };
            known.reasons.add(p.reason);
            known.count++;
            // The whole word it sits in, when it is part of a longer one ("mati" in "Automatic"): the screen names it.
            if (p.reason === "name-inside-word") known.words.add(wordAround(text, p.start, p.end));
            this.#listedFound.set(p.text, known);
          }
          return result.text;
        },
        (error: unknown) => {
          this.#failure ??=
            error instanceof RawInputError
              ? new PrivacyFailure("raw_input", `${where} looks like raw or encoded text (${error.reasons.join(", ")}), so nothing was sent.`)
              : new PrivacyFailure("deidentify_failed", "De-identification failed or took too long, so nothing was sent.");
          throw this.#failure;
        },
      );
      this.#results.set(text, pending);
    }
    return pending;
  }

  /** Every value hidden in the request so far, with how it was written, and what is sent in its place. */
  get foundValues(): FoundValue[] {
    const values = new Map(this.#map.entries.map((entry) => [entry.placeholder, entry.value]));
    return [...this.#hidden.entries()].map(([placeholder, f]) => {
      const forms = [...f.forms];
      // Shown as it is usually written: a form in capitals ("VALERIA FICTICIA", a heading) only when it is the only one.
      const restored = values.get(placeholder) ?? forms[0] ?? "";
      const shown = restored === restored.toUpperCase() ? (forms.find((form) => form !== form.toUpperCase()) ?? restored) : restored;
      return { placeholder, value: shown, key: restored.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim(), kind: f.kind, source: f.source, count: f.count, forms };
    });
  }

  /** Every value listed for the BCBA's review in the request so far, with why. */
  get listedFindings(): ListedFinding[] {
    return [...this.#listedFound.entries()].map(([text, l]) => ({ text, reasons: [...l.reasons], placeholder: l.placeholder, kind: l.kind, count: l.count, words: [...l.words] }));
  }

  /** Every text of the case the request de-identified, as the BCBA wrote it: what "Ocultar" checks a change of the sheet against. Stays on the BCBA's computer. */
  get originalTexts(): string[] {
    return [...this.#results.keys()];
  }

  /** The date the request's dates were read against. */
  get today(): Date {
    return this.#today;
  }

  /** The sources as sent (placeholder form), in order. */
  get sentSources(): ReadonlyArray<{ id: string; title: string; text: string }> {
    return this.#sentSources;
  }

  /** outgoing.ts records each source as it sends it. */
  recordSource(source: { id: string; title: string; text: string }): void {
    this.#sentSources.push(source);
  }

  /** The same for a text that may be absent. */
  async optional(text: string | null | undefined, where?: string): Promise<string | null> {
    return text === null || text === undefined ? null : this.text(text, where);
  }

  /**
   * Structured content (the BCBA's map, the plan, the behaviors), string by string: every string value and every key that is not an
   * id the app made, and every number whose digits de-identification changes (sent as its placeholder, a string). The
   * structure stays as it is, so the checks read exactly what was sent.
   */
  async value<T>(value: T, where?: string): Promise<T> {
    const walk = async (v: unknown): Promise<unknown> => {
      if (typeof v === "string") return this.text(v, where);
      if (typeof v === "number" && Number.isFinite(v)) {
        const text = String(v);
        const sent = await this.text(text, where);
        return sent === text ? v : sent;
      }
      if (Array.isArray(v)) {
        const out: unknown[] = [];
        for (const item of v) out.push(await walk(item));
        return out;
      }
      if (v !== null && typeof v === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(v)) out[await this.text(key, where)] = await walk(entry);
        return out;
      }
      return v;
    };
    return (await walk(value)) as T;
  }

  /** A JSON text, de-identified value by value; returned as JSON again, and parsed (what the checks read). */
  async json(text: string, where?: string): Promise<{ text: string; value: unknown }> {
    const value = await this.value(JSON.parse(text) as unknown, where);
    return { text: JSON.stringify(value), value };
  }

  /** The same for a JSON text that may be absent. */
  async optionalJson(text: string | null, where?: string): Promise<string | null> {
    return text === null ? null : (await this.json(text, where)).text;
  }

  /**
   * A text already in placeholder form (what the model wrote, and the problems the checks found in it), de-identified again:
   * a value the model echoes or guesses, or one listed for the BCBA's review, is hidden like any other before a repair sends it back.
   * The text is restored, then de-identified whole; a placeholder the request did not issue goes back as [OTHER n].
   */
  async again(text: string, where = "A repair", decoded = false): Promise<string> {
    // Restored first, then de-identified whole: a value keeps its context (a value right beside a placeholder, one inside a
    // quoted JSON fragment), which de-identifying the pieces between placeholders lost (full payload sweep, T9 PR 4). Restore is
    // exact and the engine keeps its placeholders, so every issued placeholder comes back the same.
    const before = new Set(this.#map.entries.map((entry) => entry.placeholder));
    const map = decoded ? this.#decoded : this.#map;
    const sent = await this.#deidentify(this.#exactRestore(this.#normalized(text, map), map), where);
    for (const entry of this.#map.entries) if (!before.has(entry.placeholder) && BRACKETED_VALUE.test(entry.value)) this.#invented.add(entry.placeholder);
    return sent;
  }

  /**
   * Only this request's placeholders, exactly as issued, put back: what again() de-identifies again. The general restore also reads
   * what models do to a placeholder ("<client>", "{DOB}"), and would turn tags of the text itself into values ("<dob>04/17/2020"
   * read as "04/17/202004/17/2020"), which the engine could then not read whole (full payload sweep's stripped reader, review
   * round 1 of PR 4). A variant left as written is bracketed text, sent as [OTHER n].
   */
  #exactRestore(text: string, map: RestoreMap): string {
    const entries = [...map.entries].sort((a, b) => b.placeholder.length - a.placeholder.length);
    if (entries.length === 0) return text;
    const byPlaceholder = new Map(entries.map((entry) => [entry.placeholder, entry.value]));
    const pattern = new RegExp(entries.map((entry) => entry.placeholder.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"), "gu");
    return text.replace(pattern, (placeholder) => byPlaceholder.get(placeholder) ?? placeholder);
  }

  /**
   * An issued placeholder written in another pair of brackets ("{CLIENT FULL NAME}", "[CLIENT_FULL_NAME]", "[[CLIENT]]"), as the core
   * restores it, written as issued, so a repair restores it too rather than sending it back as [OTHER n] (review round 2 of PR 4, N1).
   * Only in capitals, never in angle brackets and never touching a letter or digit: "<dob>04/17/2020" or "{dob}" is the text's own tag.
   */
  #normalized(text: string, map: RestoreMap): string {
    const byKey = new Map(map.entries.map((entry) => [labelKey(entry.placeholder.slice(1, -1)), entry.placeholder]));
    return text.replace(BRACKETED, (whole: string, inner: string, offset: number) => {
      const placeholder = byKey.get(labelKey(inner));
      if (!placeholder || whole === placeholder || !PAIRED.test(whole) || !isLabelLike(inner) || inner !== inner.toUpperCase()) return whole;
      if (/[\p{L}\p{N}]/u.test(text[offset - 1] ?? "") || /[\p{L}\p{N}]/u.test(text[offset + whole.length] ?? "")) return whole;
      return placeholder;
    });
  }

  /** A repair's previous answer: JSON value by value (ids kept), or, when it could not be read as JSON, the whole text. */
  async againJson(text: string, where = "A repair"): Promise<string> {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return this.again(text, where);
    }
    const walk = async (v: unknown): Promise<unknown> => {
      if (typeof v === "string") return isAppId(v) ? v : this.again(v, where, true);
      if (Array.isArray(v)) {
        const out: unknown[] = [];
        for (const item of v) out.push(await walk(item));
        return out;
      }
      if (v !== null && typeof v === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(v)) out[key] = await walk(entry);
        return out;
      }
      return v;
    };
    return JSON.stringify(await walk(value));
  }

  /**
   * What the model wrote, with the placeholders put back. A placeholder it invented or garbled (in brackets, or with a bracket
   * missing) is never shown to the BCBA as written: it becomes the app's marker INVENTED_MARK, which the BCBA resolves like any [CHECK].
   */
  restore(text: string): string {
    return this.#restoreClean(text, this.#map);
  }

  #restoreClean(text: string, map: RestoreMap): string {
    const spans = this.#found(text, map).sort((a, b) => b.start - a.start);
    let marked = text;
    for (const span of spans) marked = marked.slice(0, span.start) + INVENTED_MARK + marked.slice(span.end);
    // Without the repair's invented placeholders: whatever of them was not found is still never restored to the label it stood for.
    return reidentify(marked, this.#issued(map)).text;
  }

  /** The map without the placeholders a repair issued for a label the model made up (review round 2 of PR 4, M1). */
  #issued(map: RestoreMap): RestoreMap {
    return this.#invented.size === 0 ? map : { entries: map.entries.filter((entry) => !this.#invented.has(entry.placeholder)) };
  }

  /**
   * What the model invented or garbled: a placeholder it made up, in any brackets ([CLIENT NAME], and a repair's [OTHER n] written in
   * any form the core reads, {OTHER 1}, [OTHER_1], <OTHER 1>: none is issued once the repair's are left out of the map, review round 2
   * of PR 4, M1), one with a bracket missing, and an issued label written bare (S2). A bracketed term of the text's own ([PECS],
   * [CPT 97153]) is not one (S1).
   */
  #found(text: string, map: RestoreMap): Unrestored[] {
    const out: Unrestored[] = [];
    const add = (u: Unrestored) => {
      if (!out.some((o) => u.start < o.end && o.start < u.end)) out.push(u);
    };
    for (const u of reidentify(text, this.#issued(map)).unrestored) if (this.#counts(u)) add(u);
    // With the repair's placeholders again: one of them with a bracket missing ("OTHER 1]") is garbled like any other.
    if (this.#invented.size > 0) for (const u of reidentify(text, map).unrestored) if (u.reason !== "unknown-placeholder" && this.#counts(u)) add(u);
    return out.sort((a, b) => a.start - b.start);
  }

  #counts(u: Unrestored): boolean {
    if (u.reason === "missing-bracket") return true;
    const key = labelKey(u.text);
    if (OPENS_BRACKET.test(u.text)) {
      const words = key.split(" ");
      return u.reason === "unknown-placeholder" && MADE_UP_WORDS.has(words[0]) && words.every((word) => /^\d+$/u.test(word) || MADE_UP_LABEL_WORDS.has(word));
    }
    // Written bare: only an issued label with a number or more label words ("CAREGIVER 1 FULL NAME", "(CLIENT FULL NAME)"), and
    // only when the request did not send it bare itself: "CLIENT NAME:" heading the BCBA's form, "The CLIENT was cooperative" (S1, S2).
    if (!/\d/u.test(key) && !(u.reason === "no-brackets" && LABEL_MORE.test(key))) return false;
    return !this.#sentBare(u.text);
  }

  #sentBare(label: string): boolean {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const pattern = new RegExp("(?<![\\p{L}\\p{N}\\[])" + escaped + "(?![\\p{L}\\p{N}\\]])", "u");
    return [...this.#sent].some((text) => pattern.test(text));
  }

  /**
   * What in a text of the answer looks like a placeholder and is not one this request sent ([CLIENT NAME], [CAREGIVER 3],
   * a bracket missing, or what a repair sent for one the model made up): the model invented or garbled it. In placeholder form,
   * for the checks: each is a problem to repair. A bare label counts only as #found says ("CLIENT NAME:" heading a form is ordinary
   * text, review round 1 of PR 4, S1; "CAREGIVER 1 FULL NAME" the request did not send bare is not, review round 2, S2).
   */
  unrestored(text: string): Unrestored[] {
    return this.#found(text, this.#decoded);
  }

  /**
   * A parsed answer restored in place, string by string (its objects stay the same objects, so what the checks found about
   * each still holds): each string with the values as JSON decodes them, a placeholder invented or garbled made the app's marker;
   * a string that is exactly the placeholder of a bare JSON number comes back as that number's text (a string: the answer's schema
   * holds strings). A key that holds a placeholder is restored too, in its place.
   */
  restoreInPlace<T>(value: T): T {
    const one = (text: string): string => {
      if (/^\[[^[\]]+\]$/u.test(text)) {
        const bare = this.#map.entries.find((e) => e.unquote && e.placeholder.toUpperCase() === text.toUpperCase());
        if (bare) return bare.value;
      }
      return this.#restoreClean(text, this.#decoded);
    };
    const walk = (v: unknown): unknown => {
      if (typeof v === "string") return one(v);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) v[i] = walk(v[i]);
        return v;
      }
      if (v !== null && typeof v === "object") {
        const node = v as Record<string, unknown>;
        const keys = Object.keys(node);
        const entries = keys.map((key) => [OPENS_ANYWHERE.test(key) ? one(key) : key, walk(node[key])] as const);
        if (entries.some(([key], i) => key !== keys[i])) for (const key of keys) delete node[key];
        for (const [key, entry] of entries) node[key] = entry;
        return v;
      }
      return v;
    };
    return walk(value) as T;
  }

  /** Ends the engine. The request's restore map stays for what is still to come back. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#engine.close().catch(() => undefined);
  }
}

/** Every placeholder of both maps; a later result's entry wins (the engine's map only grows). */
function mergeMaps(a: RestoreMap, b: RestoreMap): RestoreMap {
  const byPlaceholder = new Map<string, MapEntry>(a.entries.map((e) => [e.placeholder, e]));
  for (const entry of b.entries) byPlaceholder.set(entry.placeholder, entry);
  return { entries: [...byPlaceholder.values()] };
}
