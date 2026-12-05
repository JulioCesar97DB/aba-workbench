import assert from "node:assert/strict";
import { test } from "node:test";
import { mapAnswerSchema, parseMapAnswer } from "../src/lib/case-map-extraction.ts";
import { newCaseData, type CaseData } from "../src/main/case-file.ts";
import { applyMapAnswer, herAnswers, herMapForPrompt, mapForPlanPrompt, mapPartView, type MapExtractionRecord, type StoredCaseMap } from "../src/main/case-map.ts";
import { clientSheetOf } from "../src/main/client-sheet.ts";
import { deidentify } from "../src/main/deidentify/index.ts";
import { answerOpenItem, sheetWithChosenName } from "../src/main/open-items.ts";
import { groupOpenItems, isNameLike, openItemDisplay } from "../src/shared/open-items.ts";

/*
 * Open items as questions she answers (item 155): the fallbacks of an item from before, the
 * groups and their order, the BCBA's answer recorded and written into the value it is about, a name
 * answer in the client sheet (and both names hidden before any send), what the AI is asked
 * for, and the BCBA's answers in what the plan requests read. Invented data only.
 */

const ID = "3f0c1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b";
const T0 = "2026-12-04T10:00:00.000Z";
const T1 = "2026-12-04T10:05:00.000Z";
const src = (value: string) => ({ value, refs: [{ kind: "source", sourceId: "11111111-2222-4333-8444-555555555555", quote: value + " in the report" }], origin: "extracted", check: "the documents disagree" });

function caseWith(openItems: Array<Record<string, unknown> & { id: string }>): CaseData {
  const base = newCaseData({ id: ID, label: "Invented open items case", clientAge: null, now: new Date(T0) });
  const map: StoredCaseMap = {
    parts: {
      client: { currentVersion: 1, approvedVersion: null, versions: [{ number: 1, kind: "ai", createdAt: T0, extraction: "ex-1", content: { items: [{ id: "client", evaluationDate: src("05/14/2026"), medications: [src("Melatonin 3 mg")] }] } }] },
      openItems: { currentVersion: 1, approvedVersion: null, versions: [{ number: 1, kind: "ai", createdAt: T0, extraction: "ex-1", content: { items: openItems } }] },
    },
  };
  return {
    ...base,
    caseMap: map,
    clientSheet: {
      sheet: { client: { firstName: "Mateo", lastName: "Ficticio", nicknames: ["Teo"], dateOfBirth: "2020-03-14" }, caregivers: [{ firstName: "Lucía", lastName: "Ficticio", relation: "mother" }], schools: ["Invented Elementary"] },
      updatedAt: T0,
      history: [],
    },
  } as CaseData;
}

const old = (id: string, kind: string, text: string, extra: Record<string, unknown> = {}) => ({ id, kind, text, itemRef: null, homeSection: null, status: "open", ...extra });
const openItemsOf = (data: CaseData) => mapPartView(data, "openItems").items as unknown as Array<Record<string, unknown>>;
const itemOf = (data: CaseData, id: string) => openItemsOf(data).find((item) => item.id === id)!;

test("an open item from before reads with its text as the question, its group from its kind, and no choices", () => {
  const shown = openItemDisplay(old("oi-1", "missing", "No physician order for ABA in the documents. Section 4 needs it to show medical necessity."));
  assert.equal(shown.question, "No physician order for ABA in the documents.");
  assert.equal(shown.details, "Section 4 needs it to show medical necessity.");
  assert.equal(shown.group, "missing-document");
  assert.equal(shown.weight, "changes");
  assert.deepEqual(shown.choices, []);
  assert.equal(shown.target, null);
  const check = openItemDisplay(old("oi-2", "check", "Two first names are used for the client across the documents and the order of the names differs between the referral and the evaluation"));
  assert.equal(check.group, "answer-now");
  assert.equal(check.details, "", "one long sentence stays whole: its meaning is never cut");
});

