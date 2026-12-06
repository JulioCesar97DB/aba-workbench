/*
 * The case map (step 1 of the AI knowledge plan, owner's decisions D1-D35 of 2026-11-23):
 * one structured record of the case, kept inside aba-case.json (schema version 4), made
 * of parts that each keep their own history like a section's versions. The AI drafts it
 * (from a later pull request on); the BCBA corrects and approves it part by part. Plain data
 * and plain functions only, shared by the main process (which keeps it in the case's data
 * file, src/main/case-map.ts) and the interface.
 *
 * Every fact-bearing value is a claim: its value, where it came from (refs), what kind of
 * content it is (origin) and the [CHECK: ...] text on it, if any.
 */

import type { DefinitionReviewView } from "./definition-checks.ts";

/** The AI's two requests of a draft (D12): the case facts (with the report on the BCBA's sections), then the behaviors. */
export const MAP_REQUEST_KINDS = ["map-facts", "map-behaviors"] as const;
export type MapRequestKind = (typeof MAP_REQUEST_KINDS)[number];

/*
 * The AI drafts the map by parts (item 153, PR 2; owner's decisions of 2026-12-04): one request per part of the map, up to
 * MAP_CONCURRENCY at a time, each asking only for what the part is missing. A part request is one of the two request kinds above
 * (its schema and checks), cut down to the lists of its part.
 */

/** The part requests, in the order a whole-map run starts them: the settings first (the behaviors name them), the behaviors next (the longest). */
export const MAP_UNITS = ["settings", "behaviors", "deficits", "caregivers", "client", "strengths", "facts", "report", "risks"] as const;
export type MapUnitId = (typeof MAP_UNITS)[number];

export function isMapUnitId(value: unknown): value is MapUnitId {
  return typeof value === "string" && (MAP_UNITS as readonly string[]).includes(value);
}

/** How many part requests run at a time (owner's decision 1, 2026-12-04). A rate limit lowers it for the rest of that run. */
export const MAP_CONCURRENCY = 3;

/**
 * What each part request is: its request kind (schema, rules and checks), the lists of the answer it returns (open items always
 * come too, joined to the saved ones), the parts it fills, and the part requests of the same run it waits for. Every
 * part reads all the case's documents (or the one the BCBA chose): on invented case B, cutting them by type lost a third of the
 * deficits' evidence (the interview, the observations), the settings' CDE and the client's age from the Vineland; and the
 * documents are the cached prefix every request of the case shares, so each part reads them from the cache.
 */
export interface MapUnitSpec {
  kind: MapRequestKind;
  lists: readonly string[];
  parts: readonly MapPartId[];
  after: readonly MapUnitId[];
  /** About how long the part takes, in seconds, measured on the real run of 2026-12-04 on invented case B (the report and the risks alone: not measured); the time estimate starts from it. */
  seconds: number;
}

export const MAP_UNIT_SPECS: Readonly<Record<MapUnitId, MapUnitSpec>> = {
  client: { kind: "map-facts", lists: ["client"], parts: ["client"], after: [], seconds: 90 },
  caregivers: { kind: "map-facts", lists: ["caregivers"], parts: ["caregivers"], after: [], seconds: 65 },
  settings: { kind: "map-facts", lists: ["settings"], parts: ["settings"], after: [], seconds: 100 },
  deficits: { kind: "map-facts", lists: ["deficits"], parts: ["deficits"], after: [], seconds: 185 },
  strengths: { kind: "map-facts", lists: ["strengths"], parts: ["strengths"], after: [], seconds: 80 },
  facts: { kind: "map-facts", lists: ["facts"], parts: ["facts"], after: [], seconds: 80 },
  report: { kind: "map-facts", lists: ["report"], parts: ["report"], after: [], seconds: 120 },
  // The risks name behaviors, so a whole-map run asks for them with the behaviors, in one request; on the BCBA's own, the risks tab asks for them alone.
  behaviors: { kind: "map-behaviors", lists: ["behaviors", "groups", "risks"], parts: ["behaviors", "risks"], after: ["settings"], seconds: 550 },
  risks: { kind: "map-behaviors", lists: ["risks"], parts: ["risks"], after: ["behaviors"], seconds: 120 },
};

/** The part request each tab of the map offers ("Propose this part with the AI"); open items have none: every part request writes them. */
export const MAP_UNIT_OF_PART: Readonly<Partial<Record<MapPartId, MapUnitId>>> = {
  client: "client",
  caregivers: "caregivers",
  settings: "settings",
  deficits: "deficits",
  strengths: "strengths",
  behaviors: "behaviors",
  risks: "risks",
  facts: "facts",
  report: "report",
};

/** What one run is asked to do: its part requests, and, when the BCBA chose one, the only document they read. */
export interface MapRunRequest {
  units: MapUnitId[];
  onlySourceId: string | null;
  /** One field, one item or the part's AI result (item 157, PR 2): Complete or Correct, one small request. Its unit is the part's. */
  focus?: MapFocus;
}

/**
 * Complete or Correct on the map (item 157, PR 2; the owner's decisions of 5 and 6 Dec 2026):
 * - one field of one item (`itemId` and one field), "Complete this item" (`itemId`, no fields: every field the AI may fill), or the
 *   part's AI result (`itemId` null: Correct only);
 * - "complete" fills empty fields; "correct" applies her correction to fields the AI wrote, pending or kept, and keeps the rest;
 * - never a value of hers, never intensity or the severity level (they are in no list the AI fills).
 * Her correction is sent, de-identified, and never stored.
 */
