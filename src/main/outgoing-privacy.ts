import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_WORKER_SCRIPT, DeidentifyThread, RawInputError, reidentify, type ClientSheet, type DeidentifyResult, type MapEntry, type RestoreMap, type Unrestored } from "./deidentify/index.ts";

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

/** Why a request was not sent: the screen says it in her words, by code (src/renderer/src/ai-errors.ts). */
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

/** What a placeholder the model invented or garbled becomes when restored: the app's own marker, which she resolves (M1). */
export const INVENTED_MARK = "[CHECK: the AI left a placeholder here]";
/** A value that is a bracketed label as written (what the engine sends as [OTHER n]). */
const BRACKETED_VALUE = /^\s*\\?[[{<\u{3010}\u{00AB}][\s\S]*[\]}>\u{3011}\u{00BB}]\s*$/u;
/** A stretch that starts with a bracket (or an escaped one). */
const OPENS_BRACKET = /^\\?[[{<\u{3010}\u{00AB}]/u;
const OPENS_ANYWHERE = /[[{<\u{3010}\u{00AB}]/u;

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
  /**
   * Placeholders issued when a repair de-identified the model's own text again for a bracketed label it made up ("[CLIENT NAME]"
   * sent back as "[OTHER 1]"): never a placeholder of the case's, so still a problem wherever the model writes it, and never
   * restored as written (review round 1 of PR 4, M1).
   */
  readonly #invented = new Set<string>();

  private constructor(engine: DeidentifyEngine) {
    this.#engine = engine;
  }

  /** A new request's de-identification, with the case's sheet and today's date. */
  static open(sheet: ClientSheet, options: { today?: Date } = {}): OutgoingPrivacy {
    let engine: DeidentifyEngine;
    try {
      engine = engineFactory(sheet, { today: options.today ?? new Date() });
    } catch {
      throw new PrivacyFailure("deidentify_failed", "De-identification could not start.");
    }
    return new OutgoingPrivacy(engine);
  }

  /** Placeholder to value, for restoring what comes back. Stays on her computer. */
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

  /** How many values of the request were listed for her review and sent as they are (PR 5's screen shows them). */
  get listedForReview(): number {
    return this.#listed;
  }

  /** The texts listed for her review and sent as they are (each once): what PR 5's screen will show. */
  get listedTexts(): readonly string[] {
    return this.#possible;
  }

  /** One text, de-identified. `where` names it in the reason, never its content. */
  text(text: string, where = "a text of the case"): Promise<string> {
    if (this.#failure) return Promise.reject(this.#failure);
    if (this.#closed) return Promise.reject(new PrivacyFailure("deidentify_failed", "De-identification was closed before the request was ready."));
    if (text === "" || isAppId(text)) return Promise.resolve(text);
    let pending = this.#results.get(text);
    if (!pending) {
      pending = this.#engine.deidentify(text).then(
        (result) => {
          this.#map = mergeMaps(this.#map, result.map);
          this.#decoded = { entries: this.#map.entries.map((e) => (e.decoded !== undefined ? { ...e, value: e.decoded } : e)) };
          for (const p of result.possible) {
            if (p.hidden) continue;
            this.#listed++;
            if (!this.#possible.includes(p.text)) this.#possible.push(p.text);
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

  /** The same for a text that may be absent. */
  async optional(text: string | null | undefined, where?: string): Promise<string | null> {
    return text === null || text === undefined ? null : this.text(text, where);
  }

  /**
   * Structured content (her map, the plan, the behaviors), string by string: every string value and every key that is not an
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
   * a value the model echoes or guesses, or one listed for her review, is hidden like any other before a repair sends it back.
   * The text is restored, then de-identified whole; a placeholder the request did not issue goes back as [OTHER n].
   */
  async again(text: string, where = "A repair", decoded = false): Promise<string> {
    // Restored first, then de-identified whole: a value keeps its context (a value right beside a placeholder, one inside a
    // quoted JSON fragment), which de-identifying the pieces between placeholders lost (full payload sweep, T9 PR 4). Restore is
    // exact and the engine keeps its placeholders, so every issued placeholder comes back the same.
    const before = new Set(this.#map.entries.map((entry) => entry.placeholder));
    const sent = await this.text(this.#exactRestore(text, decoded ? this.#decoded : this.#map), where);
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
   * missing) is never shown to her as written: it becomes the app's marker INVENTED_MARK, which she resolves like any [CHECK].
   */
  restore(text: string): string {
    return this.#restoreClean(text, this.#map);
  }

  #restoreClean(text: string, map: RestoreMap): string {
    const spans = this.#found(text, map).sort((a, b) => b.start - a.start);
    let marked = text;
    for (const span of spans) marked = marked.slice(0, span.start) + INVENTED_MARK + marked.slice(span.end);
    return reidentify(marked, map).text;
  }

  /** Bracketed stretches that are not this request's placeholders, a bracket missing, and the repair's invented placeholders. */
  #found(text: string, map: RestoreMap): Unrestored[] {
    const out = reidentify(text, map).unrestored.filter((u) => u.reason === "missing-bracket" || (u.reason === "unknown-placeholder" && OPENS_BRACKET.test(u.text)));
    for (const placeholder of this.#invented) {
      const lower = text.toLowerCase();
      const wanted = placeholder.toLowerCase();
      for (let at = lower.indexOf(wanted); at !== -1; at = lower.indexOf(wanted, at + 1)) {
        const end = at + wanted.length;
        if (!out.some((u) => at < u.end && u.start < end)) out.push({ text: text.slice(at, end), start: at, end, reason: "unknown-placeholder" });
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }

  /**
   * What in a text of the answer looks like a placeholder and is not one this request sent ([CLIENT NAME], [CAREGIVER 3],
   * a bracket missing, or what a repair sent for one the model made up): the model invented or garbled it. In placeholder form,
   * for the checks: each is a problem to repair. Only what is in brackets counts: a bare label ("CLIENT NAME:" heading a form)
   * is ordinary text (review round 1 of PR 4, S1).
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
