import { z } from "zod";
import { FUNCTION_NAMES, MAP_TEXT_LIMITS, MAX_MAP_LIST, MAX_MAP_REFS } from "../shared/case-map.ts";
import {
  CAREGIVER_GOAL_KINDS,
  MANAGEMENT_KINDS,
  MASTERY_CATEGORIES,
  MAX_BASELINE_SESSIONS,
  MAX_PARAMETERS,
  MAX_PROGRAM_STEPS,
  MAX_PROGRAM_TARGETS,
  OUTCOMES,
  PARAMETER_ROLES,
  PARAMETER_UNITS,
  PLAN_PART_LIMITS,
  PROGRAM_AREAS,
  PROGRAM_KINDS,
  PROGRAM_MEASURES,
  STRATEGY_KINDS,
  type FunctionBlock,
} from "../shared/plan.ts";
import { cutText, MIN_QUOTE_WORDS, normalizeForQuote, numbersIn, placeholderMessage, sameNumber } from "./case-map-extraction.ts";

/*
 * The AI's proposal of the plan (the Plan step, PR 2; owner's decisions D8, D10 to D15, D18):
 * the three requests that propose it, the JSON schema each answer must follow, its reading
 * with Zod, and the code checks that decide whether the one values-only repair is asked for.
 *
 * 1. plan-interventions: the strategies (with structured parameters, D13, and the map
 *    antecedents each answers), the management entries of each function block (its
 *    "Positive" paragraph and one "Maladaptive" entry per behavior or group of the block,
 *    by the block's own unit keys, D7), and a replacement stub per function (title,
 *    function, outcome).
 * 2. plan-programs: the replacement programs filling those stubs and the skills, each
 *    citing the needs it answers with quotes, its baseline evidence (each session's counts
 *    quoted) and a mastery category (the app computes the percent, D11, D12); the teaching
 *    procedures they use; the caregiver goals; and why fewer than the target, if so.
 * 3. plan-glossary: one entry per strategy, by its id (D14, D15: the name and order are the
 *    app's).
 *
 * Same rules as the case map's schemas: strict on both providers (every property required,
 * objects closed, enums for every closed list, no length limits), and no union at all, so
 * Claude's limit of 16 unions across a request's schemas is never near: an absent value is
 * "" or an empty claim, a function or outcome that does not apply is "none", and Zod turns
 * each back into null. A test counts the unions (0).
 *
 * The code never computes with the AI's numbers: the block a management entry belongs to
 * and the behaviors it covers come from the unit key (computed from the map), the baseline
 * from the quoted counts, the mastery percent from the category.
 */

export const PLAN_REQUEST_KINDS = ["plan-interventions", "plan-programs", "plan-glossary", "plan-abc"] as const;
export type PlanRequestKind = (typeof PLAN_REQUEST_KINDS)[number];

/** The names the schemas are sent under. */
export const PLAN_SCHEMA_NAMES: Record<PlanRequestKind, string> = {
  "plan-interventions": "plan_interventions",
  "plan-programs": "plan_programs",
  "plan-glossary": "plan_glossary",
  "plan-abc": "plan_abc",
};

export type PlanAnswerFormat = "json-schema" | "plain-json";

/* The JSON schemas */