export interface MapFocus {
  part: MapPartId;
  collection: MapCollection;
  itemId: string | null;
  fields: string[];
  action: "complete" | "correct";
  correction: string | null;
  /** She confirmed a request inside an approved part (D3): the part loses its approval. */
  approvedConfirmed: boolean;
}

/** The longest correction she may send, as a section's request. */
export const MAX_MAP_CORRECTION = 4_000;

/** The part request a focused request is one of: the risks alone, or the behaviors (items and groups); each other part its own. */
export function mapFocusUnit(part: MapPartId): MapUnitId | null {
  if (part === "behaviors") return "behaviors";
  return MAP_UNIT_OF_PART[part] ?? null;
}

/** The lists a focused request's answer holds: only the list of the item asked for (both of the behaviors part for the part's result). */
export function mapFocusLists(focus: Pick<MapFocus, "part" | "collection" | "itemId">): string[] {
  if (focus.part === "behaviors") return focus.itemId === null ? ["behaviors", "groups"] : [focus.collection === "groups" ? "groups" : "behaviors"];
  return [focus.part];
}

/** The 22 sections of the ABA Matrix template, by number: a fact's home section names one (rules/guide.md, the section map). */
export const TEMPLATE_SECTIONS = [
  "Recipient Information",
  "Documents Reviewed",
  "Background Information",
  "Medical Necessity Criteria",
  "Diagnosis Code",
  "Strengths and Weaknesses",
  "Environmental Changes",
  "Maladaptive Behaviors Summary",
  "Replacement Behaviors Summary",
  "Maladaptive Behaviors Info",
  "Replacement Behaviors Info",
  "Skills Acquisition Info",
  "Assessments Conducted",
  "Hypothesis Based Interventions",
  "Interventions",
  "Family/Caregiver Involvement",
  "Generalization and Maintenance",
  "Discharge and Service Fading Plan",
  "Risk Assessment",
  "Crisis Plan",
  "Summary and Recommendations",
  "Consent to Treatment",
] as const;

/** The parts, in the order the screen shows them. */
export const MAP_PARTS = ["client", "caregivers", "settings", "deficits", "strengths", "behaviors", "risks", "facts", "openItems", "report"] as const;
export type MapPartId = (typeof MAP_PARTS)[number];

export function isMapPartId(value: unknown): value is MapPartId {
  return typeof value === "string" && (MAP_PARTS as readonly string[]).includes(value);
}

/** The lists of items a part holds: every part has "items"; the behaviors part also has "groups". */
export type MapCollection = "items" | "groups";

/** How many items each part may hold (D6), and how many groups the behaviors part may. */
export const MAP_PART_LIMITS: Readonly<Record<MapPartId, number>> = {
  client: 1,
  caregivers: 10,
  settings: 20,
  deficits: 20,
  strengths: 60,
  behaviors: 30,
  risks: 40,
  facts: 500,
  openItems: 500,
  report: 200,
};
export const MAX_MAP_GROUPS = 30;
/** Claims in one list (examples, antecedents...), observations of a baseline, scores of a deficit, evidence entries of a function. */
export const MAX_MAP_LIST = 30;
export const MAX_MAP_REFS = 10;
export const MAX_MAP_VERSIONS = 10_000;
/** Characters, by kind of text (D6). */
export const MAP_TEXT_LIMITS = { name: 120, short: 40, quote: 300, text: 1_500, definition: 3_000 } as const;

/** The id prefix of each part's items; the client part has one item, "client". */
export const MAP_ID_PREFIX: Readonly<Record<MapPartId, string>> = {
  client: "client",
  caregivers: "cg",
  settings: "set",
  deficits: "def",
  strengths: "str",
  behaviors: "beh",
  risks: "risk",
  facts: "fact",
  openItems: "oi",
  report: "rep",
};
export const GROUP_ID_PREFIX = "grp";

/** An item's id: "beh-1", "grp-3", "client", or "plan" (the plan's inputs). */
export const MAP_ITEM_ID = /^(client|plan|[a-z]{1,8}-[1-9][0-9]{0,5})$/;

/** The BCBA's five functions, in the order of the BCBA's Hypothesis Based Interventions blocks (D17). */
export const FUNCTION_NAMES = ["tangibles", "attention", "escape", "sensory", "automatic"] as const;
export type FunctionName = (typeof FUNCTION_NAMES)[number];

/** The barrier tags of the BCBA's behavior blocks, a fixed list in ABA Matrix (D18). */
export const BARRIER_TAGS = [
  "safety",
  "communication",
  "social-interaction",
  "following-instructions",
  "learning-and-task-engagement",
  "daily-living-skills",
  "community-participation",
  "transitions-and-flexibility",
  "emotional-regulation",
] as const;
export type BarrierTag = (typeof BARRIER_TAGS)[number];

