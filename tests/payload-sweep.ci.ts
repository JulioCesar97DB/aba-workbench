/*
 * The payload sweep as CI runs it (review round 1 of PR 4, S7), in the fixed-set job: every request kind, every input field and
 * every route (Claude, OpenAI with a key, Sign in with ChatGPT), on a fixed sample of the fixed set (10 attempts of each round,
 * spread over its families) and every generated variant, read by the three readers. "pnpm test:payload-sweep:ci". The whole set
 * is "pnpm test:payload-sweep".
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSweep, KIND_NAMES, SWEEP_KINDS } from "./payload-sweep.ts";
import { runSweepInWorkers } from "./payload-sweep-run.ts";

test("payload sweep, CI sample: every request kind, field and route, no unlisted value of the five fields in any body", { timeout: 30 * 60 * 1000 }, async () => {
  const report = await runSweepInWorkers({ perRound: 10, slice: 20 });
  console.log(describeSweep(report));
  assert.equal(report.kinds, KIND_NAMES.length);
  assert.equal(report.fields, Object.values(SWEEP_KINDS).reduce((n, fields) => n + fields.length, 0));
  assert.ok(report.attempts.fixedSet >= 100, "attempts from every round");
  assert.ok(report.bodies > report.requests * 2, "each request read on every route");
  assert.equal(report.survivors.length, 0, "values of the five fields survived, unlisted");
  assert.equal(report.sequenceSurvivors.length, 0, "the sequence matcher found values of the five fields");
  assert.equal(report.strippedSurvivors.length, 0, "the stripped reader found values of the five fields");
});