test("open items are grouped in a fixed order, the most important first, later ones last, done ones apart", () => {
  const board = groupOpenItems([
    old("oi-1", "check", "A detail.", { group: "answer-now", weight: "detail" }),
    old("oi-2", "check", "Blocks it.", { group: "answer-now", weight: "blocks" }),
    old("oi-3", "check", "Later.", { group: "answer-now", weight: "blocks", answer: { kind: "later", value: "", at: T0 } }),
    old("oi-4", "missing", "No CDE date."),
    old("oi-5", "check", "Ask the payer.", { group: "check-outside" }),
    old("oi-6", "check", "Done.", { status: "resolved", answer: { kind: "typed", value: "Yes", at: T0 } }),
  ]);
  assert.deepEqual(board.groups.map((group) => group.group), ["answer-now", "missing-document", "check-outside"]);
  assert.deepEqual(board.groups[0].items.map((item) => item.id), ["oi-2", "oi-1", "oi-3"]);
  assert.deepEqual(board.done.map((item) => item.id), ["oi-6"]);
  assert.equal(board.total, 6);
  assert.equal(board.left, 5);
});

test("the BCBA's answer closes the item, is hers, and becomes the value it is about, marked as hers", () => {
  const data = caseWith([old("oi-1", "check", "Which evaluation date is right?", { itemRef: { part: "client", itemId: "client", field: "evaluationDate" }, choices: ["05/14/2026", "05/21/2026"] })]);
  const result = answerOpenItem(data, "oi-1", { kind: "choice", value: "05/21/2026" }, {}, T1);
  assert.notEqual(result, "item-not-found");
  const next = (result as { data: CaseData }).data;
  const item = itemOf(next, "oi-1");
  assert.equal(item.status, "resolved");
  assert.deepEqual(item.answer, { kind: "choice", value: "05/21/2026", at: T1, wrote: "map", note: null });
  assert.equal(item.editedAt, T1);
  const client = mapPartView(next, "client").items[0] as unknown as Record<string, { value: string; origin: string; refs: Array<{ kind: string }>; check: string | null }>;
  assert.equal(client.evaluationDate.value, "05/21/2026");
  assert.equal(client.evaluationDate.origin, "her");
  assert.equal(client.evaluationDate.refs[0].kind, "her");
  assert.equal(client.evaluationDate.refs[1].kind, "source", "the earlier source stays after hers");
  assert.equal(client.evaluationDate.check, null, "the BCBA's answer settles the [CHECK]");
  assert.equal(mapPartView(next, "client").versions.at(-1)!.kind, "edited");
});

test("an answer about a list adds an entry; doesn't apply and later write nothing; Change opens it again", () => {
  const data = caseWith([old("oi-1", "check", "Any other medication?", { itemRef: { part: "client", itemId: "client", field: "medications" } }), old("oi-2", "check", "A detail.")]);
  let next = (answerOpenItem(data, "oi-1", { kind: "typed", value: "Invented drug 5 mg" }, {}, T1) as { data: CaseData }).data;
  const meds = (mapPartView(next, "client").items[0] as unknown as { medications: Array<{ value: string; origin: string }> }).medications;
  assert.deepEqual(meds.map((claim) => [claim.value, claim.origin]), [["Melatonin 3 mg", "extracted"], ["Invented drug 5 mg", "her"]]);
  const clientVersions = mapPartView(next, "client").versions.length;
  next = (answerOpenItem(next, "oi-2", { kind: "not-applicable", value: "ignored" }, {}, T1) as { data: CaseData }).data;
  assert.equal(itemOf(next, "oi-2").status, "dismissed");
  assert.deepEqual(itemOf(next, "oi-2").answer, { kind: "not-applicable", value: "", at: T1, wrote: null, note: null });
  next = (answerOpenItem(next, "oi-2", { kind: "later", value: "" }, {}, T1) as { data: CaseData }).data;
  assert.equal(itemOf(next, "oi-2").status, "open");
  assert.equal(openItemDisplay(itemOf(next, "oi-2")).later, true);
  next = (answerOpenItem(next, "oi-1", null, {}, T1) as { data: CaseData }).data;
  assert.equal(itemOf(next, "oi-1").status, "open");
  assert.equal(itemOf(next, "oi-1").answer, null);
  assert.equal(mapPartView(next, "client").versions.length, clientVersions + 1, "Change took back the entry it added (S2)");
  assert.deepEqual((mapPartView(next, "client").items[0] as unknown as { medications: Array<{ value: string }> }).medications.map((claim) => claim.value), ["Melatonin 3 mg"]);
  assert.equal(answerOpenItem(next, "oi-99", null, {}, T1), "item-not-found");
});

