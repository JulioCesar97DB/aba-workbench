import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { CaseData } from "../src/main/case-file.ts";
import { CaseMapService } from "../src/main/case-map-service.ts";
import { saveOwnText } from "../src/main/case-sections.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import { caseFacts, matrixOrder } from "../src/shared/matrix-order.ts";
import { behaviorCopy } from "../src/shared/plan-copy.ts";
import { assessmentParts, assessmentsCopy, medicationCopy, reportCopyGroups } from "../src/shared/report-copy.ts";
import { withoutCopyNotes } from "../src/shared/copy-text.ts";
import { fingerprint } from "../src/shared/plan.ts";

/* The report's parts copied one by one (item 178): src/shared/report-copy.ts, and the notes of the tables the BCBA fills in. Invented data only. */

const claim = (value: string, check: string | null = null) => ({ value, refs: [], origin: "her", check });
const behaviors = [
  { id: "beh-1", name: claim("Physical aggression") },
  { id: "beh-2", name: claim("Elopement") },
];

const session = (n: number) => `During the ${["first", "second", "third"][n - 1]} session, held at the family's home with the child and the mother, the BCBA used ABC narrative recording. The information gathered informs the functional behavior assessment and treatment planning.`;
const SECTION_13 = [
  session(1),
  session(2),
  session(3),
  "Physical aggression: During direct observation, when the RBT presented a worksheet, Leo hit the table; the RBT removed the worksheet.",
  "Elopement: During the parent interview, the caregiver reported that Leo ran to the gate when told to leave the park; the mother chased him.",
  "When asked to complete a non-preferred task, Leo engages in physical aggression, in order to escape the task.",
  "When told an activity is ending, Leo engages in elopement, in order to escape the transition and to gain attention. [CHECK: confirm the secondary function]",
  "The mother completed the BASC-3 PRQ (Preschool form). Attachment T = 52, Average.",
].join("\n\n");

test("section 13: the text splits into observation notes, each behavior's ABC data and hypothesis, and the BASC-3 PRQ", () => {
  const parts = assessmentParts(SECTION_13, behaviors)!;
  assert.deepEqual(
    parts.map((part) => [part.kind, part.behaviorId]),
    [
      ["session", null],
      ["session", null],
      ["session", null],
      ["abc", "beh-1"],
      ["abc", "beh-2"],
      ["hypothesis", "beh-1"],
      ["hypothesis", "beh-2"],
      ["prq", null],
    ],
  );
  const groups = assessmentsCopy(SECTION_13, behaviors, new Map());
  assert.deepEqual(
    groups.map((group) => [group.id, group.section, group.label, group.fields.map((field) => field.label)]),
    [
      ["s13:sessions", 13, "Observation notes", ["Session 1 · Notes", "Session 2 · Notes", "Session 3 · Notes"]],
      ["s13:behavior:beh-1", 13, "Physical aggression", ["ABC data", "Hypothesis statement"]],
      ["s13:behavior:beh-2", 13, "Elopement", ["ABC data", "Hypothesis statement"]],
      ["s13:prq", 13, "BASC-3 PRQ", ["Results"]],
    ],
  );
  const ids = groups.flatMap((group) => group.fields.map((field) => field.id));
  assert.equal(new Set(ids).size, ids.length, "each part has its own copied mark");
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9:-]{0,79}$/u, "an id the copied marks accept");
  const hypothesis = groups[2].fields[1];
  assert.equal(hypothesis.markers, 1);
  assert.equal(withoutCopyNotes(hypothesis.text), "When told an activity is ending, Leo engages in elopement, in order to escape the transition and to gain attention.");
  assert.ok(groups.every((group) => group.fields.every((field) => field.preview)), "each part shows its text");
  // Every paragraph is in exactly one part: nothing is lost or doubled.
  assert.equal(groups.flatMap((group) => group.fields.map((field) => field.text)).join("\n\n"), [0, 1, 2, 3, 5, 4, 6, 7].map((index) => SECTION_13.split("\n\n")[index]).join("\n\n"));
});

