import type { ReportSectionId } from "../shared/report-sections.ts";
import { REPORT_SECTIONS } from "../shared/report-sections.ts";
import { MAP_PARTS, TEMPLATE_SECTIONS, type MapPartId, type MapPartStatus } from "../shared/case-map.ts";
import { decisionOf, type PlanPartId } from "../shared/plan.ts";
import { caseMapView, planView } from "./case-map.ts";
import type { CaseData } from "./case-file.ts";
import { sectionSummary, versionText } from "./case-sections.ts";

/*
 * The assessment's current state, as every AI request gets it (item 157, the owner's decisions of 5 and 6 Dec 2026). The app has one
 * mode: the BCBA and the AI work together, and every request carries the whole assessment:
 * - what is being worked on (the target), in full: each request sends it in its own tags (<current-text>, <map-so-far>,
 *   <plan-so-far>, <changed-item>), as before;
 * - the rest of the assessment, summarized: the case map, the Plan and the report sections so far, whether the BCBA wrote them or
 *   the AI did in an earlier step. This file builds that summary;
 * - the case documents and all the rules, as before.
 *
 * The summary is built by the app from the saved data, with no AI request (the owner's decision of 6 Dec 2026): a compact outline
 * in a fixed order, each line labelled with who wrote it (hers or AI) and where it stands (approved, accepted, not decided). The same
 * data gives the same bytes, so it never drifts, and it stays small (about 2,500 tokens on invented case B): an earlier evaluation
 * regressed when the whole map went to every section and the sections retold its incidents, so each value is cut short and the
 * prompt says the summary is context, not content to repeat. What the request already sends in full (its target, the BCBA's final
 * sections, the map of a plan request) is left out of it. It is de-identified like every other text of a request
 * (src/main/outgoing.ts) before it is sent.
 */

/** What a request works on: one report section, some parts of the case map, or some parts of the Plan (the ABC examples are a Plan part). */
export type ContextTarget =
  | { kind: "section"; id: ReportSectionId }
  | { kind: "map"; parts: readonly MapPartId[] }
  | { kind: "plan"; parts: readonly PlanPartId[] };

/** What the request already sends in full, so the summary leaves it out. */
export interface SentInFull {
  /** The report sections sent whole in <bcba-sections>. */
  sections?: readonly string[];
  /** The whole case map (a plan request's <case-map>). */
  map?: boolean;
}

/**
 * The summary as a request sends it (review of PR 1, M1): every value it shows, whole, and how to render the summary from those
 * values once each is de-identified. A value is de-identified before it is cut, so a cut can never leave part of a name the
 * de-identifier would no longer recognize. A value the map does not hold is never shown (fail closed).
 */
export interface AssessmentSummarySource {
  /** Every text value the summary shows, whole and as saved. */
  values: readonly string[];
  /** The summary with each value replaced by its de-identified form before it is cut. */
  render(sent: ReadonlyMap<string, string>): string | null;
}

/** The assessment as one request gets it: what it works on, and the rest summarized (null when there is nothing else yet). */
export interface AssessmentContext {
  target: ContextTarget;
  /** The summary as saved, never sent as it is (tests and the size report read it). */
  summary: string | null;
  /** What the request sends: src/main/outgoing.ts de-identifies each value, then renders it. */
  source: AssessmentSummarySource | null;
}

/** The tag the summary goes in (src/lib/rules.ts quotes every text so it can never open or close it). */
export const ASSESSMENT_TAG = "assessment-so-far";

/** The shared context builder: every AI request about a case calls it (src/main/sections.ts, case-map-draft.ts, plan-draft.ts). */
export function assessmentContextOf(data: CaseData, target: ContextTarget, sent: SentInFull = {}): AssessmentContext {
  const values = new Set<string>();
  const summary = assessmentSummary(data, target, sent, (value) => {
    values.add(value);
    return value;
  });
  const source: AssessmentSummarySource | null =
    summary === null ? null : { values: [...values], render: (map) => assessmentSummary(data, target, sent, (value) => map.get(value) ?? HIDDEN) };
  return { target, summary, source };
}

/** A value that was not de-identified is never sent: this stands in its place. */
const HIDDEN = "[not shown]";

/* The summary */

/** The longest a value is shown, by kind: enough to know what it is, never enough to retell it. */
const FULL_CUT = { name: 70, short: 60, value: 90, definition: 150, entry: 80, excerpt: 170 };
/** The most lines one list gives; the rest is counted. */
const FULL_LINES = { strengths: 8, facts: 10, risks: 8, strategies: 16, interventions: 10, programs: 20, sections: 11 };
/** A large case is summarized again at this share of every length and list, before any line is left out. */
const COMPACT = 0.6;
let CUT = FULL_CUT;
let MAX_LINES = FULL_LINES;
/** Each value as the summary shows it, before it is cut: as saved, or de-identified (assessmentContextOf's source). */
let SHOWN: (value: string) => string = (value) => value;

