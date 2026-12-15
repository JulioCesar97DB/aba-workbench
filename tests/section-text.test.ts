import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStructure, countWords, findBcbaAttributions, findMarkers, replaceParagraph, splitParagraphs, tidySectionText, reviewNotes, reviewNotesOf, reviewNumbers, withoutReviewMark } from "../src/shared/section-text.ts";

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

test("item 178: a bare [MISSING] or [CHECK] is a marker too, and a note keeps one level of brackets", () => {
  assert.deepEqual(findMarkers("A [MISSING] and [ check ] and [MISSING: is [CLIENT] six]."), [
    { kind: "missing", note: "", paragraph: 0 },
    { kind: "check", note: "", paragraph: 0 },
    { kind: "missing", note: "is [CLIENT] six", paragraph: 0 },
  ]);
  assert.deepEqual(findMarkers("Not markers: [MISSINGNESS], [CHECKED], [MISSING-x]."), []);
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

test("the Checks panel finds sentences that give the BCBA as the source of a fact, and leaves her role in the plan alone (item 158)", () => {
  const text = [
    "Felix is a 5-year-old boy. The BCBA confirmed that both grandparents work and take part in his care.",
    "During direct observation, Felix was observed lining up cars. The BCBA also noted that he hums. According to the BCBA, he naps daily.",
    "Tantrums were observed by the BCBA in the kitchen. The BCBA has learned that he sleeps well. The BCBA was told he likes trains.",
  ].join("\n\n");
  assert.deepEqual(findBcbaAttributions(text), [
    { sentence: "The BCBA confirmed that both grandparents work and take part in his care.", paragraph: 0 },
    { sentence: "The BCBA also noted that he hums.", paragraph: 1 },
    { sentence: "According to the BCBA, he naps daily.", paragraph: 1 },
    { sentence: "Tantrums were observed by the BCBA in the kitchen.", paragraph: 2 },
    { sentence: "The BCBA has learned that he sleeps well.", paragraph: 2 },
    { sentence: "The BCBA was told he likes trains.", paragraph: 2 },
  ]);
  for (const verb of ["reported", "verified", "said", "stated", "indicated", "saw", "observed", "learned"]) {
    assert.equal(findBcbaAttributions(`The BCBA ${verb} that he naps.`).length, 1, verb);
  }
  // Her role where the template needs it, the BCBA's practice in the present, and observation written from the observation: not flagged.
  for (const fine of [
    "The BCBA will observe sessions monthly and will train the caregivers.",
    "The BCBA reviews the data weekly and observes one session a month.",
    "The BCBA is responsible for the plan.",
    "During the parent interview, the grandmother reported that he naps daily.",
    "The RBT reported the data to the BCBA.",
    "Goals were set by the BCBA with the caregivers.",
  ]) {
    assert.deepEqual(findBcbaAttributions(fine), [], fine);
  }
});

test("the check also reads the BCBA as agent or object of a fact: identified, the BCBA's finding, told or confirmed to the BCBA, a call with the BCBA", () => {
  for (const flagged of [
    "The BCBA identified escape from demands as the primary maintaining consequence.",
    "These patterns support the BCBA’s finding that elopement is maintained by escape.",
    "The BCBA's behavior assessment identified access to the tablet as maintaining tantrums.",
    "Her grandmother confirmed to the BCBA that he starts school in March.",
    "In a later call with the BCBA, his grandfather said the move was postponed.",
    "His grandmother told the BCBA that he naps after lunch.",
    "During the visit, he spoke to the BCBA about trains for 10 minutes.",
    "The BCBA reviewed the CDE and interviewed his grandmother.",
    "For the skills identified in the BCBA's assessment, he will request a break.",
    // Review S2.
    "Her grandmother later confirmed by phone to the BCBA that the program accepted Felix.",
    "In a later call with the BCBA, his grandmother confirmed that he will start school in March.",
    "The BCBA, during the home visit, confirmed that he naps.",
    "Per the BCBA, he naps daily.",
    "The BCBA reports that he naps daily.",
    "Incidents were reported to the BCBA by the teacher.",
  ]) {
    assert.equal(findBcbaAttributions(flagged).length, 1, flagged);
  }
  for (const fine of [
    "The caregivers will have a weekly call with the BCBA.",
    // Review M1: the plan's role sentences, passive, modal or present.
    "Progress will be reviewed by the BCBA monthly.",
    "Sessions will be observed by the BCBA twice a month.",
    "Treatment fidelity will be assessed by the BCBA during supervision.",
    "Caregivers will be informed by the BCBA of any change.",
    "Any incident must be reported to the BCBA within 24 hours.",
    "Incidents will be reported to the BCBA the same day.",
    "Data collected by the RBT is reported to the BCBA weekly.",
    "Data reported to the BCBA are graphed weekly.",
    "Parent training includes weekly contact with the BCBA.",
    "Each incident is followed by a call with the BCBA.",
    // Review N1: a marker is a question to her, removed before pasting.
    "He has two siblings [CHECK: the caregiver count was reported to the BCBA as 4; the notes say 3].",
    "District approval for a BCBA school observation was pending.",
    "The BCBA’s plan keeps the family’s strategies wherever possible.",
    "Staff will follow the BCBA's antecedent strategies in every routine.",
  ]) {
    assert.deepEqual(findBcbaAttributions(fine), [], fine);
  }
});
