/*
 * The payload sweep in worker threads (tests/payload-sweep.ts): the whole fixed set (pnpm test:payload-sweep) or a fixed sample of
 * it (pnpm test:payload-sweep:ci, in CI's fixed-set job). Every request kind, every field and every route either way.
 */
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { fixedSetAttempts, mergeReports, type SweepReport } from "./payload-sweep.ts";

export async function runSweepInWorkers(options: { perRound?: number; slice?: number } = {}): Promise<SweepReport> {
  const started = Date.now();
  const total = fixedSetAttempts(options.perRound).length;
  const size = options.slice ?? 100;
  const jobs: Array<{ from: number; to: number; generated: boolean; perRound?: number }> = [];
  for (let from = 0; from < total; from += size) jobs.push({ from, to: Math.min(total, from + size), generated: from === 0, ...(options.perRound === undefined ? {} : { perRound: options.perRound }) });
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
  return report;
}
