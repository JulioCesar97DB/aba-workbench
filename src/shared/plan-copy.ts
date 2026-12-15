/*
 * Copy for ABA Matrix, field by field (D22, D23; proposal §1): plain text that code renders
 * from the BCBA's accepted plan only (acceptedPlan), in the order the BCBA pastes:
 *
 * - 11 Replacement Behaviors Info and 12 Skills Acquisition Info: per program, its name,
 *   definition, procedure (numbered steps, then its targets) and baseline; its measure and
 *   mastery criterion are shown as values the BCBA enters; then its STO#1 and period (item 178);
 * - 14 Hypothesis Based Interventions: the intro, then per function block one field per
 *   column (Behaviors, Preventive Strategies, Replacement Skills, Management Strategies),
 *   and "the whole block" (reading 5, until the BCBA's paste test says how ABA Matrix's fields are);
 * - 15 Interventions: the glossary, alphabetical, one field;
 * - 16 Family/Caregiver Involvement: per goal, its title, procedure and baseline, then its STO#1 and period (item 178).
 *
 * Tables 9 and the STO/LTO ladders are never written: ABA Matrix builds them. No markdown.
 * The same function runs in the main process (what goes to the clipboard, and the copied
 * marks' fingerprints) and in the interface (what it shows), so the two always agree.
 */

import { FUNCTION_NAMES, type FunctionName } from "./case-map.ts";
import { resolveItemIds, stepWithoutNumber } from "./copy-text.ts";
import { reviewNotes } from "./section-text.ts";
import { agencyStep, behaviorGoalView, goalValueText } from "./weekly-baseline.ts";
import { caregiverGoalView, programGoalView, storedGoalOf } from "./program-goals.ts";
import { byName, caregiverBaseline, caregiverMastery, masteryPercent, skillBaseline } from "./plan-compute.ts";
import type { CaseMapView } from "./case-map.ts";
import { acceptedPlan, entryCovers, fingerprint, functionBlocks, HBI_INTRO_DRAFT, isAccepted, planMapInputOf, type PlanMapInput, type PlanView, type ProgramItem } from "./plan.ts";

/** The BCBA's functions' names as ABA Matrix writes them. */
export const FUNCTION_TITLES: Readonly<Record<FunctionName, string>> = {
  tangibles: "Tangibles",
  attention: "Attention",
  escape: "Escape",
  sensory: "Sensory",
  automatic: "Automatic Reinforcement",
};

/** A behavior's Status in ABA Matrix (its list), in an initial assessment: every behavior block of the BCBA's assessments shows it. */
export const BEHAVIOR_STATUS = "Ongoing";

const MEASURE_TITLES: Readonly<Record<string, string>> = {
  "percent-opportunities": "Percentage of opportunities",
  "task-analysis-steps": "Percentage of task analysis steps completed independently",
  duration: "Duration",
};

export interface CopyField {
  /** Stable id: what the copied mark is stored under. */
  id: string;
  /** Its name in ABA Matrix ("Definition", "Management Strategies"). */
  label: string;
  text: string;
  /** [MISSING: ...] and [CHECK: ...] markers in it. */
  markers: number;
  /** [REVIEW: ...] marks in it: the AI's text, copied without its mark (item 157). */
  reviews: number;
  /** Shown with its text under its name (a medication, a paragraph of section 13): the name alone does not say which it is. */
  preview?: true;
}

export interface CopyGroup {
  id: string;
  /** The ABA Matrix section number: 10, 11, 12, 14, 15 or 16 (the plan), 5 or 13 (the report's parts, src/shared/report-copy.ts). */
  section: 5 | 10 | 11 | 12 | 13 | 14 | 15 | 16;
  /** Its name, in English (a program's title, a function's name, "Glossary"). */
  label: string;
  fields: CopyField[];
  /** Values the BCBA chooses in ABA Matrix (a program's measure and mastery criterion, a behavior's barrier boxes). */
  values: Array<{ label: string; value: string }>;
  /** A function block: all its fields in one text ("Copiar el bloque entero"). */
  whole: string | null;
}

