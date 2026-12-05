import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { mapUsedOf, type PlanBlockInput } from "../src/lib/plan-block.ts";
import { buildCaseMapPrompt, buildSectionPrompt, NO_PLAN, type SectionId } from "../src/lib/rules.ts";
import { createAnthropicProvider } from "../src/lib/providers/anthropic.ts";
import { CHATGPT_TASK_PREAMBLE, createOpenAIProvider, responsesRequest } from "../src/lib/providers/openai.ts";
import { addMapItem, approveMapPart, planBlockInput, saveMapItem } from "../src/main/case-map.ts";
import { prepareOutgoingRequest } from "../src/main/outgoing.ts";
import type { ClientSheet } from "../src/shared/client-sheet.ts";
import { collect, options, sseResponse, stubFetch } from "./helpers.ts";
import { testPrivacy } from "./privacy-helpers.ts";

/* The accepted plan block of section requests (the Plan step's PR 4). Invented data only: a child who does not exist. */

const T1 = "2026-11-28T10:00:00.000Z";
const T2 = "2026-11-28T11:00:00.000Z";
type Data = { updatedAt: string; caseMap?: never };

test("plan block input: the behaviors' names only while the version shown is the one she approved, and nothing else of the map", () => {
  let data = { updatedAt: T1 } as Data;
  const added = addMapItem(data, "behaviors", "items", { name: { value: "Spitting", check: null }, definition: { value: "Any instance in which Lia expels saliva.", check: null } }, null, T1);
  data = added.data as Data;
  assert.equal(planBlockInput(data).behaviors, null, "typed, not approved");
  data = approveMapPart(data, "behaviors", added.version, T1) as Data;
  const input = planBlockInput(data);
  assert.deepEqual(input.behaviors, { version: added.version, names: [{ id: "beh-1", name: "Spitting" }] }, "the name only: no definition, no quote");
  assert.deepEqual(Object.keys(input).sort(), ["abc", "behaviors", "functions", "plan", "weeklyHours"]);
  assert.deepEqual(input.functions, [{ id: "beh-1", primary: [], secondary: [] }], "the functions, for Assessments Conducted only");
  assert.deepEqual(input.abc?.examples, []);
  assert.equal(input.weeklyHours?.hours, null);
  const edited = saveMapItem(data, "behaviors", "items", "beh-1", { name: { value: "Spitting at peers", check: null } }, null, T2);
  assert.ok(edited !== null && typeof edited === "object" && "data" in edited);
  assert.equal(planBlockInput(edited.data).behaviors, null, "an edit after approval waits for her approval again");
});

const SHEET: ClientSheet = { client: { firstName: "Mateo", lastName: "Ficticio Gómez", nicknames: ["Teo"], dateOfBirth: "2020-03-14" }, caregivers: [{ firstName: "Lucía", lastName: "Ficticio", relation: "mother" }], schools: [], addresses: [], phones: [], ids: [] };

test("review of PR 4, M1: map text the block never sends adds nothing to the screen before sending, nor to the request's record", async () => {
  let data = { updatedAt: T1 } as Data;
  const role = "Mother Lucía; works nights with Mr. Quenthorpe Valdavia at Teodora Mateosa Market";
  const caregiver = addMapItem(data, "caregivers", "items", { role: { value: role, check: null } }, null, T1);
  data = approveMapPart(caregiver.data as Data, "caregivers", caregiver.version, T1) as Data;
  const behavior = addMapItem(data, "behaviors", "items", { name: { value: "Spitting", check: null } }, null, T1);
  data = approveMapPart(behavior.data as Data, "behaviors", behavior.version, T1) as Data;
  const privacy = testPrivacy(SHEET, new Date("2026-12-02T12:00:00Z"));
  const prepared = await prepareOutgoingRequest({ section: "medical-necessity", request: { kind: "draft" }, sources: [{ id: "src-cde", title: "CDE", kind: "text", text: "Invented evaluation notes." }], herSections: [], instructions: null, notes: null, caseMap: planBlockInput(data), rulesDir: path.join(process.cwd(), "rules"), privacy });
  assert.ok(!(prepared.prompt.caseMap ?? "").includes("Quenthorpe"), "the role is not in the block");
  const found = privacy.foundValues.map((value) => value.value);
  for (const value of ["Lucía", "Quenthorpe", "Valdavia", "Mateosa", "Teodora"]) assert.ok(!found.some((text) => text.includes(value)), `${value}: found in text that is never sent`);
  assert.equal(privacy.listedForReview, 0, "nothing listed for the BCBA's review from unsent text");
  assert.ok(!privacy.listedTexts.some((text) => text.includes("Quenthorpe")), "the unsent role is not among the texts the request de-identified");
});

