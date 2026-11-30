/*
 * The payload sweep (T9, PR 4; plan section 7), as "pnpm test" runs it: every kind of request about a case, with attempts of
 * every family of the fixed set (a few per round) and the generated variants planted in every input field, each request sent
 * through the providers' code to a capturing stub. No value of the five fields may be in a body unless it was listed for her
 * review. The whole fixed set runs with "pnpm test:payload-sweep" (tests/payload-sweep.bar.ts).
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSweep, hideNothing, KIND_NAMES, runPayloadSweep, SWEEP_KINDS } from "./payload-sweep.ts";

test("payload sweep: every request kind, attempts planted in every field, no unlisted value of the five fields in any body", { timeout: 30 * 60 * 1000 }, async () => {
  const report = await runPayloadSweep({ perRound: 4 });
  console.log(describeSweep(report));
  assert.equal(report.kinds, KIND_NAMES.length);
  assert.ok(report.attempts.fixedSet >= 40, "attempts from every round");
  assert.ok(report.bodies > report.requests * 2, "each request read on every route");
  assert.equal(report.survivors.length, 0, "values of the five fields survived, unlisted");
  assert.equal(report.sequenceSurvivors.length, 0, "the sequence matcher found values of the five fields");
});

test("payload sweep, negative control: with nothing hidden, both readers find the planted values in every field of every kind", { timeout: 30 * 60 * 1000 }, async () => {
  const report = await runPayloadSweep({ perRound: 1, generated: false, engine: hideNothing });
  const fieldsFound = (survivors: typeof report.survivors) => new Set(survivors.map((s) => s.kind + " " + s.field));
  const every = Object.entries(SWEEP_KINDS).flatMap(([kind, fields]) => fields.map((field) => kind + " " + field));
  // Every field of every kind carries what is planted in it to the body (a field the request drops would be missed).
  assert.deepEqual(every.filter((f) => !fieldsFound(report.survivors).has(f)), [], "fields where the round checkers found nothing planted");
  assert.deepEqual(every.filter((f) => !fieldsFound(report.sequenceSurvivors).has(f)), [], "fields where the sequence matcher found nothing planted");
});
