import type {
  BehaviorItem,
  CaregiverItem,
  Claim,
  ClientItem,
  DeficitItem,
  FactItem,
  GroupItem,
  MapRef,
  RiskItem,
  SettingItem,
  StrengthItem,
} from "../shared/case-map.ts";
import { TEMPLATE_SECTIONS } from "../shared/case-map.ts";
import { REPORT_SECTIONS } from "../shared/report-sections.ts";

/*
 * The approved case map as section requests get it (step 1's D8 to D10, owner's decisions
 * of 2026-11-23; the Plan step's PR 0; D11 as the owner changed it on 2026-11-28): one block
 * of compact tagged text, rendered by code, never the map's JSON. It goes after the sources
 * (src/lib/providers/anthropic.ts and openai.ts): the rules and the sources before it are the
 * same for every section and stay cached across them, and the block is the part that differs
 * per section. The same map and section give the same bytes: the parts come in a fixed order,
 * the fields of each item in a fixed order, and nothing in it depends on the time.
 *
 * - Only approved parts are written out (D9). Every other part is named in one line, so the
 *   model never reads a missing part as "none".
 * - Each value carries where it came from (the source's id as the sources block names it,
 *   her section, her notes, her own typing), but never the verbatim quotes (D10).
 * - Each section gets in full only the items whose home is that section (D11, 2026-11-28):
 *   a fact's own home section, and for the other parts the guide's section map
 *   (rules/guide.md, "Owns"; PART_HOMES below). Every other item comes by name only: its
 *   name and nothing else, no examples, incidents, dates or wording. The one exception is a
 *   number the guide's "Refers to" column gives a section (NAMED_WITH_NUMBERS below).
 *
 * The Plan step's PR 4 adds the accepted plan items to this block, after the map's parts:
 * CASE_MAP_BLOCK_PARTS is the place they join, and the block's order stays fixed.
 */

/** The parts the block carries, in its fixed order. The open items and the report on her sections stay out: they are her to-do list and a check of her own sections, which travel first anyway. */
export const CASE_MAP_BLOCK_PARTS = ["client", "caregivers", "settings", "deficits", "strengths", "behaviors", "risks", "facts"] as const;
export type CaseMapBlockPart = (typeof CASE_MAP_BLOCK_PARTS)[number];

export interface BlockItems {
  client: ClientItem;
  caregivers: CaregiverItem;
  settings: SettingItem;
  deficits: DeficitItem;
  strengths: StrengthItem;
  behaviors: BehaviorItem;
  risks: RiskItem;
  facts: FactItem;
}

/** One part as the block gets it: the items of the version she approved, or that it is not approved. */
export type BlockPart<P extends CaseMapBlockPart = CaseMapBlockPart> =
  | { approved: true; version: number; items: ReadonlyArray<BlockItems[P]>; groups?: ReadonlyArray<GroupItem> }
  | { approved: false };

/*
 * The accepted plan (the Plan step's PR 4, proposal §4.6; D24, D25): only the items she accepted
 * or edited (acceptedPlan in src/shared/plan.ts), never a proposed or rejected one, as plain
 * values. The undecided items are only counted.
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
      /** Plan items she has not decided yet: never sent, only counted. */
      undecided: number;
    };