type Schema = Record<string, unknown>;
const str: Schema = { type: "string" };
const bool: Schema = { type: "boolean" };
const list = (items: Schema): Schema => ({ type: "array", items });
const choice = (values: readonly string[]): Schema => ({ type: "string", enum: [...values] });
function object(properties: Record<string, Schema>): Schema {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

const NONE = "none";
const REF_KINDS = ["source", "section", "note"] as const;
const QUOTED_ORIGINS = ["extracted", "her"] as const;
/** A goal's baseline (programs.md): 0, or 10 or 20 when the sources show earlier training. */
export const GOAL_BASELINES = ["0", "10", "20"] as const;

const refSchema = object({ kind: choice(REF_KINDS), id: str, quote: str });
/** A value a source, the BCBA's section or the BCBA's notes states, with its quotes; absent when its value is "". */
const quotedSchema = object({ value: str, refs: list(refSchema), origin: choice(QUOTED_ORIGINS) });
const parameterSchema = object({ label: str, role: choice(PARAMETER_ROLES), value: str, unit: choice(PARAMETER_UNITS) });

const interventionsSchema = object({
  strategies: list(
    object({
      key: str,
      name: str,
      kind: choice(STRATEGY_KINDS),
      functions: list(choice(FUNCTION_NAMES)),
      parameters: list(parameterSchema),
      tracesTo: list(object({ behavior: str, antecedent: str })),
    }),
  ),
  management: list(object({ key: str, function: choice(FUNCTION_NAMES), kind: choice(MANAGEMENT_KINDS), unit: str, text: str, strategyKeys: list(str), safetyFirst: bool })),
  replacements: list(object({ key: str, function: choice(FUNCTION_NAMES), outcome: choice(OUTCOMES), title: str })),
});

const programsSchema = object({
  programs: list(
    object({
      key: str,
      kind: choice(PROGRAM_KINDS),
      title: str,
      function: choice([...FUNCTION_NAMES, NONE]),
      outcome: choice([...OUTCOMES, NONE]),
      area: choice(PROGRAM_AREAS),
      answers: list(quotedSchema),
      definition: str,
      procedure: list(str),
      targets: list(str),
      measure: choice(PROGRAM_MEASURES),
      parameters: list(parameterSchema),
      baseline: object({
        sessions: list(object({ date: quotedSchema, correct: quotedSchema, opportunities: quotedSchema })),
        caregiverReport: quotedSchema,
        caregiverPercent: str,
      }),
      mastery: choice(MASTERY_CATEGORIES),
    }),
  ),
  procedures: list(object({ key: str, name: str, parameters: list(parameterSchema) })),
  caregiverGoals: list(object({ key: str, kind: choice(CAREGIVER_GOAL_KINDS), title: str, procedure: str, baselinePercent: choice(GOAL_BASELINES), evidence: quotedSchema })),
  shortfall: str,
});

const glossarySchema = object({ entries: list(object({ strategy: str, definition: str, implementation: str })) });

/** The ABC examples of Assessments Conducted (T6): per behavior, what came before, what the child did and what came after, each quoted. */
const abcSchema = object({ examples: list(object({ key: str, behavior: str, antecedent: quotedSchema, response: quotedSchema, consequence: quotedSchema })), missing: list(str) });

export function planAnswerSchema(kind: PlanRequestKind): Schema {
  return kind === "plan-interventions" ? interventionsSchema : kind === "plan-programs" ? programsSchema : kind === "plan-abc" ? abcSchema : glossarySchema;
}

/* The same shapes, read with Zod. Lengths are not Zod's (one long value would cost the whole answer): a value over its field's limit is cut when it is stored, with a [CHECK]. */

const T = MAP_TEXT_LIMITS;
const Text = z.string().transform((text) => text.trim());
const KeyZ = z.string().min(1).max(40);
const RefZ = z.strictObject({ kind: z.enum(REF_KINDS), id: z.string().max(64), quote: z.string() });
const QuotedZ = z
  .strictObject({ value: z.string(), refs: z.array(RefZ).max(MAX_MAP_REFS), origin: z.enum(QUOTED_ORIGINS) })
  .nullable()
  .transform((claim) => (claim === null || claim.value.trim() === "" ? null : { ...claim, value: claim.value.trim() }));
const QuotedListZ = z
  .array(QuotedZ)
  .max(MAX_MAP_LIST)
  .transform((claims) => claims.filter((claim): claim is NonNullable<typeof claim> => claim !== null));
const ParameterZ = z.strictObject({ label: Text, role: z.enum(PARAMETER_ROLES), value: Text, unit: z.enum(PARAMETER_UNITS) });
const ParametersZ = z
  .array(ParameterZ)
  .max(MAX_PARAMETERS)
  .transform((parameters) => parameters.filter((parameter) => parameter.value !== "" || parameter.label !== ""));
const TextsZ = (max: number) =>
  z
    .array(Text)
    .max(max)
    .transform((texts) => texts.filter((text) => text !== ""));
const orNone = <const V extends readonly [string, ...string[]]>(values: V) =>
  z
    .enum([...values, NONE] as [string, ...string[]])
    .nullable()
    .transform((value) => (value === null || value === NONE ? null : (value as V[number])));

export const InterventionsAnswerSchema = z.strictObject({
  strategies: z
    .array(
      z.strictObject({
        key: KeyZ,
        name: Text,
        kind: z.enum(STRATEGY_KINDS),
        functions: z.array(z.enum(FUNCTION_NAMES)).max(5),
        parameters: ParametersZ,
        tracesTo: z
          .array(z.strictObject({ behavior: z.string().max(200), antecedent: Text }))
          .max(MAX_MAP_LIST)
          .transform((traces) => traces.filter((trace) => trace.antecedent !== "")),
      }),
    )
    .max(PLAN_PART_LIMITS.strategies),
  management: z
    .array(z.strictObject({ key: KeyZ, function: z.enum(FUNCTION_NAMES), kind: z.enum(MANAGEMENT_KINDS), unit: z.string().max(200), text: Text, strategyKeys: z.array(z.string().max(200)).max(MAX_MAP_LIST), safetyFirst: z.boolean() }))
    .max(PLAN_PART_LIMITS.interventions),
  replacements: z.array(z.strictObject({ key: KeyZ, function: z.enum(FUNCTION_NAMES), outcome: z.enum(OUTCOMES), title: Text })).max(PLAN_PART_LIMITS.programs),
});

export const ProgramsAnswerSchema = z.strictObject({
  programs: z
    .array(
      z.strictObject({
        key: KeyZ,
        kind: z.enum(PROGRAM_KINDS),
        title: Text,
        function: orNone(FUNCTION_NAMES),
        outcome: orNone(OUTCOMES),
        area: z.enum(PROGRAM_AREAS),
        answers: QuotedListZ,
        definition: Text,
        procedure: TextsZ(MAX_PROGRAM_STEPS),
        targets: TextsZ(MAX_PROGRAM_TARGETS),
        measure: z.enum(PROGRAM_MEASURES),
        parameters: ParametersZ,
        baseline: z.strictObject({
          sessions: z
            .array(z.strictObject({ date: QuotedZ, correct: QuotedZ, opportunities: QuotedZ }))
            .max(MAX_BASELINE_SESSIONS)
            .transform((sessions) => sessions.filter((session) => session.correct !== null || session.opportunities !== null)),
          caregiverReport: QuotedZ,
          caregiverPercent: Text,
        }),
        mastery: z.enum(MASTERY_CATEGORIES),
      }),
    )
    .max(PLAN_PART_LIMITS.programs),
  procedures: z.array(z.strictObject({ key: KeyZ, name: Text, parameters: ParametersZ })).max(PLAN_PART_LIMITS.strategies),
  caregiverGoals: z
    .array(z.strictObject({ key: KeyZ, kind: z.enum(CAREGIVER_GOAL_KINDS), title: Text, procedure: Text, baselinePercent: z.enum(GOAL_BASELINES), evidence: QuotedZ }))
    .max(PLAN_PART_LIMITS.caregiverGoals),
  shortfall: Text,
});

export const GlossaryAnswerSchema = z.strictObject({
  entries: z.array(z.strictObject({ strategy: z.string().max(200), definition: Text, implementation: Text })).max(PLAN_PART_LIMITS.glossary),
});

export const AbcAnswerSchema = z.strictObject({
  examples: z
    .array(z.strictObject({ key: KeyZ, behavior: z.string().max(200), antecedent: QuotedZ, response: QuotedZ, consequence: QuotedZ }))
    .max(PLAN_PART_LIMITS.abcExamples),
  /** The behaviors (by id) the sources give no example for: the app shows them, the section marks them [MISSING]. */
  missing: z.array(z.string().max(200)).max(MAX_MAP_LIST * 2),
});

export type InterventionsAnswer = z.output<typeof InterventionsAnswerSchema>;
export type ProgramsAnswer = z.output<typeof ProgramsAnswerSchema>;
export type GlossaryAnswer = z.output<typeof GlossaryAnswerSchema>;
export type AbcAnswer = z.output<typeof AbcAnswerSchema>;
export type PlanAnswer = InterventionsAnswer | ProgramsAnswer | GlossaryAnswer | AbcAnswer;
export type PlanRef = z.output<typeof RefZ>;
export type QuotedValue = NonNullable<z.output<typeof QuotedZ>>;

const ANSWER_SCHEMAS = { "plan-interventions": InterventionsAnswerSchema, "plan-programs": ProgramsAnswerSchema, "plan-glossary": GlossaryAnswerSchema, "plan-abc": AbcAnswerSchema } as const;

/** The lists of each answer, in its order: what a preview and a repair name. */
export const ANSWER_LISTS: Record<PlanRequestKind, readonly string[]> = {
  "plan-interventions": ["strategies", "management", "replacements"],
  "plan-programs": ["programs", "procedures", "caregiverGoals"],
  "plan-glossary": ["entries"],
  "plan-abc": ["examples"],
};

/** The JSON object in an answer: the whole text, a fenced block, or the text from the first { to the last }. */
export function jsonText(answer: string): string {
  const trimmed = answer.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/u.exec(trimmed);
  if (fenced) return fenced[1];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  return start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
}

/** Reads an answer: valid JSON in the request's shape and within its counts. */
export function parsePlanAnswer(kind: PlanRequestKind, text: string): { ok: true; answer: PlanAnswer; raw: Record<string, unknown> } | { ok: false; problems: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(jsonText(text));
  } catch {
    return { ok: false, problems: ["The answer is not valid JSON."] };
  }
  const parsed = ANSWER_SCHEMAS[kind].safeParse(value);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.slice(0, 20).map((issue) => (issue.path.join(".") || "(answer)") + ": " + issue.message) };
  return { ok: true, answer: parsed.data, raw: value as Record<string, unknown> };
}