test("a name answer sets the client sheet's name and hides the other name, and nothing else in the sheet changes", () => {
  const data = caseWith([old("oi-1", "check", "Which first name is right for the client?", { itemRef: { part: "client-sheet", itemId: "client", field: "firstName" }, choices: ["Mateo", "Matías"] })]);
  const before = clientSheetOf(data);
  const next = (answerOpenItem(data, "oi-1", { kind: "choice", value: "Matías" }, {}, T1) as { data: CaseData }).data;
  const sheet = clientSheetOf(next);
  assert.equal(sheet.client.firstName, "Matías");
  assert.deepEqual(sheet.client.nicknames, ["Teo", "Mateo"]);
  assert.deepEqual({ ...sheet, client: { ...sheet.client, firstName: before.client.firstName, nicknames: before.client.nicknames } }, before, "nothing else in the sheet changes");
  // Pasted text, and text as a PDF gives it (lines broken across the page), both de-identified with the sheet as it is now.
  const pasted = "Matías came with his mother Lucía. Mateo cried when the session ended; Matías Ficticio was then calm.";
  const pdf = "BEHAVIOR ASSESSMENT\nClient: Matías Ficticio        Page 1 of 3\nThe referral calls him Mateo.\nMATÍAS attends Invented Elementary.";
  for (const text of [pasted, pdf]) {
    const out = deidentify(text, sheet).text;
    for (const name of ["Matías", "Mateo", "MATÍAS", "Ficticio", "Lucía"]) assert.ok(!out.includes(name), `${name} is hidden in: ${out}`);
  }
  // Before the answer, the new name was not on the sheet.
  assert.ok(deidentify(pasted, before).text.includes("Matías"));
});

test("a typed name keeps every name the item offered among the nicknames, once each", () => {
  const sheet = { client: { firstName: "Mateo", nicknames: ["Teo"] } };
  assert.deepEqual(sheetWithChosenName(sheet, "firstName", "Mattias", ["Mateo", "Matías", "teo"])?.client, { firstName: "Mattias", nicknames: ["Teo", "Mateo", "Matías"] });
  assert.equal(sheetWithChosenName(sheet, "firstName", "Mateo", ["Mateo"]), null, "nothing changes");
});

test("the AI is asked for a short question, its choices, group, weight and target; old answers without them still read", () => {
  const schema = mapAnswerSchema("map-facts") as { properties: { openItems: { items: { required: string[]; properties: Record<string, { enum?: string[] }> } } } };
  const open = schema.properties.openItems.items;
  assert.deepEqual(open.required, ["kind", "question", "text", "choices", "group", "weight", "homeSection", "target"]);
  assert.deepEqual(open.properties.group.enum, ["answer-now", "missing-document", "check-outside"]);
  const json = (openItems: unknown[]) => JSON.stringify({ client: null, caregivers: [], settings: [], deficits: [], strengths: [], facts: [], openItems, report: [] });
  const oldOne = parseMapAnswer("map-facts", json([{ kind: "missing", text: "No CDE date.", homeSection: 4 }]));
  assert.ok(oldOne.ok);
  const parsed = parseMapAnswer(
    "map-facts",
    json([
      { kind: "check", question: "Which first name is right?", text: "The referral and the evaluation differ.", choices: ["Ana", "Bea", "", "Ana"], group: "answer-now", weight: "blocks", homeSection: 1, target: { part: "client-name", key: "", field: "firstName" } },
      { kind: "check", question: "Q", text: "T", choices: [], group: "check-outside", weight: "detail", homeSection: 0, target: { part: "client", key: "", field: "severityLevel" } },
    ]),
  );
  assert.ok(parsed.ok);
  const [first, second] = (parsed.answer as { openItems: Array<Record<string, unknown>> }).openItems;
  assert.deepEqual(first.choices, ["Ana", "Bea"]);
  assert.deepEqual(first.target, { part: "client-sheet", key: "client", field: "firstName" });
  assert.equal(second.target, undefined, "a field an answer cannot write is dropped");
  // The real run of 2026-12-04 aimed yes/no questions at a behavior's definition: an answer never writes a behavior.
  const behavior = parseMapAnswer("map-facts", json([{ kind: "check", question: "Should it count at once?", text: "", choices: [], group: "answer-now", weight: "changes", homeSection: 0, target: { part: "behaviors", key: "beh-6", field: "definition" } }]));
  assert.ok(behavior.ok);
  assert.equal((behavior.answer as { openItems: Array<Record<string, unknown>> }).openItems[0].target, undefined);
  assert.equal(openItemDisplay(old("oi-9", "check", "Should it count at once?", { itemRef: { part: "behaviors", itemId: "beh-6", field: "definition" } })).target, null, "nor does a stored item that names one");
});

