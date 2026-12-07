/*
 * The fixed de-identification test set (T9; the owner's bar, decided 2026-11-30): every leak attempt that review rounds
 * 9 to 19 wrote, frozen as invented fixtures (fixtures/deidentify-fixed-set/), each sent through the core twice:
 * - as pasted text;
 * - as PDF text: typeset into an invented PDF and read back by the app's PDF reader (tests/deidentify-fixed-set/pdf.ts);
 * - as Word text (task 6 of the stable 1.0): written into an invented .docx (paragraphs in split runs, table cells, list items,
 *   headings) and read back by the app's Word reader (tests/deidentify-fixed-set/docx.ts).
 * Each sent text is checked with the round's own checker, ported unchanged (tests/deidentify-fixed-set/rounds/). The test
 * fails on any surviving value of the five fields the owner named (the client's full name, the caregivers' full names,
 * the date of birth, the address and the Medicaid ID) that the core neither hides nor lists for the BCBA's review; a listed
 * one is counted for PR 5's review screen, and pinned so that count can only fall. A text the input boundary refuses (raw or encoded) counts as
 * refused, not leaked. The rounds' score lines must come back unchanged (over-hiding); their other lines that should not
 * change (clinical words, calendar words) may change only as pinned today, so new over-hiding fails. It prints the counts per family
 * and per path. Run it with "pnpm test:fixed-set": it is not in "pnpm test" (its name is not *.test.ts), and CI runs it in a job
 * of its own, on Linux (review round 1 of PR 3, M2). The de-identification tests already on dev are the rest of the bar.
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { loadRound, ROUNDS, type Outcome, type Path } from "./deidentify-fixed-set/run.ts";
import { FIELDS } from "./deidentify-fixed-set/types.ts";
import { xmlSafe } from "./make-docx.ts";

const SLICE = 250;

async function runAll(): Promise<Outcome[]> {
  const jobs: Array<{ round: number; from: number; to: number }> = [];
  for (const round of ROUNDS) {
    const n = loadRound(round).attempts.length;
    for (let from = 0; from < n; from += SLICE) jobs.push({ round, from, to: Math.min(n, from + SLICE) });
  }
  // Every core: the main thread only waits for the workers (review round 2 of PR 3, N-b: 4 threads on a 4-vCPU CI runner, not 3).
  const threads = Math.max(1, Math.min(8, availableParallelism(), jobs.length));
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: threads }, () => {
      const worker = new Worker(new URL("./deidentify-fixed-set/worker.ts", import.meta.url));
      return new Promise<void>((resolve, reject) => {
        const next = () => {
          const job = jobs.shift();
          if (job) worker.postMessage(job);
          else void worker.terminate().then(() => resolve());
        };
        worker.on("message", (message: { outcomes?: Outcome[]; error?: string }) => {
          if (message.error) {
            void worker.terminate();
            reject(new Error(message.error));
            return;
          }
          outcomes.push(...(message.outcomes ?? []));
          next();
        });
        worker.on("error", reject);
        next();
      });
    }),
  );
  return outcomes.sort((a, b) => a.round - b.round || a.index - b.index || a.path.localeCompare(b.path));
}

interface Counts {
  attempts: number;
  refused: number;
  unread: number;
  leaked: number;
  listed: number;
  other: number;
  keep: number;
  overhid: number;
  scoreLines: number;
  scoreChanged: number;
}
const empty = (): Counts => ({ attempts: 0, refused: 0, unread: 0, leaked: 0, listed: 0, other: 0, keep: 0, overhid: 0, scoreLines: 0, scoreChanged: 0 });
function add(c: Counts, o: Outcome): void {
  c.attempts++;
  if (o.status === "refused") c.refused++;
  if (o.status === "unread") c.unread++;
  if (o.leaks.length) c.leaked++;
  if (o.leaks.length && o.leaks.every((l) => l.listed)) c.listed++;
  if (o.other) c.other++;
  if (o.keep) c.keep++;
  if (o.overhid) c.overhid++;
  if (o.scoreLine) c.scoreLines++;
  if (o.scoreLine && o.overhid) c.scoreChanged++;
}
const show = (c: Counts) =>
  c.attempts + " attempts, " + c.refused + " refused, " + (c.unread ? c.unread + " unread, " : "") + c.leaked + " leaked" + (c.listed ? " (" + c.listed + " only listed for review)" : "") +
  ", " + c.other + " with another sheet value" +
  (c.keep ? "; over-hiding: " + c.scoreLines + " score lines, " + c.scoreChanged + " changed; " + (c.keep - c.scoreLines) + " other kept lines, " + (c.overhid - c.scoreChanged) + " changed" : "");

test("fixed set: no value of the five fields survives in pasted text, PDF text or Word text, and score lines are unchanged", { timeout: 60 * 60 * 1000 }, async () => {
  const started = Date.now();
  const outcomes = await runAll();
  const paths: Path[] = ["pasted", "pdf", "docx"];
  const byPath = new Map<Path, Counts>(paths.map((p) => [p, empty()]));
  const byFamily = new Map<string, Map<Path, Counts>>();
  const byField = new Map<string, number>();
  const byLayout = new Map<string, Counts>();
  for (const o of outcomes) {
    add(byPath.get(o.path)!, o);
    const key = "r" + o.round + " " + o.family;
    const fam = byFamily.get(key) ?? new Map(paths.map((p) => [p, empty()]));
    byFamily.set(key, fam);
    add(fam.get(o.path)!, o);
    if (o.layout) {
      const l = byLayout.get(o.path + ", " + o.layout) ?? empty();
      byLayout.set(o.path + ", " + o.layout, l);
      add(l, o);
    }
    for (const f of new Set(o.leaks.flatMap((l) => l.fields))) byField.set(o.path + " " + f, (byField.get(o.path + " " + f) ?? 0) + 1);
  }
  // A value listed for the BCBA's review is not a leak here: PR 5's screen must show it. Each one listed today is pinned
  // (fixtures/deidentify-fixed-set/listed.json), so that count can only fall: a listed hit that is not pinned fails.
  const pinned = new Set<string>(JSON.parse(readFileSync(new URL("../fixtures/deidentify-fixed-set/listed.json", import.meta.url), "utf8")) as string[]);
  const key = (o: Outcome, hit: string) => "r" + o.round + "#" + o.index + " " + o.path + " " + hit;
  const listedNow = outcomes.flatMap((o) => o.leaks.filter((l) => l.listed).map((l) => key(o, l.hit)));
  // The kept lines (not score lines) the core changes today, each pinned with the hash of what it sends
  // (fixtures/deidentify-fixed-set/kept-changed.json; review round 1 of PR 3, S3): a line changed that is not pinned, or changed
  // otherwise, fails, so new over-hiding fails the bar; a pinned line that comes back unchanged only lowers the count.
  const keptPins = new Map<string, string>(Object.entries(JSON.parse(readFileSync(new URL("../fixtures/deidentify-fixed-set/kept-changed.json", import.meta.url), "utf8")) as Record<string, string>));
  const sentHash = (sent: string) => createHash("sha256").update(sent).digest("hex").slice(0, 16);
  const keptChanged = outcomes.filter((o) => o.overhid && !o.scoreLine);
  const newlyChanged = keptChanged.filter((o) => keptPins.get("r" + o.round + "#" + o.index + " " + o.path) !== sentHash(o.sent ?? ""));
  const newlyListed = listedNow.filter((k) => !pinned.has(k));
  const leaks = outcomes.filter((o) => o.leaks.some((l) => !l.listed));
  const reasons = new Map<string, number>();
  for (const o of outcomes) if (o.why && o.path === "pasted") reasons.set(o.why, (reasons.get(o.why) ?? 0) + 1);
  const lines: string[] = ["Fixed de-identification set: " + ROUNDS.length + " rounds, " + byFamily.size + " families, " + Math.round((Date.now() - started) / 1000) + " s"];
  for (const p of paths) lines.push("  " + p + ": " + show(byPath.get(p)!));
  for (const [layout, c] of byLayout) lines.push("  " + layout + " layout: " + show(c));
  lines.push("  not leaks, decided per attempt: " + ([...reasons].map(([r, n]) => n + " " + r).join(", ") || "none"));
  lines.push("  kept lines changed (over-hiding, pinned): " + keptChanged.length + " of " + keptPins.size + " pinned, " + newlyChanged.length + " new or changed otherwise");
  lines.push("  listed for the BCBA's review (PR 5's screen must show them): " + listedNow.length + " hits, " + pinned.size + " pinned, " + newlyListed.length + " not pinned");
  for (const p of paths) lines.push("  " + p + " leaks or listed, by field: " + FIELDS.map((f) => f + " " + (byField.get(p + " " + f) ?? 0)).join(", "));
  lines.push("Per family (pasted | pdf | docx):");
  for (const [family, c] of byFamily) lines.push("  " + family + ": " + show(c.get("pasted")!) + " | " + show(c.get("pdf")!) + " | " + show(c.get("docx")!));
  const changed = outcomes.filter((o) => o.overhid && o.scoreLine);
  for (const o of [...leaks, ...changed].slice(0, 40)) {
    lines.push("  " + (o.leaks.some((l) => !l.listed) ? "LEAK" : "CHANGED") + " r" + o.round + " #" + o.index + " " + o.family + " (" + o.path + (o.layout ? ", " + o.layout : "") + ") " + JSON.stringify(o.leaks.map((l) => l.hit + "=" + l.fields.join("+"))));
    lines.push("    in:   " + JSON.stringify(o.input).slice(0, 400));
    lines.push("    sent: " + JSON.stringify(o.sent).slice(0, 400));
  }
  console.log(lines.join("\n"));
  assert.equal(byPath.get("pdf")!.unread, 0, "every attempt's PDF reads as text");
  // A Word document reads as text unless the attempt has no letter or digit Word can carry (only control characters, say).
  const docxUnread = outcomes.filter((o) => o.path === "docx" && o.status === "unread" && !(o.reason === "no-text" && !/[\p{L}\p{N}]/u.test(xmlSafe(loadRound(o.round).attempts[o.index].t))));
  assert.deepEqual(docxUnread.map((o) => "r" + o.round + "#" + o.index + " " + o.reason), [], "every attempt's Word document reads as text");
  for (const k of newlyListed.slice(0, 20)) lines.push("  NEWLY LISTED " + k);
  for (const o of newlyChanged.slice(0, 20)) lines.push("  NEWLY CHANGED r" + o.round + "#" + o.index + " " + o.path + ": " + JSON.stringify(o.input).slice(0, 200) + " -> " + JSON.stringify(o.sent).slice(0, 200));
  if (newlyListed.length) console.log(newlyListed.slice(0, 20).join("\n"));
  assert.equal(leaks.length, 0, leaks.length + " attempts leaked a value of the five fields, unlisted");
  assert.equal(newlyListed.length, 0, newlyListed.length + " hits are listed for review that were not before");
  assert.equal(newlyChanged.length, 0, newlyChanged.length + " kept lines are changed that were not, or otherwise than pinned");
  assert.equal(changed.length, 0, changed.length + " score lines changed");
});