/** One item of a list, read alone (an item shown as it arrives): null when it does not read. */
export function parsePlanItem(kind: PlanRequestKind, list: string, value: unknown): Record<string, unknown> | null {
  const shape = ANSWER_SCHEMAS[kind].shape as Record<string, z.ZodType>;
  const schema = shape[list];
  if (!schema || !(schema instanceof z.ZodArray)) return null;
  const parsed = (schema.element as z.ZodType).safeParse(value);
  return parsed.success ? (parsed.data as Record<string, unknown>) : null;
}

/* The code checks */

/** What the checks read: the places a quote may cite, the computed blocks, the map's behaviors, and the plan as saved. */
export interface PlanCheckContext {
  sources: ReadonlyArray<{ id: string; text: string | null }>;
  sections: ReadonlyArray<{ id: string; text: string }>;
  notes: string;
  blocks: readonly FunctionBlock[];
  /** The map's behaviors: their names and antecedents, by id (the strategies trace to them). */
  behaviors: ReadonlyMap<string, { name: string; antecedents: readonly string[] }>;
  /** Strategies a management entry may name besides the answer's own: the plan's, not rejected. */
  strategyIds: ReadonlySet<string>;
  /** The replacement stubs the programs request must fill, by id: the AI's, with no definition yet. */
  stubIds: ReadonlySet<string>;
  /** The BCBA's programs named but not developed, by id, with their kind: the programs request must develop each under its id, like a stub. */
  namedIds?: ReadonlyMap<string, string>;
  /**
   * The BCBA's items this request may finish (item 157), by the key their answer item carries (a glossary entry: its strategy's id),
   * with the fields the BCBA left empty, as the answer names them. The rules ask for those fields only, so the checks require
   * nothing else of such an item (review of item 157, S2).
   */
  fillFields?: ReadonlyMap<string, readonly string[]>;
  /** A request on one item (item 157, PR 3): the fields asked for, also when the answer's only item comes under another key (review of PR 3). */
  focusFields?: readonly string[];
  /**
   * A whole request (not a "Cambio"): the answer must be complete. What the BCBA already has needs
   * nothing new: "<function>:positive", "<function>:<unit key>" and "<function>:replacement"
   * for an entry or a replacement the BCBA accepted, edited or wrote.
   */
  complete: { covered: ReadonlySet<string> } | null;
  /** What in a text of the answer looks like a placeholder and is not one the request sent (T9, PR 4): a problem to repair. */
  placeholders?: (text: string) => readonly string[];
}