test("an open item's target becomes the id of the item it names when the answer is saved", () => {
  const data = caseWith([]);
  const record: MapExtractionRecord = { id: "ex-2", kind: "map-facts", at: T1, run: "run-2", generation: {}, format: "json-schema", repaired: false, problems: [] };
  const saved = applyMapAnswer(
    data,
    {
      facts: { items: [{ key: "new-1", text: { value: "Moving in January", refs: [], origin: "extracted", check: null }, homeSection: 3 }] },
      openItems: {
        items: [
          { key: "new-open-1", kind: "check", question: "When is the move?", text: "", itemRef: null, target: { part: "facts", key: "new-1", field: "text" }, homeSection: 3, status: "open" },
          { key: "new-open-2", kind: "check", question: "Which date?", text: "", itemRef: null, target: { part: "client", key: "client", field: "evaluationDate" }, homeSection: null, status: "open" },
          { key: "new-open-3", kind: "check", question: "Nothing there", text: "", itemRef: null, target: { part: "caregivers", key: "new-9", field: "role" }, homeSection: null, status: "open" },
        ],
      },
    },
    record,
    new Set(["client", "openItems"]),
    T1,
  );
  const items = openItemsOf(saved.data);
  const factId = (mapPartView(saved.data, "facts").items[0] as { id: string }).id;
  assert.deepEqual(items.map((item) => item.itemRef), [{ part: "facts", itemId: factId, field: "text" }, { part: "client", itemId: "client", field: "evaluationDate" }, null]);
  assert.ok(items.every((item) => !("target" in item)));
});

test("the BCBA's answers reach what the AI reads from the map: the plan requests, and the map's update", () => {
  const data = caseWith([
    old("oi-1", "check", "Which evaluation date is right?", { question: "Which evaluation date is right?", itemRef: { part: "client", itemId: "client", field: "evaluationDate" } }),
    old("oi-2", "check", "Kept for later."),
    old("oi-3", "check", "Does the family want therapy in Spanish?", { question: "Does the family want therapy in Spanish?", choices: ["Yes", "No"] }),
  ]);
  let next = (answerOpenItem(data, "oi-1", { kind: "typed", value: "05/21/2026" }, {}, T1) as { data: CaseData }).data;
  next = (answerOpenItem(next, "oi-2", { kind: "later", value: "" }, {}, T1) as { data: CaseData }).data;
  next = (answerOpenItem(next, "oi-3", { kind: "choice", value: "Yes" }, {}, T1) as { data: CaseData }).data;
  // The date is in the client part as hers (where a later edit of hers wins: S5); only the answer kept on its item is sent apart.
  assert.deepEqual(herAnswers(next), [{ question: "Does the family want therapy in Spanish?", answer: "Yes" }]);
  const plan = JSON.parse(mapForPlanPrompt(next)) as { herAnswers: unknown; client: { items: Array<{ evaluationDate: unknown }> } };
  assert.deepEqual(plan.herAnswers, herAnswers(next));
  assert.equal(plan.client.items[0].evaluationDate, "05/21/2026");
  const herMap = JSON.parse(herMapForPrompt(next, ["client", "openItems"])!) as { openItems: { items: Array<{ id: string; answer: { value: string } }> } };
  assert.equal(herMap.openItems.items.find((item) => item.id === "oi-1")!.answer.value, "05/21/2026");
  assert.equal(JSON.parse(mapForPlanPrompt(data)).herAnswers, undefined, "no answers, no key");
});

/* The review of item 155 */

const nameItem = (choices: string[], field = "firstName") => old("oi-1", "check", "Which name?", { question: "Which name?", choices, itemRef: { part: "client-sheet", itemId: "client", field } });