function sized(scale: number): void {
  const scaled = <T extends Record<string, number>>(values: T, min: number): T => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Math.max(min, Math.round(value * scale))])) as T;
  CUT = scale === 1 ? FULL_CUT : scaled(FULL_CUT, 30);
  MAX_LINES = scale === 1 ? FULL_LINES : { ...scaled(FULL_LINES, 3), sections: FULL_LINES.sections };
}
/** The whole summary's ceiling (about 2,500 tokens): past it, the last lines give way to a count, so a very large case still fits. */
export const MAX_SUMMARY_CHARS = 10_000;

type Claimish = { value?: unknown } | null | undefined;

/**
 * A text on one line, cut to `max` characters (review of PR 1, M1): only at a space, never inside a word or a [PLACEHOLDER], so
 * no fragment of a name is ever left; a first word longer than the limit gives "…" alone. "" when empty.
 */
export function cut(text: string, max: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line.length <= max) return line;
  let end = line.lastIndexOf(" ", max - 1);
  // A space inside a placeholder ("[PERSON 1 LAST NAME]") is no place to cut: back to before it opens.
  while (end > 0) {
    const open = line.lastIndexOf("[", end);
    if (open === -1 || line.indexOf("]", open) < end) break;
    end = line.lastIndexOf(" ", open - 1);
  }
  if (end <= 0) return "…";
  return line.slice(0, end).replace(/[\s,;:.-]+$/u, "") + "…";
}

/** A value, as the summary shows it (de-identified when it is sent), then cut. */
function shown(value: string, max: number): string {
  return value.trim() === "" ? "" : cut(SHOWN(value), max);
}

function text(claim: Claimish, max?: number): string {
  max ??= CUT.value;
  return typeof claim?.value === "string" ? shown(claim.value, max) : "";
}

function list(claims: unknown, max?: number): string {
  max ??= CUT.name;
  return Array.isArray(claims) ? claims.map((claim) => text(claim as Claimish, max)).filter(Boolean).join(", ") : "";
}

/** "a: b; c: d", leaving out empty values. */
function fields(pairs: ReadonlyArray<readonly [string, string]>): string {
  return pairs.filter(([, value]) => value !== "").map(([label, value]) => (label ? label + ": " + value : value)).join("; ");
}

function more(total: number, shown: number): string[] {
  return total > shown ? ["- and " + (total - shown) + " more"] : [];
}

const PART_STATUS: Record<MapPartStatus, string> = { empty: "empty", draft: "AI draft, not approved", corrected: "hers, not approved", approved: "approved" };

/** Who wrote a map item: the BCBA (she typed or changed it, or every value is hers), the AI, or the AI's fill of the BCBA's item. */
function mapWho(item: Record<string, unknown>): string {
  const filled = Array.isArray(item.aiFilled) && item.aiFilled.length > 0;
  if (typeof item.editedAt === "string") return filled ? "hers, some fields AI" : "hers";
  return "AI";
}

function mapItemLine(part: MapPartId, item: Record<string, unknown>): string {
  const i = item as Record<string, Claimish & Record<string, unknown>>;
  switch (part) {
    case "client":
      return fields([
        ["age", text(i.age)],
        ["diagnosis", fields([["", text(i.diagnosis)], ["", text(i.severityLevel, 40)]])],
        ["school", fields([["", text(i.school, CUT.short)], ["grade", text(i.grade, 30)]])],
        ["IEP", text(i.iep, CUT.short)],
        ["languages", list(item.languages, CUT.short)],
        ["medications", list(item.medications, CUT.short)],
        ["other services", Array.isArray(item.otherServices) ? item.otherServices.map((service) => text((service as { name?: Claimish }).name, 40)).filter(Boolean).join(", ") : ""],
      ]);
    case "caregivers":
      return fields([["", text(i.role, CUT.short)], ["language", text(i.language, 40)], ["availability", text(i.availability, CUT.short)]]);
    case "settings":
      return fields([["", text(i.name, CUT.name)], ["", [text(i.kind, 20), text(i.evidence, 20)].filter(Boolean).join(", ")]]);
    case "deficits":
      return fields([["", text(i.area, CUT.name)], ["impact", text(i.impact)]]);
    case "strengths":
      return fields([["", text(i.text, CUT.short)], ["", text(i.kind, 20)]]);
    case "behaviors": {
      const fn = item.function as { primary?: string[]; secondary?: string[] } | undefined;
      const functions = [(fn?.primary ?? []).join(", "), (fn?.secondary ?? []).length > 0 ? "secondary " + (fn?.secondary ?? []).join(", ") : ""].filter(Boolean).join("; ");
      return fields([["", String(item.id) + " " + text(i.name, CUT.name)], ["definition", text(i.definition, CUT.definition)], ["measure", text(i.measure, 20)], ["function", functions]]);
    }
    case "risks":
      return fields([["", text(i.what, CUT.value)], ["level", text(i.level, 20)], ["behaviors", Array.isArray(item.behaviorIds) ? item.behaviorIds.join(", ") : ""]]);
    case "facts":
      return fields([["", text(i.text, CUT.entry)], ["home", typeof item.homeSection === "number" ? "section " + item.homeSection : ""]]);
    default:
      return "";
  }
}