export type QuoteCheck = "found" | "not-found" | "not-checked";

export type PlanProblemCause = "quote-too-short" | "quote-not-found" | "unknown-ref" | "number-not-quoted" | "unknown-link" | "not-in-list" | "empty" | "missing" | "duplicate-key" | "placeholder" | "unreadable";

/** One item that failed, and the fields of it that failed: what the repair quotes. */
export interface FailedItem {
  list: string;
  index: number;
  key: string;
  fields: Set<string>;
}

export interface PlanCheckResult {
  problems: string[];
  /** Each ref's quote check, by the ref object itself. */
  quotes: Map<PlanRef, QuoteCheck>;
  /** Quoted values with a number in none of their found quotes. */
  numbers: Set<QuotedValue>;
  failed: FailedItem[];
  /** A problem of the whole answer (a key used twice, an item missing): the repair asks for it again in full. */
  whole: boolean;
  causes: Record<string, number>;
}

/** Whether a quote is long enough to be found in one place only: three words, one of them not a number. */
function quoteLongEnough(quote: string): boolean {
  const words = quote.trim().split(/\s+/u).filter((word) => word !== "");
  return words.length >= MIN_QUOTE_WORDS && words.some((word) => /\p{L}/u.test(word));
}

/** Text as compared: the map's quote normalization. */
const normal = (text: string) => normalizeForQuote(text);