test("M1: an answer that is not a name never becomes the client's name; it stays on the item as the BCBA's answer", () => {
  // A yes/no item about a name has no target: nothing it answers touches the sheet.
  const yesNo = caseWith([nameItem(["Yes", "No"], "preferredName")]);
  assert.equal(openItemDisplay(itemOf(yesNo, "oi-1")).target, null);
  let next = (answerOpenItem(yesNo, "oi-1", { kind: "choice", value: "Yes" }, {}, T1) as { data: CaseData }).data;
  assert.deepEqual(clientSheetOf(next), clientSheetOf(yesNo));
  assert.equal(itemOf(next, "oi-1").status, "resolved");
  // A real name item: a sentence typed in "Other…", or a full name in a first-name item, is kept on the item only.
  const names = caseWith([nameItem(["Mateo", "Matías"])]);
  for (const [typed, note] of [["Not sure, ask the mother", "not-a-name"], ["No", "not-a-name"], ["Matías 2", "not-a-name"], ["Matthew Ficticio", "name-kept"]]) {
    next = (answerOpenItem(names, "oi-1", { kind: "typed", value: typed }, {}, T1) as { data: CaseData }).data;
    assert.deepEqual(clientSheetOf(next), clientSheetOf(names), typed);
    assert.deepEqual(itemOf(next, "oi-1").answer, { kind: "typed", value: typed, at: T1, wrote: null, note }, typed);
  }
  // A choice the item never offered is not taken either.
  next = (answerOpenItem(names, "oi-1", { kind: "choice", value: "Lucas" }, {}, T1) as { data: CaseData }).data;
  assert.equal(clientSheetOf(next).client.firstName, "Mateo");
  assert.ok(isNameLike("María José") && isNameLike("O'Neil") && isNameLike("Jean-Luc") && !isNameLike("Yes") && !isNameLike("unknown") && !isNameLike("Ask the school about it"));
});

test("M2: an answer longer than its field is kept on the item, and the map is left as it was", () => {
  const data = caseWith([old("oi-1", "check", "Which evaluation date is right?", { itemRef: { part: "client", itemId: "client", field: "evaluationDate" } })]);
  const long = "05/21/2026, the date on the signed evaluation report";
  const result = answerOpenItem(data, "oi-1", { kind: "typed", value: long }, {}, T1);
  assert.notEqual(result, "item-not-found");
  const next = (result as { data: CaseData }).data;
  assert.deepEqual(itemOf(next, "oi-1").answer, { kind: "typed", value: long, at: T1, wrote: null, note: "too-long" });
  assert.equal(itemOf(next, "oi-1").status, "resolved");
  assert.equal(mapPartView(next, "client").versions.length, 1, "the client part did not change");
  // An answer about an item no longer in the map is kept too.
  const gone = caseWith([old("oi-1", "check", "Which role?", { itemRef: { part: "caregivers", itemId: "cg-9", field: "role" } })]);
  assert.equal(itemOf((answerOpenItem(gone, "oi-1", { kind: "typed", value: "Aunt" }, {}, T1) as { data: CaseData }).data, "oi-1").answer && (itemOf((answerOpenItem(gone, "oi-1", { kind: "typed", value: "Aunt" }, {}, T1) as { data: CaseData }).data, "oi-1").answer as { note: string }).note, "gone");
});

test("S1: a one-line answer never replaces a narrative field", () => {
  for (const [part, field] of [["facts", "text"], ["strengths", "text"], ["risks", "what"], ["deficits", "impact"], ["client", "diagnosis"], ["client", "schedule"], ["caregivers", "limits"], ["behaviors", "definition"]]) {
    assert.equal(openItemDisplay(old("oi-1", "check", "Q?", { itemRef: { part, itemId: "x-1", field } })).target, null, part + "." + field);
  }
  assert.ok(openItemDisplay(old("oi-1", "check", "Q?", { itemRef: { part: "client", itemId: "client", field: "evaluationDate" } })).target);
});

test("S2: a new answer, or Change, takes back the entry an earlier answer added to a list", () => {
  const data = caseWith([old("oi-1", "check", "Any other medication?", { itemRef: { part: "client", itemId: "client", field: "medications" } })]);
  const meds = (d: CaseData) => (mapPartView(d, "client").items[0] as unknown as { medications: Array<{ value: string }> }).medications.map((claim) => claim.value);
  let next = (answerOpenItem(data, "oi-1", { kind: "typed", value: "Drug A 5 mg" }, {}, T1) as { data: CaseData }).data;
  next = (answerOpenItem(next, "oi-1", { kind: "typed", value: "Drug B 5 mg" }, {}, T1) as { data: CaseData }).data;
  assert.deepEqual(meds(next), ["Melatonin 3 mg", "Drug B 5 mg"]);
  next = (answerOpenItem(next, "oi-1", null, {}, T1) as { data: CaseData }).data;
  assert.deepEqual(meds(next), ["Melatonin 3 mg"]);
});