/** The map parts a summary lists: the open items and the report on the BCBA's sections are the map's notes to her, counted only. */
const SUMMARY_MAP_PARTS = ["client", "caregivers", "settings", "deficits", "strengths", "behaviors", "risks", "facts"] as const satisfies readonly MapPartId[];
const mapLimit = (part: MapPartId): number | undefined => (part === "strengths" || part === "facts" || part === "risks" ? MAX_LINES[part] : undefined);

function mapSummary(data: CaseData, except: ReadonlySet<string>): string[] {
  const view = caseMapView(data);
  const out: string[] = [];
  for (const part of SUMMARY_MAP_PARTS) {
    if (except.has(part)) continue;
    const partView = view.parts[part];
    const items = partView.items as unknown as Array<Record<string, unknown>>;
    const lines = items.map((item) => [mapItemLine(part, item), mapWho(item)] as const).filter(([line]) => line !== "");
    if (lines.length === 0) continue;
    out.push(part + " (" + PART_STATUS[partView.status] + "):");
    const limit = mapLimit(part) ?? lines.length;
    for (const [line, who] of lines.slice(0, limit)) out.push("- " + line + " [" + who + "]");
    out.push(...more(lines.length, limit));
  }
  if (!except.has("openItems")) {
    const open = (view.parts.openItems.items as unknown as Array<{ status?: string }>).filter((item) => item.status === "open").length;
    if (open > 0) out.push("open items: " + open + " open, waiting for the BCBA's answer");
  }
  return out;
}

/** Who wrote a plan item and where it stands; rejected items are left out. */
function planWho(item: { decision: string; by: string; editedAt: string | null; aiFilled?: string[] }): string {
  const decision = decisionOf(item);
  const hers = item.by === "her" || item.editedAt !== null;
  const who = hers ? ((item.aiFilled ?? []).length > 0 ? "hers, some fields AI" : "hers") : "AI";
  return decision === "accepted" ? (hers ? who : "AI, accepted") : who + ", not decided";
}

function planSummary(data: CaseData, except: ReadonlySet<string>, behaviorNames: ReadonlyMap<string, string>): string[] {
  const plan = planView(data);
  const out: string[] = [];
  const live = <T extends { decision: string }>(items: readonly T[]) => items.filter((item) => decisionOf(item) !== "rejected");
  const section = (title: string, lines: string[], limit: number) => {
    if (lines.length === 0) return;
    out.push(title + ":");
    out.push(...lines.slice(0, limit).map((line) => "- " + line));
    out.push(...more(lines.length, limit));
  };
  const behaviors = (ids: readonly string[]) => ids.map((id) => behaviorNames.get(id) ?? id).join(", ");
  if (!except.has("strategies")) {
    section("strategies", live(plan.parts.strategies.items).map((item) => fields([["", text(item.name, CUT.name)], ["", item.kind], ["functions", item.functions.join(", ")]]) + " [" + planWho(item) + "]"), MAX_LINES.strategies);
  }
  if (!except.has("interventions")) {
    section(
      "management entries",
      live(plan.parts.interventions.items).map((item) => fields([["", item.function + " " + item.kind], ["behaviors", behaviors(item.behaviorIds)], ["", text(item.text, CUT.entry)]]) + " [" + planWho(item) + "]"),
      MAX_LINES.interventions,
    );
  }
  if (!except.has("programs")) {
    section(
      "programs",
      live(plan.parts.programs.items).map((item) => fields([["", text(item.title, CUT.name)], ["", item.kind], ["", item.function ?? item.area ?? ""]]) + " [" + planWho(item) + "]"),
      MAX_LINES.programs,
    );
  }
  if (!except.has("glossary")) {
    const entries = live(plan.parts.glossary.items);
    if (entries.length > 0) out.push("glossary: " + entries.length + (entries.length === 1 ? " entry" : " entries") + " (" + entries.filter((item) => decisionOf(item) === "accepted").length + " accepted)");
  }
  if (!except.has("caregiverGoals")) {
    section("caregiver goals", live(plan.parts.caregiverGoals.items).map((item) => text(item.title, CUT.name) + " [" + planWho(item) + "]"), MAX_LINES.programs);
  }
  if (!except.has("abcExamples")) {
    const counts = new Map<string, { all: number; accepted: number }>();
    for (const item of live(plan.parts.abcExamples.items)) {
      const count = counts.get(item.behaviorId) ?? { all: 0, accepted: 0 };
      count.all++;
      if (decisionOf(item) === "accepted") count.accepted++;
      counts.set(item.behaviorId, count);
    }
    section("ABC examples", [...counts].map(([id, count]) => (behaviorNames.get(id) ?? id) + ": " + count.all + " (" + count.accepted + " accepted)"), MAX_LINES.programs);
  }
  if (!except.has("planInputs")) {
    const hours = text(plan.parts.planInputs.items[0]?.weeklyHours ?? null, 40);
    if (hours) out.push("weekly hours of 97153 the BCBA entered: " + hours);
  }
  return out;
}

