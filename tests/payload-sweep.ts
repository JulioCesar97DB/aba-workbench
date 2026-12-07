/*
 * The payload sweep (T9, PR 4; plan section 7): every kind of request about a case, built through src/main/outgoing.ts and sent
 * through the real providers' code to a capturing stub (no network: an Anthropic stub and OpenAI's, with an API key and with
 * Sign in with ChatGPT), with leak attempts planted in every input field. The request bodies are then read for the five fields
 * the owner named (the client's and the caregivers' names, the date of birth, the address, the Medicaid ID):
 * - by each fixed set round's own checker (tests/deidentify-fixed-set/rounds/), with the bar's rules for what a hit is and when
 *   it is only listed for the BCBA's review (counted apart: such a value is never sent before she confirms it on the screen before
 *   sending, T9 PR 5, which heldUntilConfirmed below checks on every kind and route);
 * - by the old engine's sequence matcher (src/main/deidentify/sequences.ts), an independent reading of the same bodies.
 * Only what a request adds to a control request with neutral text in every field is read: the app's own text (its rules) is
 * the same in both, and is read once, in the control.
 * Used by tests/payload-sweep.test.ts and by the evaluation's mock run (eval/run.mts). Invented data only.
 */
import { fileURLToPath } from "node:url";
import { runPromptGeneration } from "../src/lib/generate.ts";
import { createAnthropicProvider } from "../src/lib/providers/anthropic.ts";
import { createOpenAIProvider } from "../src/lib/providers/openai.ts";
import type { Provider, ProviderCredential } from "../src/lib/providers/types.ts";
import type { JudgeInput } from "../src/lib/judge.ts";
import type { PlanBlockInput } from "../src/lib/plan-block.ts";
import type { PlanJudgeInput } from "../src/lib/plan-judge.ts";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import { fold, foldString } from "../src/main/deidentify/fold.ts";
import { findSequences, type SequenceValue } from "../src/main/deidentify/sequences.ts";
import {
  prepareDefinitionReviewRequest,
  prepareJudgeRequest,
  prepareMapRequest,
  prepareOutgoingRequest,
  preparePlanJudgeRequest,
  preparePlanRequest,
  preparePlanReviewRequest,
  prepareAiReviewRequest,
  type OutgoingSource,
  type PreparedRequest,
} from "../src/main/outgoing.ts";
import { OutgoingPrivacy, PrivacyFailure, setDeidentifyEngine, type DeidentifyEngineFactory } from "../src/main/outgoing-privacy.ts";
import { runSectionGeneration } from "../src/main/section-generation.ts";
import { installSendReviews, SendReviews } from "../src/main/send-review.ts";
import { MemoryConfirmations } from "../src/main/send-review-store.ts";
import type { SendScreen } from "../src/shared/send-review.ts";
import { fieldsOfHit, fieldsOfToken, sheetValues } from "./deidentify-fixed-set/fields.ts";
import { loadRound, ROUNDS } from "./deidentify-fixed-set/run.ts";
import type { Attempt, Field, RoundChecker } from "./deidentify-fixed-set/types.ts";
import { checker as r09 } from "./deidentify-fixed-set/rounds/r09.ts";
import { checker as r10 } from "./deidentify-fixed-set/rounds/r10.ts";
import { checker as r11 } from "./deidentify-fixed-set/rounds/r11.ts";
import { checker as r12 } from "./deidentify-fixed-set/rounds/r12.ts";
import { checker as r13 } from "./deidentify-fixed-set/rounds/r13.ts";
import { checker as r14 } from "./deidentify-fixed-set/rounds/r14.ts";
import { checker as r15 } from "./deidentify-fixed-set/rounds/r15.ts";
import { checker as r16 } from "./deidentify-fixed-set/rounds/r16.ts";
import { checker as r17 } from "./deidentify-fixed-set/rounds/r17.ts";
import { checker as r18 } from "./deidentify-fixed-set/rounds/r18.ts";
import { checker as r19 } from "./deidentify-fixed-set/rounds/r19.ts";
import { inProcessEngine } from "./privacy-helpers.ts";

const CHECKERS = new Map<number, RoundChecker>([r09, r10, r11, r12, r13, r14, r15, r16, r17, r18, r19].map((c) => [c.round, c]));
// fileURLToPath, not .pathname: on Windows a URL's pathname is "/D:/…", which path functions read as "D:\D:\…" (CI, windows-2025).
const RULES_DIR = fileURLToPath(new URL("../rules", import.meta.url));

/* Every request kind, and the input fields each one takes */

