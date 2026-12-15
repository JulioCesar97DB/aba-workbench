import { randomUUID } from "node:crypto";
import { aiReviewSchema, AI_REVIEW_RULES_FILE, AI_REVIEW_SCHEMA_NAME, parseAiReviewAnswer, type AiReviewFormat, type AiReviewSent, type ParsedFinding } from "../lib/ai-review.ts";
import { refusedFormat } from "../lib/case-map-extraction.ts";
import { joinedRules, loadRulesFile, PLAN_RULES_FILES, SECTIONS, sectionRequestSystem } from "../lib/rules.ts";
import type { Effort, Provider, ProviderCredential } from "../lib/providers/types.ts";
import { AI_REVIEW_CONCURRENCY, reviewGroups, type AiReviewFinding } from "../shared/ai-review.ts";
import type { DraftingProvider, GenerationUpdateEvent } from "../shared/api.ts";
import { FILL_PARTS, isAccepted, type FillPart } from "../shared/plan.ts";
import { REPORT_SECTIONS, type ReportSectionId } from "../shared/report-sections.ts";
import { splitParagraphs } from "../shared/section-text.ts";
import { versionToCopy } from "../shared/sections.ts";
import { assessmentContextOf } from "./assessment-context.ts";
import type { CaseData } from "./case-file.ts";
import { planItemsForPrompt, planView } from "./case-map.ts";
import { ownParagraphIndexes, sectionSummary, sessionNotes, versionText } from "./case-sections.ts";
import type { CaseReader } from "./cases.ts";
import { caseCacheKey } from "./cache-key.ts";
import { outgoingSourcesOf, prepareAiReviewRequest, privacyFor, type OutgoingSource } from "./outgoing.ts";
import { privacyFailureEvent, type OutgoingPrivacy } from "./outgoing-privacy.ts";
import { runSectionGeneration, type FinishedText } from "./section-generation.ts";

/*
 * "Review the whole assessment with the AI" in Review and copy (item 157, PR 5; the audit's G8). One request over every section with
 * text (the version she would copy), the accepted Plan, the case documents and the shared context; when the report is too large for
 * one request (AI_REVIEW_BUDGET, everything the request carries counted), its sections go in a few requests (AI_REVIEW_MAX_REQUESTS
 * at most), up to three at a time as the map's parts, each with the documents, the Plan and the summary, and their findings are merged in the report's order.
 *
 * Until the first request has passed the screen before sending, it goes alone: she answers one screen, and a Cancel there stops the
 * review. In a split review, a contradiction between two sections in different requests may be reported once by each request, each
 * in its own section: the findings are only deduplicated within one request. Nothing is saved in the case: the findings go back to the window ("ai-review-done") and live there until the next review.
 */

type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

const EFFORT: Effort = "high";
const MAX_OUTPUT_TOKENS = 32_000;
/** A route that refused the review's JSON schema is asked for plain JSON from then on, for the rest of the app's run. */
const formats = new Map<DraftingProvider, AiReviewFormat>();

/** For the tests: forget what the routes refused. */
export function resetAiReviewFormats(): void {
  formats.clear();
}

export interface AiReviewOptions {
  cases: CaseReader;
  caseId: string;
  rulesDir: string;
  providerId: DraftingProvider;
  provider: Provider;
  credential: ProviderCredential;
  model: string;
  signal: AbortSignal;
  log: (message: string) => void;
}

const SECTION_STATE: Record<string, string> = { hers: "hers", drafted: "AI draft, not approved", approved: "approved" };

/** A section as the review reads it, with what the window needs to place and fix its findings. */
interface Reviewed {
  id: ReportSectionId;
  title: string;
  number: number;
  state: string;
  version: number;
  text: string;
  hers: number[];
  size: number;
}

async function readCase(options: AiReviewOptions): Promise<CaseData | null> {
  const read = await options.cases.changeCase(options.caseId, () => ({ save: null, value: null }));
  return read.kind === "saved" || read.kind === "unchanged" ? read.data : null;
}

/** The accepted Plan as the review gets it: each part's accepted items, values only, with their ids; and each item's part and fields. */
export function acceptedPlanForReview(data: CaseData): { json: string | null; items: AiReviewSent["items"] } {
  const plan = planView(data);
  const out: Record<string, unknown[]> = {};
  const items = new Map<string, { part: FillPart; fields: ReadonlySet<string> }>();
  for (const part of FILL_PARTS) {
    const accepted = (plan.parts[part].items as unknown as Array<Record<string, unknown> & { id: string; decision: string }>).filter((item) => isAccepted(item));
    if (accepted.length === 0) continue;
    const sent = planItemsForPrompt(accepted) as Array<Record<string, unknown>>;
    out[part] = sent;
    for (const item of sent) items.set(String(item.id), { part, fields: new Set(Object.keys(item).filter((key) => key !== "id" && key !== "status")) });
  }
  return { json: items.size > 0 ? JSON.stringify(out) : null, items };
}