/** Whether a text contains another, as the map compares quotes. */
export function containsQuote(place: string, quote: string): boolean {
  const wanted = normal(quote);
  return wanted !== "" && normal(place).includes(wanted);
}

export function checkPlanAnswer(kind: PlanRequestKind, answer: PlanAnswer, context: PlanCheckContext): PlanCheckResult {
  const result: PlanCheckResult = { problems: [], quotes: new Map(), numbers: new Set(), failed: [], whole: false, causes: {} };
  const byItem = new Map<string, FailedItem>();
  const fail = (list: string, index: number, key: string, field: string, cause: PlanProblemCause, message: string) => {
    result.problems.push(list + "[" + index + "]." + field + ": " + message + ' (item “ ' + key + '”)');
    result.causes[cause] = (result.causes[cause] ?? 0) + 1;
    const id = list + ":" + index;
    const item = byItem.get(id) ?? { list, index, key, fields: new Set<string>() };
    item.fields.add(field);
    byItem.set(id, item);
  };
  const placeOf = (ref: PlanRef): string | null | undefined => {
    if (ref.kind === "source") {
      const source = context.sources.find((candidate) => candidate.id === ref.id);
      return source ? source.text : undefined;
    }
    if (ref.kind === "section") return context.sections.find((section) => section.id === ref.id)?.text;
    return ref.id === "notes" && context.notes.trim() !== "" ? context.notes : undefined;
  };
  /** A quoted value: every ref names a place sent and quotes it word for word; every number is in a found quote. */
  const quoted = (value: QuotedValue | null, list: string, index: number, key: string, field: string, needsNumbers: boolean) => {
    if (!value) return;
    if (value.refs.length === 0) return fail(list, index, key, field, "quote-not-found", "a value a source states needs a quote of it.");
    const found: string[] = [];
    let pdf = false;
    for (const ref of value.refs) {
      const place = placeOf(ref);
      if (place === undefined) {
        result.quotes.set(ref, "not-found");
        fail(list, index, key, field, "unknown-ref", "the ref names " + ref.kind + ' “ ' + ref.id + '”, which was not sent.');
        continue;
      }
      if (place === null) {
        result.quotes.set(ref, "not-checked");
        pdf = true;
        continue;
      }
      if (!quoteLongEnough(ref.quote)) {
        result.quotes.set(ref, "not-found");
        fail(list, index, key, field, "quote-too-short", 'the quote “ ' + cutText(ref.quote, 60) + '” is shorter than three words.');
        continue;
      }
      if (!containsQuote(place, ref.quote)) {
        result.quotes.set(ref, "not-found");
        fail(list, index, key, field, "quote-not-found", 'the quote “ ' + cutText(ref.quote, 80) + '” is not word for word in what it cites.');
        continue;
      }
      result.quotes.set(ref, "found");
      found.push(ref.quote);
    }
    if (!needsNumbers || pdf) return;
    const quotedNumbers = found.flatMap((quote) => numbersIn(quote));
    const missing = numbersIn(value.value).filter((number) => !quotedNumbers.some((candidate) => sameNumber(number, candidate)));
    if (missing.length > 0 && found.length > 0) {
      result.numbers.add(value);
      fail(list, index, key, field, "number-not-quoted", "the number " + missing.join(", ") + " is not written in its quote.");
    }
  };
  const keysSeen = new Set<string>();
  const uniqueKey = (key: string) => {
    if (keysSeen.has(key)) {
      result.whole = true;
      result.problems.push('The key “ ' + key + '” is used twice: every key is unique within the answer.');
      result.causes["duplicate-key"] = (result.causes["duplicate-key"] ?? 0) + 1;
    }
    keysSeen.add(key);
  };
  const blockOf = (fn: string) => context.blocks.find((block) => block.function === fn);
  /** An item a complete answer must hold and this one does not: not a value, so the repair asks for the whole answer. */
  const missing = (message: string) => {
    result.whole = true;
    result.problems.push(message);
    result.causes.missing = (result.causes.missing ?? 0) + 1;
  };
  /** A field of the BCBA's item the AI was not asked for (the BCBA filled it): the app does not take it, so it is not checked. */
  const notAsked = (key: string, field: string) => {
    const asked = context.fillFields?.get(key) ?? context.focusFields;
    return asked !== undefined && !asked.includes(field);
  };
  const required = (text: string, list: string, index: number, key: string, field: string) => {
    if (text === "" && !notAsked(key, field)) fail(list, index, key, field, "empty", "this text is required.");
  };

  if (kind === "plan-interventions") {
    const found = answer as InterventionsAnswer;
    const strategyKeys = new Set(found.strategies.map((strategy) => strategy.key));
    found.strategies.forEach((strategy, index) => {
      uniqueKey(strategy.key);
      required(strategy.name, "strategies", index, strategy.key, "name");
      if (strategy.kind === "antecedent" && !strategy.functions.some((fn) => blockOf(fn)) && !notAsked(strategy.key, "functions")) fail("strategies", index, strategy.key, "functions", "not-in-list", "an antecedent strategy names at least one function block of <plan-blocks>.");
      strategy.tracesTo.forEach((trace) => {
        const behavior = context.behaviors.get(trace.behavior);
        if (!behavior) fail("strategies", index, strategy.key, "tracesTo", "unknown-link", 'tracesTo names “ ' + cutText(trace.behavior, 60) + '”, which is not a behavior id of <case-map>.');
        // An antecedent not copied word for word is a soft check: it is kept, marked for the BCBA (TRACE_CHECK), and never repaired.
      });
    });
    const units = new Set<string>();
    found.management.forEach((entry, index) => {
      uniqueKey(entry.key);
      required(entry.text, "management", index, entry.key, "text");
      const block = blockOf(entry.function);
      if (!block) return fail("management", index, entry.key, "function", "not-in-list", "the function " + entry.function + " has no block in <plan-blocks>.");
      if (entry.kind === "maladaptive") {
        if (!block.units.some((unit) => unit.key === entry.unit)) fail("management", index, entry.key, "unit", "unknown-link", 'the unit “ ' + cutText(entry.unit, 60) + '” is not a unit key of the ' + entry.function + " block.");
        else if (units.has(entry.function + ":" + entry.unit)) fail("management", index, entry.key, "unit", "unknown-link", "the unit " + entry.unit + " already has an entry in this block: one entry per behavior or group.");
        units.add(entry.function + ":" + entry.unit);
      } else if (units.has(entry.function + ":positive")) fail("management", index, entry.key, "kind", "not-in-list", "the " + entry.function + " block already has its Positive paragraph.");
      else units.add(entry.function + ":positive");
      for (const strategyKey of entry.strategyKeys) {
        if (!strategyKeys.has(strategyKey) && !context.strategyIds.has(strategyKey)) fail("management", index, entry.key, "strategyKeys", "unknown-link", 'strategyKeys names “ ' + cutText(strategyKey, 60) + '”, which is no strategy of the answer or of <plan-so-far>.');
      }
    });
    found.replacements.forEach((replacement, index) => {
      uniqueKey(replacement.key);
      required(replacement.title, "replacements", index, replacement.key, "title");
      if (!blockOf(replacement.function)) fail("replacements", index, replacement.key, "function", "not-in-list", "the function " + replacement.function + " has no block in <plan-blocks>.");
    });
    if (context.complete) {
      const covered = context.complete.covered;
      for (const block of context.blocks) {
        const fn = block.function;
        if (!covered.has(fn + ":positive") && !units.has(fn + ":positive")) missing("The " + fn + " block has no Positive paragraph: every block has one.");
        for (const unit of block.units) {
          if (!covered.has(fn + ":" + unit.key) && !units.has(fn + ":" + unit.key)) missing("The unit " + unit.key + " (" + cutText(unit.name, 60) + ") of the " + fn + " block has no Maladaptive entry: every unit has one.");
        }
        if (!covered.has(fn + ":replacement") && !found.replacements.some((replacement) => replacement.function === fn)) missing("The " + fn + " block has no replacement stub: every block has at least one.");
      }
    }
  } else if (kind === "plan-programs") {
    const found = answer as ProgramsAnswer;
    if (context.complete) {
      for (const id of context.stubIds) {
        if (!found.programs.some((program) => program.key === id && program.kind === "replacement")) missing("The replacement stub " + id + " of <plan-so-far> is not filled: return its program with " + id + " as its key.");
      }
      for (const [id, kind] of context.namedIds ?? []) {
        if (!found.programs.some((program) => program.key === id && program.kind === kind)) missing("The " + kind + " program " + id + " the BCBA named in <plan-so-far> (marked develop) is not developed: return it with " + id + " as its key, the BCBA's title word for word, its definition and its procedure.");
      }
    }
    found.programs.forEach((program, index) => {
      uniqueKey(program.key);
      required(program.title, "programs", index, program.key, "title");
      required(program.definition, "programs", index, program.key, "definition");
      if (program.procedure.length === 0 && !notAsked(program.key, "procedure")) fail("programs", index, program.key, "procedure", "empty", "a program has numbered procedure steps.");
      if (program.kind === "replacement") {
        if ((!program.function || !blockOf(program.function)) && !notAsked(program.key, "function")) fail("programs", index, program.key, "function", "not-in-list", "a replacement names the function block it serves.");
        if (!program.outcome && !notAsked(program.key, "outcome")) fail("programs", index, program.key, "outcome", "not-in-list", "a replacement says what it gets the child, from the closed list.");
      }
      program.answers.forEach((value) => quoted(value, "programs", index, program.key, "answers", false));
      program.baseline.sessions.forEach((session) => {
        quoted(session.date, "programs", index, program.key, "baseline", true);
        quoted(session.correct, "programs", index, program.key, "baseline", true);
        quoted(session.opportunities, "programs", index, program.key, "baseline", true);
      });
      quoted(program.baseline.caregiverReport, "programs", index, program.key, "baseline", false);
    });
    found.procedures.forEach((procedure, index) => {
      uniqueKey(procedure.key);
      required(procedure.name, "procedures", index, procedure.key, "name");
    });
    found.caregiverGoals.forEach((goal, index) => {
      uniqueKey(goal.key);
      required(goal.title, "caregiverGoals", index, goal.key, "title");
      required(goal.procedure, "caregiverGoals", index, goal.key, "procedure");
      if (goal.baselinePercent !== "0" && !goal.evidence && !notAsked(goal.key, "baselinePercent")) fail("caregiverGoals", index, goal.key, "evidence", "quote-not-found", "a baseline above 0% quotes what shows the earlier training.");
      quoted(goal.evidence, "caregiverGoals", index, goal.key, "evidence", false);
    });
  } else if (kind === "plan-abc") {
    const found = answer as AbcAnswer;
    found.examples.forEach((example, index) => {
      uniqueKey(example.key);
      if (!context.behaviors.has(example.behavior)) fail("examples", index, example.key, "behavior", "unknown-link", 'behavior “ ' + cutText(example.behavior, 60) + '” is not a behavior id of <case-map>.');
      // Never invented (T6): each of the three parts is taken from what the BCBA recorded, with its quote; the numbers in it too.
      for (const field of ["antecedent", "response", "consequence"] as const) {
        // A part the BCBA wrote in an example is not asked for, so neither given nor quoted (review of item 157, S2).
        if (notAsked(example.key, field)) continue;
        if (!example[field]) fail("examples", index, example.key, field, "empty", "each part of an example is taken from a source, the BCBA's section or the BCBA's notes, with its quote.");
        else quoted(example[field], "examples", index, example.key, field, true);
      }
    });
  } else {
    const found = answer as GlossaryAnswer;
    const seen = new Set<string>();
    found.entries.forEach((entry, index) => {
      if (!context.strategyIds.has(entry.strategy)) fail("entries", index, entry.strategy, "strategy", "unknown-link", 'strategy “ ' + cutText(entry.strategy, 60) + '” is not a strategy id of <plan-so-far>.');
      else if (seen.has(entry.strategy)) fail("entries", index, entry.strategy, "strategy", "unknown-link", "this strategy already has an entry: one entry per strategy.");
      seen.add(entry.strategy);
      required(entry.definition, "entries", index, entry.strategy, "definition");
      required(entry.implementation, "entries", index, entry.strategy, "implementation");
      // The "Implementation:" label is a soft check: the plan's checks show it to the BCBA (implementation-label), it is never repaired.
    });
  }
  // A placeholder the model invented or garbled (T9, PR 4): the field that holds it fails, and the repair asks for it again.
  if (context.placeholders) {
    const textsOf = (value: unknown): string[] =>
      typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(textsOf) : value !== null && typeof value === "object" ? Object.values(value).flatMap(textsOf) : [];
    const answerLists = answer as unknown as Record<string, unknown>;
    for (const list of ANSWER_LISTS[kind]) {
      const items = Array.isArray(answerLists[list]) ? (answerLists[list] as Array<Record<string, unknown>>) : [];
      items.forEach((item, index) => {
        const key = String(item.key ?? item.strategy ?? index);
        for (const [field, value] of Object.entries(item)) {
          const found = textsOf(value).flatMap((text) => context.placeholders!(text));
          if (found.length > 0) fail(list, index, key, field, "placeholder", placeholderMessage(found));
        }
      });
    }
    const shortfall = (answer as { shortfall?: unknown }).shortfall;
    const garbled = typeof shortfall === "string" ? context.placeholders(shortfall) : [];
    if (garbled.length > 0) {
      result.whole = true;
      result.problems.push("shortfall: " + placeholderMessage(garbled));
      result.causes.placeholder = (result.causes.placeholder ?? 0) + 1;
    }
  }
  result.failed = [...byItem.values()];
  return result;
}

