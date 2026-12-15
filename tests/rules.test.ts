import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildPrompt } from "../src/lib/rules.ts";

test("the prompt carries every rules file and its version", async () => {
  const { prompt, rulesVersions } = await buildPrompt("medical-necessity", [{ id: "a", title: "A", kind: "text", text: "x" }]);
  assert.deepEqual(Object.keys(rulesVersions).sort(), ["assessment", "examples", "guide", "instruments", "payer-florida-molina", "section-medical-necessity", "style"]);
  assert.match(prompt.system, /Nothing invented/);
  assert.match(prompt.system, /The section map/);
  assert.match(prompt.system, /# How the BCBA writes/);
  assert.match(prompt.system, /# Examples of the writing the BCBA expects/);
  assert.match(prompt.system, /Reading the standardized score reports/);
  assert.match(prompt.task, /Required structure/);
  assert.doesNotMatch(prompt.system, /Required structure/, "section rules stay out of the cached prefix");
});

/** Every rules file, keyed by the id in its front matter, lower-cased for matching. */
function rulesById(): Map<string, string> {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md") && entry.name !== "README.md") files.push(full);
    }
  };
  walk("rules");
  return new Map(
    files.map((file) => {
      const text = readFileSync(file, "utf8");
      const id = /^id:\s*(\S+)/m.exec(text)?.[1];
      assert.ok(id, `${file} has no id`);
      return [id, text.toLowerCase()];
    }),
  );
}

interface PlantedGap {
  gap: string;
  keywords: string[];
  anticipatedBy: string[];
}

function cases() {
  return readdirSync("fixtures/cases").map((dir) => ({
    dir,
    meta: JSON.parse(readFileSync(`fixtures/cases/${dir}/case.json`, "utf8")) as { label: string; plantedGaps: PlantedGap[] },
  }));
}

/**
 * The people of each invented evaluation case (child, caregivers, siblings, professionals), by first name,
 * with the usual short forms. The rules and the examples must never name one of them, so the evaluation
 * scores rules that were not written for its cases (review round 1, S9 and B2). A new case adds its
 * people here; the test below fails until it does.
 */
const CASE_PEOPLE: Record<string, string[]> = {
  "case-a-mateo": ["Mateo", "Teo", "Mati", "Lucía", "Lu", "Lucy", "Andrés", "Andy", "Valeria", "Vale", "Vali", "Daniela", "Dani", "Ramón", "Moncho", "Elena", "Ele"],
  "case-b-sofia": ["Sofía", "Sofi", "Carmen", "Carmencita", "Diego", "Dieguito", "Daniela", "Dani", "Marta", "Martita", "Ramón", "Moncho", "Iván", "Ivancito"],
};

/** Lower case, accents removed, so "Sofía" and "Sofia" are the same word. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Whole words of a text, as plain(). */
function wordsOf(text: string): Set<string> {
  return new Set(plain(text).match(/\p{L}+/gu) ?? []);
}

test("every invented case lists its people for the name check", () => {
  for (const { dir, meta } of cases()) {
    const people = CASE_PEOPLE[dir];
    assert.ok(people, `add the people of fixtures/cases/${dir} (child, caregivers, siblings, professionals, with short forms) to CASE_PEOPLE`);
    const child = plain(meta.label.split(/[ ,]/)[0]);
    assert.ok(people.map(plain).includes(child), `${dir}: CASE_PEOPLE lacks the child's first name`);
  }
});

test("the rules and the examples never name a person of an invented case, as a whole word", () => {
  const words = new Map([...rulesById()].map(([id, text]) => [id, wordsOf(text)]));
  for (const { dir } of cases()) {
    for (const name of CASE_PEOPLE[dir] ?? []) {
      for (const [id, found] of words) assert.equal(found.has(plain(name)), false, `rules file ${id} names ${name} (${dir})`);
    }
  }
});

test("each planted gap is still anticipated by the rules files case.json lists", () => {
  const rules = rulesById();
  for (const { dir, meta } of cases()) {
    for (const gap of meta.plantedGaps) {
      assert.ok(gap.keywords.length > 0, `${dir}: a planted gap has no keywords`);
      for (const id of gap.anticipatedBy) {
        const text = rules.get(id);
        assert.ok(text, `${dir}: anticipatedBy names ${id}, which is not a rules file`);
        assert.ok(
          gap.keywords.some((keyword) => text.includes(keyword.toLowerCase())),
          `${dir}: ${id} should anticipate "${gap.gap.slice(0, 60)}…" but contains none of [${gap.keywords.join(", ")}]`,
        );
      }
    }
  }
});

