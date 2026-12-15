import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { CASE_FILE_NAME, CASE_SCHEMA_VERSION, newCaseData, readCaseFile, readableCaseFileText, serializeCaseFile, type CaseData } from "../src/main/case-file.ts";
import { addMapItem, caseMapView, decidePlanItems, markPlanCopied, planSummaryOf, planView, saveMapItem, type StoredCaseMap } from "../src/main/case-map.ts";
import { CaseMapService } from "../src/main/case-map-service.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import { writeFileDurably } from "../src/main/durable-write.ts";
import { FailedSaves, runSaves } from "../src/main/failed-saves.ts";
import { confirmHbiIntro, planInstructionsOf, readInstructionsFile } from "../src/main/instructions.ts";
import { acceptedPlan, DECIDING_VIEWS, fingerprint, functionBlocks, HBI_INTRO_DRAFT, planMapInputOf, viewItems, type PlanView } from "../src/shared/plan.ts";
import { aversiveTerm, elopementFeet, latencySeconds, offsetSeconds, parameterNumbers, planChecks, type PlanFinding } from "../src/shared/plan-checks.ts";
import { ageInYears, caregiverBaseline, masteryPercent, parameterSeconds, programTarget, roundToTen, sessionPercent, skillBaseline } from "../src/shared/plan-compute.ts";
import { baselineSentence, isCopied, planCopy } from "../src/shared/plan-copy.ts";

/** A plan summary's decisions only: its fields to copy are checked where a test is about them. */
import { rememberHbiIntro } from "../src/main/hbi-intro.ts";
const decisions = (summary: { decided: number; total: number }) => ({ decided: summary.decided, total: summary.total });

/*
 * The plan by hand (the Plan step, PR 1): schema 6 and its migration, decisions per item,
 * the function blocks, every computation, every code check (texts that should pass and
 * texts that should fail), and the copy for ABA Matrix. Invented data only: Tomás V. is
 * invented, as every behavior, strategy and program here.
 */

const ID = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const T0 = "2026-11-28T10:00:00.000Z";
const T1 = "2026-11-28T10:01:00.000Z";
const T2 = "2026-11-28T10:02:00.000Z";

const claim = (value: string, check: string | null = null) => ({ value, check });
const fn = (primary: string[], secondary: string[] = []) => ({ primary, secondary, evidence: [], reasoning: null, check: null });
const param = (label: string, role: string, value: string, unit: string) => ({ label, role, value: claim(value), unit });

function blank(): CaseData {
  return newCaseData({ id: ID, label: "Invented plan case", clientAge: { years: 6, months: 4 }, now: new Date(T0) });
}

/** Adds an item by hand and returns the data and its id. */
function add(data: CaseData, part: Parameters<typeof addMapItem>[1], input: Record<string, unknown>): [CaseData, string] {
  const added = addMapItem(data, part, "items", input, null, T1);
  return [added.data, added.itemId];
}

/** An invented map: non-compliance (escape, latency 5 s), physical aggression (escape and attention, dangerous), elopement (escape, 6 ft), mouthing (sensory). */
function withMap(): CaseData {
  let data = blank();
  [data] = add(data, "behaviors", { name: claim("Non-compliant behavior"), definition: claim("Any instance in which Tomás does not begin a task within 5 seconds of an instruction."), offset: claim("He begins the task."), function: fn(["escape"]) });
  [data] = add(data, "behaviors", {
    name: claim("Physical aggression"),
    definition: claim("Any instance in which Tomás hits, kicks or pushes another person with his hand or foot."),
    offset: claim("The behavior has stopped for 10 consecutive seconds."),
    function: fn(["escape"], ["attention"]),
    risks: [claim("Hits younger peers at school.")],
  });
  [data] = add(data, "behaviors", { name: claim("Elopement"), definition: claim("Any instance in which Tomás moves more than 6 feet away from the supervising adult without permission."), function: fn(["escape"]) });
  [data] = add(data, "behaviors", { name: claim("Mouthing"), definition: claim("Any instance in which Tomás puts a non-food object past his lips."), function: fn(["sensory"]) });
  return data;
}

const kinds = (findings: PlanFinding[]) => findings.map((finding) => finding.kind);
const checksOf = (data: CaseData, hbiIntro: string | null = null) => planChecks({ plan: planView(data), map: planMapInputOf(caseMapView(data)), hbiIntro });

/* Schema 6 and its migration (D5) */

test("schema 6: a version 5 case with a map opens unchanged, with no plan, and is written in the current version only when next saved", () => {
  const data = withMap();
  const v5 = { ...JSON.parse(serializeCaseFile(data)), schemaVersion: 5 };
  const read = readCaseFile(JSON.stringify(v5));
  assert.ok(read.ok);
  assert.equal(read.migratedFrom, 5);
  // Nothing added: the same data, in the current version.
  assert.deepEqual(read.data, { ...v5, schemaVersion: CASE_SCHEMA_VERSION });
  const plan = planView(read.data);
  for (const part of Object.values(plan.parts)) assert.deepEqual(part.items, []);
  assert.deepEqual(plan.copied, {});
  assert.deepEqual(planSummaryOf(read.data), { decided: 0, total: 0, fields: { copied: 0, total: 32 } }, "the map's behaviors' blocks are fields to copy");
  // Saved again, it is a current-version file holding the same map.
  const text = readableCaseFileText(read.data);
  assert.ok(text);
  assert.equal(JSON.parse(text).schemaVersion, CASE_SCHEMA_VERSION);
  assert.deepEqual(JSON.parse(text).caseMap, v5.caseMap);
});

test("schema 6: a newer file (a plan this app might not understand) is never read for writing", () => {
  const text = JSON.stringify({ ...JSON.parse(serializeCaseFile(withMap())), schemaVersion: CASE_SCHEMA_VERSION + 1 });
  assert.deepEqual(readCaseFile(text), { ok: false, problem: "newer-version" });
});

test("schema 6: a plan reads back whole; a plan item past its limits makes the file damaged, never half read", () => {
  let data = withMap();
  [data] = add(data, "strategies", { name: claim("Effective instruction delivery"), kind: "antecedent", functions: ["escape"], parameters: [param("Wait before prompting", "prompt-delay", "5", "s")] });
  [data] = add(data, "programs", { kind: "replacement", title: claim("Requesting a break"), function: "escape", outcome: "break" });
  const text = readableCaseFileText(data);
  assert.ok(text, "a plan the app writes reads back whole");
  const read = readCaseFile(text);
  assert.ok(read.ok);
  assert.deepEqual(planView(read.data).parts.strategies.items[0].parameters[0], { label: "Wait before prompting", role: "prompt-delay", value: { value: "5", refs: [{ kind: "her" }], origin: "her", check: null }, unit: "s" });
  // Thirteen parameters: past the limit of twelve.
  const stored = JSON.parse(text);
  const strategy = stored.caseMap.parts.strategies.versions[0].content.items[0];
  strategy.parameters = Array.from({ length: 13 }, () => strategy.parameters[0]);
  assert.deepEqual(readCaseFile(JSON.stringify(stored)), { ok: false, problem: "damaged" });
  // An unknown key or decision word a newer app writes is kept.
  const kept = JSON.parse(text);
  kept.caseMap.parts.strategies.versions[0].content.items[0].decision = "deferred";
  kept.caseMap.parts.strategies.versions[0].content.items[0].later = { by: "a newer app" };
  const keptRead = readCaseFile(JSON.stringify(kept));
  assert.ok(keptRead.ok);
  assert.deepEqual(JSON.parse(serializeCaseFile(keptRead.data)).caseMap.parts.strategies.versions[0].content.items[0].later, { by: "a newer app" });
  assert.equal(planView(keptRead.data).parts.strategies.items[0].decision, "deferred");
});

/* Decisions (D2, D3, D4) */

/** A strategies part with an AI version (as PR 2 will write): two proposals. */
function withProposals(): CaseData {
  const ai = (id: string, name: string) => ({ id, name: { value: name, refs: [], origin: "proposed", check: null }, kind: "antecedent", functions: ["escape"], parameters: [], decision: "proposed", decidedAt: null, by: "ai" });
  const map: StoredCaseMap = {
    ...(withMap().caseMap as StoredCaseMap),
  };
  map.parts = { ...map.parts, strategies: { currentVersion: 1, approvedVersion: null, versions: [{ number: 1, kind: "ai", createdAt: T0, content: { items: [ai("stg-1", "First/Then"), ai("stg-2", "Visual timer"), ai("stg-3", "Scheduled breaks")] } }] } };
  return { ...withMap(), caseMap: map };
}

test("decisions: an item she adds is hers and accepted; an AI proposal waits as proposed", () => {
  let data = withMap();
  [data] = add(data, "strategies", { name: claim("Visual schedule") });
  const mine = planView(data).parts.strategies.items[0];
  assert.equal(mine.decision, "accepted");
  assert.equal(mine.by, "her");
  assert.equal(mine.decidedAt, T1);
  const proposed = planView(withProposals()).parts.strategies.items;
  assert.deepEqual(proposed.map((item) => item.decision), ["proposed", "proposed", "proposed"]);
  assert.deepEqual(decisions(planSummaryOf(withProposals())), { decided: 0, total: 3 });
});

