/*
 * One worker of the full payload sweep (tests/payload-sweep.bar.ts): a slice of the fixed set's attempts.
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import { parentPort } from "node:worker_threads";
import { runPayloadSweep } from "./payload-sweep.ts";

parentPort?.on("message", (job: { from: number; to: number; generated: boolean; perRound?: number }) => {
  runPayloadSweep({ slice: [job.from, job.to], generated: job.generated, ...(job.perRound === undefined ? {} : { perRound: job.perRound }) }).then(
    (report) => parentPort?.postMessage({ report }),
    (error: unknown) => parentPort?.postMessage({ error: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
  );
});