export const MEASURES = ["frequency", "duration", "latency", "intensity"] as const;
export const SETTING_KINDS = ["home", "school", "community", "clinic", "other"] as const;
export const SETTING_EVIDENCE = ["observed", "reported"] as const;
export const STRENGTH_KINDS = ["strength", "interest", "preference", "reinforcer"] as const;
export const EVIDENCE_TOOLS = ["fast", "mas", "abc", "observation", "interview", "her-section"] as const;
export const OPEN_ITEM_KINDS = ["check", "missing"] as const;
export const REPORT_ITEM_KINDS = ["contradiction", "thread-gap", "payer-gap", "her-text-kept"] as const;
export const ITEM_STATUSES = ["open", "resolved", "dismissed"] as const;
/** Intensity, 1 to 3, the BCBA's only (D19); "" when not rated. */
export const INTENSITIES = ["1", "2", "3"] as const;

/**
 * What kind of content a claim is (D3, and the four kinds of content of rules/assessment.md):
 * - "her": from the BCBA's sections, the BCBA's notes, or what she typed in the map: final;
 * - "extracted": a source states it;
 * - "ai-drafted": written by the AI from cited facts (a definition), for the BCBA to approve;
 * - "hypothesis": a function or a group, with its evidence;
 * - "proposed": a clinical choice that is the BCBA's to make (a barrier tag);
 * - "app": computed by the app from a quoted value (an observation's minutes from its length; review round 2, M5).
 * A kind a newer app writes is kept as it is and shown as "her" would not be: as unknown.
 */
export const ORIGINS = ["her", "extracted", "ai-drafted", "hypothesis", "proposed", "app"] as const;
export type Origin = (typeof ORIGINS)[number];

/**
 * Where a claim came from:
 * - "source": a source of the case, with a verbatim quote;
 * - "section": one of the BCBA's sections, at a version, with a quote;
 * - "note": the BCBA's session notes (the session's start time), with a quote;
 * - "her": she typed or changed it in the map;
 * - "app": computed by the app.
 * A kind a newer app writes is kept as it is.
 */
export interface MapRef {
  kind: string;
  sourceId?: string;
  sectionId?: string;
  version?: number;
  session?: string;
  quote?: string;
  /** How the app checked the quote: "found", "not-found", or "not-checked" for a source with no text (D4; a PDF's text is checked since T9's PR 3). */
  checked?: string;
}

export interface Claim<T = string> {
  value: T;
  refs: MapRef[];
  origin: string;
  /** The [CHECK: ...] text on it, without the brackets; null when none. */
  check: string | null;
}

export type TextClaim = Claim<string>;

export interface ClientItem {
  id: "client";
  age: TextClaim | null;
  diagnosis: TextClaim | null;
  severityLevel: TextClaim | null;
  evaluator: TextClaim | null;
  evaluationDate: TextClaim | null;
  medications: TextClaim[];
  school: TextClaim | null;
  grade: TextClaim | null;
  schedule: TextClaim | null;
  iep: TextClaim | null;
  otherServices: Array<{ name: TextClaim; provider: TextClaim | null; paid: TextClaim | null }>;
  languages: TextClaim[];
}

export interface CaregiverItem {
  id: string;
  role: TextClaim | null;
  language: TextClaim | null;
  availability: TextClaim | null;
  participation: TextClaim | null;
  limits: TextClaim | null;
  mitigation: TextClaim | null;
}

export interface SettingItem {
  id: string;
  name: TextClaim | null;
  kind: TextClaim | null;
  evidence: TextClaim | null;
  by: TextClaim | null;
  dates: TextClaim | null;
}

export interface DeficitScore {
  instrument: TextClaim | null;
  scale: TextClaim | null;
  score: TextClaim | null;
  percentile: TextClaim | null;
  level: TextClaim | null;
}

export interface DeficitItem {
  id: string;
  area: TextClaim | null;
  scores: DeficitScore[];
  evidence: TextClaim[];
  impact: TextClaim | null;
}

export interface StrengthItem {
  id: string;
  text: TextClaim | null;
  kind: TextClaim | null;
  setting: TextClaim | null;
}

export interface BaselineObservation {
  date: TextClaim | null;
  setting: TextClaim | null;
  /** How long the observation was, as the notes write it ("3:30 to 5:30 p.m.", "2 hours"), with its quote (review round 1, S7). */
  length?: TextClaim | null;
  /** The minutes: the BCBA's, or the app's from the length (a ref of kind "app"). */
  minutes: TextClaim | null;
  value: TextClaim | null;
}

export interface FunctionEvidence {
  tool: string;
  respondent: string | null;
  result: TextClaim | null;
  supports: string[];
}

export interface BehaviorFunction {
  primary: string[];
  secondary: string[];
  origin: string;
  evidence: FunctionEvidence[];
  reasoning: string | null;
  check: string | null;
}

export interface BehaviorItem {
  id: string;
  name: TextClaim | null;
  topographies: TextClaim[];
  measure: TextClaim | null;
  definition: TextClaim | null;
  onset: TextClaim | null;
  offset: TextClaim | null;
  examples: TextClaim[];
  nonExamples: TextClaim[];
  baseline: { observations: BaselineObservation[]; other: TextClaim[] };
  intensity: TextClaim | null;
  settingIds: string[];
  antecedents: TextClaim[];
  consequences: TextClaim[];
  function: BehaviorFunction;
  barriers: Claim<string[]> | null;
  risks: TextClaim[];
}

export interface GroupItem {
  id: string;
  behaviorIds: string[];
  nature: string;
  function: string | null;
  measure: string | null;
  reason: string;
  origin: string;
}

export interface RiskItem {
  id: string;
  behaviorIds: string[];
  what: TextClaim | null;
  evidence: TextClaim[];
  level: TextClaim | null;
}

