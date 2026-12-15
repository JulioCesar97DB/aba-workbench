import { z } from "zod";
import { FUNCTION_NAMES, MAP_TEXT_LIMITS } from "../shared/case-map.ts";
import type { PlanReviewFinding } from "../shared/plan-review.ts";
import { cutText } from "./case-map-extraction.ts";
import { jsonText } from "./plan-extraction.ts";
import type { PromptParts } from "./providers/types.ts";
import { quoteForPlanPrompt } from "./rules.ts";

/*
 * The AI review of the plan (D19): its schema, prompt and reading. Its rules are the whole
 * system text (rules/plan-review.md) and it is sent no sources, like T3's review of the
 * definitions: it reads the plan as saved and the behaviors' definitions, nothing else.
 * The answer is structured on both providers (no union), plain JSON on a route that refuses
 * the schema, read with Zod here. There is no repair: a finding that names an id the review
 * was not sent, or with an empty reason, is left out and counted.
 */

export const PLAN_REVIEW_SCHEMA_NAME = "plan_review";
export const PLAN_REVIEW_RULES_FILE = "plan-review.md";
/** What the review's system text holds, in order: its own rules, then the writing rules its texts follow (item 179). */
export const PLAN_REVIEW_SYSTEM_FILES = [PLAN_REVIEW_RULES_FILE, "style.md"] as const;

type Schema = Record<string, unknown>;
const str: Schema = { type: "string" };
const object = (properties: Record<string, Schema>): Schema => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const list = (items: Schema): Schema => ({ type: "array", items });

export function planReviewSchema(): Schema {
  return object({
    clashes: list(object({ behavior: str, items: list(str), why: str })),
    notEquivalent: list(object({ function: { type: "string", enum: [...FUNCTION_NAMES] }, programs: list(str), why: str })),
    aversive: list(object({ item: str, procedure: str, why: str })),
    safetyMissing: list(object({ behavior: str, item: str, why: str })),
  });
}

const MAX_FINDINGS = 60;
const Text = z.string().transform((text) => cutText(text.trim(), MAP_TEXT_LIMITS.text));
const Id = z.string().transform((id) => id.trim().slice(0, 200));

export const PlanReviewAnswerSchema = z.strictObject({
  clashes: z.array(z.strictObject({ behavior: Id, items: z.array(Id).max(20), why: Text })).max(MAX_FINDINGS),
  notEquivalent: z.array(z.strictObject({ function: z.enum(FUNCTION_NAMES), programs: z.array(Id).max(20), why: Text })).max(MAX_FINDINGS),
  aversive: z.array(z.strictObject({ item: Id, procedure: Text, why: Text })).max(MAX_FINDINGS),
  safetyMissing: z.array(z.strictObject({ behavior: Id, item: Id, why: Text })).max(MAX_FINDINGS),
});

/**
 * The review's answer as findings. A finding that names a behavior or an item the review was
 * not sent, or a function with no block (when the blocks are given), or has an empty reason, is
 * left out and counted in dropped; an item list is kept to the ids it was sent.
 */
export function parsePlanReviewAnswer(text: string, ids: { behaviors: ReadonlySet<string>; items: ReadonlySet<string>; functions?: ReadonlySet<string> }): { ok: true; findings: PlanReviewFinding[]; dropped: number } | { ok: false; problems: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(jsonText(text));
  } catch {
    return { ok: false, problems: ["The answer is not JSON."] };
  }
  const parsed = PlanReviewAnswerSchema.safeParse(json);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.slice(0, 20).map((issue) => (issue.path.join(".") || "answer") + ": " + issue.message) };
  const findings: PlanReviewFinding[] = [];
  let dropped = 0;
  const known = (list: readonly string[]) => [...new Set(list.filter((id) => ids.items.has(id)))];
  for (const entry of parsed.data.clashes) {
    const itemIds = known(entry.items);
    if (!ids.behaviors.has(entry.behavior) || itemIds.length === 0 || entry.why === "") dropped++;
    else findings.push({ kind: "clash", behaviorId: entry.behavior, itemIds, why: entry.why });
  }
  for (const entry of parsed.data.notEquivalent) {
    if (entry.why === "" || (ids.functions && !ids.functions.has(entry.function))) dropped++;
    else findings.push({ kind: "not-equivalent", function: entry.function, itemIds: known(entry.programs), why: entry.why });
  }
  for (const entry of parsed.data.aversive) {
    if (!ids.items.has(entry.item) || entry.why === "") dropped++;
    else findings.push({ kind: "aversive", itemId: entry.item, procedure: entry.procedure, why: entry.why });
  }
  for (const entry of parsed.data.safetyMissing) {
    if (!ids.behaviors.has(entry.behavior) || entry.why === "") dropped++;
    else findings.push({ kind: "safety-missing", behaviorId: entry.behavior, itemId: ids.items.has(entry.item) ? entry.item : null, why: entry.why });
  }
  return { ok: true, findings, dropped };
}

export type PlanReviewFormat = "json-schema" | "plain-json";

/** The review's prompt: its rules as the system text, no sources, the behaviors and the plan as JSON in the task. */
export function buildPlanReviewPrompt(rules: string, input: { behaviors: unknown; plan: unknown }, format: PlanReviewFormat): PromptParts {
  const task = [
    "<behaviors>\n" + quoteForPlanPrompt(JSON.stringify(input.behaviors, null, 1)) + "\n</behaviors>",
    "<plan>\n" + quoteForPlanPrompt(JSON.stringify(input.plan, null, 1)) + "\n</plan>",
    [
      "Review request: read the plan in <plan> together with the behaviors' definitions in <behaviors>.",
      "Return in clashes each behavior whose definition a strategy, a management entry or a program's procedure contradicts; in notEquivalent each function whose replacements do not get the child the outcome the behavior gets; in aversive each item that names or describes extinction, punishment or a procedure of the BCBA's never-list; in safetyMissing each dangerous behavior whose management entry does not start with the safety step. Name behaviors and items by their ids from <behaviors> and <plan>; in your texts, call them by their names. Return empty lists when nothing fails.",
      format === "json-schema" ? "Answer in the structured format." : "Answer with one JSON object and nothing else (no code fence, no text before or after), following this JSON schema exactly:\n" + JSON.stringify(planReviewSchema()),
    ].join("\n"),
  ].join("\n\n");
  return { system: rules, sources: [], task, kind: "plan-review" };
}