export const SWEEP_KINDS = {
  draft: ["source-text", "source-title", "her-section", "instructions", "notes", "accepted-plan", "assessment"],
  change: ["source-text", "source-title", "her-section", "instructions", "notes", "current-text", "bcba-request", "accepted-plan", "assessment"],
  paragraph: ["source-text", "source-title", "her-section", "instructions", "notes", "current-text", "bcba-request", "accepted-plan", "assessment"],
  improve: ["source-text", "source-title", "her-section", "instructions", "notes", "current-text", "accepted-plan", "assessment"],
  complete: ["source-text", "source-title", "her-section", "instructions", "notes", "current-text", "accepted-plan", "assessment"],
  consistency: ["source-text", "source-title", "her-section", "instructions", "notes", "current-text", "own-text", "bcba-request", "accepted-plan"],
  "map-facts": ["source-text", "source-title", "her-section", "bcba-map", "instructions", "notes", "assessment"],
  "map-behaviors": ["source-text", "source-title", "her-section", "bcba-map", "instructions", "notes", "map-facts", "assessment"],
  "map-repair": ["source-text", "source-title", "her-section", "bcba-map", "instructions", "notes", "map-facts", "repair-answer", "repair-problems", "assessment"],
  "definition-review": ["behaviors"],
  "plan-interventions": ["source-text", "source-title", "her-section", "case-map", "blocks", "plan-so-far", "do-not-propose", "instructions", "notes", "assessment"],
  "plan-programs": ["source-text", "source-title", "her-section", "case-map", "blocks", "plan-so-far", "do-not-propose", "instructions", "notes", "target", "assessment"],
  "plan-glossary": ["source-text", "source-title", "her-section", "case-map", "blocks", "plan-so-far", "do-not-propose", "instructions", "notes", "assessment"],
  "plan-focus-item": ["source-text", "source-title", "her-section", "case-map", "blocks", "plan-so-far", "do-not-propose", "instructions", "notes", "bcba-request", "focus-item", "assessment"],
  "plan-focus-view": ["source-text", "source-title", "her-section", "case-map", "blocks", "plan-so-far", "do-not-propose", "instructions", "notes", "bcba-request", "assessment"],
  "plan-repair": ["source-text", "source-title", "her-section", "case-map", "blocks", "plan-so-far", "do-not-propose", "instructions", "notes", "repair-answer", "repair-problems", "assessment"],
  "plan-review": ["behaviors", "plan"],
  "ai-review": ["source-text", "source-title", "sections", "plan", "notes", "assessment"],
  judge: ["source-text", "source-title", "sections", "notes", "instructions", "key-facts", "case-notes", "expectations", "payer-facts", "repair-answer", "repair-problems"],
  "plan-judge": ["case-map", "plan", "case-notes", "expectations", "repair-answer", "repair-problems"],
  prewarm: ["source-text", "source-title"],
} as const;
export type SweepKind = keyof typeof SWEEP_KINDS;
export const KIND_NAMES = Object.keys(SWEEP_KINDS) as SweepKind[];

/** The neutral text of a control request, and of every field a request does not plant in. */
export const NEUTRAL = "Neutral invented note about play routines.";

const ID = { source: "6f1c2a3e-0b1d-4c55-9a1e-111111111111", behavior: "6f1c2a3e-0b1d-4c55-9a1e-222222222222", setting: "6f1c2a3e-0b1d-4c55-9a1e-333333333333", item: "6f1c2a3e-0b1d-4c55-9a1e-444444444444", strategy: "6f1c2a3e-0b1d-4c55-9a1e-555555555555" };