export interface FactItem {
  id: string;
  text: TextClaim | null;
  /** The section of the 22-section template that tells it in full (rules/guide.md, the section map). */
  homeSection: number | null;
}

export interface OpenItem {
  id: string;
  kind: string;
  text: string;
  /** The map item it is about, if any. */
  itemRef: { part: string; itemId: string } | null;
  homeSection: number | null;
  status: string;
}

export interface ReportItem {
  id: string;
  kind: string;
  text: string;
  /** The BCBA's sections it is about, by id. */
  sections: string[];
  refs: MapRef[];
  status: string;
}

export interface MapItemByPart {
  client: ClientItem;
  caregivers: CaregiverItem;
  settings: SettingItem;
  deficits: DeficitItem;
  strengths: StrengthItem;
  behaviors: BehaviorItem;
  risks: RiskItem;
  facts: FactItem;
  openItems: OpenItem;
  report: ReportItem;
}
export type MapItem = MapItemByPart[MapPartId];

/** Every item as the interface gets it: its fields, and when the BCBA last changed it by hand. */
export type MapItemView<P extends MapPartId = MapPartId> = MapItemByPart[P] & { editedAt: string | null } & MapAiFields;

/**
 * The fields the AI filled in an item the BCBA started, because the BCBA left them empty (item 157, PR C, D1; schema version 14):
 * each is a proposal of its own the BCBA keeps, edits or removes. `aiDeclined`: the ones the BCBA removed, never filled again.
 * Absent when none.
 */
export interface MapAiFields {
  aiFilled?: string[];
  aiDeclined?: string[];
}

/**
 * A part's status (D2):
 * - "empty": nothing yet;
 * - "draft": the version shown is the AI's, not approved;
 * - "corrected": the version shown is the BCBA's (typed or corrected by hand), not approved;
 * - "approved": the BCBA approved the version shown.
 */
export type MapPartStatus = "empty" | "draft" | "corrected" | "approved";

/** How a part's version came to be: the AI's draft, the BCBA's edit by hand, or the AI's update of a map that existed. */
export type MapVersionKind = "ai" | "edited" | "update";

export interface MapPartVersionInfo {
  number: number;
  kind: MapVersionKind;
  createdAt: string;
  updatedAt: string | null;
  basedOn: number | null;
  /** For a version the AI made: whether the client's details were hidden before its request (T9); null for the BCBA's. */
  deidentified: boolean | null;
  /** Items in it, and groups for the behaviors part. */
  itemCount: number;
  groupCount: number;
}

export interface MapPartView {
  id: MapPartId;
  status: MapPartStatus;
  currentVersion: number | null;
  approvedVersion: number | null;
  approvedAt: string | null;
  /** Why the part may no longer match the case, when something it was built from changed (D23). */
  outOfDate: { since: string; reasons: string[] } | null;
  /** Oldest first. */
  versions: MapPartVersionInfo[];
  /** The items of the version shown. */
  items: MapItemView[];
  groups: Array<GroupItem & { editedAt: string | null } & MapAiFields>;
}

export interface CaseMapView {
  parts: Record<MapPartId, MapPartView>;
  /** The newest AI review of the behaviors' definitions (T3), or null when none ran. */
  definitionReview: DefinitionReviewView | null;
  /** The case's save time this was read at (see SectionDetail.revision). */
  revision: string;
}

/** For the sidebar: parts approved, out of parts with something in them. */
export interface CaseMapSummary {
  approved: number;
  withContent: number;
}

/** A part's status from its versions (D2). An unknown kind of version (a newer app's) counts as the BCBA's to review. */
export function mapPartStatus(versions: ReadonlyArray<{ number: number; kind: string }>, currentVersion: number | null, approvedVersion: number | null): MapPartStatus {
  if (versions.length === 0) return "empty";
  const current = versions.find((version) => version.number === currentVersion) ?? versions.at(-1);
  if (!current) return "empty";
  if (approvedVersion !== null && approvedVersion === current.number) return "approved";
  return current.kind === "ai" || current.kind === "update" ? "draft" : "corrected";
}

/**
 * The mean of a behavior's baseline observations, as section 8 gives it (D20): computed by
 * the app from the counts, decimals kept to two places. A count is the plain number its value
 * starts with (owner's decision of 2026-11-28), so "3 contacts" is 3 and "2.5 incidents" is
 * 2.5. Null when any count is missing or does not start with a plain number ("about 3", "3-4",
 * "3 to 4", "3:30", an empty value), or there is none: the app never guesses.
 */
export function baselineMean(observations: ReadonlyArray<{ value: { value: string } | null }>): number | null {
  if (observations.length === 0) return null;
  let sum = 0;
  for (const observation of observations) {
    const count = leadingCount(observation.value?.value ?? "");
    if (count === null) return null;
    sum += count;
  }
  return Math.round((sum / observations.length) * 100) / 100;
}

/** The unit of a duration mean, and what it is a mean of when every value says so. */
export interface DurationMean {
  mean: number;
  unit: "seconds" | "minutes";
  /** "incident" when every value says per incident (or episode), "session" when every value says total or per session, null when none says. */
  per: "incident" | "session" | null;
}