test("decisions: editing a proposal accepts it (D3); the AI's version stays as it was", () => {
  const data = withProposals();
  const edited = saveMapItem(data, "strategies", "items", "stg-1", { name: claim("First/Then board") }, null, T1);
  assert.ok(edited && edited !== "item-not-found");
  const item = planView(edited.data).parts.strategies.items[0];
  assert.equal(item.decision, "accepted");
  assert.equal(item.editedAt, T1);
  assert.equal(item.by, "ai", "still the AI's item: shown as corrected by her");
  assert.equal(item.name?.origin, "her");
  const versions = edited.data.caseMap!.parts.strategies.versions;
  assert.equal(versions.length, 2);
  assert.equal(versions[0].content.items[0].decision, "proposed", "the AI's version never changes");
  assert.equal(versions[1].kind, "edited");
});

test("decisions: accept, reject and recover go into her editing pass; Aceptar lo que queda never accepts what she rejected (D4)", () => {
  let data = withProposals();
  const rejected = decidePlanItems(data, [{ part: "strategies", itemId: "stg-2", decision: "rejected" }], {}, T1);
  assert.ok(rejected && rejected !== "item-not-found");
  data = rejected.data;
  const pass = rejected.versions.strategies!;
  assert.equal(pass, 2, "the first decision starts her editing pass");
  // "Aceptar lo que queda": every item of the view, undecided ones only.
  const rest = decidePlanItems(
    data,
    ["stg-1", "stg-2", "stg-3"].map((itemId) => ({ part: "strategies" as const, itemId, decision: "accepted" as const })),
    { strategies: pass },
    T2,
    true,
  );
  assert.ok(rest && rest !== "item-not-found");
  assert.equal(rest.versions.strategies, pass, "the same editing pass: no version per click");
  data = rest.data;
  assert.deepEqual(planView(data).parts.strategies.items.map((item) => item.decision), ["accepted", "rejected", "accepted"]);
  assert.deepEqual(decisions(planSummaryOf(data)), { decided: 3, total: 3 });
  // Recuperar: back to undecided.
  const recovered = decidePlanItems(data, [{ part: "strategies", itemId: "stg-2", decision: "proposed" }], { strategies: pass }, T2);
  assert.ok(recovered && recovered !== "item-not-found");
  const back = planView(recovered.data).parts.strategies.items[1];
  assert.equal(back.decision, "proposed");
  assert.equal(back.decidedAt, null);
  assert.equal(decidePlanItems(recovered.data, [{ part: "strategies", itemId: "stg-2", decision: "proposed" }], {}, T2), null, "nothing to change");
  assert.equal(decidePlanItems(data, [{ part: "strategies", itemId: "stg-9", decision: "accepted" }], {}, T2), "item-not-found");
  assert.equal(recovered.data.caseMap!.parts.strategies.versions[0].content.items[1].decision, "proposed", "the AI's version never changes");
});

/* The function blocks (D7) */

test("blocks: one per function a behavior has, primary or secondary, in her order; a group is one unit", () => {
  let data = withMap();
  assert.deepEqual(
    functionBlocks(planMapInputOf(caseMapView(data))).map((block) => [block.function, block.behaviors.map((behavior) => behavior.name)]),
    [
      ["attention", ["Physical aggression"]],
      ["escape", ["Non-compliant behavior", "Physical aggression", "Elopement"]],
      ["sensory", ["Mouthing"]],
    ],
  );
  const escape = functionBlocks(planMapInputOf(caseMapView(data))).find((block) => block.function === "escape")!;
  assert.deepEqual(escape.units.map((unit) => [unit.name, unit.dangerous]), [["Non-compliant behavior", false], ["Physical aggression", true], ["Elopement", false]]);
  // Two escape behaviors in one group of the map: one management entry.
  data = addMapItem(data, "behaviors", "groups", { behaviorIds: ["beh-1", "beh-3"], nature: "Leaving the task", function: "escape", measure: "frequency", reason: "Same nature, same function." }, null, T1).data;
  const grouped = functionBlocks(planMapInputOf(caseMapView(data))).find((block) => block.function === "escape")!;
  assert.deepEqual(grouped.units.map((unit) => unit.name), ["Non-compliant behavior; Elopement", "Physical aggression"]);
});

/* Computations (§4.4: D10, D11, D12, D13) */

test("compute: the program count by the BCBA's rule, and her override", () => {
  assert.deepEqual(programTarget({ ageYears: 4, hoursText: "20" }), { target: 25, rule: "under-5", openItem: false, ageYears: 4, hours: 20 });
  assert.deepEqual(programTarget({ ageYears: 6, hoursText: "20" }), { target: 20, rule: "hours", openItem: false, ageYears: 6, hours: 20 });
  assert.deepEqual(programTarget({ ageYears: 6, hoursText: "" }), { target: 30, rule: "default", openItem: true, ageYears: 6, hours: null });
  // Hours she typed that cannot be read are said so (review nit 12); a unit is read.
  assert.deepEqual(programTarget({ ageYears: null, hoursText: "about 20" }), { target: 30, rule: "unreadable-hours", openItem: true, ageYears: null, hours: null });
  assert.equal(programTarget({ ageYears: 6, hoursText: "0" }).rule, "unreadable-hours");
  assert.equal(programTarget({ ageYears: 6, hoursText: "20 h" }).target, 20);
  assert.equal(programTarget({ ageYears: 6, hoursText: "25 horas" }).target, 25);
  assert.deepEqual(programTarget({ ageYears: 6, hoursText: "20", overrideText: "28" }).target, 28);
  assert.equal(programTarget({ ageYears: 6, hoursText: "20", overrideText: "lots" }).rule, "hours", "an unreadable override is ignored");
});

test("compute: the age from the map's client, or the case's", () => {
  assert.equal(ageInYears("6 years 4 months", null), 6);
  assert.equal(ageInYears("4 años", null), 4);
  assert.equal(ageInYears("6;4", null), 6);
  // The Vineland-3's years:months (PR 3: case A's "4:2" must give the under-5 rule).
  assert.equal(ageInYears("4:2", null), 4);
  assert.equal(ageInYears("9:4 at testing", null), 9);
  assert.equal(ageInYears("born in 2020", { years: 6 }), 6);
  assert.equal(ageInYears(null, null), null);
});

test("compute: a skill's baseline is the mean of its sessions, rounded to the nearest 10%; else the caregiver's report, checked", () => {
  const session = (correct: string, opportunities = "10") => ({ date: null, correct: { value: correct, refs: [], origin: "her", check: null }, opportunities: { value: opportunities, refs: [], origin: "her", check: null } });
  const base = { sessions: [], caregiverReport: null, caregiverPercent: null, override: null };
  assert.equal(skillBaseline({ ...base, sessions: [session("1"), session("0"), session("2")] }).percent, 10);
  assert.equal(skillBaseline({ ...base, sessions: [session("1"), session("2")] }).percent, 20, "15% rounds up to 20%");
  assert.equal(skillBaseline({ ...base, sessions: [session("3", "4")] }).percent, 80, "75% rounds up");
  const unreadable = skillBaseline({ ...base, sessions: [session("about 3")] });
  assert.equal(unreadable.percent, null);
  assert.equal(unreadable.unreadable, true);
  assert.equal(skillBaseline({ ...base, sessions: [session("11")] }).percent, null, "more correct than opportunities");
  const reported = skillBaseline({ ...base, caregiverPercent: { value: "15%", refs: [], origin: "her", check: null } });
  assert.deepEqual([reported.percent, reported.source, reported.check], [20, "caregiver", true]);
  const mine = skillBaseline({ ...base, sessions: [session("1")], override: { value: "30", refs: [], origin: "her", check: null } });
  assert.deepEqual([mine.percent, mine.source], [30, "override"]);
  assert.equal(skillBaseline(base).percent, null);
  // Exact halves round up: 1 of 6 and 2 of 6 are 25% (review of PR 1, finding 5).
  assert.equal(skillBaseline({ ...base, sessions: [session("1", "6"), session("2", "6")] }).percent, 30);
  assert.equal(skillBaseline({ ...base, sessions: [session("1", "6"), session("3", "9")] }).percent, 30);
  assert.equal(skillBaseline({ ...base, sessions: [session("2", "6"), session("2", "12")] }).percent, 30);
  // A session with no opportunity is left out; with none at all, the caregiver's report stands in (finding 4).
  assert.equal(skillBaseline({ ...base, sessions: [session("0", "0"), session("3")] }).percent, 30);
  const none = skillBaseline({ ...base, sessions: [session("0", "0")], caregiverPercent: { value: "10", refs: [], origin: "her", check: null } });
  assert.deepEqual([none.percent, none.source, none.check, none.unreadable], [10, "caregiver", true, false]);
  const nothing = skillBaseline({ ...base, sessions: [session("0", "0")] });
  assert.deepEqual([nothing.percent, nothing.noOpportunity, nothing.unreadable], [null, true, false]);
  assert.equal(skillBaseline({ ...base, sessions: [session("2", "0")] }).unreadable, true, "correct answers with no opportunity cannot be read");
  assert.equal(sessionPercent("2", "0"), null);
  assert.equal(roundToTen(44.9), 40);
});

