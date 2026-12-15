import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewNotes } from "../src/shared/section-text.ts";
import { clipboardText, confirmedMissingOf, missingNotes, missingToConfirm, resolveItemIds, stepWithoutNumber, withoutCheckNotes, withoutCopyNotes, withoutReviewNotes } from "../src/shared/copy-text.ts";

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

test("item 157 (privacy): a [REVIEW] mark is never in copied text; the AI's text around it stays", () => {
  assert.equal(withoutReviewNotes("Staff give a warning before each transition. [REVIEW: proposed from the tantrums at transitions]"), "Staff give a warning before each transition.");
  assert.equal(withoutReviewNotes("A bare [REVIEW] mark, and [REVIEW: is [CLIENT]'s routine right?] one with brackets."), "A bare mark, and one with brackets.");
  assert.equal(withoutReviewNotes("One. [REVIEW: a]\n\nTwo [MISSING: minutes]. [REVIEW: b]"), "One.\n\nTwo [MISSING: minutes].");
  assert.equal(withoutCopyNotes("A [CHECK: x] B [REVIEW: y] C [MISSING: z]."), "A B C [MISSING: z].");
  const copied = clipboardText("Practice (stg-6) daily. [REVIEW: proposed; not in the BCBA's plan] [CHECK: how often?]", names);
  assert.equal(copied, "Practice (Functional communication training) daily.");
  for (const text of ["[REVIEW: x]", "a [REVIEW:x] b", "a [REVIEW : x] b", "[REVIEW]", "x [REVIEW: names [CAREGIVER 1] and [CLIENT]]"]) {
    assert.doesNotMatch(clipboardText(text, names), /REVIEW/u, text);
  }
});

test("review S1: every form of a [REVIEW] mark is taken out of copied text and counted; no stray bracket or emphasis is left", () => {
  const cases: Array<[string, string]> = [
    ["A. [review: x]", "A."],
    ["A. [Review: x]", "A."],
    ["A. [ REVIEW: x]", "A."],
    ["A. [REVIEW - x]", "A."],
    ["A. [REVIEW: a [b [c]]]", "A."],
    ["A. [REVIEW: unclosed\nNext line.", "A.\nNext line."],
    ["A. [REVIEW: x]]", "A."],
    ["A. **[REVIEW: x]**", "A."],
    ["A. _[REVIEW: x]_ B.", "A. B."],
  ];
  for (const [text, copied] of cases) {
    assert.equal(clipboardText(text, names), copied, text);
    assert.doesNotMatch(clipboardText(text, names), /review/iu, text);
    assert.equal(reviewNotes(text).length, 1, text);
  }
  // Her own word is not a mark.
  assert.equal(clipboardText("[Reviewed by the team] the plan.", names), "[Reviewed by the team] the plan.");
});

test("missingNotes: what each [MISSING] says, in order and once, for the question before a copy (item 178)", () => {
  assert.deepEqual(missingNotes("Seen at [MISSING: school name]. Age [missing: age in years] [CHECK: confirm the date]. Again [MISSING: school name]."), ["school name", "age in years"]);
  assert.deepEqual(missingNotes("A bare one [MISSING:] here."), [""]);
  // [CHECK] and [REVIEW] never ask: they do not go to the clipboard.
  assert.deepEqual(missingNotes("Plain text [CHECK: a doubt] with [REVIEW: the AI's guess]."), []);
  // A [MISSING] inside a [REVIEW] mark goes with the mark, so it does not ask either.
  assert.deepEqual(missingNotes("Text [REVIEW: proposed [MISSING: dose]] end."), []);
  assert.equal(withoutCopyNotes("Text [REVIEW: proposed [MISSING: dose]] end."), "Text end.");
  assert.deepEqual(missingNotes(""), []);
  // A bare [MISSING] asks too; a note over several lines is named on one; nested brackets stay whole.
  assert.deepEqual(missingNotes("Age [MISSING]. Seen by [MISSING: the\nBCBA's name] at [MISSING: is [CLIENT]'s school]."), ["", "the BCBA's name", "is [CLIENT]'s school"]);
});

test("missingToConfirm: asks about every [MISSING] not confirmed; copies once all are", () => {
  assert.equal(missingToConfirm("No gaps.", null), null);
  assert.deepEqual(missingToConfirm("A [MISSING: a] and [MISSING: b].", null), ["a", "b"]);
  assert.deepEqual(missingToConfirm("A [MISSING: a] and [MISSING: b].", ["a"]), ["a", "b"]);
  assert.equal(missingToConfirm("A [MISSING: a] and [MISSING: b].", ["b", "a"]), null);
  assert.deepEqual(confirmedMissingOf(undefined), null);
  assert.deepEqual(confirmedMissingOf(["a"]), ["a"]);
  assert.throws(() => confirmedMissingOf("a"), /Refused/u);
});
