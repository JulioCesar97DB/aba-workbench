/*
 * The payload sweep's negative control (T9, PR 4), in "pnpm test": with an engine that hides nothing, each reader must find the
 * planted values in every field of every kind, so the sweep can see a leak. The sweep itself: "pnpm test:payload-sweep:ci" (a
 * fixed sample, in CI's fixed-set job) and "pnpm test:payload-sweep" (the whole fixed set).
 */
import "./deidentify-fixed-set/quiet-pdfjs.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { hideNothing, runPayloadSweep, SWEEP_KINDS } from "./payload-sweep.ts";

test("payload sweep, negative control: with nothing hidden, both readers find the planted values in every field of every kind", { timeout: 30 * 60 * 1000 }, async () => {
  const report = await runPayloadSweep({ perRound: 1, generated: false, engine: hideNothing });
  const fieldsFound = (survivors: typeof report.survivors) => new Set(survivors.map((s) => s.kind + " " + s.field));
  const every = Object.entries(SWEEP_KINDS).flatMap(([kind, fields]) => fields.map((field) => kind + " " + field));
  // Every field of every kind carries what is planted in it to the body (a field the request drops would be missed).
  assert.deepEqual(every.filter((f) => !fieldsFound(report.survivors).has(f)), [], "fields where the round checkers found nothing planted");
  assert.deepEqual(every.filter((f) => !fieldsFound(report.sequenceSurvivors).has(f)), [], "fields where the sequence matcher found nothing planted");
  assert.deepEqual(every.filter((f) => !fieldsFound(report.strippedSurvivors).has(f)), [], "fields where the stripped reader found nothing planted");
});
