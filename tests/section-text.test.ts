import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStructure, countWords, findMarkers, replaceParagraph, splitParagraphs, tidySectionText, reviewNotes, reviewNotesOf, reviewNumbers, withoutReviewMark } from "../src/shared/section-text.ts";

test("paragraphs are split on blank lines, whatever the line endings; single line breaks stay inside a paragraph", () => {
  assert.deepEqual(splitParagraphs("One\r\n\r\nTwo\nstill two\n \n\n\nThree  "), ["One", "Two\nstill two", "Three"]);
  assert.deepEqual(splitParagraphs("  \n\n "), []);
  assert.equal(tidySectionText("\n\nA\n\n\n\nB\n"), "A\n\nB");
});

test("replacing a paragraph keeps every other one exactly; out of range or empty is refused", () => {
  const text = "First, with a [MISSING: x].\n\nSecond.\n\nThird.";
  assert.equal(replaceParagraph(text, 1, "  New second.\n"), "First, with a [MISSING: x].\n\nNew second.\n\nThird.");
  assert.equal(replaceParagraph(text, 2, "Third a.\n\nThird b."), "First, with a [MISSING: x].\n\nSecond.\n\nThird a.\n\nThird b.");
  assert.equal(replaceParagraph(text, 3, "x"), null);
  assert.equal(replaceParagraph(text, -1, "x"), null);
  assert.equal(replaceParagraph(text, 0, "   "), null);
});

test("markers are found with their paragraph, in order", () => {
  const markers = findMarkers("A [MISSING: Socialization score].\n\nB [CHECK:  dates differ ] and [MISSING:x].");
  assert.deepEqual(markers, [
    { kind: "missing", note: "Socialization score", paragraph: 0 },
    { kind: "check", note: "dates differ", paragraph: 1 },
    { kind: "missing", note: "x", paragraph: 1 },
  ]);
  assert.deepEqual(findMarkers("No [brackets] that matter."), []);
});

test("item 157: [REVIEW] marks are found like the others, listed, resolved one at a time, and found anywhere in a map or plan item", () => {
  assert.deepEqual(findMarkers("A support. [REVIEW: proposed]\n\nB [MISSING: minutes]."), [
    { kind: "review", note: "proposed", paragraph: 0 },
    { kind: "missing", note: "minutes", paragraph: 1 },
  ]);
  const text = "A support. [REVIEW: first] Then steps [REVIEW: second].";
  assert.deepEqual(reviewNotes(text), ["first", "second"]);
  assert.equal(withoutReviewMark(text, 1), "A support. [REVIEW: first] Then steps.");
  assert.equal(withoutReviewMark(text, 0), "A support. Then steps [REVIEW: second].");
  assert.deepEqual(reviewNotesOf({ name: { value: "Visual schedule [REVIEW: a]", check: null }, steps: [{ value: "Step [REVIEW: b]" }, { value: "Plain" }], id: "stg-1" }), ["a", "b"]);
  assert.deepEqual(reviewNotesOf({ name: "No mark" }), []);
  // "Reviewed" changes only the spot where the mark was (review N4).
  assert.equal(withoutReviewMark("one , two [REVIEW: x]\n", 0), "one , two\n");
  assert.equal(withoutReviewMark("[REVIEW: x] Text.", 0), "Text.");
});

test("review S3 and N3: a [REVIEW] note's number the text does not give is found; a nested note is read whole", () => {
  assert.deepEqual(reviewNumbers("Tantrums happen 4 times a day. A warning first. [REVIEW: proposed from the 4 tantrums]"), []);
  assert.deepEqual(reviewNumbers("A warning first. [REVIEW: proposed from the 6 tantrums a day]\n\nOther."), [{ paragraph: 0, numbers: ["6"] }]);
  assert.deepEqual(findMarkers("A. [REVIEW: is [CLIENT]'s routine] B [missing: x]."), [
    { kind: "review", note: "is [CLIENT]'s routine", paragraph: 0 },
    { kind: "missing", note: "x", paragraph: 0 },
  ]);
});

test("the structure check counts paragraphs and words against the rules, and finds formatting ABA Matrix would not take", () => {
  const shape = { paragraphs: { min: 2, max: 3 }, words: { min: 3, max: 10 } };
  assert.deepEqual(checkStructure("One two.\n\nThree four.", shape), []);
  assert.deepEqual(checkStructure("One.", shape), [
    { kind: "paragraphs", count: 1, min: 2, max: 3 },
    { kind: "words", count: 1, min: 3, max: 10 },
  ]);
  assert.deepEqual(checkStructure("## Heading\n\n- a list item here\n\nSome **bold** text", { paragraphs: null, words: null }), [
    { kind: "formatting", paragraph: 0 },
    { kind: "formatting", paragraph: 1 },
    { kind: "formatting", paragraph: 2 },
  ]);
  assert.deepEqual(checkStructure("Scored 3 - 5 times per hour.", { paragraphs: null, words: null }), [], "a dash inside a sentence is not a list");
  assert.equal(countWords("The 2nd score — 68 (low)."), 5);
});