test("S4: answers given in one sitting land in one version of each part they write", () => {
  const data = caseWith([
    old("oi-1", "check", "Date?", { itemRef: { part: "client", itemId: "client", field: "evaluationDate" } }),
    old("oi-2", "check", "Grade?", { itemRef: { part: "client", itemId: "client", field: "grade" } }),
  ]);
  const first = answerOpenItem(data, "oi-1", { kind: "typed", value: "05/21/2026" }, {}, T1) as { data: CaseData; versions: Record<string, number> };
  assert.deepEqual(Object.keys(first.versions).sort(), ["client", "openItems"]);
  const second = answerOpenItem(first.data, "oi-2", { kind: "typed", value: "Kindergarten" }, first.versions, T1) as { data: CaseData; versions: Record<string, number> };
  assert.equal(mapPartView(second.data, "client").versions.length, 2, "one edited version after the AI's");
  assert.equal(mapPartView(second.data, "openItems").versions.length, 2);
});

test("S6: several notes on empty values are one item, not one each; a client-name target needs two names", () => {
  const notes = { client: { severityLevel: { value: "", refs: [], origin: "extracted", check: "no severity level" }, evaluator: { value: "", refs: [], origin: "extracted", check: "no evaluator named" } } };
  const empty = { value: "", refs: [], origin: "extracted", check: "" };
  const client = { age: empty, diagnosis: empty, severityLevel: notes.client.severityLevel, evaluator: notes.client.evaluator, evaluationDate: empty, medications: [], school: empty, grade: empty, schedule: empty, iep: empty, otherServices: [], languages: [] };
  const parsed = parseMapAnswer("map-facts", JSON.stringify({ client, caregivers: [], settings: [], deficits: [], strengths: [], facts: [], openItems: [], report: [] }));
  assert.ok(parsed.ok);
  const open = (parsed.answer as { openItems: Array<{ question?: string; text: string }> }).openItems;
  assert.equal(open.length, 1);
  assert.equal(open[0].question, "Other details to confirm");
  assert.match(open[0].text, /no severity level/);
  assert.match(open[0].text, /no evaluator named/);
  const one = parseMapAnswer(
    "map-facts",
    JSON.stringify({ client: null, caregivers: [], settings: [], deficits: [], strengths: [], facts: [], report: [], openItems: [{ kind: "check", question: "Is Teo the name the family uses?", text: "", choices: ["Yes", "No"], group: "answer-now", weight: "changes", homeSection: 1, target: { part: "client-name", key: "", field: "preferredName" } }] }),
  );
  assert.ok(one.ok);
  // Kept as a marker (its answer is never sent), but it never writes the sheet: no names to choose from.
  const yesNo = (one.answer as { openItems: Array<{ target?: { part: string; field: string } }> }).openItems[0];
  assert.deepEqual(yesNo.target, { part: "client-sheet", key: "client", field: "preferredName" });
  const shownYesNo = openItemDisplay({ id: "oi-1", kind: "check", text: "", status: "open", choices: ["Yes", "No"], itemRef: { part: "client-sheet", itemId: "client", field: "preferredName" } });
  assert.equal(shownYesNo.target, null);
  assert.equal(shownYesNo.aboutName, true);
  const schema = mapAnswerSchema("map-behaviors") as { properties: { openItems: { items: { properties: { target: { properties: { part: { enum: string[] } } } } } } } };
  assert.ok(!schema.properties.openItems.items.properties.target.properties.part.enum.includes("behaviors"));
});

/* The check of fa4f977: answers that are not names, and names that must never be sent */

test("isNameLike: answer words and lowercase words are not names; real names, with their particles, are", () => {
  const not = ["Yes", "No", "yes", "Sí", "Not sure", "I'm not sure", "I don't know", "Don't know", "Dont know", "Idk", "Dunno", "Unclear", "Unknown", "Pending", "TBD", "Check with mom", "Same as before", "Ask mom", "Either", "Mom", "Mother", "No sé", "N/A", "Both", "None", "Neither", "Later", "Confirm", "mateo", "Ana María José Luz", "de la"];
  for (const text of not) assert.equal(isNameLike(text), false, text);
  const names = ["Mateo", "Matías", "Mary-Jo", "O'Neil", "Jean Luc", "Ana María", "Ana María José", "María de la Cruz", "Van Dijk", "Pieter van Dijk"];
  for (const text of names) assert.equal(isNameLike(text), true, text);
});