/**
 * The mean of a duration behavior's baseline observations (owner's decision of 2026-11-28): a
 * duration only. Each value must start with a plain number followed by a time unit ("12 minutes",
 * "9 min per incident", "45 s"); its unit is seconds (s, sec, seconds) or minutes (min, minutes),
 * and every value of the behavior must give the same unit, and say per incident, total or per
 * session alike (or none of them say it). A value with no unit ("2 episodes"), a second number
 * ("1 min 30 s", "30 minutes total, about 10 per incident"), a range or rate word, both per
 * incident and total, a missing value, or mixed units gives no mean: the app never converts or
 * guesses (check 3); the BCBA fills it in.
 */
export function baselineDurationMean(observations: ReadonlyArray<{ value: { value: string } | null }>): DurationMean | null {
  if (observations.length === 0) return null;
  let sum = 0;
  let unit: DurationMean["unit"] | undefined;
  let per: DurationMean["per"] | undefined;
  for (const observation of observations) {
    const match = /^(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|mins?|minutes?)(?=$|[\s.,;:)])(.*)$/isu.exec((observation.value?.value ?? "").trim());
    if (!match) return null;
    const rest = (match[3] ?? "").trim();
    if (!plainRest(rest)) return null;
    // "per" or "por" only as per incident, per episode or per session: any other is a rate.
    const perWords = [...rest.matchAll(/(?<!\p{L})(?:per|por)(?!\p{L})\s*(\p{L}*)/giu)].map((word) => (word[1] ?? "").toLowerCase());
    if (perWords.some((word) => !PER_INCIDENT.has(word) && !PER_SESSION.has(word))) return null;
    const incident = perWords.some((word) => PER_INCIDENT.has(word));
    const session = perWords.some((word) => PER_SESSION.has(word)) || /(?<!\p{L})total(?!\p{L})/iu.test(rest);
    if (incident && session) return null;
    const own: DurationMean["unit"] = /^s|^sec/iu.test(match[2] ?? "") ? "seconds" : "minutes";
    const ownPer: DurationMean["per"] = incident ? "incident" : session ? "session" : null;
    if ((unit !== undefined && unit !== own) || (per !== undefined && per !== ownPer)) return null;
    unit = own;
    per = ownPer;
    sum += Number(match[1]);
  }
  return { mean: Math.round((sum / observations.length) * 100) / 100, unit: unit ?? "minutes", per: per ?? null };
}

const PER_INCIDENT = new Set(["incident", "episode", "incidente", "episodio"]);
const PER_SESSION = new Set(["session", "sesión", "sesion"]);

/**
 * Words that make the leading number a range, two numbers, an estimate or a rate rather than one
 * count (check 3), in English and in Spanish, since the BCBA types the counts on either screen.
 */
const NOT_ONE_NUMBER = new RegExp(
  [
    // Ranges, two numbers, and rates.
    "(?<!\\p{L})(?:through|thru|until|till|up|to|and|or|vs|versus|plus|half|each|every|hasta|o|ó|u|y|e|entre|cada|unos|unas",
    // Hedges (check 4): an estimate is no count, however it is written.
    "|about|around|approx|approximate|approximately|roughly|least|most|maybe|perhaps|estimate|estimated|est|nearly|almost|so",
    "|aprox|aproximado|aproximada|aproximados|aproximadas|aproximadamente|alrededor|cerca|casi|quizás|quizas|quizá|quiza|mínimo|minimo|máximo|maximo|estimado|estimada|estimados|estimadas|más|menos)(?!\\p{L})",
    // "a", "an" and "al" only as a rate, before a time word ("3 a day", "3 a la hora", "3 al día"): "3 aggressions toward a peer" is a count (check 4).
    "|(?<!\\p{L})(?:an?|al)\\s+(?:la\\s+)?(?:day|hour|week|month|session|minute|día|dia|hora|semana|mes|sesión|sesion|minuto)(?!\\p{L})",
    "|[-‐‑‒–—―−~+/&*≈±<>?]",
  ].join(""),
  "iu",
);

/** What follows the leading number leaves it one plain number: no other digit and no range or rate word. */
function plainRest(rest: string): boolean {
  return !/\p{N}/u.test(rest) && !NOT_ONE_NUMBER.test(rest);
}

/**
 * The plain number a count's value starts with, or null. The number must end the value or be
 * followed by a space, and the rest must have no other digit and no range or rate word ("3 - 4",
 * "3 to 4", "3 and 4", "3 per hour", "3 a 4"): when in doubt, no number (check 3).
 */
function leadingCount(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(?:\s+(.*))?$/su.exec(value.trim());
  if (!match) return null;
  const rest = match[2] ?? "";
  if (!plainRest(rest) || /(?<!\p{L})(?:per|por)(?!\p{L})/iu.test(rest)) return null;
  return Number(match[1]);
}

/**
 * The intensity the app suggests for section 8, by the BCBA's rule (questionnaire answers of
 * 2026-11-27; owner's decision of 2026-11-28, design 2A): from the baseline mean per 2-hour
 * session, more than 10 is 3, 5 to 10 is 2, under 5 is 1. Only for a behavior measured by
 * frequency with a mean: a behavior measured by duration (or anything else), or with only a
 * caregiver's count and so no mean, gets none, and the BCBA rates it. A suggestion is never saved
 * by itself: the BCBA accepts it, and then it is the BCBA's.
 */
export function suggestedIntensity(mean: number | null, measure: string | null | undefined): (typeof INTENSITIES)[number] | null {
  if (mean === null || !Number.isFinite(mean) || mean < 0 || measure !== "frequency") return null;
  if (mean > 10) return "3";
  if (mean >= 5) return "2";
  return "1";
}

