import { z } from "zod";
import { AI_REVIEW_KINDS, type AiReviewKind, type AiReviewTarget } from "../shared/ai-review.ts";
import type { FillPart } from "../shared/plan.ts";
import type { ReportSectionId } from "../shared/report-sections.ts";
import { splitParagraphs } from "../shared/section-text.ts";
import { cutText } from "./case-map-extraction.ts";
import type { PromptParts, SourceDocument } from "./providers/types.ts";
import { assessmentBlock, quoteForPlanPrompt } from "./rules.ts";

/*
 * The AI's review of the whole assessment (item 157, PR 5; the audit's G8): its schema, prompt and reading. The system text is the
 * section workspace's (the cached prefix: the assessment rules, the guide, the style, the examples, the payer facts, the instruments
 * and how requests work), then the case documents, as every section request sends them; the task holds rules/review.md, the rules of
 * each section it reads, the sections with their paragraphs numbered, the accepted Plan with its ids, the BCBA's notes and the
 * summary of the rest of the assessment. It never rewrites anything: it reports where and what, and what would fix it.
 *
 * The answer is structured on both providers (no union), plain JSON on a route that refuses the schema, read with Zod here. There is
 * no repair: a finding that names a section, a paragraph or a Plan item the request did not send is placed on what it did send (the
 * whole section, the whole item) or left out and counted.
 */

export const AI_REVIEW_SCHEMA_NAME = "assessment_review";
export const AI_REVIEW_RULES_FILE = "review.md";
/** Where a finding about the Plan says it is, instead of a section id. */
export const PLAN_WHERE = "plan";

type Schema = Record<string, unknown>;
const str: Schema = { type: "string" };

export function aiReviewSchema(): Schema {
  const finding: Schema = {
    type: "object",
    properties: { kind: { type: "string", enum: [...AI_REVIEW_KINDS] }, where: str, paragraph: { type: "integer" }, item: str, field: str, problem: str, fix: str },
    required: ["kind", "where", "paragraph", "item", "field", "problem", "fix"],
    additionalProperties: false,
  };
  return { type: "object", properties: { findings: { type: "array", items: finding } }, required: ["findings"], additionalProperties: false };
}

const MAX_FINDINGS = 80;
const MAX_TEXT = 1_500;
const Text = z.string().transform((text) => cutText(text.trim(), MAX_TEXT));
const Key = z.string().transform((key) => key.trim().slice(0, 200));

/** One finding of the answer. Read entry by entry: one malformed entry is left out, not the whole answer (the review of PR 5, S1). */
export const AiReviewEntrySchema = z.object({ kind: z.enum(AI_REVIEW_KINDS), where: Key, paragraph: z.number().int(), item: Key, field: Key, problem: Text, fix: Text });
export const AiReviewAnswerSchema = z.object({ findings: z.array(z.unknown()) });

/** What a request sent, so a finding can be placed: each section's paragraph count, and each Plan item's part and fields. */
export interface AiReviewSent {
  sections: ReadonlyMap<ReportSectionId, number>;
  items: ReadonlyMap<string, { part: FillPart; fields: ReadonlySet<string> }>;
}

export interface ParsedFinding {
  kind: AiReviewKind;
  target: AiReviewTarget;
  problem: string;
  fix: string;
}

function jsonOf(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/u.exec(trimmed);
  if (fenced) return fenced[1];
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  return first >= 0 && last > first ? trimmed.slice(first, last + 1) : trimmed;
}

/**
 * The review's answer as findings. A paragraph number the section does not have places the finding on the whole section; a field
 * the item does not have, on the whole item. A malformed entry, a section or an item the request did not send, an empty problem or
 * fix, the same place and problem twice, or a finding past the first MAX_FINDINGS is left out and counted in dropped.
 */
export function parseAiReviewAnswer(text: string, sent: AiReviewSent): { ok: true; findings: ParsedFinding[]; dropped: number } | { ok: false; problems: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(jsonOf(text));
  } catch {
    return { ok: false, problems: ["The answer is not JSON."] };
  }
  const parsed = AiReviewAnswerSchema.safeParse(json);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.slice(0, 20).map((issue) => (issue.path.join(".") || "answer") + ": " + issue.message) };
  const findings: ParsedFinding[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of parsed.data.findings) {
    const read = AiReviewEntrySchema.safeParse(raw);
    if (!read.success || findings.length >= MAX_FINDINGS) {
      dropped++;
      continue;
    }
    const entry = read.data;
    let target: AiReviewTarget | null = null;
    if (entry.where === PLAN_WHERE) {
      const item = sent.items.get(entry.item);
      if (item) target = { kind: "plan", part: item.part, itemId: entry.item, field: item.fields.has(entry.field) ? entry.field : null };
    } else {
      const count = sent.sections.get(entry.where as ReportSectionId);
      if (count !== undefined) target = { kind: "section", sectionId: entry.where as ReportSectionId, paragraph: entry.paragraph >= 1 && entry.paragraph <= count ? entry.paragraph - 1 : null };
    }
    const key = target ? JSON.stringify([target, entry.problem]) : "";
    if (!target || entry.problem === "" || entry.fix === "" || seen.has(key)) {
      dropped++;
      continue;
    }
    seen.add(key);
    findings.push({ kind: entry.kind, target, problem: entry.problem, fix: entry.fix });
  }
  return { ok: true, findings, dropped };
}

