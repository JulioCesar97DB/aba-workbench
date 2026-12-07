import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { newCaseData, type CaseData } from "../src/main/case-file.ts";
import { addMapItem, applyMapAnswer, approveMapPart, decideMapFields, mapItemsSnapshot, mapPartView, saveMapItem, type AnswerPart, type MapExtractionRecord } from "../src/main/case-map.ts";
import { prepareMapRequest } from "../src/main/outgoing.ts";
import { focusFieldsOf } from "../src/main/case-map-draft.ts";
import { buildCaseMapPrompt, mapFocusAsk } from "../src/lib/rules.ts";
import { mapCompletableFields, mapCorrectableFields, mapFocusLists, mapFocusUnit, mapPartHasAiResult, type MapFocus } from "../src/shared/case-map.ts";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import { testPrivacy } from "./privacy-helpers.ts";

/*
 * Item 157, PR 2: Complete and Correct on every field of the case map. One field, one item or a part's AI result; only the fields
 * asked for change; her values never; her edit during a request wins; an approved part changes only once she confirmed (D3); a
 * fact stays sourced (D5); her correction is de-identified and never stored. Invented case only.
 */

const T0 = "2026-12-06T10:00:00.000Z";
const T1 = "2026-12-06T11:00:00.000Z";
const T2 = "2026-12-06T12:00:00.000Z";
const T3 = "2026-12-06T13:00:00.000Z";
const record: MapExtractionRecord = { id: "ex-f1", kind: "map-behaviors", at: T1, run: "run-f1", generation: {}, format: "json-schema", repaired: false, problems: [] };
const claim = (value: string, origin = "extracted") => ({ value, refs: [{ kind: "source", id: "s1", quote: "invented quote for " + value }], origin, check: null });

type Stored = Record<string, unknown>;
const stored = (data: CaseData, part: "behaviors" | "caregivers", id: string): Stored => {
  const entry = data.caseMap!.parts[part]!;
  return entry.versions.find((version) => version.number === entry.currentVersion)!.content.items.find((item) => item.id === id) as Stored;
};

/** A behavior she named, and one the AI wrote whole (saved by a part request). */
function started(): { data: CaseData; hers: string; ais: string } {
  let data: CaseData = newCaseData({ id: "00000000-0000-4000-8000-000000000257", label: "Invented field case", clientAge: null, now: new Date(T0) });
  const her = addMapItem(data, "behaviors", "items", { name: { value: "Hitting", check: null }, consequences: [{ value: "Her line: the adult stops the task", check: null }] }, null, T0);
  data = her.data;
  const answer: Partial<Record<"behaviors", AnswerPart>> = {
    behaviors: {
      mode: "fill",
      items: [{ key: "new-1", name: claim("Elopement"), definition: claim("Leaving the assigned area without permission. [REVIEW: drafted]", "ai-drafted"), onset: claim("Both feet leave the area", "ai-drafted"), examples: [claim("Runs to the door", "ai-drafted")], antecedents: [claim("A demand")] }],
      groups: [],
    },
  };
  data = applyMapAnswer(data, answer, record, new Set(["behaviors"]), T0).data;
  const ais = mapPartView(data, "behaviors").items.find((item) => item.id !== her.itemId)!.id;
  return { data, hers: her.itemId, ais };
}

function focusPart(data: CaseData, focus: Omit<MapFocus, "part" | "correction">, items: AnswerPart["items"]): Partial<Record<"behaviors", AnswerPart>> {
  return { behaviors: { mode: "focus", items, groups: [], focus: { ...focus, before: mapItemsSnapshot(data, "behaviors") } } };
}

test("Complete one field of an item she started: only that field is taken, as the AI's proposal; the rest of the answer is not", () => {
  const { data, hers } = started();
  const before = stored(data, "behaviors", hers);
  assert.ok(mapCompletableFields("behaviors", before, true).includes("definition"));
  assert.ok(!mapCompletableFields("behaviors", before, true).includes("consequences"), "her consequence is written: no Complete");
  assert.ok(!mapCompletableFields("behaviors", before, true).includes("intensity"), "never intensity");
  const answer = focusPart(data, { collection: "items", itemId: hers, fields: ["definition"], action: "complete", approvedConfirmed: false }, [
    { key: hers, name: claim("Hitting others"), definition: claim("Striking another person with a hand. [REVIEW: drafted from the observation]", "ai-drafted"), onset: claim("The hand moves", "ai-drafted"), consequences: [claim("The AI's consequence")], intensity: claim("high", "ai-drafted") },
  ]);
  const saved = applyMapAnswer(data, answer, record, new Set(["behaviors"]), T1).data;
  const item = stored(saved, "behaviors", hers);
  assert.deepEqual(item.name, before.name, "her name, byte for byte");
  assert.deepEqual(item.consequences, before.consequences, "her consequence, byte for byte");
  assert.match((item.definition as { value: string }).value, /^Striking another person/u);
  assert.equal(item.onset, before.onset, "a field not asked for stays as it was");
  assert.equal(item.intensity, null);
  assert.deepEqual(item.aiFilled, ["definition"]);
  assert.equal(item.editedAt, before.editedAt, "still hers");
});

