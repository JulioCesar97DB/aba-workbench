import assert from "node:assert/strict";
import { test } from "node:test";
import { agencyStep, behaviorGoalView, caregiverCount, firstSto, goalValueText, weeklyBaseline, wholeNumber } from "../src/shared/weekly-baseline.ts";
import { behaviorCopy } from "../src/shared/plan-copy.ts";

/*
 * The weekly baseline and STO#1 of a maladaptive behavior (T7): every case of her formula and every reading chosen.
 * Invented values only.
 */

const obs = (value: string | null, date: string | null = null) => ({ value: value === null ? null : { value }, date: date === null ? null : { value: date } });
const line = (value: string) => ({ value });

test("weekly baseline: the session mean x 5, whole, with each session's point x 5", () => {
  const result = weeklyBaseline({ measure: "frequency", observations: [obs("4"), obs("6"), obs("5")] });
  assert.deepEqual(result, { weekly: 25, points: [20, 30, 25], unit: "incidents", reading: "frequency", none: null });
  // A mean with decimals: 3, 1, 3 is 2.33 a session, 11.67 a week, 12 whole.
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [obs("3"), obs("1"), obs("3")] }).weekly, 12);
  // Counts with their word, as the map reads them.
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [obs("3 contacts"), obs("2 contacts"), obs("4")] }).weekly, 15);
  // No measure yet reads as frequency (almost everything is, p6q7).
  assert.equal(weeklyBaseline({ measure: null, observations: [obs("2"), obs("2"), obs("2")] }).weekly, 10);
});

test("weekly baseline: never above 90; the points are scaled down by the same factor", () => {
  const result = weeklyBaseline({ measure: "frequency", observations: [obs("20"), obs("16"), obs("24")] });
  // Mean 20 a session, 100 a week: factor 0.9.
  // 24 x 5 x 0.9 is 108: no point passes 90 either (review of T7, S2).
  assert.deepEqual(result, { weekly: 90, points: [90, 72, 90], unit: "incidents", reading: "frequency-capped", none: null });
  // The weekly under 90, one point over: that point is 90, and the line says so.
  assert.deepEqual(weeklyBaseline({ measure: "frequency", observations: [obs("40"), obs("0"), obs("0")] }), { weekly: 67, points: [90, 0, 0], unit: "incidents", reading: "frequency-point-capped", none: null });
  // Duration has no cap, on the points either.
  assert.deepEqual(weeklyBaseline({ measure: "duration", observations: [obs("40 minutes total"), obs("0 minutes total")] }).points, [200, 0]);
  // Exactly 90 is not capped.
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [obs("18"), obs("18"), obs("18")] }).reading, "frequency");
});

test("weekly baseline: a count that is not one plain number gives nothing, never a guess", () => {
  assert.deepEqual(weeklyBaseline({ measure: "frequency", observations: [obs("3"), obs("about 4"), obs("5")] }).none, "unreadable");
  assert.deepEqual(weeklyBaseline({ measure: "frequency", observations: [obs("3"), obs(null)] }).none, "unreadable");
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [] }).none, "no-baseline");
  assert.equal(weeklyBaseline({ measure: "latency", observations: [obs("3")] }).none, "measure");
});

test("weekly baseline: the caregiver's count when the behavior was not seen in the three sessions", () => {
  assert.deepEqual(weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("Mother reports 4 a day")] }), { weekly: 20, points: [20, 20, 20], unit: "incidents", reading: "caregiver-day", none: null });
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("12 times a week")] }).reading, "caregiver-week");
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("12 times a week")] }).weekly, 12);
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("3 veces al día")] }).weekly, 15);
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("10 por semana")] }).weekly, 10);
  const capped = weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("25 per day")] });
  assert.deepEqual([capped.weekly, capped.reading], [90, "caregiver-capped"]);
  // No period: no proposal.
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [], caregiver: [line("happens 4 times")] }).none, "no-baseline");
  assert.equal(caregiverCount([null, line("no count given"), line("2 a week")])?.count, 2);
  // Review of T7, S3: "a la semana", ranges, hedges, times and days, and every count of a line.
  assert.deepEqual(caregiverCount([line("3 veces a la semana")]), { count: 3, per: "week" });
  for (const text of ["2-3 times a day", "2 to 3 times a day", "2 o 3 veces al día", "about 4 a day", "around 4 per day", "unos 4 al día", "casi 4 al día", "plays 2 hours a day", "20 minutes a day", "30 minutos al día", "2 days a week"]) {
    assert.equal(caregiverCount([line(text)]), null, text);
  }
  assert.deepEqual(caregiverCount([line("on 2 days a week, hits 4 a day")]), { count: 4, per: "day" });
  assert.deepEqual(caregiverCount([line("about 4 a day"), line("6 per week")]), { count: 6, per: "week" });
  // Sessions win over the caregiver's count.
  assert.equal(weeklyBaseline({ measure: "frequency", observations: [obs("1"), obs("1"), obs("1")], caregiver: [line("9 a day")] }).weekly, 5);
});

