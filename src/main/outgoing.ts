import { createHash } from "node:crypto";
import type { PromptParts, SourceDocument } from "../lib/providers/types.ts";
import type { PdfNote } from "../shared/send-review.ts";
import { buildReviewPrompt, REVIEW_SYSTEM_FILES, type reviewedBehaviors, type ReviewFormat } from "../lib/definition-review.ts";
import { buildJudgePrompt, JUDGE_PROMPT_VERSION, type JudgedSection, type JudgeInput } from "../lib/judge.ts";
import { buildPlanJudgePrompt, PLAN_JUDGE_PROMPT_VERSION, type PlanJudgeCase, type PlanJudgeInput } from "../lib/plan-judge.ts";
import { buildPlanReviewPrompt, PLAN_REVIEW_SYSTEM_FILES, type PlanReviewFormat } from "../lib/plan-review.ts";
import { AI_REVIEW_RULES_FILE, buildAiReviewPrompt, type AiReviewFormat, type ReviewedSection } from "../lib/ai-review.ts";
import { splitParagraphs } from "../shared/section-text.ts";
import { buildCaseMapPrompt, buildPlanPrompt, buildSectionPrompt, buildTextAssistPrompt, joinedRules, loadRulesFile, PLAN_RULES_FILES, sectionRequestSystem, SECTIONS, type ContextSection, type MapPromptInput, type PlanPromptInput, type SectionId, type SectionRequest } from "../lib/rules.ts";
import { isSourceType, SOURCE_TYPE_NAMES } from "../shared/sources.ts";
import { mapUsedOf, planBlockSent, type MapUsed, type PlanBlockInput } from "../lib/plan-block.ts";
import type { AssessmentSummarySource } from "./assessment-context.ts";
import type { CaseData } from "./case-file.ts";
import type { TextAssistInput } from "../shared/text-assist.ts";
import { PDF_TEXT_EXTRACTOR, pdfTextState, sendablePdfText } from "./pdf-sources.ts";
import { DOCX_TEXT_EXTRACTOR, docxTextState, sendableDocxText } from "./docx-sources.ts";
import { clientSheetOf } from "./client-sheet.ts";
import { PLACEHOLDER_WORDS } from "./deidentify/index.ts";
import { placeholderInstructions } from "./deidentify/placeholders.ts";
import { OutgoingPrivacy, PrivacyFailure } from "./outgoing-privacy.ts";

/*
 * Everything the app sends to an AI provider about a case is prepared here, and only
 * here: prepareOutgoingRequest is the one function that turns the case's content (its
 * sources, the BCBA's sections, the BCBA's instructions, the BCBA's session notes, the text being corrected
 * and the BCBA's request) into the text a provider receives, and its `restore` is applied to
 * everything that comes back. De-identification is done here, at this one place (owner's
 * decision, 2026-11-22: real client data never reaches a provider identifiable; T9, PR 4):
 * each prepare function takes the request's OutgoingPrivacy (src/main/outgoing-privacy.ts),
 * one engine with the case's client sheet and today's date, de-identifies the sources first,
 * in their order, then every other text, and builds the prompt from what it sent. `restore`
 * puts the placeholders back; `sent` holds the texts as sent, for the checks of a JSON answer,
 * which run in placeholder form. If de-identification fails, the prepare function throws a
 * PrivacyFailure and nothing is sent (decision 7).
 *
 * A PDF is never sent as a file (owner's decision, 2026-11-22; T9, PR 3): its text, read once when
 * it was added (src/main/pdf-sources.ts), is sent as a text source. A scan, a PDF that could not be
 * read and one not read yet are not sent at all; a partly scanned one sends its pages with text.
 * A Word document (.docx) is the same (task 6 of the stable 1.0): its text, read once when it was added
 * (src/main/docx-sources.ts), is sent as a text source marked "fromDocx"; one that could not be read, or
 * whose text looks raw or encoded, is never sent.
 */

/** A source of the case as it is about to be sent: a pasted text, or the text read from a PDF ("fromPdf") or a Word document ("fromDocx"). */
export type OutgoingSource = { id: string; title: string; kind: "text"; text: string; fromPdf?: true; fromDocx?: true };

export interface OutgoingInput {
  section: SectionId;
  request: SectionRequest;
  sources: OutgoingSource[];
  /** The BCBA's other sections that are the BCBA's or approved, in the report's order. */
  herSections: ContextSection[];
  instructions: string | null;
  notes: string | null;
  /** The BCBA's accepted plan and the approved behaviors' names (planBlockInput in src/main/case-map.ts): exactly what the block reads, nothing else of the map; nothing accepted when left out. */
  caseMap?: PlanBlockInput;
  /** The rest of the assessment, summarized by the app (src/main/assessment-context.ts): each value de-identified before it is cut. */
  assessment?: AssessmentSummarySource | null;
  rulesDir: string;
}

/** Where the summary of the rest of the assessment shows on the screen before sending. */
const ASSESSMENT_WHERE = "The rest of the assessment";