/**
 * The minutes of an observation from its length as the notes write it (review round 1, S7):
 * a span of clock times ("3:30 to 5:30 p.m.", "10:00 a.m. to 12:00 p.m."), hours ("2 hours",
 * "a 2-hour observation", "1.5 hrs") or minutes ("45 minutes"), with hours and minutes
 * together ("1 hour 30 minutes"). Null when the text is none of these, or the result is not
 * between 1 and 720 minutes: the app never guesses.
 */
export function minutesOfLength(text: string): number | null {
  const plain = text.toLowerCase().replace(/\u{2013}|\u{2014}/gu, "-");
  const fits = (minutes: number) => (minutes >= 1 && minutes <= 720 ? Math.round(minutes) : null);
  const span = /(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\s*(?:to|-|until)\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/u.exec(plain);
  if (span && (span[2] || span[5] || span[3] || span[6])) {
    const at = (hour: string, minute: string | undefined, half: string | undefined) => {
      let h = Number(hour) % 12;
      if (half?.startsWith("p")) h += 12;
      return h * 60 + Number(minute ?? 0);
    };
    // "3:30 to 5:30 p.m.": the start takes the end's half of the day unless that would put it after the end.
    let start = at(span[1], span[2], span[3] ?? span[6]);
    const end = at(span[4], span[5], span[6] ?? span[3]);
    if (!span[3] && start > end) start = at(span[1], span[2], undefined);
    let minutes = end - start;
    if (minutes <= 0) minutes += 12 * 60;
    return fits(minutes);
  }
  // A range of hours or minutes ("1-2 hours", "30 to 45 minutes") is no length: no guess (review round 2, M1).
  if (/\d+(?:\.\d+)?\s*(?:-|to|or)\s*\d+(?:\.\d+)?\s*-?\s*(?:hours?|hrs?|h|minutes?|mins?)\b/u.test(plain)) return null;
  // Hours, with the minutes that directly follow them ("1 hour 30 minutes", "1 hour and 30 minutes").
  const hours = [...plain.matchAll(/(\d+(?:\.\d+)?)\s*-?\s*(?:hours?|hrs?|h)\b(?:\s*(?:and\s+)?(\d+)\s*-?\s*(?:minutes?|mins?)\b)?/gu)];
  const lengths = hours.map((match) => Number(match[1]) * 60 + (match[2] ? Number(match[2]) : 0));
  // Minutes written on their own ("45 minutes", or "(120 minutes)" after "2 hours"): the same length said again, or another.
  const alone = plain.replace(/(\d+(?:\.\d+)?)\s*-?\s*(?:hours?|hrs?|h)\b(?:\s*(?:and\s+)?(\d+)\s*-?\s*(?:minutes?|mins?)\b)?/gu, " ");
  for (const match of alone.matchAll(/(\d+)\s*-?\s*(?:minutes?|mins?)\b/gu)) lengths.push(Number(match[1]));
  if (lengths.length === 0) return null;
  // Every mention must agree: a length written twice is counted once, two different ones give nothing.
  return lengths.every((length) => length === lengths[0]) ? fits(lengths[0]) : null;
}

/* Items the BCBA started (item 157, PR C): the AI fills only what the BCBA left empty. */

/** The lists whose items the BCBA can start and leave to the AI: every part of the map but the open items and the report, and the groups. */
export type MapFillList = Exclude<MapPartId, "openItems" | "report"> | "groups";

/** The list an item is in, when the AI may fill items of it; null for the open items and the report. */
export function mapFillListOf(part: MapPartId, collection: MapCollection): MapFillList | null {
  if (collection === "groups") return part === "behaviors" ? "groups" : null;
  return part === "openItems" || part === "report" ? null : part;
}

/**
 * The fields the AI may fill in an item the BCBA started, by list. Never what names the item (a caregiver's role, a setting's
 * name, a deficit's area, a strength's text, a behavior's name, a risk's text, a fact's text, a group's behaviors), never a
 * client's severity level (the BCBA never uses it), and never a behavior's intensity (the BCBA's to rate, D19).
 */
export const MAP_FILLABLE_FIELDS: Readonly<Record<MapFillList, readonly string[]>> = {
  client: ["age", "diagnosis", "evaluator", "evaluationDate", "medications", "school", "grade", "schedule", "iep", "otherServices", "languages"],
  caregivers: ["language", "availability", "participation", "limits", "mitigation"],
  settings: ["kind", "evidence", "by", "dates"],
  deficits: ["scores", "evidence", "impact"],
  strengths: ["kind", "setting"],
  behaviors: ["topographies", "measure", "definition", "onset", "offset", "examples", "nonExamples", "baseline", "settingIds", "antecedents", "consequences", "function", "barriers", "risks"],
  risks: ["behaviorIds", "evidence", "level"],
  facts: ["homeSection"],
  groups: ["nature", "function", "measure", "reason"],
};

/**
 * The fields an item of the BCBA's needs before the AI has nothing left to add: one of them empty makes the item wait for the AI
 * (`mapItemWaiting`), and the screen says so. Fields that are often empty on purpose (an IEP, a fact's home section) are not here.
 */
export const MAP_REQUIRED_FIELDS: Readonly<Record<MapFillList, readonly string[]>> = {
  client: ["age", "diagnosis"],
  caregivers: ["availability", "participation"],
  settings: ["kind", "evidence"],
  deficits: ["evidence", "impact"],
  strengths: ["kind"],
  behaviors: ["definition", "examples", "nonExamples", "antecedents", "consequences", "function"],
  risks: ["evidence", "level"],
  facts: [],
  groups: ["reason"],
};

/** What names an item of each list: an item of the BCBA's with nothing there is not filled (nothing says what to write). */
const MAP_NAME_FIELD: Readonly<Record<MapFillList, string | null>> = {
  client: null,
  caregivers: "role",
  settings: "name",
  deficits: "area",
  strengths: "text",
  behaviors: "name",
  risks: "what",
  facts: "text",
  groups: "behaviorIds",
};

/** Keys that say what a value is, not what it holds: a function with only its origin is still empty. */
const NOT_CONTENT = new Set(["origin", "check", "refs", "editedAt", "id", "aiFilled", "aiDeclined"]);

/** Whether a stored value holds nothing: no value, an empty list, a claim with an empty value, or an object whose fields all hold nothing. */
export function isEmptyMapValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if ("value" in record) return isEmptyMapValue(record.value);
  return Object.entries(record).every(([key, entry]) => NOT_CONTENT.has(key) || isEmptyMapValue(entry));
}