test("compute: mastery from its category (90, 95, 100), caregiver baselines, parameters in seconds", () => {
  assert.deepEqual(masteryPercent("general"), { percent: 90, source: "category" });
  assert.deepEqual(masteryPercent("safety"), { percent: 95, source: "category" });
  assert.deepEqual(masteryPercent("street-crossing"), { percent: 100, source: "category" });
  assert.deepEqual(masteryPercent("unknown-from-a-newer-app"), { percent: 90, source: "category" });
  assert.deepEqual(masteryPercent("general", "80"), { percent: 80, source: "override" });
  assert.deepEqual(caregiverBaseline("0"), { percent: 0, check: false });
  assert.deepEqual(caregiverBaseline("20%"), { percent: 20, check: true });
  assert.equal(caregiverBaseline(""), null);
  const p = (value: string, unit: string) => ({ value: { value, refs: [], origin: "her", check: null }, unit });
  assert.equal(parameterSeconds(p("3", "s")), 3);
  assert.equal(parameterSeconds(p("2", "min")), 120);
  assert.equal(parameterSeconds(p("Immediately", "other")), 0);
  assert.equal(parameterSeconds(p("3-5", "s")), null);
  assert.equal(parameterSeconds(p("6", "ft")), null);
});

/* The code checks (§5; D19 to D21): texts that should fail, and texts that should pass */

test("checks: the BCBA's never-list and extinction or punishment, in English and Spanish, skipping negations", () => {
  const fail = [
    "The RBT uses planned ignoring when Tomás screams.",
    "Escape extinction: the task stays until he complies.",
    "Response blocking when he mouths objects.",
    "A time-out of 2 minutes after hitting.",
    "Hand-over-hand guidance to finish the worksheet.",
    "The RBT will ignore the behavior and wait.",
    "Do not allow escape from the demand.",
    "Remove the privilege of tablet time.",
    "Se usa tiempo fuera después de pegar.",
    "El RBT aplica extinción de escape.",
    "Se le quitan los privilegios.",
    // Spanish text that names the child: the "ni" of "niño" is no negation (review of PR 1, finding 1).
    "Cuando el niño grita, el RBT usa tiempo fuera.",
    "Si la niña tira objetos, se aplica un castigo.",
    "Con el niño, el RBT aplica extinción.",
    "Cuando los niños pelean, el RBT aplica costo de respuesta.",
    // A negation of the child's behavior does not reach the procedure (review of PR 1, finding 2).
    "If Tomás does not stop within 10 seconds, the RBT uses planned ignoring.",
    "If he does not comply, escape extinction is used and the task is presented again.",
    "When he screams without a clear trigger, the RBT applies time-out for 2 minutes.",
    "Si el niño no termina la tarea, se usa extinción de escape.",
    "Cuando no hay un adulto cerca, el RBT usa bloqueo de respuesta.",
    // A time-out described with its place or its people (review round 2, finding 1).
    "Tomás goes to time-out in the corner for 1 minute.",
    "Time-out on a chair follows each hit.",
    "The RBT uses time out at the table.",
    "Time-out with the caregiver present.",
    "Time-out in his room is used for aggression.",
    // The hyphenated and closed forms are always the procedure, after "each" or "this" too (check 3).
    "Each time-out lasts 1 minute.",
    "This time-out lasts 1 minute after each hit.",
    "Every timeout is logged by the RBT.",
  ];
  for (const text of fail) assert.ok(aversiveTerm(text), `should flag: ${text}`);
  const pass = [
    "No extinction procedures are used.",
    "Instead of time-out, the RBT offers a break card.",
    "Extinction is not used in this plan.",
    "Punishment will never be used.",
    "The RBT redirects Tomás with the least intrusive prompt.",
    "Nunca se usa castigo.",
    "Sin tiempo fuera: el RBT redirige.",
    "He shows self-restraint when waiting.",
    "The RBT gives a full physical prompt, then fades it.",
    "The RBT ignores nothing: every request is honored.",
    // A negation that governs the procedure, in English and Spanish, with the child named.
    "The RBT does not use planned ignoring.",
    "The RBT will not apply time-out.",
    "Never use response blocking.",
    "El RBT no usa extinción con el niño.",
    "Con la niña, el RBT nunca aplica castigo.",
    "Time-out procedures are never used.",
    "Hand over hand prompting is avoided.",
    // Words that are not the procedure (review nit 11).
    "Each time out in the community, the RBT reviews the safety rules.",
    "Every time out of his seat, the RBT redirects him.",
    "The RBT teaches restraint-free calm-down strategies.",
    "Deficits in aislamiento social with peers.",
  ];
  for (const text of pass) assert.equal(aversiveTerm(text), null, `should pass: ${text}`);
});

test("checks: a behavior's thresholds are read only when plain", () => {
  const behavior = (definition: string, offset: string | null = null, name = "X") => ({ id: "beh-1", name: { value: name }, definition: { value: definition }, onset: null, offset: offset === null ? null : { value: offset } });
  assert.equal(latencySeconds(behavior("Tomás does not begin a task within 5 seconds of an instruction.")), 5);
  assert.equal(latencySeconds(behavior("Tomás hits with an open hand.")), null);
  assert.equal(latencySeconds(behavior("He does not begin within 5 seconds, or within 10 seconds at school.")), null, "two values: none");
  // A rate window or when a behavior starts is no latency (review of PR 1, finding 3).
  assert.equal(latencySeconds(behavior("Tomás hits his head 3 or more times within 10 seconds.")), null);
  assert.equal(latencySeconds(behavior("Crying and screaming that begins within 5 seconds of a demand.")), null);
  assert.equal(latencySeconds(behavior("Tomás no empieza la tarea en 5 s.")), 5);
  assert.equal(offsetSeconds(behavior("x", "The behavior has stopped for 10 consecutive seconds.")), 10);
  assert.equal(offsetSeconds(behavior("x", "He calms down.")), null);
  assert.equal(elopementFeet(behavior("Moving more than 6 feet away from the adult.", null, "Elopement")), 6);
  assert.equal(elopementFeet(behavior("Moving more than 6 feet away from the adult.", null, "Wandering in class")), null, "not an elopement by its words: no distance read");
});

test("checks: a prompt before the latency, a delivery before the offset and a proximity past the elopement distance, through the blocks only (D20)", () => {
  let data = withMap();
  [data] = add(data, "strategies", { name: claim("Effective instruction delivery"), kind: "antecedent", functions: ["escape"], parameters: [param("Wait before a gestural prompt", "prompt-delay", "3", "s")] });
  [data] = add(data, "strategies", { name: claim("Close supervision"), kind: "antecedent", functions: ["escape"], parameters: [param("Stay within", "proximity", "10", "ft")] });
  [data] = add(data, "strategies", { name: claim("Reinforcement after calm"), kind: "consequence", parameters: [param("Calm before delivery", "calm-before-delivery", "5", "s")] });
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-2"], groupId: null, text: claim("The RBT keeps a safe distance and redirects."), strategyIds: ["stg-3"], safetyFirst: true });
  // A prompt delay in a block the behavior is not in is never compared with it.
  [data] = add(data, "strategies", { name: claim("Quick prompt for mouthing"), kind: "antecedent", functions: ["sensory"], parameters: [param("Prompt delay", "prompt-delay", "1", "s")] });
  const found = checksOf(data).filter((finding) => finding.kind === "prompt-before-latency" || finding.kind === "delivery-before-offset" || finding.kind === "proximity-beyond-elopement");
  assert.deepEqual(
    found.map((finding) => [finding.kind, "behaviorName" in finding ? finding.behaviorName : "", "itemName" in finding ? finding.itemName : ""]),
    [
      ["prompt-before-latency", "Non-compliant behavior", "Effective instruction delivery"],
      ["delivery-before-offset", "Physical aggression", "Reinforcement after calm"],
      ["proximity-beyond-elopement", "Elopement", "Close supervision"],
    ],
  );
  // Her wait of 5 s (or more), a calm of 10 s and a distance within 6 ft pass.
  const fixed = saveMapItem(data, "strategies", "items", "stg-1", { parameters: [param("Wait before a gestural prompt", "prompt-delay", "5", "s")] }, null, T2);
  assert.ok(fixed && fixed !== "item-not-found");
  let next = fixed.data;
  for (const [id, parameters] of [
    ["stg-2", [param("Stay within", "proximity", "6", "ft")]],
    ["stg-3", [param("Calm before delivery", "calm-before-delivery", "10", "s")]],
  ] as const) {
    const saved = saveMapItem(next, "strategies", "items", id, { parameters }, null, T2);
    assert.ok(saved && saved !== "item-not-found");
    next = saved.data;
  }
  const after = kinds(checksOf(next));
  for (const kind of ["prompt-before-latency", "delivery-before-offset", "proximity-beyond-elopement"]) assert.equal(after.includes(kind as PlanFinding["kind"]), false, kind);
  // A parameter whose role says nothing (other) is never compared, whatever its label says.
  const vague = saveMapItem(next, "strategies", "items", "stg-1", { parameters: [param("Prompt delay", "other", "1", "s")] }, null, T2);
  assert.ok(vague && vague !== "item-not-found");
  assert.equal(kinds(checksOf(vague.data)).includes("prompt-before-latency"), false);
});

