import assert from "node:assert/strict";
import { test } from "node:test";
import { newCaseData, type CaseData } from "../src/main/case-file.ts";
import { addMapItem, applyMapAnswer, approveMapPart, decideMapFields, herItemsSnapshot, herMapForPrompt, mapPartView, mapSoFarForPrompt, saveMapItem, type MapExtractionRecord } from "../src/main/case-map.ts";
import { MAP_NUMBER_CHECK, MAP_UNFOUND_CHECK, mapEmptyFieldsOf, mapItemWaiting, mapWaitingCount, trustedFill } from "../src/shared/case-map.ts";

/*
 * Item 157, PR C: in the case map, the AI fills only what is empty in the items the BCBA started. Her values stay byte for byte,
 * each field the AI filled is recorded (aiFilled) for her to keep or remove, an edit while a request runs wins, and the AI is told
 * which fields are empty. Invented case only.
 */

const T0 = "2026-12-05T10:00:00.000Z";
const T1 = "2026-12-05T11:00:00.000Z";
const T2 = "2026-12-05T12:00:00.000Z";
const T3 = "2026-12-05T13:00:00.000Z";
const record: MapExtractionRecord = { id: "ex-1", kind: "map-behaviors", at: T1, run: "run-1", generation: {}, format: "json-schema", repaired: false, problems: [] };
const ai = (value: string, origin = "extracted") => ({ value, refs: [{ kind: "source", id: "s1", quote: "invented quote for " + value }], origin, check: null });
const fn = { primary: ["escape"], secondary: [], origin: "hypothesis", evidence: [], reasoning: "Escape from demands, from the observation.", check: null };

/** A case where she named a behavior and wrote one consequence, and started two caregivers. */
function started(): { data: CaseData; behavior: string; grandmother: string; mother: string } {
  let data: CaseData = newCaseData({ id: "00000000-0000-4000-8000-000000000157", label: "Invented fill case", clientAge: null, now: new Date(T0) });
  const behavior = addMapItem(data, "behaviors", "items", { name: { value: "Hitting", check: null }, consequences: [{ value: "Her line: the adult stops the task", check: null }] }, null, T0);
  data = behavior.data;
  const grandmother = addMapItem(data, "caregivers", "items", { role: { value: "Grandmother", check: null } }, null, T0);
  data = grandmother.data;
  const mother = addMapItem(data, "caregivers", "items", { role: { value: "Mother", check: null }, language: { value: "English", check: null } }, null, T0);
  return { data: mother.data, behavior: behavior.itemId, grandmother: grandmother.itemId, mother: mother.itemId };
}

const itemOf = (data: CaseData, part: "behaviors" | "caregivers", id: string) => mapPartView(data, part).items.find((item) => item.id === id) as unknown as Record<string, unknown>;
const storedItem = (data: CaseData, part: "behaviors" | "caregivers", id: string) => {
  const stored = data.caseMap!.parts[part]!;
  const version = stored.versions.find((entry) => entry.number === stored.currentVersion)!;
  return version.content.items.find((item) => item.id === id) as Record<string, unknown>;
};

/** The AI's answer for the behavior she named (under her id) and for the caregivers (by role). */
function answer(behavior: string, mode: "fill" | undefined = "fill", herBefore?: ReadonlyMap<string, string>) {
  return {
    behaviors: {
      ...(mode ? { mode } : {}),
      ...(herBefore ? { herBefore } : {}),
      items: [
        {
          key: behavior,
          name: ai("Hitting others"),
          definition: ai("Any instance in which the child strikes another person with an open or closed hand. [REVIEW: drafted from the observation; confirm the topographies]", "ai-drafted"),
          onset: ai("The hand moves toward the person", "ai-drafted"),
          examples: [ai("Hits his mother's arm when the worksheet is set down", "ai-drafted")],
          nonExamples: [ai("A high five", "ai-drafted")],
          antecedents: [ai("A demand to start homework")],
          consequences: [ai("The AI's consequence")],
          intensity: ai("high", "ai-drafted"),
          function: fn,
          barriers: { value: ["social-interaction"], refs: [], origin: "proposed", check: null },
        },
      ],
      groups: [],
    },
    caregivers: {
      ...(mode ? { mode } : {}),
      ...(herBefore ? { herBefore } : {}),
      items: [
        { key: "new-1", role: ai("Grandmother"), language: ai("Spanish"), availability: ai("Tuesdays and Thursdays") },
        { key: "new-2", role: ai("Mother"), language: ai("Spanish"), availability: ai("Evenings") },
      ],
    },
  };
}

