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
   * A text already in placeholder form (what the model wrote, and the problems the checks found in it), de-identified again
   * around the placeholders this request issued, which stay as they are: a value the model echoes or guesses, or one listed
   * for her review, is hidden like any other before a repair sends it back. Without the issued placeholders kept apart, the
   * engine would send each one as a bracketed text of its own ([OTHER n]).
   */
  async again(text: string, where = "A repair"): Promise<string> {
    const issued = this.#map.entries.map((entry) => entry.placeholder).sort((a, b) => b.length - a.length);
    if (issued.length === 0) return this.text(text, where);
    const pattern = new RegExp(issued.map((p) => p.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"), "gu");
    let out = "";
    let at = 0;
    for (const m of text.matchAll(pattern)) {
      out += (await this.text(text.slice(at, m.index), where)) + m[0];
      at = m.index + m[0].length;
    }
    return out + (await this.text(text.slice(at), where));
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
      if (typeof v === "string") return this.again(v, where);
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

  /** What the model wrote, with the placeholders put back. */
  restore(text: string): string {
    return reidentify(text, this.#map).text;
  }

  /**
   * What in a text of the answer looks like a placeholder and is not one this request sent ([CLIENT NAME], [CAREGIVER 3],
   * a bracket missing): the model invented or garbled it. In placeholder form, for the checks: each is a problem to repair.
   */
  unrestored(text: string): Unrestored[] {
    return reidentify(text, this.#decoded).unrestored;
  }

  /**
   * A parsed answer restored in place, string by string (its objects stay the same objects, so what the checks found about
   * each still holds): each string with the values as JSON decodes them; a string that is exactly the placeholder of a bare
   * JSON number comes back as that number's text. Keys are ids and field names, and stay as they are.
   */
  restoreInPlace<T>(value: T): T {
    const one = (text: string): string => {
      if (/^\[[^[\]]+\]$/u.test(text)) {
        const bare = this.#map.entries.find((e) => e.unquote && e.placeholder.toUpperCase() === text.toUpperCase());
        if (bare) return bare.value;
      }
      return reidentify(text, this.#decoded).text;
    };
    const walk = (v: unknown): unknown => {
      if (typeof v === "string") return one(v);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) v[i] = walk(v[i]);
        return v;
      }
      if (v !== null && typeof v === "object") {
        for (const [key, entry] of Object.entries(v)) (v as Record<string, unknown>)[key] = walk(entry);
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
