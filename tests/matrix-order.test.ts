import assert from "node:assert/strict";
import test from "node:test";
import { matrixOrder } from "../src/shared/matrix-order.ts";
import { behaviorCopy, measurementText, topographyText } from "../src/shared/plan-copy.ts";

/* Revisión y copia in ABA Matrix's order (T5): src/shared/matrix-order.ts and the behaviors' fields. Invented data only. */

const claim = (value: string, check: string | null = null) => ({ value, refs: [], origin: "her", check });

test("matrix order: the 22 sections, the app's report sections in their places, field groups under theirs", () => {
  const entries = matrixOrder({ groups: [], sources: [], behaviors: [] });
  assert.equal(entries.length, 22);
  assert.deepEqual(
    entries.filter((entry) => entry.section).map((entry) => [entry.number, entry.section]),
    [
      [3, "background-information"],
      [4, "medical-necessity"],
      [6, "strengths-and-weaknesses"],
      [7, "environmental-changes"],
      [13, "assessments-conducted"],
      [16, "family-caregiver-involvement"],
      [17, "generalization-and-maintenance"],
      [18, "discharge-and-service-fading-plan"],
      [19, "risk-assessment"],
      [20, "crisis-plan"],
      [21, "summary-and-recommendations"],
    ],
  );
  const notes = (number: number) => entries[number - 1].notes.map((note) => note.key);
  assert.deepEqual(notes(1), ["recipient"]);
  assert.deepEqual(notes(2), ["documentsNone", "documentsUntick"]);
  assert.deepEqual(notes(5), ["diagnosis"]);
  assert.deepEqual(notes(8), ["summaryTable", "intensityKeys"]);
  assert.deepEqual(notes(9), ["summaryTable"]);
  assert.deepEqual(notes(20), ["crisisBlocks"]);
  assert.deepEqual(notes(22), ["consent"]);
  const group = (section: 10 | 11) => ({ id: `g${section}`, section, label: "x", fields: [], values: [], whole: null });
  const placed = matrixOrder({ groups: [group(10), group(11)], sources: [], behaviors: [] });
  assert.deepEqual(placed[9].groups.map((item) => item.id), ["g10"]);
  assert.deepEqual(placed[10].groups.map((item) => item.id), ["g11"]);
});

test("matrix order: documents reviewed and the function matrix tick only what the case supports", () => {
  const entries = matrixOrder({
    groups: [],
    sources: [
      { type: "cde", removedAt: null },
      { type: "parent-interview", removedAt: null },
      { type: "direct-observation", removedAt: null },
      { type: "vineland-3", removedAt: null },
      { type: "iep", removedAt: "2026-11-01T00:00:00.000Z" },
    ],
    behaviors: [
      { id: "bhv-1", name: claim("Tantrum"), function: { primary: ["escape"], secondary: ["attention"], evidence: [{ tool: "fast", result: claim("Escape") }, { tool: "mas", result: null }] } },
      { id: "bhv-2", name: claim("Mouthing"), function: { primary: [], secondary: [] } },
    ],
    behaviorsApproved: true,
  });
  const documents = entries[1].notes;
  assert.deepEqual(documents[0], { key: "documentsTick", kind: "tick", items: ["Diagnostic report", "Caregiver reports", "FAST", "Vineland-3"] });
  assert.ok(documents[1].items?.includes("IEP"), "a removed document ticks nothing");
  assert.ok(documents[1].items?.includes("MAS"), "a tool with no result ticks nothing");
  assert.deepEqual(documents[2], { key: "documentsNoBox", kind: "no-box", items: ["direct-observation"] });
  const assessments = entries[12].notes;
  assert.deepEqual(assessments[0], { key: "functionsTick", kind: "tick", label: "Tantrum", items: ["Escape", "Attention"] });
  assert.deepEqual(assessments[1], { key: "functionsNone", kind: "unknown", label: "Mouthing" });
  assert.deepEqual(assessments[2], { key: "scoresUpload", kind: "upload", items: ["Vineland-3"] });
  assert.deepEqual(assessments[3], { key: "scoresNone", kind: "no-upload", items: ["BASC-3"] });
});

test("matrix order: function boxes from a map not approved, or with the function's own doubt, carry a [CHECK] (review of T5, S1)", () => {
  const behaviors = [{ id: "bhv-1", name: claim("Tantrum"), function: { primary: ["escape"], secondary: ["attention"], check: "FAST and MAS disagree" } }];
  const draft = matrixOrder({ groups: [], sources: [], behaviors, behaviorsApproved: false })[12].notes[0];
  assert.deepEqual(draft, { key: "functionsTick", kind: "tick", label: "Tantrum", items: ["Escape", "Attention"], check: "the behaviors are not approved in the case map yet; FAST and MAS disagree" });
  const approved = matrixOrder({ groups: [], sources: [], behaviors, behaviorsApproved: true })[12].notes[0];
  assert.equal(approved.check, "FAST and MAS disagree");
  const clean = matrixOrder({ groups: [], sources: [], behaviors: [{ ...behaviors[0], function: { primary: ["escape"], secondary: [] } }], behaviorsApproved: true })[12].notes[0];
  assert.equal(clean.check, undefined);
});

test("behavior fields: topography carries examples and non-examples, checks are kept, the map's approval is said", () => {
  const behavior = {
    id: "bhv-1",
    name: claim("Elopement", "confirm the name"),
    function: { primary: ["escape"], secondary: [] },
    measure: claim("duration", "frequency in the notes"),
    definition: claim("Any instance in which the client moves more than 6 ft away from the adult."),
    onset: claim("", "no onset given"),
    offset: claim("Offset: 10 seconds back within 6 ft.", "confirm the offset"),
    examples: [claim("The client runs to the gate.")],
    nonExamples: [claim("The client asks for a break and walks to the agreed spot.")],
    barriers: { value: ["safety", "following-instructions"], check: "confirm the tags" },
    intensity: claim("3"),
    baseline: { observations: [], other: [] },
  };
  assert.equal(
    topographyText(behavior),
    "Any instance in which the client moves more than 6 ft away from the adult. [CHECK: no onset given] Offset: 10 seconds back within 6 ft. [CHECK: confirm the offset]\nExamples: The client runs to the gate.\nNon-examples: The client asks for a break and walks to the agreed spot.",
  );
  assert.match(measurementText(behavior, "duration-incident"), /^Duration per occurrence: .* \[CHECK: frequency in the notes\]$/u);
  assert.equal(measurementText({ ...behavior, measure: null }, null), "[MISSING: measurement procedure]");
  const plan = { parts: { planInputs: { items: [] }, behaviorGoals: { items: [] } } } as unknown as Parameters<typeof behaviorCopy>[0]["plan"];
  const [group] = behaviorCopy({ plan, map: { behaviors: [behavior], groups: [], risks: [] }, behaviorsApproved: false });
  assert.deepEqual(group.values[0], { label: "Barrier (tick)", value: "Safety, Following Instructions [CHECK: confirm the tags]" });
  assert.equal(group.fields[0].text, "Elopement [CHECK: confirm the name]");
  const topography = group.fields.find((item) => item.label === "Topography")!;
  assert.match(topography.text, /\[CHECK: the behaviors are not approved in the case map yet\]$/u);
  assert.equal(topography.markers, 3);
  const approved = behaviorCopy({ plan, map: { behaviors: [behavior], groups: [], risks: [] }, behaviorsApproved: true })[0];
  assert.equal(approved.fields.find((item) => item.label === "Topography")!.markers, 2);
});
