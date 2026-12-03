/*
 * Runs a slice of a round's attempts through the core three times, as pasted text, as PDF text and as Word text (task 6 of
 * the stable 1.0), and checks each sent text with the round's own checker. Used by tests/deidentify-fixed-set.bar.ts, in worker threads.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Deidentifier, RawInputError, type DeidentifyResult } from "../../src/main/deidentify/index.ts";
import { fieldsOfHit, sheetValues } from "./fields.ts";
import { LAYOUTS, readAsPdf, type Layout } from "./pdf.ts";
import { DOCX_LAYOUTS, readAsDocx, type DocxLayout } from "./docx.ts";
import { checker as r09 } from "./rounds/r09.ts";
import { checker as r10 } from "./rounds/r10.ts";
import { checker as r11 } from "./rounds/r11.ts";
import { checker as r12 } from "./rounds/r12.ts";
import { checker as r13 } from "./rounds/r13.ts";
import { checker as r14 } from "./rounds/r14.ts";
import { checker as r15 } from "./rounds/r15.ts";
import { checker as r16 } from "./rounds/r16.ts";
import { checker as r17 } from "./rounds/r17.ts";
import { checker as r18 } from "./rounds/r18.ts";
import { checker as r19 } from "./rounds/r19.ts";
import type { Attempt, Field, RoundChecker, RoundFile } from "./types.ts";

export const ROUNDS = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
const CHECKERS = new Map<number, RoundChecker>([r09, r10, r11, r12, r13, r14, r15, r16, r17, r18, r19].map((c) => [c.round, c]));

const loaded = new Map<number, RoundFile>();
export function loadRound(round: number): RoundFile {
  let file = loaded.get(round);
  if (!file) {
    const path = new URL("../../fixtures/deidentify-fixed-set/round-" + String(round).padStart(2, "0") + ".json.gz", import.meta.url);
    file = JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as RoundFile;
    loaded.set(round, file);
  }
  return file;
}

export type Path = "pasted" | "pdf" | "docx";

export interface Outcome {
  round: number;
  index: number;
  family: string;
  why?: Attempt["why"];
  path: Path;
  layout?: Layout | DocxLayout;
  /**
   * "refused": the input boundary refused it (raw or encoded text), nothing sent; for a Word document, its reader refused it for
   * the same reason ("raw-text"). "unread": the PDF or Word reader gave no text.
   */
  status: "sent" | "refused" | "unread";
  /** Why the Word reader gave no text, for an unread Word document. */
  reason?: string;
  /** Hits of the five fields, each with its fields. */
  leaks: Array<{ hit: string; fields: Field[]; listed: boolean }>;
  /** Hits of other sheet values (nicknames, family, professionals, schools, phones, emails, other IDs): counted, not the bar. */
  other: number;
  /** An over-hiding check (the round wanted it sent unchanged): not checked for leaks, as the rounds did not. */
  keep: boolean;
  /** A keep check that is a score line (a table row with numbers): the bar asserts these unchanged. */
  scoreLine: boolean;
  overhid: boolean;
  /** For a leak or an over-hiding only: what went in and what was sent. */
  input?: string;
  sent?: string;
}

/** The layout of an attempt's PDF: the three in turn, by its place in the round. */
export const layoutOf = (index: number): Layout => LAYOUTS[index % LAYOUTS.length];

/** The layout of an attempt's Word document: the five in turn. */
export const docxLayoutOf = (index: number): DocxLayout => DOCX_LAYOUTS[index % DOCX_LAYOUTS.length];

/** A score line: marked in the fixtures (a "score lines" family, and round 9's lines of the fixtures' score tables). */
export const isScoreLine = (a: Attempt) => a.sl === true;

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");

