import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { GenerateEvent, GenerateOptions, Provider } from "../src/lib/providers/types.ts";
import { mockProvider } from "../src/lib/providers/mock.ts";
import { CaseMapService } from "../src/main/case-map-service.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import { setClientSheet } from "../src/main/client-sheet.ts";
import type { ClientSheet } from "../src/main/deidentify/sheet.ts";
import { prepareTextAssistRequest } from "../src/main/outgoing.ts";
import type { GenerationUpdateEvent } from "../src/shared/api.ts";
import { HBI_INTRO_DRAFT } from "../src/shared/plan.ts";
import { THRESHOLDS_DRAFT } from "../src/shared/case-map-thresholds.ts";
import { assistLines, herLineIndexes, keepsHerLines, numbersAreHers } from "../src/shared/text-assist.ts";
import { testPrivacy, withEngine } from "./privacy-helpers.ts";

/*
 * Complete and Correct on the HBI intro and the map's thresholds (item 157, PR 4; the audit's G9; the owner's decisions of 6 Dec
 * 2026): only the rules and her text are sent, de-identified; the answer is handed back for the open box, never saved; her lines
 * stay word for word. Invented people only.
 */

const RULES = path.join(process.cwd(), "rules");
const SHEET: ClientSheet = {
  client: { firstName: "Mateo", lastName: "Ficticio Gómez", dateOfBirth: "2020-03-14" },
  caregivers: [{ firstName: "Lucía", lastName: "Ficticio", relation: "mother" }],
};

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

test("her lines: blank lines do not count; an answer keeps each line of hers word for word and in order", () => {
  const text = "Line one of hers.\n\n  Our draft line.  \nLine two of hers.";
  assert.deepEqual(assistLines(text), ["Line one of hers.", "Our draft line.", "Line two of hers."]);
  assert.deepEqual(herLineIndexes(text, new Set(["Our draft line."])), [0, 2]);
  assert.equal(keepsHerLines(text, [0, 2], "Line one of hers.\nOur draft line, completed.\nAn added line.\nLine two of hers."), true);
  assert.equal(keepsHerLines(text, [0, 2], "Line one of hers, changed.\nLine two of hers."), false, "changed");
  assert.equal(keepsHerLines(text, [0, 2], "Line one of hers.\nAn added line."), false, "dropped");
  assert.equal(keepsHerLines(text, [0, 2], "Line two of hers.\nLine one of hers."), false, "moved");
});

