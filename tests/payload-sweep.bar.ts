/*
 * The full payload sweep (T9, PR 4): every attempt of the fixed set for the five fields (tests/payload-sweep.ts), and the
 * generated variants, planted in every input field of every kind of request, each body read by the round's checker, the old
 * engine's sequence matcher and the stripped reader. Not in "pnpm test" (its name is not *.test.ts); CI runs a fixed sample of it
 * (tests/payload-sweep.ci.ts). Run it with "pnpm test:payload-sweep": about 27 minutes on 8 threads. Each leak-review round runs it.
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { describeSweep } from "./payload-sweep.ts";
import { runSweepInWorkers } from "./payload-sweep-run.ts";

test("payload sweep, full: no unlisted value of the five fields in any request body", { timeout: 4 * 60 * 60 * 1000 }, async () => {
  const report = await runSweepInWorkers();
  console.log(describeSweep(report));
  // Every survivor, for the review (invented data only): PAYLOAD_SWEEP_OUT=<file>.
  if (process.env.PAYLOAD_SWEEP_OUT) writeFileSync(process.env.PAYLOAD_SWEEP_OUT, JSON.stringify(report, null, 2));
  assert.equal(report.survivors.length, 0, "values of the five fields survived, unlisted");
  assert.equal(report.sequenceSurvivors.length, 0, "the sequence matcher found values of the five fields");
  assert.equal(report.strippedSurvivors.length, 0, "the stripped reader found values of the five fields");
});
