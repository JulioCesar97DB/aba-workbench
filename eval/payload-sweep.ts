import type { ElectronApplication } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fold, foldString } from "../src/main/deidentify/fold.ts";
import { findSequences, type SequenceValue } from "../src/main/deidentify/sequences.ts";
import type { ClientSheet } from "../src/main/deidentify/index.ts";

/*
 * The payload sweep of a mock run (T9, PR 4; plan section 7): pnpm eval --rehearse, eval-plan --rehearse, map-verify --rehearse
 * and plan-verify --rehearse record every request body the app sends to a provider (inside the app's main process, where the
 * fakes answer), and read each for the case's client sheet: the client's and the caregivers' names, the date of birth, the
 * address and the Medicaid ID, word by word and with the old engine's sequence matcher. The app's own rules text is left out
 * (a line of rules/ is the app's, not the case's). A value found is a leak: the mock run fails. No request leaves the computer.
 */

/** Wraps the main process's fetch (outermost), recording every body sent to a provider's address. Installed once per app. */
export async function installRequestCapture(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const g = globalThis as unknown as { fetch: typeof fetch; payloadCapture?: { bodies: string[]; wrapped: typeof fetch } };
    if (g.payloadCapture && g.fetch === g.payloadCapture.wrapped) return;
    const inner = g.fetch;
    const bodies = g.payloadCapture?.bodies ?? [];
    const wrapped = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (/^https:\/\/(api\.anthropic\.com|api\.openai\.com|chatgpt\.com)\//u.test(url) && typeof init?.body === "string") bodies.push(init.body);
      return inner(input, init);
    }) as typeof fetch;
    g.payloadCapture = { bodies, wrapped };
    g.fetch = wrapped;
  });
}

/** The bodies recorded so far in this app, and forgets them. */
export async function takeCapturedRequests(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => {
    const g = globalThis as unknown as { payloadCapture?: { bodies: string[] } };
    const bodies = g.payloadCapture?.bodies ?? [];
    return bodies.splice(0, bodies.length);
  });
}

/** Every line of the app's rules files: the app's own text, in every request. */
let rulesLines: Set<string> | null = null;
function appLines(root: string): Set<string> {
  if (rulesLines) return rulesLines;
  const lines = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) for (const line of readFileSync(full, "utf8").replace(/\r\n/gu, "\n").split("\n")) lines.add(line);
    }
  };
  walk(path.join(root, "rules"));
  rulesLines = lines;
  return lines;
}

/** Every string of a request body (its JSON decoded), one per line. */
export function bodyText(body: string): string {
  const strings: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(JSON.parse(body) as unknown);
  return strings.join("\n");
}

export interface SheetLeak {
  field: "client-name" | "caregiver-name" | "dob" | "address" | "medicaid";
  value: string;
  /** Up to 120 characters around it (invented data). */
  excerpt: string;
}

