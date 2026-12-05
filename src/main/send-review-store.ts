import { z } from "zod";
import type { CaseData } from "./case-file.ts";
import type { CaseLibrary } from "./cases.ts";

/*
 * Where the BCBA's confirmation on the screen before sending is kept (T9, PR 5; owner's decision of
 * 2026-12-01): in the case's data file, under "sendReview" (schema version 9). Only fingerprints
 * and hashes, never a value: the sheet's fingerprint, the sources', and a hash of each value found
 * and of each value listed for the BCBA's review that the BCBA said may go as it is. Each hash is salted with
 * the case's id, so the same value in two cases gives two hashes. src/main/send-review.ts decides
 * what the confirmation means; this file only reads and writes it.
 */

const Hash = z.string().regex(/^[0-9a-f]{64}$/u);
/** The most hashes one list keeps: far more values than a case holds. */
export const MAX_CONFIRMED_HASHES = 20_000;

export const StoredSendReviewSchema = z.looseObject({
  /** The client sheet's fingerprint when the BCBA confirmed. */
  sheet: Hash,
  /** The sources' fingerprint when the BCBA confirmed. */
  sources: Hash,
  /** Each value found in what the BCBA confirmed (hashed), across every request since the sheet or the sources last changed. */
  found: z.array(Hash).max(MAX_CONFIRMED_HASHES),
  /** Each value listed for the BCBA's review that the BCBA said may go as it is (hashed). */
  asIs: z.array(Hash).max(MAX_CONFIRMED_HASHES),
  confirmedAt: z.iso.datetime(),
});

export type SendConfirmation = z.infer<typeof StoredSendReviewSchema>;

/** Reads and writes a case's confirmation. The tests use an in-memory one. */
export interface ConfirmationStore {
  get(caseId: string): Promise<SendConfirmation | null>;
  /** True once saved. */
  set(caseId: string, confirmation: SendConfirmation): Promise<boolean>;
}

/** The case's confirmation, or null when the BCBA never confirmed a send in it. */
export function confirmationOf(data: CaseData): SendConfirmation | null {
  return data.sendReview ?? null;
}

/** The store in the case's data file, through the case's save queue. */
export class CaseConfirmations implements ConfirmationStore {
  readonly #cases: Pick<CaseLibrary, "changeCase">;

  constructor(cases: Pick<CaseLibrary, "changeCase">) {
    this.#cases = cases;
  }

  async get(caseId: string): Promise<SendConfirmation | null> {
    const read = await this.#cases.changeCase(caseId, (data) => ({ save: null, value: confirmationOf(data) }));
    return read.kind === "saved" || read.kind === "unchanged" ? read.value : null;
  }

  async set(caseId: string, confirmation: SendConfirmation): Promise<boolean> {
    const saved = await this.#cases.changeCase(caseId, (data) => ({ save: { ...data, sendReview: confirmation }, value: null }));
    return saved.kind === "saved" || saved.kind === "unchanged";
  }
}

/** An in-memory store (tests, and scripts that drive the gate without a case folder). */
export class MemoryConfirmations implements ConfirmationStore {
  readonly #byCase = new Map<string, SendConfirmation>();

  async get(caseId: string): Promise<SendConfirmation | null> {
    return this.#byCase.get(caseId) ?? null;
  }

  async set(caseId: string, confirmation: SendConfirmation): Promise<boolean> {
    this.#byCase.set(caseId, structuredClone(confirmation));
    return true;
  }
}
