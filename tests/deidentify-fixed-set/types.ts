/*
 * The fixed de-identification test set (T9, the owner's bar of 2026-11-30): its data and checkers share these types.
 * Every value in it is invented.
 */
import type { ClientSheet } from "../../src/main/deidentify/index.ts";

/** The five fields the owner named: no value of them may survive, in pasted text or in PDF text. */
export type Field = "client-name" | "caregiver-name" | "dob" | "address" | "medicaid";
export const FIELDS: readonly Field[] = ["client-name", "caregiver-name", "dob", "address", "medicaid"];

/** A checker's extra pattern: a word (round 15) or a regular expression (rounds 10 to 14). */
export type Extra = string | { re: string; flags: string };

/** One leak attempt of a review round, as its harness ran it. */
export interface Attempt {
  /** The round's family. */
  f: string;
  /** The text. */
  t: string;
  /** Its sheet, when not the round's own ("s0"). */
  s?: string;
  /** Its "today", when not the round's. */
  d?: string;
  /** JSON the harness also read string by string. */
  j?: boolean;
  /** An over-hiding check: the text must come back unchanged (score lines). */
  k?: boolean;
  /** What the round's checker was told to let pass in this attempt (a common word that is not the name here). */
  allow?: string[];
  /** What the round's checker also looked for in this attempt. */
  extra?: Extra[];
  /** Hits the round's harness ignored for this attempt. */
  ignore?: string[];
  /** A score line among the keep checks (a table row the core must send unchanged): asserted, not only counted. */
  sl?: boolean;
  /**
   * Why a hit of the round's checker is not a leak here, decided per attempt (coordinator, 2026-11-30):
   * "probe", an over-hiding probe of the round (checked as a keep line); "homograph", the word is not the value here
   * ("en abril de 2026", "los domingos"), let pass for that word only; "one-request", the round's whole attempts
   * concatenated into one request (each part is an attempt of its own), so it is not checked again.
   */
  why?: "probe" | "homograph" | "one-request";
  /** The harness script that wrote it. */
  src: string;
}

export interface RoundFile {
  round: number;
  today: string;
  sheets: Record<string, ClientSheet>;
  attempts: Attempt[];
}

/** A round's own checker, ported from its harness. */
export interface RoundChecker {
  round: number;
  /** Every form of a sheet value the round's harness looked for that is still in `sent`. */
  survivors(attempt: Attempt, sent: string): string[];
  /** The field of a hit the checker names itself (a date pattern, a unit, an address regex), "other", or null when the hit is a word or digits. */
  label(hit: string): Field | "other" | null;
}