/* The one repair: the values that failed, quoted under their item's key (D8). */

export type PlanRepairScope = "values" | "whole";

export interface PlanRepairInput {
  scope: PlanRepairScope;
  /** What the repair quotes of the previous answer: each failed item's key and failed fields. */
  previousAnswer: Record<string, unknown>;
  /** How many values it asks to fix. */
  values: number;
}

const KEY_FIELD: Record<string, string> = { entries: "strategy" };

/**
 * What a repair quotes: for each item that failed, its key (and, for an entry, its strategy)
 * and the fields that failed, as the AI wrote them. The whole answer when a problem belongs to
 * no single item.
 */
export function planRepairInput(kind: PlanRequestKind, raw: Record<string, unknown>, checks: PlanCheckResult): PlanRepairInput {
  if (checks.whole) return { scope: "whole", previousAnswer: raw, values: checks.problems.length };
  const out: Record<string, unknown> = Object.fromEntries(ANSWER_LISTS[kind].map((name) => [name, [] as unknown[]]));
  let values = 0;
  for (const item of checks.failed) {
    const source = (raw[item.list] as Array<Record<string, unknown>> | undefined)?.[item.index];
    if (!source) continue;
    const keyField = KEY_FIELD[item.list] ?? "key";
    const quoted: Record<string, unknown> = { [keyField]: source[keyField] };
    for (const field of item.fields) quoted[field] = source[field];
    (out[item.list] as unknown[]).push(quoted);
    values += item.fields.size;
  }
  return { scope: "values", previousAnswer: out, values };
}