test("the request: the rules and her text only, de-identified, kept general; a threshold's number stays [MISSING] (D5)", async () => {
  const text = "Following an instruction: within 5 seconds.\nAs Lucía does with Mateo at home.";
  const prepared = await prepareTextAssistRequest({ assist: { target: "map-thresholds", action: "complete", text, hers: [0, 1], correction: null }, rulesDir: RULES, privacy: testPrivacy(SHEET) });
  const body = JSON.stringify(prepared.prompt);
  for (const value of ["Mateo", "Lucía", "Ficticio"]) assert.ok(!body.includes(value), value + " was sent");
  assert.deepEqual(prepared.prompt.sources, [], "no source of the case");
  assert.equal(prepared.prompt.caseMap ?? null, null, "no plan block");
  assert.doesNotMatch(prepared.prompt.task, /<assessment-so-far>|<session-notes>|<standing-instructions>|<bcba-sections>/);
  assert.match(prepared.prompt.task, /Complete request for the BCBA's thresholds for behavior definitions/);
  assert.match(prepared.prompt.task, /Lines 1 and 2 of <current-text> are the BCBA's own words/);
  assert.match(prepared.prompt.task, /keep it general/);
  assert.match(prepared.prompt.task, /leave it \[MISSING: the number the BCBA uses\]/);
  assert.match(prepared.prompt.system, /behaviors/i);
  assert.ok(prepared.rulesVersions.behaviors, "the behaviors' rules are sent");

  const correct = await prepareTextAssistRequest({ assist: { target: "hbi-intro", action: "correct", text: HBI_INTRO_DRAFT, hers: [], correction: "más corto, sin nombrar a Mateo" }, rulesDir: RULES, privacy: testPrivacy(SHEET) });
  assert.match(correct.prompt.task, /Correct request for the BCBA's intro to the Hypothesis Based Interventions/);
  assert.match(correct.prompt.task, /<bcba-request>\nmás corto, sin nombrar a /);
  assert.ok(!JSON.stringify(correct.prompt).includes("Mateo"));
  assert.ok(correct.rulesVersions.plan, "the plan's rules are sent");
});

async function setup(answer: string) {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-text-assist-test-"));
  folders.push(folder);
  let n = 0;
  const cases = new CaseLibrary({ location: async () => ({ folder, isDefault: false }), newId: () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"), log: () => undefined });
  const created = await cases.create({ label: "Invented assist case" });
  assert.ok(created.outcome === "created");
  const caseId = created.case.id;
  await cases.addTextSource(caseId, { type: "cde", text: "Invented CDE notes for Mateo, a child who does not exist." });
  await cases.changeCase(caseId, (data, _folder, now) => ({ save: setClientSheet(data, SHEET, now), value: null }));
  const prompts: GenerateOptions["prompt"][] = [];
  const provider: Provider = {
    ...mockProvider,
    id: "anthropic",
    async *generate(options): AsyncIterable<GenerateEvent> {
      prompts.push(options.prompt);
      yield { type: "status", phase: "writing" };
      yield { type: "text", delta: answer };
      yield { type: "done", complete: true, stopReason: "end_turn", servedModel: options.model, usage: { uncachedInputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, reasoningTokens: null }, attempts: null };
    },
  };
  const service = new CaseMapService({
    cases,
    instructions: { plan: async () => ({ text: "", hbiIntro: null }), saveHbiIntro: async () => true },
    ai: { instructions: { get: async () => "" }, rulesDir: RULES, provider: () => provider, credential: async () => ({ kind: "api-key", apiKey: "test-key-not-real" }), chosenModel: async () => null, rememberProvider: async () => undefined, log: () => undefined },
  });
  const read = async () => {
    const result = await cases.changeCase(caseId, () => ({ save: null, value: null }));
    assert.ok(result.kind === "unchanged" || result.kind === "saved");
    return result.data;
  };
  return { service, caseId, prompts, read };
}

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;
async function drain(ready: Awaited<ReturnType<CaseMapService["prepareTextAssist"]>>): Promise<RunEvent[]> {
  assert.ok(ready.outcome === "ready", "not ready: " + ready.outcome);
  const events: RunEvent[] = [];
  for await (const event of ready.run(new AbortController().signal)) events.push(event);
  return events;
}

test("Complete on the thresholds: the answer comes back for the box, her lines kept; the case and the sources are not sent or changed", async () => {
  await withEngine(async () => {
    const answer = THRESHOLDS_DRAFT + "\n- Aggression: any forceful contact [REVIEW: confirm the threshold], counted after [MISSING: the number the BCBA uses] seconds apart.";
    const { service, caseId, prompts, read } = await setup(answer);
    const before = JSON.stringify(await read());
    const hers = assistLines(THRESHOLDS_DRAFT).map((_line, index) => index);
    const events = await drain(await service.prepareTextAssist(caseId, "anthropic", { target: "map-thresholds", action: "complete", text: THRESHOLDS_DRAFT, hers, correction: null }));
    assert.deepEqual(events.find((event) => event.type === "assist"), { type: "assist", result: { outcome: "ready", text: answer } });
    assert.equal(prompts.length, 1);
    assert.deepEqual(prompts[0].sources, []);
    assert.ok(!JSON.stringify(prompts[0]).includes("Invented CDE notes"), "no source of the case");
    const after = await read();
    assert.equal(JSON.stringify({ ...after, updatedAt: null }), JSON.stringify({ ...JSON.parse(before), updatedAt: null }), "nothing saved");
  });
});

test("an answer that changes a line of hers is not used; a Correct needs her words, and only a Correct takes them", async () => {
  await withEngine(async () => {
    const { service, caseId } = await setup("Her first line, rewritten.\nAn added line.");
    const events = await drain(await service.prepareTextAssist(caseId, "anthropic", { target: "hbi-intro", action: "complete", text: "Her first line.", hers: [0], correction: null }));
    assert.deepEqual(events.find((event) => event.type === "assist"), { type: "assist", result: { outcome: "her-text-changed" } });
    await assert.rejects(service.prepareTextAssist(caseId, "anthropic", { target: "hbi-intro", action: "correct", text: "x", hers: [], correction: null }), /Refused/);
    await assert.rejects(service.prepareTextAssist(caseId, "anthropic", { target: "hbi-intro", action: "complete", text: "x", hers: [], correction: "shorter" }), /Refused/);
    await assert.rejects(service.prepareTextAssist(caseId, "anthropic", { target: "hbi-intro", action: "complete", text: "x", hers: [3], correction: null }), /Refused/);
    await assert.rejects(service.prepareTextAssist(caseId, "anthropic", { target: "plan-instructions", action: "complete", text: "x", hers: [], correction: null }), /Refused/, "her plan instructions stay hers only");
  });
});

test("D5 by code on the thresholds (review of PR 4, S3): a number in a line the AI wrote must be one of hers", async () => {
  const her = "Following an instruction: within 5 seconds.";
  assert.equal(numbersAreHers(her, [0], her + "\nAggression: any forceful contact [REVIEW: confirm], counted after [MISSING: the number the BCBA uses] seconds."), true);
  assert.equal(numbersAreHers(her, [0], her + "\nTask refusal: no start within 5 seconds [REVIEW: confirm]."), true, "her own number");
  assert.equal(numbersAreHers(her, [0], her + "\nAggression: episodes 10 seconds apart [REVIEW: confirm]."), false);
  await withEngine(async () => {
    const { service, caseId } = await setup(her + "\nAggression: episodes 10 seconds apart [REVIEW: confirm].");
    const events = await drain(await service.prepareTextAssist(caseId, "anthropic", { target: "map-thresholds", action: "complete", text: her, hers: [0], correction: null }));
    assert.deepEqual(events.find((event) => event.type === "assist"), { type: "assist", result: { outcome: "number-not-hers" } });
  });
});