/** The plan's parts a section request may send, in their fixed order. */
export const BLOCK_PLAN_PARTS = ["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const;
export type BlockPlanPart = (typeof BLOCK_PLAN_PARTS)[number];

export type CaseMapBlockInput = { [P in CaseMapBlockPart]: BlockPart<P> } & { plan?: BlockPlan };

/** Which approved version of each map part, and which version of each plan part, a request sent, for the version's record. */
export type MapUsed = Array<{ part: CaseMapBlockPart | BlockPlanPart; version: number }>;

export function mapUsedOf(input: CaseMapBlockInput, options: BlockOptions = {}): MapUsed {
  // Without the map, the block still reads the behaviors' names (the plan's function blocks name them).
  const map: MapUsed = CASE_MAP_BLOCK_PARTS.filter((part) => options.withMap || part === "behaviors").flatMap((part) => {
    const entry = input[part];
    return entry.approved ? [{ part, version: entry.version }] : [];
  });
  const plan = input.plan;
  if (!plan?.started) return map;
  return [...map, ...BLOCK_PLAN_PARTS.flatMap((part) => (plan.versions[part] !== undefined ? [{ part, version: plan.versions[part]! }] : []))];
}

const PART_LABELS: Record<CaseMapBlockPart, string> = {
  client: "Client",
  caregivers: "Caregivers",
  settings: "Settings",
  deficits: "Deficits",
  strengths: "Strengths",
  behaviors: "Behaviors",
  risks: "Risks",
  facts: "Facts",
};

/** The tags of the block: text in it can never open or close one (src/lib/rules.ts quotes every value). */
export const CASE_MAP_BLOCK_TAGS = ["case-map", ...CASE_MAP_BLOCK_PARTS, "caregiver", "setting", "deficit", "strength", "behavior", "group", "risk", "fact", "accepted-plan", "caregiver-goal"] as const;

/** The line for a part that is not approved (D9). */
export function notApprovedLine(part: CaseMapBlockPart): string {
  return `${PART_LABELS[part]}: not approved yet; use her sections and the sources.`;
}

/** Makes text unable to break out of a tag (quoteForPrompt), and knows the block's source names. */
type Quote = ((text: string) => string) & { sources?: SourceNames };

/** How the block names the sources sent: S1, S2, ... in the order they are sent, each defined once at the top (D10: source ids, compactly). */
type SourceNames = ReadonlyMap<string, string>;

/** One line of text: values she typed may hold line breaks, which would break "one line per field". */
function oneLine(text: string, quote: Quote): string {
  return quote(text.replace(/\s*\n\s*/g, " "));
}

function attribute(text: string, quote: Quote): string {
  return oneLine(text, quote).replace(/"/g, "'");
}

const SECTION_TITLES = new Map<string, string>(REPORT_SECTIONS.map(({ id, title }) => [id, title]));

/** Where a value came from, without its quote. A kind a newer app writes is left out. */
function refLabel(ref: MapRef, sources: SourceNames): string | null {
  switch (ref.kind) {
    case "source":
      // A source no longer sent (she removed it) is named by its id, so nothing reads as a source it is not.
      return ref.sourceId ? (sources.get(ref.sourceId) ?? `a source not sent (${ref.sourceId})`) : null;
    case "section": {
      const title = ref.sectionId ? SECTION_TITLES.get(ref.sectionId) : undefined;
      return title ? `her section "${title}"` : "her section";
    }
    case "note":
      return "her notes";
    case "her":
      return "typed by her";
    case "app":
      return "computed by the app";
    default:
      return null;
  }
}

function fromText(refs: ReadonlyArray<MapRef>, quote: Quote): string {
  const labels = [...new Set(refs.map((ref) => refLabel(ref, quote.sources ?? new Map())).filter((label): label is string => label !== null))];
  return labels.length > 0 ? ` [from: ${attribute(labels.join("; "), quote)}]` : "";
}

function checkText(check: string | null | undefined, quote: Quote): string {
  const text = check?.trim();
  return text ? ` [CHECK: ${oneLine(text, quote)}]` : "";
}

function hasValue(claim: Claim<string> | null | undefined): claim is Claim<string> {
  return !!claim && (claim.value.trim() !== "" || (claim.check ?? "").trim() !== "");
}

/** "label: value [from: ...] [CHECK: ...]", or nothing when the claim is empty. */
function claimLine(label: string, claim: Claim<string> | null | undefined, quote: Quote): string[] {
  if (!hasValue(claim)) return [];
  const prefix = claim.origin === "hypothesis" ? "hypothesis, approved by the BCBA: " : "";
  return [`${label}: ${prefix}${oneLine(claim.value, quote)}${fromText(claim.refs, quote)}${checkText(claim.check, quote)}`];
}

function listLines(label: string, claims: ReadonlyArray<Claim<string>>, quote: Quote): string[] {
  return claims.flatMap((claim) => claimLine(label, claim, quote));
}

/** Several claims that make one entry (a score, an observation): "label: a X, b Y [from: ...]". */
function compoundLine(label: string, fields: ReadonlyArray<[string, Claim<string> | null | undefined]>, quote: Quote): string[] {
  const present = fields.filter((entry): entry is [string, Claim<string>] => hasValue(entry[1]));
  if (present.length === 0) return [];
  const values = present.map(([name, claim]) => `${name} ${oneLine(claim.value, quote)}${checkText(claim.check, quote)}`).join(", ");
  return [`${label}: ${values}${fromText(present.flatMap(([, claim]) => claim.refs), quote)}`];
}

function idList(ids: ReadonlyArray<string>, names: ReadonlyMap<string, string>, quote: Quote): string {
  return ids.map((id) => (names.has(id) ? `${id} (${oneLine(names.get(id) ?? "", quote)})` : id)).join(", ");
}

function clientLines(item: ClientItem, quote: Quote): string[] {
  return [
    ...claimLine("age", item.age, quote),
    ...claimLine("diagnosis", item.diagnosis, quote),
    ...claimLine("severity level", item.severityLevel, quote),
    ...claimLine("evaluator", item.evaluator, quote),
    ...claimLine("evaluation date", item.evaluationDate, quote),
    ...listLines("medication", item.medications, quote),
    ...claimLine("school", item.school, quote),
    ...claimLine("grade", item.grade, quote),
    ...claimLine("schedule", item.schedule, quote),
    ...claimLine("IEP", item.iep, quote),
    ...item.otherServices.flatMap((service) => compoundLine("other service", [["name", service.name], ["provider", service.provider], ["paid", service.paid]], quote)),
    ...listLines("language", item.languages, quote),
  ];
}

function caregiverLines(item: CaregiverItem, quote: Quote): string[] {
  return [
    ...claimLine("role", item.role, quote),
    ...claimLine("language", item.language, quote),
    ...claimLine("availability", item.availability, quote),
    ...claimLine("participation", item.participation, quote),
    ...claimLine("limits", item.limits, quote),
    ...claimLine("mitigation", item.mitigation, quote),
  ];
}

function settingLines(item: SettingItem, quote: Quote): string[] {
  return [...claimLine("name", item.name, quote), ...claimLine("kind", item.kind, quote), ...claimLine("evidence", item.evidence, quote), ...claimLine("by", item.by, quote), ...claimLine("dates", item.dates, quote)];
}

function deficitLines(item: DeficitItem, quote: Quote): string[] {
  return [
    ...claimLine("area", item.area, quote),
    ...item.scores.flatMap((score) => compoundLine("score", [["instrument", score.instrument], ["scale", score.scale], ["score", score.score], ["percentile", score.percentile], ["level", score.level]], quote)),
    ...listLines("evidence", item.evidence, quote),
    ...claimLine("impact", item.impact, quote),
  ];
}

function strengthLines(item: StrengthItem, quote: Quote): string[] {
  return [...claimLine("text", item.text, quote), ...claimLine("kind", item.kind, quote), ...claimLine("setting", item.setting, quote)];
}

function functionLines(item: BehaviorItem, quote: Quote): string[] {
  const fn = item.function;
  const names = [...fn.primary.map((name) => `${name} (primary)`), ...fn.secondary.map((name) => `${name} (secondary)`)];
  const lines: string[] = [];
  if (names.length > 0 || (fn.check ?? "").trim() !== "") {
    const label = fn.origin === "hypothesis" ? "hypothesized function, approved by the BCBA" : fn.origin === "her" ? "function, as she set it" : "function";
    lines.push(`${label}: ${names.length > 0 ? attribute(names.join("; "), quote) : "none named"}${checkText(fn.check, quote)}`);
  }
  for (const evidence of fn.evidence) {
    const who = evidence.respondent?.trim() ? `, respondent ${oneLine(evidence.respondent, quote)}` : "";
    const supports = evidence.supports.length > 0 ? ` (supports ${attribute(evidence.supports.join(", "), quote)})` : "";
    const result = hasValue(evidence.result) ? `: ${oneLine(evidence.result.value, quote)}${checkText(evidence.result.check, quote)}` : "";
    lines.push(`function evidence: ${oneLine(evidence.tool, quote)}${who}${result}${supports}${evidence.result ? fromText(evidence.result.refs, quote) : ""}`);
  }
  if (fn.reasoning?.trim()) lines.push(`function reasoning: ${oneLine(fn.reasoning, quote)}`);
  return lines;
}

function behaviorLines(item: BehaviorItem, settings: ReadonlyMap<string, string>, quote: Quote): string[] {
  const barriers = item.barriers && (item.barriers.value.length > 0 || (item.barriers.check ?? "").trim() !== "")
    ? [`barriers: ${attribute(item.barriers.value.join(", "), quote)}${fromText(item.barriers.refs, quote)}${checkText(item.barriers.check, quote)}`]
    : [];
  return [
    ...listLines("topography", item.topographies, quote),
    ...claimLine("measure", item.measure, quote),
    ...claimLine("definition", item.definition, quote),
    ...claimLine("onset", item.onset, quote),
    ...claimLine("offset", item.offset, quote),
    ...listLines("example", item.examples, quote),
    ...listLines("non-example", item.nonExamples, quote),
    ...item.baseline.observations.flatMap((observation) =>
      compoundLine("baseline observation", [["date", observation.date], ["setting", observation.setting], ["length", observation.length], ["minutes", observation.minutes], ["value", observation.value]], quote),
    ),
    ...listLines("baseline, other", item.baseline.other, quote),
    ...claimLine("intensity", item.intensity, quote),
    ...(item.settingIds.length > 0 ? [`settings: ${idList(item.settingIds, settings, quote)}`] : []),
    ...listLines("antecedent", item.antecedents, quote),
    ...listLines("consequence", item.consequences, quote),
    ...functionLines(item, quote),
    ...barriers,
    ...listLines("risk", item.risks, quote),
  ];
}

function groupLines(group: GroupItem, behaviors: ReadonlyMap<string, string>, quote: Quote): string[] {
  const lines: string[] = [];
  if (group.behaviorIds.length > 0) lines.push(`behaviors: ${idList(group.behaviorIds, behaviors, quote)}`);
  if (group.nature.trim()) lines.push(`nature: ${oneLine(group.nature, quote)}`);
  if (group.function?.trim()) lines.push(`${group.origin === "hypothesis" ? "hypothesized function, approved by the BCBA" : "function"}: ${oneLine(group.function, quote)}`);
  if (group.measure?.trim()) lines.push(`measure: ${oneLine(group.measure, quote)}`);
  if (group.reason.trim()) lines.push(`reason: ${oneLine(group.reason, quote)}`);
  return lines;
}

function riskLines(item: RiskItem, behaviors: ReadonlyMap<string, string>, quote: Quote): string[] {
  return [
    ...(item.behaviorIds.length > 0 ? [`behaviors: ${idList(item.behaviorIds, behaviors, quote)}`] : []),
    ...claimLine("what", item.what, quote),
    // Round 3: no evidence lines; the sources give the evidence, and Risk Assessment ran long with it.
    ...claimLine("level", item.level, quote),
  ];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FULL_DATE = new RegExp(`\\b(?:(\\d{1,2})/(\\d{1,2})/(\\d{4})|(\\d{4})-(\\d{2})-(\\d{2})|(${MONTHS.join("|")}) (\\d{1,2}), (\\d{4}))\\b`, "gu");

/**
 * A fact's full dates, as its home section gets it (round 3): a date before `today` becomes its
 * month and year ("11/20/2026" becomes "November 2026"); a date from today on, a coming change,
 * keeps its day. Without `today` every full date becomes its month and year.
 */
export function withoutPastFullDates(text: string, today: string | null): string {
  return text.replace(FULL_DATE, (whole, m1: string, d1: string, y1: string, y2: string, m2: string, d2: string, mName: string, d3: string, y3: string) => {
    const [year, month, day] = y1 ? [Number(y1), Number(m1), Number(d1)] : y2 ? [Number(y2), Number(m2), Number(d2)] : [Number(y3), MONTHS.indexOf(mName) + 1, Number(d3)];
    if (month < 1 || month > 12 || day < 1 || day > 31) return whole;
    const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (today !== null && iso >= today) return whole;
    return `${MONTHS[month - 1]} ${year}`;
  });
}

function factLines(item: FactItem, quote: Quote, today: string | null): string[] {
  const home = item.homeSection !== null && item.homeSection >= 1 && item.homeSection <= TEMPLATE_SECTIONS.length ? [`home section: ${item.homeSection} ${TEMPLATE_SECTIONS[item.homeSection - 1]}`] : [];
  const text = item.text ? { ...item.text, value: withoutPastFullDates(item.text.value, today) } : item.text;
  return [...claimLine("text", text, quote), ...home];
}

function element(tag: string, attributes: string, lines: string[]): string {
  return [`<${tag}${attributes}>`, ...lines, `</${tag}>`].join("\n");
}

function names<T extends { id: string }>(items: ReadonlyArray<T>, name: (item: T) => Claim<string> | null): Map<string, string> {
  return new Map(items.flatMap((item) => {
    const claim = name(item);
    return claim && claim.value.trim() ? [[item.id, claim.value]] : [];
  }));
}

/**
 * The home section of each part's items (template numbers), from the guide's section map
 * (rules/guide.md, "Owns"). Facts carry their own home section. Settings are where the
 * observations were made, which Assessments Conducted (13) owns; behaviors are the Maladaptive
 * Behaviors Summary's (8), with their topography and baselines in 10 and their functions in 13.
 */
export const PART_HOMES: Readonly<Record<Exclude<CaseMapBlockPart, "facts">, number>> = {
  client: 3,
  caregivers: 16,
  settings: 13,
  deficits: 4,
  strengths: 6,
  behaviors: 8,
  risks: 19,
};

/**
 * The numbers a section gets with an item's name, from the guide's "Refers to" column: Discharge
 * (18) refers to "behaviors and baselines by name and number". Taken from the guide, never case by case.
 */
export const NAMED_WITH_NUMBERS: Readonly<Partial<Record<number, ReadonlyArray<CaseMapBlockPart>>>> = {
  18: ["behaviors"],
};

function sectionName(number: number): string {
  return `section ${number} ${TEMPLATE_SECTIONS[number - 1] ?? ""}`.trim();
}

/**
 * The name at the head of a value that says more ("Mother; lives with her and works during the day",
 * "Home: homework, dinner", "Speech-language therapy, 60 minutes per week"): the text before its first
 * colon, semicolon or comma, so the rest of the value stays with its home section.
 */
export function headName(value: string | null | undefined): string {
  const text = (value ?? "").trim();
  const cut = text.search(/[:;]|,\s/);
  return (cut > 0 ? text.slice(0, cut) : text).trim().replace(/[.]$/, "");
}

/** A value from the sources (or hers), never one the app computed (a ref of kind "app"): round 3 sends Discharge only the sources' own baselines. */
function fromSources(claim: Claim<string> | null | undefined): claim is Claim<string> {
  return hasValue(claim) && !(claim.refs.length > 0 && claim.refs.every((ref) => ref.kind === "app"));
}

/** What connects a name-only item to the rest of the case (round 3, the owner's decision of 2026-12-02): its home section, and what it is tied to. */
function threadText(home: number, tiedTo: string | null): string {
  return `— home: ${sectionName(home)}${tiedTo ? `; ${tiedTo}` : ""}`;
}

/** A behavior's hypothesized functions by name: what ties it to its function blocks and its replacements. */
function functionNames(item: BehaviorItem): string | null {
  const fn = item.function;
  const names = [...fn.primary.map((name) => `${name} (primary)`), ...fn.secondary.map((name) => `${name} (secondary)`)];
  return names.length > 0 ? `hypothesized function: ${names.join(", ")}` : null;
}

/**
 * A behavior's name with its thread and, where the guide gives the section its numbers (Discharge), the
 * sources' own baselines: each observation's value and every other baseline, as the sources write them,
 * never the app's computed minutes; no dates, settings or wording.
 */
function behaviorNameLine(item: BehaviorItem, withNumbers: boolean, quote: Quote, today: string | null): string[] {
  const name = item.name?.value.trim();
  if (!name) return [];
  const thread = threadText(PART_HOMES.behaviors, functionNames(item));
  if (!withNumbers) return [`- ${oneLine(name, quote)} ${oneLine(thread, quote)}`];
  const observed = item.baseline.observations.flatMap((observation) => (fromSources(observation.value) ? [observation.value.value.trim()] : []));
  const other = item.baseline.other.flatMap((claim) => (fromSources(claim) ? [withoutPastFullDates(claim.value.trim(), today).replace(/[.]$/u, "")] : []));
  const measure = item.measure?.value.trim();
  const numbers = [
    measure ? `measure: ${measure}` : "",
    observed.length > 0 ? `baseline in the observations: ${observed.join("; ")}` : "",
    other.length > 0 ? `other baselines: ${other.join("; ")}` : "",
  ].filter((text) => text !== "");
  return [`- ${oneLine(name, quote)} ${oneLine(thread, quote)}`, ...numbers.map((text) => `  ${oneLine(text, quote)}`)];
}

/** One part, by name only: each name with its thread line. Parts whose items have no name (strengths, facts) are counted. */
function namesOnly(part: CaseMapBlockPart, entry: Extract<BlockPart, { approved: true }>, withNumbers: boolean, behaviors: ReadonlyMap<string, string>, quote: Quote, today: string | null): string[] {
  const named = (value: string | null | undefined, home: number, tiedTo: string | null = null) => {
    const text = value?.trim();
    return text ? [`- ${oneLine(text, quote)} ${oneLine(threadText(home, tiedTo), quote)}`] : [];
  };
  switch (part) {
    case "client": {
      const item = entry.items[0] as ClientItem | undefined;
      if (!item) return [];
      // The diagnosis is named as the CDE writes it (it must match everywhere); the other services by name.
      // Medications, school and languages are Background's to state, and have no name apart from their wording.
      return [
        ...(item.diagnosis?.value.trim() ? [`- diagnosis: ${oneLine(item.diagnosis.value, quote)} ${oneLine(threadText(PART_HOMES.client, null), quote)}`] : []),
        ...item.otherServices.flatMap((service) => named(headName(service.name?.value), PART_HOMES.client).map((line) => line.replace(/^- /, "- other service: "))),
      ];
    }
    case "caregivers":
      return entry.items.flatMap((item) => named(headName((item as CaregiverItem).role?.value), PART_HOMES.caregivers));
    case "settings":
      return entry.items.flatMap((item) => named(headName((item as SettingItem).name?.value), PART_HOMES.settings));
    case "deficits":
      return entry.items.flatMap((item) => named((item as DeficitItem).area?.value, PART_HOMES.deficits));
    case "behaviors":
      return [
        ...entry.items.flatMap((item) => behaviorNameLine(item as BehaviorItem, withNumbers, quote, today)),
        ...(entry.groups ?? []).flatMap((group) => {
          const members = group.behaviorIds.flatMap((id) => (behaviors.has(id) ? [behaviors.get(id) ?? ""] : []));
          return members.length > 1 ? [`- a group: ${oneLine(members.join(", "), quote)} ${oneLine(threadText(PART_HOMES.behaviors, group.function?.trim() ? `hypothesized function: ${group.function.trim()}` : null), quote)}`] : [];
        }),
      ];
    case "risks": {
      // A risk has no name of its own: it is named by the behaviors it comes from; the others are counted.
      const risks = entry.items as ReadonlyArray<RiskItem>;
      const tied = risks.map((risk) => risk.behaviorIds.flatMap((id) => (behaviors.has(id) ? [behaviors.get(id) ?? ""] : [])));
      const lines = [...new Set(tied.filter((of) => of.length > 0).map((of) => `- a risk from ${oneLine(of.join(", "), quote)} ${oneLine(threadText(PART_HOMES.risks, null), quote)}`))];
      const others = tied.filter((of) => of.length === 0).length;
      return [...lines, ...(others > 0 ? [`${others} other ${others === 1 ? "risk" : "risks"}, not tied to a behavior, not given here.`] : [])];
    }
    case "strengths":
      return entry.items.length > 0 ? [`${entry.items.length} ${entry.items.length === 1 ? "strength" : "strengths"}, not given here.`] : [];
    case "facts":
      return [];
  }
}

/** The facts of other sections, counted by home and never given: a fact has no name to refer to it by. */
function otherFactsLine(facts: ReadonlyArray<FactItem>): string[] {
  const counts = new Map<number | null, number>();
  for (const fact of facts) {
    const home = fact.homeSection !== null && fact.homeSection >= 1 && fact.homeSection <= TEMPLATE_SECTIONS.length ? fact.homeSection : null;
    counts.set(home, (counts.get(home) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const homes = [...counts.entries()].sort(([a], [b]) => (a ?? 99) - (b ?? 99)).map(([home, count]) => `${count} in ${home === null ? "no home section" : sectionName(home)}`);
  return [`Facts of other sections, not given here: ${homes.join("; ")}.`];
}

/**
 * The block for one section, from the map's parts. `section` is the template number of the
 * section asked for (1 to 22). `quote` makes text unable to break out of a tag
 * (quoteForPrompt in src/lib/rules.ts); every value goes through it.
 * `sources` are the sources the request sends, in its order: S1, S2, ... name them.
 */
export function renderCaseMapBlock(
  input: CaseMapBlockInput,
  quoteText: (text: string) => string,
  sources: ReadonlyArray<{ id: string; title: string }>,
  section: number,
  options: BlockOptions = {},
): string {
  const today = options.today ?? null;
  const quote: Quote = Object.assign((text: string) => quoteText(text), { sources: new Map(sources.map((source, index) => [source.id, `S${index + 1}`])) });
  const settings = input.settings.approved ? names(input.settings.items, (item) => item.name) : new Map<string, string>();
  const behaviors = input.behaviors.approved ? names(input.behaviors.items, (item) => item.name) : new Map<string, string>();
  const sections = CASE_MAP_BLOCK_PARTS.map((part) => {
    const entry = input[part];
    if (!entry.approved) return notApprovedLine(part);
    const groups = part === "behaviors" ? (entry.groups ?? []) : [];
    if (entry.items.length === 0 && groups.length === 0) return `${PART_LABELS[part]}: approved; none.`;
    const home = part === "facts" ? null : PART_HOMES[part];
    const own = part === "facts" ? entry.items.filter((item) => (item as FactItem).homeSection === section) : home === section ? entry.items : [];
    const ownGroups = home === section ? groups : [];
    const items: string[] = [];
    for (const item of own) {
      const id = ` id="${attribute(item.id, quote)}"`;
      switch (part) {
        case "client":
          items.push(...clientLines(item as ClientItem, quote));
          break;
        case "caregivers":
          items.push(element("caregiver", id, caregiverLines(item as CaregiverItem, quote)));
          break;
        case "settings":
          items.push(element("setting", id, settingLines(item as SettingItem, quote)));
          break;
        case "deficits":
          items.push(element("deficit", id, deficitLines(item as DeficitItem, quote)));
          break;
        case "strengths":
          items.push(element("strength", id, strengthLines(item as StrengthItem, quote)));
          break;
        case "behaviors": {
          const behavior = item as BehaviorItem;
          const name = behavior.name?.value.trim() ? ` name="${attribute(behavior.name.value, quote)}"` : "";
          items.push(element("behavior", `${id}${name}`, [...claimLine("name", behavior.name, quote), ...behaviorLines(behavior, settings, quote)]));
          break;
        }
        case "risks":
          items.push(element("risk", id, riskLines(item as RiskItem, behaviors, quote)));
          break;
        case "facts":
          items.push(element("fact", id, factLines(item as FactItem, quote, today)));
          break;
      }
    }
    for (const group of ownGroups) items.push(element("group", ` id="${attribute(group.id, quote)}"`, groupLines(group, behaviors, quote)));
    if (part === "facts") {
      items.push(...otherFactsLine(entry.items.filter((item) => (item as FactItem).homeSection !== section) as FactItem[]));
    } else if (home !== section && home !== null) {
      const withNumbers = (NAMED_WITH_NUMBERS[section] ?? []).includes(part);
      const lines = namesOnly(part, entry, withNumbers, behaviors, quote, today);
      const how = withNumbers ? "by name, with the numbers this section refers to" : "by name only";
      items.push(`Home: ${sectionName(home)}, which states them in full; here ${how}.`, ...lines);
    }
    const attributes = ` version="${entry.version}"${home === section ? ' home="this section"' : ""}`;
    return element(part, attributes, items);
  });
  const plan = planElement(input.plan ?? { started: false }, section, behaviors, quote);
  if (!options.withMap) {
    // What section requests send (the owner's decision of 2026-12-02, PR 4): her accepted plan, no part of the map.
    const intro = `Her accepted plan, rendered by the app, as ${sectionName(section)} gets it: only what she accepted or edited, by exact name.`;
    return [intro, plan].join("\n\n");
  }
  const anyFrom = sections.some((text) => text.includes("[from: "));
  const legend = anyFrom && sources.length > 0
    ? [["Sources, by the short names [from: ...] uses below:", ...sources.map((source, index) => `S${index + 1} = ${attribute(source.id, quote)} (${attribute(source.title, quote)})`)].join("\n")]
    : [];
  const intro = `The case map, approved by the BCBA part by part and rendered by the app, as ${sectionName(section)} gets it: in full, the items whose home is this section; every other item by name only.`;
  return ["<case-map>", intro, ...legend, ...sections, plan, "</case-map>"].join("\n\n");
}

export interface BlockOptions {
  /** The request's date (YYYY-MM-DD): a fact's full date before it goes as its month and year. */
  today?: string | null;
  /**
   * The map's parts too, each section's own in full and the rest by name (PR 0's rounds). Section requests never send them
   * (the owner's decision of 2026-12-02, PR 4: the block carries the accepted plan only); kept, tested, for a later round.
   */
  withMap?: boolean;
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

function undecidedLine(count: number): string[] {
  return count > 0 ? [`${count} plan ${count === 1 ? "item" : "items"} not decided yet: not given here, and not hers until she decides.`] : [];
}

/**
 * The accepted plan as one section gets it (proposal §4.6): per function block, its preventive
 * strategies with their parameters, its replacement programs with their area, and the strategies its
 * management entries name; then the skill programs with their area, the glossary's names and the
 * caregiver goals. Family/Caregiver Involvement, their home, gets the goals in full; every other item
 * comes by exact name with what it is tied to. Last, how many items she has not decided.
 */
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
  const lines: string[] = [`Her accepted plan, as discharge criteria use it: by group, never one criterion per program or goal. The programs live in ${sectionName(11)} and ${sectionName(12)}, the caregiver goals in ${sectionName(16)}.`];
  const replacement = plan.programs.filter((program) => program.kind === "replacement");
  if (replacement.length > 0) lines.push("Replacement programs:", ...replacement.map((program) => `- ${named(program.title)}${program.function ? ` (replaces behavior maintained by ${functionLabel(program.function).toLowerCase()})` : ""}`));
  const skills = plan.programs.filter((program) => program.kind !== "replacement");
  if (skills.length > 0) {
    const areas = new Map<string, string[]>();
    for (const program of skills) areas.set(program.area ?? "other", [...(areas.get(program.area ?? "other") ?? []), program.title]);
    lines.push(`Skill acquisition programs, ${skills.length}, by area (one criterion for them all, naming them by area):`, ...[...areas].map(([area, titles]) => `- ${named(area)}: ${named(titles.join("; "))}`));
  }
  if (plan.caregiverGoals.length > 0) lines.push(`Caregiver goals: ${named(plan.caregiverGoals.map((goal) => goal.title).join("; "))}`);
  if (lines.length === 1) lines.push("Nothing accepted yet: a criterion that needs a program or goal stays [MISSING: ...].");
  lines.push(...undecidedLine(plan.undecided));
  const versions = BLOCK_PLAN_PARTS.flatMap((part) => (plan.versions[part] !== undefined ? [`${part} ${plan.versions[part]}`] : [])).join(", ");
  return element("accepted-plan", versions ? ` versions="${versions}"` : "", lines);
}

function planElement(plan: BlockPlan, section: number, behaviors: ReadonlyMap<string, string>, quote: Quote): string {
  if (!PLAN_NAMING_SECTIONS.has(section)) return "Plan: not for this section; it names no procedure, program or goal of the plan.";
  if (!plan.started) return "Plan: nothing accepted yet; a procedure, program or goal the section needs stays [MISSING: ...].";
  const strategies = new Map(plan.strategies.map((strategy) => [strategy.id, strategy]));
  const named = (text: string) => oneLine(text, quote);
  const withParameters = (parameters: ReadonlyArray<BlockPlanParameter>) => {
    const text = parametersText(parameters);
    return text ? ` ${named(text)}` : "";
  };
  if (section === DISCHARGE_SECTION) return dischargePlanElement(plan, named);
  const lines: string[] = [`Her accepted plan: only the items she accepted or edited. Homes: the programs in ${sectionName(11)} and ${sectionName(12)}, the interventions in ${sectionName(14)}, their glossary in ${sectionName(15)}, the caregiver goals in ${sectionName(16)}. Name each item by its exact name, only where this section's point needs it.`];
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
  if (lines.length === 1) lines.push("Nothing accepted yet: a procedure, program or goal the section needs stays [MISSING: ...].");
  lines.push(...undecidedLine(plan.undecided));
  const versions = BLOCK_PLAN_PARTS.flatMap((part) => (plan.versions[part] !== undefined ? [`${part} ${plan.versions[part]}`] : [])).join(", ");
  return element("accepted-plan", versions ? ` versions="${versions}"` : "", lines);
}
