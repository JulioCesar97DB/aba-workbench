import { z } from "zod";
import {
  GROUP_ID_PREFIX,
  MAP_ID_PREFIX,
  MAP_ITEM_ID,
  MAP_PART_LIMITS,
  MAP_PARTS,
  MAP_TEXT_LIMITS,
  MAX_MAP_GROUPS,
  MAX_MAP_LIST,
  MAX_MAP_REFS,
  MAX_MAP_VERSIONS,
  FUNCTION_NAMES,
  mapPartStatus,
  isMapPartId,
  isEmptyMapValue,
  isHerMapItem,
  MAP_FACT_FIELDS,
  mapAiFieldsOf,
  mapEmptyFieldsOf,
  trustedFill,
  mapFillListOf,
  mapCompletableFields,
  mapCorrectableFields,
  type MapFillList,
  type MapFocus,
  type CaseMapSummary,
  type CaseMapView,
  type MapCollection,
  type MapItemView,
  type MapPartId,
  type MapPartVersionInfo,
  type MapPartView,
  type MapVersionKind,
} from "../shared/case-map.ts";
import type { DefinitionReviewFinding, DefinitionReviewView } from "../shared/definition-checks.ts";
import { BLOCK_FIELD, BLOCK_PLAN_PARTS, sectionInputFingerprint, sentFingerprint, type BlockPlan, type BlockPlanPart, type PlanBlockInput, type SectionInputPart } from "../lib/plan-block.ts";
import { copyFieldsProgress, planItemNames, undecidedCount } from "../shared/plan-copy.ts";
import { reportCopyGroups } from "../shared/report-copy.ts";
import { confirmedHbiIntro } from "./hbi-intro.ts";
import type { PlanReviewFinding, PlanReviewView } from "../shared/plan-review.ts";
import {
  MAX_BASELINE_SESSIONS,
  MAX_PARAMETERS,
  MAX_PROGRAM_STEPS,
  MAX_PROGRAM_TARGETS,
  PLAN_ID_PREFIX,
  PLAN_PART_LIMITS,
  PLAN_PARTS,
  isPlanPartId,
  planMapInputOf,
  planSummary,
  strategyFingerprint,
  type PlanCopiedMark,
  type PlanPartId,
  type PlanPartView,
  type PlanSummary,
  type PlanView,
  acceptedPlan,
  isAccepted,
  emptyFieldsOf,
  emptyPlanField,
  isFillPart,
  isHerPlanItem,
  acceptedAsItWas,
  type FillPart,
} from "../shared/plan.ts";
import { weeklyHours } from "../shared/plan-compute.ts";
import { ANSWER_TARGETS, OPEN_ITEM_LIMITS, openItemDisplay, type AnswerKind } from "../shared/open-items.ts";
import { REPORT_SECTIONS } from "../shared/report-sections.ts";

/** A part of the case map or of the plan (the plan lives in the case map: D1 of the Plan step). */
export type PartId = MapPartId | PlanPartId;
const ALL_PARTS: readonly PartId[] = [...MAP_PARTS, ...PLAN_PARTS];
const PART_LIMITS: Readonly<Record<PartId, number>> = { ...MAP_PART_LIMITS, ...PLAN_PART_LIMITS };
const ID_PREFIX: Readonly<Record<PartId, string>> = { ...MAP_ID_PREFIX, ...PLAN_ID_PREFIX };
/** The parts with one item of a fixed id: the client, and the plan's inputs. */
const SINGLE_ITEM: Partial<Record<PartId, string>> = { client: "client", planInputs: "plan" };

/*
 * The case map inside a case's data file (schema version 4; src/shared/case-map.ts says
 * what it is). Pure functions on the stored data: nothing here touches the disk, so it is
 * unit-tested (tests/case-map.test.ts).
 *
 * The same rules as the rest of the file keep the BCBA's data safe:
 * - every object is read loosely: a key this version does not know is kept as it is;
 * - a kind, origin, status or tag this version does not know is kept as written;
 * - nothing is ever deleted: each part keeps every version (D1), an AI version never
 *   changes, and the BCBA's editing pass is the one version that changes while the BCBA types, as in
 *   a section. Removing an item makes a version without it; the earlier ones keep it.
 */

const TimestampSchema = z.iso.datetime();
const VersionNumberSchema = z.int().min(1).max(1_000_000);
/** A kind, origin, status, tag or function as written: a newer app's value is kept. */
const WordSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const ItemIdSchema = z.string().regex(MAP_ITEM_ID);
const SectionNumberSchema = z.int().min(1).max(22);

const RefSchema = z.looseObject({
  kind: WordSchema,
  sourceId: z.string().max(64).optional(),
  sectionId: z.string().max(64).optional(),
  version: VersionNumberSchema.optional(),
  session: z.string().max(40).optional(),
  quote: z.string().max(MAP_TEXT_LIMITS.quote).optional(),
  /** How the app checked the quote (D4): "found", "not-found", or "not-checked" for a source with no text (a PDF's text is checked since T9's PR 3). */
  checked: WordSchema.optional(),
});

/**
 * A claim as stored. Its refs: up to MAX_MAP_REFS where it came from, plus the BCBA's own ref
 * when the BCBA changed it (the earlier refs are kept after the BCBA's, never cut: review round 1, minor 4).
 */
function claimOf<T extends z.ZodType>(value: T) {
  return z.looseObject({
    value,
    // At most MAX_MAP_REFS refs where it came from, and at most one of the BCBA's (review round 2, R2-3):
    // the BCBA's edit of any claim that reads back then fits too, so it is never refused.
    refs: z
      .array(RefSchema)
      .max(MAX_MAP_REFS + 1)
      .refine((refs) => refs.filter((ref) => ref.kind !== "her").length <= MAX_MAP_REFS && refs.filter((ref) => ref.kind === "her").length <= 1),
    origin: WordSchema,
    check: z.string().max(MAP_TEXT_LIMITS.text).nullable(),
  });
}

const text = (max: number) => claimOf(z.string().max(max)).nullable().optional();
const list = (max: number = MAP_TEXT_LIMITS.text) => z.array(claimOf(z.string().max(max))).max(MAX_MAP_LIST).optional();
const T = MAP_TEXT_LIMITS;

/** A map or plan item's field names, as the AI-filled and declined lists hold them (item 157: plan items at schema 13, map items at 14). */
const FieldNamesSchema = z.array(z.string().regex(/^[a-z][A-Za-z]{0,39}$/)).max(20).optional();
/**
 * When the BCBA last changed an item by hand (D2: what the BCBA touched inside a part), and the fields the AI filled in it because the
 * BCBA left them empty, and the ones the BCBA removed (item 157, PR C).
 */
const edited = { editedAt: TimestampSchema.optional(), aiFilled: FieldNamesSchema, aiDeclined: FieldNamesSchema };

const ClientSchema = z.looseObject({
  id: z.literal("client"),
  age: text(T.name),
  diagnosis: text(T.text),
  severityLevel: text(T.name),
  evaluator: text(T.name),
  evaluationDate: text(T.short),
  medications: list(),
  school: text(T.name),
  grade: text(T.short),
  schedule: text(T.text),
  iep: text(T.text),
  otherServices: z.array(z.looseObject({ name: text(T.name), provider: text(T.name), paid: text(T.short) })).max(MAX_MAP_LIST).optional(),
  languages: list(T.name),
  ...edited,
});

const CaregiverSchema = z.looseObject({
  id: ItemIdSchema,
  role: text(T.name),
  language: text(T.name),
  availability: text(T.text),
  participation: text(T.text),
  limits: text(T.text),
  mitigation: text(T.text),
  ...edited,
});

const SettingSchema = z.looseObject({ id: ItemIdSchema, name: text(T.name), kind: text(T.short), evidence: text(T.short), by: text(T.name), dates: text(T.text), ...edited });

const DeficitSchema = z.looseObject({
  id: ItemIdSchema,
  area: text(T.name),
  scores: z
    .array(z.looseObject({ instrument: text(T.name), scale: text(T.name), score: text(T.short), percentile: text(T.short), level: text(T.name) }))
    .max(MAX_MAP_LIST)
    .optional(),
  evidence: list(),
  impact: text(T.text),
  ...edited,
});

const StrengthSchema = z.looseObject({ id: ItemIdSchema, text: text(T.text), kind: text(T.short), setting: text(T.name), ...edited });

const IdListSchema = z.array(ItemIdSchema).max(MAX_MAP_LIST);

const BehaviorSchema = z.looseObject({
  id: ItemIdSchema,
  name: text(T.name),
  topographies: list(),
  measure: text(T.short),
  definition: text(T.definition),
  onset: text(T.text),
  offset: text(T.text),
  examples: list(),
  nonExamples: list(),
  baseline: z
    .looseObject({
      observations: z.array(z.looseObject({ date: text(T.short), setting: text(T.name), length: text(T.short), minutes: text(T.short), value: text(T.short) })).max(MAX_MAP_LIST).optional(),
      other: list(),
    })
    .optional(),
  intensity: text(T.short),
  settingIds: IdListSchema.optional(),
  antecedents: list(),
  consequences: list(),
  function: z
    .looseObject({
      primary: z.array(WordSchema).max(5).optional(),
      secondary: z.array(WordSchema).max(5).optional(),
      origin: WordSchema.optional(),
      evidence: z
        .array(z.looseObject({ tool: WordSchema, respondent: z.string().max(T.name).nullable().optional(), result: text(T.text), supports: z.array(WordSchema).max(5).optional() }))
        .max(MAX_MAP_LIST)
        .optional(),
      reasoning: z.string().max(T.text).nullable().optional(),
      check: z.string().max(T.text).nullable().optional(),
    })
    .optional(),
  barriers: claimOf(z.array(WordSchema).max(20)).nullable().optional(),
  risks: list(),
  ...edited,
});

const GroupSchema = z.looseObject({
  id: ItemIdSchema,
  behaviorIds: IdListSchema,
  nature: z.string().max(T.name),
  function: WordSchema.nullable(),
  measure: WordSchema.nullable(),
  reason: z.string().max(T.text),
  origin: WordSchema,
  ...edited,
});

const RiskSchema = z.looseObject({ id: ItemIdSchema, behaviorIds: IdListSchema.optional(), what: text(T.text), evidence: list(), level: text(T.name), ...edited });
const FactSchema = z.looseObject({ id: ItemIdSchema, text: text(T.text), homeSection: SectionNumberSchema.nullable().optional(), ...edited });
const OpenItemSchema = z.looseObject({
  id: ItemIdSchema,
  kind: WordSchema,
  text: z.string().max(T.text),
  itemRef: z.looseObject({ part: z.string().max(32), itemId: ItemIdSchema, field: z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,39}$/).optional() }).nullable().optional(),
  homeSection: SectionNumberSchema.nullable().optional(),
  status: WordSchema,
  // Item 155 (2026-12-04): a short question, its choices, its group and weight, and the BCBA's answer. Optional: older items have none.
  question: z.string().max(OPEN_ITEM_LIMITS.question).optional(),
  choices: z.array(z.string().max(OPEN_ITEM_LIMITS.choice)).max(OPEN_ITEM_LIMITS.choices).optional(),
  group: WordSchema.optional(),
  weight: WordSchema.optional(),
  answer: z.looseObject({ kind: WordSchema, value: z.string().max(OPEN_ITEM_LIMITS.answer), at: TimestampSchema }).nullable().optional(),
  ...edited,
});
const ReportItemSchema = z.looseObject({
  id: ItemIdSchema,
  kind: WordSchema,
  text: z.string().max(T.text),
  sections: z.array(z.string().max(64)).max(22).optional(),
  refs: z.array(RefSchema).max(MAX_MAP_REFS).optional(),
  status: WordSchema,
  ...edited,
});

/* The plan's items (schema version 6; the Plan step's D1, D2, D13). */

/** An item's decision (D2): proposed, accepted or rejected; a word a newer app writes is kept. */
const decided = { decision: WordSchema.optional(), decidedAt: TimestampSchema.nullable().optional(), by: WordSchema.optional(), ...edited };
const ParameterSchema = z.looseObject({ label: z.string().max(T.name), role: WordSchema, value: text(T.short), unit: WordSchema });
const ParametersSchema = z.array(ParameterSchema).max(MAX_PARAMETERS).optional();

const StrategySchema = z.looseObject({
  id: ItemIdSchema,
  name: text(T.name),
  kind: WordSchema.optional(),
  functions: z.array(WordSchema).max(5).optional(),
  parameters: ParametersSchema,
  tracesTo: z.array(z.looseObject({ behaviorId: ItemIdSchema, antecedent: text(T.text) })).max(MAX_MAP_LIST).optional(),
  ...decided,
});
const ManagementSchema = z.looseObject({
  id: ItemIdSchema,
  function: WordSchema.optional(),
  kind: WordSchema.optional(),
  behaviorIds: IdListSchema.optional(),
  groupId: ItemIdSchema.nullable().optional(),
  text: text(T.definition),
  strategyIds: IdListSchema.optional(),
  safetyFirst: z.boolean().optional(),
  ...decided,
});
const ProgramSchema = z.looseObject({
  id: ItemIdSchema,
  kind: WordSchema.optional(),
  title: text(T.name),
  function: WordSchema.nullable().optional(),
  outcome: WordSchema.nullable().optional(),
  area: WordSchema.nullable().optional(),
  answers: list(),
  definition: text(T.definition),
  procedure: z.array(claimOf(z.string().max(T.text))).max(MAX_PROGRAM_STEPS).optional(),
  targets: z.array(claimOf(z.string().max(T.name))).max(MAX_PROGRAM_TARGETS).optional(),
  measure: WordSchema.optional(),
  parameters: ParametersSchema,
  baseline: z
    .looseObject({
      sessions: z.array(z.looseObject({ date: text(T.short), correct: text(T.short), opportunities: text(T.short) })).max(MAX_BASELINE_SESSIONS).optional(),
      caregiverReport: text(T.text),
      caregiverPercent: text(T.short),
      override: text(T.short),
    })
    .optional(),
  mastery: z.looseObject({ category: WordSchema.optional(), override: text(T.short) }).optional(),
  ...decided,
});
const GlossarySchema = z.looseObject({
  id: ItemIdSchema,
  strategyId: ItemIdSchema.optional(),
  definition: text(T.text),
  implementation: text(T.definition),
  writtenFrom: z.string().max(16).nullable().optional(),
  ...decided,
});
const CaregiverGoalSchema = z.looseObject({
  id: ItemIdSchema,
  kind: WordSchema.optional(),
  title: text(T.name),
  procedure: text(T.definition),
  baselinePercent: text(T.short),
  masteryOverride: text(T.short),
  ...decided,
});
/** An ABC example of a behavior for Assessments Conducted (T6, schema version 10): each part with where it was taken from. */
const AbcExampleSchema = z.looseObject({ id: ItemIdSchema, behaviorId: ItemIdSchema.optional(), antecedent: text(T.text), response: text(T.text), consequence: text(T.text), ...decided });
/** A behavior's weekly baseline and STO#1 as the BCBA accepted or typed them (T7, schema version 11). */
const BehaviorGoalSchema = z.looseObject({
  id: ItemIdSchema,
  behaviorId: ItemIdSchema.optional(),
  weekly: text(T.short),
  point1: text(T.short),
  point2: text(T.short),
  point3: text(T.short),
  sto1: text(T.short),
  period: text(T.short),
  ...decided,
});
/** A program's or a caregiver goal's STO#1 and period as the BCBA accepted or typed them (item 178, schema version 15). */
const ProgramGoalSchema = z.looseObject({ id: ItemIdSchema, itemId: ItemIdSchema.optional(), sto1: text(T.short), period: text(T.short), ...decided });
const PlanInputsSchema = z.looseObject({ id: z.literal("plan"), weeklyHours: text(T.short), targetOverride: text(T.short), stoStep: text(T.short), ...decided });

const ITEM_SCHEMAS: Record<PartId, z.ZodType> = {
  strategies: StrategySchema,
  interventions: ManagementSchema,
  programs: ProgramSchema,
  glossary: GlossarySchema,
  caregiverGoals: CaregiverGoalSchema,
  abcExamples: AbcExampleSchema,
  behaviorGoals: BehaviorGoalSchema,
  programGoals: ProgramGoalSchema,
  planInputs: PlanInputsSchema,
  client: ClientSchema,
  caregivers: CaregiverSchema,
  settings: SettingSchema,
  deficits: DeficitSchema,
  strengths: StrengthSchema,
  behaviors: BehaviorSchema,
  risks: RiskSchema,
  facts: FactSchema,
  openItems: OpenItemSchema,
  report: ReportItemSchema,
};

const uniqueIds = (items: ReadonlyArray<{ id: string }>) => new Set(items.map((item) => item.id)).size === items.length;

/** A version's content as any part keeps it; each known part's items are checked with that part's schema (CaseMapSchema). */
const ContentSchema = z.looseObject({
  items: z.array(z.looseObject({ id: ItemIdSchema })).refine(uniqueIds),
  groups: z.array(z.looseObject({ id: ItemIdSchema })).refine(uniqueIds).optional(),
});

/** The schema of one known part's content: its items and limits (D6). */
export function contentSchemaFor(part: PartId) {
  return z.looseObject({
    items: z.array(ITEM_SCHEMAS[part]).max(PART_LIMITS[part]),
    ...(part === "behaviors" ? { groups: z.array(GroupSchema).max(MAX_MAP_GROUPS).optional() } : {}),
  });
}