test("section 13: a text that names no behavior is not split; a stray paragraph is kept as its own part; item ids become names", () => {
  assert.equal(assessmentParts("One paragraph.\n\nAnother one.", behaviors), null);
  assert.deepEqual(assessmentsCopy("One paragraph.\n\nAnother one.", behaviors, new Map()), []);
  assert.deepEqual(assessmentsCopy(null, behaviors, new Map()), []);
  const stray = [session(1), "Elopement: ran to the gate.", "A paragraph in between.", "When told to leave, Leo engages in elopement, in order to escape."].join("\n\n");
  const groups = assessmentsCopy(stray, behaviors, new Map());
  assert.deepEqual(groups.map((group) => group.id), ["s13:sessions", "s13:behavior:beh-2", "s13:other"]);
  const unnamed = assessmentsCopy([session(1), "When told to wait, Leo cries, in order to gain attention."].join("\n\n"), behaviors, new Map());
  assert.deepEqual(unnamed.map((group) => group.label), ["Observation notes", "Hypothesis 1"]);
  const named = assessmentsCopy([session(1).replace("ABC narrative recording", "the visual schedule (stg-2)"), "Elopement: ran."].join("\n\n"), behaviors, new Map([["stg-2", "Visual schedule"]]));
  assert.doesNotMatch(named[0].fields[0].text, /stg-2/u);
});

test("section 5: one field per medication of the case map, its [CHECK] on screen only; none when the map has none", () => {
  const [group] = medicationCopy([claim("Risperidone 0.5 mg, twice daily"), claim("  "), claim("Melatonin 3 mg at bedtime", "dose from the caregiver")]);
  assert.equal(group.section, 5);
  assert.deepEqual(group.fields.map((field) => [field.id, field.label, field.text]), [
    [`s5:medication:${fingerprint("risperidone 0.5 mg, twice daily")}`, "Medication 1", "Risperidone 0.5 mg, twice daily"],
    [`s5:medication:${fingerprint("melatonin 3 mg at bedtime [check: dose from the caregiver]")}`, "Medication 2", "Melatonin 3 mg at bedtime [CHECK: dose from the caregiver]"],
  ]);
  // Removing the first keeps the second's id, so its copied mark; the same medication twice gets two ids.
  assert.equal(medicationCopy([claim("Melatonin 3 mg at bedtime", "dose from the caregiver")])[0].fields[0].id, group.fields[1].id);
  const twice = medicationCopy([claim("Melatonin 3 mg"), claim("Melatonin 3 mg")])[0].fields.map((item) => item.id);
  assert.equal(new Set(twice).size, 2);
  assert.equal(withoutCopyNotes(group.fields[1].text), "Melatonin 3 mg at bedtime");
  assert.deepEqual(medicationCopy([]), []);
  const map = { parts: { client: { items: [{ id: "client", medications: [claim("Guanfacine 1 mg")] }] }, behaviors: { items: behaviors } } } as unknown as Parameters<typeof reportCopyGroups>[0]["map"];
  assert.deepEqual(reportCopyGroups({ map, assessments: SECTION_13, names: new Map() }).map((group) => group.section), [5, 13, 13, 13, 13]);
  assert.deepEqual(reportCopyGroups({ map: { parts: {} } as unknown as typeof map, assessments: null, names: new Map() }), []);
});

test("section 10: each behavior's Status is a value to select, Ongoing", () => {
  const plan = { parts: { planInputs: { items: [] }, behaviorGoals: { items: [] } } } as unknown as Parameters<typeof behaviorCopy>[0]["plan"];
  const behavior = { id: "beh-1", name: claim("Elopement"), function: { primary: ["escape"], secondary: [] }, baseline: { observations: [], other: [] } };
  const [group] = behaviorCopy({ plan, map: { behaviors: [behavior] as never, groups: [], risks: [] } });
  assert.deepEqual(group.values[1], { label: "Status (select)", value: "Ongoing" });
  assert.ok(!group.fields.some((field) => field.label.startsWith("Status")), "selected in ABA Matrix, never pasted");
});