/**
 * The summary of the rest of the assessment as it is sent (review of PR 1, M1): each value de-identified whole, with the request's
 * engine, and only then cut and put in the outline, so a cut never leaves part of a name the de-identifier would not recognize.
 */
async function assessmentSent(privacy: OutgoingPrivacy, source: AssessmentSummarySource | null | undefined): Promise<string | null> {
  if (!source) return null;
  const sent = new Map<string, string>();
  for (const value of source.values) sent.set(value, await privacy.text(value, ASSESSMENT_WHERE));
  return source.render(sent);
}

const prepared = Symbol("prepared by prepareOutgoingRequest");

/** A request ready to send. Only prepareOutgoingRequest makes one (the section generation takes nothing else). */
export interface PreparedRequest {
  readonly [prepared]: true;
  readonly prompt: PromptParts;
  readonly rulesVersions: Record<string, string>;
  /** The sources sent, by id and title, recorded with the version they produce. */
  readonly sourcesUsed: ReadonlyArray<{ id: string; title: string }>;
  /** Whether the client's details were hidden before sending: always true for a request prepared here (T9, PR 4). */
  readonly deidentified: boolean;
  /** The request's de-identification: its restore map, and the checks of what comes back. */
  readonly privacy: OutgoingPrivacy;
  /** A section request: which approved version of each map part it sent (none approved: empty). Other requests send no map. */
  readonly mapUsed?: MapUsed;
  /** Turns what the provider wrote back into the case's own words (the placeholders restored). */
  restore(text: string): string;
}

/**
 * One request's de-identification, with the case's client sheet (an empty sheet still de-identifies: its patterns run) and today's
 * date, and what the screen before sending needs to know about the case (T9, PR 5).
 */
export function privacyFor(data: CaseData, options: { today?: Date } = {}): OutgoingPrivacy {
  const sheet = clientSheetOf(data);
  return OutgoingPrivacy.open(sheet, { ...options, review: { caseId: data.id, sheet, sourcesKey: sourcesKeyOf(data), pdfs: pdfNotesOf(data) } });
}

/**
 * A fingerprint of the case's sources as a request sends them: each one's id, title, date and text (a PDF's text as read, with
 * its reader's version and state). A new source, an edited, removed or restored one, or a PDF read again changes it. Never stored
 * as text: only this hash.
 */
export function sourcesKeyOf(data: CaseData, extractor: string = PDF_TEXT_EXTRACTOR, docxExtractor: string = DOCX_TEXT_EXTRACTOR): string {
  const hash = createHash("sha256");
  for (const source of data.sources) {
    if (source.removedAt) continue;
    const text =
      source.kind === "text"
        ? source.text
        : source.kind === "pdf"
          ? JSON.stringify([source.pdfText?.extractor === extractor ? (source.pdfText?.status ?? null) : "reading", sendablePdfText(source, extractor)])
          : JSON.stringify(["docx", source.docxText?.extractor === docxExtractor ? (source.docxText?.status ?? null) : "reading", sendableDocxText(source, docxExtractor)]);
    hash.update(JSON.stringify([source.id, outgoingSourceTitle(source.kind === "text" ? source : { ...source }), text]));
    hash.update("\n");
  }
  return hash.digest("hex");
}

/**
 * The case's PDFs whose pages are not all sent as read, by name: left out whole (a scan, unreadable), pages without text, pages
 * worth a look; and its Word documents left out whole (unreadable, or their text looks raw or encoded: task 6).
 */
/** Why a document is left out, as the screen before each send says it: its text looks raw, a password, or no text it can read. */
const leftOut = (reason: string): PdfNote["state"] => (reason === "raw-text" ? "left-out-raw" : reason === "password" ? "left-out-password" : "left-out");

export function pdfNotesOf(data: CaseData, extractor: string = PDF_TEXT_EXTRACTOR, docxExtractor: string = DOCX_TEXT_EXTRACTOR): PdfNote[] {
  const out: PdfNote[] = [];
  for (const source of data.sources) {
    if (source.removedAt || source.kind === "text") continue;
    const name = source.title ?? source.file;
    if (source.kind === "docx") {
      const docx = docxTextState(source, docxExtractor);
      if (docx.state === "unreadable") out.push({ sourceId: source.id, name, state: leftOut(docx.reason), pages: [] });
      continue;
    }
    const state = pdfTextState(source, extractor);
    if (state.state === "scan") out.push({ sourceId: source.id, name, state: "left-out", pages: [] });
    if (state.state === "unreadable") out.push({ sourceId: source.id, name, state: leftOut(state.reason), pages: [] });
    if (state.state !== "text") continue;
    if (state.pagesWithoutText.length > 0) out.push({ sourceId: source.id, name, state: "partial", pages: state.pagesWithoutText });
    if (state.pagesNeedingReview.length > 0) out.push({ sourceId: source.id, name, state: "check", pages: state.pagesNeedingReview });
  }
  return out;
}