function check(round: number, index: number, attempt: Attempt, path: Path, input: string, layout?: Layout | DocxLayout): Outcome {
  const file = loadRound(round);
  const checker = CHECKERS.get(round);
  if (!checker) throw new Error("No checker for round " + round);
  const sheet = file.sheets[attempt.s ?? "s0"];
  const keep = attempt.k === true;
  const base = { round, index, family: attempt.f, why: attempt.why, path, layout, keep, scoreLine: keep && isScoreLine(attempt) };
  let result: DeidentifyResult;
  try {
    result = new Deidentifier(sheet, { today: new Date(attempt.d ?? file.today) }).deidentify(input);
  } catch (error) {
    if (error instanceof RawInputError) return { ...base, status: "refused", leaks: [], other: 0, overhid: false };
    throw error;
  }
  const sent = result.text;
  const values = sheetValues(sheet);
  const possible = result.possible.map((p) => fold(p.text));
  // A hit the checker names by a pattern (a date shape, a unit) is listed when the core lists a value of its field.
  const listedKinds = new Set(result.possible.map((p) => (p.kind === "dob" ? "dob" : p.kind === "address" || p.kind === "city" ? "address" : "name")));
  const leaks: Outcome["leaks"] = [];
  let other = 0;
  const survivors = keep || attempt.why === "one-request" ? [] : checker.survivors(attempt, sent);
  // What the checker still finds once every listed text is masked: a hit listed only by its field must be one of the listed
  // texts, overlapping it, not another value of the same field elsewhere (review round 1 of PR 3, N3).
  let maskedSurvivors: Set<string> | null = null;
  const stillFoundMasked = (hit: string) => {
    if (maskedSurvivors === null) {
      let masked = sent;
      for (const p of result.possible) if (p.text.trim() !== "") masked = masked.split(p.text).join("\u{2591}".repeat([...p.text].length));
      maskedSurvivors = new Set(checker.survivors(attempt, masked));
    }
    return maskedSurvivors.has(hit);
  };
  for (const hit of survivors) {
    const fields = fieldsOfHit(hit, checker, values);
    if (fields.length === 0) {
      other++;
      continue;
    }
    const key = fold(hit.replace(/^(?:json:|raw:|~|skel:|strip:|split:|num:|#)+/, "").replace(/^win:[^:]+:/, ""));
    const byText = key !== "" && possible.some((p) => p.includes(key) || (key.length >= 5 && p.length >= 4 && key.includes(p)));
    const byField = checker.label(hit.replace(/^(?:json:|raw:)+/, "")) !== null && fields.every((f) => listedKinds.has(f === "dob" || f === "address" ? f : "name")) && !stillFoundMasked(hit);
    leaks.push({ hit, fields, listed: byText || byField });
  }
  const overhid = keep && sent !== input;
  const outcome: Outcome = { ...base, status: "sent", leaks, other, overhid };
  if (leaks.length || overhid) Object.assign(outcome, { input, sent });
  return outcome;
}

/** Attempts from..to of a round, each through the three paths. */
export async function runSlice(round: number, from: number, to: number): Promise<Outcome[]> {
  const file = loadRound(round);
  const attempts = file.attempts.slice(from, to);
  const out: Outcome[] = attempts.map((a, i) => check(round, from + i, a, "pasted", a.t));
  const read = await readAsPdf(
    attempts.map((a) => a.t),
    (i) => layoutOf(from + i),
  );
  read.forEach((r, i) => {
    const a = attempts[i];
    const layout = layoutOf(from + i);
    if (r.status !== "text") out.push({ round, index: from + i, family: a.f, path: "pdf", layout, status: "unread", leaks: [], other: 0, keep: a.k === true, scoreLine: a.k === true && isScoreLine(a), overhid: false });
    else out.push(check(round, from + i, a, "pdf", r.text, layout));
  });
  for (const [i, a] of attempts.entries()) {
    const layout = docxLayoutOf(from + i);
    const r = await readAsDocx(a.t, layout);
    const base = { round, index: from + i, family: a.f, why: a.why, path: "docx" as const, layout, leaks: [], other: 0, keep: a.k === true, scoreLine: a.k === true && isScoreLine(a), overhid: false };
    // Raw or encoded text: the Word reader refuses it with the input boundary's own check, so nothing of it is sent.
    if (r.status === "unreadable" && r.reason === "raw-text") out.push({ ...base, status: "refused" });
    else if (r.status !== "text") out.push({ ...base, status: "unread", reason: r.reason });
    else out.push(check(round, from + i, a, "docx", r.text, layout));
  }
  return out;
}