const SECTION_STATE: Record<string, string> = { hers: "hers", drafted: "AI draft, not approved", approved: "approved" };

function sectionsSummary(data: CaseData, except: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const section of REPORT_SECTIONS) {
    if (except.has(section.id)) continue;
    const summary = sectionSummary(data, section.id);
    const version = summary.approvedVersion ?? summary.currentVersion;
    const body = version === null ? null : versionText(data, section.id, version);
    if (!body || body.trim() === "" || summary.state === "not-started") continue;
    const number = TEMPLATE_SECTIONS.indexOf(section.title as (typeof TEMPLATE_SECTIONS)[number]) + 1;
    out.push("- " + (number > 0 ? number + " " : "") + section.title + " [" + (SECTION_STATE[summary.state] ?? summary.state) + "]: " + shown(body, CUT.excerpt));
  }
  return out.length > 0 ? ["report sections (each cut to its start):", ...out.slice(0, MAX_LINES.sections)] : [];
}

/**
 * The rest of the assessment as one outline, in a fixed order (the case map, the Plan, the report sections), leaving out the target and
 * what the request sends in full. Null when there is nothing else yet.
 */
export function assessmentSummary(data: CaseData, target: ContextTarget, sent: SentInFull = {}, show: (value: string) => string = (value) => value): string | null {
  try {
    SHOWN = show;
    sized(1);
    const full = summaryLines(data, target, sent);
    if (full === null || full.join("\n").length <= MAX_SUMMARY_CHARS) return full?.join("\n") ?? null;
    sized(COMPACT);
    return withinCeiling(summaryLines(data, target, sent) ?? []);
  } finally {
    sized(1);
    SHOWN = (value) => value;
  }
}

function summaryLines(data: CaseData, target: ContextTarget, sent: SentInFull): string[] | null {
  const mapExcept = new Set<string>(target.kind === "map" ? target.parts : sent.map ? MAP_PARTS : []);
  const planExcept = new Set<string>(target.kind === "plan" ? target.parts : []);
  const sectionExcept = new Set<string>([...(sent.sections ?? []), ...(target.kind === "section" ? [target.id] : [])]);
  const behaviorNames = new Map((caseMapView(data).parts.behaviors.items as unknown as Array<{ id: string; name?: Claimish }>).map((item) => [item.id, text(item.name, CUT.name) || item.id]));
  const map = mapSummary(data, mapExcept);
  const plan = planSummary(data, planExcept, behaviorNames);
  const sections = sectionsSummary(data, sectionExcept);
  if (map.length + plan.length + sections.length === 0) return null;
  return [
    ...(map.length > 0 ? ["Case map", ...map] : []),
    ...(plan.length > 0 ? [(map.length > 0 ? "\n" : "") + "Plan", ...plan] : []),
    ...(sections.length > 0 ? [(map.length + plan.length > 0 ? "\n" : "") + "Report", ...sections] : []),
  ];
}

/** The lines that fit under MAX_SUMMARY_CHARS, in order; the rest counted on one last line. */
function withinCeiling(lines: readonly string[]): string {
  const kept: string[] = [];
  let length = 0;
  for (const [index, line] of lines.entries()) {
    if (length + line.length + 1 > MAX_SUMMARY_CHARS - 60) {
      kept.push("(" + (lines.length - index) + " more lines left out to keep this short)");
      break;
    }
    kept.push(line);
    length += line.length + 1;
  }
  return kept.join("\n");
}