test("tables to fill: 13, 18 and 21 say what goes in each, with what the case holds, and never a number of hours", () => {
  const entries = matrixOrder({
    groups: [],
    sources: [
      { type: "fba-questionnaire", removedAt: null },
      { type: "basc-3", removedAt: null },
      { type: "cde", removedAt: null },
    ],
    behaviors: [{ id: "beh-1", name: claim("Elopement"), function: { primary: ["escape"], secondary: [], evidence: [{ tool: "mas", result: claim("Escape") }] } }],
    facts: { settings: ["Home (BCBA, 2026-11-02)"], preferences: ["Bubbles"], availability: ["Child: school 8 a.m. to 2 p.m.", "Mother: weekdays after 3 p.m."] },
  });
  const notes = (number: number) => entries[number - 1].notes.filter((note) => note.kind === "fill");
  assert.deepEqual(
    notes(13).map((note) => [note.key, note.items ?? null]),
    [
      ["observationTable", null],
      ["observationSettings", ["Home (BCBA, 2026-11-02)"]],
      ["toolsList", ["FBA questionnaire", "BASC-3 PRQ", "MAS"]],
      ["preferenceTable", null],
      ["preferenceItems", ["Bubbles"]],
    ],
  );
  assert.deepEqual(notes(18).map((note) => note.key), ["dischargePhases"]);
  assert.deepEqual(notes(21).map((note) => note.key), ["servicesTable", "weeklySchedule", "weeklyAvailability"]);
  const bare = matrixOrder({ groups: [], sources: [], behaviors: [] });
  assert.deepEqual(bare[12].notes.filter((note) => note.kind === "fill").map((note) => note.key), ["observationTable", "toolsNone", "preferenceTable"]);
  assert.deepEqual(bare[20].notes.map((note) => note.key), ["servicesTable", "weeklySchedule"]);
});

test("case facts: the settings, the preferences and reinforcers, and the availability the case map holds", () => {
  const map = {
    parts: {
      client: { items: [{ id: "client", schedule: claim("School, Monday to Friday") }] },
      caregivers: { items: [{ id: "cg-1", role: claim("Mother"), availability: claim("Weekday afternoons") }, { id: "cg-2", role: null, availability: claim("Weekends") }, { id: "cg-3", role: claim("Father"), availability: null }] },
      settings: { items: [{ id: "set-1", name: claim("Home"), by: claim("BCBA"), dates: claim("2026-11-02") }, { id: "set-2", name: claim("Park"), by: null, dates: null }, { id: "set-3", name: null }] },
      strengths: { items: [{ id: "str-1", text: claim("Bubbles"), kind: claim("reinforcer") }, { id: "str-2", text: claim("Counts to 20"), kind: claim("strength") }, { id: "str-3", text: claim("Trains"), kind: claim("preference") }] },
    },
  } as unknown as Parameters<typeof caseFacts>[0];
  assert.deepEqual(caseFacts(map), {
    settings: ["Home (BCBA, 2026-11-02)", "Park"],
    preferences: ["Bubbles", "Trains"],
    availability: ["Child: School, Monday to Friday", "Mother: Weekday afternoons", "Caregiver: Weekends"],
  });
  assert.deepEqual(caseFacts({ parts: {} } as unknown as Parameters<typeof caseFacts>[0]), { settings: [], preferences: [], availability: [] });
});