const isEmpty = (value: unknown): boolean =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0) || (typeof value === "object" && value !== null && !Array.isArray(value) && "value" in value && (value as { value: unknown }).value === "");

/**
 * The repair's answer merged into the first answer: for each item that failed, by its key,
 * each failed field the repair gives replaces the first answer's; a field it leaves empty keeps
 * the first answer's value (flagged again by the checks). After a whole-answer repair, the
 * repair's answer is used as it is.
 */
export function mergePlanRepair(kind: PlanRequestKind, first: PlanAnswer, repaired: PlanAnswer, checks: PlanCheckResult): PlanAnswer {
  void kind;
  if (checks.whole) return repaired;
  const merged = structuredClone(first) as unknown as Record<string, Array<Record<string, unknown>>>;
  const fixes = repaired as unknown as Record<string, Array<Record<string, unknown>>>;
  for (const item of checks.failed) {
    const keyField = KEY_FIELD[item.list] ?? "key";
    const target = merged[item.list]?.[item.index];
    const fix = fixes[item.list]?.find((candidate) => candidate[keyField] === item.key);
    if (!target || !fix) continue;
    for (const field of item.fields) if (!isEmpty(fix[field])) target[field] = fix[field];
  }
  return merged as unknown as PlanAnswer;
}

/** Whether a failure says the route refused the JSON schema (then plain JSON is asked for). */
export { refusedFormat } from "./case-map-extraction.ts";

/** How many unions (anyOf, oneOf, a type array) a schema holds: Claude takes at most 16 across a request's strict schemas. */
export function countUnions(schema: unknown): number {
  if (Array.isArray(schema)) return schema.reduce((sum: number, entry) => sum + countUnions(entry), 0);
  if (typeof schema !== "object" || schema === null) return 0;
  const node = schema as Record<string, unknown>;
  const own = ("anyOf" in node ? 1 : 0) + ("oneOf" in node ? 1 : 0) + (Array.isArray(node.type) ? 1 : 0);
  return own + Object.values(node).reduce((sum: number, entry) => sum + countUnions(entry), 0);
}

export const PLAN_TEXT_LIMITS = T;