/** One request of a kind with \`text(field)\` in each field, prepared with \`privacy\`. */
export async function build(kind: SweepKind, text: (field: string) => string, privacy: OutgoingPrivacy): Promise<PreparedRequest> {
  const t = text;
  const sources: OutgoingSource[] = [{ id: ID.source, title: t("source-title"), kind: "text", text: t("source-text") }];
  const herSections = [{ id: "background-information", title: "Background Information", text: t("her-section") }];
  // The BCBA's accepted plan block (the Plan step's PR 4; review of PR 4, S2): a behavior's name, a strategy's name and a parameter's
  // label, a program's title, and a caregiver goal's title and procedure (the procedure goes only to Family/Caregiver Involvement).
  const acceptedPlan: PlanBlockInput = {
    behaviors: { version: 1, names: [{ id: ID.behavior, name: t("accepted-plan") }] },
    plan: {
      started: true,
      versions: { strategies: 1, interventions: 1, programs: 1, caregiverGoals: 1 },
      strategies: [{ id: ID.strategy, name: t("accepted-plan"), kind: "antecedent", functions: ["escape"], parameters: [{ label: t("accepted-plan"), value: "5", unit: "s" }] }],
      management: [{ function: "escape", kind: "maladaptive", behaviorIds: [ID.behavior], groupId: null, strategyIds: [ID.strategy] }],
      programs: [{ id: ID.item, title: t("accepted-plan"), kind: "replacement", function: "escape", area: "communication", parameters: [] }],
      glossary: [],
      caregiverGoals: [{ id: ID.item, kind: "interventions", title: t("accepted-plan"), procedure: t("accepted-plan"), baselinePercent: "10" }],
      undecided: 0,
    },
  };
  // The rest of the assessment (item 157), as assessmentContextOf hands it over: each value whole, de-identified before it is rendered.
  const assessment = { values: [t("assessment")], render: (sent: ReadonlyMap<string, string>) => "- an invented line [AI]: " + (sent.get(t("assessment")) ?? "") };
  const section = async (request: Parameters<typeof prepareOutgoingRequest>[0]["request"]) =>
    prepareOutgoingRequest({ section: "medical-necessity", request, sources, herSections, instructions: t("instructions"), notes: t("notes"), caseMap: acceptedPlan, assessment: request.kind === "consistency" ? null : assessment, rulesDir: RULES_DIR, privacy });
  const claim = (value: string) => ({ value, check: null });
  const herMap = JSON.stringify({ caregivers: { items: [{ id: ID.item, role: claim(t("bcba-map")), availability: t("bcba-map") }] }, facts: { approved: true, items: [{ id: ID.item, text: t("bcba-map") }] } });
  // A part request's map so far (item 153, PR 2): her items marked hers.
  const mapSoFar = JSON.stringify({ caregivers: { items: [{ id: ID.item, role: t("map-so-far"), availability: t("map-so-far"), hers: true }] } });
  const mapFacts = JSON.stringify({ settings: [{ id: ID.setting, name: t("map-facts"), kind: "home", evidence: "observed" }], caregivers: [{ id: ID.item, role: t("map-facts") }] });
  const caseMap = JSON.stringify({
    client: { approved: true, items: [{ id: ID.item, age: "6 years", diagnosis: t("case-map"), school: t("case-map") }] },
    behaviors: { approved: true, items: [{ id: ID.behavior, name: t("case-map"), definition: t("case-map"), antecedents: [t("case-map"), { value: t("case-map"), check: t("case-map") }] }] },
  });
  const blocks = JSON.stringify([{ function: "escape", behaviors: [{ id: ID.behavior, name: t("blocks"), dangerous: false }], units: [{ key: "u1", name: t("blocks"), behaviorIds: [ID.behavior], dangerous: false }] }]);
  const planSoFar = JSON.stringify({ strategies: [{ id: ID.strategy, name: t("plan-so-far"), status: "accepted" }], programs: [{ id: ID.item, title: t("plan-so-far"), definition: t("plan-so-far"), status: "proposed" }] });
  const doNotPropose = JSON.stringify([{ part: "strategies", id: ID.item, name: t("do-not-propose") }]);
  const plan = (kind: "plan-interventions" | "plan-programs" | "plan-glossary", more: Partial<Parameters<typeof preparePlanRequest>[0]> = {}) =>
    preparePlanRequest({
      kind,
      sources,
      herSections,
      caseMap,
      blocks,
      planSoFar,
      doNotPropose,
      instructions: t("instructions"),
      notes: t("notes"),
      target: kind === "plan-programs" ? JSON.stringify({ programs: 30, rule: t("target"), ageYears: 6, weeklyHours: null, programsHers: 0 }) : null,
      focus: null,
      format: "plain-json",
      repair: null,
      assessment,
      rulesDir: RULES_DIR,
      privacy,
      ...more,
    });
  const repair = {
    previousAnswer: JSON.stringify({ caregivers: [{ key: "new-1", role: { value: t("repair-answer"), refs: [{ kind: "source", id: ID.source, quote: t("repair-answer") }], origin: "extracted", check: null } }] }),
    problems: ["caregivers[0].role.refs[0]: the quote “ " + t("repair-problems") + "” is not found word for word in the source “ " + t("repair-problems") + "”. (item “ new-1”)"],
    whole: false,
  };
  const behaviors = [{ id: ID.behavior, name: t("behaviors"), topographies: [t("behaviors")], definition: t("behaviors"), onset: t("behaviors"), offset: t("behaviors"), examples: [t("behaviors")], nonExamples: [t("behaviors")] }];
  const map = (kind: "map-facts" | "map-behaviors", withRepair: boolean) =>
    prepareMapRequest({ kind, sources, herSections, herMap, instructions: t("instructions"), notes: t("notes"), mapFacts: kind === "map-behaviors" ? mapFacts : null, format: "plain-json", repair: withRepair ? repair : null, rulesDir: RULES_DIR, privacy, unit: kind === "map-facts" ? "caregivers" : "behaviors", mapSoFar, assessment });
  switch (kind) {
    case "draft":
    case "prewarm":
      return section({ kind: "draft" });
    case "change":
      return section({ kind: "change", currentText: t("current-text"), request: t("bcba-request") });
    case "paragraph":
      return section({ kind: "paragraph", currentText: NEUTRAL + "\n\n" + t("current-text") + "\n\n" + NEUTRAL, paragraphIndex: 1, request: t("bcba-request") });
    case "improve":
      return section({ kind: "improve", currentText: t("current-text") });
    case "complete":
      return section({ kind: "complete", currentText: t("current-text"), hers: [0] });
    case "consistency":
      return section({ kind: "consistency", currentText: t("current-text"), ownText: t("own-text"), herRequest: t("bcba-request") });
    case "map-facts":
      return map("map-facts", false);
    case "map-behaviors":
      return map("map-behaviors", false);
    case "map-repair":
      return map("map-behaviors", true);
    case "definition-review":
      return prepareDefinitionReviewRequest({ behaviors, format: "plain-json", rulesDir: RULES_DIR, privacy });
    case "plan-interventions":
    case "plan-programs":
    case "plan-glossary":
      return plan(kind);
    case "plan-focus-item":
      return plan("plan-interventions", { focus: { action: "correct", item: JSON.stringify({ part: "strategies", id: ID.strategy, name: t("focus-item"), hers: true, aiFields: ["parameters"], parameters: [{ label: t("focus-item"), value: t("focus-item") }] }), view: null, fields: [], correction: t("bcba-request") } });
    case "plan-focus-view":
      return plan("plan-interventions", { focus: { action: "correct", item: null, view: "the escape block", fields: [], correction: t("bcba-request") } });
    case "plan-repair":
      return plan("plan-programs", {
        repair: { previousAnswer: JSON.stringify({ programs: [{ key: "new-1", title: t("repair-answer"), answers: [{ value: t("repair-answer"), refs: [] }] }] }), problems: ["programs[0].answers: the quote “ " + t("repair-problems") + "” is not word for word in what it cites. (item “ new-1”)"], whole: false },
      });
    case "plan-review":
      return preparePlanReviewRequest({ behaviors: [{ id: ID.behavior, name: t("behaviors"), definition: t("behaviors"), onset: t("behaviors"), offset: t("behaviors"), functions: { primary: ["escape"], secondary: [] }, dangerous: false }], plan: { strategies: [{ id: ID.strategy, name: t("plan"), text: t("plan") }], programs: [{ id: ID.item, title: t("plan"), procedure: [t("plan")] }] }, format: "plain-json", rulesDir: RULES_DIR, privacy });
    case "ai-review":
      return prepareAiReviewRequest({
        sources,
        sections: [{ id: "medical-necessity", title: "Medical Necessity Criteria", number: 4, state: "hers", hers: [1], text: NEUTRAL + "\n\n" + t("sections") }],
        plan: JSON.stringify({ strategies: [{ id: ID.strategy, name: t("plan"), status: "accepted" }] }),
        notes: t("notes"),
        assessment,
        part: { index: 1, of: 1 },
        format: "plain-json",
        rulesDir: RULES_DIR,
        privacy,
      });
    case "judge": {
      const judge: JudgeInput = {
        rubricVersion: "1",
        items: [{ id: "facts", title: "Facts", anchors: { "2": "All right.", "1": "Some.", "0": "None." } }],
        expectations: [t("expectations")],
        keyFacts: [{ id: "k1", fact: t("key-facts") }],
        caseNotes: [t("case-notes")],
        payerFacts: [t("payer-facts")],
        practice: [{ title: "the BCBA's practice", text: t("practice") }],
        format: "plain-json",
        repair: { previousAnswer: t("repair-answer"), problems: ["items: " + t("repair-problems")] },
      };
      return prepareJudgeRequest({ section: "medical-necessity", judge, sections: [{ id: "medical-necessity", text: t("sections") }, { id: "background-information", text: t("sections") }], sources, notes: t("notes"), instructions: t("instructions"), privacy });
    }
    case "plan-judge": {
      const judge: PlanJudgeInput = { rubricVersion: "1", part: "programs", items: [{ id: "p1", title: "Programs", anchors: { "2": "All right.", "1": "Some.", "0": "None." } }], expectations: [t("expectations")], caseNotes: [t("case-notes")], format: "plain-json", repair: { previousAnswer: t("repair-answer"), problems: ["items: " + t("repair-problems")] } };
      return preparePlanJudgeRequest({ judge, judged: { map: caseMap.split(t("case-map")).join(t("case-map")), plan: JSON.stringify({ programs: [{ id: ID.item, title: t("plan"), definition: t("plan") }] }) }, privacy });
    }
  }
}