test("plan service: a medication and a part of section 13 are copied and marked like the plan's fields, plain text on the clipboard", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-report-copy-test-"));
  let ids = 0;
  try {
    const cases = new CaseLibrary({ location: async () => ({ folder, isDefault: false }), newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, log: () => undefined });
    const created = await cases.create({ label: "Invented copy case" });
    assert.ok(created.outcome === "created");
    const caseId = created.case.id;
    const clipboard: string[] = [];
    const service = new CaseMapService({ cases, instructions: { plan: async () => ({ text: "", hbiIntro: null }), saveHbiIntro: async () => true }, writeClipboard: (text) => void clipboard.push(text) });
    const map = await service.get(caseId);
    assert.ok(map.outcome === "read");
    const client = await service.addItem(caseId, "client", "items", JSON.stringify({ medications: [{ value: "Melatonin 3 mg at bedtime", check: "dose from the caregiver" }] }), null);
    assert.ok(client.outcome === "saved", JSON.stringify(client));
    const behavior = await service.addItem(caseId, "behaviors", "items", JSON.stringify({ name: { value: "Elopement", check: null } }), null);
    assert.ok(behavior.outcome === "saved");
    const text = [session(1), "Elopement: During the parent interview, the caregiver reported that Leo ran to the gate.", "When told to leave the park, Leo engages in elopement, in order to escape the transition."].join("\n\n");
    const saved = await cases.changeCase(caseId, (data: CaseData, _folder: string, now: string) => ({ save: saveOwnText(data, "assessments-conducted", text, null, now)!.data, value: null }));
    assert.equal(saved.kind, "saved");

    const medicationId = `s5:medication:${fingerprint("melatonin 3 mg at bedtime [check: dose from the caregiver]")}`;
    const medication = await service.copyPlanFields(caseId, [medicationId]);
    assert.ok(medication.outcome === "copied" && medication.result?.outcome === "saved");
    assert.equal(clipboard.at(-1), "Melatonin 3 mg at bedtime", "the [CHECK] stays on screen");
    assert.ok(medication.result.plan.copied[medicationId]);
    const hypothesis = await service.copyPlanFields(caseId, [`s13:hypothesis:${behavior.itemId}`]);
    assert.ok(hypothesis.outcome === "copied" && hypothesis.result?.outcome === "saved");
    assert.equal(clipboard.at(-1), "When told to leave the park, Leo engages in elopement, in order to escape the transition.");
    const note = await service.copyPlanFields(caseId, [`s13:session:${fingerprint(session(1).toLowerCase())}`]);
    assert.ok(note.outcome === "copied");
    assert.equal(clipboard.at(-1), session(1));
    assert.deepEqual(await service.copyPlanFields(caseId, [`s13:session:${fingerprint(session(2).toLowerCase())}`]), { outcome: "field-not-found" });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("section 13 (review): a hypothesis goes to the behavior the child engages in, not one its antecedent names", () => {
  const map = [{ id: "beh-1", name: claim("Elopement") }, { id: "beh-2", name: claim("Hitting") }, { id: "beh-3", name: claim("Aggression") }, { id: "beh-4", name: claim("Physical aggression") }];
  const text = [session(1), "Hitting: hit the table.", "When blocked from elopement, Leo engages in hitting in order to escape.", "When told no, Leo engages in physical aggression, in order to gain attention.", "When asked, Leo cries and then hitting starts. [MISSING: its function]"].join("\n\n");
  const parts = assessmentParts(text, map)!;
  assert.deepEqual(parts.filter((part) => part.kind === "hypothesis").map((part) => part.behaviorId), ["beh-2", "beh-4"]);
});

test("section 13 (review): at most three sessions, the rest apart as other paragraphs; names match whole words; two behaviors of one name each get theirs", () => {
  const map = [{ id: "beh-1", name: claim("Hit") }, { id: "beh-2", name: claim("Elopement") }];
  const text = [session(1), session(2), session(3), "History: Leo hit his brother at home.", "Hit: During direct observation, Leo hit the RBT.", "When asked to wait, Leo engages in hit, in order to escape."].join("\n\n");
  const groups = assessmentsCopy(text, map, new Map());
  assert.deepEqual(groups.map((group) => [group.id, group.fields.length]), [["s13:sessions", 3], ["s13:behavior:beh-1", 2], ["s13:other", 1]]);
  assert.match(groups[2].fields[0].text, /^History:/u, "\"Hit\" does not match \"History\", and a fourth leading paragraph is not a session");
  const twins = [{ id: "beh-1", name: claim("Tantrum") }, { id: "beh-2", name: claim("Tantrum") }];
  const both = assessmentParts([session(1), "Tantrum: at home.", "Tantrum: at school.", "When asked, Leo engages in a tantrum, in order to escape.", "When told no, Leo engages in a tantrum, in order to gain attention."].join("\n\n"), twins)!;
  assert.deepEqual(both.filter((part) => part.behaviorId).map((part) => [part.kind, part.behaviorId]), [["abc", "beh-1"], ["abc", "beh-2"], ["hypothesis", "beh-1"], ["hypothesis", "beh-2"]]);
});