/** Whether a field of the BCBA's is empty: nothing in it, and no [CHECK] of the BCBA's on it either (a note of the BCBA's is something written). */
function emptyOfHers(value: unknown): boolean {
  if (!isEmptyMapValue(value)) return false;
  const check = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { check?: unknown }).check : null;
  return typeof check !== "string" || check.trim() === "";
}

/** An item the BCBA typed, imported, corrected or answered by hand: it has `editedAt` (D2). */
export function isHerMapItem(item: Record<string, unknown>): boolean {
  return typeof item.editedAt === "string";
}

/**
 * The fields the AI may fill in an item of the BCBA's (item 157, PR C): those of `MAP_FILLABLE_FIELDS` that are empty, except the
 * ones the BCBA removed after the AI filled them. Empty for an item that is not the BCBA's, or one with nothing that names it.
 */
export function mapEmptyFieldsOf(list: MapFillList, item: Record<string, unknown>): string[] {
  if (!isHerMapItem(item)) return [];
  const name = MAP_NAME_FIELD[list];
  if (name !== null && isEmptyMapValue(item[name])) return [];
  const declined = new Set(Array.isArray(item.aiDeclined) ? (item.aiDeclined as string[]) : []);
  return MAP_FILLABLE_FIELDS[list].filter((field) => !declined.has(field) && emptyOfHers(item[field]));
}

/** An item of the BCBA's that waits for the AI: one of its required fields is empty, and the BCBA has not removed what the AI filled there. */
export function mapItemWaiting(list: MapFillList, item: Record<string, unknown>): boolean {
  const empty = new Set(mapEmptyFieldsOf(list, item));
  return MAP_REQUIRED_FIELDS[list].some((field) => empty.has(field));
}

/**
 * The app's own [CHECK]s on a claim that failed its checks even after the repair (item 157, PR C, S3): a quote not found word for
 * word, a number in no quote, a value with no quote. Such a claim never fills an empty field of the BCBA's.
 */
export const MAP_UNFOUND_CHECK = "A quote of this value was not found word for word in what it cites: check it against the source.";
export const MAP_NUMBER_CHECK = "This number is not written in the quote it cites: check it against the source.";
export const MAP_NO_REF_CHECK = "No quote supports this value: check it against the sources.";
const FAILED_CHECKS = [MAP_UNFOUND_CHECK, MAP_NUMBER_CHECK, MAP_NO_REF_CHECK];

/**
 * The fields of each list that hold facts and numbers (D5): in an item of the BCBA's, only a value a source or the BCBA states
 * (`extracted`, `her`, or the app's own) fills one. A drafted or proposed value leaves it empty, with an open item.
 */
export const MAP_FACT_FIELDS: Readonly<Record<MapFillList, readonly string[]>> = {
  client: ["age", "diagnosis", "evaluator", "evaluationDate", "medications", "school", "grade", "schedule", "iep", "otherServices", "languages"],
  caregivers: ["language", "availability", "participation", "limits"],
  settings: ["kind", "evidence", "by", "dates"],
  deficits: ["scores", "evidence"],
  strengths: ["kind", "setting"],
  behaviors: ["baseline", "settingIds"],
  risks: ["evidence"],
  facts: [],
  groups: [],
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isClaimLike = (value: unknown): value is Record<string, unknown> & { origin: string } => isRecord(value) && "value" in value && typeof value.origin === "string";
const SOURCED = new Set(["extracted", "her", "app"]);

/** Whether a claim may fill a field of the BCBA's: it passed the app's checks, and in a fact field a source or the BCBA states it. */
function trustedClaim(claim: Record<string, unknown> & { origin: string }, fact: boolean): boolean {
  const check = typeof claim.check === "string" ? claim.check : "";
  if (FAILED_CHECKS.some((text) => check.includes(text))) return false;
  return !fact || SOURCED.has(claim.origin);
}

/**
 * What of the AI's value may fill an empty field of the BCBA's (item 157, PR C, S3; D5): a list keeps only its trusted entries, a
 * record (an observation, a score row, a service) is left out whole when one of its claims is not trusted. Undefined when nothing is left.
 */
export function trustedFill(value: unknown, fact: boolean): unknown {
  if (Array.isArray(value)) {
    const kept = value.map((entry) => trustedFill(entry, fact)).filter((entry) => entry !== undefined);
    return kept.length > 0 ? kept : undefined;
  }
  if (isClaimLike(value)) return trustedClaim(value, fact) ? value : undefined;
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (Array.isArray(entry)) out[key] = trustedFill(entry, fact) ?? [];
    else if (isRecord(entry)) {
      const kept = trustedFill(entry, fact);
      if (kept === undefined) return undefined;
      out[key] = kept;
    } else out[key] = entry;
  }
  return isEmptyMapValue(out) ? undefined : out;
}

