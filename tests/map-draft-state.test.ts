import assert from "node:assert/strict";
import { test } from "node:test";
import { activeParts, draftOffered, freshDraft, partOffered, readyCount, reduceDraft, reduceReview, requeueUnits, reviewOffered, secondsLeft, type MapDraft, type MapReviewRun } from "../src/renderer/src/case-map/draft-state.ts";
import { MAP_UNIT_SPECS, type MapUnitId } from "../src/shared/case-map.ts";
import type { GenerationUpdateEvent, MapSaveResult } from "../src/shared/api.ts";

/*
 * The case map draft's state and the review run's on the screen (T3; review of T3, finding 5):
 * how each event changes them, and when the review and the draft are offered.
 */

const savedMap = { outcome: "saved", map: { parts: {}, definitionReview: null, revision: "r" }, summary: { approved: 0, withContent: 1 }, version: null, itemId: null } as unknown as Extract<MapSaveResult, { outcome: "saved" }>;
const draft = (): MapDraft => freshDraft("g-1", "case-1", "openai", 1000);
function run(start: MapDraft, events: GenerationUpdateEvent[]): { draft: MapDraft; saved: number } {
  let current = start;
  let saved = 0;
  for (const event of events) {
    const step = reduceDraft(current, event, 2000);
    if (step.saved) saved++;
    if (step.next) current = step.next;
  }
  return { draft: current, saved };
}
const mapSaved = (step: MapUnitId): GenerationUpdateEvent => ({ type: "map-saved", step, result: savedMap, written: [], kept: [], problems: 0 });

test("a draft whose review fails still ends saved: the review's error and refusal never make it partial", () => {
  for (const failure of [{ type: "error", code: "rate_limited", message: "Too many requests", status: 429 }, { type: "refusal", discard: true, category: null, explanation: null }] as GenerationUpdateEvent[]) {
    const { draft: end, saved } = run(draft(), [mapSaved("settings"), mapSaved("behaviors"), { type: "map-review", phase: "reviewing" }, failure, { type: "finished", cancelled: false }]);
    assert.deepEqual(end.outcome, { kind: "saved" });
    assert.equal(end.reviewing, false);
    assert.equal(saved, 2);
  }
});

test("a draft's review saved, done or failed, says so, and hands the saved map to the screen", () => {
  const done = run(draft(), [mapSaved("settings"), mapSaved("behaviors"), { type: "map-review", phase: "reviewing" }, { type: "map-review-saved", result: savedMap, status: "done", findings: 2 }, { type: "finished", cancelled: false }]);
  assert.equal(done.draft.review, "done");
  assert.equal(done.saved, 3);
  assert.deepEqual(done.draft.outcome, { kind: "saved" });
  const failed = run(draft(), [mapSaved("settings"), mapSaved("behaviors"), { type: "map-review", phase: "reviewing" }, { type: "map-review-saved", result: savedMap, status: "failed", findings: 0 }]);
  assert.equal(failed.draft.review, "failed");
  const unsaved = run(draft(), [mapSaved("settings"), mapSaved("behaviors"), { type: "map-review", phase: "reviewing" }, { type: "map-review-saved", result: { outcome: "not-saved" } as unknown as MapSaveResult, status: "done", findings: 0 }]);
  assert.equal(unsaved.draft.review, "failed", "a record that could not be saved is a review that did not run");
});

test("an error before the review still fails or cuts the draft as before", () => {
  const error: GenerationUpdateEvent = { type: "error", code: "rate_limited", message: "Too many requests", status: 429 };
  assert.equal(run(draft(), [error]).draft.outcome?.kind, "failed");
  assert.equal(run(draft(), [mapSaved("settings"), error]).draft.outcome?.kind, "partial");
});

test("a review run on its own: saved done or failed, stopped, or not run", () => {
  const start: MapReviewRun = { id: "g-2", caseId: "case-1", phase: "running", outcome: null };
  const savedDone = reduceReview(start, { type: "map-review-saved", result: savedMap, status: "done", findings: 1 });
  assert.equal(savedDone.next?.outcome, "done");
  assert.ok(savedDone.saved);
  assert.deepEqual(reduceReview(savedDone.next!, { type: "finished", cancelled: false }).next, { ...start, phase: "done", outcome: "done" });
  assert.equal(reduceReview(start, { type: "map-review-saved", result: savedMap, status: "failed", findings: 0 }).next?.outcome, "failed");
  assert.equal(reduceReview(start, { type: "finished", cancelled: true }).next?.outcome, "stopped", "a stopped review shows as stopped");
  assert.equal(reduceReview(start, { type: "finished", cancelled: false }).next?.outcome, "not-run");
  assert.equal(reduceReview(start, { type: "map-review", phase: "reviewing" }).next, null);
});

test("Review the definitions again is offered only with behaviors, an AI, and no draft running; the draft is not offered while a review runs", () => {
  assert.equal(reviewOffered({ hasBehaviors: true, connected: true, drafting: false }), true);
  assert.equal(reviewOffered({ hasBehaviors: true, connected: true, drafting: true }), false, "never while a draft runs");
  assert.equal(reviewOffered({ hasBehaviors: false, connected: true, drafting: false }), false);
  assert.equal(reviewOffered({ hasBehaviors: true, connected: false, drafting: false }), false);
  assert.equal(draftOffered({ connected: true, drafting: false, reviewing: false }), true);
  assert.equal(draftOffered({ connected: true, drafting: false, reviewing: true }), false, "never while a review she started runs");
  assert.equal(draftOffered({ connected: false, drafting: false, reviewing: false }), false);
});

/* The map by parts (item 153, PR 2; owner's decisions of 2026-12-04) */