/** Each known part's content schema, built once (a read checks every version of every part). */
const CONTENT_SCHEMAS = Object.fromEntries(ALL_PARTS.map((part) => [part, contentSchemaFor(part)])) as Record<PartId, ReturnType<typeof contentSchemaFor>>;

const PartVersionSchema = z.looseObject({
  number: VersionNumberSchema,
  /** "ai", "edited", "update"; a kind a newer app writes is kept as it is. */
  kind: WordSchema,
  createdAt: TimestampSchema,
  /** The BCBA's editing pass changes while the BCBA types. */
  updatedAt: TimestampSchema.optional(),
  basedOn: VersionNumberSchema.optional(),
  /** The AI request that made it (caseMap.extractions). */
  extraction: z.string().max(64).optional(),
  /** The BCBA approved it at some time: it is never changed in place again, so what the BCBA approved stays recorded (review round 2, R2-1). */
  approvedOnce: z.literal(true).optional(),
  content: ContentSchema,
});

const PartSchema = z.looseObject({
  currentVersion: VersionNumberSchema.nullable(),
  approvedVersion: VersionNumberSchema.nullable(),
  approvedAt: TimestampSchema.optional(),
  outOfDate: z.looseObject({ since: TimestampSchema, reasons: z.array(z.string().max(500)).max(50) }).optional(),
  versions: z
    .array(PartVersionSchema)
    .max(MAX_MAP_VERSIONS)
    .refine((versions) => new Set(versions.map((version) => version.number)).size === versions.length),
});

/** The case map as aba-case.json keeps it. A part id this version does not know (a newer app's) is kept as it is. */
export const CaseMapSchema = z
  .looseObject({
    parts: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/), PartSchema),
    /** The AI requests that made versions (from the extraction pull request on), each as a generation record. */
    extractions: z.array(z.looseObject({ id: z.string().max(64), kind: WordSchema })).max(MAX_MAP_VERSIONS).optional(),
    /** The plan's fields copied for ABA Matrix (the Plan step's D23), by field id. */
    planCopied: z
      .record(
        z.string().regex(/^[a-z][a-z0-9:-]{0,79}$/),
        z.looseObject({ copiedAt: TimestampSchema, fingerprint: z.string().max(16), versions: z.record(z.string().max(32), VersionNumberSchema.nullable()) }),
      )
      .refine((marks) => Object.keys(marks).length <= 2_000)
      .optional(),
  })
  .superRefine((map, ctx) => {
    for (const part of ALL_PARTS) {
      for (const version of map.parts[part]?.versions ?? []) {
        if (!CONTENT_SCHEMAS[part].safeParse(version.content).success) ctx.addIssue({ code: "custom", message: `part ${part}, version ${version.number}` });
      }
    }
  });

export type StoredCaseMap = z.infer<typeof CaseMapSchema>;
export type StoredMapPart = z.infer<typeof PartSchema>;
export type StoredMapVersion = z.infer<typeof PartVersionSchema>;
type Content = StoredMapVersion["content"];
type StoredItem = Content["items"][number];

/* Reading */

/** Anything with a case map: the case's data (CaseData), kept generic so this file does not import case-file.ts. */
export interface WithCaseMap {
  caseMap?: StoredCaseMap;
  updatedAt: string;
}

function emptyPart(): StoredMapPart {
  return { currentVersion: null, approvedVersion: null, versions: [] };
}

export function storedPart(data: WithCaseMap, part: PartId): StoredMapPart {
  return data.caseMap?.parts[part] ?? emptyPart();
}

function findVersion(part: StoredMapPart, number: number | null): StoredMapVersion | undefined {
  return number === null ? undefined : part.versions.find((version) => version.number === number);
}

/** The version shown: the current one, or the newest when the pointer names none. */
export function currentPartVersion(part: StoredMapPart): StoredMapVersion | undefined {
  return findVersion(part, part.currentVersion) ?? part.versions.at(-1);
}

function versionKind(kind: string): MapVersionKind {
  return kind === "ai" || kind === "update" ? kind : "edited";
}

/* Defaults: what an item's missing fields read as. A stored item is never filled in on disk; the view does it. */

/** A plan item's decision fields when it has none written: a proposal, the AI's (D2). */
const UNDECIDED = { decision: "proposed", decidedAt: null, by: "ai" };

function blankItem(part: PartId, id: string): Record<string, unknown> {
  switch (part) {
    case "strategies":
      return { id, name: null, kind: "antecedent", functions: [], parameters: [], tracesTo: [], ...UNDECIDED };
    case "interventions":
      return { id, function: "", kind: "maladaptive", behaviorIds: [], groupId: null, text: null, strategyIds: [], safetyFirst: false, ...UNDECIDED };
    case "programs":
      return {
        id,
        kind: "skill",
        title: null,
        function: null,
        outcome: null,
        area: null,
        answers: [],
        definition: null,
        procedure: [],
        targets: [],
        measure: "percent-opportunities",
        parameters: [],
        baseline: { sessions: [], caregiverReport: null, caregiverPercent: null, override: null },
        mastery: { category: "general", override: null },
        ...UNDECIDED,
      };
    case "glossary":
      return { id, strategyId: "", definition: null, implementation: null, writtenFrom: null, ...UNDECIDED };
    case "caregiverGoals":
      return { id, kind: "extra", title: null, procedure: null, baselinePercent: null, masteryOverride: null, ...UNDECIDED };
    case "abcExamples":
      return { id, behaviorId: "", antecedent: null, response: null, consequence: null, ...UNDECIDED };
    case "planInputs":
      return { id, weeklyHours: null, targetOverride: null, stoStep: null, ...UNDECIDED };
    case "behaviorGoals":
      return { id, behaviorId: "", weekly: null, point1: null, point2: null, point3: null, sto1: null, period: null, ...UNDECIDED };
    case "programGoals":
      return { id, itemId: "", sto1: null, period: null, ...UNDECIDED };
    case "client":
      return { id, age: null, diagnosis: null, severityLevel: null, evaluator: null, evaluationDate: null, medications: [], school: null, grade: null, schedule: null, iep: null, otherServices: [], languages: [] };
    case "caregivers":
      return { id, role: null, language: null, availability: null, participation: null, limits: null, mitigation: null };
    case "settings":
      return { id, name: null, kind: null, evidence: null, by: null, dates: null };
    case "deficits":
      return { id, area: null, scores: [], evidence: [], impact: null };
    case "strengths":
      return { id, text: null, kind: null, setting: null };
    case "behaviors":
      return {
        id,
        name: null,
        topographies: [],
        measure: null,
        definition: null,
        onset: null,
        offset: null,
        examples: [],
        nonExamples: [],
        baseline: { observations: [], other: [] },
        intensity: null,
        settingIds: [],
        antecedents: [],
        consequences: [],
        function: { primary: [], secondary: [], origin: "hypothesis", evidence: [], reasoning: null, check: null },
        barriers: null,
        risks: [],
      };
    case "risks":
      return { id, behaviorIds: [], what: null, evidence: [], level: null };
    case "facts":
      return { id, text: null, homeSection: null };
    case "openItems":
      return { id, kind: "check", text: "", itemRef: null, homeSection: null, status: "open" };
    case "report":
      return { id, kind: "thread-gap", text: "", sections: [], refs: [], status: "open" };
  }
}