test("Correct one field the AI wrote: only that field changes, the other fields of the answer are left out", () => {
  const { data, ais } = started();
  const before = stored(data, "behaviors", ais);
  assert.ok(mapCorrectableFields("behaviors", before).includes("definition"));
  const answer = focusPart(data, { collection: "items", itemId: ais, fields: ["definition"], action: "correct", approvedConfirmed: false }, [
    { key: ais, name: claim("Running away"), definition: claim("Leaving the classroom or the home's living room without permission. [REVIEW: drafted]", "ai-drafted"), onset: claim("Changed onset", "ai-drafted") },
  ]);
  const saved = applyMapAnswer(data, answer, record, new Set(["behaviors"]), T1).data;
  const item = stored(saved, "behaviors", ais);
  assert.match((item.definition as { value: string }).value, /living room/u);
  assert.deepEqual(item.onset, before.onset);
  assert.deepEqual(item.name, before.name);
  assert.equal(item.aiFilled, undefined, "an item of the AI's has no AI-filled list: all of it is the AI's");
  // Corrected again on the new result.
  const again = focusPart(saved, { collection: "items", itemId: ais, fields: ["definition"], action: "correct", approvedConfirmed: false }, [{ key: ais, definition: claim("Leaving the living room without permission. [REVIEW: drafted]", "ai-drafted") }]);
  assert.match((stored(applyMapAnswer(saved, again, record, new Set(["behaviors"]), T2).data, "behaviors", ais).definition as { value: string }).value, /^Leaving the living room/u);
});

test("Correct on a field she kept: it is the AI's again, for her to keep; her own fields are never offered nor changed", () => {
  const { data, hers } = started();
  const filled = applyMapAnswer(data, focusPart(data, { collection: "items", itemId: hers, fields: ["definition"], action: "complete", approvedConfirmed: false }, [{ key: hers, definition: claim("Striking a person. [REVIEW: drafted]", "ai-drafted") }]), record, new Set(["behaviors"]), T1).data;
  const kept = decideMapFields(filled, "behaviors", "items", hers, ["definition"], "accepted", null, T1);
  assert.ok(kept && kept !== "item-not-found");
  const keptData = kept.data;
  const item = stored(keptData, "behaviors", hers);
  assert.equal(item.aiFilled, undefined);
  assert.deepEqual(mapCorrectableFields("behaviors", item), ["definition"], "kept, still the AI's words; her consequence is not offered");
  const answer = focusPart(keptData, { collection: "items", itemId: hers, fields: [], action: "correct", approvedConfirmed: false }, [
    { key: hers, definition: claim("Striking a person with an open or closed hand. [REVIEW: drafted]", "ai-drafted"), consequences: [claim("Rewritten")] },
  ]);
  const saved = stored(applyMapAnswer(keptData, answer, record, new Set(["behaviors"]), T2).data, "behaviors", hers);
  assert.match((saved.definition as { value: string }).value, /open or closed hand/u);
  assert.deepEqual(saved.consequences, item.consequences, "her consequence stays word for word");
  assert.deepEqual(saved.aiFilled, ["definition"]);
});

test("Race safety: her edit while the request ran wins; nothing of the answer is taken for that item", () => {
  const { data, ais } = started();
  const answer = focusPart(data, { collection: "items", itemId: ais, fields: ["definition"], action: "correct", approvedConfirmed: false }, [{ key: ais, definition: claim("The AI's correction. [REVIEW: x]", "ai-drafted") }]);
  const edited = saveMapItem(data, "behaviors", "items", ais, { name: { value: "Elopement", check: null }, definition: { value: "Her own definition", check: null } }, null, T1);
  assert.ok(edited && typeof edited === "object" && "data" in edited);
  const result = applyMapAnswer(edited.data, answer, record, new Set(["behaviors"]), T2);
  assert.equal((stored(result.data, "behaviors", ais).definition as { value: string }).value, "Her own definition");
  assert.ok(result.problems.some((problem) => problem.includes("changed while the AI worked")));
});

