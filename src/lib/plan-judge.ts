import { z } from "zod";
import type { PromptParts } from "./providers/types.ts";
import { quoteForPrompt } from "./rules.ts";

/*
 * The plan's judge (development only; pnpm eval-plan, docs/evaluation.md): one request per
 * part of a proposed plan, scoring the rubric items code cannot measure (eval/plan/rubric.ts).
 * Like the sections' judge (src/lib/judge.ts), its instructions are fixed with its version,
 * never taken from the rules under test, so a rules change cannot move the bar it is measured
 * against. It reads the approved case map and the whole plan, not the case's sources: every
 * item it scores compares the plan with the map the BCBA approved.
 *
 * The answer is structured: a JSON schema the provider enforces when it can, and the same
 * shape asked for as plain JSON otherwise, validated with Zod here and repaired once.
 */

/** Version 1 (the Plan step, PR 3): the first plan judge. */
export const PLAN_JUDGE_PROMPT_VERSION = "1";

/** The parts of the plan the judge scores, one request each. */
export const PLAN_JUDGE_PARTS = ["strategies", "management", "programs", "glossary"] as const;
export type PlanJudgePart = (typeof PLAN_JUDGE_PARTS)[number];

export type PlanJudgeFormat = "json-schema" | "plain-json";

const Item = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  title: z.string().min(1).max(200),
  anchors: z.strictObject({ "2": z.string().min(1).max(1000), "1": z.string().min(1).max(1000), "0": z.string().min(1).max(1000) }),
});

/** What the harness sends for one plan judge request (plain data through window.aba; checked before anything is read). */
export const PlanJudgeInputSchema = z.strictObject({
  rubricVersion: z.string().min(1).max(20),
  part: z.enum(PLAN_JUDGE_PARTS),
  items: z.array(Item).min(1).max(10),
  /** The BCBA's practice for this part, fixed with the rubric's version. */
  expectations: z.array(z.string().min(1).max(2000)).max(12),
  /** What the case key says that the judge needs (the child's age, the functions and their replacements, the traps). */
  caseNotes: z.array(z.string().min(1).max(1000)).max(30),
  format: z.enum(["json-schema", "plain-json"]),
  repair: z.strictObject({ previousAnswer: z.string().max(60_000), problems: z.array(z.string().max(500)).min(1).max(30) }).nullable(),
});
export type PlanJudgeInput = z.infer<typeof PlanJudgeInputSchema>;

/** What the main process adds from the case: the approved map and the plan as saved, both as JSON text. */
export interface PlanJudgeCase {
  map: string;
  plan: string;
}

const PART_TITLES: Record<PlanJudgePart, string> = {
  strategies: "the strategies (preventive, teaching and consequence), with their parameters and the antecedents they trace to",
  management: "the management entries of the function blocks (Hypothesis Based Interventions, section 14): each block's Positive paragraph and its Maladaptive entries",
  programs: "the replacement and skills acquisition programs (sections 11 and 12) and the caregiver goals (section 16)",
  glossary: "the Interventions glossary (section 15)",
};

const PLAN_JUDGE_SYSTEM = [
  "You are the reviewer of an evaluation set for an app that proposes the plan of an ABA initial assessment (Florida Medicaid, Molina) for a BCBA, from the case map the BCBA approved. The case is invented.",
  "You score one part of a proposed plan against a rubric. You do not rewrite it, and you never suggest text.",
  "",
  "How to score:",
  "- Score each rubric item 0, 1 or 2 by its anchors, for the part under review only. The rest of the plan is there so you can see the names, links and blocks the part refers to; do not score it.",
  "- The approved case map (<case-map>) is the evidence the plan was built from: the behaviors with their definitions, functions, antecedents and consequences, the groups and risks, the client (age), the caregivers, the settings, the deficits and the strengths. Judge the plan against it, not against what a typical child would need.",
  "- <bcba-practice> is how the BCBA writes this part, fixed with the rubric. <case-key> is what the evaluation knows about the case.",
  "- reason: one or two sentences saying why, naming what is wrong when the score is below 2. evidence: up to three short quotes from the part under review (empty when there is nothing to quote).",
  "- Be strict and consistent: the same plan must get the same scores every time.",
].join("\n");

/** The plan judge's own tags: text inside its prompt can open or close none of them. */
const TAGS = /<(\/?)(rubric|bcba-practice|case-key|case-map|plan|part-under-review|previous-answer)\b/giu;
function quote(text: string): string {
  return quoteForPrompt(text).replace(TAGS, (_whole, slash: string, name: string) => "‹" + slash + name);
}

