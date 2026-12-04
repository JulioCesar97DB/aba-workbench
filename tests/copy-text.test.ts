import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardText, resolveItemIds, stepWithoutNumber, withoutCheckNotes } from "../src/shared/copy-text.ts";

// Invented names only.
const names = new Map([
  ["stg-4", "Supervision at doors"],
  ["stg-5", "Visual schedule"],
  ["stg-6", "Functional communication training"],
  ["prg-1", "Requesting a preferred item"],
  ["prg-4", "Requesting help"],
]);

test("a step loses the number it starts with, however it is written, and keeps its own numbers", () => {
  assert.equal(stepWithoutNumber("1. During car play, show the car."), "During car play, show the car.");
  assert.equal(stepWithoutNumber("1. 1. During car play"), "During car play");
  assert.equal(stepWithoutNumber("Step 2: Indicate the turn."), "Indicate the turn.");
  assert.equal(stepWithoutNumber("3) Wait."), "Wait.");
  assert.equal(stepWithoutNumber("5 seconds pass before the cue."), "5 seconds pass before the cue.");
  assert.equal(stepWithoutNumber("Wait 5 s."), "Wait 5 s.");
  assert.equal(stepWithoutNumber("2."), "2.");
});

test("item ids become names, go when the sentence already names them, and go when they have no name", () => {
  assert.equal(resolveItemIds("Model a gesture using functional communication training (stg-6). Do not repeat.", names), "Model a gesture using functional communication training. Do not repeat.");
  assert.equal(resolveItemIds("Each caregiver practices it (stg-4, stg-5, stg-8) at home.", names), "Each caregiver practices it (Supervision at doors, Visual schedule) at home.");
  assert.equal(resolveItemIds("Give the item after a request (prg-1), help after a help request (prg-4) and a pause (hbi-2).", names), "Give the item after a request (Requesting a preferred item), help after a help request (Requesting help) and a pause.");
  assert.equal(resolveItemIds("As in stg-5, show the pictures.", names), "As in Visual schedule, show the pictures.");
  assert.equal(resolveItemIds("Rehearse in a routine (stg-9; abc-3).", names), "Rehearse in a routine.");
  assert.equal(resolveItemIds("No id here (step 2).", names), "No id here (step 2).");
});

test("[CHECK] notes never reach the clipboard; [MISSING] does", () => {
  assert.equal(withoutCheckNotes("Count the episode once. [CHECK: Confirm the separation rule.]\nExamples: one."), "Count the episode once.\nExamples: one.");
  assert.equal(withoutCheckNotes("15 [CHECK: proposed by the app; accept or correct it]"), "15");
  assert.equal(withoutCheckNotes("A bare [CHECK] note, and [CHECK: is [CLIENT] right?] one with brackets."), "A bare note, and one with brackets.");
  assert.equal(withoutCheckNotes("A baseline of 20%. [CHECK: not measured in session]\n\nNext paragraph."), "A baseline of 20%.\n\nNext paragraph.");
  assert.equal(withoutCheckNotes("[MISSING: baseline]"), "[MISSING: baseline]");
  assert.equal(clipboardText("Practice (stg-6) daily. [CHECK: how often?]", names), "Practice (Functional communication training) daily.");
});
