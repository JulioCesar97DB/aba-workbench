import assert from "node:assert/strict";
import { test } from "node:test";
import { caregiverGoalView, firstStoUp, programGoalView, STO_RISE, storedGoalOf } from "../src/shared/program-goals.ts";
import type { ProgramGoalItem, ProgramItem } from "../src/shared/plan.ts";

/*
 * STO#1 of a replacement, a skill or a caregiver goal (item 178): the baseline plus 10, whole numbers, never above the mastery
 * level; no baseline, no proposal; the period is hers only. Invented values only.
 */

const claim = (value: string) => ({ value, refs: [], origin: "her", check: null });
const session = (correct: string, opportunities = "10") => ({ date: null, correct: claim(correct), opportunities: claim(opportunities) });
const program = (sessions: ReturnType<typeof session>[], mastery: ProgramItem["mastery"] = { category: "general", override: null }) =>
  ({ id: "prg-1", baseline: { sessions, caregiverReport: null, caregiverPercent: null, override: null }, mastery }) as unknown as Pick<ProgramItem, "id" | "baseline" | "mastery">;
const stored = (sto1: string | null, period: string | null) => ({ id: "pgl-1", itemId: "prg-1", sto1: sto1 === null ? null : claim(sto1), period: period === null ? null : claim(period) }) as unknown as ProgramGoalItem;

test("STO#1: the baseline plus 10, never above the mastery level, whole numbers", () => {
  assert.equal(STO_RISE, 10);
  assert.deepEqual(firstStoUp(0, 90), { sto1: 10, capped: false });
  assert.deepEqual(firstStoUp(40, 90), { sto1: 50, capped: false });
  assert.deepEqual(firstStoUp(80, 90), { sto1: 90, capped: false });
  assert.deepEqual(firstStoUp(85, 90), { sto1: 90, capped: true });
  assert.deepEqual(firstStoUp(100, 95), { sto1: 95, capped: true });
  assert.deepEqual(firstStoUp(33.4, 90), { sto1: 43, capped: false });
  assert.equal(firstStoUp(null, 90), null);
  assert.equal(firstStoUp(-5, 90), null);
});

test("a program: proposed from its baseline and mastery criterion; hers when she gives it", () => {
  // 3 of 10 and 4 of 10: 35%, rounded to the nearest 10% (40); STO#1 50.
  const view = programGoalView(program([session("3"), session("4")]), undefined);
  assert.deepEqual(view, { itemId: "prg-1", baseline: 40, mastery: 90, sto1: { proposed: 50, hers: null, capped: false }, period: null });
  // Street crossing (100%): a baseline of 100 stays at 100, said as capped.
  const street = programGoalView(program([session("10")], { category: "street-crossing", override: null }), undefined);
  assert.deepEqual(street.sto1, { proposed: 100, hers: null, capped: true });
  // Her values win; an empty box is the proposal again; the period is never proposed.
  assert.deepEqual(programGoalView(program([session("3")]), stored("35", "3 months")).sto1, { proposed: 40, hers: "35", capped: false });
  assert.equal(programGoalView(program([session("3")]), stored("35", "3 months")).period, "3 months");
  assert.equal(programGoalView(program([session("3")]), stored("  ", null)).sto1.hers, null);
  // No baseline, no proposal.
  assert.equal(programGoalView(program([]), undefined).sto1.proposed, null);
});

test("a caregiver goal: its baseline percent plus 10, under its mastery level (95, or hers)", () => {
  const goal = (baseline: string | null, mastery: string | null = null) => ({ id: "cgg-1", baselinePercent: baseline === null ? null : claim(baseline), masteryOverride: mastery === null ? null : claim(mastery) }) as never;
  assert.deepEqual(caregiverGoalView(goal("0"), undefined).sto1, { proposed: 10, hers: null, capped: false });
  assert.deepEqual(caregiverGoalView(goal("90"), undefined).sto1, { proposed: 95, hers: null, capped: true });
  assert.deepEqual(caregiverGoalView(goal("60", "65"), undefined).sto1, { proposed: 65, hers: null, capped: true });
  assert.equal(caregiverGoalView(goal(null), undefined).sto1.proposed, null);
  assert.equal(caregiverGoalView(goal("some"), undefined).sto1.proposed, null);
});

test("the stored item of a program or goal is found by its id", () => {
  const items = [stored("20", null), { ...stored(null, "2 months"), id: "pgl-2", itemId: "cgg-1" }];
  assert.equal(storedGoalOf(items, "cgg-1")?.id, "pgl-2");
  assert.equal(storedGoalOf(items, "prg-9"), undefined);
  assert.equal(storedGoalOf(undefined, "prg-1"), undefined);
});
