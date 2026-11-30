/*
 * The full payload sweep (T9, PR 4): every attempt of the fixed set for the five fields (tests/payload-sweep.ts), and the
 * generated variants, planted in every input field of every kind of request, each body read by the round's checker and by
 * the sequence matcher. Not in "pnpm test" (its name is not *.test.ts; "pnpm test" runs a sample, tests/payload-sweep.test.ts):
 * run it with "pnpm test:payload-sweep". About 20 minutes on 8 threads.
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { describeSweep, fixedSetAttempts, mergeReports, type SweepReport } from "./payload-sweep.ts";

const SLICE = 100;

test("payload sweep, full: no unlisted value of the five fields in any request body", { timeout: 4 * 60 * 60 * 1000 }, async () => {
  const started = Date.now();
  const total = fixedSetAttempts().length;
  const jobs: Array<{ from: number; to: number; generated: boolean }> = [];
  for (let from = 0; from < total; from += SLICE) jobs.push({ from, to: Math.min(total, from + SLICE), generated: from === 0 });
  const threads = Math.max(1, Math.min(8, availableParallelism(), jobs.length));
  const reports: SweepReport[] = [];
  await Promise.all(
    Array.from({ length: threads }, () => {
      const worker = new Worker(new URL("./payload-sweep-worker.ts", import.meta.url));
      return new Promise<void>((resolve, reject) => {
        const next = () => {
          const job = jobs.shift();
          if (job) worker.postMessage(job);
          else void worker.terminate().then(() => resolve());
        };
        worker.on("message", (message: { report?: SweepReport; error?: string }) => {
          if (message.error) {
            void worker.terminate();
            reject(new Error(message.error));
            return;
          }
          reports.push(message.report!);
          next();
        });
        worker.on("error", reject);
        next();
      });
    }),
  );
  const report = mergeReports(reports);
  report.seconds = Math.round((Date.now() - started) / 1000);
  console.log(describeSweep(report));
  // Every survivor, for the review (invented data only): PAYLOAD_SWEEP_OUT=<file>.
  if (process.env.PAYLOAD_SWEEP_OUT) writeFileSync(process.env.PAYLOAD_SWEEP_OUT, JSON.stringify(report, null, 2));
  assert.equal(report.survivors.length, 0, "values of the five fields survived, unlisted");
  assert.equal(report.sequenceSurvivors.length, 0, "the sequence matcher found values of the five fields");
});