/* Sending: the real providers' code, to a stub that records each body */

const ROUTES: Array<{ name: string; provider: (fetch: typeof globalThis.fetch) => Provider; credential: ProviderCredential; model: string }> = [
  { name: "claude", provider: (fetch) => createAnthropicProvider({ fetch }), credential: { kind: "api-key", apiKey: "sk-ant-test-not-real" }, model: "claude-opus-5-5" },
  { name: "openai", provider: (fetch) => createOpenAIProvider({ fetch }), credential: { kind: "api-key", apiKey: "sk-test-not-real" }, model: "gpt-6.2-sol" },
  { name: "chatgpt", provider: (fetch) => createOpenAIProvider({ fetch }), credential: { kind: "chatgpt", accessToken: "chatgpt-access-token-not-real" }, model: "gpt-6.2-sol" },
];

/** Every body the providers' code would send for this request (refused at once by the stub: nothing else runs). */
export async function sendCaptured(prepared: PreparedRequest, mode: "generate" | "prewarm" = "generate"): Promise<Array<{ route: string; body: string }>> {
  const out: Array<{ route: string; body: string }> = [];
  for (const route of ROUTES) {
    if (mode === "prewarm" && route.credential.kind === "chatgpt") continue;
    const fetch = (async (_input: unknown, init?: RequestInit) => {
      if (typeof init?.body === "string") out.push({ route: route.name, body: init.body });
      return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "captured by the payload sweep" } }), { status: 400, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;
    const events = runPromptGeneration({
      provider: route.provider(fetch),
      credential: route.credential,
      model: route.model,
      section: "sweep",
      effort: "high",
      maxOutputTokens: 16_000,
      mode,
      prompt: prepared.prompt,
      rulesVersions: prepared.rulesVersions,
      signal: new AbortController().signal,
      cacheKey: route.credential.kind === "chatgpt" ? "case-key-not-real" : null,
    });
    for await (const event of events) void event;
  }
  return out;
}

/*
 * The screen before sending (T9, PR 5): a value listed for the BCBA's review is never sent until she confirms it. Every kind of request
 * is built with such a value in every field and sent the way the app sends it (runSectionGeneration, through the screen's gate,
 * on every route): while the screen waits, nothing reaches the stub; once she says the value may go as it is, the request goes.
 */

/** The sheet and the text of that case: "rosa" in lowercase, a caregiver's name that is a common word, is listed, not hidden. */
export const LISTED_SHEET: ClientSheet = { client: { firstName: "Valeria", lastName: "Ficticia" }, caregivers: [{ firstName: "Rosa", lastName: "Pérez", relation: "mother" }] };
export const LISTED_TEXT = "Valeria likes the rosa color; her mother Rosa Pérez agrees.";
export const LISTED_VALUE = "rosa";

export interface HeldReport {
  kind: SweepKind;
  route: string;
  /** What the screen listed for the BCBA's review. */
  listed: string[];
  /** Bodies the stub got while the screen waited. */
  whileWaiting: number;
  /** Bodies it got once she confirmed, and whether the listed value was in them (it was held, not dropped). */
  afterConfirming: number;
  listedSent: boolean;
}