/** The JSON schema of the answer for one part (strict mode: every property required, no others). */
export function planJudgeAnswerSchema(part: PlanJudgePart, itemIds: readonly string[]): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["part", "items"],
    properties: {
      part: { type: "string", enum: [part] },
      items: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "score", "reason", "evidence"],
          properties: { id: { type: "string", enum: [...itemIds] }, score: { type: "integer", enum: [0, 1, 2] }, reason: { type: "string" }, evidence: { type: "array", items: { type: "string" } } },
        },
      },
    },
  };
}

export const PLAN_JUDGE_SCHEMA_NAME = "plan_rubric_scores";

/** The plan judge's prompt: its fixed instructions, then the task (no sources: the map is the evidence). */
export function buildPlanJudgePrompt(input: PlanJudgeInput, judged: PlanJudgeCase): PromptParts {
  const parts: string[] = ["Rubric version " + input.rubricVersion + ". Part under review: " + PART_TITLES[input.part] + "."];
  parts.push(
    [
      "<rubric>",
      ...input.items.map((item) => "- " + item.id + ": " + quote(item.title) + "\n  2: " + quote(item.anchors["2"]) + "\n  1: " + quote(item.anchors["1"]) + "\n  0: " + quote(item.anchors["0"])),
      "</rubric>",
    ].join("\n"),
  );
  if (input.expectations.length > 0) parts.push(["<bcba-practice>", ...input.expectations.map((line) => "- " + quote(line)), "</bcba-practice>"].join("\n"));
  if (input.caseNotes.length > 0) parts.push(["<case-key>", ...input.caseNotes.map((line) => "- " + quote(line)), "</case-key>"].join("\n"));
  parts.push("<case-map>\n" + quote(judged.map) + "\n</case-map>");
  parts.push("<plan>\n" + quote(judged.plan) + "\n</plan>");
  parts.push('<part-under-review part="' + input.part + '">\nThe "' + input.part + '" part of <plan> above.\n</part-under-review>');
  const shape = '{"part": "' + input.part + '", "items": [{"id": "<rubric item id>", "score": 0 | 1 | 2, "reason": "...", "evidence": ["..."]}]}';
  parts.push(
    input.format === "json-schema"
      ? "Score every rubric item once, in the structured format."
      : "Score every rubric item once. Answer with one JSON object and nothing else (no code fence, no text before or after), in this shape:\n" + shape,
  );
  if (input.repair) {
    parts.push(["<previous-answer>", quote(input.repair.previousAnswer), "</previous-answer>", "Your previous answer could not be used:", ...input.repair.problems.map((problem) => "- " + problem), "Answer again, complete and valid."].join("\n"));
  }
  return { system: PLAN_JUDGE_SYSTEM, sources: [], task: parts.join("\n\n"), kind: "plan-judge" };
}

const AnswerSchema = z.strictObject({
  part: z.string(),
  items: z.array(z.strictObject({ id: z.string(), score: z.union([z.literal(0), z.literal(1), z.literal(2)]), reason: z.string(), evidence: z.array(z.string()) })),
});
export type PlanJudgeAnswer = z.infer<typeof AnswerSchema>;

function jsonText(answer: string): string {
  const trimmed = answer.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/u.exec(trimmed);
  if (fenced) return fenced[1];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  return start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
}

/** Reads the answer: valid JSON in the shape above, for this part, every item scored exactly once; otherwise the problems the repair quotes. */
export function parsePlanJudgeAnswer(answer: string, part: PlanJudgePart, itemIds: readonly string[]): { ok: true; answer: PlanJudgeAnswer } | { ok: false; problems: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(jsonText(answer));
  } catch {
    return { ok: false, problems: ["The answer is not valid JSON."] };
  }
  const parsed = AnswerSchema.safeParse(value);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.slice(0, 10).map((issue) => (issue.path.join(".") || "(answer)") + ": " + issue.message) };
  const problems: string[] = [];
  if (parsed.data.part !== part) problems.push('part must be "' + part + '".');
  const got = parsed.data.items.map((item) => item.id);
  for (const id of itemIds) {
    const count = got.filter((g) => g === id).length;
    if (count === 0) problems.push('Rubric item "' + id + '" is missing.');
    if (count > 1) problems.push('Rubric item "' + id + '" is answered ' + count + " times.");
  }
  for (const id of got) if (!itemIds.includes(id)) problems.push('Rubric item "' + id + '" is not one asked for.');
  return problems.length > 0 ? { ok: false, problems: [...new Set(problems)] } : { ok: true, answer: parsed.data };
}