const plan = (units: MapUnitId[], concurrency = 3): GenerationUpdateEvent => ({ type: "map-plan", units, concurrency });
const progress = (step: MapUnitId, phase: "reading" | "writing" | "repairing" | "waiting", extra: Record<string, unknown> = {}): GenerationUpdateEvent => ({ type: "map-progress", step, phase, characters: 0, ...extra }) as GenerationUpdateEvent;

test("by parts: each part has its own state, N of M are ready, a failed part fails alone and the others stay saved", () => {
  const { draft: end } = run(draft(), [
    plan(["settings", "caregivers", "behaviors"]),
    progress("settings", "writing"),
    progress("caregivers", "writing"),
    mapSaved("settings"),
    { type: "map-unit-failed", step: "caregivers", code: "rate_limited", message: "Too many requests", status: 429 },
    progress("behaviors", "writing"),
    mapSaved("behaviors"),
    { type: "finished", cancelled: false },
  ]);
  assert.deepEqual(end.units.map((unit) => [unit.unit, unit.state]), [["settings", "ready"], ["caregivers", "failed"], ["behaviors", "ready"]]);
  assert.equal(readyCount(end), 2);
  assert.deepEqual(end.units[1].failure, { code: "rate_limited", message: "Too many requests" });
  assert.deepEqual(end.outcome, { kind: "partial", message: null, code: null });
  // Try again puts it back to waiting, the others as they are.
  const again = requeueUnits(end, ["caregivers"]);
  assert.deepEqual(again.units.map((unit) => unit.state), ["ready", "waiting", "ready"]);
});

test("by parts: a rate limit shows the part waiting with when it tries again; stopping leaves what had not finished as stopped", () => {
  const waiting = run(draft(), [plan(["settings", "deficits"]), progress("settings", "waiting", { retryInSeconds: 20 })]).draft;
  assert.equal(waiting.units[0].state, "rate-limited");
  assert.equal(waiting.units[0].retryAt, 2000 + 20_000);
  assert.deepEqual([...activeParts(waiting)].sort(), ["deficits", "settings"], "both still in the run: she cannot approve them meanwhile");
  const stopped = run(waiting, [mapSaved("deficits"), { type: "finished", cancelled: true }]).draft;
  assert.deepEqual(stopped.units.map((unit) => unit.state), ["stopped", "ready"]);
  assert.equal(activeParts(stopped).size, 0);
  assert.equal(run(draft(), [plan(["settings"]), { type: "finished", cancelled: true }]).draft.outcome?.kind, "stopped");
});

test("by parts: a part's previews go when the part saves or fails, the others' stay", () => {
  const preview = (step: MapUnitId, id: string): GenerationUpdateEvent => ({ type: "map-preview", step, part: step === "behaviors" ? "behaviors" : "settings", id, item: {}, replaces: null }) as GenerationUpdateEvent;
  const shown = run(draft(), [plan(["settings", "behaviors"]), preview("settings", "preview:settings:settings:0"), preview("behaviors", "preview:behaviors:behaviors:0")]).draft;
  assert.equal(shown.previews.length, 2);
  const saved = run(shown, [mapSaved("settings")]).draft;
  assert.deepEqual(saved.previews.map((item) => item.id), ["preview:behaviors:behaviors:0"]);
  const failed = run(saved, [{ type: "map-unit-failed", step: "behaviors", code: "unreadable_answer", message: "x", status: null }]).draft;
  assert.equal(failed.previews.length, 0);
  assert.ok(failed.units[1].previewed, "it showed items that were not saved");
});

test("by parts: the estimate shares the parts over the three that go at a time, follows the run's pace, and ends at nothing", () => {
  const start = run(freshDraft("g", "c", "openai", 0), [plan(["settings", "caregivers", "deficits", "behaviors"])]).draft;
  const s = (unit: MapUnitId) => MAP_UNIT_SPECS[unit].seconds;
  // Nothing started: three lanes; the longest (behaviors) alone, the rest share the others.
  assert.equal(secondsLeft(start, 0), Math.max(s("behaviors"), s("deficits"), s("caregivers") + s("settings")));
  // The settings took twice their usual time: the rest is expected twice as long.
  let at = reduceDraft(start, progress("settings", "writing"), 0).next!;
  at = reduceDraft(at, mapSaved("settings"), s("settings") * 2 * 1000).next!;
  assert.equal(secondsLeft(at, s("settings") * 2 * 1000), Math.max(s("behaviors"), s("deficits"), s("caregivers")) * 2);
  const done = run(at, [mapSaved("caregivers"), mapSaved("deficits"), mapSaved("behaviors")]).draft;
  assert.equal(secondsLeft(done, 0), null);
});

test("by parts: Propose this part is offered with an AI, on a part not approved and not already in the run, never during a review", () => {
  assert.equal(partOffered({ connected: true, reviewing: false, approved: false, inRun: false }), true);
  assert.equal(partOffered({ connected: true, reviewing: false, approved: true, inRun: false }), false);
  assert.equal(partOffered({ connected: true, reviewing: false, approved: false, inRun: true }), false);
  assert.equal(partOffered({ connected: false, reviewing: false, approved: false, inRun: false }), false);
  assert.equal(partOffered({ connected: true, reviewing: true, approved: false, inRun: false }), false);
});

test("S5: a part asked for with one document keeps it, so Try again asks with it again", () => {
  const { draft: end } = run(draft(), [{ type: "map-plan", units: ["caregivers", "settings"], concurrency: 3, onlySources: { caregivers: "src-1" } }]);
  assert.deepEqual(end.units.map((unit) => [unit.unit, unit.onlySourceId]), [["caregivers", "src-1"], ["settings", null]]);
});