test("An approved part (D3): unchanged unless she confirmed; confirmed, the new version takes the approval away", () => {
  const { data, ais } = started();
  const approved = approveMapPart(data, "behaviors", mapPartView(data, "behaviors").currentVersion, T1)!;
  assert.equal(mapPartView(approved, "behaviors").status, "approved");
  const items = [{ key: ais, definition: claim("Corrected. [REVIEW: x]", "ai-drafted") }];
  const refused = applyMapAnswer(approved, focusPart(approved, { collection: "items", itemId: ais, fields: ["definition"], action: "correct", approvedConfirmed: false }, items), record, new Set(["behaviors"]), T2);
  assert.deepEqual(refused.kept, ["behaviors"]);
  assert.equal(mapPartView(refused.data, "behaviors").status, "approved");
  const confirmed = applyMapAnswer(approved, focusPart(approved, { collection: "items", itemId: ais, fields: ["definition"], action: "correct", approvedConfirmed: true }, items), record, new Set(["behaviors"]), T3);
  assert.deepEqual(confirmed.written, ["behaviors"]);
  assert.notEqual(mapPartView(confirmed.data, "behaviors").status, "approved");
  assert.equal((stored(confirmed.data, "behaviors", ais).definition as { value: string }).value, "Corrected. [REVIEW: x]");
});

test("Facts stay sourced (D5): a drafted baseline never fills; Complete leaves it empty with an open item", () => {
  const { data, hers } = started();
  const answer = focusPart(data, { collection: "items", itemId: hers, fields: ["baseline"], action: "complete", approvedConfirmed: false }, [
    { key: hers, baseline: { observations: [{ date: claim("11/04", "ai-drafted"), setting: null, length: null, minutes: null, value: claim("3", "ai-drafted") }], other: [] } },
  ]);
  const result = applyMapAnswer(data, answer, record, new Set(["behaviors"]), T1);
  const item = stored(result.data, "behaviors", hers);
  assert.equal(item.aiFilled, undefined);
  assert.ok(
    mapPartView(result.data, "openItems").items.some((open) => String((open as unknown as { text: string }).text).includes("baseline")),
    "an open item says the field was left empty",
  );
});

test("Correct on the part: changes the AI's items only, may add one, never touches hers", () => {
  const { data, hers, ais } = started();
  assert.ok(mapPartHasAiResult(mapPartView(data, "behaviors")));
  const before = stored(data, "behaviors", hers);
  const answer = { behaviors: { mode: "focus" as const, items: [
    { key: ais, onset: claim("Both feet cross the doorway", "ai-drafted") },
    { key: hers, consequences: [claim("Rewritten")], name: claim("Other") },
    { key: "new-1", name: claim("Screaming"), definition: claim("Vocalizing above conversational level. [REVIEW: drafted]", "ai-drafted") },
  ], groups: [], focus: { collection: "items" as const, itemId: null, fields: [], action: "correct" as const, approvedConfirmed: false, before: mapItemsSnapshot(data, "behaviors") } } };
  const saved = applyMapAnswer(data, answer, record, new Set(["behaviors"]), T1).data;
  assert.equal((stored(saved, "behaviors", ais).onset as { value: string }).value, "Both feet cross the doorway");
  assert.deepEqual(stored(saved, "behaviors", hers), before, "hers, byte for byte");
  assert.equal(mapPartView(saved, "behaviors").items.length, 3);
});

