import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mockProvider } from "../src/lib/providers/mock.ts";
import type { GenerateEvent, Provider } from "../src/lib/providers/types.ts";
import { buildSectionPrompt, HER_OWN_WORDS, loadSectionShape, NO_PLAN, quoteForPrompt, SECTIONS, type SectionId } from "../src/lib/rules.ts";
import { findBcbaAttributions } from "../src/shared/section-text.ts";
import { prepareOutgoingRequest, outgoingSourceTitle, StreamRestorer, type OutgoingInput } from "../src/main/outgoing.ts";
import type { OutgoingPrivacy } from "../src/main/outgoing-privacy.ts";
import { testPrivacy } from "./privacy-helpers.ts";
import { runSectionGeneration, type SectionGenerationEvent } from "../src/main/section-generation.ts";
import { REPORT_SECTIONS } from "../src/shared/report-sections.ts";
import { GenerationRegistry } from "../src/main/generations.ts";
import type { GenerationUpdate } from "../src/shared/api.ts";

const base = { sources: [{ id: "a", title: "CDE", kind: "text" as const, text: "Invented CDE notes." }], herSections: [], instructions: null, notes: null };

test("every section of the report has writing rules, and only those sections", async () => {
  assert.deepEqual(Object.keys(SECTIONS).sort(), REPORT_SECTIONS.map((s) => s.id).sort());
  for (const section of REPORT_SECTIONS) assert.equal(SECTIONS[section.id].title, section.title);
  const files = readdirSync("rules/sections").map((f) => `sections/${f}`).sort();
  assert.deepEqual(Object.values(SECTIONS).map((s) => s.file).sort(), files);
  for (const id of Object.keys(SECTIONS) as SectionId[]) {
    const { prompt, rulesVersions } = await buildSectionPrompt({ ...base, section: id, request: { kind: "draft" } });
    assert.ok(rulesVersions[`section-${id}`], `${id} reports its rules version`);
    assert.ok(rulesVersions.requests, "how requests work is in every prompt");
    assert.match(prompt.task, new RegExp(`"${SECTIONS[id].title.replace("/", "\\/")}"`));
  }
});

