import assert from "node:assert/strict";
import test from "node:test";
import { behaviorCountWarning, behaviorTextWarnings } from "../src/shared/behavior-checks.ts";
import { acronymHits, longSentenceHits, openWritingFindings, quoteHits, writingFindings } from "../src/shared/writing-checks.ts";

// Invented texts only.

test("acronyms: the first use in a section is written in full; her always-allowed ones need nothing", () => {
  const groups = (text: string) => acronymHits(text).map((hit) => hit.detail);
  assert.deepEqual(groups("Leo attends the YMCA camp. The YMCA staff report no incidents."), ["YMCA"], "flagged once, at its first use");
  assert.deepEqual(groups("Leo has an Individualized Education Program (IEP). The IEP lists speech."), [], "expanded at its first use");
  assert.deepEqual(groups("The BCBA used the FAST and the MAS. The STO and the LTO follow the BASC-3 and the ABLLS-R."), [], "her always-allowed list");
  assert.deepEqual(groups("He watches TV at 3 PM in the US."), [], "not acronyms");
  assert.deepEqual(groups("Leo has an IEP."), ["IEP"]);
});

test("long sentences: over 30 words, as a soft warning in a section, never in a field", () => {
  const long = "Leo " + Array.from({ length: 31 }, () => "plays").join(" ") + ".";
  assert.equal(longSentenceHits(long).length, 1);
  assert.equal(longSentenceHits("Leo plays with blocks every morning.").length, 0);
  const section = writingFindings(long, { kind: "section", section: "background-information" });
  assert.deepEqual(section.map((found) => [found.group, found.soft]), [["long-sentence", true]]);
  assert.equal(openWritingFindings(section), 0, "a soft warning does not count as open");
  assert.deepEqual(writingFindings(long, { kind: "field" }), []);
});

test("quotes: a section flags quoted speech; a field only what follows a reporting verb (cues and taught phrases stay)", () => {
  assert.equal(quoteHits('His mother said "he never sleeps before ten at night".').length, 1);
  assert.equal(quoteHits('The adult says "first work, then play" before the task.', { reportedOnly: true }).length, 0);
  assert.equal(quoteHits('His teacher reported "he hits peers during circle time every day".', { reportedOnly: true }).length, 1);
});

test("fields: wording, reported quotes and dates; no acronym, data density or long-sentence checks", () => {
  const groups = (text: string) => writingFindings(text, { kind: "field" }).map((found) => found.group);
  assert.deepEqual(groups("The RBT presents the demand — then waits."), ["long-dash"]);
  assert.deepEqual(groups("The RBT presents the IEP goal."), []);
  assert.ok(groups("On March 3, 2026, Leo hit his sister.").includes("date"));
});

test("behaviors: 8 to 14 in the map (p6q11); 2 or 3 examples and 3 non-examples each (p6q12)", () => {
  assert.equal(behaviorCountWarning(0), null, "an empty map is not warned about");
  assert.deepEqual(behaviorCountWarning(5), { kind: "few", count: 5 });
  assert.equal(behaviorCountWarning(8), null);
  assert.equal(behaviorCountWarning(14), null);
  assert.deepEqual(behaviorCountWarning(15), { kind: "many", count: 15 });
  const warnings = behaviorTextWarnings([
    { id: "a", definition: "Any instance in which Leo hits.", examples: ["Leo hits his sister."], nonExamples: ["Leo claps.", "Leo high-fives."] },
    { id: "b", definition: "Any instance in which Leo screams.", examples: ["One.", "Two."], nonExamples: ["One.", "Two.", "Three."] },
    { id: "c", definition: "", examples: [], nonExamples: [] },
    { id: "d", definition: "Any instance in which Leo bites — skin contact.", examples: ["One.", "Two.", "Three."], nonExamples: ["One.", "Two.", "Three."] },
  ]);
  assert.deepEqual(warnings.get("a"), [{ kind: "examples", count: 1 }, { kind: "non-examples", count: 2 }]);
  assert.equal(warnings.has("b"), false);
  assert.equal(warnings.has("c"), false, "a behavior with no definition yet is not counted");
  assert.deepEqual(warnings.get("d")?.map((warning) => warning.kind === "writing" && [warning.field, warning.group]), [["definition", "long-dash"]]);
});