test("The focused request: one list, the shared context, the right ask; her correction is de-identified and never stored", async () => {
  assert.equal(mapFocusUnit("risks"), "risks");
  assert.equal(mapFocusUnit("behaviors"), "behaviors");
  assert.deepEqual(mapFocusLists({ part: "behaviors", collection: "groups", itemId: "grp-1" }), ["groups"]);
  assert.deepEqual(mapFocusLists({ part: "behaviors", collection: "items", itemId: null }), ["behaviors", "groups"]);
  assert.match(mapFocusAsk({ action: "complete", list: "behaviors", itemId: "beh-1", fields: ["definition"], correction: null }), /^Complete request for the field definition of the item beh-1/u);
  assert.match(mapFocusAsk({ action: "correct", list: "caregivers", itemId: "cg-1", fields: ["mitigation"], correction: "x" }), /^Correct request for the field mitigation/u);

  const sheet: ClientSheet = {
    client: { firstName: "Mateo", lastName: "Ficticio Gómez", nicknames: ["Teo"], dateOfBirth: "2020-03-14" },
    caregivers: [{ firstName: "Lucía", lastName: "Ficticio", relation: "mother" }],
    schools: ["José Martí Elementary School"],
    addresses: [],
    phones: [],
    ids: [],
  };
  const correction = "Mateo only runs to the door when Lucía leaves for José Martí Elementary School";
  const prepared = await prepareMapRequest({
    kind: "map-behaviors",
    sources: [],
    herSections: [],
    herMap: null,
    instructions: null,
    notes: null,
    mapFacts: null,
    unit: "behaviors",
    mapSoFar: JSON.stringify({ behaviors: { items: [{ id: "beh-1", name: "Elopement", definition: "Mateo leaves the room" }] } }),
    format: "plain-json",
    repair: null,
    rulesDir: path.join(process.cwd(), "rules"),
    privacy: testPrivacy(sheet, new Date("2026-12-06T12:00:00Z")),
    lists: ["behaviors"],
    focus: { action: "correct", list: "behaviors", itemId: "beh-1", fields: ["definition"], correction },
  });
  const task = prepared.prompt.task;
  const sent = /<bcba-request>\n([\s\S]*?)\n<\/bcba-request>/u.exec(task)?.[1] ?? "";
  assert.ok(sent.includes("runs to the door"), "her correction is sent");
  for (const name of ["Mateo", "Lucía", "Ficticio", "Martí"]) assert.ok(!task.includes(name), name + " was sent");
  assert.match(task, /Correct request for the field definition of the item beh-1/u);
  assert.match(task, /One field or one item/u, "the map's rules for it");
  // The plain-JSON schema holds only the behaviors and the open items.
  const plain = await buildCaseMapPrompt({ kind: "map-behaviors", sources: [], herSections: [], herMap: null, instructions: null, notes: null, mapFacts: null, unit: "behaviors", mapSoFar: "{}", format: "plain-json", repair: null, lists: ["behaviors"], focus: { action: "complete", list: "behaviors", itemId: "beh-1", fields: [], correction: null } });
  const schema = /following this JSON schema exactly:\n(.*)$/mu.exec(plain.prompt.task)![1];
  assert.deepEqual(Object.keys((JSON.parse(schema) as { properties: Record<string, unknown> }).properties).sort(), ["behaviors", "openItems"]);
  assert.ok(!/<bcba-request>\n/u.test(plain.prompt.task), "a Complete carries no correction");
});

test("Review of PR 2, M1: Complete this item on her item in an approved part names its empty fields in the prompt", () => {
  const { data, hers } = started();
  const approved = approveMapPart(data, "behaviors", mapPartView(data, "behaviors").currentVersion, T1)!;
  const fields = focusFieldsOf({ part: "behaviors", collection: "items", itemId: hers, fields: [], action: "complete", correction: null, approvedConfirmed: true }, approved);
  assert.ok(fields.includes("definition") && fields.includes("function"));
  assert.ok(!fields.includes("consequences") && !fields.includes("intensity"));
  assert.match(mapFocusAsk({ action: "complete", list: "behaviors", itemId: hers, fields, correction: null }), /^Complete request for the fields topographies, measure, definition/u);
});

test("Review of PR 2, S1 and S3: a part Correct matches by name, and an item it adds passes the fact gate", () => {
  const { data, ais } = started();
  const answer = { behaviors: { mode: "focus" as const, items: [
    // The AI's item, under a new key with its name in other case: that item, not a second one.
    { key: "new-1", name: claim("elopement"), onset: claim("Both feet cross the doorway", "ai-drafted") },
    { key: "new-2", name: claim("Screaming"), definition: claim("Vocalizing loudly. [REVIEW: drafted]", "ai-drafted"), baseline: { observations: [{ date: claim("11/04", "ai-drafted"), setting: null, length: null, minutes: null, value: claim("9", "ai-drafted") }], other: [] } },
  ], groups: [], focus: { collection: "items" as const, itemId: null, fields: [], action: "correct" as const, approvedConfirmed: false, before: mapItemsSnapshot(data, "behaviors") } } };
  const result = applyMapAnswer(data, answer, record, new Set(["behaviors"]), T1);
  const items = mapPartView(result.data, "behaviors").items as unknown as Stored[];
  assert.equal(items.length, 3, "one item added, none twice");
  assert.equal((stored(result.data, "behaviors", ais).onset as { value: string }).value, "Both feet cross the doorway");
  const added = items.find((item) => (item.name as { value: string }).value === "Screaming")!;
  assert.ok(added.baseline === null || (added.baseline as { observations: unknown[] }).observations.length === 0, "a drafted baseline is not taken");
  assert.ok(mapPartView(result.data, "openItems").items.some((open) => String((open as unknown as { text: string }).text).includes("baseline")));
});

test("Review of PR 2, S2: in an item of the AI's, a value from her text is not offered for Correct", () => {
  const item = { id: "beh-9", name: claim("Biting"), definition: { value: "Her definition", refs: [{ kind: "note" }], origin: "her", check: null }, onset: claim("Teeth touch skin", "ai-drafted") };
  const fields = mapCorrectableFields("behaviors", item);
  assert.ok(fields.includes("onset"));
  assert.ok(!fields.includes("definition"));
});