export type AiReviewFormat = "json-schema" | "plain-json";

/** One section as the review reads it: its text as sent, its state and its rules. */
export interface ReviewedSection {
  id: ReportSectionId;
  title: string;
  number: number;
  /** "hers", "AI draft, not approved" or "approved". */
  state: string;
  /** The paragraphs of hers (0-based): the review says so, as every request does. */
  hers: readonly number[];
  text: string;
  rules: string;
}

const REVIEW_TAG_PATTERN = /<(\/?)(report|report-section|paragraph|plan-items)\b/giu;
/** Text of the case, made unable to open or close a tag of this prompt. */
export function quoteForReview(text: string): string {
  return quoteForPlanPrompt(text).replace(REVIEW_TAG_PATTERN, (_whole, slash: string, name: string) => "‹" + slash + name);
}

export interface AiReviewPromptInput {
  system: string;
  reviewRules: string;
  /** The plan rules (plan, interventions, programs), sent with the accepted plan; null without it. */
  planRules?: string | null;
  sources: SourceDocument[];
  sections: readonly ReviewedSection[];
  /** The accepted Plan's items as JSON, with their ids and parts; null when nothing is accepted. */
  plan: string | null;
  notes: string | null;
  assessment: string | null;
  /** Which request of how many, when the report is split. */
  part: { index: number; of: number };
  format: AiReviewFormat;
}

/** The review's prompt (see the comment at the top). */
export function buildAiReviewPrompt(input: AiReviewPromptInput): PromptParts {
  const rules = input.sections.map((section) => "## Rules of " + section.title + " (section " + section.number + ")\n\n" + section.rules).join("\n\n");
  const report = input.sections.map((section) => {
    const hers = new Set(section.hers);
    const paragraphs = splitParagraphs(section.text).map((paragraph, index) => '<paragraph n="' + (index + 1) + '"' + (hers.has(index) ? ' by="bcba"' : "") + ">\n" + quoteForReview(paragraph) + "\n</paragraph>");
    return '<report-section id="' + section.id + '" title="' + section.title + '" number="' + section.number + '" state="' + section.state + '">\n' + paragraphs.join("\n") + "\n</report-section>";
  });
  const parts: string[] = [input.reviewRules, "---", rules];
  if (input.plan && input.planRules) parts.push("---", "## Rules of the plan (plan, interventions and programs)\n\n" + input.planRules);
  parts.push("---", "<report>\n" + report.join("\n\n") + "\n</report>");
  if (input.plan) parts.push("<plan-items>\n" + quoteForReview(input.plan) + "\n</plan-items>");
  const notes = input.notes?.trim();
  if (notes) parts.push("<session-notes>\n" + quoteForReview(notes) + "\n</session-notes>");
  const assessment = assessmentBlock(input.assessment, quoteForReview);
  if (assessment) parts.push(assessment);
  const split =
    input.part.of > 1
      ? "This is request " + input.part.index + " of " + input.part.of + ": the report is long, so its sections are reviewed in parts. Review the sections in <report>; the other sections are in <assessment-so-far>, cut short, so a contradiction with one of them is reported only when what it shows there is enough to be sure."
      : null;
  parts.push(
    [
      "Review request: review the sections in <report> together, against each other, the accepted plan in <plan-items>, the rest of the assessment in <assessment-so-far>, the case documents and the rules.",
      split,
      'Return each problem in findings: its kind; in where, the id of the section (from <report-section id="...">), or "' + PLAN_WHERE + '" for an item of <plan-items>; in paragraph, the number of the paragraph (from <paragraph n="...">), or 0 for the whole section or for the plan; in item and field, the plan item\'s id and the name of its field, or empty strings for a section. Return an empty list when nothing fails.',
      input.format === "json-schema" ? "Answer in the structured format." : "Answer with one JSON object and nothing else (no code fence, no text before or after), following this JSON schema exactly:\n" + JSON.stringify(aiReviewSchema()),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return { system: input.system, sources: input.sources, task: parts.join("\n\n"), kind: "ai-review" };
}