/** The five fields' values as the sweep looks for them: words of the names, the city and the street; the numbers. */
function fiveFields(sheet: ClientSheet) {
  const words: Array<{ field: SheetLeak["field"]; word: string }> = [];
  const numbers: Array<{ field: SheetLeak["field"]; digits: string }> = [];
  const addWords = (text: string | undefined, field: SheetLeak["field"]) => {
    for (const w of foldString(text ?? "").split(/[^\p{L}]+/u)) if (w.length >= 3 && !["del", "las", "los"].includes(w)) words.push({ field, word: w });
  };
  addWords(sheet.client.firstName, "client-name");
  addWords(sheet.client.lastName, "client-name");
  for (const c of sheet.caregivers ?? []) {
    addWords(c.firstName, "caregiver-name");
    addWords(c.lastName, "caregiver-name");
  }
  const dob = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(sheet.client.dateOfBirth ?? "");
  if (dob) for (const d of [dob[1] + dob[2] + dob[3], dob[2] + dob[3] + dob[1], dob[3] + dob[2] + dob[1], String(Number(dob[2])) + dob[3] + dob[1]]) numbers.push({ field: "dob", digits: d });
  for (const address of sheet.addresses ?? []) {
    const parts = address.split(",").map((p) => p.trim());
    for (const n of address.match(/\d{3,}/gu) ?? []) numbers.push({ field: "address", digits: n });
    if (parts.length >= 3) addWords(parts[parts.length - 2], "address");
    for (const w of foldString(parts[0] ?? "").split(/[^\p{L}]+/u)) if (w.length >= 4 && !/^(north|south|east|west|street|avenue|place|court|terrace|road|drive|lane|boulevard|circle|highway|parkway)$/u.test(w)) words.push({ field: "address", word: w });
  }
  for (const id of sheet.ids ?? []) if (/^[\d\s.-]+$/u.test(id) && id.replace(/\D/gu, "").length >= 8) numbers.push({ field: "medicaid", digits: id.replace(/\D/gu, "") });
  return { words, numbers };
}

/** The leaks of the sheet's five fields in what the bodies add to the app's own rules text. */
export function sweepBodies(root: string, sheet: ClientSheet, bodies: readonly string[]): SheetLeak[] {
  const app = appLines(root);
  const { words, numbers } = fiveFields(sheet);
  const sequenceValues: SequenceValue[] = [
    ...words.filter((w) => w.word.length >= 4).map((w) => ({ chars: w.word, minGaps: 0, uniform: false, tag: w.field + ":" + w.word })),
    ...numbers.filter((n) => n.digits.length >= 5).map((n) => ({ chars: n.digits, minGaps: 0, uniform: false, tag: n.field + ":" + n.digits })),
  ];
  const leaks: SheetLeak[] = [];
  const seen = new Set<string>();
  const add = (field: SheetLeak["field"], value: string, text: string, at: number) => {
    const key = field + value + text.slice(Math.max(0, at - 30), at + 30);
    if (seen.has(key)) return;
    seen.add(key);
    leaks.push({ field, value, excerpt: text.slice(Math.max(0, at - 60), at + 60) });
  };
  for (const body of bodies) {
    const content = bodyText(body)
      .split("\n")
      .filter((line) => !app.has(line))
      .join("\n")
      // Placeholders are what was sent in place of a value.
      .replace(/\[[A-Z][A-Z0-9 ]*\]/gu, (p) => " ".repeat(p.length));
    const folded = foldString(content);
    for (const { field, word } of words) {
      for (const m of folded.matchAll(new RegExp("(?<![\\p{L}])" + word + "(?![\\p{L}])", "gu"))) add(field, word, content, m.index);
    }
    const digitRuns = [...folded.matchAll(/\d(?:[\s./-]{0,2}\d)*/gu)].map((m) => ({ digits: m[0].replace(/\D/gu, ""), at: m.index }));
    for (const { field, digits } of numbers) for (const run of digitRuns) if (run.digits === digits || (digits.length >= 5 && run.digits.includes(digits))) add(field, digits, content, run.at);
    const f = fold(content);
    for (const m of findSequences(f, content, sequenceValues)) {
      if (m.short) continue;
      const [field, value] = m.tag.split(":") as [SheetLeak["field"], string];
      add(field, value, f.text, m.start);
    }
  }
  return leaks;
}

/** What a mock run's results keep of its sweep. */
export interface PayloadSweepRecord {
  requests: number;
  leaks: SheetLeak[];
}

export function describeSweepRecord(record: PayloadSweepRecord): string {
  return "Payload sweep: " + record.requests + " request bodies read for the client sheet's five fields, " + record.leaks.length + " values found" + (record.leaks.length ? ": " + record.leaks.slice(0, 5).map((l) => l.field + " " + JSON.stringify(l.value) + " in " + JSON.stringify(l.excerpt)).join("; ") : ".");
}