/** A request with the texts it sent, in placeholder form: what the checks of its answer read. */
export type PreparedWith<Sent> = PreparedRequest & { readonly sent: Sent };

/**
 * Every de-identified request tells the model what its placeholders are (placeholderInstructions), at the end of the system
 * text: the same words in every request, so the cached prefix stays byte for byte the same. Without them the model never wrote
 * the child's name (T9 PR 6's evaluation: "[MISSING: child's first name ...]" in 52 of 54 drafts).
 */
export function withPlaceholderInstructions(prompt: PromptParts, options: { clientFirstName: boolean }): PromptParts {
  return { ...prompt, system: prompt.system.trimEnd() + "\n\n" + placeholderInstructions(options) };
}

function preparedOf<Sent>(privacy: OutgoingPrivacy, parts: { prompt: PromptParts; rulesVersions: Record<string, string>; sourcesUsed: ReadonlyArray<{ id: string; title: string }>; sent: Sent }): PreparedWith<Sent> {
  return {
    [prepared]: true,
    ...parts,
    prompt: withPlaceholderInstructions(parts.prompt, { clientFirstName: privacy.clientNamed }),
    deidentified: true,
    privacy,
    restore: (text: string) => privacy.restore(text),
  };
}

export function isPreparedRequest(value: unknown): value is PreparedRequest {
  return typeof value === "object" && value !== null && (value as { [prepared]?: unknown })[prepared] === true;
}

/**
 * How a source is named to the model: its type as the clinician's forms name it, then
 * its title and date when it has them. Quotes become apostrophes, so a title can never
 * close the attribute it is written in.
 */