export interface PlanCopyInput {
  plan: PlanView;
  map: PlanMapInput;
  /** The HBI intro the BCBA confirmed, or null: our draft is used, marked to confirm. */
  hbiIntro: string | null;
  /** Whether the case map's behaviors part is approved (T5): when false, each behavior's Topography carries a [CHECK]. Absent reads as approved. */
  behaviorsApproved?: boolean;
}

const MARKER = /\[(?:MISSING|CHECK):/gu;
const markersIn = (value: string) => value.match(MARKER)?.length ?? 0;
const value = (claim: { value: string } | null | undefined) => claim?.value.trim() ?? "";
const or = (text: string, missing: string) => (text === "" ? `[MISSING: ${missing}]` : text);
const field = (id: string, label: string, text: string): CopyField => ({ id, label, text, markers: markersIn(text), reviews: reviewNotes(text).length });

/** A program's baseline as the sentence the BCBA pastes. */
export function baselineSentence(program: ProgramItem): string {
  const baseline = skillBaseline(program.baseline);
  if (baseline.percent === null) {
    if (baseline.unreadable) return "[MISSING: baseline; a session's counts are not plain numbers]";
    return baseline.noOpportunity ? "[MISSING: baseline; the sessions gave no opportunity and the caregiver's report gives no percent]" : "[MISSING: baseline]";
  }
  if (baseline.source === "caregiver") return `A baseline of ${baseline.percent}%, per the caregiver's report. [CHECK: not measured in session]`;
  return `A baseline of ${baseline.percent}%.`;
}

function procedureText(program: ProgramItem): string {
  // A step that starts with its own number loses it: the copy numbers the steps (never "1. 1. ...").
  const steps = program.procedure.map((step) => stepWithoutNumber(value(step))).filter((step) => step !== "");
  const targets = program.targets.map(value).filter((target) => target !== "");
  const lines = steps.map((step, index) => `${index + 1}. ${step}`);
  if (targets.length > 0) lines.push(`Targets: ${targets.join("; ")}.`);
  return or(lines.join("\n"), "procedure");
}

/** The BCBA's barrier tags as ABA Matrix names its boxes (D18). */
export const BARRIER_TITLES: Readonly<Record<string, string>> = {
  safety: "Safety",
  communication: "Communication",
  "social-interaction": "Social Interaction",
  "following-instructions": "Following Instructions",
  "learning-and-task-engagement": "Learning and Task Engagement",
  "daily-living-skills": "Daily Living Skills",
  "community-participation": "Community Participation",
  "transitions-and-flexibility": "Transitions and Flexibility",
  "emotional-regulation": "Emotional Regulation",
};

/** A claim's text with its [CHECK: ...] when the map holds one on it (today's rule: never dropped silently). */
const checked = (claim: { value: string; check?: string | null } | null | undefined) => {
  const text = value(claim);
  return claim?.check ? `${text} [CHECK: ${claim.check}]`.trim() : text;
};

/**
 * A behavior's Topography field (T5). ABA Matrix's behavior block has only Name and Topography
 * (the BCBA's answer p14q15), so the definition carries its onset and offset (when the definition
 * does not already say them), then its examples and non-examples, as the BCBA's section 10 has them
 * (reading T5-1). The barrier is a tick of the BCBA's list, not text: it is shown as boxes to tick.
 */
export function topographyText(behavior: PlanMapInput["behaviors"][number]): string {
  const definition = checked(behavior.definition);
  const parts = [definition];
  for (const extra of [behavior.onset, behavior.offset]) {
    const text = checked(extra);
    // An empty value with a [CHECK] is kept too (includes("") is always true).
    if (text !== "" && (value(extra) === "" || !definition.includes(value(extra)))) parts.push(text);
  }
  const lines = [or(parts.filter((part) => part !== "").join(" "), "definition")];
  const examples = (behavior.examples ?? []).map(checked).filter((text) => text !== "");
  const nonExamples = (behavior.nonExamples ?? []).map(checked).filter((text) => text !== "");
  if (examples.length > 0) lines.push(`Examples: ${examples.join(" ")}`);
  if (nonExamples.length > 0) lines.push(`Non-examples: ${nonExamples.join(" ")}`);
  return lines.join("\n");
}

/**
 * A behavior's measurement procedure (its own ABA Matrix field, the BCBA's answer p6q9), rendered by
 * code from the map's measure only, never written by the AI (reading T5-2): what is recorded
 * and per what. A measure the BCBA has not set is [MISSING].
 */
export function measurementText(behavior: PlanMapInput["behaviors"][number], reading: string | null): string {
  const sentence = measurementSentence(behavior, reading);
  return behavior.measure?.check ? `${sentence} [CHECK: ${behavior.measure.check}]` : sentence;
}

function measurementSentence(behavior: PlanMapInput["behaviors"][number], reading: string | null): string {
  const measure = value(behavior.measure);
  const name = value(behavior.name) || "the behavior";
  if (measure === "frequency") return `Frequency: each occurrence of ${name}, as defined, is counted and recorded per session.`;
  if (measure === "duration") {
    if (reading === "duration-incident") return `Duration per occurrence: the time from onset to offset of each episode of ${name} is recorded, per session.`;
    return `Duration: the total time of ${name}, from onset to offset of each episode, is recorded per session.`;
  }
  if (measure === "latency") return `Latency: the time from the instruction to the start of the response is recorded for each opportunity, per session.`;
  if (measure === "intensity") return `Intensity: the intensity of each occurrence of ${name} is rated and recorded per session.`;
  return "[MISSING: measurement procedure]";
}

/**
 * Each behavior's block of section 10 (T5, building on T7), one field per ABA Matrix field, in
 * the block's order: Name, Topography (definition, examples and non-examples), Measurement
 * procedure, Baseline (three dated points), Weekly baseline, STO#1, Period, Intensity. Table 8
 * (Maladaptive Behaviors Summary) is built by ABA Matrix from these blocks (the BCBA's answer p14q16),
 * so it has no fields of its own any more (reading T5-3; T7 copied a section 8 baseline sentence).
 * Barrier tags are boxes to tick and the Status a value to select (values). The ladders and the LTO are never written. A value the BCBA
 * has not accepted is copied with a [CHECK]; with the map's behaviors not approved, the
 * Topography says so with a [CHECK].
 */
export function behaviorCopy(input: Pick<PlanCopyInput, "plan" | "map" | "behaviorsApproved">): CopyGroup[] {
  const inputs = input.plan.parts.planInputs.items[0];
  const step = agencyStep(inputs?.stoStep?.value);
  const groups: CopyGroup[] = [];
  const goals = input.plan.parts.behaviorGoals?.items ?? [];
  const notApproved = input.behaviorsApproved === false ? " [CHECK: the behaviors are not approved in the case map yet]" : "";
  for (const behavior of input.map.behaviors) {
    const view = behaviorGoalView(behavior, goals.find((goal) => goal.behaviorId === behavior.id), step);
    const caregiver = view.proposal.reading?.startsWith("caregiver") ?? false;
    const points = view.points.map((point) => `${point.date ?? (caregiver ? "Caregiver's report" : "[MISSING: date]")}: ${goalValueText(point, "baseline point")}`).join("\n");
    const unit = view.proposal.reading === "duration-incident" ? `${view.proposal.unit} per incident` : `${view.proposal.unit} per week`;
    const barriers = (behavior.barriers?.value ?? []).map((tag) => BARRIER_TITLES[tag] ?? tag);
    const id = `s10:${behavior.id}`;
    groups.push({
      id,
      section: 10,
      label: view.name,
      fields: [
        field(`${id}:name`, "Name", or(checked(behavior.name), "name")),
        field(`${id}:topography`, "Topography", topographyText(behavior) + notApproved),
        field(`${id}:measurement`, "Measurement procedure", measurementText(behavior, view.proposal.reading ?? null)),
        field(`${id}:points`, "Baseline", points),
        field(`${id}:weekly`, "Weekly baseline", goalValueText(view.weekly, "weekly baseline")),
        field(`${id}:sto1`, "STO#1", goalValueText(view.sto1, "STO#1")),
        field(`${id}:period`, "Period", view.period ?? "[MISSING: period to reach the objective]"),
        field(`${id}:intensity`, "Intensity", or(checked(behavior.intensity), "intensity")),
      ],
      values: [
        { label: "Barrier (tick)", value: (barriers.length > 0 ? barriers.join(", ") : "[MISSING: barrier]") + (behavior.barriers?.check ? ` [CHECK: ${behavior.barriers.check}]` : "") },
        // Set in ABA Matrix, after the baseline and before the STO ladder: an initial assessment's behaviors are ongoing (item 178).
        { label: "Status (select)", value: BEHAVIOR_STATUS },
        { label: "Unit", value: unit },
        { label: "Step", value: String(step) },
      ],
      whole: null,
    });
  }
  return groups;
}

/**
 * The names the app's item ids stand for in a copied text: the plan's strategies, programs and
 * caregiver goals, and the map's behaviors. An item with no name (a management entry, an ABC
 * example) is left out, so its id goes.
 */
export function planItemNames(plan: PlanView, behaviors: ReadonlyArray<{ id: string; name?: { value: string } | null }>): Map<string, string> {
  const names = new Map<string, string>();
  const add = (id: string, name: string) => {
    if (name.trim() !== "") names.set(id.toLowerCase(), name.trim());
  };
  for (const strategy of plan.parts.strategies.items) add(strategy.id, value(strategy.name));
  for (const program of plan.parts.programs.items) add(program.id, value(program.title));
  for (const goal of plan.parts.caregiverGoals.items) add(goal.id, value(goal.title));
  for (const behavior of behaviors) add(behavior.id, value(behavior.name));
  return names;
}

/** Every copy field with the app's item ids resolved to names (or gone): the screen shows what the clipboard gets. */
export function planCopy(input: PlanCopyInput): CopyGroup[] {
  const names = planItemNames(input.plan, input.map.behaviors);
  return renderPlanCopy(input).map((group) => ({
    ...group,
    fields: group.fields.map((item) => field(item.id, item.label, resolveItemIds(item.text, names))),
    whole: group.whole === null ? null : resolveItemIds(group.whole, names),
  }));
}

function renderPlanCopy(input: PlanCopyInput): CopyGroup[] {
  const accepted = acceptedPlan(input.plan);
  const groups: CopyGroup[] = behaviorCopy(input);
  // STO#1 and the period of each program and caregiver goal (item 178): a STO#1 the BCBA has not accepted carries a [CHECK].
  const stoGoals = input.plan.parts.programGoals?.items ?? [];
  const stoFields = (id: string, goal: ReturnType<typeof programGoalView>) => [
    field(`${id}:sto1`, "STO#1", goalValueText(goal.sto1, "STO#1")),
    field(`${id}:period`, "Period", goal.period ?? "[MISSING: period to reach the objective]"),
  ];

  for (const kind of ["replacement", "skill"] as const) {
    for (const program of accepted.programs.filter((item) => item.kind === kind)) {
      const mastery = masteryPercent(program.mastery.category, program.mastery.override?.value);
      groups.push({
        id: program.id,
        section: kind === "replacement" ? 11 : 12,
        label: value(program.title) || program.id,
        fields: [
          field(`${program.id}:name`, "Name", or(value(program.title), "name")),
          field(`${program.id}:definition`, "Definition", or(value(program.definition), "definition")),
          field(`${program.id}:procedure`, "Procedure", procedureText(program)),
          field(`${program.id}:baseline`, "Baseline", baselineSentence(program)),
          ...stoFields(program.id, programGoalView(program, storedGoalOf(stoGoals, program.id))),
        ],
        values: [
          { label: "Measure", value: MEASURE_TITLES[program.measure] ?? MEASURE_TITLES["percent-opportunities"] },
          { label: "Mastery criterion", value: `${mastery.percent}%` },
        ],
        whole: null,
      });
    }
  }

  const blocks = functionBlocks(input.map);
  const intro = input.hbiIntro?.trim() || `${HBI_INTRO_DRAFT} [CHECK: confirm the intro]`;
  const blockGroups: CopyGroup[] = [];
  const strategyName = new Map(accepted.strategies.map((strategy) => [strategy.id, value(strategy.name) || strategy.id]));
  for (const block of blocks) {
    const fn = block.function;
    const preventive = accepted.strategies.filter((strategy) => strategy.kind === "antecedent" && strategy.functions.includes(fn));
    const replacements = accepted.programs.filter((program) => program.kind === "replacement" && program.function === fn);
    const positive = accepted.management.filter((entry) => entry.function === fn && entry.kind === "positive");
    const maladaptive = accepted.management.filter((entry) => entry.function === fn && entry.kind === "maladaptive");
    if (preventive.length + replacements.length + positive.length + maladaptive.length === 0) continue;
    // Entries in the order of the block's behaviors and groups; any other after them.
    const ordered = [
      ...block.units.flatMap((unit) => maladaptive.filter((entry) => entryCovers(entry, unit)).map((entry) => ({ entry, name: unit.name }))),
      ...maladaptive.filter((entry) => !block.units.some((unit) => entryCovers(entry, unit))).map((entry) => ({ entry, name: entry.behaviorIds.map((id) => block.behaviors.find((behavior) => behavior.id === id)?.name ?? id).join("; ") })),
    ];
    const management: string[] = [];
    if (positive.length > 0) management.push(`Positive:\n${positive.map((entry) => or(value(entry.text), "Positive")).join("\n")}`);
    if (ordered.length > 0) management.push(`Maladaptive:\n${ordered.map(({ entry, name }) => `${name}: ${or(value(entry.text), "management")}`).join("\n\n")}`);
    const fields = [
      field(`hbi:${fn}:behaviors`, "Behaviors", block.behaviors.map((behavior) => behavior.name).join(", ")),
      field(`hbi:${fn}:preventive`, "Preventive Strategies", or(preventive.map((strategy) => strategyName.get(strategy.id)!).join("\n"), "preventive strategies")),
      field(`hbi:${fn}:replacement`, "Replacement Skills", or(replacements.map((program) => value(program.title) || program.id).join("\n"), "replacement skills")),
      field(`hbi:${fn}:management`, "Management Strategies", or(management.join("\n\n"), "management strategies")),
    ];
    blockGroups.push({ id: `hbi:${fn}`, section: 14, label: FUNCTION_TITLES[fn], fields, values: [], whole: fields.map((item) => `${item.label}:\n${item.text}`).join("\n\n") });
  }
  if (blockGroups.length > 0) {
    groups.push({ id: "hbi-intro", section: 14, label: "Introduction", fields: [field("hbi-intro", "Introduction", intro)], values: [], whole: null });
    groups.push(...blockGroups.sort((a, b) => FUNCTION_NAMES.indexOf(a.id.slice(4) as FunctionName) - FUNCTION_NAMES.indexOf(b.id.slice(4) as FunctionName)));
  }

  const entries = byName(accepted.glossary, (entry) => strategyName.get(entry.strategyId) ?? "");
  if (entries.length > 0) {
    const glossary = entries.map((entry) => `${strategyName.get(entry.strategyId)}: ${[value(entry.definition), value(entry.implementation)].filter((part) => part !== "").join(" ") || "[MISSING: entry]"}`).join("\n\n");
    groups.push({ id: "glossary", section: 15, label: "Glossary", fields: [field("glossary", "Interventions", glossary)], values: [], whole: null });
  }

  for (const goal of accepted.caregiverGoals) {
    const baseline = caregiverBaseline(goal.baselinePercent?.value);
    const mastery = { percent: caregiverMastery(goal.masteryOverride?.value) };
    groups.push({
      id: goal.id,
      section: 16,
      label: value(goal.title) || goal.id,
      fields: [
        field(`${goal.id}:title`, "Title", or(value(goal.title), "title")),
        field(`${goal.id}:procedure`, "Procedure", or(value(goal.procedure), "procedure")),
        // Above 0: earlier training, marked; a 0 the AI gave with no evidence keeps its own [CHECK] (D5; review of item 157, M1).
        field(`${goal.id}:baseline`, "Baseline", baseline === null ? "[MISSING: baseline]" : `A baseline of ${baseline.percent}%.${baseline.check ? " [CHECK: the caregivers were trained before]" : goal.baselinePercent?.check ? " [CHECK: no earlier training was found in the sources]" : ""}`),
        ...stoFields(goal.id, caregiverGoalView(goal, storedGoalOf(stoGoals, goal.id))),
      ],
      values: [{ label: "Mastery criterion", value: `${mastery.percent}%` }],
      whole: null,
    });
  }
  return groups;
}

/** The copy's groups from the plan and the map as read (the main process and the screens alike): the behaviors' approval travels with the map. */
export function caseCopyGroups(plan: PlanView, map: Pick<CaseMapView, "parts">, hbiIntro: string | null): CopyGroup[] {
  return planCopy({ plan, map: planMapInputOf(map), hbiIntro, behaviorsApproved: map.parts.behaviors.status === "approved" });
}

/**
 * What a copy of these fields shows, before the clipboard's own changes (withoutCopyNotes): one
 * field's text, a function block's whole text when the ids are its fields, else the texts one
 * after the other. The main process copies this; the interface checks it for [MISSING] first.
 */
export function copiedFieldsText(groups: readonly CopyGroup[], ids: readonly string[]): string | null {
  const all = groups.flatMap((group) => group.fields);
  const chosen = ids.map((id) => all.find((field) => field.id === id));
  if (chosen.length === 0 || chosen.some((field) => field === undefined)) return null;
  const fields = chosen as CopyField[];
  if (fields.length === 1) return fields[0].text;
  const block = groups.find((group) => group.whole !== null && group.fields.length === fields.length && group.fields.every((field) => ids.includes(field.id)));
  return block?.whole ?? fields.map((field) => field.text).join("\n\n");
}

/**
 * The fields to copy for ABA Matrix and how many are copied as they are now (item 178): Revisión y copia's count and the
 * sidebar's, Home's and the summary's (the plan summary), from the same function so they always agree. `hbiIntro` is the
 * intro the BCBA confirmed (instructions.json), or null for our draft; `report`, the report's parts (report-copy.ts).
 */
export function copyFieldsProgress(plan: PlanView, map: Pick<CaseMapView, "parts">, hbiIntro: string | null, report: readonly CopyGroup[] = []): { copied: number; total: number } {
  // The report's parts count where they are the only way in (5's medications); 13's paragraphs are copied whole with their section too.
  const fields = [...caseCopyGroups(plan, map, hbiIntro), ...report.filter((group) => group.section === 5)].flatMap((group) => group.fields);
  return { copied: fields.filter((field) => isCopied(plan, field)).length, total: fields.length };
}

/** Whether a field is copied as it is now: its mark's fingerprint is the text's. */
export function isCopied(plan: PlanView, item: CopyField): boolean {
  return plan.copied[item.id]?.fingerprint === fingerprint(item.text);
}

/**
 * Fields the AI filled in items the BCBA accepted that the BCBA has not kept yet (item 157, D1 and D6): they are copied, since the BCBA's
 * decision stands, so the copy view counts them and warns, never blocking (review of item 157, S1).
 */
export function aiFilledCount(plan: PlanView): number {
  let count = 0;
  for (const part of ["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const) {
    for (const item of plan.parts[part].items) if (isAccepted(item)) count += item.aiFilled?.length ?? 0;
  }
  return count;
}

/** Items the BCBA has not decided yet: they are not copied, and the copy view says how many. */
export function undecidedCount(plan: PlanView): number {
  let count = 0;
  for (const part of ["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const) {
    for (const item of plan.parts[part].items) if (!isAccepted(item) && item.decision !== "rejected") count++;
  }
  return count;
}
