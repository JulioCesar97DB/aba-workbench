import { TEMPLATE_SECTIONS } from "../shared/case-map.ts";

/*
 * The BCBA's accepted plan as section requests get it (the Plan step's PR 4; the owner's decision of
 * 2026-12-02): one block of compact tagged text per section, rendered by code, never the plan's
 * JSON. It goes after the sources (src/lib/providers/anthropic.ts and openai.ts): the rules and the
 * sources before it are the same for every section and stay cached across them, and the block is
 * the part that differs per section. The same plan and section give the same bytes.
 *
 * - Only what the BCBA accepted or edited (acceptedPlan); the BCBA's undecided items are only counted.
 * - No part of the case map: the block reads only the approved behaviors' names, which head the
 *   plan's function blocks. PR 0 sent the map's parts too; its evaluations regressed against T9,
 *   and that renderer was removed (git history keeps it).
 * - Seven sections may name plan items (D25); Background Information and Environmental Changes get
 *   one line saying the plan is not for them; Discharge gets it by group.
 */

export interface BlockPlanParameter {
  label: string;
  value: string;
  unit: string;
}
export interface BlockPlanStrategy {
  id: string;
  name: string;
  kind: string;
  functions: string[];
  parameters: BlockPlanParameter[];
}
export interface BlockPlanEntry {
  function: string;
  kind: string;
  behaviorIds: string[];
  groupId: string | null;
  strategyIds: string[];
}
export interface BlockPlanProgram {
  id: string;
  title: string;
  kind: string;
  function: string | null;
  area: string | null;
  parameters: BlockPlanParameter[];
}
export interface BlockPlanGoal {
  id: string;
  kind: string;
  title: string;
  procedure: string;
  baselinePercent: string;
}
export type BlockPlan =
  | { started: false }
  | {
      started: true;
      /** The current version of each plan part with items, as the request sent it. */
      versions: Partial<Record<BlockPlanPart, number>>;
      strategies: BlockPlanStrategy[];
      management: BlockPlanEntry[];
      programs: BlockPlanProgram[];
      /** The strategies with an accepted glossary entry, by id. */
      glossary: string[];
      caregiverGoals: BlockPlanGoal[];
      /** Plan items the BCBA has not decided yet: never sent, only counted. */
      undecided: number;
    };

