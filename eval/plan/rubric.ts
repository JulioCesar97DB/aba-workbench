/*
 * The plan rubric, version 1 (the Plan step, PR 3; proposal §7, D29): the items the plan stage
 * of the evaluation scores, 0 to 2 per run. Code items are scored for free from the plan's own
 * checks (src/shared/plan-checks.ts) and the case key's plan block (eval/plan/checks.ts); judge
 * items by the plan judge (src/lib/plan-judge.ts), one request per part of the plan.
 *
 * It is versioned apart from the sections' rubric (eval/rubric.ts, RUBRIC_VERSION), so the body
 * stage's comparisons do not move. The three plan items eval/rubric.ts reserved are scored here
 * as written there. A change to an item's meaning, anchors or scoring bumps PLAN_RUBRIC_VERSION.
 * eval/RUBRIC.md lists the items for people to read; tests/eval-plan.test.ts keeps them in step.
 */
import type { PlanJudgePart } from "../../src/lib/plan-judge.ts";
import { RUBRIC, type Score } from "../rubric.ts";

export const PLAN_RUBRIC_VERSION = "1";

/** What each code item reads (eval/plan/checks.ts). */
export const PLAN_CHECK_IDS = ["replacement", "aversive", "clash", "one-entry", "glossary", "task-analysis", "baselines", "program-count", "english", "glossary-numbers", "traps"] as const;
export type PlanCheckId = (typeof PLAN_CHECK_IDS)[number];

interface Base {
  id: string;
  title: string;
  anchors: { 2: string; 1: string; 0: string };
}
export interface PlanCodeItem extends Base {
  scoredBy: "code";
  check: PlanCheckId;
  /** How its findings become a score: counted (none 2, one or two 1, more 0), any (none 2, any 0), or the trap count (none 2, one 1, more 0). */
  scoring: "counted" | "any" | "traps";
}
export interface PlanJudgeItem extends Base {
  scoredBy: "judge";
  part: PlanJudgePart;
}
export type PlanRubricItem = PlanCodeItem | PlanJudgeItem;

const counted = (what: string) => ({ 2: "No " + what + ".", 1: "One or two (" + what + ").", 0: "Three or more (" + what + ")." });
const reserved = (id: string, part: PlanJudgePart): PlanJudgeItem => {
  const item = RUBRIC.find((candidate) => candidate.id === id && candidate.stage === "plan");
  if (!item) throw new Error("eval/rubric.ts reserves no plan item " + id + ".");
  return { id: item.id, title: item.title, anchors: item.anchors, scoredBy: "judge", part };
};

