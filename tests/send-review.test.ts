/*
 * The screen before each send (T9, PR 5; item 62, decision 6): the confirmation rule, the full screen again when something new
 * appears, "¿Algo más que ocultar?" adding to the sheet and preparing the request again, values listed for the BCBA's review held until
 * she decides, and the app's own requests waiting for her. Invented data only; no request leaves the test.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mockProvider } from "../src/lib/providers/mock.ts";
import type { GenerateEvent, GenerateOptions, Provider } from "../src/lib/providers/types.ts";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import { CASE_FILE_NAME, MIGRATIONS, migrateCaseData, newCaseData, readCaseFile, serializeCaseFile, CASE_SCHEMA_VERSION, type CaseData } from "../src/main/case-file.ts";
import { prepareOutgoingRequest, outgoingSourcesOf, privacyFor, sourcesKeyOf, type PreparedRequest } from "../src/main/outgoing.ts";
import { runSectionGeneration } from "../src/main/section-generation.ts";
import {
  addToSheet,
  confirmationAfter,
  hiddenGroups,
  installSendReviews,
  pendingListed,
  reviewReasons,
  sendKeysOf,
  SendHeld,
  SendReviews,
  sheetKeyOf,
  type ChangeSheet,
} from "../src/main/send-review.ts";
import { CaseConfirmations, MemoryConfirmations } from "../src/main/send-review-store.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import type { SendReviewUpdate, SendScreen } from "../src/shared/send-review.ts";
import type { GenerationUpdateEvent } from "../src/shared/api.ts";
import { withEngine } from "./privacy-helpers.ts";

const RULES = path.join(process.cwd(), "rules");
const CASE_ID = "5b6f0f8e-2d7a-4c1e-9b3a-7e2f4d6c8a10";
const SHEET: ClientSheet = {
  client: { firstName: "Valeria", lastName: "Ficticia", dateOfBirth: "2020-03-14" },
  caregivers: [{ firstName: "Rosa", lastName: "Pérez", relation: "mother" }],
};
/** "rosa" in lowercase is listed for the BCBA's review (a sheet name that is a common word), not hidden. */
const SOURCE = "Parent interview, invented. Valeria Ficticia, DOB 03/14/2020, lives with her mother Rosa Pérez. She likes the rosa color. The teacher, Ms. Inventada Lunares, says she plays well.";
type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

function caseWith(sheet: ClientSheet, texts: readonly string[] = [SOURCE]): CaseData {
  const data = newCaseData({ id: CASE_ID, label: "V.F. invented", clientAge: { years: 6 }, now: new Date("2026-11-30T12:00:00Z") });
  return {
    ...data,
    sources: texts.map((text, i) => ({ id: `6f1c2a3e-0b1d-4c55-9a1e-${String(i + 1).padStart(12, "0")}`, kind: "text" as const, type: "parent-interview" as const, addedAt: data.createdAt, updatedAt: data.createdAt, text })),
    clientSheet: { sheet: sheet as CaseData["clientSheet"]["sheet"], history: [] },
  };
}

async function prepared(data: CaseData): Promise<PreparedRequest> {
  return withEngine(async () => {
    const privacy = privacyFor(data, { today: new Date("2026-11-30T12:00:00Z") });
    try {
      return await prepareOutgoingRequest({ section: "background-information", request: { kind: "draft" }, sources: outgoingSourcesOf(data), herSections: [], instructions: null, notes: null, rulesDir: RULES, privacy });
    } finally {
      await privacy.close();
    }
  });
}

/** A provider that records every request it gets and answers with a short text. */
function capturing(): { provider: Provider; bodies: string[] } {
  const bodies: string[] = [];
  return {
    bodies,
    provider: {
      ...mockProvider,
      async *generate(options: GenerateOptions): AsyncIterable<GenerateEvent> {
        bodies.push(JSON.stringify(options.prompt));
        yield { type: "text", delta: "Valeria is 6." };
        yield { type: "done", complete: true, stopReason: "end_turn", servedModel: "mock", usage: { uncachedInputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, reasoningTokens: null }, attempts: null };
      },
    },
  };
}

