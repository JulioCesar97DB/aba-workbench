/*
 * A worker thread of the fixed set: runs the slices it is sent and posts their outcomes back.
 */
import "./quiet-pdfjs.ts";
import { parentPort } from "node:worker_threads";
import { runSlice } from "./run.ts";

parentPort?.on("message", (job: { round: number; from: number; to: number } | null) => {
  if (job === null) {
    process.exit(0);
  }
  runSlice(job.round, job.from, job.to).then(
    (outcomes) => parentPort?.postMessage({ job, outcomes }),
    (error: unknown) => parentPort?.postMessage({ job, error: String((error as Error)?.stack ?? error) }),
  );
});