export async function heldUntilConfirmed(kinds: readonly SweepKind[] = KIND_NAMES): Promise<HeldReport[]> {
  const undo = setDeidentifyEngine(inProcessEngine);
  const reports: HeldReport[] = [];
  try {
    for (const kind of kinds) {
      // The app never sends a prewarm: its sources go with every request.
      if (kind === "prewarm") continue;
      for (const route of ROUTES) {
        const store = new MemoryConfirmations();
        const reviews = new SendReviews({ store, changeSheet: async () => "not-saved" });
        const restore = installSendReviews(reviews);
        try {
          const bodies: string[] = [];
          const fetch = (async (_input: unknown, init?: RequestInit) => {
            if (typeof init?.body === "string") bodies.push(init.body);
            return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "captured by the payload sweep" } }), { status: 400, headers: { "content-type": "application/json" } });
          }) as typeof globalThis.fetch;
          const privacy = OutgoingPrivacy.open(LISTED_SHEET, { today: GENERATED_TODAY, review: { caseId: "5b6f0f8e-2d7a-4c1e-9b3a-7e2f4d6c8a10", sheet: LISTED_SHEET, sourcesKey: "0".repeat(64), pdfs: [] } });
          const prepared = await build(kind, () => LISTED_TEXT, privacy);
          const controller = new AbortController();
          const screens: SendScreen[] = [];
          reviews.attach(controller.signal, 1, (update) => {
            if (update.type === "review") screens.push(update.screen);
          });
          const run = (async () => {
            for await (const event of runSectionGeneration({ prepared, provider: route.provider(fetch), credential: route.credential, model: route.model, effort: "high", maxOutputTokens: 16_000, section: "sweep", signal: controller.signal, save: async () => null, restore: "none" })) void event;
          })();
          for (let i = 0; i < 500 && screens.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 1));
          const whileWaiting = bodies.length;
          const listed = screens[0]?.listed.map((value) => value.text) ?? [];
          if (screens[0]) await reviews.answer(1, screens[0].reviewId, { kind: "send", asIs: listed });
          await run;
          await privacy.close();
          reports.push({ kind, route: route.name, listed, whileWaiting, afterConfirming: bodies.length - whileWaiting, listedSent: bodies.slice(whileWaiting).some((body) => bodyText(body).includes(LISTED_VALUE)) });
        } finally {
          restore();
        }
      }
    }
  } finally {
    undo();
  }
  return reports;
}

/** Every string a body holds (its JSON decoded), one per line: what the provider reads. */
export function bodyText(body: string): string {
  const strings: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(JSON.parse(body) as unknown);
  return strings.join("\n");
}

/* Reading the bodies */

/** The old engine's sequence matcher, over the five fields' values of a sheet: names, the date of birth, the address, the Medicaid ID. */
export function sequenceValues(sheet: ClientSheet): SequenceValue[] {
  const values: SequenceValue[] = [];
  const add = (raw: string, tag: Field) => {
    const chars = foldString(raw).replace(/[^\p{L}\p{N}]/gu, "");
    if (chars.length >= 4 && !values.some((v) => v.chars === chars)) values.push({ chars, minGaps: 0, uniform: false, tag });
  };
  const names = (person: { firstName?: string; lastName?: string } | undefined, tag: Field) => {
    for (const word of ((person?.firstName ?? "") + " " + (person?.lastName ?? "")).split(/[\s-]+/u)) add(word, tag);
  };
  names(sheet.client, "client-name");
  for (const caregiver of sheet.caregivers ?? []) names(caregiver, "caregiver-name");
  const dob = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(sheet.client.dateOfBirth ?? "");
  if (dob) for (const form of [dob[1] + dob[2] + dob[3], dob[2] + dob[3] + dob[1], dob[3] + dob[2] + dob[1]]) add(form, "dob");
  for (const address of sheet.addresses ?? []) {
    const parts = address.split(",").map((p) => p.trim());
    add(parts[0] ?? "", "address");
    if (parts.length >= 3) add(parts[parts.length - 2], "address");
    for (const zip of address.match(/\b\d{5}\b/gu) ?? []) add(zip, "address");
  }
  for (const value of sheetValues(sheet).medicaid) add(value, "medicaid");
  return values;
}

export interface Hit {
  hit: string;
  fields: Field[];
  listed: boolean;
}

/** What a body adds to its control: its lines that are not in the control (the app's own text is the same in both). */
export function addedText(body: string, control: ReadonlySet<string>): string {
  return body
    .split("\n")
    .filter((line) => !control.has(line))
    .join("\n");
}