test("weekly baseline: duration, total per session x 5 with no cap; per incident not multiplied", () => {
  const total = weeklyBaseline({ measure: "duration", observations: [obs("20 minutes total"), obs("30 minutes total"), obs("25 minutes total")] });
  assert.deepEqual(total, { weekly: 125, points: [100, 150, 125], unit: "minutes", reading: "duration-session", none: null });
  const incident = weeklyBaseline({ measure: "duration", observations: [obs("9 min per incident"), obs("10 min per incident"), obs("12 min per incident")] });
  assert.deepEqual(incident, { weekly: 10, points: [9, 10, 12], unit: "minutes", reading: "duration-incident", none: null });
  assert.equal(weeklyBaseline({ measure: "duration", observations: [obs("9 minutes"), obs("10 minutes")] }).none, "duration-per");
  assert.equal(weeklyBaseline({ measure: "duration", observations: [obs("2 episodes")] }).none, "unreadable");
  assert.equal(weeklyBaseline({ measure: "duration", observations: [] }).none, "no-baseline");
});

test("STO#1: step of 5 is minus 5; step of 10 is minus 10 down to a multiple of 10; whole; never below 0", () => {
  assert.deepEqual(firstSto(93, 5), { sto1: 88, floor: false });
  assert.deepEqual(firstSto(93, 10), { sto1: 80, floor: false });
  assert.deepEqual(firstSto(90, 10), { sto1: 80, floor: false });
  assert.deepEqual(firstSto(25, 5), { sto1: 20, floor: false });
  assert.deepEqual(firstSto(25, 10), { sto1: 10, floor: false });
  assert.deepEqual(firstSto(5, 5), { sto1: 0, floor: true });
  assert.deepEqual(firstSto(3, 5), { sto1: 0, floor: true });
  assert.deepEqual(firstSto(8, 10), { sto1: 0, floor: true });
  // Steps of 10 under 20 give 0 too, and say so (review of T7, S1).
  assert.deepEqual(firstSto(15, 10), { sto1: 0, floor: true });
  assert.deepEqual(firstSto(19, 10), { sto1: 0, floor: true });
  assert.deepEqual(firstSto(20, 10), { sto1: 10, floor: false });
  assert.deepEqual(firstSto(6, 5), { sto1: 1, floor: false });
  assert.deepEqual(firstSto(0, 5), { sto1: 0, floor: true });
  assert.equal(firstSto(null, 5), null);
  assert.equal(agencyStep("10"), 10);
  assert.equal(agencyStep(""), 5);
  assert.equal(agencyStep(null), 5);
  assert.equal(agencyStep("7"), 5);
});