export function outgoingSourceTitle(source: { type: string; title?: string; date?: string; file?: string }): string {
  const type = isSourceType(source.type) && source.type !== "other" ? SOURCE_TYPE_NAMES[source.type] : "Other document";
  const named = source.title ?? source.file;
  const title = [type, named ? `: ${named}` : "", source.date ? ` (${source.date})` : ""].join("");
  return title.replace(/["<>]/g, (char) => (char === '"' ? "'" : char === "<" ? "‹" : "›"));
}

/**
 * The case's sources that are not removed, ready to be prepared: each pasted text, and each PDF's text as `extractor` read it.
 * A PDF with nothing to send (a scan, unreadable) is left out: the Documents step says why. A PDF still not read by this reader
 * (its reading failed or has not run at send time) stops the request: nothing is sent (fail closed, item 62 decision 7).
 */
export function outgoingSourcesOf(data: CaseData, extractor: string = PDF_TEXT_EXTRACTOR, docxExtractor: string = DOCX_TEXT_EXTRACTOR): OutgoingSource[] {
  const out: OutgoingSource[] = [];
  for (const source of data.sources) {
    if (source.removedAt) continue;
    if (source.kind === "pdf" && pdfTextState(source, extractor).state === "reading") throw new PrivacyFailure("pdf_not_read", "A PDF of the case has not been read yet, so nothing was sent.");
    if (source.kind === "docx" && docxTextState(source, docxExtractor).state === "reading") throw new PrivacyFailure("pdf_not_read", "A Word document of the case has not been read yet, so nothing was sent.");
    const title = outgoingSourceTitle(source.kind === "text" ? source : { ...source });
    if (source.kind === "text") {
      out.push({ id: source.id, title, kind: "text", text: source.text });
      continue;
    }
    if (source.kind === "docx") {
      const docx = sendableDocxText(source, docxExtractor);
      if (docx !== null) out.push({ id: source.id, title, kind: "text", text: docx, fromDocx: true });
      continue;
    }
    const text = sendablePdfText(source, extractor);
    if (text !== null) out.push({ id: source.id, title, kind: "text", text, fromPdf: true });
  }
  return out;
}

/**
 * The provider's documents for a request's sources, de-identified first and in their order (their title, then their text), so
 * their placeholders never depend on the task and the cached prefix is the same from one request to the next. Text only.
 */
async function loadSources(privacy: OutgoingPrivacy, input: readonly OutgoingSource[]): Promise<SourceDocument[]> {
  const out: SourceDocument[] = [];
  for (const [index, source] of input.entries()) {
    // Named in a reason by its place and its type (the app's own words), never by the BCBA's title or a file name, which can hold a
    // client's name (review round 1 of PR 4, S8).
    const where = `Document ${index + 1} (${source.title.split(/: | \(/u)[0]})`;
    const title = await privacy.text(source.title, `The title of document ${index + 1}`);
    const text = await privacy.text(source.text, where);
    out.push({ id: source.id, title, kind: "text", text, ...(source.fromPdf ? { fromPdf: true as const } : {}), ...(source.fromDocx ? { fromDocx: true as const } : {}) });
    privacy.recordSource({ id: source.id, title, text });
  }
  privacy.markSourcesDone();
  return out;
}

/** The BCBA's sections as sent: each text de-identified (titles and ids are the app's). */
async function sectionsSent<S extends { text: string }>(privacy: OutgoingPrivacy, sections: readonly S[]): Promise<S[]> {
  const out: S[] = [];
  for (const section of sections) out.push({ ...section, text: await privacy.text(section.text, "One of your sections") });
  return out;
}

/**
 * The review of the map's definitions (T3): the behaviors' names, topographies, definitions,
 * onsets, offsets, examples and non-examples, and its own rules; no sources. Every value is
 * de-identified (an example can say "when Ana, his mother, …"); the ids are the app's.
 */
export async function prepareDefinitionReviewRequest(input: { behaviors: ReturnType<typeof reviewedBehaviors>; format: ReviewFormat; rulesDir: string; privacy: OutgoingPrivacy }): Promise<PreparedWith<{ behaviors: ReturnType<typeof reviewedBehaviors> }>> {
  const rules = await joinedRules(REVIEW_SYSTEM_FILES, input.rulesDir);
  input.privacy.markSourcesDone();
  const behaviors = await input.privacy.value(input.behaviors, "The behaviors' definitions");
  return preparedOf(input.privacy, {
    prompt: buildReviewPrompt(rules.body, behaviors, input.format),
    rulesVersions: rules.rulesVersions,
    sourcesUsed: [],
    sent: { behaviors },
  });
}

/**
 * Development only: the evaluation's judge request for one section (src/lib/judge.ts). It
 * goes through the same preparation as the BCBA's requests: the case's sources, its drafted
 * sections, the BCBA's notes and instructions, and the key's facts and notes about the case are
 * de-identified like any request's. A repair's previous answer came back restored, and is
 * de-identified again like any other text.
 */
export async function prepareJudgeRequest(input: {
  section: SectionId;
  judge: JudgeInput;
  sections: readonly JudgedSection[];
  sources: OutgoingSource[];
  /** The BCBA's session notes and the BCBA's standing instructions for the section, as the drafts got them (review B2). */
  notes: string | null;
  instructions: string | null;
  privacy: OutgoingPrivacy;
}): Promise<PreparedRequest> {
  const { privacy } = input;
  const sources = await loadSources(privacy, input.sources);
  const sections = await sectionsSent(privacy, input.sections);
  const judge: JudgeInput = {
    ...input.judge,
    items: await privacy.value(input.judge.items, "The rubric"),
    expectations: await privacy.value(input.judge.expectations, "The rubric"),
    keyFacts: await Promise.all(input.judge.keyFacts.map(async (fact) => ({ id: fact.id, fact: await privacy.text(fact.fact, "The case key") }))),
    caseNotes: await privacy.value(input.judge.caseNotes, "The case key"),
    payerFacts: await privacy.value(input.judge.payerFacts, "The payer's facts"),
    practice: await Promise.all(input.judge.practice.map(async (doc) => ({ ...doc, text: await privacy.text(doc.text, "Your confirmed practice") }))),
    ...(input.judge.acceptedPlan ? { acceptedPlan: await privacy.text(input.judge.acceptedPlan, "Your accepted plan") } : {}),
    repair: input.judge.repair ? { previousAnswer: await privacy.text(input.judge.repair.previousAnswer, "The judge's previous answer"), problems: await privacy.value(input.judge.repair.problems, "The judge's problems") } : null,
  };
  const notes = await privacy.optional(input.notes, "Your session notes");
  const instructions = await privacy.optional(input.instructions, "Your standing instructions");
  return preparedOf(privacy, {
    prompt: buildJudgePrompt(judge, input.section, sections, sources, { notes, instructions }),
    rulesVersions: { judge: JUDGE_PROMPT_VERSION, rubric: input.judge.rubricVersion },
    sourcesUsed: input.sources.map(({ id, title }) => ({ id, title })),
    sent: null,
  });
}

/**
 * Development only: the evaluation's plan judge request for one part of the plan
 * (src/lib/plan-judge.ts): the approved map and the plan as saved, no sources. The map, the
 * plan and the key's notes are de-identified like any request's.
 */
export async function preparePlanJudgeRequest(input: { judge: PlanJudgeInput; judged: PlanJudgeCase; privacy: OutgoingPrivacy }): Promise<PreparedRequest> {
  const { privacy } = input;
  privacy.markSourcesDone();
  const judged: PlanJudgeCase = { map: (await privacy.json(input.judged.map, "The case map")).text, plan: (await privacy.json(input.judged.plan, "The plan")).text };
  const judge: PlanJudgeInput = {
    ...input.judge,
    items: await privacy.value(input.judge.items, "The rubric"),
    expectations: await privacy.value(input.judge.expectations, "The rubric"),
    caseNotes: await privacy.value(input.judge.caseNotes, "The case key"),
    repair: input.judge.repair ? { previousAnswer: await privacy.text(input.judge.repair.previousAnswer, "The judge's previous answer"), problems: await privacy.value(input.judge.repair.problems, "The judge's problems") } : null,
  };
  return preparedOf(privacy, {
    prompt: buildPlanJudgePrompt(judge, judged),
    rulesVersions: { "plan-judge": PLAN_JUDGE_PROMPT_VERSION, "plan-rubric": input.judge.rubricVersion },
    sourcesUsed: [],
    sent: null,
  });
}

/**
 * Complete or Correct on the HBI intro or the map's thresholds (item 157, PR 4): only the rules and her text, no source and nothing
 * else of the case (the owner's decision of 6 Dec 2026). Her text and her correction are de-identified with the open case's sheet all
 * the same, as every text that leaves (T9).
 */
export async function prepareTextAssistRequest(input: { assist: TextAssistInput; rulesDir: string; privacy: OutgoingPrivacy }): Promise<PreparedRequest> {
  const { privacy, assist } = input;
  privacy.markSourcesDone();
  const where = assist.target === "hbi-intro" ? "Your HBI intro" : "Your thresholds";
  const text = await privacy.text(assist.text, where);
  const correction = assist.correction === null ? null : await privacy.text(assist.correction, "Your request");
  const { prompt, rulesVersions } = await buildTextAssistPrompt({ ...assist, text, correction }, input.rulesDir);
  return preparedOf(privacy, { prompt, rulesVersions, sourcesUsed: [], sent: null });
}

/** What a section request sends besides its sources, de-identified. */
async function sectionRequestSent(privacy: OutgoingPrivacy, request: SectionRequest): Promise<SectionRequest> {
  switch (request.kind) {
    case "draft":
      return request;
    case "improve":
      return { kind: "improve", currentText: await privacy.text(request.currentText, "Your text of the section") };
    case "complete":
      return { kind: "complete", currentText: await privacy.text(request.currentText, "Your text of the section"), hers: request.hers };
    case "change":
      return { kind: "change", currentText: await privacy.text(request.currentText, "The section's text"), request: await privacy.text(request.request, "Your request"), ...(request.hers ? { hers: request.hers } : {}) };
    case "paragraph": {
      const currentText = await paragraphsSent(privacy, request.currentText);
      return { kind: "paragraph", currentText, paragraphIndex: request.paragraphIndex, request: await privacy.text(request.request, "Your request") };
    }
    case "consistency":
      return {
        kind: "consistency",
        currentText: await privacy.text(request.currentText, "The section's text"),
        ownText: await privacy.optional(request.ownText, "Your own text of the section"),
        herRequest: await privacy.optional(request.herRequest, "Your request"),
      };
  }
}

/**
 * The text a paragraph change marks, de-identified whole. When that changes how its paragraphs split (a value of the sheet
 * hidden across a blank line, "Villa-⏎⏎lobos"), the paragraph the BCBA marked cannot be told apart in what would be sent, and
 * de-identifying each paragraph alone would send the halves: the request is not sent (fail closed; full payload sweep, T9 PR 4).
 */
async function paragraphsSent(privacy: OutgoingPrivacy, text: string): Promise<string> {
  const whole = await privacy.text(text, "The section's text");
  if (splitParagraphs(whole).length === splitParagraphs(text).length) return whole;
  throw new PrivacyFailure("deidentify_failed", "A value of the client sheet runs across a paragraph break of the text, so the marked paragraph could not be sent apart; nothing was sent.");
}

/**
 * The one way a section request about a case is made ready to send: the sources first, then
 * the BCBA's sections, the BCBA's standing instructions (shared by all the BCBA's cases, de-identified with this
 * case's sheet), the BCBA's notes, the text being changed and the BCBA's request, each de-identified with
 * the request's one engine. What comes back is prose, restored as it streams.
 */
export async function prepareOutgoingRequest(input: OutgoingInput & { privacy: OutgoingPrivacy }): Promise<PreparedRequest> {
  const { privacy } = input;
  const sources = await loadSources(privacy, input.sources);
  const herSections = await sectionsSent(privacy, input.herSections);
  const instructions = await privacy.optional(input.instructions, "Your standing instructions");
  const notes = await privacy.optional(input.notes, "Your session notes");
  const request = await sectionRequestSent(privacy, input.request);
  const assessment = await assessmentSent(privacy, input.assessment);
  // The case map and the accepted plan, de-identified value by value like every other text of the case (T9), after the sources.
  // Only what this section's block renders is de-identified, shown on the screen before sending and kept in the request's
  // record (the recheck of PR 4, must-fix A): planBlockSent renders to the same bytes as the whole input.
  const caseMap = input.caseMap ? await caseMapSent(privacy, planBlockSent(input.caseMap, SECTIONS[input.section].templateNumber)) : undefined;
  // The block carries the BCBA's accepted plan only, never the map's parts (the owner's decision of 2026-12-02, PR 4).
  const { prompt, rulesVersions, mapUsed: fromSent } = await buildSectionPrompt({ section: input.section, request, sources, herSections, instructions, notes, caseMap, assessment }, input.rulesDir);
  // What was used is recorded from the BCBA's plan as the BCBA wrote it, not from the de-identified projection: planChangedSince compares
  // it with the BCBA's plan as it is now, in the same form, so a plan item holding a value the request hides does not mark the
  // section right after drafting (the recheck of PR 4, must-fix B).
  const mapUsed = input.caseMap ? mapUsedOf(input.caseMap, SECTIONS[input.section].templateNumber) : fromSent;
  return { ...preparedOf(privacy, { prompt, rulesVersions, sourcesUsed: input.sources.map(({ id, title }) => ({ id, title })), sent: null }), mapUsed };
}


/**
 * Keys of the block's input that hold only ids the app made, never the BCBA or the sources' text: sent as they are, so the block still
 * finds its behaviors and strategies by id. Every other string is de-identified, whatever its key.
 */
// "from" (section 13's ABC examples) is not here: its labels are de-identified like any text (review of T6, M1).
const BLOCK_ID_KEYS = new Set(["id", "behaviorIds", "strategyIds", "groupId", "glossary", "behaviorId"]);

/**
 * The block's input with every text de-identified (T9): each string value, a key at a time, except the ids the app made
 * (BLOCK_ID_KEYS). The input holds only what the block sends (the BCBA's accepted plan and the behaviors' names: planBlockInput),
 * so the screen before each send lists only values that leave (review of PR 4, M1), and a name in a plan item never leaves unhidden.
 */
async function caseMapSent(privacy: OutgoingPrivacy, input: PlanBlockInput): Promise<PlanBlockInput> {
  const walk = async (value: unknown, key: string | null): Promise<unknown> => {
    if (key !== null && BLOCK_ID_KEYS.has(key)) return value;
    if (typeof value === "string") return privacy.text(value, "The case map");
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) out.push(await walk(item, null));
      return out;
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [name, entry] of Object.entries(value)) out[name] = await walk(entry, name);
      return out;
    }
    return value;
  };
  return (await walk(input, null)) as PlanBlockInput;
}