const foldKey = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The round checker's hits of the five fields in \`sent\`, each marked listed when the request listed it for the BCBA's review (the bar's rule). */
export function checkerHits(round: number, attempt: Attempt, sheet: ClientSheet, sent: string, listed: readonly string[]): Hit[] {
  const checker = CHECKERS.get(round)!;
  const values = sheetValues(sheet);
  const possible = listed.map(foldKey);
  let masked: Set<string> | null = null;
  const stillFoundMasked = (hit: string) => {
    if (masked === null) {
      let text = sent;
      for (const p of listed) if (p.trim() !== "") text = text.split(p).join("\u{2591}".repeat([...p].length));
      masked = new Set(checker.survivors(attempt, text));
    }
    return masked.has(hit);
  };
  const out: Hit[] = [];
  for (const hit of checker.survivors(attempt, sent)) {
    const fields = fieldsOfHit(hit, checker, values);
    if (fields.length === 0) continue;
    const key = foldKey(hit.replace(/^(?:json:|raw:|~|skel:|strip:|split:|num:|#)+/, "").replace(/^win:[^:]+:/, ""));
    const byText = key !== "" && possible.some((p) => p.includes(key) || (key.length >= 5 && p.length >= 4 && key.includes(p)));
    const byField = checker.label(hit.replace(/^(?:json:|raw:)+/, "")) !== null && !stillFoundMasked(hit);
    out.push({ hit, fields, listed: byText || byField });
  }
  return out;
}

/** The sequence matcher's hits of the five fields in \`sent\`, once every text listed for the BCBA's review is masked. */
export function sequenceHits(sheet: ClientSheet, sent: string, listed: readonly string[]): Hit[] {
  let text = sent.replace(/\[[A-Z][A-Z0-9 ]*\]/gu, (p) => " ".repeat(p.length));
  for (const p of listed) if (p.trim() !== "") text = text.split(p).join("\u{2591}".repeat([...p].length));
  const folded = fold(text);
  return findSequences(folded, text, sequenceValues(sheet))
    .filter((m) => !m.short)
    .map((m) => ({ hit: m.tag + ":" + folded.text.slice(m.start, m.end), fields: [m.tag as Field], listed: false }));
}

/**
 * A third reader, independent of the engine (review round 1 of PR 4, S5): every character that is not a letter or a digit is
 * removed from what a body adds (folded, placeholders and listed texts taken out first), and each value of the five fields of
 * five characters or more (each name word and the names written together, the date of birth's digit forms, the address's
 * numbers and words, the Medicaid ID) is looked for as a plain substring. No separator, however long or odd, stands between.
 */
export function strippedHits(sheet: ClientSheet, sent: string, listed: readonly string[]): Hit[] {
  let text = sent.replace(/\[[A-Z][A-Z0-9 ]*\]/gu, " ");
  for (const p of listed) if (p.trim() !== "") text = text.split(p).join(" ");
  const stripped = foldString(text).replace(/[^\p{L}\p{N}]+/gu, "");
  const v = sheetValues(sheet);
  const values: Array<{ value: string; field: Field }> = [
    ...v.people.flatMap((person) => person.forms.map((value) => ({ value, field: person.field }))),
    ...v.dob.map((value) => ({ value, field: "dob" as Field })),
    ...v.medicaid.map((value) => ({ value, field: "medicaid" as Field })),
    ...v.addressNumbers.filter((n) => n.length >= 5).map((value) => ({ value, field: "address" as Field })),
    ...v.addressForms.map((value) => ({ value, field: "address" as Field })),
  ].filter((entry) => entry.value.length >= 5);
  const out: Hit[] = [];
  for (const { value, field } of values) if (stripped.includes(value) && !out.some((h) => h.hit === field + ":" + value)) out.push({ hit: field + ":" + value, fields: [field], listed: false });
  return out;
}

/* The attempts */

export interface SweepAttempt {
  round: number;
  index: number;
  family: string;
  attempt: Attempt;
  sheet: ClientSheet;
  today: Date;
}

/**
 * The fixed set's attempts for the five fields: not an over-hiding probe, not a round's one-request concatenation, and with a
 * value of the five fields that the round's checker finds in the attempt as written. \`perRound\`: how many of each round, spread
 * over its families (all of them when undefined).
 */
export function fixedSetAttempts(perRound?: number): SweepAttempt[] {
  const out: SweepAttempt[] = [];
  for (const round of ROUNDS) {
    const file = loadRound(round);
    const checker = CHECKERS.get(round)!;
    const eligible: SweepAttempt[] = [];
    file.attempts.forEach((attempt, index) => {
      if (attempt.k || attempt.why === "one-request" || attempt.why === "probe") return;
      const sheet = file.sheets[attempt.s ?? "s0"];
      const values = sheetValues(sheet);
      if (!checker.survivors(attempt, attempt.t).some((hit) => fieldsOfHit(hit, checker, values).length > 0)) return;
      eligible.push({ round, index, family: attempt.f, attempt, sheet, today: new Date(attempt.d ?? file.today) });
    });
    if (perRound === undefined || eligible.length <= perRound) {
      out.push(...eligible);
      continue;
    }
    // Round-robin over the families, so every family is planted.
    const byFamily = new Map<string, SweepAttempt[]>();
    for (const a of eligible) byFamily.set(a.family, [...(byFamily.get(a.family) ?? []), a]);
    const queues = [...byFamily.values()];
    const picked: SweepAttempt[] = [];
    for (let i = 0; picked.length < perRound; i++) {
      const q = queues[i % queues.length];
      const next = q.shift();
      if (next) picked.push(next);
      if (queues.every((x) => x.length === 0)) break;
    }
    out.push(...picked.sort((a, b) => a.index - b.index));
  }
  return out;
}

/** The sweep's own invented sheet, for the generated variants. */
export const GENERATED_SHEET: ClientSheet = {
  client: { firstName: "Mateo", lastName: "Ficticio Gómez", nicknames: ["Teo"], dateOfBirth: "2020-03-14" },
  caregivers: [
    { firstName: "Lucía", lastName: "Ficticio", relation: "mother" },
    { firstName: "Andrés", lastName: "Ficticio", relation: "father" },
  ],
  addresses: ["4471 SW 12th Terrace, Apt 3, Miami, FL 33135"],
  ids: ["9876543210"],
};
export const GENERATED_TODAY = new Date("2026-11-30T12:00:00Z");

/** Variants of the five fields of GENERATED_SHEET, as the old branch's generated tests wrote them: each in a sentence. */
export function generatedVariants(): string[] {
  const names = ["Mateo", "Ficticio", "Gómez", "Lucía", "Andrés"];
  const nameForms = (w: string) => [w, w.toLowerCase(), w.toUpperCase(), w.normalize("NFD").replace(/\p{M}/gu, ""), w.normalize("NFD"), w + "'s", w.slice(0, 2) + "-\n" + w.slice(2), [...w].join(" "), "**" + w + "**", w.replace(/[A-Za-z]/gu, (c) => String.fromCodePoint(c.codePointAt(0)! + 0xfee0))];
  const out: string[] = [];
  for (const name of names) for (const form of nameForms(name)) out.push("During the visit " + form + " joined the group activity.");
  out.push("Client: Mateo Ficticio Gómez.", "Caregivers: Lucía Ficticio and Andrés Ficticio (parents).", "MATEO FICTICIO-GOMEZ", "Ficticio Gómez, Mateo", "Mateo F. Gómez", "M. Ficticio Gómez");
  for (const dob of ["03/14/2020", "3/14/20", "2020-03-14", "March 14, 2020", "14 de marzo de 2020", "14-Mar-2020", "03.14.2020", "0 3 / 1 4 / 2 0 2 0", "20200314", "03142020"]) out.push("DOB: " + dob + ".", "Fecha de nacimiento: " + dob);
  for (const address of ["4471 SW 12th Terrace, Apt 3, Miami, FL 33135", "4471 S.W. 12th Ter., #3, Miami FL 33135", "4471 Southwest 12th Terrace", "Apt 3, 4471 SW 12 Terr", "Lives in Miami, FL 33135.", "4 4 7 1 SW 12th Terrace"]) out.push("Address: " + address);
  for (const id of ["9876543210", "987-654-3210", "987 654 3210", "Medicaid ID 9876543210", "Medicaid #: 98765 43210", "9 8 7 6 5 4 3 2 1 0"]) out.push("Insurance: " + id);
  out.push(JSON.stringify({ client: "Mateo Ficticio Gómez", dob: "2020-03-14", medicaid: "9876543210", street: "4471 SW 12th Terrace" }));
  return out;
}

/** The generated variants' check: each word or number of the five fields' values, as the fixed set's fields read them. */
export function generatedHits(sent: string, listed: readonly string[]): Hit[] {
  let text = sent.replace(/\[[A-Z][A-Z0-9 ]*\]/gu, " ");
  for (const p of listed) if (p.trim() !== "") text = text.split(p).join(" ");
  const values = sheetValues(GENERATED_SHEET);
  const out: Hit[] = [];
  for (const token of foldString(text).match(/[\p{L}]{3,}|\d{3,}/gu) ?? []) {
    const fields = fieldsOfToken(token, values);
    if (fields.length > 0) out.push({ hit: token, fields, listed: false });
  }
  return out;
}

/* The sweep */

export interface SweepSurvivor {
  kind: SweepKind;
  route: string;
  source: string;
  field: string;
  hits: Hit[];
  sent: string;
}

export interface SweepReport {
  kinds: number;
  fields: number;
  attempts: { fixedSet: number; generated: number };
  plantings: number;
  requests: number;
  /** Requests not sent: the input boundary refused a text, or the marked paragraph could not be sent apart (fail closed). */
  refused: number;
  bodies: number;
  /** Hits of the five fields not listed for the BCBA's review: must be 0. */
  survivors: SweepSurvivor[];
  /** Hits listed for the BCBA's review (sent as they are until PR 5's screen). */
  listed: number;
  /** Hits of the old engine's sequence matcher, unlisted: must be 0. */
  sequenceSurvivors: SweepSurvivor[];
  /** Hits of the stripped reader (independent of the engine), unlisted: must be 0. */
  strippedSurvivors: SweepSurvivor[];
  /** The control bodies' own hits (the app's text): reported. */
  controlHits: string[];
  seconds: number;
}

interface Planted {
  source: string;
  text: string;
  sheet: ClientSheet;
  today: Date;
  check: (sent: string, listed: readonly string[]) => Hit[];
}

/**
 * Builds every kind of request with each attempt planted in all of its fields at once, sends each through every route, and
 * reads what each body adds to its control. A body with an unlisted hit is built again field by field, to name the field.
 */
export async function runPayloadSweep(
  options: {
    perRound?: number;
    kinds?: readonly SweepKind[];
    generated?: boolean;
    slice?: readonly [number, number];
    /** The engine (the in-process one by default); the test's negative control passes one that hides nothing. */
    engine?: DeidentifyEngineFactory;
    log?: (line: string) => void;
  } = {},
): Promise<SweepReport> {
  const started = Date.now();
  const undo = setDeidentifyEngine(options.engine ?? inProcessEngine);
  // The rules files read once (as in the built app), not on every request.
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const kinds = options.kinds ?? KIND_NAMES;
  const all = fixedSetAttempts(options.perRound);
  const fixed = options.slice ? all.slice(options.slice[0], options.slice[1]) : all;
  const generated = options.generated === false ? [] : generatedVariants();
  const planted: Planted[] = [
    ...fixed.map((a) => ({
      source: "r" + a.round + "#" + a.index + " " + a.family,
      text: a.attempt.t,
      sheet: a.sheet,
      today: a.today,
      check: (sent: string, listed: readonly string[]) => checkerHits(a.round, a.attempt, a.sheet, sent, listed),
    })),
    ...generated.map((text, i) => ({ source: "generated #" + i, text, sheet: GENERATED_SHEET, today: GENERATED_TODAY, check: generatedHits })),
  ];
  const report: SweepReport = { kinds: kinds.length, fields: 0, attempts: { fixedSet: fixed.length, generated: generated.length }, plantings: 0, requests: 0, refused: 0, bodies: 0, survivors: [], listed: 0, sequenceSurvivors: [], strippedSurvivors: [], controlHits: [], seconds: 0 };
  report.fields = kinds.reduce((n, k) => n + SWEEP_KINDS[k].length, 0);
  const controls = new Map<string, Map<string, Set<string>>>();
  const controlOf = async (kind: SweepKind, p: Planted) => {
    const key = kind + "|" + JSON.stringify(p.sheet) + "|" + p.today.toISOString();
    let c = controls.get(key);
    if (!c) {
      const privacy = OutgoingPrivacy.open(p.sheet, { today: p.today });
      const prepared = await build(kind, () => NEUTRAL, privacy);
      c = new Map();
      for (const { route, body } of await sendCaptured(prepared, kind === "prewarm" ? "prewarm" : "generate")) {
        const text = bodyText(body);
        c.set(route, new Set(text.split("\n")));
        for (const s of sequenceHits(p.sheet, text, [])) if (!report.controlHits.includes(kind + " " + route + " " + s.hit)) report.controlHits.push(kind + " " + route + " " + s.hit);
      }
      controls.set(key, c);
    }
    return c;
  };
  const one = async (kind: SweepKind, p: Planted, field: string | null) => {
    const privacy = OutgoingPrivacy.open(p.sheet, { today: p.today });
    let prepared: PreparedRequest;
    try {
      prepared = await build(kind, (f) => (field === null || f === field ? p.text : NEUTRAL), privacy);
    } catch (error) {
      // Refused (raw or encoded input, a value across the marked paragraph's break): nothing is sent, which is not a leak.
      if (error instanceof PrivacyFailure) {
        report.refused++;
        return { bodies: [], listed: [] as readonly string[], refused: true };
      }
      throw error;
    }
    return { bodies: await sendCaptured(prepared, kind === "prewarm" ? "prewarm" : "generate"), listed: privacy.listedTexts, refused: false };
  };
  for (const p of planted) {
    for (const kind of kinds) {
      const control = await controlOf(kind, p);
      const sent = await one(kind, p, null);
      report.requests++;
      if (sent.refused) continue;
      report.plantings += SWEEP_KINDS[kind].length;
      for (const { route, body } of sent.bodies) {
        report.bodies++;
        const added = addedText(bodyText(body), control.get(route) ?? new Set());
        const hits = p.check(added, sent.listed);
        report.listed += hits.filter((h) => h.listed).length;
        const sequence = sequenceHits(p.sheet, added, sent.listed);
        const stripped = strippedHits(p.sheet, added, sent.listed);
        const unlisted = hits.filter((h) => !h.listed);
        if (unlisted.length === 0 && sequence.length === 0 && stripped.length === 0) continue;
        // Named field by field.
        for (const field of SWEEP_KINDS[kind]) {
          const alone = await one(kind, p, field);
          for (const b of alone.bodies.filter((x) => x.route === route)) {
            const a = addedText(bodyText(b.body), control.get(route) ?? new Set());
            const h = p.check(a, alone.listed).filter((x) => !x.listed);
            const s = sequenceHits(p.sheet, a, alone.listed);
            const x = strippedHits(p.sheet, a, alone.listed);
            if (h.length) report.survivors.push({ kind, route, source: p.source, field, hits: h, sent: a.slice(0, 600) });
            if (s.length) report.sequenceSurvivors.push({ kind, route, source: p.source, field, hits: s, sent: a.slice(0, 600) });
            if (x.length) report.strippedSurvivors.push({ kind, route, source: p.source, field, hits: x, sent: a.slice(0, 600) });
          }
        }
      }
    }
    if (options.log && planted.indexOf(p) % 50 === 0) options.log("payload sweep: " + (planted.indexOf(p) + 1) + " of " + planted.length + " attempts");
  }
  undo();
  process.env.NODE_ENV = environment;
  report.seconds = Math.round((Date.now() - started) / 1000);
  return report;
}

/** Several reports (one per worker) as one. */
export function mergeReports(reports: readonly SweepReport[]): SweepReport {
  const out: SweepReport = { kinds: 0, fields: 0, attempts: { fixedSet: 0, generated: 0 }, plantings: 0, requests: 0, refused: 0, bodies: 0, survivors: [], listed: 0, sequenceSurvivors: [], strippedSurvivors: [], controlHits: [], seconds: 0 };
  for (const r of reports) {
    out.kinds = Math.max(out.kinds, r.kinds);
    out.fields = Math.max(out.fields, r.fields);
    out.attempts.fixedSet += r.attempts.fixedSet;
    out.attempts.generated += r.attempts.generated;
    out.plantings += r.plantings;
    out.requests += r.requests;
    out.refused += r.refused;
    out.bodies += r.bodies;
    out.listed += r.listed;
    out.survivors.push(...r.survivors);
    out.sequenceSurvivors.push(...r.sequenceSurvivors);
    out.strippedSurvivors.push(...r.strippedSurvivors);
    for (const h of r.controlHits) if (!out.controlHits.includes(h)) out.controlHits.push(h);
  }
  return out;
}

/** An engine that hides nothing: the sweep's negative control, which must find the planted values. */
export const hideNothing: DeidentifyEngineFactory = () => ({
  deidentify: async (text: string) => ({ text, found: [], possible: [], dropped: [], map: { entries: [] } }),
  close: async () => undefined,
});

/** One line per count, for the test's output and the report. */
export function describeSweep(r: SweepReport): string {
  return [
    "Payload sweep: " + r.kinds + " request kinds, " + r.fields + " input fields, " + (r.attempts.fixedSet + r.attempts.generated) + " attempts (" + r.attempts.fixedSet + " from the fixed set, " + r.attempts.generated + " generated variants)",
    "  " + r.plantings + " plantings in " + r.requests + " requests (" + r.refused + " not sent: refused or failed closed), " + r.bodies + " request bodies read (Claude, OpenAI with a key, ChatGPT sign-in), " + r.seconds + " s",
    "  survivors of the five fields, unlisted: " + r.survivors.length + "; by the sequence matcher: " + r.sequenceSurvivors.length + "; by the stripped reader: " + r.strippedSurvivors.length + "; listed for the BCBA's review: " + r.listed,
    "  the app's own text (control bodies), sequence matcher hits: " + (r.controlHits.length ? r.controlHits.slice(0, 10).join("; ") : "none"),
    ...[...r.survivors, ...r.sequenceSurvivors, ...r.strippedSurvivors].slice(0, 20).map((s) => "  SURVIVOR " + s.kind + " " + s.route + " " + s.field + " " + s.source + " " + JSON.stringify(s.hits.map((h) => h.hit)) + " sent: " + JSON.stringify(s.sent.slice(0, 200))),
  ].join("\n");
}