test("checks: every function needs a functionally equivalent replacement (§5.2)", () => {
  let data = withMap();
  let found = checksOf(data);
  assert.deepEqual(found.filter((finding) => finding.kind === "no-replacement").map((finding) => finding.function), ["attention", "escape", "sensory"]);
  [data] = add(data, "programs", { kind: "replacement", title: claim("Requesting a break"), function: "escape", outcome: "break" });
  [data] = add(data, "programs", { kind: "replacement", title: claim("Waiting for a preferred item"), function: "attention", outcome: "item" });
  [data] = add(data, "programs", { kind: "replacement", title: claim("Chewing gum during table work"), function: "sensory", outcome: "other" });
  found = checksOf(data);
  assert.deepEqual(
    found.filter((finding) => finding.kind === "no-replacement" || finding.kind === "no-equivalent-replacement" || finding.kind === "replacement-outcome-other").map((finding) => [finding.kind, finding.function]),
    [
      ["no-equivalent-replacement", "attention"],
      ["replacement-outcome-other", "sensory"],
    ],
  );
  // A rejected replacement does not count.
  const rejected = decidePlanItems(data, [{ part: "programs", itemId: "prg-1", decision: "rejected" }], {}, T2);
  assert.ok(rejected && rejected !== "item-not-found");
  assert.ok(checksOf(rejected.data).some((finding) => finding.kind === "no-replacement" && finding.function === "escape"));
});

test("checks: one management entry per behavior or group, the safety step first for a dangerous one", () => {
  let data = withMap();
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-2"], groupId: null, text: claim("The RBT redirects Tomás to ask for a break."), strategyIds: [], safetyFirst: false });
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"], groupId: null, text: claim("The RBT repeats the instruction once."), strategyIds: [], safetyFirst: false });
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"], groupId: null, text: claim("A second entry for the same behavior."), strategyIds: [], safetyFirst: false });
  const escape = checksOf(data).filter((finding) => finding.function === "escape");
  assert.deepEqual(
    escape.filter((finding) => ["no-management", "two-management", "safety-first-missing"].includes(finding.kind)).map((finding) => [finding.kind, "unitName" in finding ? finding.unitName : ""]),
    [
      ["two-management", "Non-compliant behavior"],
      ["safety-first-missing", "Physical aggression"],
      ["no-management", "Elopement"],
    ],
  );
});

test("checks: the extinction check reads every plan text, hers included, and a rejected item is never flagged", () => {
  let data = withMap();
  [data] = add(data, "interventions", { function: "attention", kind: "maladaptive", behaviorIds: ["beh-2"], groupId: null, text: claim("The RBT uses planned ignoring."), strategyIds: [], safetyFirst: true });
  [data] = add(data, "programs", { kind: "skill", title: claim("Washing hands"), procedure: [claim("Present the sink."), claim("No hand-over-hand guidance is used.")] });
  let found = checksOf(data, "Extinction is never part of these interventions.").filter((finding) => finding.kind === "aversive");
  assert.deepEqual(found.map((finding) => (finding.kind === "aversive" ? [finding.item.part, finding.term] : [])), [["interventions", "planned ignoring"]]);
  found = checksOf(data, "Time-out follows aggression.").filter((finding) => finding.kind === "aversive");
  assert.equal(found.length, 2, "the BCBA's confirmed intro is checked too");
  const rejected = decidePlanItems(data, [{ part: "interventions", itemId: "hbi-1", decision: "rejected" }], {}, T2);
  assert.ok(rejected && rejected !== "item-not-found");
  assert.equal(checksOf(rejected.data).filter((finding) => finding.kind === "aversive").length, 0);
});

test("checks: her writing answers on every plan text she pastes (questionnaire of 2026-11-27), once per item and kind; a cue in quotes is not a quote", () => {
  let data = withMap();
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-2"], groupId: null, text: claim('The RBT says "first work, then break" and waits — then praises the request.'), strategyIds: [], safetyFirst: false });
  [data] = add(data, "programs", { kind: "skill", title: claim("Washing hands"), procedure: [claim("Present the sink — wait 5 seconds."), claim("On March 3, 2026, his mother said \"he never washes alone\".")] });
  const found = checksOf(data).filter((finding) => finding.kind === "writing");
  assert.deepEqual(
    found.map((finding) => (finding.kind === "writing" ? [finding.item.part, finding.group] : [])),
    [
      ["interventions", "long-dash"],
      ["programs", "long-dash"],
      ["programs", "quote"],
      ["programs", "date"],
      // Item 179: RBT is never written in full in section 14's texts.
      ["interventions", "acronym"],
    ],
  );
  assert.ok(found.every((finding) => finding.kind === "writing" && finding.excerpt.length > 0));
});

test("checks (item 179): abbreviations in the plan's texts are written in full once per section, a glossary entry's name included; the intro is checked and our draft passes", () => {
  let data = withMap();
  [data] = add(data, "strategies", { name: claim("Functional communication training (FCT)"), kind: "teaching", functions: [] });
  [data] = add(data, "strategies", { name: claim("Differential reinforcement of other behavior"), kind: "consequence", functions: [] });
  [data] = add(data, "glossary", { strategyId: "stg-1", definition: claim("Teaching a request that gets the same outcome as the behavior."), implementation: claim("With Tomás, the registered behavior technician (RBT) prompts FCT for breaks.") });
  [data] = add(data, "glossary", { strategyId: "stg-2", definition: claim("Reinforcing the absence of a behavior for an interval."), implementation: claim("The RBT resets the timer; DRO starts at a short interval.") });
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-2"], groupId: null, text: claim("The RBT uses FCT and DRA."), strategyIds: [], safetyFirst: false });
  const acronyms = (found: ReturnType<typeof checksOf>) => found.flatMap((finding) => (finding.kind === "writing" && finding.group === "acronym" ? [[finding.item.part, finding.item.id, finding.detail]] : []));
  assert.deepEqual(acronyms(checksOf(data)), [
    ["interventions", "hbi-1", "RBT"],
    ["glossary", "glo-2", "DRO"],
  ], "FCT and RBT are spelled out in the glossary; DRO is not; section 14 starts again, flagged once per item");
  assert.deepEqual(acronyms(checksOf(data, "Interventions follow the BCBA's plan; PECS is used.")).filter(([part]) => part === "planInputs"), [["planInputs", "plan", "PECS"]], "the intro is read with section 14");
  assert.deepEqual(acronyms(checksOf(data, "The registered behavior technician (RBT) follows the plan; the RBT uses PECS.")), [
    ["planInputs", "plan", "PECS"],
    ["interventions", "hbi-1", "FCT"],
    ["glossary", "glo-2", "DRO"],
  ], "the intro opens section 14: an abbreviation it spells out holds for the entries, and one it uses first is flagged on it");
  // Review of item 179: replacement programs go to section 11, skills to 12; a preventive strategy's name is pasted into 14.
  let programs = withMap();
  [programs] = add(programs, "programs", { kind: "replacement", title: claim("Requesting a break"), definition: claim("Uses functional communication training (FCT) to ask for a break.") });
  [programs] = add(programs, "programs", { kind: "skill", title: claim("Washing hands"), definition: claim("Washes hands; FCT prompts are faded.") });
  [programs] = add(programs, "strategies", { name: claim("Picture Exchange Communication System (PECS)"), kind: "antecedent", functions: ["escape"] });
  [programs] = add(programs, "interventions", { function: "escape", kind: "positive", behaviorIds: [], groupId: null, text: claim("Through PECS, a break follows each exchange."), strategyIds: [], safetyFirst: false });
  assert.deepEqual(acronyms(checksOf(programs)), [["programs", "prg-2", "FCT"]], "FCT spelled out in section 11 does not cover section 12; PECS spelled out in a block's strategy name covers section 14");
  const intro = checksOf(withMap(), "The interventions below are organized by the hypothesized function of each behavior.").filter((finding) => finding.kind === "writing");
  assert.deepEqual(intro.map((finding) => (finding.kind === "writing" ? finding.group : "")), ["hypothesized"], "a saved intro is never rewritten: the check flags it");
  assert.deepEqual(checksOf(withMap(), HBI_INTRO_DRAFT).filter((finding) => finding.kind === "writing"), [], "our draft passes her writing checks");
  assert.doesNotMatch(HBI_INTRO_DRAFT, /hypothes/i);
});

test("checks (item 179, real run): a parameter with her usual value marked [REVIEW] is read by its number, in the glossary and against a definition", () => {
  let data = withMap();
  const review = " [REVIEW: usual value]";
  [data] = add(data, "strategies", { name: claim("Transition warning"), kind: "antecedent", functions: ["escape"], parameters: [param("Warning", "interval", "3 to 5" + review, "min")] });
  [data] = add(data, "strategies", { name: claim("Functional communication training"), kind: "teaching", functions: [], parameters: [param("Wait", "prompt-delay", "5" + review, "s")] });
  [data] = add(data, "glossary", { strategyId: "stg-1", definition: claim("A warning signals a change before it comes."), implementation: claim("The RBT warns Tomás 3 to 5 minutes before the tablet ends." + review) });
  [data] = add(data, "glossary", { strategyId: "stg-2", definition: claim("Teaching a request that gets the same outcome."), implementation: claim("The RBT waits 5 seconds for a request." + review) });
  assert.deepEqual(checksOf(data).filter((finding) => finding.kind === "glossary-number"), [], "3 to 5 min and 5 s are the strategies' own numbers");
  assert.equal(parameterSeconds({ value: { value: "5" + review, refs: [], origin: "her", check: null }, unit: "s" }), 5, "the latency and offset checks read it too");
  assert.equal(parameterSeconds({ value: { value: "[MISSING: the wait]", refs: [], origin: "her", check: null }, unit: "s" }), null, "a missing value is still no number");
});