test("item 157, PR C: the AI fills only the fields she left empty in the items she started; her values stay byte for byte, intensity never", () => {
  const { data, behavior, grandmother, mother } = started();
  const before = { behavior: storedItem(data, "behaviors", behavior), grandmother: storedItem(data, "caregivers", grandmother), mother: storedItem(data, "caregivers", mother) };
  assert.ok(mapEmptyFieldsOf("behaviors", before.behavior).includes("definition"));
  assert.ok(!mapEmptyFieldsOf("behaviors", before.behavior).includes("intensity"), "intensity is never the AI's (D19)");
  assert.ok(!mapEmptyFieldsOf("behaviors", before.behavior).includes("consequences"), "her consequence is written");
  const saved = applyMapAnswer(data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T1).data;

  const hitting = storedItem(saved, "behaviors", behavior);
  assert.deepEqual(hitting.name, before.behavior.name, "her name, byte for byte");
  assert.deepEqual(hitting.name, { value: "Hitting", refs: [{ kind: "her" }], origin: "her", check: null });
  assert.deepEqual(hitting.consequences, before.behavior.consequences, "her consequence, byte for byte; the AI's is not added");
  assert.equal(hitting.editedAt, before.behavior.editedAt, "the item stays hers");
  assert.equal((hitting.definition as { origin: string }).origin, "ai-drafted");
  assert.match((hitting.definition as { value: string }).value, /\[REVIEW: /u, "clinical content the documents lack is marked review");
  assert.deepEqual((hitting.function as { primary: string[] }).primary, ["escape"]);
  assert.equal(hitting.intensity, null, "intensity is never filled");
  assert.deepEqual([...(hitting.aiFilled as string[])].sort(), ["antecedents", "barriers", "definition", "examples", "function", "nonExamples", "onset"]);

  const gm = storedItem(saved, "caregivers", grandmother);
  assert.deepEqual(gm.role, before.grandmother.role);
  assert.equal((gm.availability as { value: string }).value, "Tuesdays and Thursdays");
  assert.deepEqual([...(gm.aiFilled as string[])].sort(), ["availability", "language"]);
  const mo = storedItem(saved, "caregivers", mother);
  assert.deepEqual(mo.language, before.mother.language, "her English stays: the AI's Spanish is not written over it");
  assert.deepEqual(mo.aiFilled, ["availability"]);
  assert.equal(mapPartView(saved, "caregivers").items.length, 2, "nothing added twice");
  // The screen gets the AI-filled fields with the item.
  assert.deepEqual(itemOf(saved, "caregivers", mother).aiFilled, ["availability"]);
});

test("item 157, PR C: an update that replaces the AI's items (\"replace\") fills her items the same way", () => {
  const { data, behavior } = started();
  const saved = applyMapAnswer(data, answer(behavior, undefined), record, new Set(["behaviors", "caregivers"]), T1).data;
  const hitting = storedItem(saved, "behaviors", behavior);
  assert.equal((hitting.name as { value: string }).value, "Hitting");
  assert.ok((hitting.aiFilled as string[]).includes("definition"));
  assert.equal(hitting.intensity, null);
});

test("item 157, PR C: an approved part is never changed, and its items are not marked as empty for the AI", () => {
  const { data, behavior } = started();
  const approved = approveMapPart(data, "behaviors", data.caseMap!.parts.behaviors!.currentVersion!, T1)!;
  const saved = applyMapAnswer(approved, answer(behavior), record, new Set(["behaviors", "caregivers"]), T2);
  assert.ok(saved.kept.includes("behaviors"));
  assert.equal(storedItem(saved.data, "behaviors", behavior).definition, null);
  assert.doesNotMatch(mapSoFarForPrompt(approved, ["behaviors"]) ?? "", /emptyFields/u);
  assert.doesNotMatch(herMapForPrompt(approved, ["behaviors"]) ?? "", /emptyFields/u);
});

test("item 157, PR C: her edit while the request runs wins; an item she did not touch is still filled", () => {
  const { data, behavior, grandmother } = started();
  const snapshot = herItemsSnapshot(data, ["behaviors", "caregivers"]);
  // While the request runs she writes her own definition.
  const edited = saveMapItem(data, "behaviors", "items", behavior, { definition: { value: "Her definition of hitting", check: null } }, null, T1);
  assert.ok(edited && edited !== "item-not-found");
  const mine = storedItem(edited.data, "behaviors", behavior);
  const saved = applyMapAnswer(edited.data, answer(behavior, "fill", snapshot), record, new Set(["behaviors", "caregivers"]), T2).data;
  assert.deepEqual(storedItem(saved, "behaviors", behavior), mine, "left exactly as she left it: no field filled");
  assert.equal(mapPartView(saved, "behaviors").items.length, 1, "and the AI's version of it is not added");
  assert.ok((storedItem(saved, "caregivers", grandmother).aiFilled as string[]).includes("availability"), "an item she did not touch is filled");
  // One she added while it ran, with the same name as one of the answer's, is not filled either.
  const added = addMapItem(data, "caregivers", "items", { role: { value: "Father", check: null } }, null, T1);
  const late = { caregivers: { mode: "fill" as const, herBefore: snapshot, items: [{ key: "new-3", role: ai("Father"), availability: ai("Weekends") }] } };
  const after = applyMapAnswer(added.data, late, record, new Set(["caregivers"]), T2).data;
  assert.equal(storedItem(after, "caregivers", added.itemId).availability, null);
  assert.equal(mapPartView(after, "caregivers").items.length, 3);
});

test("item 157, PR C: she keeps or removes each field the AI filled, one by one or all at once; an edit makes a field hers; a removed field is never filled again", () => {
  const { data, behavior } = started();
  let saved = applyMapAnswer(data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T1).data;
  // Keep the definition: it stays as the AI wrote it, with where it came from, and is no longer a proposal.
  const kept = decideMapFields(saved, "behaviors", "items", behavior, ["definition"], "accepted", null, T2);
  assert.ok(kept && kept !== "item-not-found");
  saved = kept.data;
  let item = storedItem(saved, "behaviors", behavior);
  assert.equal((item.definition as { origin: string }).origin, "ai-drafted");
  assert.ok(!(item.aiFilled as string[]).includes("definition"));
  // Remove the examples: back to empty, and declined.
  const removed = decideMapFields(saved, "behaviors", "items", behavior, ["examples"], "rejected", null, T2);
  assert.ok(removed && removed !== "item-not-found");
  saved = removed.data;
  item = storedItem(saved, "behaviors", behavior);
  assert.deepEqual(item.examples, []);
  assert.deepEqual(item.aiDeclined, ["examples"]);
  assert.ok(!mapEmptyFieldsOf("behaviors", item).includes("examples"), "the AI is not asked for it again");
  // An edit of a filled field by hand makes it hers.
  const typed = saveMapItem(saved, "behaviors", "items", behavior, { onset: { value: "Her own onset", check: null } }, null, T3);
  assert.ok(typed && typed !== "item-not-found");
  saved = typed.data;
  item = storedItem(saved, "behaviors", behavior);
  assert.ok(!(item.aiFilled as string[]).includes("onset"));
  assert.equal((item.onset as { origin: string }).origin, "her");
  // A field she saves unchanged stays the AI's to decide.
  const same = saveMapItem(saved, "behaviors", "items", behavior, { nonExamples: (item.nonExamples as Array<{ value: string; check: string | null }>).map(({ value, check }) => ({ value, check })) }, null, T3);
  assert.ok(same === null || (same !== "item-not-found" && (storedItem(same.data, "behaviors", behavior).aiFilled as string[]).includes("nonExamples")));
  // Remove all that is left.
  const rest = [...(item.aiFilled as string[])];
  const all = decideMapFields(saved, "behaviors", "items", behavior, rest, "rejected", null, T3);
  assert.ok(all && all !== "item-not-found");
  item = storedItem(all.data, "behaviors", behavior);
  assert.equal(item.aiFilled, undefined);
  assert.deepEqual([...(item.aiDeclined as string[])].sort(), [...rest, "examples"].sort());
  // A later request fills none of them again, and the definition she kept stays.
  const again = applyMapAnswer(all.data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T3).data;
  const after = storedItem(again, "behaviors", behavior);
  assert.deepEqual(after.examples, []);
  assert.equal((after.definition as { value: string }).value, (storedItem(kept.data, "behaviors", behavior).definition as { value: string }).value);
  assert.equal(after.aiFilled, undefined);
  // A field the AI did not fill: nothing to decide.
  assert.equal(decideMapFields(again, "behaviors", "items", behavior, ["name"], "rejected", null, T3), null);
});

test("item 157, PR C: the AI is told which fields of her items are empty, and nothing of what it filled", () => {
  const { data, behavior } = started();
  const soFar = JSON.parse(mapSoFarForPrompt(data, ["behaviors", "caregivers"])!) as Record<string, { items: Array<Record<string, unknown>> }>;
  const hitting = soFar.behaviors.items.find((item) => item.id === behavior)!;
  assert.equal(hitting.hers, true);
  assert.ok((hitting.emptyFields as string[]).includes("definition"));
  assert.ok(!(hitting.emptyFields as string[]).includes("intensity"));
  assert.ok(!(hitting.emptyFields as string[]).includes("name"));
  const her = JSON.parse(herMapForPrompt(data, ["caregivers"])!) as Record<string, { items: Array<Record<string, unknown>> }>;
  assert.ok(her.caregivers.items.every((item) => Array.isArray(item.emptyFields)));
  const saved = applyMapAnswer(data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T1).data;
  const sent = mapSoFarForPrompt(saved, ["behaviors", "caregivers"])!;
  assert.doesNotMatch(sent, /aiFilled|aiDeclined/u);
});

test("item 157, PR C: the map counts her items that still wait for the AI", () => {
  const { data, behavior } = started();
  assert.equal(mapWaitingCount(mapPartView(data, "behaviors")), 1);
  assert.equal(mapWaitingCount(mapPartView(data, "caregivers")), 2);
  const saved = applyMapAnswer(data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T1).data;
  assert.equal(mapWaitingCount(mapPartView(saved, "caregivers")), 2, "the grandmother and the mother still have no participation");
  assert.equal(mapItemWaiting("behaviors", storedItem(saved, "behaviors", behavior)), false, "the behavior has what it needs");
  // An item of the AI's never waits, nor one with nothing that names it.
  assert.equal(mapItemWaiting("behaviors", { id: "beh-9", name: null, definition: null }), false);
});


test("review S1: Keep on an approved part leaves it approved, in the approved version; Remove waits for the approval to be taken back", () => {
  const { data, behavior } = started();
  const filled = applyMapAnswer(data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T1).data;
  const number = filled.caseMap!.parts.behaviors!.currentVersion!;
  const approved = approveMapPart(filled, "behaviors", number, T2)!;
  const versions = approved.caseMap!.parts.behaviors!.versions.length;
  const kept = decideMapFields(approved, "behaviors", "items", behavior, ["definition", "examples"], "accepted", null, T3);
  assert.ok(kept && kept !== "item-not-found");
  assert.equal(kept.version, number);
  assert.equal(mapPartView(kept.data, "behaviors").status, "approved", "still approved");
  assert.equal(kept.data.caseMap!.parts.behaviors!.versions.length, versions, "no new version");
  const item = storedItem(kept.data, "behaviors", behavior);
  assert.ok(!(item.aiFilled as string[]).includes("definition"));
  assert.equal((item.definition as { origin: string }).origin, "ai-drafted", "the value and where it came from stay");
});

test("review S2: the fields the AI filled, pending or kept, are sent as the AI's proposals, never as her words", () => {
  const { data, behavior } = started();
  const filled = applyMapAnswer(data, answer(behavior), record, new Set(["behaviors", "caregivers"]), T1).data;
  const marks = (state: CaseData) => (JSON.parse(mapSoFarForPrompt(state, ["behaviors"])!) as { behaviors: { items: Array<Record<string, unknown>> } }).behaviors.items.find((item) => item.id === behavior)!;
  const pending = marks(filled);
  assert.ok((pending.aiFields as string[]).includes("definition"));
  assert.ok(!(pending.aiFields as string[]).includes("consequences"), "her own consequence is hers");
  assert.ok(!(pending.aiFields as string[]).includes("name"));
  const kept = decideMapFields(filled, "behaviors", "items", behavior, ["definition"], "accepted", null, T2);
  assert.ok(kept && kept !== "item-not-found");
  assert.ok((marks(kept.data).aiFields as string[]).includes("definition"), "kept as the AI wrote it: still the AI's words");
  // An edit makes it hers.
  const typed = saveMapItem(kept.data, "behaviors", "items", behavior, { definition: { value: "Her definition", check: null } }, null, T3);
  assert.ok(typed && typed !== "item-not-found");
  assert.ok(!(marks(typed.data).aiFields as string[]).includes("definition"));
  // Approved parts say it too.
  const approved = approveMapPart(typed.data, "behaviors", typed.data.caseMap!.parts.behaviors!.currentVersion!, T3)!;
  const her = JSON.parse(herMapForPrompt(approved, ["behaviors"])!) as { behaviors: { items: Array<Record<string, unknown>> } };
  assert.ok((her.behaviors.items[0].aiFields as string[]).includes("examples"));
  assert.equal(her.behaviors.items[0].emptyFields, undefined);
});

test("review S3 (D5): a value that failed the app's checks, or a drafted fact, never fills her empty field; the field stays empty with an open item", () => {
  const { data, grandmother, mother } = started();
  const failed = { ...ai("Tuesdays at 4"), check: MAP_NUMBER_CHECK };
  const parts = {
    caregivers: {
      mode: "fill" as const,
      items: [
        { key: "new-1", role: ai("Grandmother"), availability: failed, participation: ai("Attends training", "ai-drafted"), limits: ai("Works mornings"), mitigation: ai("Evening sessions", "proposed") },
        { key: "new-2", role: ai("Mother"), availability: { ...ai("Evenings"), check: "Sources disagree. " + MAP_UNFOUND_CHECK } },
      ],
    },
  };
  const saved = applyMapAnswer(data, parts, record, new Set(["caregivers"]), T1).data;
  const gm = storedItem(saved, "caregivers", grandmother);
  assert.equal(gm.availability, null, "a number in no quote stays out");
  assert.equal(gm.participation, null, "a drafted fact stays out");
  assert.equal((gm.limits as { value: string }).value, "Works mornings", "a sourced fact goes in");
  assert.equal((gm.mitigation as { origin: string }).origin, "proposed", "a clinical proposal goes in");
  assert.deepEqual([...(gm.aiFilled as string[])].sort(), ["limits", "mitigation"]);
  assert.equal(storedItem(saved, "caregivers", mother).availability, null, "a quote not found stays out");
  const open = mapPartView(saved, "openItems").items as unknown as Array<{ itemRef: { part: string; itemId: string; field: string } | null; kind: string; status: string }>;
  const refs = open.map((item) => item.itemRef);
  assert.deepEqual(
    refs.map((ref) => ref && ref.itemId + ":" + ref.field).sort(),
    [grandmother + ":availability", grandmother + ":participation", mother + ":availability"].sort(),
  );
  assert.ok(open.every((item) => item.kind === "missing" && item.status === "open"));
  // In a list, only the entries that pass go in.
  const { data: base, behavior } = started();
  const listed = { behaviors: { mode: "fill" as const, items: [{ key: behavior, examples: [ai("Hits his sister"), { ...ai("Hits 3 times"), check: MAP_NUMBER_CHECK }] }] } };
  const withList = applyMapAnswer(base, listed, record, new Set(["behaviors"]), T1).data;
  assert.deepEqual((storedItem(withList, "behaviors", behavior).examples as Array<{ value: string }>).map((entry) => entry.value), ["Hits his sister"]);
  assert.equal(trustedFill([{ ...ai("x"), check: MAP_NUMBER_CHECK }], false), undefined);
});

test("review S4: an AI client item never takes a severity level, even one of its own", () => {
  let data: CaseData = newCaseData({ id: "00000000-0000-4000-8000-000000000158", label: "Invented severity case", clientAge: null, now: new Date(T0) });
  const first = { client: { mode: "fill" as const, items: [{ key: "client", diagnosis: ai("Autism spectrum disorder") }] } };
  data = applyMapAnswer(data, first, record, new Set(), T1).data;
  const again = { client: { mode: "fill" as const, items: [{ key: "client", severityLevel: ai("Level 2") }] } };
  const saved = applyMapAnswer(data, again, record, new Set(["client"]), T2).data;
  const client = mapPartView(saved, "client").items[0] as unknown as Record<string, unknown>;
  assert.equal(client.severityLevel, null);
});