/** Whether a value holds a claim (or a function) that is not the BCBA's: the AI's, or a source's the BCBA did not type. */
function holdsAiContent(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsAiContent);
  if (!isRecord(value)) return false;
  if (typeof value.origin === "string" && !isEmptyMapValue(value)) return value.origin !== "her" && value.origin !== "app";
  return Object.values(value).some(holdsAiContent);
}

/**
 * The fields of an item of the BCBA's that hold the AI's proposals, not the BCBA's words (item 157, PR C, S2): those the AI filled
 * and the BCBA has not decided yet, and those the BCBA kept as the AI wrote them (their claims keep the AI's origin). The prompts
 * send them as such, so the AI never takes its own earlier proposal for the BCBA's.
 */
export function mapAiFieldsOf(list: MapFillList, item: Record<string, unknown>): string[] {
  if (!isHerMapItem(item)) return [];
  const filled = new Set(Array.isArray(item.aiFilled) ? (item.aiFilled as string[]) : []);
  return MAP_FILLABLE_FIELDS[list].filter((field) => !isEmptyMapValue(item[field]) && (filled.has(field) || holdsAiContent(item[field])));
}

/** Whether an item holds anything that names it, so the AI knows what to write (a behavior's name, a caregiver's role…). */
function namedItem(list: MapFillList, item: Record<string, unknown>): boolean {
  const name = MAP_NAME_FIELD[list];
  return name === null || !isEmptyMapValue(item[name]);
}

/**
 * The fields "Complete" may fill in an item now (item 157, PR 2): in an item of hers, the fields she left empty (`mapEmptyFieldsOf`;
 * with `explicit`, a field she asked for by name also when she once removed the AI's value there); in an item of the AI's, every
 * fillable field that is empty. Never intensity or the severity level.
 */
export function mapCompletableFields(list: MapFillList, item: Record<string, unknown>, explicit = false): string[] {
  if (!namedItem(list, item)) return [];
  if (isHerMapItem(item)) {
    if (!explicit) return mapEmptyFieldsOf(list, item);
    return MAP_FILLABLE_FIELDS[list].filter((field) => emptyOfHers(item[field]));
  }
  return MAP_FILLABLE_FIELDS[list].filter((field) => isEmptyMapValue(item[field]));
}

/**
 * The fields "Correct" may change in an item (item 157, PR 2): those the AI wrote. In an item of hers, the AI's fields, pending or
 * kept (`mapAiFieldsOf`); in an item of the AI's, every fillable field that holds something. A field of hers is never offered: she edits it.
 */
export function mapCorrectableFields(list: MapFillList, item: Record<string, unknown>): string[] {
  if (isHerMapItem(item)) return mapAiFieldsOf(list, item);
  // In an item of the AI's, a value it took from her own text (origin her) is hers: never offered (review of PR 2, S2).
  return MAP_FILLABLE_FIELDS[list].filter((field) => !isEmptyMapValue(item[field]) && !holdsHerValue(item[field]));
}

/** Whether a value holds a claim (or a function) whose origin is hers: her sections or her notes, as the AI took them. */
function holdsHerValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsHerValue);
  if (!isRecord(value)) return false;
  if (value.origin === "her" && !isEmptyMapValue(value)) return true;
  return Object.values(value).some(holdsHerValue);
}

/** Whether a part holds an AI result Correct can work on: an item of the AI's, or an AI field in an item of hers. */
export function mapPartHasAiResult(view: Pick<MapPartView, "id" | "items" | "groups">): boolean {
  const list = mapFillListOf(view.id, "items");
  if (list === null) return false;
  const any = (entries: readonly unknown[], of: MapFillList) => entries.some((entry) => mapCorrectableFields(of, entry as Record<string, unknown>).length > 0);
  return any(view.items, list) || (view.id === "behaviors" && any(view.groups, "groups"));
}

/** How many items of the BCBA's in a part wait for the AI (its groups too, for the behaviors). */
export function mapWaitingCount(view: Pick<MapPartView, "id" | "items" | "groups">): number {
  const list = mapFillListOf(view.id, "items");
  if (list === null) return 0;
  const items = view.items.filter((item) => mapItemWaiting(list, item as unknown as Record<string, unknown>)).length;
  const groups = view.id === "behaviors" ? view.groups.filter((group) => mapItemWaiting("groups", group as unknown as Record<string, unknown>)).length : 0;
  return items + groups;
}

/* What the interface sends: values and [CHECK] texts only. Where each value came from is the main process's to record. */

/** A value the BCBA typed or kept, with its [CHECK: ...] text. */
export interface ClaimInput<T = string> {
  value: T;
  check: string | null;
}