test("checks: the glossary covers every strategy by the same name, with its numbers, no Implementation: label, and varied openings", () => {
  let data = withMap();
  [data] = add(data, "strategies", { name: claim("Effective instruction delivery"), kind: "antecedent", functions: ["escape"], parameters: [param("Wait", "prompt-delay", "5", "s")] });
  [data] = add(data, "strategies", { name: claim("Visual timer"), kind: "antecedent", functions: ["escape"] });
  [data] = add(data, "glossary", { strategyId: "stg-1", definition: claim("Giving one clear instruction before waiting for a response."), implementation: claim("With Tomás, the RBT will wait 3 seconds before a gestural prompt.") });
  let found = checksOf(data);
  assert.deepEqual(
    found.filter((finding) => finding.view === "glossary").map((finding) => [finding.kind, "itemName" in finding ? finding.itemName : ""]),
    [
      ["writing", "Effective instruction delivery"], // item 179: RBT is never written in full in the glossary
      ["glossary-missing", "Visual timer"],
      ["glossary-number", "Effective instruction delivery"],
    ],
  );
  // PR 3: each end of a range parameter is one ("1 to 2" min), with the unit written in the value or not; "calls 911" has no unit, so the check never reads it.
  [data] = add(data, "strategies", { name: claim("Scheduled breaks"), kind: "antecedent", functions: ["escape"], parameters: [param("Break length", "duration", "1 to 2", "min")] });
  [data] = add(data, "glossary", { strategyId: "stg-3", definition: claim("Giving short breaks on a schedule."), implementation: claim("During homework, Tomás gets a break of 2 minutes; if he cannot be kept safe, the adult calls 911.") });
  found = checksOf(data);
  assert.deepEqual(
    found.filter((finding) => finding.kind === "glossary-number").map((finding) => (finding.kind === "glossary-number" ? [finding.itemName, finding.number] : [])),
    [["Effective instruction delivery", "3 s"]],
  );
  assert.deepEqual(parameterNumbers("1 to 2"), [1, 2]);
  assert.deepEqual(parameterNumbers("1 to 2 min", "min"), [1, 2]);
  assert.deepEqual(parameterNumbers("5 seconds", "s"), [5]);
  assert.deepEqual(parameterNumbers("5 or more", "s"), [5]);
  assert.deepEqual(parameterNumbers("at least 3", "min"), [3]);
  assert.deepEqual(parameterNumbers("1 to 2 min", "s"), [], "another unit than the parameter's is not read");
  assert.deepEqual(parameterNumbers("about 2"), []);
  // The entry with the strategy's own number passes; then the strategy changes and the entry is out of date.
  let saved = saveMapItem(data, "glossary", "items", "glo-1", { implementation: claim("With Tomás, the RBT will wait 5 seconds before a gestural prompt.") }, null, T2);
  assert.ok(saved && saved !== "item-not-found");
  data = saved.data;
  assert.equal(kinds(checksOf(data)).includes("glossary-number"), false);
  assert.equal(kinds(checksOf(data)).includes("glossary-stale"), false);
  saved = saveMapItem(data, "strategies", "items", "stg-1", { parameters: [param("Wait", "prompt-delay", "6", "s")] }, null, T2);
  assert.ok(saved && saved !== "item-not-found");
  data = saved.data;
  found = checksOf(data);
  assert.ok(kinds(found).includes("glossary-stale"));
  // An "Implementation:" label.
  saved = saveMapItem(data, "glossary", "items", "glo-1", { implementation: claim("Implementation: the RBT waits 6 seconds.") }, null, T2);
  assert.ok(saved && saved !== "item-not-found");
  assert.ok(kinds(checksOf(saved.data)).includes("implementation-label"));
  // Five entries opening alike: fewer than three openings.
  let many = withMap();
  for (let index = 1; index <= 5; index++) {
    [many] = add(many, "strategies", { name: claim(`Strategy ${index}`) });
    [many] = add(many, "glossary", { strategyId: `stg-${index}`, definition: claim("A procedure."), implementation: claim("With Tomás, the RBT will use it.") });
  }
  assert.ok(kinds(checksOf(many)).includes("few-openings"));
});

test("checks: task analyses of 4 to 6 steps, baselines in multiples of 10", () => {
  let data = withMap();
  [data] = add(data, "programs", { kind: "skill", title: claim("Washing hands"), measure: "task-analysis-steps", procedure: ["Turn on the water.", "Wet hands.", "Soap.", "Rub.", "Rinse.", "Dry.", "Throw the towel away.", "Turn off the water."].map((step) => claim(step)) });
  [data] = add(data, "programs", { kind: "skill", title: claim("Saying his address"), baseline: { sessions: [], caregiverReport: claim("Mother says he knows part of it."), caregiverPercent: claim("15"), override: null } });
  [data] = add(data, "programs", { kind: "skill", title: claim("Tacting colors"), measure: "task-analysis-steps", procedure: ["One.", "Two.", "Three.", "Four."].map((step) => claim(step)) });
  assert.deepEqual(
    checksOf(data).filter((finding) => finding.view === "programs" && finding.kind !== "aversive").map((finding) => finding.kind),
    ["task-analysis-steps", "baseline-not-ten"],
  );
});

