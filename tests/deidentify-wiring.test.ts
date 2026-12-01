/*
 * The wiring of de-identification into every request (T9, PR 4): an exact round trip, the cached prefix byte for byte the same
 * across requests of one case, prose restored as it streams (a placeholder split across pieces included), the checks of a JSON
 * answer in placeholder form, and fail closed: nothing is sent when de-identification fails, times out, crashes or meets raw
 * text, or when a PDF has not been read. Invented data only.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { checkPlanAnswer, parsePlanAnswer, type PlanCheckContext } from "../src/lib/plan-extraction.ts";
import { checkMapAnswer, parseMapAnswer } from "../src/lib/case-map-extraction.ts";
import { mockProvider } from "../src/lib/providers/mock.ts";
import type { GenerateEvent, Provider } from "../src/lib/providers/types.ts";
import { DeidentifyThread, type ClientSheet } from "../src/main/deidentify/index.ts";
import { newCaseData } from "../src/main/case-file.ts";
import { prepareMapRequest, prepareOutgoingRequest, outgoingSourcesOf, StreamRestorer, type OutgoingSource } from "../src/main/outgoing.ts";
import { INVENTED_MARK, OutgoingPrivacy, PrivacyFailure, setDeidentifyEngine } from "../src/main/outgoing-privacy.ts";
import { numbersIn } from "../src/lib/case-map-extraction.ts";
import { PDF_TEXT_EXTRACTOR } from "../src/main/pdf-sources.ts";
import { runSectionGeneration } from "../src/main/section-generation.ts";
import { bodyText, sendCaptured } from "./payload-sweep.ts";
import { failingEngine, testPrivacy, withEngine } from "./privacy-helpers.ts";

const RULES = path.join(process.cwd(), "rules");
const TODAY = new Date("2026-11-30T12:00:00Z");
const SHEET: ClientSheet = {
  client: { firstName: "Mateo", lastName: "Ficticio Gómez", nicknames: ["Teo"], dateOfBirth: "2020-03-14" },
  caregivers: [
    { firstName: "Lucía", lastName: "Ficticio", relation: "mother" },
    { firstName: "Andrés", lastName: "Ficticio", relation: "father" },
  ],
  schools: ["José Martí Elementary School"],
  addresses: ["4471 SW 12th Terrace, Apt 3, Miami, FL 33135"],
  phones: ["(305) 555-0142"],
  ids: ["9876543210"],
};
const VALUES = ["Mateo", "Ficticio", "Gómez", "Lucía", "Andrés", "4471", "33135", "Miami", "9876543210", "555-0142", "03/14/2020", "Martí"];

const SOURCE = [
  "Parent interview, invented. Client: Mateo Ficticio Gómez (Teo), DOB 03/14/2020, Medicaid ID 9876543210.",
  "Lives with his mother Lucía Ficticio and his father Andrés Ficticio at 4471 SW 12th Terrace, Apt 3, Miami, FL 33135; phone (305) 555-0142.",
  "He attends José Martí Elementary School. [CHECK: the school's schedule] Teo's teacher says Mateo's tantrums last 4 minutes.",
  "Vineland-3 | Communication | 68 | 2 | Low",
].join("\n");
const NOTES = "Lucía confirmed today that Andrés works nights; Mateo sleeps at 8 PM.";

const sources = (): OutgoingSource[] => [{ id: "6f1c2a3e-0b1d-4c55-9a1e-111111111111", title: "Parent interview: Mateo Ficticio (2026-11-02)", kind: "text", text: SOURCE }];

function echo(text: string, sizes: readonly number[]): Provider {
  return {
    ...mockProvider,
    async *generate(): AsyncIterable<GenerateEvent> {
      let at = 0;
      for (let i = 0; at < text.length; i++) {
        const size = sizes[i % sizes.length];
        yield { type: "text", delta: text.slice(at, at + size) };
        at += size;
      }
      yield { type: "done", complete: true, stopReason: "end_turn", servedModel: "mock", usage: { uncachedInputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, reasoningTokens: null }, attempts: null };
    },
  };
}

async function streamBack(prepared: Awaited<ReturnType<typeof prepareOutgoingRequest>>, sent: string, sizes: readonly number[]): Promise<string> {
  let saved = "";
  for await (const event of runSectionGeneration({
    prepared,
    provider: echo(sent, sizes),
    credential: { kind: "api-key", apiKey: "test-key-not-real" },
    model: "mock",
    effort: "high",
    maxOutputTokens: 1000,
    section: "medical-necessity",
    signal: new AbortController().signal,
    save: async ({ text }) => {
      saved = text;
      return null;
    },
  }))
    void event;
  return saved;
}

test("round trip: what was sent, echoed back in pieces of every size and restored, is the input byte for byte", async () => {
  const currentText = "Mateo hits his sister when Lucía asks him to stop.\n\nAndrés reports two episodes a day at 4471 SW 12th Terrace.";
  const request = "di que Lucía trabaja de noche y que Mateo duerme a las 8";
  const prepared = await prepareOutgoingRequest({ section: "medical-necessity", request: { kind: "change", currentText, request }, sources: sources(), herSections: [{ title: "Background Information", text: currentText }], instructions: "Siempre di el nombre de Mateo completo.", notes: NOTES, rulesDir: RULES, privacy: testPrivacy(SHEET, TODAY) });
  assert.equal(prepared.deidentified, true);
  const body = JSON.stringify(prepared.prompt);
  for (const value of VALUES) assert.ok(!body.includes(value), value + " was sent");
  const sentSource = prepared.prompt.sources[0].text;
  assert.notEqual(sentSource, SOURCE);
  for (const sizes of [[1], [2], [3, 1, 7], [5, 11, 2], [40], [sentSource.length]]) assert.equal(await streamBack(prepared, sentSource, sizes), SOURCE, "pieces of " + sizes.join(","));
  // The notes and her words, sent inside the task, come back the same.
  const sentNotes = /<session-notes>\n([\s\S]*?)\n<\/session-notes>/u.exec(prepared.prompt.task)![1];
  assert.equal(await streamBack(prepared, sentNotes, [3]), NOTES);
  const sentRequest = /<her-request>\n([\s\S]*?)\n<\/her-request>/u.exec(prepared.prompt.task)![1];
  assert.equal(await streamBack(prepared, sentRequest, [1, 4]), request);
});

test("round trip, JSON: a map as sent, echoed back as JSON and restored string by string, is the input", async () => {
  const herMap = { caregivers: { items: [{ id: "6f1c2a3e-0b1d-4c55-9a1e-222222222222", role: { value: "Mother: Lucía Ficticio", check: null }, availability: "Mateo's mother works at 4471 SW 12th Terrace" }] }, dob: "03/14/2020", medicaid: "9876543210" };
  const privacy = testPrivacy(SHEET, TODAY);
  const prepared = await prepareMapRequest({ kind: "map-facts", sources: sources(), herSections: [], herMap: JSON.stringify(herMap), instructions: null, notes: null, mapFacts: null, format: "plain-json", repair: null, rulesDir: RULES, privacy });
  const sent = /<her-map>\n([\s\S]*?)\n<\/her-map>/u.exec(prepared.prompt.task)![1];
  for (const value of VALUES) assert.ok(!sent.includes(value), value + " was sent");
  assert.ok(sent.includes("6f1c2a3e-0b1d-4c55-9a1e-222222222222"), "the app's ids are sent as they are");
  assert.deepEqual(privacy.restoreInPlace(JSON.parse(sent)), herMap);
});

test("streamed prose: a placeholder split anywhere across two pieces restores as the whole text does", async () => {
  const privacy = testPrivacy(SHEET, TODAY);
  const sent = await privacy.text("Mateo, Lucía Ficticio and Andrés live at 4471 SW 12th Terrace. Teo's DOB: 03/14/2020.");
  const variants = [sent, sent.replace("[CLIENT]", "[[CLIENT]]"), sent.replace("[CLIENT]", "\\[CLIENT\\]"), sent.replace("[CLIENT]", "{CLIENT}"), sent.replace("[CLIENT]", "[CLIENT]'s"), sent.replace("[CLIENT]", "[Client]"), sent + " [CHECK: [CLIENT]] [MISSING: x"];
  for (const text of variants) {
    const whole = privacy.restore(text);
    for (let cut = 0; cut <= text.length; cut++) {
      const restorer = new StreamRestorer((t) => privacy.restore(t));
      const shown = restorer.push(text.slice(0, cut)) + restorer.push(text.slice(cut)) + restorer.flush();
      assert.equal(shown, whole, JSON.stringify(text) + " cut at " + cut);
    }
    // And one character at a time.
    const restorer = new StreamRestorer((t) => privacy.restore(t));
    let shown = "";
    for (const char of text) shown += restorer.push(char);
    assert.equal(shown + restorer.flush(), whole, JSON.stringify(text) + " one character at a time");
  }
  assert.ok(privacy.restore(sent).startsWith("Mateo, Lucía Ficticio and Andrés"));
});

test("cache: two requests of one case send byte-identical system and source blocks, on every route", async () => {
  const one = await prepareOutgoingRequest({ section: "medical-necessity", request: { kind: "draft" }, sources: sources(), herSections: [], instructions: null, notes: null, rulesDir: RULES, privacy: testPrivacy(SHEET, TODAY) });
  // Another kind of request, whose task names other values first (Andrés, the phone): the sources' placeholders do not move.
  const two = await prepareOutgoingRequest({ section: "crisis-plan", request: { kind: "change", currentText: "Andrés called from (305) 555-0142.", request: "Add Valeria." }, sources: sources(), herSections: [{ title: "Background Information", text: "Andrés Ficticio, father." }], instructions: "Andrés first.", notes: "Andrés.", rulesDir: RULES, privacy: testPrivacy(SHEET, TODAY) });
  assert.equal(one.prompt.system, two.prompt.system);
  assert.deepEqual(one.prompt.sources, two.prompt.sources);
  const bodies = await Promise.all([sendCaptured(one), sendCaptured(two)]);
  for (const route of ["claude", "openai", "chatgpt"]) {
    const [a, b] = bodies.map((list) => JSON.parse(list.find((x) => x.route === route)!.body) as Record<string, unknown>);
    if (route === "claude") {
      assert.deepEqual(a.system, b.system);
      const first = (body: Record<string, unknown>) => ((body.messages as Array<{ content: unknown[] }>)[0].content as unknown[]).slice(0, -1);
      assert.deepEqual(first(a), first(b), "the source blocks before the task");
    } else {
      const input = (body: Record<string, unknown>) => (body.input as Array<{ role: string; content: unknown }>).filter((m) => m.role !== "user" || !JSON.stringify(m.content).includes("Draft request") && !JSON.stringify(m.content).includes("Change request"));
      assert.deepEqual(input(a).slice(0, 2), input(b).slice(0, 2), route + ": the rules and the sources");
    }
  }
  // An edited sheet changes what the sources send, as it should.
  const edited = await prepareOutgoingRequest({ section: "medical-necessity", request: { kind: "draft" }, sources: sources(), herSections: [], instructions: null, notes: null, rulesDir: RULES, privacy: testPrivacy({ ...SHEET, other: ["Vineland"] }, TODAY) });
  assert.notDeepEqual(edited.prompt.sources, one.prompt.sources);
  assert.ok(bodyText(bodies[0][0].body).length > 0);
});

test("an empty client sheet still sends, de-identified with the patterns alone: nothing of the sheet to hide", async () => {
  const privacy = testPrivacy({ client: {} }, TODAY);
  const prepared = await prepareOutgoingRequest({ section: "medical-necessity", request: { kind: "draft" }, sources: [{ id: "a", title: "Notes", kind: "text", text: "Mateo was seen on 11/02/2026. Call (305) 555-0142." }], herSections: [], instructions: null, notes: null, rulesDir: RULES, privacy });
  assert.equal(prepared.deidentified, true);
  assert.match(prepared.prompt.sources[0].text, /^Mateo was seen on 11\/02\/2026\. Call \[PHONE 1\]\.$/u, "no sheet: the name is sent; a phone pattern is still hidden");
});

test("fail closed: an engine that fails or times out, a thread that crashes, raw text: the request is not prepared, and says why", async () => {
  const input = (privacy: OutgoingPrivacy, text = SOURCE) => ({ section: "medical-necessity" as const, request: { kind: "draft" as const }, sources: [{ id: "a", title: "Notes", kind: "text" as const, text }], herSections: [], instructions: null, notes: null, rulesDir: RULES, privacy });
  await withEngine(async () => {
    await assert.rejects(prepareOutgoingRequest(input(OutgoingPrivacy.open(SHEET))), (error: unknown) => error instanceof PrivacyFailure && error.code === "deidentify_failed");
  }, failingEngine(new Error("De-identification took longer than 30000 ms; the thread was ended.")));
  // The real thread: one that never answers (its time limit) and one that crashes.
  for (const script of ["./deidentify-slow-thread.ts", "./deidentify-crash-thread.ts"]) {
    const undo = setDeidentifyEngine((sheet, options) => new DeidentifyThread(sheet, options, { script: new URL(script, import.meta.url), timeoutMs: 300 }));
    try {
      const privacy = OutgoingPrivacy.open(SHEET);
      await assert.rejects(prepareOutgoingRequest(input(privacy)), (error: unknown) => error instanceof PrivacyFailure && error.code === "deidentify_failed", script);
      await privacy.close();
    } finally {
      undo();
    }
  }
  // Raw or encoded text: refused whole, with its reason; the screen asks her to paste it as normal text.
  await assert.rejects(prepareOutgoingRequest(input(testPrivacy(SHEET), '<span class="name">Mateo</span> Ficticio')), (error: unknown) => error instanceof PrivacyFailure && error.code === "raw_input" && /raw or encoded/u.test(error.message));
  // A sheet value across the marked paragraph's break: the paragraph cannot be sent apart, so nothing is sent (never its halves).
  await assert.rejects(
    prepareOutgoingRequest({ ...input(testPrivacy(SHEET, TODAY)), request: { kind: "paragraph", currentText: "First paragraph.\n\nFicti-\n\ncio was seen.\n\nLast.", paragraphIndex: 1, request: "shorter" } }),
    (error: unknown) => error instanceof PrivacyFailure && error.code === "deidentify_failed",
  );
  // A PDF not read yet (its reading failed or has not run): nothing is sent.
  const data = newCaseData({ id: "6f1c2a3e-0b1d-4c55-9a1e-999999999999", label: "Invented", clientAge: null, now: TODAY });
  const unread = { ...data, sources: [{ id: "6f1c2a3e-0b1d-4c55-9a1e-888888888888", kind: "pdf" as const, type: "vineland-3", file: "v.pdf", bytes: 10, addedAt: TODAY.toISOString(), updatedAt: TODAY.toISOString() }] };
  assert.throws(() => outgoingSourcesOf(unread as never, PDF_TEXT_EXTRACTOR), (error: unknown) => error instanceof PrivacyFailure && error.code === "pdf_not_read");
});

test("JSON checks in placeholder form: a quote is found as sent, a placeholder the model invents or garbles is a problem to repair", async () => {
  const privacy = testPrivacy(SHEET, TODAY);
  const sent = await privacy.text(SOURCE);
  const quote = sent.split("\n")[1].slice(0, 60);
  const real = SOURCE.split("\n")[1].slice(0, 30);
  const context = { sources: [{ id: "s", title: "Interview", text: sent }], sections: [], notes: "", settingIds: new Set<string>(), placeholders: (text: string) => privacy.unrestored(text).map((u) => u.text) };
  const none = () => ({ value: "", refs: [], origin: "extracted", check: "" });
  const answer = (role: string, q: string) => ({
    client: null,
    caregivers: [{ key: "new-1", role: { value: role, refs: [{ kind: "source", id: "s", quote: q }], origin: "extracted", check: "" }, language: none(), availability: none(), participation: none(), limits: none(), mitigation: none() }],
    settings: [],
    deficits: [],
    strengths: [],
    facts: [],
    openItems: [],
    report: [],
  });
  const parse = (a: unknown) => {
    const parsed = parseMapAnswer("map-facts", JSON.stringify(a));
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.problems.join("; "));
    return parsed.answer;
  };
  const good = parse(answer("Mother", quote));
  assert.deepEqual(checkMapAnswer("map-facts", good, context).problems, [], "the quote as sent is found");
  const realQuote = checkMapAnswer("map-facts", parse(answer("Mother", real)), context);
  assert.ok(realQuote.problems.some((p) => p.includes("not found word for word")), "a quote with the real values is not what was sent");
  for (const bad of ["Mother of [CLIENT NAME]", "Mother of [CAREGIVER 3]", "Mother of [CLIENT"]) {
    const checks = checkMapAnswer("map-facts", parse(answer(bad, quote)), context);
    assert.equal(checks.causes.placeholder, 1, bad);
    assert.ok(checks.failing.get("caregivers")?.has(0), bad + ": the item goes to the repair");
  }
  // Restored only once it passes: in place, so what the checks found still holds.
  const checks = checkMapAnswer("map-facts", good, context);
  const ref = (good as { caregivers: Array<{ role: { refs: unknown[] } }> }).caregivers[0].role.refs[0];
  privacy.restoreInPlace(good);
  assert.equal(checks.quotes.get(ref as never), "found");
  assert.ok(SOURCE.includes((ref as { quote: string }).quote), "the restored quote is word for word in the real source");
  // The plan's checks: a field with an invented placeholder fails, under its item.
  const plan = parsePlanAnswer("plan-glossary", JSON.stringify({ entries: [{ strategy: "6f1c2a3e-0b1d-4c55-9a1e-555555555555", definition: "Praise [CLIENT FULL NAME] for it.", implementation: "[PARENT 1] praises at once." }] }));
  assert.ok(plan.ok);
  const planContext: PlanCheckContext = { sources: [], sections: [], notes: "", blocks: [], behaviors: new Map(), strategyIds: new Set(["6f1c2a3e-0b1d-4c55-9a1e-555555555555"]), stubIds: new Set(), complete: null, placeholders: context.placeholders };
  const planChecks = checkPlanAnswer("plan-glossary", plan.answer, planContext);
  assert.equal(planChecks.causes.placeholder, 1, planChecks.problems.join("; "));
  assert.deepEqual([...planChecks.failed[0].fields], ["implementation"]);
});

test("an invented placeholder never reaches her: a repair's [OTHER n] for it is still a problem, and restores as the app's marker (review r1, M1)", async () => {
  const privacy = testPrivacy(SHEET, TODAY);
  await privacy.text(SOURCE);
  const previous = await privacy.againJson(JSON.stringify({ entries: [{ definition: "Praise [CLIENT NAME] at once." }] }));
  const sent = (JSON.parse(previous) as { entries: Array<{ definition: string }> }).entries[0].definition;
  const other = /\[OTHER \d+\]/u.exec(sent)?.[0];
  assert.ok(other, sent);
  // The repair kept what it was shown: still a problem, never restored as written.
  assert.deepEqual(privacy.unrestored("Praise " + other + " at once.").map((u) => u.text), [other]);
  assert.equal(privacy.restoreInPlace({ d: "Praise " + other + " at once." }).d, "Praise " + INVENTED_MARK + " at once.");
  // Prose too: an invented or broken placeholder is shown as the marker, the real ones restored.
  assert.equal(privacy.restore("[CLIENT] met [CLIENT NAME] and [CAREGIVER 9]."), "Mateo met " + INVENTED_MARK + " and " + INVENTED_MARK + ".");
});

test("a repair restores only the request's own placeholders before de-identifying again: tags of the text are not placeholders (full sweep, r18#4710)", async () => {
  const sheet: ClientSheet = { client: { firstName: "Carolina", lastName: "Inventada", dateOfBirth: "2020-04-17" } };
  const privacy = testPrivacy(sheet, TODAY);
  await privacy.text("Neutral invented note.");
  const planted = "<client>Carolina</client> <dob>04/17/2020</dob>";
  const sent = JSON.parse(await privacy.againJson(JSON.stringify({ title: planted, answers: [{ value: planted }] }))) as { title: string; answers: Array<{ value: string }> };
  for (const text of [sent.title, sent.answers[0].value]) {
    assert.doesNotMatch(text.replace(/[^0-9a-z]/giu, ""), /04172020|Carolina/iu, text);
  }
});

test("checks in placeholder form: a bare form label is text, not a placeholder (S1); a placeholder's inner number is not the text's (S2)", async () => {
  const privacy = testPrivacy(SHEET, TODAY);
  await privacy.text(SOURCE);
  assert.deepEqual(privacy.unrestored("The CLIENT was cooperative during intake."), []);
  assert.deepEqual(privacy.unrestored("CLIENT NAME: [CLIENT FULL NAME]"), []);
  assert.deepEqual(privacy.unrestored("CLIENT NAME: [CLIENT NAME]").map((u) => u.text), ["[CLIENT NAME]"]);
  assert.deepEqual(numbersIn("Mother: [CAREGIVER 1 FULL NAME]"), []);
  assert.deepEqual(numbersIn("[CAREGIVER 2 FIRST NAME 1] visits 3 times"), ["3"]);
});