/** The plan's parts a section request may send, in their fixed order. */
export const BLOCK_PLAN_PARTS = ["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const;
export type BlockPlanPart = (typeof BLOCK_PLAN_PARTS)[number];


/** One ABC example the BCBA accepted (T6), as Assessments Conducted gets it: its three parts, and where they were taken from (app-made ids). */
export interface BlockAbcExample {
  id: string;
  behaviorId: string;
  antecedent: string;
  response: string;
  consequence: string;
  /** "source <id>", "the BCBA's section <id>" or "the BCBA's session notes", for each place its parts were taken from. */
  from: string[];
}

/**
 * What the block reads: the approved behaviors' names (by id), and the BCBA's plan. Nothing else of the case goes in it. Assessments
 * Conducted (13) and Summary and Recommendations (21) also read, each only for itself (T6): the approved behaviors' functions and
 * the BCBA's accepted ABC examples (13), and the weekly hours the BCBA typed, as the number the app reads in them (21).
 */
export interface PlanBlockInput {
  /** The approved behaviors part, its version and each behavior's name; null when it is not approved. */
  behaviors: { version: number; names: Array<{ id: string; name: string }> } | null;
  plan: BlockPlan;
  /** The approved behaviors' functions, from the map (primary, then secondary): for the hypothesis statements of section 13. */
  functions?: Array<{ id: string; primary: string[]; secondary: string[] }>;
  /** The BCBA's accepted ABC examples, with the version of the plan part they are in. */
  abc?: { version: number | null; examples: BlockAbcExample[] };
  /** The weekly hours of 97153 the BCBA typed in the plan, as a number the app read, or null; never the BCBA's text (it may hold anything). */
  weeklyHours?: { version: number | null; hours: number | null };
}

/** The block's field of each plan part: what a section is sent of it. */
export const BLOCK_FIELD: Readonly<Record<BlockPlanPart, "strategies" | "management" | "programs" | "glossary" | "caregiverGoals">> = {
  strategies: "strategies",
  interventions: "management",
  programs: "programs",
  glossary: "glossary",
  caregiverGoals: "caregiverGoals",
};

/** A short fingerprint of a text (two 32-bit FNV-1a hashes): enough to tell that what was sent of a plan part changed. */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** What a request sent of one plan part, as a fingerprint (an empty part, or no plan yet, is "[]"). */
export function sentFingerprint(plan: BlockPlan, part: BlockPlanPart): string {
  return fingerprint(plan.started ? JSON.stringify(plan[BLOCK_FIELD[part]]) : "[]");
}

/**
 * What a request sent, for the version's record: the behaviors part's version (its names head the blocks), and for each plan part
 * its version and a fingerprint of what was sent of it. Plan versions change in place while the BCBA edits, so the out-of-date mark
 * compares the fingerprint, not the number (review of PR 4, S1).
 */
export type MapUsed = Array<{ part: "behaviors" | BlockPlanPart | SectionInputPart; version: number; sent?: string }>;

/** What sections 13 and 21 read besides the plan block's parts (T6), recorded with what was sent of it. */
export type SectionInputPart = "abcExamples" | "planInputs";

/**
 * For section 13, the ABC examples and the functions sent; for 21, the hours and the program counts sent. Null for every other section.
 * The version is null when the case has no version of that plan part yet (no ABC examples, no weekly hours: every case before the Plan
 * step); then the record leaves the entry out, since the case file needs a version of 1 or more (and 0.4.0 must read it).
 */
export function sectionInputFingerprint(input: PlanBlockInput, section: number): { part: SectionInputPart; version: number | null; sent: string; present: boolean } | null {
  if (section === ASSESSMENTS_SECTION) {
    const examples = input.abc?.examples ?? [];
    return { part: "abcExamples", version: input.abc?.version || null, sent: fingerprint(JSON.stringify([examples, input.functions ?? []])), present: examples.length > 0 };
  }
  if (section === SUMMARY_SECTION) {
    const hours = input.weeklyHours?.hours ?? null;
    return { part: "planInputs", version: input.weeklyHours?.version || null, sent: fingerprint(JSON.stringify([hours, programCounts(input.plan)])), present: hours !== null };
  }
  return null;
}

export function mapUsedOf(input: PlanBlockInput, section?: number): MapUsed {
  const used: MapUsed = input.behaviors ? [{ part: "behaviors", version: input.behaviors.version }] : [];
  const extra = section !== undefined ? sectionInputFingerprint(input, section) : null;
  if (extra?.version) used.push({ part: extra.part, version: extra.version, sent: extra.sent });
  const plan = input.plan;
  if (!plan.started) return used;
  return [...used, ...BLOCK_PLAN_PARTS.flatMap((part) => (plan.versions[part] !== undefined ? [{ part, version: plan.versions[part]!, sent: sentFingerprint(plan, part) }] : []))];
}

/** The tags of the block: text in it can never open or close one (src/lib/rules.ts quotes every value). */
export const PLAN_BLOCK_TAGS = ["accepted-plan", "caregiver-goal", "approved-behaviors", "behavior", "hours-and-programs"] as const;

/** Makes text unable to break out of a tag (quoteForPrompt). */
type Quote = (text: string) => string;

function element(tag: string, attributes: string, lines: string[]): string {
  return [`<${tag}${attributes}>`, ...lines, `</${tag}>`].join("\n");
}

function oneLine(text: string, quote: Quote): string {
  return quote(text.replace(/\s*\n\s*/g, " "));
}

function attribute(text: string, quote: Quote): string {
  return oneLine(text, quote).replace(/"/g, "'");
}

function sectionName(number: number): string {
  return `section ${number} ${TEMPLATE_SECTIONS[number - 1] ?? ""}`.trim();
}

function threadText(home: number, tiedTo: string | null): string {
  return `— home: ${sectionName(home)}${tiedTo ? `; ${tiedTo}` : ""}`;
}

function undecidedLine(count: number): string[] {
  return count > 0 ? [`${count} plan ${count === 1 ? "item" : "items"} not decided yet: not given here, and not the BCBA's until the BCBA decides.`] : [];
}

/** The BCBA's accepted plan as one section gets it. */
export function renderPlanBlock(input: PlanBlockInput, quote: Quote, section: number): string {
  if (section === ASSESSMENTS_SECTION) return assessmentsBlock(input, quote);
  if (section === SUMMARY_SECTION) return summaryBlock(input);
  const behaviors = new Map((input.behaviors?.names ?? []).filter((behavior) => behavior.name.trim() !== "").map((behavior) => [behavior.id, behavior.name]));
  const intro = `The BCBA's accepted plan, rendered by the app, as ${sectionName(section)} gets it: only what the BCBA accepted or edited, by exact name.`;
  return [intro, planElement(input.plan, section, behaviors, quote)].join("\n\n");
}

/** Assessments Conducted (section 13; T6). */
export const ASSESSMENTS_SECTION = 13;
/** Summary and Recommendations (section 21; T6). */
export const SUMMARY_SECTION = 21;

/**
 * What Assessments Conducted gets (T6): each approved behavior by its exact name with the functions of the BCBA's approved map, for its
 * hypothesis statement, and the ABC examples the BCBA accepted for it, each part with where it was taken from. No plan item: the
 * section names none. A behavior with no accepted example says so, and the section marks it [MISSING].
 */
function assessmentsBlock(input: PlanBlockInput, quote: Quote): string {
  const intro = `Rendered by the app for ${sectionName(ASSESSMENTS_SECTION)}: the BCBA's approved behaviors with the functions of the BCBA's approved map, and the ABC examples the BCBA accepted. No plan item is named in this section.`;
  if (!input.behaviors) return [intro, element("approved-behaviors", "", ["The behaviors part of the BCBA's map is not approved yet: every ABC example and hypothesis statement stays [MISSING: ...]."])].join("\n\n");
  const named = (text: string) => oneLine(text, quote);
  const functions = new Map((input.functions ?? []).map((entry) => [entry.id, entry]));
  const examples = input.abc?.examples ?? [];
  const lines: string[] = [];
  for (const behavior of input.behaviors.names) {
    if (behavior.name.trim() === "") continue;
    const fn = functions.get(behavior.id);
    const label = (list: readonly string[]) => list.map((name) => functionLabel(name).toLowerCase()).join(", ");
    const functionText = fn && fn.primary.length > 0 ? `maintained by ${label(fn.primary)}${fn.secondary.length > 0 ? `; secondary: ${label(fn.secondary)}` : ""}` : "function not set in the BCBA's map";
    const own = examples.filter((example) => example.behaviorId === behavior.id);
    const body = own.length === 0
      ? ["No ABC example accepted: its ABC data stays [MISSING: an ABC example of this behavior from the records]."]
      : own.map((example, index) => `example ${index + 1}: before: ${named(example.antecedent)} | the child: ${named(example.response)} | after: ${named(example.consequence)}${example.from.length > 0 ? ` (from: ${named(example.from.join(", "))})` : ""}`);
    lines.push(element("behavior", ` id="${attribute(behavior.id, quote)}" name="${attribute(behavior.name, quote)}" function="${attribute(functionText, quote)}"`, body));
  }
  if (lines.length === 0) lines.push("No approved behavior has a name yet: every ABC example and hypothesis statement stays [MISSING: ...].");
  return [intro, element("approved-behaviors", input.abc?.version ? ` abcVersion="${input.abc.version}"` : "", lines)].join("\n\n");
}

/** The programs the BCBA accepted, counted: replacements and skills (for section 21's paragraph). */
function programCounts(plan: BlockPlan): { replacement: number; skill: number } {
  if (!plan.started) return { replacement: 0, skill: 0 };
  const replacement = plan.programs.filter((program) => program.kind === "replacement").length;
  return { replacement, skill: plan.programs.length - replacement };
}

/**
 * What Summary and Recommendations gets (T6): the weekly hours the BCBA typed, as the number the app reads, and how many programs the BCBA
 * accepted. Never a number of the app's: with no hours, the paragraph says [MISSING: weekly hours].
 */
function summaryBlock(input: PlanBlockInput): string {
  const intro = `Rendered by the app for ${sectionName(SUMMARY_SECTION)}: the weekly hours the BCBA entered and the number of programs the BCBA accepted. The app never proposes or computes hours or units.`;
  const hours = input.weeklyHours?.hours ?? null;
  const counts = programCounts(input.plan);
  const total = counts.replacement + counts.skill;
  const lines = [
    hours === null ? "Weekly hours of direct therapy (97153) the BCBA entered: none. Write [MISSING: weekly hours] where the number goes." : `Weekly hours of direct therapy (97153) the BCBA entered: ${hours}.`,
    total === 0
      ? "Programs the BCBA accepted: none yet. Write [MISSING: number of programs] where the number goes."
      : `Programs the BCBA accepted: ${total} (${counts.replacement} replacement, ${counts.skill} skill acquisition).`,
    ...undecidedLine(input.plan.started ? input.plan.undecided : 0),
  ];
  return [intro, element("hours-and-programs", "", lines)].join("\n\n");
}

/**
 * The sections that may name accepted plan items by their exact names (D25): Medical Necessity (4),
 * Strengths and Weaknesses (6), Family/Caregiver Involvement (16), Generalization and Maintenance
 * (17), Discharge (18), Risk Assessment (19) and the Crisis Plan (20). Background Information and
 * Environmental Changes name none.
 */
export const PLAN_NAMING_SECTIONS: ReadonlySet<number> = new Set([4, 6, 16, 17, 18, 19, 20]);

/** The plan's homes (rules/guide.md): the programs in 11 and 12, the interventions in 14 and their glossary in 15, the caregiver goals in 16. */
export const PLAN_HOMES = { programs: [11, 12], interventions: 14, glossary: 15, caregiverGoals: 16 } as const;

const FUNCTION_ORDER = ["tangibles", "attention", "escape", "sensory", "automatic"];
const FUNCTION_LABELS: Record<string, string> = { tangibles: "Tangibles", attention: "Attention", escape: "Escape", sensory: "Sensory", automatic: "Automatic Reinforcement" };
const order = (fn: string) => (FUNCTION_ORDER.includes(fn) ? FUNCTION_ORDER.indexOf(fn) : FUNCTION_ORDER.length);
const functionLabel = (fn: string | null) => (fn ? (FUNCTION_LABELS[fn] ?? fn) : "no function");

function parametersText(parameters: ReadonlyArray<BlockPlanParameter>): string {
  const shown = parameters.filter((parameter) => parameter.value.trim() !== "").map((parameter) => `${parameter.label.trim()} ${parameter.value.trim()}${parameter.unit && parameter.unit !== "other" ? ` ${parameter.unit}` : ""}`.trim());
  return shown.length > 0 ? `(${shown.join("; ")})` : "";
}

/** Discharge and Service Fading Plan (section 18): its criteria take the plan as groups. */
const DISCHARGE_SECTION = 18;

/**
 * The accepted plan as Discharge gets it (the PR 4 evaluation of 2026-12-02: given every program, it wrote one [MISSING]
 * criterion per program and goal): the replacement programs by name with their function, the skill programs by name grouped by
 * area, the caregiver goals by name; no strategies, parameters or glossary, which discharge
 * criteria do not name. Its criteria name the plan as groups. (The plan-only run of 2026-12-02 counted the skill programs only, and
 * the judge found the skill criterion naming no skill: they are listed by area.)
 */
function dischargePlanElement(plan: Extract<BlockPlan, { started: true }>, named: (text: string) => string): string {
  const lines: string[] = [`The BCBA's accepted plan, as discharge criteria use it: by group, never one criterion per program or goal. The programs live in ${sectionName(11)} and ${sectionName(12)}, the caregiver goals in ${sectionName(16)}.`];
  const replacement = plan.programs.filter((program) => program.kind === "replacement");
  if (replacement.length > 0) lines.push("Replacement programs:", ...replacement.map((program) => `- ${named(program.title)}${program.function ? ` (replaces behavior maintained by ${functionLabel(program.function).toLowerCase()})` : ""}`));
  const skills = plan.programs.filter((program) => program.kind !== "replacement");
  if (skills.length > 0) {
    const areas = new Map<string, string[]>();
    for (const program of skills) areas.set(program.area ?? "other", [...(areas.get(program.area ?? "other") ?? []), program.title]);
    lines.push(`Skill acquisition programs, ${skills.length}, by area (one criterion for them all, naming them by area):`, ...[...areas].map(([area, titles]) => `- ${named(area)}: ${named(titles.join("; "))}`));
  }
  if (plan.caregiverGoals.length > 0) lines.push(`Caregiver goals: ${named(plan.caregiverGoals.map((goal) => goal.title).join("; "))}`);
  if (lines.length === 1) lines.push("Nothing accepted yet: a criterion that needs a program or goal names the skills or goals this child's facts call for, marked [REVIEW: what the BCBA needs to decide]; its mastery level and period stay [MISSING: ...].");
  lines.push(...undecidedLine(plan.undecided));
  const versions = BLOCK_PLAN_PARTS.flatMap((part) => (plan.versions[part] !== undefined ? [`${part} ${plan.versions[part]}`] : [])).join(", ");
  return element("accepted-plan", versions ? ` versions="${versions}"` : "", lines);
}

function planElement(plan: BlockPlan, section: number, behaviors: ReadonlyMap<string, string>, quote: Quote): string {
  if (!PLAN_NAMING_SECTIONS.has(section)) return "Plan: not for this section; it names no procedure, program or goal of the plan.";
  if (!plan.started) return "Plan: nothing accepted yet; a procedure, program or goal the section needs is written for this child and marked [REVIEW: what the BCBA needs to decide]; its numbers stay [MISSING: ...].";
  const strategies = new Map(plan.strategies.map((strategy) => [strategy.id, strategy]));
  const named = (text: string) => oneLine(text, quote);
  const withParameters = (parameters: ReadonlyArray<BlockPlanParameter>) => {
    const text = parametersText(parameters);
    return text ? ` ${named(text)}` : "";
  };
  if (section === DISCHARGE_SECTION) return dischargePlanElement(plan, named);
  const lines: string[] = [`The BCBA's accepted plan: only the items the BCBA accepted or edited. Homes: the programs in ${sectionName(11)} and ${sectionName(12)}, the interventions in ${sectionName(14)}, their glossary in ${sectionName(15)}, the caregiver goals in ${sectionName(16)}. Name each item by its exact name, only where this section's point needs it.`];
  const fns = [...new Set([...plan.strategies.flatMap((strategy) => (strategy.kind === "antecedent" ? strategy.functions : [])), ...plan.programs.flatMap((program) => (program.kind === "replacement" && program.function ? [program.function] : [])), ...plan.management.map((entry) => entry.function)])].sort((a, b) => order(a) - order(b));
  for (const fn of fns) {
    const entries = plan.management.filter((entry) => entry.function === fn);
    const behaviorNames = [...new Set(entries.flatMap((entry) => entry.behaviorIds.flatMap((id) => (behaviors.has(id) ? [behaviors.get(id)!] : []))))];
    lines.push(`${functionLabel(fn)} block${behaviorNames.length > 0 ? ` (behaviors: ${named(behaviorNames.join(", "))})` : ""}:`);
    for (const strategy of plan.strategies.filter((item) => item.kind === "antecedent" && item.functions.includes(fn))) lines.push(`- preventive strategy: ${named(strategy.name)}${withParameters(strategy.parameters)}`);
    for (const program of plan.programs.filter((item) => item.kind === "replacement" && item.function === fn)) lines.push(`- replacement program: ${named(program.title)}${program.area ? ` (area: ${named(program.area)})` : ""}`);
    const used = [...new Set(entries.flatMap((entry) => entry.strategyIds))].flatMap((id) => (strategies.has(id) ? [strategies.get(id)!] : []));
    for (const strategy of used) lines.push(`- management strategy: ${named(strategy.name)}${withParameters(strategy.parameters)}`);
  }
  const loose = plan.strategies.filter((strategy) => strategy.kind !== "antecedent" && !plan.management.some((entry) => entry.strategyIds.includes(strategy.id)));
  for (const strategy of loose) lines.push(`- ${strategy.kind} strategy: ${named(strategy.name)}${withParameters(strategy.parameters)}`);
  const skills = plan.programs.filter((program) => program.kind !== "replacement");
  if (skills.length > 0) lines.push("Skill acquisition programs:", ...skills.map((program) => `- ${named(program.title)}${program.area ? ` (area: ${named(program.area)})` : ""}`));
  const glossary = plan.glossary.flatMap((id) => (strategies.has(id) ? [strategies.get(id)!.name] : []));
  if (glossary.length > 0) lines.push(`Interventions glossary: ${named(glossary.join("; "))}`);
  if (plan.caregiverGoals.length > 0) {
    if (section === PLAN_HOMES.caregiverGoals) {
      lines.push("Caregiver goals, in full (this section is their home):");
      for (const goal of plan.caregiverGoals) {
        const goalLines = [`title: ${named(goal.title)}`, ...(goal.procedure.trim() ? [`procedure: ${named(goal.procedure)}`] : []), ...(goal.baselinePercent.trim() ? [`baseline: ${named(goal.baselinePercent)}%`] : [])];
        lines.push(element("caregiver-goal", ` id="${attribute(goal.id, quote)}"`, goalLines));
      }
    } else lines.push("Caregiver goals:", ...plan.caregiverGoals.map((goal) => `- ${named(goal.title)} ${named(threadText(PLAN_HOMES.caregiverGoals, null))}`));
  }
  if (lines.length === 1) lines.push("Nothing accepted yet: a procedure, program or goal the section needs is written for this child and marked [REVIEW: what the BCBA needs to decide]; its numbers stay [MISSING: ...].");
  lines.push(...undecidedLine(plan.undecided));
  const versions = BLOCK_PLAN_PARTS.flatMap((part) => (plan.versions[part] !== undefined ? [`${part} ${plan.versions[part]}`] : [])).join(", ");
  return element("accepted-plan", versions ? ` versions="${versions}"` : "", lines);
}

/**
 * What a section's block renders of the input, and nothing else (the recheck of PR 4, must-fix A): the request de-identifies
 * this, so the screen before sending lists and holds only values that leave, and the request's record keeps only them.
 * Rendering it gives the same bytes as rendering the whole input (tests/plan-block.test.ts pins it):
 * - Background Information and Environmental Changes: nothing (one fixed line);
 * - Discharge: the programs' title, kind, function and area, and the caregiver goals' titles;
 * - the other naming sections: the behaviors' names that management entries use, the strategies that render (with only the
 *   parameters that have a value; a strategy named only in the glossary goes without them), the programs without their
 *   parameters (a replacement program with no function renders nowhere), and the caregiver goals' procedure and baseline
 *   only in Family/Caregiver Involvement, their home.
 */
export function planBlockSent(input: PlanBlockInput, section: number): PlanBlockInput {
  const plan = input.plan;
  // Section 13: the approved behaviors' names and functions and the BCBA's accepted ABC examples, nothing of the plan (T6).
  if (section === ASSESSMENTS_SECTION) return { behaviors: input.behaviors, plan: { started: false }, functions: input.functions ?? [], abc: input.abc ?? { version: null, examples: [] } };
  // Section 21: the hours as a number and the programs counted, never their titles (T6).
  if (section === SUMMARY_SECTION) {
    const programs = plan.started ? plan.programs.map((program) => ({ id: program.id, title: "", kind: program.kind, function: null, area: null, parameters: [] })) : [];
    const counted: BlockPlan = plan.started ? { ...plan, strategies: [], management: [], programs, glossary: [], caregiverGoals: [] } : plan;
    return { behaviors: null, plan: counted, weeklyHours: input.weeklyHours ?? { version: null, hours: null } };
  }
  if (!PLAN_NAMING_SECTIONS.has(section)) return { behaviors: null, plan: { started: false } };
  if (!plan.started) return { behaviors: null, plan };
  const { versions, undecided } = plan;
  const programs = (keep: (program: BlockPlanProgram) => boolean) => plan.programs.filter(keep).map((program) => ({ id: program.id, title: program.title, kind: program.kind, function: program.function, area: program.area, parameters: [] }));
  const goalTitles = plan.caregiverGoals.map((goal) => ({ ...goal, procedure: "", baselinePercent: "" }));
  if (section === DISCHARGE_SECTION) {
    return { behaviors: null, plan: { started: true, versions, strategies: [], management: [], programs: programs(() => true), glossary: [], caregiverGoals: goalTitles, undecided } };
  }
  const used = new Set(plan.management.flatMap((entry) => entry.strategyIds));
  const glossary = new Set(plan.glossary);
  const strategies = plan.strategies.flatMap((strategy) => {
    const renders = (strategy.kind === "antecedent" && strategy.functions.length > 0) || strategy.kind !== "antecedent" || used.has(strategy.id);
    if (renders) return [{ ...strategy, parameters: strategy.parameters.filter((parameter) => parameter.value.trim() !== "") }];
    return glossary.has(strategy.id) ? [{ ...strategy, parameters: [] }] : [];
  });
  const kept = new Set(strategies.map((strategy) => strategy.id));
  const behaviorIds = new Set(plan.management.flatMap((entry) => entry.behaviorIds));
  const behaviors = input.behaviors ? { version: input.behaviors.version, names: input.behaviors.names.filter((behavior) => behaviorIds.has(behavior.id)) } : null;
  return {
    behaviors,
    plan: {
      started: true,
      versions,
      strategies,
      management: plan.management,
      programs: programs((program) => program.kind !== "replacement" || program.function !== null),
      glossary: plan.glossary.filter((id) => kept.has(id)),
      caregiverGoals: section === PLAN_HOMES.caregiverGoals ? plan.caregiverGoals : goalTitles,
      undecided,
    },
  };
}