function blankGroup(id: string): Record<string, unknown> {
  return { id, behaviorIds: [], nature: "", function: null, measure: null, reason: "", origin: "her" };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Missing fields filled in from the blank item, deeply, so the interface always gets every field. */
function withDefaults(blank: unknown, stored: unknown): unknown {
  if (isPlainObject(blank) && isPlainObject(stored)) {
    const out: Record<string, unknown> = { ...stored };
    for (const [key, value] of Object.entries(blank)) out[key] = key in stored && stored[key] !== undefined ? withDefaults(value, stored[key]) : value;
    return out;
  }
  return stored === undefined ? blank : stored;
}

function itemView(part: PartId, item: StoredItem): MapItemView {
  const filled = withDefaults(blankItem(part, item.id), item) as Record<string, unknown>;
  return { ...filled, editedAt: typeof item.editedAt === "string" ? item.editedAt : null } as unknown as MapItemView;
}

function groupView(group: StoredItem) {
  const filled = withDefaults(blankGroup(group.id), group) as Record<string, unknown>;
  return { ...filled, editedAt: typeof group.editedAt === "string" ? group.editedAt : null } as MapPartView["groups"][number];
}

/**
 * Whether the client's details were hidden before the request that made a version (T9, PR 5: each version shows its flag), from
 * its request's record; null for a version the BCBA made, or one whose record is gone.
 */
function versionPrivacy(data: WithCaseMap): (version: { extraction?: string }) => boolean | null {
  const flags = new Map((data.caseMap?.extractions ?? []).map((record) => [record.id, (record as { generation?: { deidentified?: unknown } }).generation?.deidentified]));
  return (version) => {
    const flag = version.extraction ? flags.get(version.extraction) : undefined;
    return typeof flag === "boolean" ? flag : null;
  };
}

export function mapPartView(data: WithCaseMap, part: MapPartId): MapPartView {
  const stored = storedPart(data, part);
  const current = currentPartVersion(stored);
  const deidentified = versionPrivacy(data);
  const versions: MapPartVersionInfo[] = stored.versions.map((version) => ({
    number: version.number,
    kind: versionKind(version.kind),
    createdAt: version.createdAt,
    updatedAt: version.updatedAt ?? null,
    basedOn: version.basedOn ?? null,
    deidentified: deidentified(version),
    itemCount: version.content.items.length,
    groupCount: version.content.groups?.length ?? 0,
  }));
  return {
    id: part,
    status: mapPartStatus(stored.versions, current?.number ?? null, findVersion(stored, stored.approvedVersion)?.number ?? null),
    currentVersion: current?.number ?? null,
    approvedVersion: findVersion(stored, stored.approvedVersion)?.number ?? null,
    approvedAt: stored.approvedAt ?? null,
    outOfDate: stored.outOfDate ? { since: stored.outOfDate.since, reasons: [...stored.outOfDate.reasons] } : null,
    versions,
    items: (current?.content.items ?? []).map((item) => itemView(part, item)),
    groups: part === "behaviors" ? (current?.content.groups ?? []).map(groupView) : [],
  };
}

export function caseMapView(data: WithCaseMap): CaseMapView {
  return { parts: Object.fromEntries(MAP_PARTS.map((part) => [part, mapPartView(data, part)])) as Record<MapPartId, MapPartView>, definitionReview: definitionReviewView(data), revision: data.updatedAt };
}

export function caseMapSummary(data: WithCaseMap): CaseMapSummary {
  let approved = 0;
  let withContent = 0;
  for (const part of MAP_PARTS) {
    const view = mapPartView(data, part);
    // Only parts with something in them count, approved or not, as the case summary and Home
    // count them (UX-5): a part approved while empty never makes "approved" exceed the parts.
    if (view.items.length === 0 && view.groups.length === 0) continue;
    withContent++;
    if (view.status === "approved") approved++;
  }
  return { approved, withContent };
}

/* Changes */

/** Why a change cannot be made, before anything is saved (refused as "Refused: ..."). */
export class MapInputError extends Error {}

function refuse(message: string): never {
  throw new MapInputError(`Refused: ${message}`);
}

function withPart<D extends WithCaseMap>(data: D, part: PartId, stored: StoredMapPart): D {
  const map: StoredCaseMap = data.caseMap ?? { parts: {} };
  return { ...data, caseMap: { ...map, parts: { ...map.parts, [part]: stored } } };
}

function nextNumber(part: StoredMapPart): number {
  return part.versions.reduce((max, version) => Math.max(max, version.number), 0) + 1;
}

function withoutApproval(part: StoredMapPart): StoredMapPart {
  const { approvedAt: _was, ...rest } = part;
  void _was;
  return { ...rest, approvedVersion: null };
}

/**
 * Writes the content of a part as the BCBA changed it (D1): into the BCBA's editing pass while it is
 * still the newest version, the BCBA's, not approved, and the one shown; otherwise into a new
 * "edited" version based on the one shown. A version the BCBA ever approved is never changed in
 * place, even after the BCBA took the approval back. A new version takes the approval away (the BCBA
 * approves again), as for a section.
 */
function writeContent<D extends WithCaseMap>(data: D, part: PartId, content: Content, editing: number | null, now: string): { data: D; version: number } {
  const stored = storedPart(data, part);
  const newest = stored.versions.at(-1);
  const checked = CONTENT_SCHEMAS[part].safeParse(content);
  if (!checked.success) refuse("the change does not fit the case map's limits.");
  if (
    editing !== null &&
    newest &&
    newest.number === editing &&
    newest.kind === "edited" &&
    stored.approvedVersion !== newest.number &&
    newest.approvedOnce !== true &&
    currentPartVersion(stored)?.number === newest.number
  ) {
    const versions = [...stored.versions.slice(0, -1), { ...newest, content, updatedAt: now }];
    return { data: withPart(data, part, { ...stored, versions }), version: newest.number };
  }
  if (stored.versions.length >= MAX_MAP_VERSIONS) refuse("this part has too many versions.");
  const current = currentPartVersion(stored);
  const number = nextNumber(stored);
  const version: StoredMapVersion = { number, kind: "edited", createdAt: now, updatedAt: now, ...(current ? { basedOn: current.number } : {}), content };
  return { data: withPart(data, part, withoutApproval({ ...stored, versions: [...stored.versions, version], currentVersion: number })), version: number };
}

function currentContent(stored: StoredMapPart): Content {
  const current = currentPartVersion(stored);
  return current ? { ...current.content, items: [...current.content.items], ...(current.content.groups ? { groups: [...current.content.groups] } : {}) } : { items: [] };
}

/** A new id for an item of a part (or a group): one more than any id with that prefix in any version, so an id is never reused. */
function newId(stored: StoredMapPart, part: PartId, collection: MapCollection): string {
  const single = SINGLE_ITEM[part];
  if (single) return single;
  const prefix = collection === "groups" ? GROUP_ID_PREFIX : ID_PREFIX[part];
  let max = 0;
  for (const version of stored.versions) {
    for (const item of [...version.content.items, ...(version.content.groups ?? [])]) {
      const match = new RegExp(`^${prefix}-(\\d+)$`).exec(item.id);
      if (match) max = Math.max(max, Number(match[1]));
    }
  }
  return `${prefix}-${max + 1}`;
}

/* Provenance: what the BCBA changed becomes the BCBA's (D3); what the BCBA left as it was keeps where it came from. */

function isClaimInput(value: unknown): value is { value: unknown; check?: unknown } {
  return isPlainObject(value) && "value" in value && Object.keys(value).every((key) => key === "value" || key === "check");
}

function isClaim(value: unknown): value is { value: unknown; refs: unknown[]; origin: string; check: string | null } {
  return isPlainObject(value) && "value" in value && Array.isArray(value.refs) && typeof value.origin === "string";
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const HER_REF = { kind: "her" } as const;

function mergeClaim(input: { value: unknown; check?: unknown }, stored: unknown): unknown {
  const check = typeof input.check === "string" && input.check.trim() !== "" ? input.check : null;
  if (isClaim(stored) && same(stored.value, input.value)) return { ...stored, check };
  const earlier = isClaim(stored) ? stored.refs.filter((ref) => !(isPlainObject(ref) && ref.kind === "her")) : [];
  // The BCBA's ref first, every earlier one after it: a claim's refs are at most MAX_MAP_REFS plus the BCBA's, so nothing is cut.
  return { value: input.value, refs: [HER_REF, ...earlier], origin: "her", check };
}

/** Keys the interface never sends: the main process keeps them. */
const KEPT_KEYS = new Set(["origin", "refs", "editedAt"]);

/** A line the BCBA added and left empty: not stored (review round 1, minor 5). */
function isEmptyLine(claim: unknown): boolean {
  if (!isClaimInput(claim)) return false;
  const check = typeof claim.check === "string" ? claim.check.trim() : "";
  return typeof claim.value === "string" && claim.value.trim() === "" && check === "";
}

/**
 * The BCBA's input merged into the stored item. A claim whose value the BCBA kept keeps its refs and
 * origin; a changed or new one is hers. A list of claims is matched by value first, so a
 * line the BCBA did not touch keeps where it came from; when no line was added or removed, a
 * line the BCBA edited is then paired with the unmatched stored line at the same place, so its
 * earlier refs follow it after hers (review round 1, S4; round 2, R2-2). Empty lines are dropped. An object with an origin of its own (a
 * function, a group) becomes the BCBA's when anything in it changed. Keys the interface does
 * not send (a newer app's) are kept.
 */
export function mergeInput(input: unknown, stored: unknown): unknown {
  if (isClaimInput(input)) return mergeClaim(input, stored);
  if (input === null) return null;
  if (Array.isArray(input)) {
    const storedList = Array.isArray(stored) ? [...stored] : [];
    if (input.every(isClaimInput)) {
      const lines = input.filter((claim) => !isEmptyLine(claim)) as Array<{ value: unknown; check?: unknown }>;
      const used = new Set<number>();
      // First the lines the BCBA kept, by value.
      const matches = lines.map((claim) => {
        const at = storedList.findIndex((candidate, position) => !used.has(position) && isClaim(candidate) && same(candidate.value, claim.value));
        if (at !== -1) used.add(at);
        return at;
      });
      // Then, when no line was added or removed, each edited line takes the unmatched stored
      // line at its own place; otherwise places do not line up and an edited line is the BCBA's
      // alone (review round 2, R2-2).
      const samePlaces = lines.length === storedList.length;
      return lines.map((claim, index) => {
        let at = matches[index];
        if (samePlaces && at === -1 && !used.has(index) && isClaim(storedList[index])) {
          at = index;
          used.add(index);
        }
        return mergeClaim(claim, at === -1 ? undefined : storedList[at]);
      });
    }
    return input.map((entry, index) => mergeInput(entry, storedList[index]));
  }
  if (isPlainObject(input)) {
    const base = isPlainObject(stored) ? stored : {};
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(input)) {
      if (KEPT_KEYS.has(key)) continue;
      out[key] = mergeInput(value, base[key]);
    }
    if ("origin" in base) {
      const { origin: _o, editedAt: _e, ...before } = base;
      const { origin: _o2, editedAt: _e2, ...after } = out;
      void _o;
      void _e;
      void _o2;
      void _e2;
      if (!same(before, after) || !("origin" in base)) out.origin = "her";
    }
    return out;
  }
  return input;
}

/* What the interface may send for each part: values and [CHECK] texts only (strict: nothing else gets in). */

const ClaimInputSchema = (max: number) => z.strictObject({ value: z.string().max(max), check: z.string().max(T.text).nullable() });
const textIn = (max: number) => ClaimInputSchema(max).nullable();
const listIn = (max: number = T.text) => z.array(ClaimInputSchema(max)).max(MAX_MAP_LIST);
const TagListInput = z.strictObject({ value: z.array(WordSchema).max(20), check: z.string().max(T.text).nullable() }).nullable();

const ParameterInputSchema = z.strictObject({ label: z.string().max(T.name), role: WordSchema, value: textIn(T.short), unit: WordSchema });
const ParametersInput = z.array(ParameterInputSchema).max(MAX_PARAMETERS);

const ITEM_INPUTS: Record<PartId, z.ZodType> = {
  strategies: z.strictObject({
    name: textIn(T.name),
    kind: WordSchema,
    functions: z.array(WordSchema).max(5),
    parameters: ParametersInput,
    tracesTo: z.array(z.strictObject({ behaviorId: ItemIdSchema, antecedent: textIn(T.text) })).max(MAX_MAP_LIST),
  }),
  interventions: z.strictObject({
    function: WordSchema,
    kind: WordSchema,
    behaviorIds: IdListSchema,
    groupId: ItemIdSchema.nullable(),
    text: textIn(T.definition),
    strategyIds: IdListSchema,
    safetyFirst: z.boolean(),
  }),
  programs: z.strictObject({
    kind: WordSchema,
    title: textIn(T.name),
    function: WordSchema.nullable(),
    outcome: WordSchema.nullable(),
    area: WordSchema.nullable(),
    answers: listIn(),
    definition: textIn(T.definition),
    procedure: z.array(ClaimInputSchema(T.text)).max(MAX_PROGRAM_STEPS),
    targets: z.array(ClaimInputSchema(T.name)).max(MAX_PROGRAM_TARGETS),
    measure: WordSchema,
    parameters: ParametersInput,
    baseline: z.strictObject({
      sessions: z.array(z.strictObject({ date: textIn(T.short), correct: textIn(T.short), opportunities: textIn(T.short) })).max(MAX_BASELINE_SESSIONS),
      caregiverReport: textIn(T.text),
      caregiverPercent: textIn(T.short),
      override: textIn(T.short),
    }),
    mastery: z.strictObject({ category: WordSchema, override: textIn(T.short) }),
  }),
  glossary: z.strictObject({ strategyId: ItemIdSchema, definition: textIn(T.text), implementation: textIn(T.definition) }),
  caregiverGoals: z.strictObject({ kind: WordSchema, title: textIn(T.name), procedure: textIn(T.definition), baselinePercent: textIn(T.short), masteryOverride: textIn(T.short) }),
  abcExamples: z.strictObject({ behaviorId: ItemIdSchema, antecedent: textIn(T.text), response: textIn(T.text), consequence: textIn(T.text) }),
  behaviorGoals: z.strictObject({ behaviorId: ItemIdSchema, weekly: textIn(T.short), point1: textIn(T.short), point2: textIn(T.short), point3: textIn(T.short), sto1: textIn(T.short), period: textIn(T.short) }),
  programGoals: z.strictObject({ itemId: ItemIdSchema, sto1: textIn(T.short), period: textIn(T.short) }),
  planInputs: z.strictObject({ weeklyHours: textIn(T.short), targetOverride: textIn(T.short), stoStep: textIn(T.short).optional() }),
  client: z.strictObject({
    age: textIn(T.name),
    diagnosis: textIn(T.text),
    severityLevel: textIn(T.name),
    evaluator: textIn(T.name),
    evaluationDate: textIn(T.short),
    medications: listIn(),
    school: textIn(T.name),
    grade: textIn(T.short),
    schedule: textIn(T.text),
    iep: textIn(T.text),
    otherServices: z.array(z.strictObject({ name: textIn(T.name), provider: textIn(T.name), paid: textIn(T.short) })).max(MAX_MAP_LIST),
    languages: listIn(T.name),
  }),
  caregivers: z.strictObject({ role: textIn(T.name), language: textIn(T.name), availability: textIn(T.text), participation: textIn(T.text), limits: textIn(T.text), mitigation: textIn(T.text) }),
  settings: z.strictObject({ name: textIn(T.name), kind: textIn(T.short), evidence: textIn(T.short), by: textIn(T.name), dates: textIn(T.text) }),
  deficits: z.strictObject({
    area: textIn(T.name),
    scores: z.array(z.strictObject({ instrument: textIn(T.name), scale: textIn(T.name), score: textIn(T.short), percentile: textIn(T.short), level: textIn(T.name) })).max(MAX_MAP_LIST),
    evidence: listIn(),
    impact: textIn(T.text),
  }),
  strengths: z.strictObject({ text: textIn(T.text), kind: textIn(T.short), setting: textIn(T.name) }),
  behaviors: z.strictObject({
    name: textIn(T.name),
    topographies: listIn(),
    measure: textIn(T.short),
    definition: textIn(T.definition),
    onset: textIn(T.text),
    offset: textIn(T.text),
    examples: listIn(),
    nonExamples: listIn(),
    baseline: z.strictObject({
      observations: z.array(z.strictObject({ date: textIn(T.short), setting: textIn(T.name), length: textIn(T.short).optional(), minutes: textIn(T.short), value: textIn(T.short) })).max(MAX_MAP_LIST),
      other: listIn(),
    }),
    intensity: textIn(T.short),
    settingIds: IdListSchema,
    antecedents: listIn(),
    consequences: listIn(),
    function: z.strictObject({
      primary: z.array(WordSchema).max(5),
      secondary: z.array(WordSchema).max(5),
      evidence: z
        .array(z.strictObject({ tool: WordSchema, respondent: z.string().max(T.name).nullable(), result: textIn(T.text), supports: z.array(WordSchema).max(5) }))
        .max(MAX_MAP_LIST),
      reasoning: z.string().max(T.text).nullable(),
      check: z.string().max(T.text).nullable(),
    }),
    barriers: TagListInput,
    risks: listIn(),
  }),
  risks: z.strictObject({ behaviorIds: IdListSchema, what: textIn(T.text), evidence: listIn(), level: textIn(T.name) }),
  facts: z.strictObject({ text: textIn(T.text), homeSection: SectionNumberSchema.nullable() }),
  openItems: z.strictObject({
    kind: WordSchema,
    question: z.string().max(OPEN_ITEM_LIMITS.question),
    text: z.string().max(T.text),
    itemRef: z.strictObject({ part: z.string().max(32), itemId: ItemIdSchema }).nullable(),
    homeSection: SectionNumberSchema.nullable(),
    status: WordSchema,
  }),
  // The report on the BCBA's sections is the AI's to write (Read what I have); the BCBA only marks each item.
  report: z.strictObject({ status: WordSchema }),
};

const GroupInputSchema = z.strictObject({
  behaviorIds: IdListSchema,
  nature: z.string().max(T.name),
  function: WordSchema.nullable(),
  measure: WordSchema.nullable(),
  reason: z.string().max(T.text),
});

/** Checks what the interface sent for an item (any field may be left out: it keeps its value). */
export function parseItemInput(part: PartId, collection: MapCollection, input: unknown): Record<string, unknown> {
  if (collection === "groups" && part !== "behaviors") refuse("only the behaviors part has groups.");
  const schema = collection === "groups" ? GroupInputSchema : ITEM_INPUTS[part];
  const parsed = (schema as z.ZodObject).partial().safeParse(input);
  if (!parsed.success) refuse("the item is not one this part holds, or is too long.");
  return parsed.data as Record<string, unknown>;
}

function itemsOf(content: Content, collection: MapCollection): StoredItem[] {
  return collection === "groups" ? [...(content.groups ?? [])] : [...content.items];
}

function withItems(content: Content, collection: MapCollection, items: StoredItem[]): Content {
  return collection === "groups" ? { ...content, groups: items } : { ...content, items };
}

/**
 * A behavior belongs to one group at most (the BCBA's rule groups same-nature behaviors with one
 * function). The groups are put in order after a change, never refused (review round 1,
 * S1: a refused save would lose what the BCBA typed): a behavior the group the BCBA changed now
 * names leaves any other group (which is marked changed by her); an id the version has no
 * behavior for, or one named twice, is dropped.
 */
function settleGroups(content: Content, changedGroup: string | null, now: string): Content {
  const behaviors = new Set(content.items.map((item) => item.id));
  const groups = content.groups ?? [];
  const idsOf = (group: StoredItem) => ((group.behaviorIds as string[] | undefined) ?? []).filter((id, at, all) => behaviors.has(id) && all.indexOf(id) === at);
  const claimed = new Set(changedGroup === null ? [] : idsOf(groups.find((group) => group.id === changedGroup) ?? { id: "" }));
  const seen = new Set<string>();
  const settled = groups.map((group) => {
    const before = (group.behaviorIds as string[] | undefined) ?? [];
    const ids = idsOf(group).filter((id) => (group.id === changedGroup || !claimed.has(id)) && !seen.has(id));
    for (const id of ids) seen.add(id);
    if (same(ids, before)) return group;
    return { ...group, behaviorIds: ids, ...(group.id === changedGroup ? {} : { editedAt: now }) };
  });
  return { ...content, groups: settled };
}

/** The newest version of a part that holds an item (or group), and that item: a kept edit of an item the version shown no longer has. */
function latestStoredItem(stored: StoredMapPart, collection: MapCollection, itemId: string): StoredItem | undefined {
  for (const version of [...stored.versions].sort((a, b) => b.number - a.number)) {
    const found = itemsOf(version.content, collection).find((item) => item.id === itemId);
    if (found) return found;
  }
  return undefined;
}

/** The BCBA's change to an item (or a group) of a part, as the BCBA types: the item as saved, in the BCBA's editing pass. Null when nothing changed. */
export function saveMapItem<D extends WithCaseMap>(
  data: D,
  part: PartId,
  collection: MapCollection,
  itemId: string,
  rawInput: unknown,
  editing: number | null,
  now: string,
): { data: D; version: number } | "item-not-found" | null {
  const input = parseItemInput(part, collection, rawInput);
  const stored = storedPart(data, part);
  const content = currentContent(stored);
  const items = collection === "items" ? withRoomForProgramGoals(data, part, itemsOf(content, collection)) : itemsOf(content, collection);
  let index = items.findIndex((item) => item.id === itemId);
  if (index === -1) {
    // An edit of an item the version shown does not hold (the BCBA showed an older version, or
    // "Try again" of an edit kept from before): the item comes back with it, from the newest
    // version that had it, so what the BCBA typed is never lost (review round 1, minor 2).
    const earlier = latestStoredItem(stored, collection, itemId);
    if (!earlier) return "item-not-found";
    const limit = collection === "groups" ? MAX_MAP_GROUPS : PART_LIMITS[part];
    if (items.length >= limit) refuse("this part is full.");
    items.push(earlier);
    index = items.length - 1;
  }
  const before = items[index];
  const merged = mergeInput(input, before) as StoredItem;
  if (same(merged, before) && items.length === itemsOf(content, collection).length) return null;
  items[index] = planEdited(data, part, withoutEditedAiFields(part, { ...merged, id: before.id, editedAt: now } as StoredItem, before), now);
  let next = withItems(content, collection, items);
  if (part === "behaviors") next = settleGroups(next, collection === "groups" ? before.id : null, now);
  return writeContent(data, part, next, editing, now);
}

/** An open item as stored: in the version shown, or else the newest version that had it. */
export function storedOpenItem(data: WithCaseMap, itemId: string): StoredItem | undefined {
  const stored = storedPart(data, "openItems");
  return currentContent(stored).items.find((item) => item.id === itemId) ?? latestStoredItem(stored, "items", itemId);
}

/**
 * The BCBA's answer to an open item (item 155): recorded on the item as the BCBA's, which closes it ("resolved"; "dismissed" when it does
 * not apply), or keeps it open for later. A null answer opens it again. Written like any change of the BCBA's, in the BCBA's editing pass.
 * `answer.wrote` and `answer.note` say where its value went, or why it stayed on the item only.
 */
export function setOpenItemAnswer<D extends WithCaseMap>(
  data: D,
  itemId: string,
  answer: { kind: AnswerKind; value: string; wrote: "map" | "sheet" | null; note: string | null } | null,
  editing: number | null,
  now: string,
): { data: D; version: number } | "item-not-found" {
  const stored = storedPart(data, "openItems");
  const content = currentContent(stored);
  const items = [...content.items];
  let index = items.findIndex((item) => item.id === itemId);
  if (index === -1) {
    const earlier = latestStoredItem(stored, "items", itemId);
    if (!earlier) return "item-not-found";
    if (items.length >= PART_LIMITS.openItems) refuse("this part is full.");
    items.push(earlier);
    index = items.length - 1;
  }
  const status = answer === null || answer.kind === "later" ? "open" : answer.kind === "not-applicable" ? "dismissed" : "resolved";
  const recorded = answer === null ? null : { kind: answer.kind, value: answer.value, at: now, wrote: answer.wrote, note: answer.note };
  items[index] = { ...items[index], status, answer: recorded, editedAt: now } as StoredItem;
  return writeContent(data, "openItems", { ...content, items }, editing, now);
}

export type AnswerWrite<D> = { data: D; version: number } | "too-long" | "gone" | "refused" | "unchanged";

/**
 * An answer written into the map value its open item is about, as the BCBA's edit of that value (the BCBA's ref first, earlier refs kept, its
 * [CHECK] cleared: the answer settles it), in that part's editing pass. A single value is replaced; a list gets the answer as a
 * new entry, unless it holds it. Never throws (review of item 155, M2): a value longer than its field is "too-long", an item no
 * longer in the map is "gone", and any other refusal is "refused", so the BCBA's answer is always recorded on the open item.
 */
export function writeAnswerToMap<D extends WithCaseMap>(data: D, target: { part: string; itemId: string; field: string }, value: string, editing: number | null, now: string): AnswerWrite<D> {
  const field = ANSWER_TARGETS[target.part]?.[target.field];
  if (!field || !isMapPartId(target.part)) return "refused";
  if (value.length > field.max) return "too-long";
  const part = target.part;
  const item = currentContent(storedPart(data, part)).items.find((entry) => entry.id === target.itemId);
  if (!item) return "gone";
  let input: Record<string, unknown>;
  if (!field.list) {
    input = { [target.field]: { value, check: null } };
  } else {
    const list = Array.isArray(item[target.field]) ? (item[target.field] as unknown[]).filter(isClaim) : [];
    if (list.some((claim) => String(claim.value).trim().toLowerCase() === value.trim().toLowerCase())) return "unchanged";
    if (list.length >= MAX_MAP_LIST) return "refused";
    input = { [target.field]: [...list.map((claim) => ({ value: claim.value, check: claim.check })), { value, check: null }] };
  }
  try {
    const saved = saveMapItem(data, part, "items", target.itemId, input, editing, now);
    return saved === null ? "unchanged" : saved === "item-not-found" ? "gone" : saved;
  } catch (error) {
    if (error instanceof MapInputError) return "refused";
    throw error;
  }
}

/**
 * Takes back the entry an earlier answer added to a list (review of item 155, S2), when it is still there and still hers: her
 * "Change" or a new answer does not leave the old one behind. Null when there is nothing to take back.
 */
export function removeAnsweredEntry<D extends WithCaseMap>(data: D, target: { part: string; itemId: string; field: string }, value: string, editing: number | null, now: string): { data: D; version: number } | null {
  const field = ANSWER_TARGETS[target.part]?.[target.field];
  if (!field?.list || !isMapPartId(target.part)) return null;
  const item = currentContent(storedPart(data, target.part)).items.find((entry) => entry.id === target.itemId);
  const list = item && Array.isArray(item[target.field]) ? (item[target.field] as unknown[]).filter(isClaim) : [];
  const at = list.findIndex((claim) => claim.value === value && claim.origin === "her");
  if (at === -1) return null;
  const kept = list.filter((_claim, index) => index !== at).map((claim) => ({ value: claim.value, check: claim.check }));
  try {
    const saved = saveMapItem(data, target.part, "items", target.itemId, { [target.field]: kept }, editing, now);
    return saved === null || saved === "item-not-found" ? null : saved;
  } catch (error) {
    if (error instanceof MapInputError) return null;
    throw error;
  }
}

/**
 * Room in a full programGoals part (item 178): the STO#1 and period of programs and caregiver goals that are no longer in the plan, or
 * that the BCBA rejected, go from the version the BCBA works in (earlier versions keep them). Live programs (60) and goals (6) always
 * fit under the limit, so a full part only ever holds such entries. Any other part, or a part with room, is left as it is.
 */
function withRoomForProgramGoals(data: WithCaseMap, part: PartId, items: StoredItem[]): StoredItem[] {
  if (part !== "programGoals" || items.length < PART_LIMITS.programGoals) return items;
  const live = new Set(
    (["programs", "caregiverGoals"] as const).flatMap((owner) =>
      currentContent(storedPart(data, owner))
        .items.filter((item) => item.decision !== "rejected")
        .map((item) => item.id),
    ),
  );
  return items.filter((item) => typeof item.itemId === "string" && live.has(item.itemId));
}

/** Adds an item (or a group) the BCBA typed or started: the BCBA's, with a new id. */
export function addMapItem<D extends WithCaseMap>(data: D, part: PartId, collection: MapCollection, rawInput: unknown, editing: number | null, now: string): { data: D; version: number; itemId: string } {
  const input = parseItemInput(part, collection, rawInput);
  const stored = storedPart(data, part);
  const content = currentContent(stored);
  const items = collection === "items" ? withRoomForProgramGoals(data, part, itemsOf(content, collection)) : itemsOf(content, collection);
  const limit = collection === "groups" ? MAX_MAP_GROUPS : PART_LIMITS[part];
  if (SINGLE_ITEM[part] && items.length > 0) refuse("this part has one item.");
  if (items.length >= limit) refuse("this part is full.");
  const id = newId(stored, part, collection);
  const blank = collection === "groups" ? blankGroup(id) : blankItem(part, id);
  const merged = mergeInput(input, {}) as Record<string, unknown>;
  let item = { ...(withDefaults(blank, merged) as Record<string, unknown>), id, editedAt: now } as StoredItem;
  // A plan item the BCBA adds is the BCBA's, and accepted (D3).
  if (isPlanPartId(part)) item = planEdited(data, part, { ...item, by: "her" }, now);
  if (collection === "groups") item.origin = "her";
  if (part === "behaviors" && collection === "items") (item.function as Record<string, unknown>).origin = "her";
  let next = withItems(content, collection, [...items, item]);
  if (part === "behaviors") next = settleGroups(next, collection === "groups" ? id : null, now);
  const written = writeContent(data, part, next, editing, now);
  return { ...written, itemId: id };
}

/** Removes an item from the version the BCBA works in (D: allowed; every earlier version keeps it). A behavior leaves its group too. */
export function removeMapItem<D extends WithCaseMap>(data: D, part: PartId, collection: MapCollection, itemId: string, editing: number | null, now: string): { data: D; version: number } | "item-not-found" {
  const stored = storedPart(data, part);
  const content = currentContent(stored);
  const items = itemsOf(content, collection);
  if (!items.some((item) => item.id === itemId)) return "item-not-found";
  let next = withItems(content, collection, items.filter((item) => item.id !== itemId));
  if (part === "behaviors" && collection === "items" && next.groups) {
    next = {
      ...next,
      groups: next.groups.map((group) => {
        const ids = (group.behaviorIds as string[] | undefined) ?? [];
        return ids.includes(itemId) ? { ...group, behaviorIds: ids.filter((id) => id !== itemId), editedAt: now } : group;
      }),
    };
  }
  return writeContent(data, part, next, editing, now);
}

/** Shows another version of a part (going back moves the pointer only). Null when there is no such version. */
export function setMapPartVersion<D extends WithCaseMap>(data: D, part: PartId, number: number): D | null {
  const stored = storedPart(data, part);
  if (!findVersion(stored, number)) return null;
  return withPart(data, part, { ...stored, currentVersion: number });
}

/** Approves a version of a part (and shows it), or takes the approval back (null). Null when there is no such version. */
export function approveMapPart<D extends WithCaseMap>(data: D, part: MapPartId, number: number | null, now: string): D | null {
  const stored = storedPart(data, part);
  if (number === null) return stored.approvedVersion === null ? data : withPart(data, part, withoutApproval(stored));
  if (!findVersion(stored, number)) return null;
  const versions = stored.versions.map((version) => (version.number === number && version.approvedOnce !== true ? { ...version, approvedOnce: true as const } : version));
  return withPart(data, part, { ...stored, versions, approvedVersion: number, approvedAt: now, currentVersion: number });
}

/* The plan (the Plan step, PR 1): decisions, copied marks and its view */

/**
 * A plan item the BCBA changed by hand: accepted (D3, "Corregida por ti"), with when the BCBA decided.
 * A glossary entry records the strategy it was written from, so a later change to the
 * strategy marks it out of date. The plan's inputs carry no decision.
 */
/**
 * A field the AI filled that the BCBA changed by hand is the BCBA's from then on (item 157): it leaves `aiFilled`. One the BCBA emptied is
 * removed, like "Remove": it leaves `aiFilled` and the AI does not fill it again (`aiDeclined`).
 */
function withoutEditedAiFields(part: PartId, item: StoredItem, before: StoredItem): StoredItem {
  const filled = Array.isArray(before.aiFilled) ? (before.aiFilled as string[]) : [];
  if (filled.length === 0) return item;
  const changed = filled.filter((field) => !same(item[field], before[field]));
  if (changed.length === 0) return item;
  // A map item's field is empty as the map reads it (item 157, PR C); a plan item's as the plan does.
  const empty = isPlanPartId(part) ? emptyPlanField : (_field: string, value: unknown) => isEmptyMapValue(value);
  const emptied = changed.filter((field) => empty(field, item[field]));
  return withAiLists(item, filled.filter((field) => !changed.includes(field)), [...(Array.isArray(item.aiDeclined) ? (item.aiDeclined as string[]) : []), ...emptied]);
}

/** An item with its AI-filled and declined lists, each left out when empty (so an item with none reads as before item 157). */
function withAiLists(item: StoredItem, filled: readonly string[], declined: readonly string[]): StoredItem {
  const { aiFilled: _filled, aiDeclined: _declined, ...rest } = item;
  void _filled;
  void _declined;
  const unique = [...new Set(declined)];
  return { ...rest, ...(filled.length > 0 ? { aiFilled: [...filled] } : {}), ...(unique.length > 0 ? { aiDeclined: unique } : {}) } as StoredItem;
}

function planEdited(data: WithCaseMap, part: PartId, item: StoredItem, now: string): StoredItem {
  // The BCBA's weekly baselines, and the programs' and goals' STO#1 and period, are not decided item by item (T7, item 178): a value the
  // BCBA types is the BCBA's, the rest stays the app's proposal.
  if (!isPlanPartId(part) || part === "planInputs" || part === "behaviorGoals" || part === "programGoals") return item;
  const out: StoredItem = { ...item, decision: "accepted", decidedAt: item.decision === "accepted" && typeof item.decidedAt === "string" ? item.decidedAt : now };
  if (part === "glossary") {
    const strategy = currentContent(storedPart(data, "strategies")).items.find((candidate) => candidate.id === item.strategyId);
    out.writtenFrom = strategy ? strategyFingerprint(strategy as Parameters<typeof strategyFingerprint>[0]) : null;
  }
  return out;
}

export function planPartView<P extends PlanPartId>(data: WithCaseMap, part: P): PlanPartView<P> {
  const stored = storedPart(data, part);
  const current = currentPartVersion(stored);
  const deidentified = versionPrivacy(data);
  return {
    id: part,
    currentVersion: current?.number ?? null,
    outOfDate: stored.outOfDate ? { since: stored.outOfDate.since, reasons: [...stored.outOfDate.reasons] } : null,
    versions: stored.versions.map((version) => ({
      number: version.number,
      kind: versionKind(version.kind),
      createdAt: version.createdAt,
      updatedAt: version.updatedAt ?? null,
      basedOn: version.basedOn ?? null,
      deidentified: deidentified(version),
      itemCount: version.content.items.length,
      groupCount: 0,
    })),
    items: (current?.content.items ?? []).map((item) => itemView(part, item)) as unknown as PlanPartView<P>["items"],
  };
}

export function planView(data: WithCaseMap): PlanView {
  const parts = Object.fromEntries(PLAN_PARTS.map((part) => [part, planPartView(data, part)])) as unknown as PlanView["parts"];
  const copied: Record<string, PlanCopiedMark> = {};
  for (const [id, mark] of Object.entries(data.caseMap?.planCopied ?? {})) copied[id] = { copiedAt: mark.copiedAt, fingerprint: mark.fingerprint, versions: { ...mark.versions } };
  return { parts, copied, revision: data.updatedAt, review: planReviewView(data), shortfall: planShortfallOf(data) };
}

/**
 * The plan's decisions, and its fields to copy with how many are copied as they are now (item 178), counted as Revisión y
 * copia counts them (copyFieldsProgress), with the HBI intro the BCBA confirmed (hbi-intro.ts).
 */
export function planSummaryOf(data: WithCaseMap, hbiIntro: string | null = confirmedHbiIntro()): PlanSummary {
  const view = planView(data);
  const map = caseMapView(data);
  // 5's medications are fields too (item 178); 13's paragraphs are not counted (its section is copied whole), so no section text is needed here.
  const report = reportCopyGroups({ map, assessments: null, names: planItemNames(view, planMapInputOf(map).behaviors) });
  return { ...planSummary(view.parts), fields: copyFieldsProgress(view, map, hbiIntro, report) };
}

/**
 * One decision on one item: accept it, reject it, or bring a rejected one back to undecided ("Recuperar", D4). With `fields`, a
 * decision on fields the AI filled in the BCBA's item (item 157, D1), never on the item: "accepted" keeps them as the BCBA's, "rejected"
 * removes them (each back to empty, and the AI does not fill it again).
 */
export type PlanDecisionChange = { part: Exclude<PlanPartId, "planInputs" | "behaviorGoals" | "programGoals">; itemId: string; decision: "accepted" | "rejected" | "proposed"; fields?: readonly string[] };

/**
 * The BCBA's decisions on plan items (D2, D4): each part written once, into the BCBA's editing pass (a
 * decision is an edit, so history records who decided what and when without a new version
 * per click). "Aceptar lo que queda" is many of them at once; it never accepts an item the BCBA
 * rejected (the interface sends only undecided ones, and a rejected item asked to be accepted
 * that way is left as it is when `onlyUndecided`). Null when nothing changed.
 */
export function decidePlanItems<D extends WithCaseMap>(
  data: D,
  changes: readonly PlanDecisionChange[],
  editing: Partial<Record<PlanPartId, number | null>>,
  now: string,
  onlyUndecided = false,
): { data: D; versions: Partial<Record<PlanPartId, number>> } | "item-not-found" | null {
  let next = data;
  const versions: Partial<Record<PlanPartId, number>> = {};
  const byPart = new Map<PlanPartId, PlanDecisionChange[]>();
  for (const change of changes) byPart.set(change.part, [...(byPart.get(change.part) ?? []), change]);
  for (const [part, list] of byPart) {
    const content = currentContent(storedPart(next, part));
    let changed = false;
    for (const change of list) {
      const index = content.items.findIndex((item) => item.id === change.itemId);
      if (index === -1) return "item-not-found";
      const item = content.items[index];
      if (change.fields) {
        const settled = settledAiFields(part, item, change.fields, change.decision);
        if (settled === null) continue;
        content.items[index] = settled;
        changed = true;
        continue;
      }
      const was = item.decision === "accepted" || item.decision === "rejected" ? item.decision : "proposed";
      if (was === change.decision) continue;
      if (onlyUndecided && was !== "proposed") continue;
      content.items[index] = { ...item, decision: change.decision, decidedAt: change.decision === "proposed" ? null : now };
      changed = true;
    }
    if (!changed) continue;
    const written = writeContent(next, part, content, editing[part] ?? null, now);
    next = written.data;
    versions[part] = written.version;
  }
  return Object.keys(versions).length === 0 ? null : { data: next, versions };
}

/**
 * The BCBA's decision on fields the AI filled (item 157): accepted, they are the BCBA's (they leave `aiFilled`); removed ("rejected"), each
 * goes back to the blank item's value and is declined, so no later proposal fills it again. The BCBA's decision on the item stays. A
 * field the AI did not fill is left as it is. Null when nothing changes.
 */
function settledAiFields(part: PlanPartId, item: StoredItem, fields: readonly string[], decision: "accepted" | "rejected" | "proposed"): StoredItem | null {
  const filled = Array.isArray(item.aiFilled) ? (item.aiFilled as string[]) : [];
  const chosen = fields.filter((field) => filled.includes(field));
  if (chosen.length === 0 || decision === "proposed") return null;
  const rest = filled.filter((field) => !chosen.includes(field));
  const declined = Array.isArray(item.aiDeclined) ? (item.aiDeclined as string[]) : [];
  if (decision === "accepted") return withAiLists(item, rest, declined);
  const blank = blankItem(part, String(item.id));
  const cleared: StoredItem = { ...item };
  for (const field of chosen) cleared[field] = structuredClone(blank[field]);
  return withAiLists(cleared, rest, [...declined, ...chosen]);
}

/**
 * The BCBA's decision on fields the AI filled in a map item of the BCBA's (item 157, PR C, D1; the Plan's `settledAiFields`): kept
 * ("accepted"), they leave `aiFilled` and stay as the AI wrote them, with where they came from; removed ("rejected"), each goes back
 * to empty and is declined, so no later request fills it again. Written into the BCBA's editing pass, like an edit by hand. Null when
 * none of the fields is one the AI filled.
 */
export function decideMapFields<D extends WithCaseMap>(
  data: D,
  part: MapPartId,
  collection: MapCollection,
  itemId: string,
  fields: readonly string[],
  decision: "accepted" | "rejected",
  editing: number | null,
  now: string,
): { data: D; version: number } | "item-not-found" | null {
  const content = currentContent(storedPart(data, part));
  const items = itemsOf(content, collection);
  const index = items.findIndex((item) => item.id === itemId);
  if (index === -1) return "item-not-found";
  const item = items[index];
  const filled = Array.isArray(item.aiFilled) ? (item.aiFilled as string[]) : [];
  const chosen = fields.filter((field) => filled.includes(field));
  if (chosen.length === 0) return null;
  const rest = filled.filter((field) => !chosen.includes(field));
  const declined = Array.isArray(item.aiDeclined) ? (item.aiDeclined as string[]) : [];
  if (decision === "accepted") items[index] = withAiLists(item, rest, declined);
  else {
    const blank = collection === "groups" ? blankGroup(item.id) : blankItem(part, item.id);
    const cleared: StoredItem = { ...item };
    for (const field of chosen) cleared[field] = structuredClone(blank[field]);
    items[index] = withAiLists(cleared, rest, [...declined, ...chosen]);
  }
  let next = withItems(content, collection, items);
  if (part === "behaviors") next = settleGroups(next, collection === "groups" ? item.id : null, now);
  // Keep changes no value, only which fields are still proposals: on an approved part it is recorded in the approved version, which
  // stays approved (S1). Remove changes a value, so it is an edit like any other (the screen offers it only once the approval is taken back).
  const stored = storedPart(data, part);
  const current = currentPartVersion(stored);
  if (decision === "accepted" && current && mapPartView(data, part).status === "approved") {
    const versions = stored.versions.map((version) => (version.number === current.number ? { ...version, content: next } : version));
    return { data: withPart(data, part, { ...stored, versions }), version: current.number };
  }
  return writeContent(data, part, next, editing, now);
}

/** Records fields copied for ABA Matrix (D23): when, a fingerprint of what was copied, and the plan parts' versions then. */
export function markPlanCopied<D extends WithCaseMap>(data: D, marks: ReadonlyArray<{ id: string; fingerprint: string }>, now: string): D {
  const map: StoredCaseMap = data.caseMap ?? { parts: {} };
  const versions = Object.fromEntries(PLAN_PARTS.map((part) => [part, currentPartVersion(storedPart(data, part))?.number ?? null]));
  const planCopied = { ...(map.planCopied ?? {}) };
  for (const mark of marks) planCopied[mark.id] = { copiedAt: now, fingerprint: mark.fingerprint, versions };
  return { ...data, caseMap: { ...map, planCopied } };
}

/* The AI's drafts (step 1, pull request 2) */

/** What one AI request of the map recorded (caseMap.extractions): who wrote it, from what, and what the checks found. */
export interface MapExtractionRecord {
  id: string;
  kind: string;
  /** The part request it was (item 153, PR 2), and the only document it read when the BCBA chose one. */
  unit?: string;
  onlySourceId?: string;
  at: string;
  /** The run it belongs to: the two requests of one "Draft the map". */
  run: string;
  generation: Record<string, unknown>;
  format: string;
  repaired: boolean;
  /** Whether the repair's answer was used; false when it came back unreadable, cut short or failed, and the first answer was saved with its flags (review round 1, B1). */
  repairUsed?: boolean;
  /** What the code checks found in the first answer, which the repair was asked to fix (at most 50; review round 1, S6). */
  problemsBeforeRepair?: string[];
  /** What the code checks still found after the repair (at most 50). */
  problems: string[];
  /**
   * Why the repair was asked for, and about how much (case map speed, 2026-11-23): how many
   * problems of each kind the first answer had, whether the repair quoted the values that
   * failed, whole items or the whole answer, and how many values it was asked to fix.
   */
  repairScope?: "values" | "items" | "whole";
  repairCauses?: Record<string, number>;
  repairValues?: number;
  /** How long the answer, and the repair when there was one, took, in seconds. */
  seconds?: { answer: number; repair?: number };
  /** A review of the definitions (kind "map-review", T3): what it read and found (DefinitionReviewView). */
  review?: Omit<DefinitionReviewView, "at"> | Omit<PlanReviewView, "at">;
  /** A programs proposal (the Plan step, PR 2): why it proposed fewer programs than the target, as the AI said. */
  shortfall?: string;
  /**
   * A focused request (item 157, PR 2 on the map, PR 3 on the plan): what it was asked to complete or correct; never her correction's
   * words. On the plan, the item's part (null for a view) and the view whose AI result was corrected.
   */
  focus?: { part: string | null; collection?: string; itemId: string | null; view?: string | null; fields: string[]; action: string };
}

/** An item as the AI's answer gives it, already in the stored shape, with its key instead of an id. */
export type AnswerItem = Record<string, unknown> & { key: string };

/** A part from an answer: its items, the behaviors part's groups, and whether the items replace the AI's or join them. */
export interface AnswerPart {
  items: AnswerItem[];
  groups?: AnswerItem[];
  /**
   * "join": the items are added to what the version shown holds (open items; one already there with the same text is not added
   * again). "fill" (a part request, item 153, PR 2): every item the part holds stays; an item of the answer under an item's id,
   * or with its name, only fills that item's empty fields (the BCBA's text wins); any other is added.
   */
  mode?: "replace" | "join" | "fill" | "focus";
  /**
   * The BCBA's items as they were when the request started (`herItemsSnapshot`; item 157, PR C): an item of the BCBA's is filled
   * only when it is still exactly as it was. Absent: no check (an answer saved at once).
   */
  herBefore?: ReadonlyMap<string, string>;
  /**
   * A focused request (item 157, PR 2: Complete or Correct on one field, one item, or the part's AI result), with mode "focus".
   * `before` holds every item of the part as it was when the request started (`mapItemsSnapshot`): an item changed since is left as
   * it is (her edit wins).
   */
  focus?: Pick<MapFocus, "collection" | "itemId" | "fields" | "action" | "approvedConfirmed"> & { before: ReadonlyMap<string, string> };
}

/** What names an item of each part, to know an item of the answer the part already holds under another key. */
const NAME_FIELD: Partial<Record<MapPartId, string>> = { caregivers: "role", settings: "name", deficits: "area", strengths: "text", behaviors: "name", risks: "what", facts: "text" };
const plainName = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function nameOfItem(part: MapPartId, item: Record<string, unknown>): string {
  const field = NAME_FIELD[part];
  const value = field ? item[field] : undefined;
  const text = typeof value === "object" && value !== null && typeof (value as { value?: unknown }).value === "string" ? (value as { value: string }).value : "";
  return plainName(text);
}

/** Fields that say what a value is, not what it holds: a function with only its origin is still empty. */
const NOT_CONTENT = new Set(["origin", "check", "refs", "editedAt", "id", "aiFilled", "aiDeclined"]);
/** Whether a stored field holds nothing: no value, an empty list, a claim with an empty value, or an object whose fields all hold nothing. */
export const isEmptyField = isEmptyMapValue;

/**
 * An item of the AI's with the empty fields the answer fills: every field that holds something stays as it is. Never a
 * behavior's intensity (the BCBA's to rate, D19) nor the client's severity level (the BCBA never uses it).
 */
function fillEmpty(stored: StoredItem, incoming: Record<string, unknown>): StoredItem {
  const out: StoredItem = { ...stored };
  for (const [field, value] of Object.entries(incoming)) {
    if (NOT_CONTENT.has(field) || field === "key" || field === "intensity" || field === "severityLevel") continue;
    if (isEmptyField(stored[field]) && !isEmptyField(value)) out[field] = value;
  }
  return out;
}

/**
 * An item the BCBA started, filled by the AI (item 157, PR C; the Plan's `filledItem`, for the map): only the fields the BCBA left
 * empty (`mapEmptyFieldsOf`) take the AI's values, as the AI's claims (`extracted`, `ai-drafted` with a [REVIEW] note where it
 * is clinical, `hypothesis`, `proposed`). Every value the BCBA wrote stays byte for byte, and so does `editedAt`: the item stays
 * the BCBA's. Each field filled joins `aiFilled`, a proposal of its own. Null when the answer fills nothing.
 */
function filledHerItem(list: MapFillList, stored: StoredItem, incoming: Record<string, unknown>): { item: StoredItem | null; dropped: string[] } {
  const filled: Record<string, unknown> = {};
  const dropped: string[] = [];
  const facts = MAP_FACT_FIELDS[list];
  for (const field of mapEmptyFieldsOf(list, stored)) {
    if (!(field in incoming) || isEmptyField(incoming[field])) continue;
    // D5 (S3): a claim that still fails the app's checks after the repair, or a drafted or proposed value in a fact field, never
    // fills it: the field stays empty, and an open item says so.
    const kept = trustedFill(incoming[field], facts.includes(field));
    if (kept === undefined || isEmptyField(kept)) dropped.push(field);
    else filled[field] = kept;
  }
  if (Object.keys(filled).length === 0) return { item: null, dropped };
  const before = Array.isArray(stored.aiFilled) ? (stored.aiFilled as string[]) : [];
  return { item: { ...stored, ...filled, aiFilled: [...new Set([...before, ...Object.keys(filled)])] } as StoredItem, dropped };
}

/** What names an item of the BCBA's in an open item: its name, role, area or text as the BCBA wrote it. */
function shownName(part: MapPartId, item: StoredItem): string {
  const field = NAME_FIELD[part];
  const value = field ? item[field] : undefined;
  const text = isPlainObject(value) && typeof value.value === "string" ? value.value : "";
  return part === "client" ? "the client" : text.trim() !== "" ? `“${text.trim().slice(0, 80)}”` : "your item";
}

/** Where an item of the BCBA's is kept in a snapshot taken when a request starts (`herItemsSnapshot`). */
const snapshotKey = (part: MapPartId, collection: MapCollection, id: string) => `${part}/${collection}/${id}`;

/**
 * The BCBA's items of these parts as they are when a request starts (item 157, PR C: race safety, as the Plan's fill). When the
 * answer saves, only an item still exactly as it was is filled: one the BCBA edited meanwhile stays as the BCBA left it, and the
 * AI's version of it is not added either.
 */
export function herItemsSnapshot(data: WithCaseMap, parts: readonly MapPartId[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of parts) {
    const content = currentContent(storedPart(data, part));
    for (const item of content.items) if (isHerMapItem(item)) out.set(snapshotKey(part, "items", item.id), JSON.stringify(item));
    for (const group of content.groups ?? []) if (isHerMapItem(group)) out.set(snapshotKey(part, "groups", group.id), JSON.stringify(group));
  }
  return out;
}

/**
 * Every item and group of a part as it is when a focused request starts (item 157, PR 2: PR C's snapshot, for the AI's items too):
 * when the answer saves, only an item still exactly as it was is changed.
 */
export function mapItemsSnapshot(data: WithCaseMap, part: MapPartId): Map<string, string> {
  const out = new Map<string, string>();
  const content = currentContent(storedPart(data, part));
  for (const item of content.items) out.set(snapshotKey(part, "items", item.id), JSON.stringify(item));
  for (const group of content.groups ?? []) out.set(snapshotKey(part, "groups", group.id), JSON.stringify(group));
  return out;
}

const MAX_EXTRACTIONS = 10_000;
const MAX_EXTRACTION_PROBLEMS = 50;

/**
 * Saves an answer as new versions (D1, D5). For each part:
 * - a part whose version shown the BCBA approved is left as it is: the AI never changes approved content;
 * - an item keeps its id when its key is an id the part has had; any other key gets a new id from code;
 * - an item the BCBA changed by hand (editedAt) is kept as the BCBA's, in place of the AI's, and kept
 *   when the AI leaves it out;
 * - the new version is "ai" when the part had no version before this run, "update" otherwise;
 * - a part whose content would not change gets no new version.
 * Links between items (a group's or a risk's behaviors) go from keys to ids. The record is kept.
 */
export function applyMapAnswer<D extends WithCaseMap>(
  data: D,
  parts: Partial<Record<MapPartId, AnswerPart>>,
  record: MapExtractionRecord,
  partsBeforeRun: ReadonlySet<MapPartId>,
  now: string,
): { data: D; written: MapPartId[]; kept: MapPartId[]; problems: string[] } {
  let next = data;
  const written: MapPartId[] = [];
  const kept: MapPartId[] = [];
  const behaviorIds = new Map<string, string>();
  // Each item's id by its part and key, for an open item's target (item 155): the open items are saved last.
  const keyIds = new Map<string, string>();
  // Open items last, always: an empty field of the BCBA's the AI could not fill becomes one (S3).
  const withOpen: Partial<Record<MapPartId, AnswerPart>> = parts.openItems ? parts : { ...parts, openItems: { items: [], mode: "join" } };
  const rank = (part: MapPartId) => (part === "behaviors" ? -1 : part === "openItems" ? 1 : 0);
  const order = (Object.keys(withOpen) as MapPartId[]).sort((a, b) => rank(a) - rank(b));
  /** An open item's target as its itemRef: the item's id in the map now, or null when the answer named no item there. */
  const refOf = (target: unknown): Record<string, unknown> | null => {
    if (!isPlainObject(target) || typeof target.part !== "string" || typeof target.key !== "string" || typeof target.field !== "string") return null;
    if (target.part === "client-sheet") return { part: target.part, itemId: "client", field: target.field };
    if (!isMapPartId(target.part)) return null;
    const known = (id: string) => currentContent(storedPart(next, target.part as MapPartId)).items.some((item) => item.id === id);
    const id = keyIds.get(`${target.part}:${target.key}`) ?? (known(target.key) ? target.key : null);
    return id === null ? null : { part: target.part, itemId: id, field: target.field };
  };
  const mapIds = (keys: unknown) => (Array.isArray(keys) ? [...new Set(keys.map((key) => behaviorIds.get(String(key))).filter((id): id is string => id !== undefined))] : []);
  const problems = [...record.problems];
  /** Empty fields of the BCBA's the AI's value could not fill (S3): each becomes an open item, joined with the answer's. */
  const droppedFields: Array<{ part: MapPartId; itemId: string; field: string; name: string }> = [];
  // A part request with no behaviors (the risks alone) names the behaviors the map holds, by their ids.
  if (!parts.behaviors) for (const item of currentContent(storedPart(next, "behaviors")).items) behaviorIds.set(item.id, item.id);

  for (const part of order) {
    let answer = withOpen[part]!;
    if (part === "openItems" && droppedFields.length > 0) {
      const added = droppedFields.map(
        (entry, index): AnswerItem => ({
          key: `app-fill-${index + 1}`,
          kind: "missing",
          question: `What is the ${entry.field} for ${entry.name}?`,
          text: `The AI's value for ${entry.field} (${entry.part}, ${entry.name}) did not pass the app's checks, or was not stated by a source, so the field was left empty for you.`,
          itemRef: null,
          target: { part: entry.part, key: entry.itemId, field: entry.field },
          homeSection: null,
          status: "open",
        }),
      );
      answer = { ...answer, items: [...answer.items, ...added] };
    }
    const stored = storedPart(next, part);
    const status = mapPartView(next, part).status;
    // A focused request she confirmed inside an approved part (D3) is saved, and the new version takes the approval away.
    if (status === "approved" && !(answer.mode === "focus" && answer.focus?.approvedConfirmed)) {
      kept.push(part);
      // The BCBA's approved behaviors keep their ids: a risk of the AI names them by id (review round 1, S4).
      if (part === "behaviors") for (const item of currentContent(stored).items) behaviorIds.set(item.id, item.id);
      continue;
    }
    const content = currentContent(stored);
    const everIds = new Set(stored.versions.flatMap((version) => [...version.content.items, ...(version.content.groups ?? [])].map((item) => item.id)));
    const counter = (prefix: string) => {
      let max = 0;
      for (const id of everIds) {
        const match = new RegExp(`^${prefix}-(\\d+)$`).exec(id);
        if (match) max = Math.max(max, Number(match[1]));
      }
      return () => `${prefix}-${++max}`;
    };
    const nextItemId = part === "client" ? () => "client" : counter(MAP_ID_PREFIX[part]);
    const nextGroupId = counter(GROUP_ID_PREFIX);
    /**
     * An item of the BCBA's with the empty fields the answer fills (item 157, PR C), or null when it fills none: the item changed
     * since the request started (the BCBA's edit wins), its part takes no fill, or the answer has nothing for its empty fields.
     */
    const herFilled = (collection: MapCollection, her: StoredItem, incoming: Record<string, unknown>): StoredItem | null => {
      const list = mapFillListOf(part, collection);
      if (list === null) return null;
      if (answer.herBefore && answer.herBefore.get(snapshotKey(part, collection, her.id)) !== JSON.stringify(her)) return null;
      const result = filledHerItem(list, her, incoming);
      if (collection === "items") for (const field of result.dropped) droppedFields.push({ part, itemId: her.id, field, name: shownName(part, her) });
      return result.item;
    };

    const settle = (incoming: AnswerItem[], current: StoredItem[], newId: () => string, isGroup: boolean): StoredItem[] => {
      const hers = new Map(current.filter((item) => typeof item.editedAt === "string").map((item) => [item.id, item]));
      const used = new Set<string>();
      const out: StoredItem[] = [];
      for (const raw of incoming) {
        const { key, behaviorKeys, target, ...rest } = raw;
        const id = part === "client" ? "client" : everIds.has(key) && !used.has(key) ? key : newId();
        used.add(id);
        keyIds.set(`${part}:${key}`, id);
        if (part === "behaviors" && !isGroup) behaviorIds.set(key, id);
        const linked = isGroup || part === "risks" ? { behaviorIds: mapIds(behaviorKeys) } : part === "openItems" ? { itemRef: refOf(target) } : {};
        if (hers.has(id)) {
          // The BCBA's item: kept, with only the fields the BCBA left empty filled (item 157, PR C); never a value of the BCBA's.
          const her = hers.get(id)!;
          out.push(herFilled(isGroup ? "groups" : "items", her, { ...rest, ...linked }) ?? her);
          continue;
        }
        out.push({ ...rest, ...linked, id } as StoredItem);
      }
      for (const [id, item] of hers) if (!used.has(id)) out.push(item);
      return out;
    };

    /**
     * A part request (item 153, PR 2): every item the part holds stays. An item of the answer under an id the part holds now, or
     * with the name of one, fills only that item's empty fields; a group the part holds stays as it is; any other item is added
     * under a new id.
     */
    const fill = (incoming: AnswerItem[], current: StoredItem[], newId: () => string, isGroup: boolean): StoredItem[] => {
      const out = [...current];
      const used = new Set<string>();
      /** The behaviors the groups hold: an AI group gets only behaviors no group holds yet (review of item 153 PR 2, M2). */
      const grouped = new Set(isGroup ? out.flatMap((group) => (group.behaviorIds as string[] | undefined) ?? []) : []);
      for (const raw of incoming) {
        const { key, behaviorKeys, ...rest } = raw;
        // An id the part held once and no longer holds: the BCBA deleted that item while the request ran; it does not come back (S3).
        if (part !== "client" && everIds.has(key) && !out.some((item) => item.id === key)) continue;
        if (isGroup) {
          const named = mapIds(behaviorKeys);
          // A group of the BCBA's, under its id or with exactly its behaviors: only its empty fields are filled (item 157, PR C).
          const sameBehaviors = (group: StoredItem) => {
            const held = (group.behaviorIds as string[] | undefined) ?? [];
            return held.length > 0 && held.length === named.length && held.every((id) => named.includes(id));
          };
          const herGroup = out.find((group) => !used.has(group.id) && isHerMapItem(group) && (group.id === key || sameBehaviors(group)));
          if (herGroup) {
            used.add(herGroup.id);
            const filled = herFilled("groups", herGroup, rest);
            if (filled) out[out.indexOf(herGroup)] = filled;
            continue;
          }
          const free = named.filter((id) => !grouped.has(id));
          if (free.length === 0) continue;
          for (const id of free) grouped.add(id);
          out.push({ ...rest, behaviorIds: free, id: newId() } as StoredItem);
          continue;
        }
        const name = nameOfItem(part, rest);
        // By id, then by name: an item of this part, or one this answer just added ("Biting" and "biting" are one item: S4).
        const byName = (item: StoredItem) => name !== "" && nameOfItem(part, item) === name;
        const existing = part === "client" ? out[0] : (out.find((item) => item.id === key && !used.has(item.id)) ?? out.find((item) => !used.has(item.id) && byName(item)) ?? out.find(byName));
        const linked = part === "risks" ? { behaviorIds: mapIds(behaviorKeys) } : {};
        if (existing) {
          used.add(existing.id);
          if (part === "behaviors") behaviorIds.set(key, existing.id);
          // The BCBA's item takes only the fields the BCBA left empty, and only while it is as it was when the request started (item 157, PR C).
          if (isHerMapItem(existing)) {
            const filled = herFilled("items", existing, { ...rest, ...linked });
            if (filled) out[out.indexOf(existing)] = filled;
          } else out[out.indexOf(existing)] = fillEmpty(existing, { ...rest, ...linked });
          continue;
        }
        const id = part === "client" ? "client" : newId();
        used.add(id);
        if (part === "behaviors") behaviorIds.set(key, id);
        out.push({ ...rest, ...linked, id } as StoredItem);
      }
      return out;
    };
    /**
     * A focused request (item 157, PR 2). Only the item asked for (every item, for a Correct on the part's AI result), only while it
     * is as it was when the request started, and only its fields the action may touch: "complete" fills empty ones, "correct"
     * changes the AI's. A fact field takes only a sourced value that passed the checks (D5); else it stays as it was (a Complete's
     * empty field gets an open item). In an item of hers, each field changed is the AI's proposal again (`aiFilled`), for her to keep
     * or remove. A Correct on the part may add an item the correction asks for; it never removes one.
     */
    const focused = (incoming: AnswerItem[], current: StoredItem[], newId: () => string, collection: MapCollection): StoredItem[] => {
      const focus = answer.focus!;
      const out = [...current];
      const list = mapFillListOf(part, collection);
      if (list === null) return out;
      const facts = MAP_FACT_FIELDS[list];
      const isGroup = collection === "groups";
      /** The items this answer already took, so two incoming items never land on one; and the behaviors the groups hold. */
      const matched = new Set<string>();
      const grouped = new Set(isGroup ? out.flatMap((group) => (group.behaviorIds as string[] | undefined) ?? []) : []);
      for (const raw of incoming) {
        const { key, behaviorKeys, ...rest } = raw;
        const linked = isGroup || part === "risks" ? { behaviorIds: mapIds(behaviorKeys) } : {};
        let at = out.findIndex((item) => item.id === key);
        // A Correct on the part matches as the rest of the map does (review of PR 2, S3): by id, then an item it returns under a
        // new key with the name of one the part holds ("Biting" and "biting" are one item) is that item.
        const name = isGroup ? "" : nameOfItem(part, rest);
        if (at < 0 && focus.itemId === null && name !== "" && !everIds.has(key)) at = out.findIndex((item) => !matched.has(item.id) && nameOfItem(part, item) === name);
        if (at < 0) {
          // A new item only for a Correct on the whole part, and never under an id the part held once (an item she removed).
          if (focus.itemId !== null || focus.action !== "correct" || everIds.has(key) || part === "client") continue;
          // A group the AI adds takes only behaviors no group holds yet, as a part request's (review of PR 2, S3).
          const free = isGroup ? mapIds(behaviorKeys).filter((id) => !grouped.has(id)) : [];
          if (isGroup && free.length === 0) continue;
          for (const id of free) grouped.add(id);
          const id = newId();
          if (part === "behaviors" && !isGroup) behaviorIds.set(key, id);
          keyIds.set(`${part}:${key}`, id);
          // Its facts pass the D5 gate like a filled field's (review of PR 2, S1): a fact that failed its checks, or that no source
          // states, is left empty, with an open item.
          const blank = isGroup ? blankGroup(id) : blankItem(part, id);
          const added = { ...rest, ...linked, ...(isGroup ? { behaviorIds: free } : {}), id } as StoredItem;
          delete added.editedAt;
          for (const field of facts) {
            if (isEmptyField(added[field])) continue;
            const kept = trustedFill(added[field], true);
            if (kept !== undefined && !isEmptyField(kept)) {
              added[field] = kept;
              continue;
            }
            added[field] = structuredClone(blank[field] ?? null);
            if (!isGroup) droppedFields.push({ part, itemId: id, field, name: shownName(part, added) });
          }
          matched.add(id);
          out.push(added);
          continue;
        }
        matched.add(out[at].id);
        const target = out[at];
        keyIds.set(`${part}:${key}`, target.id);
        if (focus.itemId !== null && (target.id !== focus.itemId || collection !== focus.collection)) continue;
        if (focus.before.get(snapshotKey(part, collection, target.id)) !== JSON.stringify(target)) {
          problems.push(`${part}: ${target.id} changed while the AI worked, so it was left as you left it.`);
          continue;
        }
        const explicit = focus.action === "complete" && focus.fields.length > 0;
        const allowed = focus.action === "complete" ? mapCompletableFields(list, target, explicit) : mapCorrectableFields(list, target);
        const chosen = focus.fields.length > 0 ? allowed.filter((field) => focus.fields.includes(field)) : allowed;
        const values: Record<string, unknown> = { ...rest, ...linked };
        const next: StoredItem = { ...target };
        const changed: string[] = [];
        for (const field of chosen) {
          if (!(field in values) || isEmptyField(values[field])) continue;
          const kept = trustedFill(values[field], facts.includes(field));
          if (kept === undefined || isEmptyField(kept)) {
            if (focus.action === "complete" && !isGroup) droppedFields.push({ part, itemId: target.id, field, name: shownName(part, target) });
            else problems.push(`${part}: the AI's ${focus.action === "complete" ? "value" : "correction"} of ${field} in ${target.id} did not pass the app's checks, so the field was left as it was.`);
            continue;
          }
          if (JSON.stringify(valuesOnly(kept)) === JSON.stringify(valuesOnly(target[field]))) continue;
          next[field] = kept;
          changed.push(field);
        }
        if (changed.length === 0) continue;
        if (isHerMapItem(target)) {
          const filled = Array.isArray(target.aiFilled) ? (target.aiFilled as string[]) : [];
          const declined = (Array.isArray(target.aiDeclined) ? (target.aiDeclined as string[]) : []).filter((field) => !changed.includes(field));
          next.aiFilled = [...new Set([...filled, ...changed])];
          if (declined.length > 0) next.aiDeclined = declined;
          else delete next.aiDeclined;
        }
        out[at] = next;
      }
      return out;
    };
    /** Open items joined to the part's: one with the same text as one it holds is not added again. */
    const join = (incoming: AnswerItem[]) => {
      const held = new Set(content.items.map((item) => plainName(String(item.text ?? ""))));
      return settle(
        incoming.filter((item) => {
          const text = plainName(String(item.text ?? ""));
          if (held.has(text)) return false;
          held.add(text);
          return true;
        }),
        [],
        nextItemId,
        false,
      );
    };
    const focusOn = (collection: MapCollection) => answer.focus !== undefined && (answer.focus.itemId === null || answer.focus.collection === collection);
    const items =
      answer.mode === "join"
        ? [...content.items, ...join(answer.items)]
        : answer.mode === "focus"
          ? focusOn("items")
            ? focused(answer.items, content.items, nextItemId, "items")
            : content.items
          : answer.mode === "fill"
            ? fill(answer.items, content.items, nextItemId, false)
            : settle(answer.items, content.items, nextItemId, false);
    let nextContent: Content = { ...content, items };
    if (part === "behaviors") {
      // The BCBA's behaviors kept by id: a group of the AI names them by the key the answer gave.
      for (const item of items) if (!behaviorIds.has(item.id)) behaviorIds.set(item.id, item.id);
      const groups =
        answer.mode === "focus"
          ? focusOn("groups")
            ? focused(answer.groups ?? [], content.groups ?? [], nextGroupId, "groups")
            : (content.groups ?? [])
          : answer.mode === "fill"
            ? fill(answer.groups ?? [], content.groups ?? [], nextGroupId, true)
            : settle(answer.groups ?? [], content.groups ?? [], nextGroupId, true);
      nextContent = settleGroups({ ...nextContent, groups }, null, now);
      // A group the AI adds is never marked as hers (M2).
      if (answer.mode === "fill" || answer.mode === "focus") {
        const held = new Set((content.groups ?? []).map((group) => group.id));
        nextContent = {
          ...nextContent,
          groups: (nextContent.groups ?? []).map((group) => {
            if (held.has(group.id)) return group;
            const unmarked = { ...group };
            delete unmarked.editedAt;
            return unmarked;
          }),
        };
      }
    }
    // The AI's content never stops the save (review round 1, B2): a link to an id the map
    // does not have is left out, an item over the limits is left out, and each is recorded.
    nextContent = { ...nextContent, items: nextContent.items.map((item) => withKnownLinks(item, settingIdsOf(next), problems, part)) };
    if (!CONTENT_SCHEMAS[part].safeParse(nextContent).success) nextContent = fitting(part, nextContent, problems);
    if (JSON.stringify(nextContent) === JSON.stringify(content)) continue;
    // Nothing for a part that has nothing yet: no empty version (a part request that found nothing missing).
    if (stored.versions.length === 0 && nextContent.items.length === 0 && (nextContent.groups ?? []).length === 0) continue;
    if (!CONTENT_SCHEMAS[part].safeParse(nextContent).success) {
      problems.push(`${part}: the AI's content does not fit the case map's limits, so this part was left as it was.`);
      continue;
    }
    const number = nextNumber(stored);
    const version: StoredMapVersion = {
      number,
      kind: partsBeforeRun.has(part) ? "update" : "ai",
      createdAt: now,
      ...(currentPartVersion(stored) ? { basedOn: currentPartVersion(stored)!.number } : {}),
      extraction: record.id,
      content: nextContent,
    };
    next = withPart(next, part, withoutApproval({ ...stored, versions: [...stored.versions, version], currentVersion: number }));
    written.push(part);
  }
  next = appendMapExtraction(next, { ...record, problems });
  return { data: next, written, kept, problems };
}

const capped = (list: readonly string[]) => list.slice(0, MAX_EXTRACTION_PROBLEMS).map((problem) => problem.slice(0, 500));

/** Adds one AI request's record to caseMap.extractions, its problems capped; the oldest go past the limit. */
export function appendMapExtraction<D extends WithCaseMap>(data: D, record: MapExtractionRecord): D {
  const map: StoredCaseMap = data.caseMap ?? { parts: {} };
  const extractions = [
    ...(map.extractions ?? []),
    { ...record, problems: capped(record.problems), ...(record.problemsBeforeRepair ? { problemsBeforeRepair: capped(record.problemsBeforeRepair) } : {}) },
  ].slice(-MAX_EXTRACTIONS);
  return { ...data, caseMap: { ...map, extractions } };
}

const FindingSchema = z.union([
  z.strictObject({ kind: z.literal("dead-man"), behaviorId: ItemIdSchema, why: z.string().max(T.text) }),
  z.strictObject({ kind: z.literal("overlap"), behaviorIds: z.tuple([ItemIdSchema, ItemIdSchema]), response: z.string().max(T.text), exclusion: z.string().max(T.text) }),
]);
const ReviewRecordSchema = z.looseObject({
  at: z.string().max(64),
  review: z.looseObject({
    status: z.enum(["done", "failed"]),
    failure: z.string().max(64).nullable(),
    behaviorsVersion: z.number().int().nullable(),
    fingerprints: z.record(ItemIdSchema, z.string().max(16)),
    findings: z.array(z.unknown()).max(200),
  }),
});

/**
 * The newest review of the definitions (T3; owner's decision 1A), or null when none ran. A
 * finding a newer app writes in a shape this one does not know is left out of the view.
 */
export function definitionReviewView(data: WithCaseMap): DefinitionReviewView | null {
  const extractions = data.caseMap?.extractions ?? [];
  for (let index = extractions.length - 1; index >= 0; index--) {
    if (extractions[index].kind !== "map-review") continue;
    const read = ReviewRecordSchema.safeParse(extractions[index]);
    if (!read.success) continue;
    const { review, at } = read.data;
    const findings = review.findings.flatMap((finding) => {
      const parsed = FindingSchema.safeParse(finding);
      return parsed.success ? [parsed.data as DefinitionReviewFinding] : [];
    });
    return { at, status: review.status, failure: review.failure, behaviorsVersion: review.behaviorsVersion, fingerprints: { ...review.fingerprints }, findings };
  }
  return null;
}

/** The ids of the settings the map holds now. */
function settingIdsOf(data: WithCaseMap): Set<string> {
  return new Set(currentContent(storedPart(data, "settings")).items.map((item) => item.id));
}

/** An item with its setting links narrowed to settings the map has (review round 1, B2); what was left out is recorded. */
function withKnownLinks(item: StoredItem, settingIds: ReadonlySet<string>, problems: string[], part: MapPartId): StoredItem {
  if (part !== "behaviors" || !Array.isArray(item.settingIds) || typeof item.editedAt === "string") return item;
  const known = (item.settingIds as unknown[]).filter((id): id is string => typeof id === "string" && ItemIdSchema.safeParse(id).success && settingIds.has(id));
  if (known.length === (item.settingIds as unknown[]).length) return item;
  problems.push(`behaviors: ${item.id} named settings the map does not have; they were left out.`);
  return { ...item, settingIds: known };
}

/** The content with each item and group that does not fit the map's limits left out, and recorded (review round 1, B2). */
function fitting(part: MapPartId, content: Content, problems: string[]): Content {
  const fits = (item: StoredItem, schema: z.ZodType) => {
    const ok = schema.safeParse(item).success;
    if (!ok && typeof item.editedAt !== "string") problems.push(`${part}: ${item.id} does not fit the case map's limits and was left out.`);
    return ok || typeof item.editedAt === "string";
  };
  const items = content.items.filter((item) => fits(item, ITEM_SCHEMAS[part])).slice(0, MAP_PART_LIMITS[part]);
  const groups = content.groups === undefined ? undefined : content.groups.filter((group) => fits(group, GroupSchema)).slice(0, MAX_MAP_GROUPS);
  return { ...content, items, ...(groups ? { groups } : {}) };
}

/** Values only, for a prompt: a claim as its value (and its [CHECK]), everything else as it is. */
function valuesOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(valuesOnly);
  if (!isPlainObject(value)) return value;
  if (isClaim(value)) return value.check ? { value: value.value, check: value.check } : value.value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "editedAt" || key === "origin" || key === "refs" || key === "aiFilled" || key === "aiDeclined") continue;
    out[key] = valuesOnly(entry);
  }
  return out;
}