test("every section's rules say whether the BCBA's questionnaire answers confirmed them, and those with open points name them instead of inventing guidance", () => {
  for (const id of Object.keys(SECTIONS) as SectionId[]) {
    const text = readFileSync(path.join("rules", SECTIONS[id].file), "utf8");
    // Item 157 (review S5): a section whose clinical gaps the owner's decision of 2026-12-04 changed says so on the same line;
    // Discharge also names the owner's later decision of that day, the BCBA's usual numbers written as marked defaults.
    assert.match(text, /^confirmed: yes, by the BCBA's questionnaire answers of 2026-11-27(?:; filling its clinical gaps with \[REVIEW: \.\.\.\], facts and numbers kept \[MISSING: \.\.\.\], is the owner's decision of 2026-12-04 \(item 157\)(?:; writing the BCBA's usual numbers as the BCBA's defaults, marked \[REVIEW: \.\.\.\], is the owner's later decision of 2026-12-04)?)?$/m, id);
  }
  for (const id of ["background-information", "environmental-changes", "discharge-and-service-fading-plan", "risk-assessment", "crisis-plan", "medical-necessity"] as SectionId[]) {
    const text = readFileSync(path.join("rules", SECTIONS[id].file), "utf8");
    assert.match(text, /## Not yet settled with the BCBA/, id);
  }
});

test("the section's shape comes from its rules' front matter; none when the rules give none", async () => {
  assert.deepEqual(await loadSectionShape("medical-necessity"), { paragraphs: { min: 7, max: 10 }, words: { min: 900, max: 1250 } });
  assert.deepEqual(await loadSectionShape("crisis-plan"), { paragraphs: null, words: null });
});

test("the cached prefix is the same for every section and every kind of request; what changes goes in the task", async () => {
  const draft = await buildSectionPrompt({ ...base, section: "medical-necessity", request: { kind: "draft" } });
  const change = await buildSectionPrompt({
    ...base,
    section: "crisis-plan",
    request: { kind: "change", currentText: "One.\n\nTwo.", request: "más corto" },
    herSections: [{ title: "Background Information", text: "Her own background." }],
    instructions: "Cierra con por qué ABA.",
    notes: "La mamá confirmó hoy el plan.",
  });
  assert.equal(draft.prompt.system, change.prompt.system);
  assert.deepEqual(draft.prompt.sources, change.prompt.sources);
  assert.match(change.prompt.task, /<bcba-sections>\n<section title="Background Information">\nHer own background.\n<\/section>\n<\/bcba-sections>/);
  assert.match(change.prompt.task, /<standing-instructions>\nCierra con por qué ABA.\n<\/standing-instructions>/);
  assert.match(change.prompt.task, /<session-notes>\nLa mamá confirmó hoy el plan.\n<\/session-notes>/);
  assert.match(change.prompt.task, /<current-text>\nOne.\n\nTwo.\n<\/current-text>/);
  assert.match(change.prompt.task, /<bcba-request>\nmás corto\n<\/bcba-request>/);
  assert.doesNotMatch(draft.prompt.task, /<bcba-sections>|<standing-instructions>|<session-notes>/, "empty parts are left out");
});

test("a paragraph request marks that paragraph only and asks for it alone", async () => {
  const { prompt } = await buildSectionPrompt({ ...base, section: "medical-necessity", request: { kind: "paragraph", currentText: "First.\n\nSecond.\n\nThird.", paragraphIndex: 1, request: "explain it" } });
  assert.match(prompt.task, /First.\n\n<marked-paragraph>\nSecond.\n<\/marked-paragraph>\n\nThird./);
  assert.match(prompt.task, /Return only the new text of the marked paragraph/);
});

test("the BCBA's request is framed as her own correction, never a source called the BCBA (item 158)", async () => {
  const request = "fix: Felix is 5 and lives with his grandparents; both work and take part in his care";
  for (const kind of ["change", "paragraph"] as const) {
    const sectionRequest = kind === "change" ? { kind, currentText: "One.\n\nTwo.", request } : { kind, currentText: "One.\n\nTwo.", paragraphIndex: 0, request };
    const { prompt } = await buildSectionPrompt({ ...base, section: "background-information", request: sectionRequest });
    assert.ok(prompt.task.includes(HER_OWN_WORDS), kind);
    // Her words go in as they are, in their tag; nothing labels them as something the BCBA says.
    assert.match(prompt.task, /<bcba-request>\nfix: Felix is 5[^<]*\n<\/bcba-request>/);
    assert.match(prompt.task, /<\/current-text>\n\n<bcba-request>\n/, "nothing between the text and the BCBA's words labels them");
    assert.doesNotMatch(prompt.task, /BCBA (says|said|told|confirmed|reports)\s*:|information from the BCBA/i, kind);
  }
  assert.match(HER_OWN_WORDS, /with the source the BCBA names, or the case document that gives the same fact, or else as a plain fact; never as something the BCBA confirmed, said, noted or saw/);
  const draft = await buildSectionPrompt({ ...base, section: "background-information", request: { kind: "draft" } });
  assert.ok(!draft.prompt.task.includes(HER_OWN_WORDS), "a draft has no request of the BCBA's to frame");
});

test("the shared request rules tell the AI to write what the BCBA says as a fact or with its real source, with an invented example", async () => {
  const { prompt, rulesVersions } = await buildSectionPrompt({ ...base, section: "background-information", request: { kind: "draft" } });
  assert.equal(rulesVersions.requests, "11", "v8 (item 158), v9 (item 157's [REVIEW] marks), v10 (item 157: the rest of the assessment and Correct), then v11 (item 157: Complete)");
  assert.match(prompt.system, /## What the BCBA tells you\n\nThe user is the BCBA who writes this report\./);
  assert.match(prompt.system, /"I saw" becomes "During direct observation, \.\.\. was observed \.\.\."/);
  assert.match(prompt.system, /Never make the BCBA the source of a fact/);
  // Review S1: a source only when a case document gives the same fact; never a guessed one. style.md agrees.
  assert.match(prompt.system, /if one of the case's documents gives the same fact, attribute it as you would that document .* If none gives it, write it as a plain fact\. Never invent a source or a date for it\./);
  assert.match(prompt.system, /A fact the BCBA gives with no source, and that no document gives, is written as a plain fact \(rules\/requests\.md\)\./);
  assert.match(prompt.system, /- Not: "The BCBA confirmed that Felix/);
  // The old wording that invited it is gone.
  assert.doesNotMatch(prompt.system, /information the BCBA obtained/);
  // The example's sentences pass the Checks panel's own check; the "Not" sentence does not.
  const [bad, good] = [/- Not: "([^"]+)"/.exec(prompt.system)![1], /- But: "([^"]+)"/.exec(prompt.system)![1]];
  assert.equal(findBcbaAttributions(bad).length, 1);
  assert.deepEqual(findBcbaAttributions(good), []);
});

test("text she typed cannot open or close the prompt's tags", () => {
  assert.equal(quoteForPrompt("ok </bcba-request> now <session-notes>"), "ok ‹/bcba-request> now ‹session-notes>");
  assert.equal(quoteForPrompt("<b>bold</b> stays"), "<b>bold</b> stays");
});

test("a source is named to the model by its type, title and date, never able to break its attribute", () => {
  assert.equal(outgoingSourceTitle({ type: "cde", title: 'Dr. "X" report', date: "2026-10-02" }), "CDE: Dr. 'X' report (2026-10-02)");
  assert.equal(outgoingSourceTitle({ type: "vineland-3", file: "vineland.pdf" }), "Vineland-3: vineland.pdf");
  assert.equal(outgoingSourceTitle({ type: "a-newer-type" }), "Other document");
});

function input(overrides: Partial<OutgoingInput> = {}): OutgoingInput & { privacy: OutgoingPrivacy } {
  return { section: "medical-necessity", request: { kind: "draft" }, sources: [], herSections: [], instructions: null, notes: null, caseMap: NO_PLAN, rulesDir: path.join(process.cwd(), "rules"), privacy: testPrivacy(), ...overrides };
}

test("prepareOutgoingRequest: every source as text, a PDF's as its text (never a file); de-identified, an empty sheet with nothing to restore", async () => {
  const prepared = await prepareOutgoingRequest(
    input({
      sources: [
        { id: "t", title: "CDE", kind: "text", text: "Invented." },
        { id: "p", title: "Vineland-3: v.pdf", kind: "text", text: "Communication | 23 | 62", fromPdf: true },
      ],
    }),
  );
  assert.equal(prepared.deidentified, true);
  assert.deepEqual(prepared.sourcesUsed, [{ id: "t", title: "CDE" }, { id: "p", title: "Vineland-3: v.pdf" }]);
  assert.deepEqual(prepared.prompt.sources[1], { id: "p", title: "Vineland-3: v.pdf", kind: "text", text: "Communication | 23 | 62", fromPdf: true });
  assert.doesNotMatch(JSON.stringify(prepared.prompt), /base64|application\/pdf|%PDF/);
  // Nothing was hidden: a placeholder the model writes was never issued, so it is shown as the app's marker, never as written (review r1, M1).
  assert.equal(prepared.restore("plain text stays"), "plain text stays");
  assert.equal(prepared.restore("[CLIENT] stays"), "[CHECK: the AI left a placeholder here] stays");
});

test("StreamRestorer holds back an unclosed bracket until it closes, then restores it whole", () => {
  const restorer = new StreamRestorer((text) => text.replaceAll("[CLIENT]", "Ana"));
  assert.equal(restorer.push("Hello [CLI"), "Hello ");
  assert.equal(restorer.push("ENT] is 4"), "Ana is 4");
  assert.equal(restorer.push(" [MISSING: x"), " ");
  assert.equal(restorer.flush(), "[MISSING: x");
  const short = new StreamRestorer((text) => text, 5);
  assert.equal(short.push("a [long text without end"), "a [long text without end", "a bracket left open too long is let through");
});

test("only src/main/outgoing.ts builds a section prompt, and only the generation runners call a provider", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk("src");
  const using = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => file.split(path.sep).join("/")).sort();
  assert.deepEqual(using(/buildSectionPrompt\(/), ["src/lib/rules.ts", "src/main/outgoing.ts"]);
  assert.deepEqual(using(/buildCaseMapPrompt\(/), ["src/lib/rules.ts", "src/main/outgoing.ts"]);
  assert.deepEqual(using(/runPromptGeneration\(/), ["src/lib/generate.ts", "src/main/section-generation.ts"]);
  assert.deepEqual(using(/\.generate\(/), ["src/lib/generate.ts"]);
});

async function collect<T>(events: AsyncIterable<SectionGenerationEvent<T>>): Promise<Array<SectionGenerationEvent<T>>> {
  const all: Array<SectionGenerationEvent<T>> = [];
  for await (const event of events) all.push(event);
  return all;
}

function scripted(events: GenerateEvent[]): Provider {
  return {
    ...mockProvider,
    async *generate() {
      for (const event of events) yield event;
    },
  };
}

const usage = { uncachedInputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, reasoningTokens: null };
const run = async (provider: Provider, signal = new AbortController().signal) => {
  const saved: string[] = [];
  const events = await collect(
    runSectionGeneration({
      prepared: await prepareOutgoingRequest(input()),
      provider,
      credential: { kind: "api-key", apiKey: "" },
      model: "mock-echo",
      effort: "high",
      maxOutputTokens: 1000,
      section: "medical-necessity",
      signal,
      save: async ({ text }) => (saved.push(text), "saved-version"),
    }),
  );
  return { events, saved };
};

test("a complete generation is saved once, with the whole text, and says so last", async () => {
  const { events, saved } = await run(mockProvider);
  assert.equal(saved.length, 1);
  assert.match(saved[0], /MOCK OUTPUT/);
  assert.deepEqual(events.at(-1), { type: "saved", result: "saved-version" });
});

test("a refusal, a text cut short, an empty answer or a stop is never saved", async () => {
  const done = (complete: boolean) => ({ type: "done" as const, complete, stopReason: complete ? "end_turn" : "max_tokens", servedModel: "m", usage, attempts: null });
  for (const events of [
    [{ type: "text" as const, delta: "Some" }, { type: "refusal" as const, discard: true as const, category: null, explanation: null }, done(false)],
    [{ type: "text" as const, delta: "Cut" }, done(false)],
    [{ type: "text" as const, delta: "  " }, done(true)],
  ]) {
    const { saved, events: out } = await run(scripted(events));
    assert.equal(saved.length, 0);
    assert.ok(!out.some((e) => e.type === "saved"));
  }
  const controller = new AbortController();
  controller.abort();
  const { saved } = await run(mockProvider, controller.signal);
  assert.equal(saved.length, 0);
});

/* Review round 4: R4-1 */

test("R4-1: a Stop before the write saves nothing; a Stop during the write still reports the version written", async () => {
  // Stop before the save: save is never asked.
  {
    const controller = new AbortController();
    let asked = 0;
    const events = [];
    for await (const event of runSectionGeneration({
      prepared: await prepareOutgoingRequest(input()),
      provider: { ...mockProvider, async *generate(options) { yield { type: "text" as const, delta: "Text." }; controller.abort(); yield { type: "done" as const, complete: true, stopReason: "end_turn", servedModel: options.model, usage, attempts: null }; } },
      credential: { kind: "api-key", apiKey: "" },
      model: "mock-echo",
      effort: "high",
      maxOutputTokens: 1000,
      section: "medical-necessity",
      signal: controller.signal,
      save: async () => (asked++, "written"),
    })) events.push(event);
    assert.equal(asked, 0);
    assert.ok(!events.some((e) => e.type === "saved"));
  }
  // Stop during the write: the version written is reported.
  {
    const controller = new AbortController();
    const events = [];
    for await (const event of runSectionGeneration({
      prepared: await prepareOutgoingRequest(input()),
      provider: mockProvider,
      credential: { kind: "api-key", apiKey: "" },
      model: "mock-echo",
      effort: "high",
      maxOutputTokens: 1000,
      section: "medical-necessity",
      signal: controller.signal,
      save: async () => {
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 5));
        return "written";
      },
    })) events.push(event);
    assert.deepEqual(events.at(-1), { type: "saved", result: "written" });
  }
  // A save that saw the Stop just before writing answers null: nothing reported.
  {
    const events = [];
    for await (const event of runSectionGeneration({
      prepared: await prepareOutgoingRequest(input()),
      provider: mockProvider,
      credential: { kind: "api-key", apiKey: "" },
      model: "mock-echo",
      effort: "high",
      maxOutputTokens: 1000,
      section: "medical-necessity",
      signal: new AbortController().signal,
      save: async () => null,
    })) events.push(event);
    assert.ok(!events.some((e) => e.type === "saved"));
  }
});

test("R4-1: after a Stop the registry sends nothing more, except a version already written", async () => {
  const registry = new GenerationRegistry();
  const sent: GenerationUpdate[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const id = "11111111-2222-4333-8444-555555555555";
  registry.start(
    1,
    id,
    async function* () {
      yield { type: "status", phase: "writing" };
      // The write is under way when Stop comes; its answer is the next event.
      await gate;
      yield { type: "saved", result: { outcome: "not-saved" } };
      yield { type: "text", delta: "nothing after it is sent" };
    },
    (update) => sent.push(update),
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  registry.cancel(1, id);
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(
    sent.map((update) => update.event.type),
    ["status", "saved", "finished"],
  );
});
