import assert from "node:assert/strict";
import test from "node:test";
import { behaviorCountWarning, behaviorTextWarnings } from "../src/shared/behavior-checks.ts";
import { acronymHits, dataDensityHits, longSentenceHits, openWritingFindings, quoteHits, writingFindings } from "../src/shared/writing-checks.ts";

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

test("markers (review S2): a [REVIEW] mark at any depth and in any case, and [MISSING]/[CHECK] in any case, are never read as prose", () => {
  const groups = (text: string) => writingFindings(text, { kind: "section", section: "environmental-changes" }).map((found) => [found.group, found.detail ?? ""]);
  assert.deepEqual(groups("Leo uses a visual schedule. [REVIEW: proposed per the CDE [p. 4] for this child, ABC data]"), []);
  assert.deepEqual(groups("Leo uses a device. [Review: AAC device proposed — utilize]"), []);
  assert.deepEqual(groups("Leo uses a device. [review - SGD [p. 2]]] And he waits."), []);
  assert.deepEqual(groups("Leo waits [missing: minutes of the YMCA wait] at the door."), []);
  assert.deepEqual(groups("Leo waits. [REVIEW: an unclosed mark with ABC\nThe YMCA staff help."), [["acronym", "YMCA"]], "an unclosed mark runs to the end of its line only");
});

test("data density (review S1): a range is one value; the BCBA's default sentence is not a list", () => {
  const dense = (text: string) => dataDensityHits(text).map((hit) => hit.detail);
  assert.deepEqual(dense("Services end when the replacement skills hold at 90% to 95% for 6 months."), []);
  assert.deepEqual(dense("Aggression occurs 3 to 5 times per day, lasting 2 to 4 minutes."), []);
  assert.deepEqual(dense("Tantrums lasted between 6 and 15 minutes, 4 times a day, in 3 settings."), ["3"]);
  assert.deepEqual(dense("Aggression occurs 3-5 times per day, 2-4 minutes each, in 2 settings."), ["3"]);
  assert.deepEqual(dense("His scores were 66, 62 and 70."), ["3"]);
  assert.deepEqual(dense("Observed 2026-12-04 from 3:30 to 5:30, 4 times, 6 minutes, 2 settings."), ["3"], "dates and times are not values; a date is not a range");
});

test("lists, tables and headings (review S5): each line is its own unit; table rows and headings are left out", () => {
  const table = "| Domain | Score | Percentile |\n| Communication | 62 | 1 |\n| Daily Living | 70 | 2 |";
  assert.deepEqual(dataDensityHits(table), []);
  const list = "- Leo " + Array.from({ length: 18 }, () => "plays").join(" ") + "\n- Leo " + Array.from({ length: 18 }, () => "waits").join(" ");
  assert.deepEqual(longSentenceHits(list), [], "two list lines of 19 words are not one sentence of 38");
  assert.deepEqual(acronymHits("TARGET BEHAVIORS\nLeo hits his sister when the tablet ends."), []);
  assert.deepEqual(acronymHits("TARGET BEHAVIORS\nLeo hits at the YMCA.").map((hit) => hit.detail), ["YMCA"]);
  assert.equal(writingFindings("Leo was correct on 3/4 of the probes.", { kind: "section", section: "environmental-changes" }).filter((found) => found.group === "date").length, 0, "a fraction is not a date (nit N1)");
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