/** An open item about the client's name without its answer's value and its choices, which may be names; any other item as it is. */
function withoutNameAnswer(item: StoredItem): StoredItem {
  if (!openItemDisplay(item).aboutName) return item;
  const { choices: _choices, answer, ...rest } = item;
  void _choices;
  return { ...rest, ...(isPlainObject(answer) ? { answer: { kind: answer.kind, value: "" } } : {}) } as StoredItem;
}

/**
 * The BCBA's map, for an update (D12, "bcba-map"): the parts the BCBA approved, whole, and in every
 * other part the items the BCBA typed or changed by hand. Each item with its id. Null when the BCBA
 * has none.
 */
export function herMapForPrompt(data: WithCaseMap, parts: readonly MapPartId[]): string | null {
  const out: Record<string, unknown> = {};
  for (const part of parts) {
    const view = mapPartView(data, part);
    const stored = currentPartVersion(storedPart(data, part));
    if (!stored) continue;
    const kept = view.status === "approved" ? stored.content.items : stored.content.items.filter((item) => typeof item.editedAt === "string");
    // The answer and the choices of an item about the client's name may be names: they never leave (check of fa4f977).
    const items = part === "openItems" ? kept.map(withoutNameAnswer) : kept;
    const groups = part === "behaviors" ? (view.status === "approved" ? (stored.content.groups ?? []) : (stored.content.groups ?? []).filter((group) => typeof group.editedAt === "string")) : [];
    if (items.length === 0 && groups.length === 0) continue;
    const approved = view.status === "approved";
    const mark = (list: StoredItem[], collection: MapCollection) => list.map((item) => ({ ...(valuesOnly(item) as Record<string, unknown>), ...emptyFieldsMark(part, collection, item, approved) }));
    out[part] = { ...(approved ? { approved: true } : {}), items: mark(items, "items"), ...(groups.length > 0 ? { groups: mark(groups, "groups") } : {}) };
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/**
 * What the AI may fill in an item of the BCBA's (item 157, PR C): `emptyFields`, the fields the BCBA left empty, in an item of a
 * part the BCBA has not approved (an update never changes an approved one). And `aiFields`, the fields of the BCBA's item that hold
 * the AI's own proposals, pending or kept (S2): the rules say they are not the BCBA's words.
 */
function emptyFieldsMark(part: MapPartId, collection: MapCollection, item: StoredItem, approved: boolean): { emptyFields?: string[]; aiFields?: string[] } {
  const list = mapFillListOf(part, collection);
  if (list === null) return {};
  // The fields of the BCBA's item that hold the AI's own proposals, pending or kept (S2): never presented as the BCBA's words.
  const ai = mapAiFieldsOf(list, item);
  const empty = approved ? [] : mapEmptyFieldsOf(list, item);
  return { ...(empty.length > 0 ? { emptyFields: empty } : {}), ...(ai.length > 0 ? { aiFields: ai } : {}) };
}

/**
 * What the map holds of a part request's parts (item 153, PR 2), for "<map-so-far>": every item with its id, marked hers when
 * the BCBA typed or changed it, each part marked approved when the BCBA approved it; and of the risks' request, the behaviors it may name,
 * by id and name. Null when the map holds nothing of them.
 */
export function mapSoFarForPrompt(data: WithCaseMap, parts: readonly MapPartId[]): string | null {
  const out: Record<string, unknown> = {};
  for (const part of parts) {
    const content = currentContent(storedPart(data, part));
    const groups = part === "behaviors" ? (content.groups ?? []) : [];
    if (content.items.length === 0 && groups.length === 0) continue;
    const approved = mapPartView(data, part).status === "approved";
    const mark = (items: StoredItem[], collection: MapCollection) =>
      items.map((item) => ({ ...(valuesOnly(item) as Record<string, unknown>), ...(typeof item.editedAt === "string" ? { hers: true } : {}), ...emptyFieldsMark(part, collection, item, approved) }));
    out[part] = { ...(approved ? { approved: true } : {}), items: mark(content.items, "items"), ...(groups.length > 0 ? { groups: mark(groups, "groups") } : {}) };
  }
  if (parts.includes("risks") && !parts.includes("behaviors")) {
    const behaviors = currentContent(storedPart(data, "behaviors")).items;
    if (behaviors.length > 0) out.behaviors = { items: behaviors.map((item) => valuesOnly({ id: item.id, name: item.name })) };
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/** The facts the behaviors request builds on: the settings with their ids, and the caregivers' roles. */
export function mapFactsForPrompt(data: WithCaseMap): { text: string; settingIds: Set<string> } {
  const settings = mapPartView(data, "settings").items as unknown as Array<Record<string, unknown> & { id: string }>;
  const caregivers = mapPartView(data, "caregivers").items as unknown as Array<Record<string, unknown> & { id: string }>;
  const text = JSON.stringify({ settings: valuesOnly(settings.map(({ id, name, kind, evidence }) => ({ id, name, kind, evidence }))), caregivers: valuesOnly(caregivers.map(({ id, role }) => ({ id, role }))) });
  return { text, settingIds: new Set(settings.map((setting) => setting.id)) };
}

/** Every id an item of these parts has had, for the answers' keys to reuse (D5). */
export function partsWithVersions(data: WithCaseMap): Set<MapPartId> {
  return new Set(MAP_PARTS.filter((part) => storedPart(data, part).versions.length > 0));
}


/* The AI's plan (the Plan step, PR 2): saving a proposal, the review record, and what the prompts send */

/** A plan item the AI proposed and the BCBA has not decided or touched: what a new proposal may replace. */
export function isUndecidedAi(item: Record<string, unknown>): boolean {
  return (item.decision === undefined || item.decision === "proposed") && item.by !== "her" && typeof item.editedAt !== "string";
}

/**
 * One part of a plan answer: its items with their keys, which of the part's undecided AI items
 * this write replaces (`owns`), ids it may write over though the BCBA decided them (an item
 * "Cambio" on an item unchanged since it started), and whether an incoming item named as an
 * undecided item of the AI that stays takes its place and id (`matchUndecided`: a block
 * "Cambio", which changes only what it returns).
 */
export interface PlanAnswerPart {
  items: AnswerItem[];
  owns?: (item: StoredItem) => boolean;
  overwrite?: ReadonlySet<string>;
  matchUndecided?: boolean;
  /**
   * The BCBA's items with empty fields (`emptyFieldsOf`; item 157), as they still are when the answer saves: an incoming item under one
   * of these ids, or named as one of them, fills only that item's empty fields.
   */
  fill?: ReadonlySet<string>;
  /** A "Cambio" on an item the BCBA owns (added, edited or accepted): it keeps the BCBA's title word for word, and stays the BCBA's (`by`, `editedAt`). */
  keepOwner?: boolean;
}

/**
 * The BCBA's item, finished by the AI (item 157, the generalization of 2026-12-04's named programs): only its empty fields
 * (`emptyFieldsOf`) take the AI's values; every field the BCBA filled stays byte for byte, and so do the BCBA's decision, `by` and
 * `editedAt` (D1). Each field filled is recorded in `aiFilled`, a proposal of its own the BCBA accepts, edits or removes. Null when
 * the answer fills nothing.
 */
function filledItem(part: FillPart, original: StoredItem, incoming: Record<string, unknown>): StoredItem | null {
  const filled: Record<string, unknown> = {};
  for (const field of emptyFieldsOf(part, original as Record<string, unknown>)) {
    if (!emptyPlanField(field, incoming[field])) filled[field] = incoming[field];
  }
  if (Object.keys(filled).length === 0) return null;
  const before = Array.isArray(original.aiFilled) ? (original.aiFilled as string[]) : [];
  return { ...original, ...filled, aiFilled: [...new Set([...before, ...Object.keys(filled)])] } as StoredItem;
}

/**
 * What names a plan item for matching: a strategy's name, a program's or goal's title, and a
 * management entry's place: its block and unit (its behaviors, or its group), or its block's
 * Positive paragraph. A block has one entry per unit (review of PR 2, finding 3).
 */
export const nameOfPlanItem = (part: PlanPartId, item: Record<string, unknown>): string => {
  if (part === "interventions") {
    if (typeof item.function !== "string") return "";
    if (item.kind === "positive") return item.function + "|positive";
    const unit = typeof item.groupId === "string" ? "group:" + item.groupId : Array.isArray(item.behaviorIds) ? [...(item.behaviorIds as string[])].sort().join(",") : "";
    return unit === "" ? "" : item.function + "|" + unit;
  }
  const field = part === "strategies" ? item.name : part === "programs" || part === "caregiverGoals" ? item.title : null;
  return typeof field === "object" && field !== null && typeof (field as { value?: unknown }).value === "string" ? normalizeName((field as { value: string }).value) : "";
};
const normalizeName = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The plan's parts in the order a proposal saves them: the strategies first, so the entries can name them by id. */
const PLAN_SAVE_ORDER: readonly PlanPartId[] = ["strategies", "programs", "interventions", "glossary", "caregiverGoals", "abcExamples"];

/**
 * Saves a plan answer as new versions of its parts (D1, D2, D4, D8, D18). For each part:
 * - every item the BCBA accepted, rejected, added or edited is kept as it is (the BCBA's decision is never
 *   written over), except an id named in \`overwrite\` (the BCBA "Cambio" on that item);
 * - the AI's undecided items the write \`owns\` are replaced by the new proposals (earlier
 *   versions keep them); those it does not own stay;
 * - an incoming item under the id of an undecided item of the part takes its place and id
 *   (a replacement stub filled, a change); one with the name of an item the BCBA kept is that item
 *   (its key maps to its id, nothing added); one with the name of an item the BCBA rejected is left
 *   out and recorded (D4: "do not propose again");
 * - an incoming item under an id named in `fill` (the BCBA's program named but not developed) fills
 *   only that program's empty fields, as a proposal; the BCBA's title and what the BCBA wrote stay;
 * - every other item gets a new id from code; every item is proposed, by the AI.
 * Links go from keys to ids: an entry's \`strategyKeys\` become \`strategyIds\`. A glossary
 * entry records the fingerprint of the strategy it was written from. The new version is "ai"
 * when the part had none, "update" otherwise; a part whose content would not change gets none.
 */
export function applyPlanAnswer<D extends WithCaseMap>(
  data: D,
  parts: Partial<Record<PlanPartId, PlanAnswerPart>>,
  record: MapExtractionRecord,
  now: string,
): { data: D; written: PlanPartId[]; ids: Map<string, string>; problems: string[] } {
  let next = data;
  const written: PlanPartId[] = [];
  const ids = new Map<string, string>();
  const problems = [...record.problems];
  for (const part of PLAN_SAVE_ORDER) {
    const answer = parts[part];
    if (!answer) continue;
    const stored = storedPart(next, part);
    const content = currentContent(stored);
    const everIds = new Set(stored.versions.flatMap((version) => version.content.items.map((item) => item.id)));
    let max = 0;
    for (const id of everIds) {
      const match = new RegExp("^" + PLAN_ID_PREFIX[part] + "-(\\d+)$").exec(id);
      if (match) max = Math.max(max, Number(match[1]));
    }
    const newId = () => PLAN_ID_PREFIX[part] + "-" + ++max;
    const owns = answer.owns ?? (() => false);
    const overwrite = answer.overwrite ?? new Set<string>();
    const items: StoredItem[] = content.items.filter((item) => !(isUndecidedAi(item) && owns(item)));
    const keptNames = new Map(items.filter((item) => !isUndecidedAi(item) && item.decision !== "rejected").map((item) => [nameOfPlanItem(part, item), item.id]));
    const undecidedNames = new Map(answer.matchUndecided ? items.filter((item) => isUndecidedAi(item)).map((item) => [nameOfPlanItem(part, item), item.id]) : []);
    // A management entry the BCBA rejected is no name to leave out: its unit still needs an entry (its words go as "do not propose again").
    const rejectedNames = new Set(part === "interventions" ? [] : content.items.filter((item) => item.decision === "rejected").map((item) => nameOfPlanItem(part, item)));
    keptNames.delete("");
    undecidedNames.delete("");
    rejectedNames.delete("");
    const strategies = part === "glossary" ? currentContent(storedPart(next, "strategies")).items : [];
    for (const raw of answer.items) {
      const { key, strategyKeys, ...rest } = raw as AnswerItem & { strategyKeys?: unknown };
      const item: Record<string, unknown> = { ...(rest as Record<string, unknown>), decision: "proposed", decidedAt: null, by: "ai" };
      delete item.editedAt;
      delete item.id;
      if (Array.isArray(strategyKeys)) item.strategyIds = [...new Set(strategyKeys.map((strategyKey) => ids.get("strategies:" + String(strategyKey)) ?? String(strategyKey)))].filter((id) => MAP_ITEM_ID.test(id));
      if (part === "glossary") {
        const strategy = strategies.find((candidate) => candidate.id === item.strategyId);
        item.writtenFrom = strategy ? strategyFingerprint(strategy as Parameters<typeof strategyFingerprint>[0]) : null;
      }
      const incomingName = nameOfPlanItem(part, item);
      // A block "Cambio": an item it returns under a new key, named as an undecided item of the AI, is that item.
      const target = content.items.some((candidate) => candidate.id === key) ? String(key) : (undecidedNames.get(incomingName) ?? String(key));
      if (target !== key) undecidedNames.delete(incomingName);
      const at = items.findIndex((candidate) => candidate.id === target);
      const original = content.items.find((candidate) => candidate.id === target);
      // The BCBA's item with empty fields, under its id or named as it (an entry for the BCBA's unit, a program under the BCBA's title): filled.
      const fillTarget = original ? target : incomingName !== "" ? keptNames.get(incomingName) : undefined;
      const fillAt = fillTarget !== undefined && answer.fill?.has(fillTarget) && isFillPart(part) ? items.findIndex((candidate) => candidate.id === fillTarget) : -1;
      if (fillAt >= 0) {
        // Its empty fields only, never the BCBA's name or title or what the BCBA wrote.
        // Read against the BCBA's item as stored, so a later item under the same key in the answer replaces an earlier one's fill.
        const developed = filledItem(part as FillPart, content.items.find((candidate) => candidate.id === fillTarget) ?? items[fillAt], item);
        // A fill that breaks the part's limits is left out alone: the BCBA's item stays as it was, and the rest of the part is saved (review of item 157, S4).
        if (developed && !ITEM_SCHEMAS[part].safeParse(developed).success) problems.push(part + ": what the AI filled in " + fillTarget + " does not fit the plan's limits, so that item was left as it was.");
        else if (developed) items[fillAt] = developed;
        ids.set(part + ":" + key, fillTarget!);
        continue;
      }
      if (original && (isUndecidedAi(original) || overwrite.has(target))) {
        // The item it replaces, in place (a stub filled, a change the BCBA asked for). A Cambio on the BCBA's keeps the BCBA's title and stays the BCBA's.
        const owner = answer.keepOwner && !isUndecidedAi(original) ? { ...(original.title !== undefined ? { title: original.title } : {}), by: original.by, ...(typeof original.editedAt === "string" ? { editedAt: original.editedAt } : {}) } : {};
        // A field the BCBA removed stays removed after a Cambio: no later proposal fills it again (review of item 157, S5).
        const declined = Array.isArray(original.aiDeclined) && original.aiDeclined.length > 0 ? { aiDeclined: [...(original.aiDeclined as string[])] } : {};
        const replaced = { id: target, ...item, ...owner, ...declined } as StoredItem;
        if (at >= 0) items[at] = replaced;
        else items.push(replaced);
        ids.set(part + ":" + key, target);
        continue;
      }
      const name = incomingName;
      if (original || (name !== "" && keptNames.has(name))) {
        // The BCBA's already (accepted, edited, added): the proposal is that item; nothing is written over.
        ids.set(part + ":" + key, original?.id ?? keptNames.get(name)!);
        continue;
      }
      if (name !== "" && rejectedNames.has(name)) {
        problems.push(part + ': "' + name + '" was proposed again though the BCBA rejected it, and was left out.');
        continue;
      }
      const id = newId();
      ids.set(part + ":" + key, id);
      items.push({ id, ...item } as StoredItem);
    }
    let nextContent: Content = { ...content, items };
    if (!CONTENT_SCHEMAS[part].safeParse(nextContent).success) {
      const fits = nextContent.items.filter((item) => {
        const ok = ITEM_SCHEMAS[part].safeParse(item).success;
        if (!ok && isUndecidedAi(item)) problems.push(part + ": " + item.id + " does not fit the plan's limits and was left out.");
        return ok || !isUndecidedAi(item);
      });
      nextContent = { ...nextContent, items: fits.slice(0, PLAN_PART_LIMITS[part]) };
    }
    if (JSON.stringify(nextContent) === JSON.stringify(content)) continue;
    if (!CONTENT_SCHEMAS[part].safeParse(nextContent).success) {
      problems.push(part + ": the AI's content does not fit the plan's limits, so this part was left as it was.");
      continue;
    }
    const number = nextNumber(stored);
    const version: StoredMapVersion = {
      number,
      kind: stored.versions.length > 0 ? "update" : "ai",
      createdAt: now,
      ...(currentPartVersion(stored) ? { basedOn: currentPartVersion(stored)!.number } : {}),
      extraction: record.id,
      content: nextContent,
    };
    next = withPart(next, part, { ...stored, versions: [...stored.versions, version], currentVersion: number });
    written.push(part);
  }
  next = appendMapExtraction(next, { ...record, problems });
  return { data: next, written, ids, problems };
}

/**
 * One part of a focused plan answer (item 157, PR 3): its items with their keys, and the items the request may change, each with the
 * fields its action may touch and the item as it was when the request started. `addNew`: a view's correction may add an item the
 * BCBA's correction asks for, a proposal of the AI's (null: an item request, which adds nothing).
 */
export interface PlanFocusPart {
  items: AnswerItem[];
  targets: ReadonlyMap<string, { fields: readonly string[]; before: string }>;
  addNew: ((item: Record<string, unknown>) => boolean) | null;
}

/**
 * Saves a focused plan answer (Complete or Correct; item 157, PR 3) as new versions of its parts:
 * - an incoming item under the id of a target (or named as one, or, in the glossary, for its strategy) changes only that item's
 *   fields the action may touch, and only while the item is exactly as it was when the request started (her edit or decision wins);
 * - in an item of hers, each field changed joins `aiFilled` again, for her to keep or remove, and her decision stays (D1); an item of
 *   the AI's she accepted as it was is a proposal again (D3, confirmed before the request started);
 * - a view's correction adds what it asks for as new proposals of the AI's; an item named as one she rejected is left out (D4).
 */
export function applyPlanFocus<D extends WithCaseMap>(data: D, parts: Partial<Record<PlanPartId, PlanFocusPart>>, record: MapExtractionRecord, now: string): { data: D; written: PlanPartId[]; changed: number; problems: string[] } {
  let next = data;
  const written: PlanPartId[] = [];
  const ids = new Map<string, string>();
  const problems = [...record.problems];
  let changedCount = 0;
  for (const part of PLAN_SAVE_ORDER) {
    const answer = parts[part];
    if (!answer || !isFillPart(part)) continue;
    const stored = storedPart(next, part);
    const content = currentContent(stored);
    const items: StoredItem[] = [...content.items];
    let max = 0;
    for (const version of stored.versions)
      for (const item of version.content.items) {
        const match = new RegExp("^" + PLAN_ID_PREFIX[part] + "-(\\d+)$").exec(item.id);
        if (match) max = Math.max(max, Number(match[1]));
      }
    const rejectedNames = new Set(part === "interventions" ? [] : content.items.filter((item) => item.decision === "rejected").map((item) => nameOfPlanItem(part, item)));
    rejectedNames.delete("");
    const strategies = part === "glossary" ? currentContent(storedPart(next, "strategies")).items : [];
    // The snapshots were taken from the plan as shown (planView), so each target is compared in that same shape.
    const shown = planView(next).parts[part].items as unknown as Array<{ id: string }>;
    for (const raw of answer.items) {
      const { key, strategyKeys, ...rest } = raw as AnswerItem & { strategyKeys?: unknown };
      const incoming: Record<string, unknown> = { ...(rest as Record<string, unknown>) };
      if (Array.isArray(strategyKeys)) incoming.strategyIds = [...new Set(strategyKeys.map((strategyKey) => ids.get("strategies:" + String(strategyKey)) ?? String(strategyKey)))].filter((id) => MAP_ITEM_ID.test(id));
      const name = nameOfPlanItem(part, incoming);
      const targetId = answer.targets.has(String(key))
        ? String(key)
        : [...answer.targets.keys()].find((id) => {
            const held = items.find((item) => item.id === id);
            if (!held) return false;
            if (part === "glossary") return held.strategyId === incoming.strategyId;
            return name !== "" && nameOfPlanItem(part, held) === name;
          });
      if (targetId !== undefined) {
        ids.set(part + ":" + key, targetId);
        const at = items.findIndex((item) => item.id === targetId);
        const target = answer.targets.get(targetId)!;
        if (at < 0 || JSON.stringify(shown.find((item) => item.id === targetId)) !== target.before) {
          problems.push(part + ": " + targetId + " changed while the AI worked, so it was left as you left it.");
          continue;
        }
        const original = items[at];
        const updated: StoredItem = { ...original };
        const changed: string[] = [];
        for (const field of target.fields) {
          const value = incoming[field];
          if (!(field in incoming) || emptyPlanField(field, value)) continue;
          if (JSON.stringify(valuesOnly(value)) === JSON.stringify(valuesOnly(original[field]))) continue;
          updated[field] = value;
          changed.push(field);
        }
        if (changed.length === 0) continue;
        if (isHerPlanItem(original as Record<string, unknown>)) {
          const filled = Array.isArray(original.aiFilled) ? (original.aiFilled as string[]) : [];
          const declined = (Array.isArray(original.aiDeclined) ? (original.aiDeclined as string[]) : []).filter((field) => !changed.includes(field));
          updated.aiFilled = [...new Set([...filled, ...changed])];
          if (declined.length > 0) updated.aiDeclined = declined;
          else delete updated.aiDeclined;
        } else if (acceptedAsItWas(original as Record<string, unknown>)) {
          // Confirmed before the request started (D3): what the AI changed makes the item its proposal again.
          updated.decision = "proposed";
          updated.decidedAt = null;
        }
        if (part === "glossary") {
          const strategy = strategies.find((candidate) => candidate.id === updated.strategyId);
          updated.writtenFrom = strategy ? strategyFingerprint(strategy as Parameters<typeof strategyFingerprint>[0]) : null;
        }
        if (!ITEM_SCHEMAS[part].safeParse(updated).success) {
          problems.push(part + ": what the AI wrote in " + targetId + " does not fit the plan's limits, so that item was left as it was.");
          continue;
        }
        items[at] = updated;
        changedCount++;
        continue;
      }
      // An item the plan already holds by that name (a shared strategy of another block, say) keeps its id, and is left as it is.
      const named = name === "" ? undefined : content.items.find((item) => item.decision !== "rejected" && nameOfPlanItem(part, item) === name);
      if (named) {
        ids.set(part + ":" + key, named.id);
        continue;
      }
      if (!answer.addNew || content.items.some((item) => item.id === key) || !answer.addNew(incoming)) {
        problems.push(part + ": the answer returned an item that was not asked for, and it was left out.");
        continue;
      }
      if (name !== "" && content.items.some((item) => item.decision !== "rejected" && nameOfPlanItem(part, item) === name)) {
        problems.push(part + ': "' + name + '" is already in the plan, so it was not added again.');
        continue;
      }
      if (name !== "" && rejectedNames.has(name)) {
        problems.push(part + ': "' + name + '" was proposed again though the BCBA rejected it, and was left out.');
        continue;
      }
      const id = PLAN_ID_PREFIX[part] + "-" + ++max;
      ids.set(part + ":" + key, id);
      const added: Record<string, unknown> = { id, ...incoming, decision: "proposed", decidedAt: null, by: "ai" };
      if (part === "glossary") {
        const strategy = strategies.find((candidate) => candidate.id === added.strategyId);
        added.writtenFrom = strategy ? strategyFingerprint(strategy as Parameters<typeof strategyFingerprint>[0]) : null;
      }
      if (!ITEM_SCHEMAS[part].safeParse(added).success) {
        problems.push(part + ": an item the AI added does not fit the plan's limits and was left out.");
        continue;
      }
      items.push(added as StoredItem);
      changedCount++;
    }
    const nextContent: Content = { ...content, items };
    if (JSON.stringify(nextContent) === JSON.stringify(content)) continue;
    if (!CONTENT_SCHEMAS[part].safeParse(nextContent).success) {
      problems.push(part + ": the AI's content does not fit the plan's limits, so this part was left as it was.");
      continue;
    }
    const number = nextNumber(stored);
    const version: StoredMapVersion = {
      number,
      kind: stored.versions.length > 0 ? "update" : "ai",
      createdAt: now,
      ...(currentPartVersion(stored) ? { basedOn: currentPartVersion(stored)!.number } : {}),
      extraction: record.id,
      content: nextContent,
    };
    next = withPart(next, part, { ...stored, versions: [...stored.versions, version], currentVersion: number });
    written.push(part);
  }
  next = appendMapExtraction(next, { ...record, problems });
  return { data: next, written, changed: changedCount, problems };
}

const PlanFindingSchema = z.union([
  z.strictObject({ kind: z.literal("clash"), behaviorId: ItemIdSchema, itemIds: z.array(ItemIdSchema).max(20), why: z.string().max(T.text) }),
  z.strictObject({ kind: z.literal("not-equivalent"), function: z.enum(FUNCTION_NAMES), itemIds: z.array(ItemIdSchema).max(20), why: z.string().max(T.text) }),
  z.strictObject({ kind: z.literal("aversive"), itemId: ItemIdSchema, procedure: z.string().max(T.text), why: z.string().max(T.text) }),
  z.strictObject({ kind: z.literal("safety-missing"), behaviorId: ItemIdSchema, itemId: ItemIdSchema.nullable(), why: z.string().max(T.text) }),
]);
const PlanReviewRecordSchema = z.looseObject({
  at: z.string().max(64),
  review: z.looseObject({
    status: z.enum(["done", "failed"]),
    failure: z.string().max(64).nullable(),
    fingerprints: z.record(ItemIdSchema, z.string().max(16)),
    findings: z.array(z.unknown()).max(240),
  }),
});

/** The newest review of the plan (D19), or null when none ran; a finding in a shape this version does not know is left out. */
export function planReviewView(data: WithCaseMap): PlanReviewView | null {
  const extractions = data.caseMap?.extractions ?? [];
  for (let index = extractions.length - 1; index >= 0; index--) {
    if (extractions[index].kind !== "plan-review") continue;
    const read = PlanReviewRecordSchema.safeParse(extractions[index]);
    if (!read.success) continue;
    const { review, at } = read.data;
    const findings = review.findings.flatMap((finding) => {
      const parsed = PlanFindingSchema.safeParse(finding);
      return parsed.success ? [parsed.data as PlanReviewFinding] : [];
    });
    return { at, status: review.status, failure: review.failure, fingerprints: { ...review.fingerprints }, findings };
  }
  return null;
}

/** Why the newest programs proposal proposed fewer programs than the target, as the AI said; null when it did not say. */
export function planShortfallOf(data: WithCaseMap): string | null {
  const extractions = data.caseMap?.extractions ?? [];
  for (let index = extractions.length - 1; index >= 0; index--) {
    const record = extractions[index] as { kind: string; shortfall?: unknown };
    if (record.kind !== "plan-programs") continue;
    return typeof record.shortfall === "string" && record.shortfall.trim() !== "" ? record.shortfall.slice(0, T.text) : null;
  }
  return null;
}

/** The map parts the plan's requests send (D6): each with whether the BCBA approved it, and its items (values only) with their ids. */
/**
 * The BCBA's answers to the open items (item 155), for a prompt that reads the map: each question with the BCBA's answer, and the value it
 * is about. Only answers kept on their item: one written into the map is in its part already, and one written into the client
 * sheet is a name. An item the BCBA marked as not applying says so; one the BCBA keeps for later is still open, so it is not sent.
 */
export function herAnswers(data: WithCaseMap): Array<{ question: string; answer: string; about?: string }> {
  const stored = currentPartVersion(storedPart(data, "openItems"));
  if (!stored) return [];
  return stored.content.items.flatMap((raw) => {
    const item = openItemDisplay(raw);
    // An answer written into the map or the client sheet is already there, as the BCBA's, where a later edit of the BCBA's wins (review of
    // item 155, S5); a name is not sent as an answer at all (N7).
    // An item about the client's name is never sent, whatever its answer (a name the BCBA typed, a full name refused: check of fa4f977).
    if (!item.done || !item.answer || item.answer.kind === "later" || item.answer.wrote !== null || item.aboutName) return [];
    const answer = item.answer.kind === "not-applicable" ? "Does not apply." : item.answer.value;
    return [{ question: item.question, answer, ...(item.target ? { about: `${item.target.part}.${item.target.field}` } : {}) }];
  });
}

const PLAN_MAP_PARTS: readonly MapPartId[] = ["client", "caregivers", "settings", "deficits", "strengths", "behaviors", "risks", "facts"];

export function mapForPlanPrompt(data: WithCaseMap): string {
  const out: Record<string, unknown> = {};
  for (const part of PLAN_MAP_PARTS) {
    const view = mapPartView(data, part);
    const stored = currentPartVersion(storedPart(data, part));
    if (!stored || stored.content.items.length === 0) continue;
    out[part] = {
      approved: view.status === "approved",
      items: valuesOnly(stored.content.items),
      ...(part === "behaviors" && (stored.content.groups ?? []).length > 0 ? { groups: valuesOnly(stored.content.groups) } : {}),
    };
  }
  const answers = herAnswers(data);
  if (answers.length > 0) out.herAnswers = answers;
  return JSON.stringify(out);
}

/** Plan items as a prompt sends them: values only, with their ids, and whether the BCBA accepted each. */
export function planItemsForPrompt(items: readonly Record<string, unknown>[]): unknown[] {
  return items.map((item) => {
    const { decision, decidedAt: _decidedAt, by, editedAt: _editedAt, writtenFrom: _writtenFrom, aiFilled: _aiFilled, aiDeclined: _aiDeclined, ...rest } = item;
    void _aiFilled;
    void _aiDeclined;
    void _decidedAt;
    void _editedAt;
    void _writtenFrom;
    return { ...(valuesOnly(rest) as Record<string, unknown>), status: decision === "accepted" ? (by === "her" ? "written by her" : "accepted") : decision === "rejected" ? "rejected" : "proposed" };
  });
}

/**
 * What a section request's block reads (the Plan step's PR 4): the BCBA's accepted plan, and the approved behaviors' names, which head
 * the plan's function blocks. Nothing else of the map: what is not sent is not even de-identified, so the screen before each send
 * lists only values that leave (review of PR 4, M1).
 */
export function planBlockInput(data: WithCaseMap): PlanBlockInput {
  const view = mapPartView(data, "behaviors");
  const approved = view.status === "approved" && view.approvedVersion !== null;
  const behaviors = approved ? { version: view.approvedVersion!, names: view.items.map((item) => ({ id: item.id, name: (item as { name?: { value: string } | null }).name?.value.trim() ?? "" })) } : null;
  const plan = planView(data);
  // Sections 13 and 21 only (T6; planBlockSent keeps them for their own section): the approved behaviors' functions, the BCBA
  // accepted ABC examples of those behaviors, and the BCBA's weekly hours as the number the app reads.
  const functions = approved
    ? view.items.map((item) => {
        const fn = (item as { function?: { primary?: string[]; secondary?: string[] } }).function;
        return { id: item.id, primary: [...(fn?.primary ?? [])], secondary: [...(fn?.secondary ?? [])] };
      })
    : [];
  const known = new Set(view.items.map((item) => item.id));
  const text = (claim: { value: string } | null | undefined) => claim?.value.trim() ?? "";
  // Where an example's parts were taken from, by the app's own ids only (review of T6, M1): a ref id the AI wrote that is not one
  // of the case's sources or a report section (a title, say, which may hold a name once restored) is left out, never sent.
  const sourceIds = new Set(((data as { sources?: ReadonlyArray<{ id: string }> }).sources ?? []).map((source) => source.id));
  const sectionIds = new Set<string>(REPORT_SECTIONS.map((section) => section.id));
  const fromOf = (claims: ReadonlyArray<{ refs?: ReadonlyArray<{ kind: string; sourceId?: string; sectionId?: string }> } | null>) => [
    ...new Set(
      claims.flatMap((claim) =>
        (claim?.refs ?? []).flatMap((ref) =>
          ref.kind === "source" && ref.sourceId && sourceIds.has(ref.sourceId)
            ? [`source ${ref.sourceId}`]
            : ref.kind === "section" && ref.sectionId && sectionIds.has(ref.sectionId)
              ? [`the BCBA's section ${ref.sectionId}`]
              : ref.kind === "note" || ref.kind === "notes"
                ? ["the BCBA's session notes"]
                : [],
        ),
      ),
    ),
  ];
  const abcPart = plan.parts.abcExamples;
  const examples = approved
    ? abcPart.items
        .filter((item) => isAccepted(item) && known.has(item.behaviorId) && text(item.antecedent) !== "" && text(item.response) !== "" && text(item.consequence) !== "")
        .map((item) => ({ id: item.id, behaviorId: item.behaviorId, antecedent: text(item.antecedent), response: text(item.response), consequence: text(item.consequence), from: fromOf([item.antecedent, item.response, item.consequence]) }))
    : [];
  const inputs = plan.parts.planInputs;
  return {
    behaviors,
    plan: blockPlanOf(plan),
    functions,
    abc: { version: abcPart.currentVersion, examples },
    weeklyHours: { version: inputs.currentVersion, hours: weeklyHours(inputs.items[0]?.weeklyHours?.value) },
  };
}

/** The accepted plan as the block gets it: values only, and the undecided items counted (proposal §4.6). */
export function blockPlanOf(plan: PlanView): BlockPlan {
  const hasItems = BLOCK_PLAN_PARTS.some((part) => plan.parts[part].items.length > 0);
  if (!hasItems) return { started: false };
  const accepted = acceptedPlan(plan);
  const text = (claim: { value: string } | null | undefined) => claim?.value.trim() ?? "";
  const parameters = (list: ReadonlyArray<{ label: string; value: { value: string } | null; unit: string }>) => list.map((parameter) => ({ label: parameter.label, value: text(parameter.value), unit: parameter.unit }));
  const versions: Partial<Record<BlockPlanPart, number>> = {};
  for (const part of BLOCK_PLAN_PARTS) {
    const current = plan.parts[part].currentVersion;
    if (current !== null) versions[part] = current;
  }
  return {
    started: true,
    versions,
    strategies: accepted.strategies.map((strategy) => ({ id: strategy.id, name: text(strategy.name) || strategy.id, kind: strategy.kind, functions: [...strategy.functions], parameters: parameters(strategy.parameters) })),
    management: accepted.management.map((entry) => ({ function: entry.function, kind: entry.kind, behaviorIds: [...entry.behaviorIds], groupId: entry.groupId, strategyIds: [...entry.strategyIds] })),
    programs: accepted.programs.map((program) => ({ id: program.id, title: text(program.title) || program.id, kind: program.kind, function: program.function, area: program.area, parameters: parameters(program.parameters) })),
    glossary: accepted.glossary.map((entry) => entry.strategyId),
    caregiverGoals: accepted.caregiverGoals.map((goal) => ({ id: goal.id, kind: goal.kind, title: text(goal.title) || goal.id, procedure: text(goal.procedure), baselinePercent: text(goal.baselinePercent) })),
    undecided: undecidedCount(plan),
  };
}

/**
 * The plan parts whose accepted items changed since a section version was drafted (D27 and §8 row 4 of the Plan step
 * proposal): what the block sends of each part now, against what the version recorded in `mapUsed`. A part recorded with
 * the fingerprint of what was sent (since the review of PR 4, S1) is compared by it, since plan versions change in place
 * while the BCBA edits; an older record is read again at its version number; a part not recorded was empty then. Only what
 * the block sends counts: a new proposal the BCBA has not decided changes nothing. A version with no `mapUsed` was drafted
 * before the plan was sent (review of PR 4, N3): it is not marked.
 */
export function planChangedSince(data: WithCaseMap, mapUsed: ReadonlyArray<{ part: string; version: number; sent?: string }> | undefined): BlockPlanPart[] {
  if (!mapUsed) return [];
  const now = blockPlanOf(planView(data));
  let then: WithCaseMap | null = null;
  const before = (): BlockPlan => {
    if (!then) {
      then = data;
      for (const part of BLOCK_PLAN_PARTS) {
        const recorded = mapUsed.find((entry) => entry.part === part)?.version;
        const stored = storedPart(then, part);
        if (recorded !== undefined && stored.versions.some((version) => version.number === recorded)) then = setMapPartVersion(then, part, recorded) ?? then;
        else then = withPart(then, part, { ...stored, versions: [], currentVersion: null } as StoredMapPart);
      }
    }
    return blockPlanOf(planView(then));
  };
  const field = (plan: BlockPlan, part: BlockPlanPart) => (plan.started ? JSON.stringify(plan[BLOCK_FIELD[part]]) : "[]");
  return BLOCK_PLAN_PARTS.filter((part) => {
    const recorded = mapUsed.find((entry) => entry.part === part);
    if (recorded?.sent) return recorded.sent !== sentFingerprint(now, part);
    if (!recorded) return sentFingerprint(now, part) !== sentFingerprint({ started: false }, part);
    return field(before(), part) !== field(now, part);
  });
}

/**
 * For Assessments Conducted and Summary and Recommendations (T6): whether what the section's own inputs send now (the accepted ABC
 * examples and the functions; the hours and the program counts) differs from what a version recorded. A version with no record of
 * them is not marked. A version whose record has no entry for them was drafted before the case had any (no ABC examples, no weekly
 * hours: the entry is left out, as its version would be 0): it is marked once they are there.
 */
export function sectionInputsChangedSince(data: WithCaseMap, mapUsed: ReadonlyArray<{ part: string; version: number; sent?: string }> | undefined, section: number): SectionInputPart[] {
  if (!mapUsed) return [];
  const now = sectionInputFingerprint(planBlockInput(data), section);
  if (!now) return [];
  const recorded = mapUsed.find((entry) => entry.part === "abcExamples" || entry.part === "planInputs");
  if (!recorded) return now.present ? [now.part] : [];
  if (!recorded.sent) return [];
  return now.part === recorded.part && now.sent !== recorded.sent ? [now.part] : [];
}