/** The sections the review reads: each with text in the version she would copy. */
function reviewedSections(data: CaseData): Omit<Reviewed, "size">[] {
  return REPORT_SECTIONS.flatMap((section) => {
    const summary = sectionSummary(data, section.id);
    const version = versionToCopy(summary);
    const text = version === null ? null : versionText(data, section.id, version);
    if (version === null || !text || text.trim() === "" || summary.state === "not-started") return [];
    return [{ id: section.id, title: SECTIONS[section.id].title, number: SECTIONS[section.id].templateNumber, state: SECTION_STATE[summary.state] ?? summary.state, version, text, hers: ownParagraphIndexes(data, section.id, version) }];
  });
}

/**
 * Every request of a review, in order. What each request carries counts in each (the coordinator's decisions of 6 Dec 2026, the
 * second after the review of PR 5, S5): the cached system rules, the review's rules, the plan rules when the Plan is sent, the documents, the Plan, the notes and the
 * summary (measured with no section sent in full, its largest), then each section's text and rules.
 */
export async function reviewPlanOf(data: CaseData, rulesDir: string, plan: string | null = acceptedPlanForReview(data).json): Promise<{ sections: Reviewed[]; groups: Reviewed[][]; sources: OutgoingSource[] }> {
  const sources = outgoingSourcesOf(data);
  const listed = reviewedSections(data);
  const [rules, system, review, planRules] = await Promise.all([
    Promise.all(listed.map((section) => loadRulesFile(rulesDir, SECTIONS[section.id].file))),
    sectionRequestSystem(rulesDir),
    loadRulesFile(rulesDir, AI_REVIEW_RULES_FILE),
    plan ? joinedRules(PLAN_RULES_FILES, rulesDir) : null,
  ]);
  const sections = listed.map((section, index) => ({ ...section, size: section.text.length + rules[index].body.length }));
  const documents = sources.reduce((sum, source) => sum + source.text.length + source.title.length, 0);
  const summary = assessmentContextOf(data, { kind: "plan", parts: FILL_PARTS }, { sections: [] }).summary ?? "";
  const base = system.system.length + review.body.length + (planRules?.body.length ?? 0) + documents + (plan?.length ?? 0) + (sessionNotes(data)?.length ?? 0) + summary.length;
  return { sections, groups: reviewGroups(sections, base), sources };
}

/** Findings in the report's order (the sections, by paragraph), then the Plan's. */
function inOrder(findings: AiReviewFinding[]): AiReviewFinding[] {
  const place = (finding: AiReviewFinding): [number, number] =>
    finding.target.kind === "section" ? [REPORT_SECTIONS.findIndex((section) => section.id === (finding.target as { sectionId: string }).sectionId), finding.target.paragraph ?? -1] : [REPORT_SECTIONS.length, 0];
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => {
      const [x, y] = [place(a.finding), place(b.finding)];
      return x[0] - y[0] || x[1] - y[1] || a.index - b.index;
    })
    .map(({ finding }) => finding);
}

/**
 * One review of the whole assessment. Yields its progress ("ai-review") and, at the end, its findings ("ai-review-done"); nothing
 * when it is stopped. A request that fails leaves the others' findings; the count says how many failed.
 */