function send(request: PreparedRequest, provider: Provider, signal: AbortSignal): AsyncIterable<RunEvent> {
  return runSectionGeneration({ prepared: request, provider, credential: { kind: "api-key", apiKey: "test-key-not-real" }, model: "mock", effort: "high", maxOutputTokens: 100, section: "background-information", signal, save: async () => null }) as AsyncIterable<RunEvent>;
}

/** A gate with an in-memory confirmation, a sheet kept here, and the updates it sends the window. */
function gate(initial: ClientSheet = SHEET) {
  const store = new MemoryConfirmations();
  const state = { sheet: structuredClone(initial) };
  const changeSheet: ChangeSheet = async (_caseId, change) => {
    const next = change(state.sheet);
    if (!next) return "not-added";
    state.sheet = next;
    return "saved";
  };
  const reviews = new SendReviews({ store, changeSheet, now: () => "2026-11-30T12:00:00.000Z" });
  const updates: SendReviewUpdate[] = [];
  const screens = () => updates.filter((u): u is Extract<SendReviewUpdate, { type: "review" }> => u.type === "review").map((u) => u.screen);
  return { reviews, store, state, updates, screens };
}

/** Waits until `check` holds (a request reaching the screen is asynchronous). */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(check(), "timed out");
}

async function drain(events: AsyncIterable<RunEvent>): Promise<RunEvent[]> {
  const out: RunEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

/* The rule */

test("the rule: never confirmed shows the full screen; the same sheet, sources and values go with the one-line summary", async () => {
  const request = await prepared(caseWith(SHEET));
  const review = request.privacy.review!;
  const keys = sendKeysOf(CASE_ID, review.sheet, review.sourcesKey, request.privacy.foundValues, request.privacy.listedFindings);
  assert.deepEqual(reviewReasons(null, keys), ["first"]);
  // Confirmed without saying "rosa" may go: still listed, so the screen shows again.
  const without = confirmationAfter(null, keys, [], "2026-11-30T12:00:00.000Z");
  assert.deepEqual(reviewReasons(without, keys), ["listed"]);
  assert.deepEqual(pendingListed(without, keys), ["rosa"]);
  const confirmed = confirmationAfter(null, keys, ["rosa"], "2026-11-30T12:00:00.000Z");
  assert.deepEqual(reviewReasons(confirmed, keys), []);
  // Only hashes are kept: no value of the sheet is in what is stored.
  const stored = JSON.stringify(confirmed);
  for (const value of ["Valeria", "Ficticia", "Rosa", "rosa", "Pérez", "2020", "03/14"]) assert.ok(!stored.includes(value), value);
  assert.ok(confirmed.found.every((hash) => /^[0-9a-f]{64}$/u.test(hash)));
});

test("the rule: an edited sheet, a new or changed source, a new value found and a new value listed each bring the full screen back", async () => {
  const data = caseWith(SHEET);
  const first = await prepared(data);
  const keysOf = (r: PreparedRequest) => sendKeysOf(CASE_ID, r.privacy.review!.sheet, r.privacy.review!.sourcesKey, r.privacy.foundValues, r.privacy.listedFindings);
  const confirmed = confirmationAfter(null, keysOf(first), ["rosa"], "2026-11-30T12:00:00.000Z");
  assert.deepEqual(reviewReasons(confirmed, keysOf(await prepared(data))), []);
  // An edited sheet.
  const edited = caseWith({ ...SHEET, schools: ["Escuela Primaria Inventada"] });
  assert.ok(reviewReasons(confirmed, keysOf(await prepared(edited))).includes("sheet"));
  // A new source.
  const added = caseWith(SHEET, [SOURCE, "Observation, invented: Valeria played alone."]);
  assert.ok(reviewReasons(confirmed, keysOf(await prepared(added))).includes("sources"));
  // A source changed.
  assert.notEqual(sourcesKeyOf(caseWith(SHEET, [SOURCE + " Updated."])), sourcesKeyOf(data));
  // A new value found (a phone only the new text has) on the same sheet and sources: compared value by value.
  const keys = keysOf(first);
  const withPhone = { ...keys, found: [...keys.found, "f".repeat(64)] };
  assert.deepEqual(reviewReasons(confirmed, withPhone), ["found"]);
  // A new value listed.
  const withListed = { ...keys, listed: new Map([...keys.listed, ["vale", "e".repeat(64)]]) };
  assert.deepEqual(reviewReasons(confirmed, withListed), ["listed"]);
  assert.deepEqual(pendingListed(confirmed, withListed), ["vale"]);
  // A value found before, then not in a request of another kind, then again: still confirmed (the values seen accumulate).
  const fewer = confirmationAfter(confirmed, { ...keys, found: keys.found.slice(0, 1) }, [], "2026-11-30T12:00:00.000Z");
  assert.deepEqual(reviewReasons(fewer, keys), []);
  // After the sheet changes, what she let go as it is is asked again.
  const editedKeys = keysOf(await prepared(edited));
  assert.deepEqual(pendingListed(confirmed, editedKeys), ["rosa"]);
});

test("the sheet's fingerprint ignores how it was typed (spaces, empty values): saving the same sheet again changes nothing", () => {
  assert.equal(sheetKeyOf({ client: { firstName: " Valeria  ", lastName: "Ficticia" }, other: [] }), sheetKeyOf({ client: { firstName: "Valeria", lastName: "Ficticia" } }));
  assert.notEqual(sheetKeyOf({ client: { firstName: "Valeria" } }), sheetKeyOf({ client: { firstName: "Valeria", nicknames: ["Vale"] } }));
});

test("the screen's rows: grouped by person and value, every written form folded under its value", async () => {
  const request = await prepared(caseWith(SHEET, [SOURCE + " VALERIA FICTICIA and Valeria came back; Vale too."]));
  const groups = hiddenGroups(request.privacy.foundValues);
  assert.equal(groups[0].key, "CLIENT");
  assert.equal(groups[0].title, "Valeria Ficticia");
  const full = groups[0].values.find((value) => value.placeholders.includes("[CLIENT FULL NAME]"))!;
  assert.equal(full.value, "Valeria Ficticia");
  assert.deepEqual(full.forms, ["VALERIA FICTICIA", "Valeria Ficticia"]);
  assert.deepEqual(full.placeholders, ["[CLIENT FULL NAME]", "[CLIENT FULL NAME 1]"]);
  assert.equal(full.count, 2);
  assert.ok(groups[0].values.some((value) => value.forms.includes("Vale")));
  assert.ok(groups.some((group) => group.key === "CAREGIVER 1" && group.title === "Rosa Pérez"));
  assert.ok(groups.some((group) => group.kind === "dob"));
});

/* "Ocultar" and "¿Algo más que ocultar?" on the sheet */

test("adding to the sheet: to the other values, as another name of a person on it, or as a new person; limits respected", () => {
  assert.deepEqual(addToSheet(SHEET, "  Club  Delfines ", { to: "other" })?.other, ["Club Delfines"]);
  assert.deepEqual(addToSheet(SHEET, "Vale", { to: "person", group: "client", index: 0 })?.client.nicknames, ["Vale"]);
  assert.deepEqual(addToSheet(SHEET, "Rosi", { to: "person", group: "caregivers", index: 0 })?.caregivers?.[0].nicknames, ["Rosi"]);
  assert.deepEqual(addToSheet(SHEET, "Inventada Lunares", { to: "new-person" })?.professionals, [{ firstName: "Inventada", lastName: "Lunares" }]);
  assert.equal(addToSheet(SHEET, "   ", { to: "other" }), null);
  assert.equal(addToSheet(SHEET, "x".repeat(301), { to: "other" }), null);
  assert.equal(addToSheet(SHEET, "Rosi", { to: "person", group: "family", index: 3 }), null);
  assert.equal(addToSheet({ client: {}, other: Array.from({ length: 50 }, (_, i) => `v${i}`) }, "one more", { to: "other" }), null);
  // Already there: the sheet as it is.
  assert.deepEqual(addToSheet({ client: {}, other: ["Club Delfines"] }, "club delfines", { to: "other" })?.other, ["Club Delfines"]);
});

/* The gate */

test("a value listed for the BCBA's review is never sent until she confirms it; her confirmation is kept and the next send goes with the one-line summary", async () => {
  const { reviews, store, updates, screens } = gate();
  const { provider, bodies } = capturing();
  const data = caseWith(SHEET);
  const undo = installSendReviews(reviews);
  try {
    const controller = new AbortController();
    reviews.attach(controller.signal, 1, (update) => updates.push(update));
    const events = drain(send(await prepared(data), provider, controller.signal));
    await until(() => screens().length === 1);
    const screen = screens()[0];
    assert.equal(screen.startedBy, "her");
    assert.deepEqual(screen.reasons, ["first", ]);
    assert.deepEqual(screen.listed.map((value) => value.text), ["rosa"]);
    assert.deepEqual(screen.listed[0].reasons, ["common-word-name"]);
    assert.equal(bodies.length, 0, "nothing is sent while the screen waits");
    // "Enviar" with "rosa" undecided is refused, and still nothing is sent.
    assert.deepEqual(await reviews.answer(1, screen.reviewId, { kind: "send", asIs: [] }), { outcome: "undecided" });
    // Another window cannot answer.
    assert.deepEqual(await reviews.answer(2, screen.reviewId, { kind: "send", asIs: ["rosa"] }), { outcome: "not-waiting" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(bodies.length, 0);
    assert.deepEqual(await reviews.answer(1, screen.reviewId, { kind: "send", asIs: ["rosa"] }), { outcome: "ok" });
    await events;
    assert.equal(bodies.length, 1);
    assert.ok(!bodies[0].includes("Valeria") && !bodies[0].includes("Pérez"));
    assert.ok((await store.get(CASE_ID)) !== null);
    // Answered once: a second answer finds nothing waiting.
    assert.deepEqual(await reviews.answer(1, screen.reviewId, { kind: "cancel" }), { outcome: "not-waiting" });

    // The next request of the case: nothing new, so it goes, and the window is told (the one-line summary).
    const next = new AbortController();
    reviews.attach(next.signal, 1, (update) => updates.push(update));
    await drain(send(await prepared(data), provider, next.signal));
    assert.equal(bodies.length, 2);
    assert.equal(screens().length, 1, "no full screen the second time");
    const sent = updates.filter((u): u is Extract<SendReviewUpdate, { type: "sent" }> => u.type === "sent").at(-1)!.screen;
    assert.equal(sent.hiddenCount, screen.hiddenCount);
    assert.ok(sent.hiddenCount > 0);
    assert.deepEqual(sent.reasons, []);
    // "Ver el texto tal como se envía": the source exactly as sent, for that window only.
    const read = reviews.sentSource(1, sent.reviewId, sent.sources[0].id);
    assert.equal(read.outcome, "read");
    if (read.outcome === "read") {
      assert.ok(read.text.includes("[CLIENT FULL NAME]") && !read.text.includes("Valeria"));
      assert.ok(read.text.includes("rosa"));
    }
    assert.equal(reviews.sentSource(2, sent.reviewId, sent.sources[0].id).outcome, "not-found");
  } finally {
    undo();
  }
});

test("Cancelar: nothing is sent, and the request ends with why; a Stop while it waits sends nothing either", async () => {
  const { reviews, updates, screens } = gate();
  const { provider, bodies } = capturing();
  const undo = installSendReviews(reviews);
  try {
    const controller = new AbortController();
    reviews.attach(controller.signal, 1, (update) => updates.push(update));
    const events = drain(send(await prepared(caseWith(SHEET)), provider, controller.signal));
    await until(() => screens().length === 1);
    await reviews.answer(1, screens()[0].reviewId, { kind: "cancel" });
    const out = await events;
    assert.equal(bodies.length, 0);
    assert.ok(out.some((event) => event.type === "error" && event.code === "send_cancelled"));
    assert.ok(updates.some((u) => u.type === "closed" && u.reviewId === screens()[0].reviewId));

    const stopped = new AbortController();
    reviews.attach(stopped.signal, 1, (update) => updates.push(update));
    const later = drain(send(await prepared(caseWith(SHEET)), provider, stopped.signal));
    await until(() => screens().length === 2);
    stopped.abort();
    await later;
    assert.equal(bodies.length, 0);
    assert.equal(reviews.waiting, 0);
  } finally {
    undo();
  }
});

test("¿Algo más que ocultar?: the text joins the sheet, the request is prepared again with it, and the new screen shows it hidden", async () => {
  const { reviews, state, updates, screens } = gate();
  const { provider, bodies } = capturing();
  const undo = installSendReviews(reviews);
  try {
    const controller = new AbortController();
    const run = (sheet: ClientSheet) => async (signal: AbortSignal) => send(await prepared(caseWith(sheet)), provider, signal);
    const start = await run(state.sheet)(controller.signal);
    const events = drain(
      reviews.run({
        owner: 1,
        signal: controller.signal,
        notify: (update) => updates.push(update),
        start: () => start,
        again: async () => {
          const next = await run(state.sheet)(controller.signal);
          return () => next;
        },
      }),
    );
    await until(() => screens().length === 1);
    assert.ok(screens()[0].people.some((person) => person.group === "client" && person.label === "Valeria Ficticia"));
    assert.deepEqual(await reviews.answer(1, screens()[0].reviewId, { kind: "hide", text: "Inventada Lunares", target: { to: "new-person" } }), { outcome: "ok" });
    assert.deepEqual(state.sheet.professionals, [{ firstName: "Inventada", lastName: "Lunares" }]);
    assert.ok(updates.some((u) => u.type === "preparing"));
    // Prepared again: a new screen, the sheet changed, the teacher's name hidden now.
    await until(() => screens().length === 2);
    const again: SendScreen = screens()[1];
    assert.ok(again.reasons.includes("first"));
    assert.ok(again.groups.some((group) => group.kind === "professional" && group.title === "Inventada Lunares"));
    assert.equal(bodies.length, 0);
    // "Ocultar" on a listed value: it goes to the sheet's other values, and the request is prepared again once more.
    assert.deepEqual(await reviews.answer(1, again.reviewId, { kind: "hide", text: "rosa", target: { to: "other" } }), { outcome: "ok" });
    await until(() => screens().length === 3);
    const third = screens()[2];
    assert.deepEqual(third.listed, []);
    assert.deepEqual(await reviews.answer(1, third.reviewId, { kind: "send", asIs: [] }), { outcome: "ok" });
    await events;
    assert.equal(bodies.length, 1);
    for (const value of ["Inventada", "Lunares", "rosa", "Valeria"]) assert.ok(!bodies[0].includes(value), value);
    // A text that cannot be added is refused, and the request keeps waiting.
    const waiting = new AbortController();
    reviews.attach(waiting.signal, 1, (update) => updates.push(update));
    const more = drain(send(await prepared(caseWith({ ...state.sheet, schools: ["Escuela Inventada"] })), provider, waiting.signal));
    await until(() => screens().length === 4);
    assert.deepEqual(await reviews.answer(1, screens()[3].reviewId, { kind: "hide", text: "   ", target: { to: "other" } }), { outcome: "not-added" });
    assert.equal(reviews.waiting, 1);
    waiting.abort();
    await more;
  } finally {
    undo();
  }
});

test("the app's own requests: they go only when nothing is new since her confirmation, and otherwise wait for her and say so", async () => {
  const { reviews, updates, screens } = gate();
  const { provider, bodies } = capturing();
  const undo = installSendReviews(reviews);
  try {
    // The BCBA's request, confirmed; then, in the same run, the app's own request with the same case: it goes at once.
    const controller = new AbortController();
    reviews.attach(controller.signal, 1, (update) => updates.push(update));
    const data = caseWith(SHEET);
    const hers = drain(send(await prepared(data), provider, controller.signal));
    await until(() => screens().length === 1);
    await reviews.answer(1, screens()[0].reviewId, { kind: "send", asIs: ["rosa"] });
    await hers;
    await drain(send(await prepared(data), provider, controller.signal));
    assert.equal(bodies.length, 2);
    assert.equal(screens().length, 1);

    // The app's request with something new (a value only the AI's text holds: a phone): it waits, and the screen says the app started it.
    const appRequest = await prepared(caseWith(SHEET, [SOURCE, "Invented note: call (305) 555-0199."]));
    const app = drain(send(appRequest, provider, controller.signal));
    await until(() => screens().length === 2);
    assert.equal(screens()[1].startedBy, "app");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(bodies.length, 2, "the app's request waits");
    // She changes the sheet on it: the app's request is not sent (nothing to prepare again: she asks for it again).
    await reviews.answer(1, screens()[1].reviewId, { kind: "hide", text: "Club Delfines", target: { to: "other" } });
    const out = await app;
    assert.equal(bodies.length, 2);
    assert.ok(out.some((event) => event.type === "error" && event.code === "sheet_changed"));
  } finally {
    undo();
  }
});

test("fail closed: with the screen installed, a request whose run no window attached is not sent; with no screen installed (a script, a test) it goes", async () => {
  const { reviews } = gate();
  const { provider, bodies } = capturing();
  const undo = installSendReviews(reviews);
  try {
    const out = await drain(send(await prepared(caseWith(SHEET)), provider, new AbortController().signal));
    assert.equal(bodies.length, 0);
    assert.ok(out.some((event) => event.type === "error" && event.code === "not_reviewed"));
  } finally {
    undo();
  }
  await drain(send(await prepared(caseWith(SHEET)), provider, new AbortController().signal));
  assert.equal(bodies.length, 1);
});

test("schema 9: a version 8 case opens as never confirmed; a confirmation is kept as hashes; an older app refuses a version 9 case", () => {
  const data = caseWith(SHEET);
  const v8 = JSON.parse(serializeCaseFile(data)) as Record<string, unknown>;
  v8.schemaVersion = 8;
  const read = readCaseFile(JSON.stringify(v8));
  assert.ok(read.ok);
  if (read.ok) {
    assert.equal(read.migratedFrom, 8);
    assert.equal(read.data.sendReview, undefined);
  }
  assert.ok(CASE_SCHEMA_VERSION >= 9);
  const confirmation = { sheet: "a".repeat(64), sources: "b".repeat(64), found: ["c".repeat(64)], asIs: [], confirmedAt: "2026-11-30T12:00:00.000Z" };
  const again = readCaseFile(serializeCaseFile({ ...data, sendReview: confirmation }));
  assert.ok(again.ok && again.data.sendReview?.found[0] === "c".repeat(64));
  // A value written there by hand is not a hash: the file is damaged, never read as a confirmation.
  assert.equal(readCaseFile(serializeCaseFile({ ...data, sendReview: { ...confirmation, found: ["Valeria"] } })).ok, false);
  // An older app (version 8) reads a version 9 file as from a newer version, and never writes to it.
  const olderSteps = Object.fromEntries(Object.entries(MIGRATIONS).filter(([step]) => Number(step) < 8));
  assert.deepEqual(migrateCaseData({ ...v8, schemaVersion: 9 }, 8, olderSteps), { ok: false, problem: "newer-version" });
});

/* Review round 1 of PR 5 */

const EVERY_REASON_SHEET: ClientSheet = {
  client: { firstName: "Mateo", lastName: "Ficticio", dateOfBirth: "2014-03-19" },
  caregivers: [{ firstName: "Rosa", lastName: "Pérez", relation: "mother" }],
  family: [{ firstName: "Valeria", lastName: "Ficticio", relation: "sister" }],
  schools: ["José Martí Elementary School"],
  other: ["Club Delfines"],
  addresses: ["102 SW 1st St, Miami, FL 33135"],
};
/** One listed value of each kind the core lists (invented): what "Ocultar" must do with each. */
const EVERY_REASON_TEXT =
  "Mateo Ficticio, invented. She likes the rosa color. Mat came early. We saw los delfines. The scores are equivalent. Raw scores | 21 | 7 | 19 | 3 | 14 | 20. Receptive | 1 | 0 | 2. Room 33135. Motor skills improved.";
const EXPECTED: Record<string, { reason: string; hide: "person" | "other" | "cannot" }> = {
  rosa: { reason: "common-word-name", hide: "other" },
  Mat: { reason: "possible-nickname", hide: "person" },
  delfines: { reason: "other-word", hide: "other" },
  vale: { reason: "name-inside-word", hide: "cannot" },
  "1 | 0 | 2": { reason: "possible-sheet-value", hide: "cannot" },
  "33135": { reason: "possible-sheet-value", hide: "other" },
  Motor: { reason: "sound-alike", hide: "person" },
};

/** A request of the case waiting on its screen, with a gate of its own. */
async function waitingFor(sheet: ClientSheet, texts: readonly string[]) {
  const g = gate(sheet);
  const { provider, bodies } = capturing();
  const controller = new AbortController();
  g.reviews.attach(controller.signal, 1, (update) => g.updates.push(update));
  const restore = installSendReviews(g.reviews);
  // "Ocultar" that changed the sheet ends this request with "prepare it again" (outside a window's run, nothing restarts it).
  const events = drain(send(await prepared(caseWith(sheet, texts)), provider, controller.signal)).catch((error: unknown) => {
    if (error instanceof SendHeld && error.code === "prepare_again") return [];
    throw error;
  });
  await until(() => g.screens().length === 1);
  return { ...g, bodies, controller, events, restore, screen: g.screens()[0] };
}

test("Ocultar on each kind of listed value: hidden where the row says, or, when no change of the sheet can hide it, nothing written and why", async () => {
  const first = await waitingFor(EVERY_REASON_SHEET, [EVERY_REASON_TEXT]);
  const listed = first.screen.listed;
  first.controller.abort();
  await first.events;
  first.restore();
  assert.deepEqual(listed.map((value) => value.text).sort(), Object.keys(EXPECTED).sort());
  for (const value of listed) {
    const expected = EXPECTED[value.text];
    assert.ok(value.reasons.includes(expected.reason as never), value.text);
    // What the row says "Ocultar" would do.
    if (expected.hide === "cannot" && expected.reason === "name-inside-word") {
      assert.equal(value.hide, null, value.text);
      assert.deepEqual(value.words, ["equivalent"]);
    } else if (expected.hide === "person") assert.equal(value.hide?.as, "person", value.text);
    else assert.deepEqual(value.hide, { as: "other" }, value.text);

    const w = await waitingFor(EVERY_REASON_SHEET, [EVERY_REASON_TEXT]);
    try {
      const before = structuredClone(w.state.sheet);
      const result = await w.reviews.answer(1, w.screen.reviewId, { kind: "hide-listed", text: value.text });
      if (expected.hide === "cannot") {
        // Nothing written to her sheet, and the request still waits for her.
        assert.deepEqual(result, { outcome: "cannot-hide" }, value.text);
        assert.deepEqual(w.state.sheet, before, value.text);
        assert.equal(w.reviews.waiting, 1);
        continue;
      }
      assert.deepEqual(result, { outcome: "ok" }, value.text);
      if (expected.hide === "person") assert.ok(w.state.sheet.client.nicknames?.includes(value.text), value.text);
      else assert.ok(w.state.sheet.other?.includes(value.text), value.text);
      // Prepared again with her new sheet: no longer listed, and not in what would be sent.
      const again = await prepared(caseWith(w.state.sheet, [EVERY_REASON_TEXT]));
      assert.ok(!again.privacy.listedFindings.some((finding) => finding.text === value.text), value.text);
      const sent = again.prompt.sources[0].text;
      assert.ok(!new RegExp("(?<![\\p{L}\\p{N}])" + value.text + "(?![\\p{L}\\p{N}])", "u").test(sent), value.text);
      // A form of a person's name goes as that person's placeholder, the one the row showed.
      if (expected.hide === "person") {
        const placeholder = value.hide?.as === "person" ? value.hide.placeholder : "";
        assert.equal(placeholder, "[CLIENT NICKNAME]", value.text);
        assert.ok(again.privacy.foundValues.some((found) => found.forms.includes(value.text) && found.placeholder === placeholder), value.text);
        assert.ok(again.prompt.sources[0].text.includes(placeholder), value.text);
      }
    } finally {
      w.controller.abort();
      await w.events;
      w.restore();
    }
  }
});

test("her 'Puede ir tal cual' choices hold across a new or changed source, and are asked again only when the sheet changes", async () => {
  const data = caseWith(SHEET);
  const keysOf = (r: PreparedRequest) => sendKeysOf(CASE_ID, r.privacy.review!.sheet, r.privacy.review!.sourcesKey, r.privacy.foundValues, r.privacy.listedFindings);
  const confirmed = confirmationAfter(null, keysOf(await prepared(data)), ["rosa"], "2026-11-30T12:00:00.000Z");
  const added = keysOf(await prepared(caseWith(SHEET, [SOURCE, "Observation, invented: she wore a rosa shirt."])));
  assert.ok(reviewReasons(confirmed, added).includes("sources"));
  assert.deepEqual(pendingListed(confirmed, added), []);
  // Confirmed with the new source: still let go.
  assert.ok(confirmationAfter(confirmed, added, [], "2026-11-30T12:00:00.000Z").asIs.includes(added.listed.get("rosa")!));
  const edited = keysOf(await prepared(caseWith({ ...SHEET, schools: ["Escuela Primaria Inventada"] })));
  assert.deepEqual(pendingListed(confirmed, edited), ["rosa"]);
});

test("her confirmation cannot be saved: 'Enviar' answers not-saved, nothing is sent, and the request keeps waiting", async () => {
  const store = new MemoryConfirmations();
  const failing = { get: (caseId: string) => store.get(caseId), set: async () => false };
  const reviews = new SendReviews({ store: failing, changeSheet: async () => "not-saved" });
  const { provider, bodies } = capturing();
  const undo = installSendReviews(reviews);
  const controller = new AbortController();
  const screens: SendScreen[] = [];
  try {
    reviews.attach(controller.signal, 1, (update) => update.type === "review" && screens.push(update.screen));
    const events = drain(send(await prepared(caseWith(SHEET)), provider, controller.signal));
    await until(() => screens.length === 1);
    assert.deepEqual(await reviews.answer(1, screens[0].reviewId, { kind: "send", asIs: ["rosa"] }), { outcome: "not-saved" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(bodies.length, 0);
    assert.equal(reviews.waiting, 1);
    controller.abort();
    await events;
    assert.equal(bodies.length, 0);
  } finally {
    undo();
  }
});

test("the confirmation in a real case folder: written and read back as hashes only; a case that cannot be read is never confirmed", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-send-review-"));
  try {
    const cases = new CaseLibrary({ location: async () => ({ folder, isDefault: false }), log: () => undefined });
    const created = await cases.create({ label: "Invented case" });
    assert.equal(created.outcome, "created");
    const caseId = created.outcome === "created" ? created.case.id : "";
    const store = new CaseConfirmations(cases);
    assert.equal(await store.get(caseId), null);
    const confirmation = { sheet: "a".repeat(64), sources: "b".repeat(64), found: ["c".repeat(64)], asIs: ["d".repeat(64)], confirmedAt: "2026-11-30T12:00:00.000Z" };
    assert.equal(await store.set(caseId, confirmation), true);
    assert.deepEqual(await store.get(caseId), confirmation);
    const caseFile = path.join(folder, readdirSync(folder)[0], CASE_FILE_NAME);
    const onDisk = JSON.parse(readFileSync(caseFile, "utf8"));
    assert.equal(onDisk.schemaVersion, CASE_SCHEMA_VERSION);
    assert.deepEqual(onDisk.sendReview, confirmation);
    // A case written by a newer app: never read as confirmed, never written to.
    writeFileSync(caseFile, JSON.stringify({ ...onDisk, schemaVersion: CASE_SCHEMA_VERSION + 1 }));
    const fresh = new CaseConfirmations(new CaseLibrary({ location: async () => ({ folder, isDefault: false }), log: () => undefined }));
    assert.equal(await fresh.get(caseId), null);
    assert.equal(await fresh.set(caseId, confirmation), false);
    assert.equal(JSON.parse(readFileSync(caseFile, "utf8")).schemaVersion, CASE_SCHEMA_VERSION + 1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("every IPC start of a request about a case goes through the screen: generations start only through startSectionRun, which runs SendReviews.run", () => {
  const source = readFileSync(path.join(process.cwd(), "src/main/ipc.ts"), "utf8");
  // Two starts: the development check's mock generation (about no case) and startSectionRun.
  const starts = [...source.matchAll(/generations\.start\(/gu)];
  assert.equal(starts.length, 2);
  assert.ok(source.slice(source.indexOf("startMockGeneration, (event"), starts[0].index! + 200).includes("runDevCheckGeneration"));
  const wrapper = source.slice(source.indexOf("const startSectionRun = async"), starts[1].index!);
  assert.ok(wrapper.includes("reviews.run({"));
  // Every handler that starts a request about a case calls it.
  for (const channel of ["startSectionGeneration", "checkSection", "startMapDraft", "startMapReview", "startPlanDraft", "startPlanFocus", "startTextAssist", "startPlanReview", "startAiReview", "judgeSection", "judgePlan"]) {
    const at = source.indexOf(`IPC_CHANNELS.${channel}, (event`);
    assert.ok(at !== -1, channel);
    assert.ok(source.slice(at, source.indexOf("});", at)).includes("startSectionRun("), channel);
  }
});