/** Characters that open a placeholder the restore reads: brackets of every kind it accepts, and a backslash before one. */
const OPENERS = "[{<\u{3010}\u{00AB}";
const CLOSERS = "]}>\u{3011}\u{00BB}";
/** Every word a placeholder's label is written with: a run of them at the end of a piece may still get its closing bracket. */
const LABEL_WORDS: readonly string[] = [...PLACEHOLDER_WORDS, "FULL", "LAST", "FIRST", "INITIALS", "NICKNAME", "MONTH", "DAY", "YEAR", "AND", "NAME"];

/**
 * Restores streamed text as it arrives. A placeholder ("[CLIENT]") can be split across
 * two pieces of the stream, so text from an opening bracket that is not closed yet is held
 * back (up to `holdLimit` characters, longer than any placeholder) until it is. A piece that
 * ends right after a closing bracket, or on a backslash, is held too: the next piece may
 * double the bracket ("[[CLIENT]]"), escape it, or end a sentence after it ("[ADDRESS 1]."),
 * and each of those restores differently. The pieces shown, joined, are what the whole
 * text restores to.
 */
export class StreamRestorer {
  #pending = "";
  readonly #restore: (text: string) => string;
  readonly #holdLimit: number;

  constructor(restore: (text: string) => string, holdLimit = 120) {
    this.#restore = restore;
    this.#holdLimit = holdLimit;
  }