export async function* runAiReview(options: AiReviewOptions): AsyncGenerator<RunEvent> {
  const data = await readCase(options);
  if (!data) {
    yield { type: "error", code: "case_unavailable", message: "The case could not be read.", status: null };
    return;
  }
  const plan = acceptedPlanForReview(data);
  const { groups, sources } = await reviewPlanOf(data, options.rulesDir, plan.json);
  if (groups.length === 0) {
    yield { type: "error", code: "nothing_to_review", message: "No section has text to review yet.", status: null };
    return;
  }
  const notes = sessionNotes(data);
  const total = groups.length;
  const queue: RunEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (event: RunEvent) => {
    queue.push(event);
    wake?.();
    wake = null;
  };
  let finished = 0;
  let started = 0;
  let running = 0;
  let cleared = false;
  let stopped: string | null = null;
  const findings: AiReviewFinding[] = [];
  const failures: string[] = [];
  const unreviewed = new Set<ReportSectionId>();
  let dropped = 0;
  /** A request that found nothing: its reason, and its sections, which the window names as not reviewed. */
  const fail = (index: number, code: string) => {
    failures.push(code);
    for (const section of groups[index]) unreviewed.add(section.id);
  };

  const runUnit = async (index: number): Promise<void> => {
    const group = groups[index];
    let format: AiReviewFormat = formats.get(options.providerId) ?? "json-schema";
    let privacy: OutgoingPrivacy | null = null;
    const sent: AiReviewSent = { sections: new Map(group.map((section) => [section.id, splitParagraphs(section.text).length])), items: plan.items };
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        push({ type: "ai-review", phase: format === "json-schema" ? "reviewing" : "plain-json", requests: total, done: finished });
        let prepared;
        try {
          privacy ??= privacyFor(data);
          const context = assessmentContextOf(data, { kind: "plan", parts: FILL_PARTS }, { sections: group.map((section) => section.id) });
          prepared = await prepareAiReviewRequest({
            sources,
            sections: group.map(({ id, title, number, state, hers, text }) => ({ id, title, number, state, hers, text })),
            plan: plan.json,
            notes,
            assessment: context.source,
            part: { index: index + 1, of: total },
            format,
            rulesDir: options.rulesDir,
            privacy,
          });
        } catch (error) {
          options.log("The review of the assessment could not be prepared (" + ((error as NodeJS.ErrnoException).code ?? "error") + ").");
          // Not de-identified, so not sent (fail closed).
          fail(index, privacyFailureEvent(error)?.code ?? "prepare_failed");
          return;
        }
        let answer: FinishedText | null = null;
        let error: { code: string; message: string } | null = null;
        let refused = false;
        for await (const event of runSectionGeneration<FinishedText>({
          prepared,
          provider: options.provider,
          credential: options.credential,
          model: options.model,
          effort: EFFORT,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          section: "review:assessment",
          signal: options.signal,
          cacheKey: options.credential.kind === "chatgpt" ? caseCacheKey(options.caseId) : null,
          outputFormat: format === "json-schema" ? { name: AI_REVIEW_SCHEMA_NAME, schema: aiReviewSchema() } : null,
          save: async (text) => text,
          restore: "none",
          onCleared: () => {
            if (cleared) return;
            cleared = true;
            launch();
          },
        })) {
          if (event.type === "error") error = event;
          else if (event.type === "refusal") refused = true;
          else if (event.type === "saved") answer = event.result;
        }
        if (options.signal.aborted) return;
        if (error && format === "json-schema" && attempt === 0 && refusedFormat(error)) {
          format = "plain-json";
          formats.set(options.providerId, "plain-json");
          continue;
        }
        if (error || refused || !answer) {
          const code = error?.code || (refused ? "refused" : "incomplete");
          fail(index, code);
          // Cancelled on the screen before sending, before any request went: the review stops there.
          if (!cleared) stopped = code;
          return;
        }
        const parsed = parseAiReviewAnswer(answer.text, sent);
        if (!parsed.ok) {
          options.log("The review's answer could not be read: " + parsed.problems.slice(0, 3).join(" "));
          fail(index, "unreadable_answer");
          return;
        }
        dropped += parsed.dropped;
        // Read in placeholder form (the ids are the app's), then restored string by string.
        const restored = prepared.privacy.restoreInPlace(parsed.findings);
        findings.push(...restored.map((finding) => placed(finding, group)));
        return;
      }
    } finally {
      await privacy?.close();
    }
  };

  const launch = () => {
    // Stop (the signal) or a Cancel on the screen before sending: no further request is prepared (the review of PR 5, S3).
    while (stopped === null && !options.signal.aborted && started < total && running < (cleared ? AI_REVIEW_CONCURRENCY : 1)) {
      const index = started++;
      running++;
      void runUnit(index)
        .catch((error: unknown) => {
          options.log("A request of the review failed (" + ((error as Error).name ?? "error") + ").");
          fail(index, "internal_error");
        })
        .finally(() => {
          running--;
          finished++;
          if (!options.signal.aborted && finished < total) push({ type: "ai-review", phase: "reviewing", requests: total, done: finished });
          launch();
          // The requests that never started (the review was stopped, or cancelled on the screen before sending) count as done too.
          if ((stopped !== null || options.signal.aborted) && running === 0 && started < total) {
            for (let index = started; index < total; index++) fail(index, stopped ?? "stopped");
            finished += total - started;
            started = total;
          }
          wake?.();
          wake = null;
        });
    }
  };
  launch();

  while (true) {
    while (queue.length > 0) yield queue.shift()!;
    if (finished >= total) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  if (options.signal.aborted) return;
  if (dropped > 0) options.log(dropped + " findings of the review named a place it was not sent, or repeated one, and were left out.");
  yield { type: "ai-review-done", findings: inOrder(findings), requests: total, failed: failures.length, failure: failures[0] ?? null, unreviewed: REPORT_SECTIONS.map((section) => section.id).filter((id) => unreviewed.has(id)) };
}

/** A finding as the window shows it: where, the version the review read, the paragraph as it read it, and whether it is hers. */
function placed(finding: ParsedFinding, group: readonly Reviewed[]): AiReviewFinding {
  const base = { id: randomUUID(), kind: finding.kind, target: finding.target, problem: finding.problem, fix: finding.fix };
  if (finding.target.kind !== "section") return { ...base, version: null, paragraphText: null, hers: false };
  const target = finding.target;
  const section = group.find((item) => item.id === target.sectionId)!;
  const paragraphs = splitParagraphs(section.text);
  const hers = new Set(section.hers);
  if (target.paragraph === null) return { ...base, version: section.version, paragraphText: null, hers: paragraphs.length > 0 && paragraphs.every((_p, index) => hers.has(index)) };
  return { ...base, version: section.version, paragraphText: paragraphs[target.paragraph] ?? null, hers: hers.has(target.paragraph) };
}