test("a typed answer that is not a name never reaches the client sheet, and is never sent", () => {
  const data = caseWith([nameItem(["Mateo", "Matías"])]);
  for (const typed of ["I don't know", "Check with mom", "Pending", "Same as before", "Idk", "Dunno", "TBD", "Mom"]) {
    const next = (answerOpenItem(data, "oi-1", { kind: "typed", value: typed }, {}, T1) as { data: CaseData }).data;
    assert.deepEqual(clientSheetOf(next), clientSheetOf(data), typed);
    assert.equal((itemOf(next, "oi-1").answer as { note: string }).note, "not-a-name", typed);
    assert.deepEqual(herAnswers(next), [], typed);
  }
});

test("the answer of an item about the client's name never leaves, even when it cannot write the sheet", () => {
  const sent = (data: CaseData) => [JSON.stringify(herAnswers(data)), mapForPlanPrompt(data), herMapForPrompt(data, ["client", "openItems"]) ?? ""].join("\n");
  // No names to choose from, or only one: a typed name is kept on the item, not written, not sent.
  for (const choices of [[], ["Mateo"]]) {
    const data = caseWith([nameItem(choices)]);
    const next = (answerOpenItem(data, "oi-1", { kind: "typed", value: "Santiago" }, {}, T1) as { data: CaseData }).data;
    assert.deepEqual(clientSheetOf(next), clientSheetOf(data));
    assert.equal((itemOf(next, "oi-1").answer as { note: string }).note, "name-kept");
    assert.equal(itemOf(next, "oi-1").status, "resolved");
    assert.ok(!sent(next).includes("Santiago"), "Santiago is never sent");
  }
  // A full name refused for a first name is not sent either; the choices of the item are not sent in <bcba-map>.
  const data = caseWith([nameItem(["Mateo", "Matías"])]);
  const refused = (answerOpenItem(data, "oi-1", { kind: "typed", value: "Matías Ficticio" }, {}, T1) as { data: CaseData }).data;
  assert.equal((itemOf(refused, "oi-1").answer as { note: string }).note, "name-kept");
  assert.ok(!sent(refused).includes("Matías"), "neither the refused full name nor the item's names are sent");
  // A name chosen and written to the sheet is not sent as an answer (the sheet hides it).
  const chosen = (answerOpenItem(data, "oi-1", { kind: "choice", value: "Matías" }, {}, T1) as { data: CaseData }).data;
  assert.equal(clientSheetOf(chosen).client.firstName, "Matías");
  assert.deepEqual(herAnswers(chosen), []);
  assert.ok(!(herMapForPrompt(chosen, ["openItems"]) ?? "").includes("Matías"));
  // Other answers are still sent.
  const other = caseWith([old("oi-2", "check", "Anything else?", { question: "Anything else?" })]);
  const answered = (answerOpenItem(other, "oi-2", { kind: "typed", value: "Half days at school" }, {}, T1) as { data: CaseData }).data;
  assert.deepEqual(herAnswers(answered), [{ question: "Anything else?", answer: "Half days at school" }]);
});

test("only a name the item offered is written to the client sheet; any other typed name is kept for you to add", () => {
  const data = caseWith([nameItem(["Mateo", "Matías"])]);
  // Capitalized answer words, and a new name, are kept on the item; the sheet does not change.
  for (const typed of ["Pendiente", "Desconocida", "Mamá", "Abuela", "Tía", "Preguntar", "Verificar", "Confirmar", "Ok", "Correct", "Undecided", "Nothing", "Nobody", "Santiago"]) {
    const next = (answerOpenItem(data, "oi-1", { kind: "typed", value: typed }, {}, T1) as { data: CaseData }).data;
    assert.deepEqual(clientSheetOf(next), clientSheetOf(data), typed);
    assert.equal((itemOf(next, "oi-1").answer as { wrote: unknown }).wrote, null, typed);
    assert.equal((itemOf(next, "oi-1").answer as { note: string }).note, "name-kept", typed);
    assert.deepEqual(herAnswers(next), [], typed);
  }
  // One of the offered names typed in another case or without its accent is that name, written as the item spells it.
  const typed = (answerOpenItem(data, "oi-1", { kind: "typed", value: "matias" }, {}, T1) as { data: CaseData }).data;
  assert.equal(clientSheetOf(typed).client.firstName, "Matías");
  assert.deepEqual(clientSheetOf(typed).client.nicknames, ["Teo", "Mateo"]);
});