test("the case map's definition example lives in the behaviors rules, sent with map requests only, and stays out of examples.md (owner's decision on review S9)", () => {
  const behaviors = readFileSync("rules/behaviors.md", "utf8");
  assert.match(behaviors, /## An example[\s\S]*Climbing furniture/);
  assert.match(behaviors, /Never reuse its sentences, names, dates or numbers/);
  // examples.md is in the cached prefix of every section request: the case map's example stays out of it.
  // Version 4 (2026-11-27) rewrote its examples to the BCBA's questionnaire answers, still without the case map's;
  // version 5 (review round 1 of T1) stops its Strengths and Weaknesses example restating who is willing.
  const examples = readFileSync("rules/examples.md", "utf8");
  assert.doesNotMatch(examples, /Climbing furniture|Case map/);
  assert.match(examples, /^version: 5$/m);
});

test("the examples stay labeled as invented, with the rule never to reuse them", () => {
  const text = readFileSync("rules/examples.md", "utf8");
  assert.match(text, /about an invented child/);
  assert.match(text, /Never reuse their sentences, names, dates or numbers/);
});

test("the whole-assessment rules keep the four kinds of content and the line on proposals", () => {
  const text = readFileSync("rules/assessment.md", "utf8");
  assert.match(text, /## Four kinds of content/);
  assert.match(text, /The BCBA's standard practice/);
  assert.match(text, /Name only accepted plan items, by their exact name/, "the Plan step's PR 4: kind 4 names accepted plan items only");
  assert.match(text, /write the one this child's facts call for and mark it \[REVIEW: what the BCBA needs to decide\]/, "item 157: clinical gaps are written and marked for the BCBA's review");
  assert.match(text, /\*\*Facts and numbers are never invented\.\*\* They stay \[MISSING: \.\.\.\]/, "item 157: facts and numbers stay [MISSING]");
});

test("the interventions rules go with the Plan step's requests only (D26): listed in the README, never with a section", async () => {
  const text = readFileSync("rules/interventions.md", "utf8");
  assert.match(text, /^id: interventions$/m);
  assert.match(text, /The Plan step's requests load this file in their task/);
  assert.match(readFileSync("rules/README.md", "utf8"), /`interventions.md`/);
  for (const section of ["medical-necessity", "crisis-plan", "family-caregiver-involvement"] as const) {
    const { prompt, rulesVersions } = await buildPrompt(section, [{ id: "a", title: "A", kind: "text", text: "x" }]);
    assert.equal("interventions" in rulesVersions, false, section);
    assert.doesNotMatch(prompt.system + prompt.task, /# Interventions: what she uses/, section);
  }
});

test("the points of the BCBA's answers that bear on sections drafted today are in those sections' rules (2026-11-27)", () => {
  const read = (file: string) => readFileSync(`rules/${file}`, "utf8");
  assert.match(read("sections/family-caregiver-involvement.md"), /never given by telehealth/);
  assert.match(read("sections/crisis-plan.md"), /Never restraint or seclusion/);
  assert.match(read("sections/medical-necessity.md"), /never name extinction or a punishment procedure/);
  assert.match(read("sections/medical-necessity.md"), /Never state, mark or mention a DSM-5 severity level/);
  const style = read("style.md");
  for (const rule of [/No dates in narrative text/, /Never quote anyone/, /by their role only/, /Never "the BCBA observed"/, /"utilize", "facilitate", "leverage"/, /Never "hypothesized"/]) assert.match(style, rule);
});

test("fix round 1 of T1: the family's safety measures stay in the Crisis Plan, the BCBA's practice in Risk Assessment, the Florida checklist from the official text", () => {
  const read = (file: string) => readFileSync(`rules/${file}`, "utf8");
  assert.match(read("sections/crisis-plan.md"), /## The family's safety measures[\s\S]*no firearms in the home/);
  assert.match(read("sections/risk-assessment.md"), /the BCBA's standard practice, confirmed by the BCBA's questionnaire answers of 2026-11-27, so write it as the BCBA's, not as a proposal/);
  const mn = read("sections/medical-necessity.md");
  assert.match(mn, /applies only to recipients aged 21 or older/);
  assert.match(mn, /how progress will be measured/);
  const fci = read("sections/family-caregiver-involvement.md");
  assert.match(fci, /Name no procedure, routine or starting point for training/);
  assert.match(fci, /a caregiver who is absent/);
  assert.match(read("sections/discharge-and-service-fading-plan.md"), /releases as the basis for the coordination, without their date/);
});

test("fix round 2 of T1: Risk Assessment names caregiver training only; Discharge keeps training that increases near fading (the BCBA's answers, 2026-11-27)", async () => {
  const ra = readFileSync("rules/sections/risk-assessment.md", "utf8");
  assert.match(ra, /Refer to caregiver training by name only/);
  assert.match(ra, /never restate them here/);
  assert.match(readFileSync("rules/sections/discharge-and-service-fading-plan.md", "utf8"), /caregiver training continuing as direct hours decrease and increasing as the child nears the discharge criteria/);
  const { SECTION_EXPECTATIONS } = await import("../eval/rubric.ts");
  assert.match(SECTION_EXPECTATIONS["risk-assessment"].join(" "), /Behavioral Skills Training given in person is also the BCBA's standard practice/);
  assert.match(SECTION_EXPECTATIONS["discharge-and-service-fading-plan"].join(" "), /caregiver training that increases as fading nears/);
});

test("review round 1 of T1: one owner per household fact, whole sentences, her own lists", () => {
  const read = (file: string) => readFileSync(`rules/${file}`, "utf8");
  assert.doesNotMatch(read("sections/background-information.md"), /how the caregivers are involved/);
  assert.match(read("sections/background-information.md"), /a parent who lives elsewhere or has no regular contact/);
  assert.match(read("sections/family-caregiver-involvement.md"), /referred to in a clause because Background Information states it/);
  assert.doesNotMatch(read("examples.md"), /both want to take part/);
  assert.match(read("sections/generalization-and-maintenance.md"), /beyond settings and people\) is the BCBA's standard practice: add it only/);
  assert.match(read("sections/environmental-changes.md"), /as the BCBA chose them: a change of school or grade, a change of who cares for the child, a new sibling, a change of medication, a change of RBT or BCBA\. A move/);
  assert.match(read("assessment.md"), /The reviewer is technical: the BCBA writes for that reader/);
  assert.match(read("style.md"), /after "to say" or "to request"/);
  assert.match(read("payers/florida-medicaid-molina.md"), /1\. The diagnosis stated by a qualified clinician, and the physician's order for behavior analysis, which is one of the BCBA's documents/);
  assert.doesNotMatch(read("guide.md"), /the monitoring part the BCBA writes/);
});

test("owner's decision of 2026-11-27: the BCBA's questionnaire-confirmed practice is kind 3 in the rules, not a proposal; procedures for the child stay proposals", async () => {
  const text = readFileSync("rules/assessment.md", "utf8");
  const kind3 = /3\. The BCBA's standard practice:[\s\S]*?(?=\n4\. Proposals:)/.exec(text)?.[0] ?? "";
  const kind4 = /4\. Proposals:[^\n]*/.exec(text)?.[0] ?? "";
  for (const point of [/Behavioral Skills Training, in person, never by telehealth, in the family's language/, /an adult always present/, /who may be the designated caregiver \(a parent, a grandparent, a sibling aged 21 or older, or a home health aide or babysitter/, /calling 911/, /incidents reported as soon as possible/, /keeping the family's own strategies/, /caregiver training that increases as fading nears/]) assert.match(kind3, point);
  assert.doesNotMatch(kind4, /behavioral skills training|how caregiver training is delivered|in what language/i);
  assert.match(kind4, /differential reinforcement of alternative behavior, functional communication training/);
  assert.match(kind4, /named procedures for the child stay proposals until the BCBA's plan exists/);
  const { SECTION_EXPECTATIONS } = await import("../eval/rubric.ts");
  const mn = SECTION_EXPECTATIONS["medical-necessity"].join(" ");
  assert.doesNotMatch(mn, /NCR, BST/);
  assert.match(mn, /Behavioral Skills Training, in person, in the family's language, is the BCBA's confirmed practice/);
  for (const dir of ["case-a-mateo", "case-b-sofia"]) {
    const key = JSON.parse(readFileSync(`fixtures/cases/${dir}/key.json`, "utf8")) as { sectionFacts: Record<string, Array<{ id: string; from: string[] }>> };
    const bst = key.sectionFacts["family-caregiver-involvement"].find((fact) => fact.id === "fci-bst");
    assert.deepEqual(bst?.from, ["rules"], `${dir}: BST in person comes from the rules, not a case document`);
  }
});

test("review round 2 (nit 4): the case map's rules name both ways the BCBA's practice reaches the model", () => {
  assert.match(readFileSync("rules/case-map.md", "utf8"), /only from `<standing-instructions>`, or as these rules, the behaviors rules and the whole-assessment rules give it as the BCBA's confirmed default/);
});

test("T2 (owner's decision, 2026-11-28): the BCBA's default thresholds are in the behaviors rules word for word, as the case map's check and the screen hold them", async () => {
  const { DEFAULTS, DEFAULT_THRESHOLDS, THRESHOLDS_DRAFT, thresholdPairs } = await import("../src/shared/case-map-thresholds.ts");
  // What the check allows of each default is what its line says, number and unit.
  for (const threshold of DEFAULTS) {
    const said = thresholdPairs(threshold.text).map((pair) => `${pair.value} ${pair.unit}`);
    for (const allow of threshold.allows) assert.ok(said.includes(`${allow.value} ${allow.unit}`), `${threshold.label}: ${allow.value} ${allow.unit}`);
  }
  const behaviors = readFileSync("rules/behaviors.md", "utf8");
  for (const line of DEFAULT_THRESHOLDS) {
    assert.ok(behaviors.includes(`- ${line}\n`), `rules/behaviors.md lists "${line.slice(0, 50)}…"`);
    assert.ok(THRESHOLDS_DRAFT.includes(line));
  }
  // The thresholds list in the rules has no line the constant lacks.
  const listed = /### Thresholds[\s\S]*?confirmed in the BCBA's questionnaire answers:\n\n((?:- .*\n)+)/.exec(behaviors)?.[1].trim().split("\n") ?? [];
  assert.deepEqual(listed, DEFAULT_THRESHOLDS.map((line) => `- ${line}`));
  assert.doesNotMatch(behaviors, /Take them only from/);
  // Review of T2, finding 2: what is specific to the case comes first.
  assert.match(behaviors, /first to last: a threshold the BCBA's sections give for this child, then one the sources give for this child, then one in `<standing-instructions>`/);
  assert.match(behaviors, /one threshold at a time/);
  assert.doesNotMatch(behaviors, /passive or precursor form/);
  assert.match(behaviors, /^version: 7$/m, "v6: item 157, a primary function proposed and marked [REVIEW] when none meets the bar; v7: item 179, the definition's length");
});

test("T2: the behaviors rules carry the BCBA's confirmed defaults: 8 to 14 behaviors, examples across functions, three non-examples, precursors inside, frequency first, the caregiver's count", () => {
  const behaviors = readFileSync("rules/behaviors.md", "utf8");
  assert.match(behaviors, /The BCBA writes 8 to 14 behaviors/);
  assert.match(behaviors, /Together they cover the functions the behavior may serve/);
  assert.match(behaviors, /\*\*Non-examples\.\*\* Three\. One may be the appropriate alternative the plan will teach/);
  assert.match(behaviors, /never invent one to reach the number/);
  assert.match(behaviors, /never invent an incident to reach the number/);
  assert.match(behaviors, /\*\*Precursors\*\*[^\n]*inside the definition/);
  assert.match(behaviors, /Frequency by default/);
  assert.match(behaviors, /its baseline is the caregiver's count/);
  assert.match(behaviors, /seconds or minutes per incident[^\n]*total minutes per session/);
});

test("T2: the programs rules go with the Plan step's requests only (D26): listed in the README, never with a section", async () => {
  const text = readFileSync("rules/programs.md", "utf8");
  assert.match(text, /^id: programs$/m);
  assert.match(text, /The Plan step's requests load this file in their task/);
  for (const needle of [/about 25 programs/, /4 to 6 steps/, /10 opportunities/, /Crossing the street: 100%/, /10% or 20%/, /written in English/, /One set of goals for all the caregivers/, /functionally equivalent replacement/]) assert.match(text, needle);
  assert.match(readFileSync("rules/README.md", "utf8"), /`programs\.md`/);
  for (const section of ["medical-necessity", "family-caregiver-involvement"] as const) {
    const { prompt, rulesVersions } = await buildPrompt(section, [{ id: "a", title: "A", kind: "text", text: "x" }]);
    assert.equal("programs" in rulesVersions, false, section);
    assert.doesNotMatch(prompt.system + prompt.task, /# Programs: replacements/, section);
  }
});