test("views: every plan item is in a view, so the views' counts, Accept what is left and the sidebar agree (review of PR 1, finding 8)", () => {
  let data = withProposals();
  [data] = add(data, "strategies", { name: claim("Discrete trial teaching"), kind: "teaching" });
  [data] = add(data, "strategies", { name: claim("Reprimand-free redirection"), kind: "consequence" });
  [data] = add(data, "programs", { kind: "skill", title: claim("Tacting") });
  [data] = add(data, "glossary", { strategyId: "stg-4", definition: claim("A teaching format.") });
  [data] = add(data, "caregiverGoals", { kind: "extra", title: claim("A safety plan") });
  [data] = add(data, "interventions", { function: "escape", kind: "positive", text: claim("Praise.") });
  // An antecedent strategy with no block (as an AI answer might write it).
  const map = data.caseMap!;
  const strategies = map.parts.strategies;
  const last = strategies.versions.at(-1)!;
  data = { ...data, caseMap: { ...map, parts: { ...map.parts, strategies: { ...strategies, versions: [...strategies.versions.slice(0, -1), { ...last, content: { items: [...last.content.items, { id: "stg-9", name: { value: "Orphan", refs: [], origin: "proposed", check: null }, kind: "antecedent", functions: [], decision: "proposed", decidedAt: null, by: "ai" }] } }] } } } };
  const plan = planView(data);
  const seen = new Set(DECIDING_VIEWS.flatMap((view) => viewItems(plan, view).map((entry) => `${entry.part}/${entry.item.id}`)));
  const all = (["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const).flatMap((part) => plan.parts[part].items.map((item) => `${part}/${item.id}`));
  assert.equal(all.length, planSummaryOf(data).total);
  assert.deepEqual(all.filter((id) => !seen.has(id)), []);
});

/* Copy for ABA Matrix (D22, D23) */

function planForCopy(): CaseData {
  let data = withProposals();
  // Accepted by hand: a replacement, a skill with sessions, a management entry, glossary entries, a goal.
  [data] = add(data, "programs", {
    kind: "replacement",
    title: claim("Requesting a break"),
    function: "escape",
    outcome: "break",
    definition: claim("When presented with a task, Tomás requests a break by saying \"break\"."),
    procedure: [claim("Place the break card within reach."), claim("Wait 5 s for an independent request."), claim("Record each opportunity.")],
    baseline: { sessions: [1, 0, 2].map((correct) => ({ date: null, correct: claim(String(correct)), opportunities: claim("10") })), caregiverReport: null, caregiverPercent: null, override: null },
  });
  [data] = add(data, "programs", { kind: "skill", title: claim("Crossing the street with an adult"), mastery: { category: "street-crossing", override: null }, baseline: { sessions: [], caregiverReport: claim("Mother reports he stops at the curb some days."), caregiverPercent: claim("20"), override: null } });
  [data] = add(data, "interventions", { function: "escape", kind: "positive", behaviorIds: [], groupId: null, text: claim("When Tomás asks for a break, the RBT honors it at once."), strategyIds: [], safetyFirst: false });
  [data] = add(data, "interventions", { function: "escape", kind: "maladaptive", behaviorIds: ["beh-2"], groupId: null, text: claim("The RBT moves materials out of reach and redirects Tomás to ask for a break."), strategyIds: ["stg-1"], safetyFirst: true });
  [data] = add(data, "strategies", { name: claim("Visual schedule"), kind: "antecedent", functions: ["escape"] });
  [data] = add(data, "glossary", { strategyId: "stg-4", definition: claim("A sequence of pictures of the day's activities."), implementation: claim("For Tomás, the RBT will show three pictures.") });
  // An entry for a proposal not accepted yet: not copied.
  [data] = add(data, "glossary", { strategyId: "stg-1", definition: claim("A statement of what comes first."), implementation: claim("During homework, the RBT will show a card.") });
  [data] = add(data, "caregiverGoals", { kind: "interventions", title: claim("Caregivers will implement the interventions"), procedure: claim("The BCBA will model each strategy."), baselinePercent: claim("0") });
  return data;
}

const viewOf = (data: CaseData): { plan: PlanView; map: ReturnType<typeof planMapInputOf> } => ({ plan: planView(data), map: planMapInputOf(caseMapView(data)) });

/** The plan's own groups (11 and on); the behaviors' blocks of section 10 come first (T7, T5; tests/weekly-baseline.test.ts). */
const planGroups = (groups: ReturnType<typeof planCopy>) => groups.filter((group) => group.section >= 11);

test("copy: only accepted items, field by field, in ABA Matrix's order, plain text", () => {
  const all = planCopy({ ...viewOf(planForCopy()), hbiIntro: null });
  // Each behavior of the map: its section 10 block, before the plan's sections (table 8 is ABA Matrix's, T5).
  assert.deepEqual([...new Set(all.filter((group) => group.section < 11).map((group) => group.section))], [10]);
  assert.equal(all.findIndex((group) => group.section >= 11), all.filter((group) => group.section === 10).length);
  const groups = planGroups(all);
  assert.deepEqual(groups.map((group) => [group.section, group.label]), [
    [11, "Requesting a break"],
    [12, "Crossing the street with an adult"],
    [14, "Introduction"],
    [14, "Escape"],
    [15, "Glossary"],
    [16, "Caregivers will implement the interventions"],
  ]);
  const replacement = groups[0];
  assert.deepEqual(replacement.fields.map((field) => field.label), ["Name", "Definition", "Procedure", "Baseline", "STO#1", "Period"]);
  // STO#1 (item 178): the baseline plus 10, proposed by the app until she accepts it; the period is hers only.
  assert.equal(replacement.fields[4].text, "20 [CHECK: proposed by the app; accept or correct it]");
  assert.equal(replacement.fields[5].text, "[MISSING: period to reach the objective]");
  assert.equal(replacement.fields[2].text, "1. Place the break card within reach.\n2. Wait 5 s for an independent request.\n3. Record each opportunity.");
  assert.equal(replacement.fields[3].text, "A baseline of 10%.");
  assert.deepEqual(replacement.values, [
    { label: "Measure", value: "Percentage of opportunities" },
    { label: "Mastery criterion", value: "90%" },
  ]);
  assert.equal(groups[1].fields[3].text, "A baseline of 20%, per the caregiver's report. [CHECK: not measured in session]");
  assert.equal(groups[1].fields[3].markers, 1);
  assert.deepEqual(groups[1].values[1], { label: "Mastery criterion", value: "100%" });
  // The intro: our draft, marked to confirm, until she confirms hers.
  assert.equal(groups[2].fields[0].text, `${HBI_INTRO_DRAFT} [CHECK: confirm the intro]`);
  assert.equal(planGroups(planCopy({ ...viewOf(planForCopy()), hbiIntro: "Her own intro." }))[2].fields[0].text, "Her own intro.");
  const escape = groups[3];
  assert.deepEqual(
    escape.fields.map((field) => [field.label, field.text]),
    [
      ["Behaviors", "Non-compliant behavior, Physical aggression, Elopement"],
      ["Preventive Strategies", "Visual schedule"],
      ["Replacement Skills", "Requesting a break"],
      ["Management Strategies", "Positive:\nWhen Tomás asks for a break, the RBT honors it at once.\n\nMaladaptive:\nPhysical aggression: The RBT moves materials out of reach and redirects Tomás to ask for a break."],
    ],
  );
  assert.ok(escape.whole?.startsWith("Behaviors:\nNon-compliant behavior, Physical aggression, Elopement\n\nPreventive Strategies:\nVisual schedule"));
  // The glossary: only the entry whose strategy is accepted; the proposal's entry waits.
  assert.equal(groups[4].fields[0].text, "Visual schedule: A sequence of pictures of the day's activities. For Tomás, the RBT will show three pictures.");
  // A caregiver goal's STO#1 (item 178): its baseline of 0 plus 10, proposed until she accepts it.
  assert.deepEqual(groups[5].fields.map((field) => field.text), [
    "Caregivers will implement the interventions",
    "The BCBA will model each strategy.",
    "A baseline of 0%.",
    "10 [CHECK: proposed by the app; accept or correct it]",
    "[MISSING: period to reach the objective]",
  ]);
  for (const group of groups) for (const field of group.fields) assert.doesNotMatch(field.text, /\*\*|^#|<[a-z]/mu, "plain text: no markdown or HTML");
  // Accepting the proposals brings their names in, alphabetically.
  const accepted = decidePlanItems(planForCopy(), ["stg-1", "stg-2", "stg-3"].map((itemId) => ({ part: "strategies" as const, itemId, decision: "accepted" as const })), {}, T2, true);
  assert.ok(accepted && accepted !== "item-not-found");
  const after = planCopy({ ...viewOf(accepted.data), hbiIntro: null });
  assert.equal(after.find((group) => group.label === "Escape")!.fields[1].text, "First/Then\nVisual timer\nScheduled breaks\nVisual schedule");
  assert.match(after.find((group) => group.section === 15)!.fields[0].text, /^First\/Then: .*\n\nVisual schedule: /su);
  assert.equal(acceptedPlan(accepted.data && planView(accepted.data)).strategies.length, 4);
});

test("copy: a baseline that cannot be read is [MISSING], never a guess", () => {
  let data = withMap();
  [data] = add(data, "programs", { kind: "skill", title: claim("Tacting"), baseline: { sessions: [{ date: null, correct: claim("3 or 4"), opportunities: claim("10") }], caregiverReport: null, caregiverPercent: claim("40"), override: null } });
  assert.equal(baselineSentence(planView(data).parts.programs.items[0]), "[MISSING: baseline; a session's counts are not plain numbers]");
});

test("copy: a copied mark holds while the field's text is the same, and goes when it changes (D23)", () => {
  let data = planForCopy();
  const field = planGroups(planCopy({ ...viewOf(data), hbiIntro: null }))[0].fields[1];
  data = markPlanCopied(data, [{ id: field.id, fingerprint: fingerprint(field.text) }], T2);
  const marked = planView(data);
  assert.equal(isCopied(marked, field), true);
  assert.equal(marked.copied[field.id].copiedAt, T2);
  assert.equal(marked.copied[field.id].versions.programs, data.caseMap!.parts.programs.currentVersion);
  assert.ok(readableCaseFileText(data), "the marks read back whole");
  const edited = saveMapItem(data, "programs", "items", "prg-1", { definition: claim("When presented with a task, Tomás asks for a break.") }, null, T2);
  assert.ok(edited && edited !== "item-not-found");
  const now = planGroups(planCopy({ ...viewOf(edited.data), hbiIntro: null }))[0].fields[1];
  assert.equal(isCopied(planView(edited.data), now), false);
});

/* The HBI intro (D16) */

test("the HBI intro: our draft until she confirms it once; kept in the plan's standing instructions", () => {
  const empty = readInstructionsFile(null);
  assert.ok(empty.ok);
  assert.deepEqual(planInstructionsOf(empty.file), { text: "", hbiIntro: null });
  const confirmed = confirmHbiIntro(empty.file, "  Her intro, in two sentences. The second one.  ", new Date(T1));
  assert.deepEqual(planInstructionsOf(confirmed), { text: "", hbiIntro: { text: "Her intro, in two sentences. The second one.", confirmedAt: T1 } });
  assert.throws(() => confirmHbiIntro(empty.file, "   ", new Date(T1)), /Refused/);
  // Replaced later, the one she confirmed before is kept in its history (review of PR 1, finding 9).
  const again = confirmHbiIntro(confirmed, "Her second intro.", new Date(T2));
  assert.deepEqual(planInstructionsOf(again).hbiIntro, { text: "Her second intro.", confirmedAt: T2 });
  assert.deepEqual((again.sections.plan as unknown as { hbiIntroHistory: unknown[] }).hbiIntroHistory, [{ text: "Her intro, in two sentences. The second one.", confirmedAt: T1 }]);
  assert.ok(readInstructionsFile(JSON.stringify(again)).ok, "it reads back whole");
  // A section's instructions are untouched, and an unknown key a newer app writes in the plan's entry is kept.
  assert.deepEqual(Object.keys(confirmed.sections), ["plan"]);
});

/* Through the service, as the interface reaches it */

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

async function serviceSetup() {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-plan-test-"));
  folders.push(folder);
  let ids = 0;
  const cases = new CaseLibrary({ location: async () => ({ folder, isDefault: false }), newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, log: () => undefined });
  const created = await cases.create({ label: "Invented plan case", clientAge: { years: 6, months: 4 } });
  assert.ok(created.outcome === "created");
  const clipboard: string[] = [];
  let intro: { text: string; confirmedAt: string } | null = null;
  const service = new CaseMapService({
    cases,
    instructions: { plan: async () => ({ text: "", hbiIntro: intro }), saveHbiIntro: async (text) => ((intro = { text, confirmedAt: T1 }), true) },
    writeClipboard: (text) => void clipboard.push(text),
  });
  return { cases, service, clipboard, caseId: created.case.id, caseFile: path.join(folder, "Invented plan case", CASE_FILE_NAME) };
}

const json = (value: unknown) => JSON.stringify(value);

test("plan service: add by hand, decide, copy a field and the whole block; the sidebar's count follows", async () => {
  const { service, cases, clipboard, caseId, caseFile } = await serviceSetup();
  const behavior = await service.addItem(caseId, "behaviors", "items", json({ name: claim("Non-compliant behavior"), function: fn(["escape"]) }), null);
  assert.ok(behavior.outcome === "saved");
  const strategy = await service.addItem(caseId, "strategies", "items", json({ name: claim("Visual schedule"), kind: "antecedent", functions: ["escape"] }), null);
  assert.ok(strategy.outcome === "saved" && strategy.itemId === "stg-1");
  assert.deepEqual(decisions(strategy.planSummary), { decided: 1, total: 1 });
  // Item 157: a [REVIEW] mark on a value stays in the plan and never reaches the clipboard.
  const typed = await service.saveItem(caseId, "strategies", "items", "stg-1", json({ name: claim("Visual schedule board [REVIEW: proposed from the escape pattern]") }), strategy.version);
  assert.ok(typed.outcome === "saved");
  assert.equal(typed.version, strategy.version, "her editing pass");
  const read = await service.getPlan(caseId);
  assert.ok(read.outcome === "read");
  assert.equal(read.plan.parts.strategies.items[0].name?.value, "Visual schedule board [REVIEW: proposed from the escape pattern]");
  assert.deepEqual(read.instructions, { text: "", hbiIntro: null });
  const rejected = await service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "rejected" }], { strategies: typed.version }, false);
  assert.ok(rejected.outcome === "saved");
  assert.deepEqual(decisions(rejected.planSummary), { decided: 1, total: 1 });
  const recovered = await service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "accepted" }], rejected.versions ?? {}, false);
  assert.ok(recovered.outcome === "saved");

  const copied = await service.copyPlanFields(caseId, ["hbi:escape:preventive"]);
  assert.ok(copied.outcome === "copied" && copied.result?.outcome === "saved");
  assert.deepEqual(clipboard, ["Visual schedule board"]);
  assert.equal(copied.reviews, 1, "the copy counts the [REVIEW] mark it left out");
  assert.ok(copied.result.plan.copied["hbi:escape:preventive"]);
  const block = ["hbi:escape:behaviors", "hbi:escape:preventive", "hbi:escape:replacement", "hbi:escape:management"];
  // Item 178: the block still has [MISSING]: nothing copied until she confirms what the main process names.
  const asked = await service.copyPlanFields(caseId, block);
  assert.ok(asked.outcome === "missing");
  assert.deepEqual(asked.missing, ["replacement skills", "management strategies"]);
  assert.equal(clipboard.length, 1);
  const whole = await service.copyPlanFields(caseId, block, asked.missing);
  assert.ok(whole.outcome === "copied");
  assert.match(clipboard[1], /^Behaviors:\nNon-compliant behavior\n\nPreventive Strategies:\nVisual schedule board\n\nReplacement Skills:\n\[MISSING: replacement skills\]/u);
  assert.equal(whole.markers, 2);
  assert.doesNotMatch(clipboard[1], /REVIEW/u);
  assert.equal(whole.reviews, 1);
  assert.deepEqual(await service.copyPlanFields(caseId, ["hbi:tangibles:behaviors"]), { outcome: "field-not-found" });

  const intro = await service.confirmHbiIntro("Her intro.");
  assert.deepEqual(intro, { outcome: "saved", instructions: { text: "", hbiIntro: { text: "Her intro.", confirmedAt: T1 } } });
  await service.copyPlanFields(caseId, ["hbi-intro"]);
  assert.equal(clipboard.at(-1), "Her intro.");

  const opened = await cases.open(caseId);
  assert.ok(opened.outcome === "opened");
  assert.deepEqual(decisions(opened.case.plan), { decided: 1, total: 1 });
  // Item 178: the whole escape block and the intro are copied; the behavior's block is not yet, so Revisión y copia is not done.
  assert.deepEqual(opened.case.plan.fields, { copied: 5, total: 13 });
  // Another intro confirmed: the intro field is not copied as it is now, in the sidebar's count as in Revisión y copia's (review of item 178).
  assert.equal((await service.confirmHbiIntro("Her new intro.")).outcome, "saved");
  const reopened = await cases.open(caseId);
  assert.ok(reopened.outcome === "opened");
  assert.deepEqual(reopened.case.plan.fields, { copied: 4, total: 13 });
  rememberHbiIntro(null);
  assert.equal(JSON.parse(readFileSync(caseFile, "utf8")).schemaVersion, CASE_SCHEMA_VERSION);
});