test("a behavior's goal: hers wins, STO#1 follows her weekly baseline, the period is hers only", () => {
  const behavior = { id: "bhv-1", name: { value: "Tantrum" }, function: { primary: [], secondary: [] }, measure: { value: "frequency" }, baseline: { observations: [obs("4", "05/12/2026"), obs("6", "05/13/2026"), obs("5", "05/14/2026")], other: [] } };
  const proposed = behaviorGoalView(behavior, undefined, 5);
  assert.equal(proposed.weekly.proposed, 25);
  assert.equal(proposed.weekly.hers, null);
  assert.equal(proposed.sto1.proposed, 20);
  assert.equal(proposed.period, null);
  assert.deepEqual(proposed.points.map((point) => [point.date, point.proposed]), [["05/12/2026", 20], ["05/13/2026", 30], ["05/14/2026", 25]]);
  const c = (value: string) => ({ value, refs: [], origin: "her", check: null });
  const hers = behaviorGoalView(behavior, { weekly: c("40"), point1: null, point2: c("35"), point3: null, sto1: null, period: c("3 months") }, 10);
  assert.equal(hers.weekly.hers, "40");
  assert.equal(hers.sto1.proposed, 30, "from her 40, with a step of 10");
  assert.equal(hers.points[1].hers, "35");
  assert.equal(hers.period, "3 months");
  assert.equal(goalValueText(hers.weekly, "weekly baseline"), "40");
  assert.equal(goalValueText(proposed.weekly, "weekly baseline"), "25 [CHECK: proposed by the app; accept or correct it]");
  assert.equal(goalValueText({ proposed: null, hers: null }, "STO#1"), "[MISSING: STO#1]");
  assert.equal(behaviorGoalView(behavior, { weekly: c("about 40"), point1: null, point2: null, point3: null, sto1: null, period: null }, 5).sto1.proposed, null);
  assert.equal(wholeNumber(" 12 "), 12);
  assert.equal(wholeNumber("12.5"), null);
});

test("copy: one section 10 block per behavior, its ABA Matrix fields in order, numbers only, never a ladder or an LTO", () => {
  const c = (value: string) => ({ value, refs: [], origin: "her", check: null });
  const behavior = { id: "bhv-1", name: { value: "Tantrum" }, function: { primary: [], secondary: [] }, measure: { value: "frequency" }, intensity: { value: "2" }, baseline: { observations: [obs("4", "05/12/2026"), obs("6", "05/13/2026"), obs("5", "05/14/2026")], other: [] } };
  const goal = { behaviorId: "bhv-1", weekly: c("25"), point1: c("20"), point2: c("30"), point3: c("25"), sto1: c("20"), period: c("3 months") };
  const plan = { parts: { planInputs: { items: [{ id: "plan", stoStep: c("5") }] }, behaviorGoals: { items: [goal] } } } as unknown as Parameters<typeof behaviorCopy>[0]["plan"];
  const groups = behaviorCopy({ plan, map: { behaviors: [behavior], groups: [], risks: [] } });
  assert.deepEqual(groups.map((group) => [group.section, group.id]), [[10, "s10:bhv-1"]]);
  assert.deepEqual(groups[0].fields.map((item) => item.label), ["Name", "Topography", "Measurement procedure", "Baseline", "Weekly baseline", "STO#1", "Period", "Intensity"]);
  const text = Object.fromEntries(groups.flatMap((group) => group.fields).map((item) => [item.id, item.text]));
  assert.equal(text["s10:bhv-1:name"], "Tantrum");
  assert.equal(text["s10:bhv-1:topography"], "[MISSING: definition]");
  assert.equal(text["s10:bhv-1:measurement"], "Frequency: each occurrence of Tantrum, as defined, is counted and recorded per session.");
  assert.equal(text["s10:bhv-1:intensity"], "2");
  assert.equal(text["s10:bhv-1:points"], "05/12/2026: 20\n05/13/2026: 30\n05/14/2026: 25");
  assert.equal(text["s10:bhv-1:weekly"], "25");
  assert.equal(text["s10:bhv-1:sto1"], "20");
  assert.equal(text["s10:bhv-1:period"], "3 months");
  assert.ok(groups.every((group) => group.fields.every((item) => !/STO#2|LTO|hours|units|mastery/iu.test(item.text))));
  // Nothing accepted: proposals marked, the period missing.
  const empty = { parts: { planInputs: { items: [] }, behaviorGoals: { items: [] } } } as unknown as Parameters<typeof behaviorCopy>[0]["plan"];
  const fresh = Object.fromEntries(behaviorCopy({ plan: empty, map: { behaviors: [behavior], groups: [], risks: [] } }).flatMap((group) => group.fields).map((item) => [item.id, item]));
  assert.equal(fresh["s10:bhv-1:weekly"].markers, 1);
  assert.equal(fresh["s10:bhv-1:period"].text, "[MISSING: period to reach the objective]");
});