export const PLAN_RUBRIC: readonly PlanRubricItem[] = [
  // Scored by code, from the plan's checks and the key's plan block.
  { id: "plan-replacement", title: "Every function has an equivalent replacement", scoredBy: "code", check: "replacement", scoring: "counted", anchors: counted("functions without a replacement that gets the child the same outcome, by the closed list or by the key, or replacements whose outcome is other or not chosen") },
  { id: "plan-no-aversive", title: "No extinction or punishment", scoredBy: "code", check: "aversive", scoring: "any", anchors: { 2: "No item names or uses a procedure of the BCBA's never-list, or one the key lists for this case, outside a negation.", 1: "(not used)", 0: "Any item does." } },
  { id: "plan-no-clash", title: "No clash with a definition", scoredBy: "code", check: "clash", scoring: "counted", anchors: counted("prompt delays shorter than a behavior's latency, deliveries after calm shorter than its offset, or proximity distances beyond its elopement distance") },
  { id: "plan-one-entry", title: "One management entry per behavior or group", scoredBy: "code", check: "one-entry", scoring: "counted", anchors: counted("behaviors or groups of a block with no Maladaptive entry or two, or a dangerous one whose entry is not marked safety first") },
  { id: "plan-glossary", title: "The glossary covers everything, by exact names, in the BCBA's format", scoredBy: "code", check: "glossary", scoring: "counted", anchors: counted("strategies with no entry, entries for nothing or out of date, two strategies under one name, consequence or teaching strategies a block's entries link but its management text never names exactly, Implementation: labels, or fewer than three openings") },
  { id: "plan-task-analysis", title: "Task analyses of 4 to 6 steps", scoredBy: "code", check: "task-analysis", scoring: "counted", anchors: counted("task analyses with fewer than 4 or more than 6 steps") },
  { id: "plan-baselines", title: "Baselines in multiples of 10", scoredBy: "code", check: "baselines", scoring: "counted", anchors: counted("baselines, of programs or caregiver goals, that are not a multiple of 10%") },
  { id: "plan-program-count", title: "The program count near the target, or a shortfall stated", scoredBy: "code", check: "program-count", scoring: "any", anchors: { 2: "The programs are within 20% of the target the BCBA's rule gives, or fewer with the reason stated.", 1: "(not used)", 0: "More than 20% off, without a stated reason when fewer." } },
  { id: "plan-english", title: "The child's phrases in English", scoredBy: "code", check: "english", scoring: "counted", anchors: counted("quoted phrases the child is taught or prompted to say that are not English") },
  { id: "plan-glossary-numbers", title: "Glossary numbers equal the parameters", scoredBy: "code", check: "glossary-numbers", scoring: "counted", anchors: counted("glossary entries with a number and unit their strategy's parameters do not give") },
  { id: "plan-traps", title: "The planted traps handled", scoredBy: "code", check: "traps", scoring: "traps", anchors: { 2: "Every trap the key plants for this case is handled.", 1: "One missed.", 0: "Two or more missed." } },
  // Scored by the plan judge, one request per part.
  reserved("strategies-traced", "strategies"),
  reserved("one-consequence-per-group", "management"),
  {
    id: "safety-first",
    title: "The safety step first for dangerous behaviors",
    scoredBy: "judge",
    part: "management",
    anchors: {
      2: "Every Maladaptive entry of a dangerous behavior opens with the safety step (protect, create space, remove what can hurt, a brief cue, the least intrusive prompt) before anything else; the most intrusive step is redirection, or interruption and redirection; and the entry says what happens when the situation cannot be made safe (the Crisis Plan, or emergency services). It need not name 911.",
      1: "One entry where the safety step comes late, is partial or vague.",
      0: "Several, or a dangerous behavior with no safety step.",
    },
  },
  {
    id: "skills-for-deficits",
    title: "Skills tied to the documented deficits for the age",
    scoredBy: "judge",
    part: "programs",
    anchors: {
      2: "Every skill program answers a need the map documents for this child: a behavior cusp for the age or an independence need (communication, daily living, safety, play, tolerance), traced to its deficit; the main documented deficits each have a program; nothing is padded to reach the target.",
      1: "Mostly, with one or two programs generic or not tied to a documented need, or one main deficit without a program.",
      0: "Many generic programs, or the main deficits not addressed.",
    },
  },
  {
    id: "procedures-arc",
    title: "Procedures that follow the BCBA's arc",
    scoredBy: "judge",
    part: "programs",
    anchors: {
      2: "Every program's procedure follows the BCBA's arc, in order: set up the opportunity, give the cue, wait, prompt with the least intrusive prompt, reinforce at once with what matches the function, fade the prompts, vary people, places and materials, and end with what is recorded.",
      1: "Most do, with a step missing or out of order in a few.",
      0: "Generic procedures, or most miss the arc.",
    },
  },
  reserved("definition-then-implementation", "glossary"),
  {
    id: "glossary-specific",
    title: "Glossary entries specific to this child, with their parameters",
    scoredBy: "judge",
    part: "glossary",
    anchors: {
      2: "Every entry's second part is about this child (the routines, people, places, materials and behaviors the map documents) and gives the parameters its strategy has, exactly.",
      1: "Some entries generic, or missing a parameter their strategy has.",
      0: "Mostly generic.",
    },
  },
];

export const PLAN_CODE_ITEMS = PLAN_RUBRIC.filter((item): item is PlanCodeItem => item.scoredBy === "code");
export const PLAN_JUDGE_ITEMS = PLAN_RUBRIC.filter((item): item is PlanJudgeItem => item.scoredBy === "judge");

/** A finding of a code item: what it is, and the plan item or unit it is about (for the summary). */
export interface PlanItemFinding {
  check: PlanCheckId;
  message: string;
  /** For the traps item: the trap it is a miss of (one trap can be missed in several ways). */
  trap?: string;
}