test("plan service: what she typed in a plan item is kept when the disk refuses it, listed for its form, and saved by Try again (review of PR 1, finding 7)", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-plan-test-"));
  folders.push(folder);
  let refuse = false;
  let ids = 0;
  const cases = new CaseLibrary({
    location: async () => ({ folder, isDefault: false }),
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    log: () => undefined,
    writeFile: async (file: string, text: string) => {
      if (refuse) throw new Error("EACCES: the disk refused (test)");
      await writeFileDurably(file, text);
    },
  });
  const created = await cases.create({ label: "Invented plan case" });
  assert.ok(created.outcome === "created");
  const caseId = created.case.id;
  const service = new CaseMapService({ cases });
  const failedSaves = new FailedSaves({ run: runSaves(cases, () => ({}) as never, () => service), labelOf: () => "Invented plan case" });
  const added = await service.addItem(caseId, "strategies", "items", json({ name: claim("Visual schedule") }), null);
  assert.ok(added.outcome === "saved");
  refuse = true;
  const typed = json({ name: claim("Visual schedule board") });
  const failed = await failedSaves.save(caseId, { kind: "map-item", part: "strategies", collection: "items", itemId: "stg-1", text: typed, editing: added.version });
  assert.equal(failed.outcome, "not-saved");
  // Listed with what she typed, under the plan item's key: the card opens its form with it.
  const kept = failedSaves.list();
  assert.equal(kept.length, 1);
  assert.equal(kept[0].mapItem, "strategies/items/stg-1");
  assert.equal(kept[0].text, typed);
  refuse = false;
  const retried = await failedSaves.retry(kept[0].id);
  assert.equal(retried.outcome, "saved");
  assert.deepEqual(failedSaves.list(), []);
  const read = await service.getPlan(caseId);
  assert.ok(read.outcome === "read");
  assert.equal(read.plan.parts.strategies.items[0].name?.value, "Visual schedule board");
  assert.equal(read.plan.parts.strategies.items[0].decision, "accepted");
});

test("plan service: hostile input is refused before anything is written; the map's approval is not the plan's", async () => {
  const { service, caseId, caseFile } = await serviceSetup();
  const before = readFileSync(caseFile, "utf8");
  await assert.rejects(service.decide(caseId, [{ part: "planInputs", itemId: "plan", decision: "accepted" }], {}, false), /Refused/);
  await assert.rejects(service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "maybe" }], {}, false), /Refused/);
  await assert.rejects(service.decide(caseId, [], {}, false), /Refused/);
  await assert.rejects(service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "accepted" }], { strategies: 0 }, false), /Refused/);
  await assert.rejects(service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "accepted" }], {}, "yes"), /Refused/);
  await assert.rejects(service.copyPlanFields(caseId, ["../x"]), /Refused/);
  await assert.rejects(service.copyPlanFields(caseId, []), /Refused/);
  await assert.rejects(service.addItem(caseId, "strategies", "items", json({ decision: "accepted" }), null), /Refused/, "a decision is never typed in");
  await assert.rejects(service.addItem(caseId, "strategies", "items", json({ by: "ai" }), null), /Refused/);
  await assert.rejects(service.approve(caseId, "strategies", 1), /Refused: not a part/);
  await assert.rejects(service.setCurrent(caseId, "programs", 1), /Refused: not a part/);
  await assert.rejects(service.confirmHbiIntro(""), /Refused/);
  assert.equal(readFileSync(caseFile, "utf8"), before);
  assert.deepEqual(await service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "accepted" }], {}, false), { outcome: "item-not-found" });
});

test("plan service: a case from a newer app is never written to, through any plan call", async () => {
  const { service, caseId, caseFile, clipboard } = await serviceSetup();
  writeFileSync(caseFile, JSON.stringify({ ...JSON.parse(readFileSync(caseFile, "utf8")), schemaVersion: CASE_SCHEMA_VERSION + 1 }, null, 2));
  const before = readFileSync(caseFile, "utf8");
  assert.deepEqual(await service.getPlan(caseId), { outcome: "case-unavailable" });
  for (const call of [
    () => service.addItem(caseId, "strategies", "items", json({}), null),
    () => service.saveItem(caseId, "planInputs", "items", "plan", json({ weeklyHours: claim("20") }), null),
    () => service.decide(caseId, [{ part: "strategies", itemId: "stg-1", decision: "accepted" }], {}, false),
    () => service.copyPlanFields(caseId, ["glossary"]),
  ]) {
    assert.deepEqual(await call(), { outcome: "case-unavailable" });
  }
  assert.equal(readFileSync(caseFile, "utf8"), before);
  assert.deepEqual(clipboard, []);
});