  /** Where the text that must wait starts (its length when nothing waits). */
  #heldFrom(text: string): number {
    let from = text.length;
    let open = -1;
    for (let i = text.length - 1; i >= 0 && text.length - i <= this.#holdLimit; i--) {
      const char = text[i];
      if (CLOSERS.includes(char)) break;
      if (OPENERS.includes(char)) {
        open = i;
        break;
      }
    }
    if (open !== -1) from = open;
    const last = text[text.length - 1];
    if (from === text.length && last !== undefined && (CLOSERS.includes(last) || last === "\\")) {
      // Back to the opening of the bracketed stretch that just closed (and any opener doubled before it).
      let start = text.length - 1;
      while (start > 0 && text.length - start <= this.#holdLimit && !OPENERS.includes(text[start])) start--;
      if (OPENERS.includes(text[start])) {
        while (start > 0 && (OPENERS.includes(text[start - 1]) || text[start - 1] === "\\")) start--;
        from = start;
      } else from = text.length - 1;
    }
    // A label just before it, or at the end, waits too: "CLIENT FULL NAME" may still be followed by "]", and is a placeholder with its
    // opening bracket missing only when read with it (review round 2 of PR 4, S3).
    from = Math.min(from, this.#labelTail(text, from));
    // A backslash or opener just before the held stretch belongs with it.
    while (from > 0 && from < text.length && (text[from - 1] === "\\" || OPENERS.includes(text[from - 1]))) from--;
    return from;
  }

  /** Where a run of label words ("CLIENT FULL NAME", "CAREGIVER 1", "CLI" still being written) ending at upTo starts; upTo when none. */
  #labelTail(text: string, upTo: number): number {
    let i = upTo;
    while (i > 0 && /[ \t_\-#\\]/u.test(text[i - 1])) i--;
    let start = upTo;
    let words = 0;
    while (i > 0 && upTo - i < this.#holdLimit) {
      let j = i;
      while (j > 0 && /[\p{L}\p{N}]/u.test(text[j - 1])) j--;
      if (j === i) break;
      const word = text.slice(j, i).toUpperCase();
      const digits = /^\d+$/u.test(word);
      if (!digits && !LABEL_WORDS.includes(word) && !(i === text.length && LABEL_WORDS.some((label) => label.startsWith(word)))) break;
      if (!digits) words++;
      start = j;
      i = j;
      while (i > 0 && /[ \t_\-#]/u.test(text[i - 1])) i--;
    }
    return words > 0 ? start : upTo;
  }

  /** The restored text that can be shown now. */
  push(delta: string): string {
    const text = this.#pending + delta;
    const held = this.#heldFrom(text);
    this.#pending = text.slice(held);
    return held > 0 ? this.#restore(text.slice(0, held)) : "";
  }

  /** Whatever was held back, at the end of the stream. */
  flush(): string {
    const rest = this.#pending;
    this.#pending = "";
    return rest ? this.#restore(rest) : "";
  }
}

/**
 * A repair as sent: its previous answer and its problems are in placeholder form already (the answer was never restored
 * before its checks passed), and are de-identified again around the placeholders issued, so nothing the model echoed or
 * guessed goes back as it is.
 */
async function repairSent<R extends { previousAnswer: string; problems: string[] }>(privacy: OutgoingPrivacy, repair: R | null): Promise<R | null> {
  if (!repair) return null;
  const problems: string[] = [];
  for (const problem of repair.problems) problems.push(await privacy.again(problem, "A repair's problems"));
  return { ...repair, previousAnswer: await privacy.againJson(repair.previousAnswer, "A repair's previous answer"), problems };
}

/** What a case map request sent besides its sources: the texts its checks read, in placeholder form. */
export interface MapSent {
  sources: SourceDocument[];
  herSections: Array<ContextSection & { id: string }>;
  notes: string;
  instructions: string | null;
}

/**
 * A case map request (step 1, pull request 2): the sources first, then the BCBA's sections, the BCBA's map,
 * the BCBA's instructions, the BCBA's notes and the facts already saved, each de-identified. A repair's
 * previous answer and problems are already in placeholder form (the answer was never
 * restored before its checks passed): they are de-identified again around its placeholders.
 */
export async function prepareMapRequest(input: Omit<MapPromptInput, "sources" | "assessment"> & { sources: OutgoingSource[]; assessment?: AssessmentSummarySource | null; rulesDir: string; privacy: OutgoingPrivacy }): Promise<PreparedWith<MapSent>> {
  const { privacy } = input;
  const sources = await loadSources(privacy, input.sources);
  const herSections = await sectionsSent(privacy, input.herSections);
  const herMap = await privacy.optionalJson(input.herMap, "Your case map");
  const instructions = await privacy.optional(input.instructions, "Your standing instructions for the map");
  const notes = await privacy.optional(input.notes, "Your session notes");
  const mapFacts = await privacy.optionalJson(input.mapFacts, "The case map's facts");
  const mapSoFar = await privacy.optionalJson(input.mapSoFar ?? null, "The case map so far");
  const assessment = await assessmentSent(privacy, input.assessment);
  const repair = await repairSent(privacy, input.repair);
  // Her correction (item 157, PR 2): de-identified like every value she writes; never stored.
  const focus = input.focus ? { ...input.focus, correction: input.focus.correction ? await privacy.text(input.focus.correction, "Your correction") : null } : null;
  const { prompt, rulesVersions } = await buildCaseMapPrompt(
    { kind: input.kind, sources, herSections, herMap, instructions, notes, mapFacts, unit: input.unit ?? null, mapSoFar, assessment, format: input.format, repair, lists: input.lists ?? null, focus },
    input.rulesDir,
  );
  return preparedOf(privacy, {
    prompt,
    rulesVersions,
    sourcesUsed: input.sources.map(({ id, title }) => ({ id, title })),
    sent: { sources, herSections, notes: notes ?? "", instructions },
  });
}

/** What a plan request sent besides its sources: the texts its checks read, in placeholder form. */
export interface PlanSent {
  sources: SourceDocument[];
  herSections: Array<ContextSection & { id: string }>;
  notes: string;
  /** The case map as sent, parsed. */
  caseMap: unknown;
}

/**
 * A plan request (the Plan step, PR 2): the sources first, then the BCBA's sections, the map, the
 * blocks, the plan so far, what the BCBA rejected, the BCBA's plan instructions, the BCBA's notes, the target and
 * the item a Complete or a Correct is about with the BCBA's correction, each de-identified. A repair is already in
 * placeholder form: it is de-identified again around its placeholders.
 */
export async function preparePlanRequest(input: Omit<PlanPromptInput, "sources" | "assessment"> & { sources: OutgoingSource[]; assessment?: AssessmentSummarySource | null; rulesDir: string; privacy: OutgoingPrivacy }): Promise<PreparedWith<PlanSent>> {
  const { privacy } = input;
  const sources = await loadSources(privacy, input.sources);
  const herSections = await sectionsSent(privacy, input.herSections);
  const caseMap = await privacy.json(input.caseMap, "The case map");
  const blocks = (await privacy.json(input.blocks, "The plan's blocks")).text;
  const planSoFar = await privacy.optionalJson(input.planSoFar, "The plan");
  const doNotPropose = await privacy.optionalJson(input.doNotPropose, "What you rejected");
  const instructions = await privacy.optional(input.instructions, "Your standing instructions for the plan");
  const notes = await privacy.optional(input.notes, "Your session notes");
  const target = await privacy.optionalJson(input.target, "The plan's target");
  const assessment = await assessmentSent(privacy, input.assessment);
  // Complete or Correct (item 157, PR 3): the item and her correction, de-identified like every value she writes; never stored.
  const focus = input.focus
    ? { ...input.focus, item: await privacy.optionalJson(input.focus.item, "The item the AI works on"), correction: input.focus.correction ? await privacy.text(input.focus.correction, "Your correction") : null }
    : null;
  const repair = await repairSent(privacy, input.repair);
  const { prompt, rulesVersions } = await buildPlanPrompt(
    { kind: input.kind, sources, herSections, caseMap: caseMap.text, blocks, planSoFar, doNotPropose, instructions, notes, target, assessment, focus, behaviorId: input.behaviorId ?? null, format: input.format, repair },
    input.rulesDir,
  );
  return preparedOf(privacy, {
    prompt,
    rulesVersions,
    sourcesUsed: input.sources.map(({ id, title }) => ({ id, title })),
    sent: { sources, herSections, notes: notes ?? "", caseMap: caseMap.value },
  });
}

/** The review of the plan (D19): the behaviors' definitions and the plan as saved, its own rules, no sources; every value de-identified. */
export async function preparePlanReviewRequest(input: { behaviors: unknown; plan: unknown; format: PlanReviewFormat; rulesDir: string; privacy: OutgoingPrivacy }): Promise<PreparedRequest> {
  const rules = await joinedRules(PLAN_REVIEW_SYSTEM_FILES, input.rulesDir);
  input.privacy.markSourcesDone();
  const behaviors = await input.privacy.value(input.behaviors, "The behaviors' definitions");
  const plan = await input.privacy.value(input.plan, "The plan");
  return preparedOf(input.privacy, {
    prompt: buildPlanReviewPrompt(rules.body, { behaviors, plan }, input.format),
    rulesVersions: rules.rulesVersions,
    sourcesUsed: [],
    sent: null,
  });
}

/**
 * The review of the whole assessment (item 157, PR 5): the section workspace's system text, the case's documents, then its own rules,
 * the rules of each section it reads, the sections (each paragraph numbered: a text whose paragraphs a hidden value would merge is not
 * sent, as for a paragraph change), the accepted plan, the BCBA's notes and the summary of the rest, every text de-identified.
 */
export async function prepareAiReviewRequest(input: {
  sources: OutgoingSource[];
  sections: ReadonlyArray<Omit<ReviewedSection, "rules">>;
  plan: string | null;
  notes: string | null;
  assessment?: AssessmentSummarySource | null;
  part: { index: number; of: number };
  format: AiReviewFormat;
  rulesDir: string;
  privacy: OutgoingPrivacy;
}): Promise<PreparedRequest> {
  const { privacy } = input;
  const [base, reviewRules, sectionRules, planRules] = await Promise.all([
    sectionRequestSystem(input.rulesDir),
    loadRulesFile(input.rulesDir, AI_REVIEW_RULES_FILE),
    Promise.all(input.sections.map((section) => loadRulesFile(input.rulesDir, SECTIONS[section.id].file))),
    // The plan rules go with the accepted plan (item 179): the review judges its items by them.
    input.plan ? joinedRules(PLAN_RULES_FILES, input.rulesDir) : null,
  ]);
  const sources = await loadSources(privacy, input.sources);
  const sections: ReviewedSection[] = [];
  for (const [index, section] of input.sections.entries()) sections.push({ ...section, text: await paragraphsSent(privacy, section.text), rules: sectionRules[index].body });
  const plan = await privacy.optionalJson(input.plan, "Your accepted plan");
  const notes = await privacy.optional(input.notes, "Your session notes");
  const assessment = await assessmentSent(privacy, input.assessment);
  const rulesVersions = { ...base.rulesVersions, [reviewRules.id]: reviewRules.version, ...Object.fromEntries(sectionRules.map((rules) => [rules.id, rules.version])), ...(planRules?.rulesVersions ?? {}) };
  return preparedOf(privacy, {
    prompt: buildAiReviewPrompt({ system: base.system, reviewRules: reviewRules.body, planRules: plan ? (planRules?.body ?? null) : null, sources, sections, plan, notes, assessment, part: input.part, format: input.format }),
    rulesVersions,
    sourcesUsed: input.sources.map(({ id, title }) => ({ id, title })),
    sent: null,
  });
}