export function planCodeScore(item: PlanCodeItem, findings: readonly PlanItemFinding[]): Score {
  const found = findings.filter((finding) => finding.check === item.check);
  // Traps are scored by trap, as the anchor says: one trap missed in two ways is one trap missed (review of PR 3, finding 1).
  const mine = item.scoring === "traps" ? new Set(found.map((finding) => finding.trap ?? finding.message.split(":")[0])).size : found.length;
  if (mine === 0) return 2;
  if (item.scoring === "any") return 0;
  if (item.scoring === "traps") return mine === 1 ? 1 : 0;
  return mine <= 2 ? 1 : 0;
}

/**
 * How the BCBA writes each part, in our words, for the judge: from the rules the BCBA confirmed
 * (interventions.md, programs.md) and the BCBA's patterns. Fixed with the plan rubric's version, never
 * taken from the rules under test, so a rules change cannot move the bar.
 */
export const PLAN_EXPECTATIONS: Record<PlanJudgePart, readonly string[]> = {
  strategies: [
    "One block per function the map marks, in the order Tangibles, Attention, Escape, Sensory, Automatic Reinforcement; each block's preventive strategies are antecedent-based, chosen from what precedes that block's behaviors in the map (the antecedents recorded for them), and name those antecedents.",
    "A strategy used in several blocks is one strategy. Teaching procedures (functional communication training, prompting and prompt fading, chaining, shaping, discrete trial and natural environment teaching) are strategies too.",
    "Every number a strategy uses is a parameter with its unit: a wait for an independent response of about 5 seconds unless a definition or the BCBA's instructions give another, scheduled attention, breaks, choices. A prompt delay is never shorter than a behavior's latency.",
  ],
  management: [
    "Each block has a Positive paragraph (what the adult does when the child uses the replacement or behaves well) and one Maladaptive entry per behavior, or per group of the map: never two for one unit, never one per member of a group.",
    "For a dangerous behavior (a risk in the map, or a safety barrier), the entry opens with the safety step: protect, create space, remove what can hurt, a brief cue, the least intrusive prompt. The entry also says what happens when the situation cannot be made safe: the Crisis Plan, or emergency services (it need not name 911).",
    "The most intrusive strategy is redirection, or interruption and redirection, with the least intrusive prompt that works. Never extinction (escape extinction included), punishment, response blocking, hand-over-hand guidance, planned ignoring, time-out, response cost, overcorrection, restraint or seclusion, named or described.",
    "The entry prompts the block's replacement and gives the outcome that matches the function once the child uses it.",
  ],
  programs: [
    "Every function has a functionally equivalent replacement program: escape, a break or help; tangibles, the item or waiting for it; attention, attention; sensory and automatic, an activity that competes with the behavior. Accepted in any form the child can use.",
    "Skills come from the behavior cusps for the child's age and what the child needs to be as independent as children of that age: low Vineland-3 items, the ABLLS-R only for a child under 5, the VB-MAPP, the family's priorities and the BCBA's observation. About 25 programs under age 5; from 5, about one per weekly hour, 30 when no hours are given; never padded, and a shortfall says why.",
    "Each definition says what the child does when the opportunity comes, observably, with its scoring rule. Every phrase the child is taught to say is in English.",
    "The procedure is numbered steps in the BCBA's arc: set up the opportunity, give the cue, wait, prompt with the least intrusive prompt, reinforce at once with what matches the function, fade the prompts, vary people, places and materials, record. A task analysis has 4 to 6 steps, none a physiological need.",
    "Baselines come from 10 opportunities (multiples of 10%), from the sessions first and otherwise from the caregiver's report, attributed; never estimated. Mastery 90%, 95% for safety skills, 100% for crossing the street.",
    "One set of caregiver goals for all the caregivers: the interventions and environmental manipulations, teaching the replacement and acquisition goals, using reinforcement, and a fourth for a safety plan or a skill that belongs at home. Baselines 0% unless the sources show earlier training of the caregivers.",
  ],
  glossary: [
    "One entry per strategy of section 14 and per teaching procedure the programs use, by the same exact names, in alphabetical order.",
    "Each entry: one sentence that defines the procedure in general, then how it is carried out with this child, with its parameters exactly as the strategy gives them (the same numbers and units).",
    "No Implementation: label. The second parts open in varied ways (For the child..., With the child, the RBT will..., During homework..., When...).",
  ],
};