/* The weekly baseline and STO#1 (T7) */

test("weekly baselines: one item per behavior, hers when typed; the step on the plan's inputs; never in what a section is sent", async () => {
  const behaviorId = caseMapView(withMap()).parts.behaviors.items[0].id;
  const [first, goalId] = add(withMap(), "behaviorGoals", { behaviorId, weekly: claim("40"), point1: null, point2: null, point3: null, sto1: null, period: claim("3 months") });
  let data = first;
  const goal = planView(data).parts.behaviorGoals.items[0];
  assert.equal(goal.id, goalId);
  assert.ok(goalId.startsWith("bgl-"));
  assert.equal(goal.weekly?.value, "40");
  assert.equal(goal.weekly?.origin, "her");
  // Not decided item by item: the sidebar's count is the plan's other items.
  assert.equal(planSummaryOf(data).total, 0);
  const saved = saveMapItem(data, "behaviorGoals", "items", goalId, { behaviorId, weekly: null, point1: claim("20"), point2: null, point3: null, sto1: null, period: claim("3 months") }, null, T2);
  assert.ok(saved && saved !== "item-not-found");
  assert.equal(planView(saved.data).parts.behaviorGoals.items[0].weekly, null, "clearing brings the proposal back");
  const [withInputs, inputsId] = add(saved.data, "planInputs", { weeklyHours: claim("25"), targetOverride: null, stoStep: claim("10") });
  data = withInputs;
  assert.equal(inputsId, "plan");
  assert.equal(planView(data).parts.planInputs.items[0].stoStep?.value, "10");
  // The BCBA's hours alone, as the count's form sends them, keep the step.
  const hours = saveMapItem(data, "planInputs", "items", "plan", { weeklyHours: claim("30"), targetOverride: null }, null, T2);
  assert.ok(hours && hours !== "item-not-found");
  assert.equal(planView(hours.data).parts.planInputs.items[0].stoStep?.value, "10");
  const { planBlockInput } = await import("../src/main/case-map.ts");
  assert.doesNotMatch(JSON.stringify(planBlockInput(hours.data)), /bgl-|3 months|stoStep/u, "nothing of it reaches a section request");
  assert.ok(readableCaseFileText(hours.data), "reads back whole");
});

test("STO#1 and period of programs and caregiver goals (item 178): one item per program or goal, hers when typed, copied as hers, never sent", async () => {
  const data = planForCopy();
  const [first, goalId] = add(data, "programGoals", { itemId: "prg-1", sto1: claim("25"), period: claim("6 months") });
  const goal = planView(first).parts.programGoals.items[0];
  assert.ok(goalId.startsWith("pgl-"));
  assert.equal(goal.itemId, "prg-1");
  assert.equal(goal.sto1?.origin, "her");
  // Not decided item by item: it does not count among the plan's decisions, and typing it never accepts the program.
  assert.equal(planSummaryOf(first).total, planSummaryOf(data).total);
  assert.deepEqual(planView(first).parts.programs.items.map((item) => item.decision), planView(data).parts.programs.items.map((item) => item.decision));
  const copied = (from: CaseData) => planGroups(planCopy({ ...viewOf(from), hbiIntro: null })).find((group) => group.id === "prg-1")!.fields;
  assert.deepEqual(copied(first).slice(4).map((field) => [field.label, field.text]), [["STO#1", "25"], ["Period", "6 months"]]);
  // Clearing STO#1 brings the proposal back; the period stays hers.
  const cleared = saveMapItem(first, "programGoals", "items", goalId, { itemId: "prg-1", sto1: null, period: claim("6 months") }, null, T2);
  assert.ok(cleared && cleared !== "item-not-found");
  assert.equal(planView(cleared.data).parts.programGoals.items[0].sto1, null);
  assert.equal(copied(cleared.data)[4].text, "20 [CHECK: proposed by the app; accept or correct it]");
  assert.ok(readableCaseFileText(cleared.data), "reads back whole");
  // Never in what a section, the plan's AI review or a plan proposal is sent.
  const { planBlockInput } = await import("../src/main/case-map.ts");
  const { doNotProposeOf, reviewInputOf } = await import("../src/main/plan-draft.ts");
  for (const sent of [planBlockInput(first), reviewInputOf(first), doNotProposeOf(planView(first))]) assert.doesNotMatch(JSON.stringify(sent) ?? "", /pgl-|6 months|programGoals/u);
});

test("STO#1 and period (item 178): counted in the shared copied-field progress, and a missing period goes through the [MISSING] guard", async () => {
  const { copyFieldsProgress } = await import("../src/shared/plan-copy.ts");
  const { missingToConfirm } = await import("../src/shared/copy-text.ts");
  const data = planForCopy();
  const map = caseMapView(data);
  const ids = (from: CaseData) => planCopy({ ...viewOf(from), hbiIntro: null }).flatMap((group) => group.fields.map((field) => field.id));
  // Two fields more per accepted program and caregiver goal (prg-1, prg-2, cgg-1): all in the total.
  for (const id of ["prg-1", "prg-2", "cgg-1"]) for (const end of [":sto1", ":period"]) assert.ok(ids(data).includes(id + end), id + end);
  assert.equal(copyFieldsProgress(planView(data), map, null).total, ids(data).length);
  // A period not given yet is a [MISSING] the copy asks about; with the BCBA's period it copies as it is.
  const period = (from: CaseData) => planCopy({ ...viewOf(from), hbiIntro: null }).flatMap((group) => group.fields).find((field) => field.id === "prg-1:period")!.text;
  assert.deepEqual(missingToConfirm(period(data), null), ["period to reach the objective"]);
  const [typed] = add(data, "programGoals", { itemId: "prg-1", sto1: null, period: claim("6 months") });
  assert.equal(missingToConfirm(period(typed), null), null);
  // Copied, it counts as copied.
  const field = planCopy({ ...viewOf(typed), hbiIntro: null }).flatMap((group) => group.fields).find((item) => item.id === "prg-1:period")!;
  const marked = markPlanCopied(typed, [{ id: field.id, fingerprint: fingerprint(field.text) }], T2);
  assert.equal(copyFieldsProgress(planView(marked), caseMapView(marked), null).copied, copyFieldsProgress(planView(typed), caseMapView(typed), null).copied + 1);
});

test("STO#1 and period (item 178): a full part makes room by dropping entries of programs and goals no longer in the plan or rejected", () => {
  let data = planForCopy();
  // 90 entries of programs that were removed since (invented ids), and one of a live program.
  for (let index = 0; index < 89; index++) [data] = add(data, "programGoals", { itemId: `prg-${200 + index}`, sto1: claim("30"), period: null });
  [data] = add(data, "programGoals", { itemId: "prg-1", sto1: claim("25"), period: claim("6 months") });
  assert.equal(planView(data).parts.programGoals.items.length, 90);
  // A new entry for a live goal fits: the orphans go, the live program's entry stays.
  const [after, newId] = add(data, "programGoals", { itemId: "cgg-1", sto1: claim("15"), period: null });
  const items = planView(after).parts.programGoals.items;
  assert.deepEqual(items.map((item) => item.itemId), ["prg-1", "cgg-1"]);
  assert.equal(items[1].id, newId);
  assert.equal(items[0].sto1?.value, "25");
});

test("weekly baselines: goals of behaviors that left the map leave room for new ones, up to 90 (review of T7, S4)", () => {
  let data = withMap();
  for (let index = 0; index < 31; index++) [data] = add(data, "behaviorGoals", { behaviorId: `beh-${100 + index}`, weekly: claim("10"), point1: null, point2: null, point3: null, sto1: null, period: null });
  assert.equal(planView(data).parts.behaviorGoals.items.length, 31);
});

test("task 8, step 2: a copied procedure is numbered once, names its items instead of their ids, and the clipboard gets no [CHECK]", async () => {
  let data = planForCopy();
  [data] = add(data, "programs", { kind: "skill", title: claim("Taking turns"), procedure: [claim("1. Show the turn card (stg-4)."), claim("2. 2. Wait 5 s (stg-1, hbi-9).")] });
  const group = planGroups(planCopy({ ...viewOf(data), hbiIntro: null })).find((item) => item.label === "Taking turns");
  assert.ok(group);
  const procedure = group.fields.find((item) => item.label === "Procedure")?.text ?? "";
  assert.doesNotMatch(procedure, /\b\d+\. \d+\./u);
  assert.doesNotMatch(procedure, /\b(?:stg|prg|hbi)-\d+/u);
  assert.match(procedure, /^1\. Show the turn card \(Visual schedule\)\.\n2\. Wait 5 s \(/u);
  // A [CHECK] the field holds stays on screen (the field's text) and its count.
  const baseline = planGroups(planCopy({ ...viewOf(data), hbiIntro: null })).find((item) => item.label === "Crossing the street with an adult")?.fields.find((item) => item.label === "Baseline");
  assert.match(baseline?.text ?? "", /\[CHECK: not measured in session\]/u);
  assert.equal(baseline?.markers, 1);
});