const SECTION_BASE = { sources: [{ id: "src-cde", title: "CDE: invented evaluation", kind: "text" as const, text: "Invented CDE notes." }], herSections: [], instructions: null, notes: null };
const WITH_BEHAVIORS: PlanBlockInput = { behaviors: { version: 3, names: [{ id: "beh-1", name: "Spitting" }] }, plan: { started: false } };

test("section prompts: every section gets the same rules and sources before its own accepted plan block; one section's requests all get the same block", async () => {
  const caseMap = WITH_BEHAVIORS;
  const sections: SectionId[] = ["background-information", "medical-necessity", "crisis-plan"];
  const prompts = await Promise.all([
    ...sections.map((section) => buildSectionPrompt({ ...SECTION_BASE, section, request: { kind: "draft" }, caseMap })),
    buildSectionPrompt({ ...SECTION_BASE, section: "risk-assessment", request: { kind: "consistency", currentText: "One.", ownText: null, herRequest: null }, caseMap }),
    buildSectionPrompt({ ...SECTION_BASE, section: "risk-assessment", request: { kind: "improve", currentText: "One." }, caseMap }),
  ]);
  const [first] = prompts;
  assert.match(first.prompt.caseMap ?? "", /^The BCBA's accepted plan, rendered by the app, as section 3 Background Information gets it/);
  assert.doesNotMatch(first.prompt.caseMap ?? "", /<behaviors|<case-map>/, "no part of the map is sent");
  assert.equal(new Set(prompts.slice(0, 3).map((built) => built.prompt.caseMap)).size, 3, "each section its own block");
  const [, , crisis, consistency, improve] = prompts;
  assert.notEqual(crisis.prompt.caseMap, consistency.prompt.caseMap);
  assert.equal(consistency.prompt.caseMap, improve.prompt.caseMap, "one section: the same block for every kind of request");
  for (const built of prompts) {
    assert.equal(built.prompt.system, first.prompt.system, "the cached prefix is the same for every section");
    assert.deepEqual(built.prompt.sources, first.prompt.sources);
    assert.ok(!built.prompt.task.includes("<accepted-plan"), "the block is never in the task");
    assert.deepEqual(built.mapUsed, mapUsedOf(caseMap));
  }
  assert.deepEqual(mapUsedOf(caseMap), [{ part: "behaviors", version: 3 }]);
  const none = await buildSectionPrompt({ ...SECTION_BASE, section: "crisis-plan", request: { kind: "draft" } });
  assert.match(none.prompt.caseMap ?? "", /Plan: nothing accepted yet/, "no plan yet: the block still goes, saying so");
  assert.deepEqual(none.mapUsed, mapUsedOf(NO_PLAN));
  const map = await buildCaseMapPrompt({ kind: "map-facts", sources: [], herSections: [], herMap: null, instructions: null, notes: null, mapFacts: null, format: "json-schema", repair: null });
  assert.equal(map.prompt.caseMap, undefined, "the map's own requests carry no block");
});

const MAP_TEXT = "<accepted-plan>\nINVENTED PLAN\n</accepted-plan>";
const withMap = (credential = options("m").credential) => ({ ...options("m"), credential, prompt: { ...options("m").prompt, caseMap: MAP_TEXT } });

test("Claude: system ▼ | sources ▼ | plan block ▼ | task — three breakpoints of the four it takes", async () => {
  const { fetchStub, calls } = stubFetch(() =>
    sseResponse([
      ["message_start", { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null, stop_details: null }, usage: { output_tokens: 1 } }],
      ["message_stop", { type: "message_stop" }],
    ]),
  );
  await collect(createAnthropicProvider({ fetch: fetchStub }), withMap());
  const body = calls[0].body!;
  const system = body.system as Array<Record<string, unknown>>;
  const content = (body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
  const cache = { type: "ephemeral", ttl: "1h" };
  assert.deepEqual(system[0].cache_control, cache);
  assert.equal(content.at(-1)!.text, "SECTION RULES AND REQUEST");
  assert.equal(content.at(-1)!.cache_control, undefined, "the task is never cached");
  assert.equal(content.at(-2)!.text, MAP_TEXT);
  assert.deepEqual(content.at(-2)!.cache_control, cache, "the plan block is the third breakpoint");
  assert.equal(content.at(-3)!.type, "text", "the sources (sent as text since T9) come before it, the last one marked");
  assert.deepEqual(content.at(-3)!.cache_control, cache);
  assert.equal(content.filter((block) => block.cache_control).length + 1, 3);
});

test("OpenAI with a key: developer rules ▼ | user sources ▼ | user plan block ▼ | user task — three explicit breakpoints", () => {
  const body = responsesRequest(withMap());
  const input = body.input as unknown as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  assert.deepEqual(input.map((message) => message.role), ["developer", "user", "user", "user"]);
  const marked = input.flatMap((message, index) => message.content.filter((part) => part.prompt_cache_breakpoint).map(() => index));
  assert.deepEqual(marked, [0, 1, 2], "rules, sources, plan block; never the task");
  assert.deepEqual(input[2].content, [{ type: "input_text", text: MAP_TEXT, prompt_cache_breakpoint: { mode: "explicit" } }]);
  assert.equal(input[3].content[0].text, "SECTION RULES AND REQUEST");
  assert.deepEqual(body.prompt_cache_options, { mode: "explicit", ttl: "30m" });
});

test("ChatGPT sign-in: developer rules | user sources, the latest user message; the section's plan block and the task in instructions", () => {
  const body = responsesRequest(withMap({ kind: "chatgpt", accessToken: "not-a-real-token" }));
  const input = body.input as unknown as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  assert.deepEqual(input.map((message) => message.role), ["developer", "user"], "the implicit cache ends with the sources, the same for every section");
  assert.ok(!JSON.stringify(input).includes("INVENTED PLAN"));
  assert.ok(!JSON.stringify(body).includes("prompt_cache_breakpoint"));
  assert.equal(String(body.instructions), `${CHATGPT_TASK_PREAMBLE}\n\n${MAP_TEXT}\n\nSECTION RULES AND REQUEST`);
  // A request without a block (the map's own, the judge) keeps the old layout.
  const without = responsesRequest({ ...options("m"), credential: { kind: "chatgpt", accessToken: "not-a-real-token" } });
  assert.equal((without.input as unknown[]).length, 2);
});

test("OpenAI with a key: pre-warming writes the plan block with the rules and the sources", async () => {
  const { fetchStub, calls } = stubFetch(() => new Response(JSON.stringify({ id: "r", object: "response", model: "m", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } }), { headers: { "content-type": "application/json" } }));
  await createOpenAIProvider({ fetch: fetchStub }).prewarm(withMap());
  const input = calls[0].body!.input as Array<{ content: Array<{ text?: string }> }>;
  assert.equal(input.length, 3);
  assert.equal(input[2].content[0].text, MAP_TEXT);
});
