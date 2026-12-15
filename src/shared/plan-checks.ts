/*
 * The plan's code checks (proposal §5; D19 to D21): what the code catches in the plan before
 * the BCBA's agency's QA does. Free, run on every plan item that is not rejected, the BCBA's included,
 * after every change, and soft: they only flag, the BCBA can accept with them open, and nothing is
 * ever rewritten. The AI review (PR 2) catches the subtle cases.
 *
 * Kept cautious on purpose (the T2 and T3 lesson): when the code cannot read a number, a
 * threshold or a role plainly, it says nothing.
 *
 * - Clash (D20): a prompt delay or wait shorter than a behavior's latency (the behavior could
 *   never be scored), a delivery after calm shorter than its offset (the episode is not over),
 *   a proximity distance larger than its elopement distance; only for items linked to the
 *   behavior through its blocks, and only parameters whose role says what they are.
 * - Replacement (§5.2): a block with no functionally equivalent replacement, or one whose
 *   outcome is "other" (check it).
 * - Extinction and punishment (D21): the BCBA's never-list plus the names of extinction and
 *   punishment, in English and in Spanish, on every plan text; a name inside a negation ("no
 *   extinction is used", "instead of time-out") is not flagged.
 * - The cheap ones of §5.4: management entries per behavior or group, the safety step first,
 *   glossary coverage and numbers, the "Implementation:" label, varied openings, task
 *   analyses of 4 to 6 steps, baselines in multiples of 10.
 */

import { FUNCTION_NAMES, type FunctionName } from "./case-map.ts";
import { thresholdPairs } from "./case-map-thresholds.ts";
import { partOfItem, reviewedBeforeEdit, type PlanReviewFinding } from "./plan-review.ts";
import { plainNumber, parameterFeet, parameterSeconds, parameterValueText } from "./plan-compute.ts";
import {
  EQUIVALENT_OUTCOMES,
  blockContent,
  entryCovers,
  functionBlocks,
  isRejected,
  strategyFingerprint,
  type PlanMapInput,
  type PlanParameter,
  type PlanPartId,
  type PlanView,
} from "./plan.ts";
import { acronymHits, writingFindings, type WritingGroup } from "./writing-checks.ts";

export interface ItemRef {
  part: PlanPartId;
  id: string;
}

/** Where a finding is looked at: a function's block, the programs, the glossary or the caregiver goals. */
export type PlanViewId = `fn:${FunctionName}` | "programs" | "glossary" | "goals" | "abc";

export type PlanFinding = { view: PlanViewId; function: FunctionName | null } & (
  | { kind: "prompt-before-latency"; behaviorName: string; latency: number; item: ItemRef; itemName: string; label: string; seconds: number }
  | { kind: "delivery-before-offset"; behaviorName: string; offset: number; item: ItemRef; itemName: string; label: string; seconds: number }
  | { kind: "proximity-beyond-elopement"; behaviorName: string; elopementFeet: number; item: ItemRef; itemName: string; label: string; feet: number }
  | { kind: "no-replacement" }
  | { kind: "no-equivalent-replacement"; programs: Array<{ item: ItemRef; name: string; outcome: string | null }> }
  | { kind: "replacement-outcome-other"; item: ItemRef; itemName: string }
  | { kind: "replacement-no-outcome"; item: ItemRef; itemName: string }
  | { kind: "aversive"; item: ItemRef; itemName: string; term: string }
  | { kind: "no-management"; unitName: string }
  | { kind: "two-management"; unitName: string; items: ItemRef[] }
  | { kind: "safety-first-missing"; unitName: string; item: ItemRef }
  | { kind: "glossary-missing"; item: ItemRef; itemName: string }
  | { kind: "glossary-orphan"; item: ItemRef }
  | { kind: "glossary-number"; item: ItemRef; itemName: string; number: string }
  | { kind: "glossary-stale"; item: ItemRef; itemName: string }
  | { kind: "implementation-label"; item: ItemRef; itemName: string }
  | { kind: "few-openings"; distinct: number; total: number }
  | { kind: "task-analysis-steps"; item: ItemRef; itemName: string; steps: number }
  | { kind: "baseline-not-ten"; item: ItemRef; itemName: string; percent: number }
  /** The BCBA's writing answers on a text the BCBA pastes into ABA Matrix (src/shared/writing-checks.ts): one per item and kind. */
  | { kind: "writing"; item: ItemRef; itemName: string; group: WritingGroup; excerpt: string; detail?: string }
  /** A finding of the AI review (PR 2, D19), on the items it names; `stale` when one of them changed since the review read it. */
  | { kind: "ai-review"; review: PlanReviewFinding["kind"]; items: ItemRef[]; why: string; procedure: string | null; behaviorName: string | null; stale: boolean }
);

export type PlanFindingKind = PlanFinding["kind"];

/** The groups of the "Antes de QA" view, in its order. */
export const FINDING_GROUPS = ["clash", "replacement", "aversive", "writing", "other"] as const;
export type FindingGroup = (typeof FINDING_GROUPS)[number];

export function findingGroup(kind: PlanFindingKind): FindingGroup {
  if (kind === "prompt-before-latency" || kind === "delivery-before-offset" || kind === "proximity-beyond-elopement") return "clash";
  if (kind === "no-replacement" || kind === "no-equivalent-replacement" || kind === "replacement-outcome-other" || kind === "replacement-no-outcome") return "replacement";
  if (kind === "aversive") return "aversive";
  if (kind === "writing") return "writing";
  return "other";
}

/** The group of "Antes de QA" a finding goes in: the AI review's by what it reports. */
export function groupOf(finding: PlanFinding): FindingGroup {
  if (finding.kind !== "ai-review") return findingGroup(finding.kind);
  return finding.review === "clash" ? "clash" : finding.review === "not-equivalent" ? "replacement" : finding.review === "aversive" ? "aversive" : "other";
}

/** The items a finding is about, so the item's card can show it. */
export function findingItems(finding: PlanFinding): ItemRef[] {
  if ("item" in finding) return [finding.item];
  if ("items" in finding) return finding.items;
  if (finding.kind === "no-equivalent-replacement") return finding.programs.map((program) => program.item);
  return [];
}

/** A behavior as the checks read it from the map: its name and the texts its thresholds are in. */
export interface CheckedMapBehavior {
  id: string;
  name: { value: string } | null;
  definition: { value: string } | null;
  onset: { value: string } | null;
  offset: { value: string } | null;
}

export interface PlanCheckInput {
  plan: PlanView;
  map: Omit<PlanMapInput, "behaviors"> & { behaviors: ReadonlyArray<PlanMapInput["behaviors"][number] & CheckedMapBehavior> };
  /** The HBI intro the BCBA confirmed, when the BCBA did: the BCBA's text is checked too. */
  hbiIntro?: string | null;
}

const text = (claim: { value: string } | null | undefined) => claim?.value ?? "";

/* Thresholds of a behavior, read only when plain */

/**
 * A latency is read only from a clause that says the child does not start: "does not begin
 * within 5 seconds", "no empieza en 5 s". A bare "within 10 seconds" is no latency: it may be a
 * rate window ("3 or more times within 10 seconds") or when the behavior starts ("begins within
 * 5 seconds of a demand"), so it gives none (review of PR 1, finding 3).
 */
const LATENCY_CUE =
  /(?<!\p{L})(?:(?:does\s+not|doesn't|did\s+not|do\s+not|fails?\s+to|failing\s+to|no)\s+(?:begin|start|respond|initiat|comply|follow)\p{L}*|without\s+(?:starting|beginning|responding|initiating|complying)|latency|no\s+(?:empieza|inicia|comienza|responde|cumple)|sin\s+(?:empezar|iniciar|responder|comenzar|cumplir))(?!\p{L})/iu;
const OFFSET_CUE = /\b(?:stopped|stops|ceased|ceases|no\s+longer|has\s+not\s+occurred|without\s+the\s+behavior|in\s+a\s+row|consecutive|ends?\s+when|termina|ha\s+parado|sin\s+la\s+conducta|seguidos)\b/iu;
const ELOPEMENT = /\b(?:elop\w*|runs?\s+away|running\s+away|ran\s+away|bolt\w*|fuga\w*|se\s+escapa|escaparse)\b/iu;

/** The one value in seconds the clauses give, or null when none or more than one. */
function oneSeconds(clauses: readonly string[]): number | null {
  const values = new Set<number>();
  for (const clause of clauses) {
    for (const pair of thresholdPairs(clause)) {
      if (pair.unit === "s") values.add(Number(pair.value));
      if (pair.unit === "min") values.add(Number(pair.value) * 60);
    }
  }
  return values.size === 1 ? [...values][0] : null;
}

const clausesOf = (value: string) => value.split(/[.;\n]/u).filter((clause) => clause.trim() !== "");

/** The behavior's latency: seconds without starting, from its onset or its definition, when the text says so plainly. */
export function latencySeconds(behavior: CheckedMapBehavior): number | null {
  const clauses = [...clausesOf(text(behavior.onset)), ...clausesOf(text(behavior.definition))].filter((clause) => LATENCY_CUE.test(clause));
  return oneSeconds(clauses);
}

/** The behavior's offset: seconds without the behavior that end an episode, from its offset (or its definition's ending clause). */
export function offsetSeconds(behavior: CheckedMapBehavior): number | null {
  const offset = clausesOf(text(behavior.offset));
  if (offset.length > 0) return oneSeconds(offset);
  return oneSeconds(clausesOf(text(behavior.definition)).filter((clause) => OFFSET_CUE.test(clause)));
}

/** An elopement's distance in feet, from its definition or onset, when the behavior is an elopement and gives one distance. */
export function elopementFeet(behavior: CheckedMapBehavior): number | null {
  if (!ELOPEMENT.test(`${text(behavior.name)} ${text(behavior.definition)}`)) return null;
  const values = new Set<number>();
  for (const clause of [...clausesOf(text(behavior.definition)), ...clausesOf(text(behavior.onset))]) {
    for (const pair of thresholdPairs(clause)) {
      if (pair.unit === "ft") values.add(Number(pair.value));
      if (pair.unit === "m") values.add(Math.round(Number(pair.value) * 3.281 * 10) / 10);
    }
  }
  return values.size === 1 ? [...values][0] : null;
}

/* Extinction and punishment (D21) */

const B = "(?<!\\p{L})";
const E = "(?!\\p{L})";
/** The BCBA's never-list (rules/interventions.md) and the names of extinction and punishment, English then Spanish. */
const AVERSIVE_TERMS: ReadonlyArray<{ term: string; pattern: RegExp }> = [
  ["extinction", `(?:escape\\s+|sensory\\s+|attention\\s+|automatic\\s+)?extinction`],
  ["punishment", `punish(?:ment|ments|ing|ed|es)?`],
  // "Each time out in the community" is the occasion sense of "time", no time-out: excluded by what comes before, for the spaced form only;
  // "time-out" and "timeout" are always the procedure (review round 2, finding 1; check 3).
  ["time-out", `time-outs?|timeouts?|(?<!(?:each|every|any|one|first|next|last|this|that|some)\\s+)time\\s+outs?`],
  ["response cost", `response[\\s-]+cost`],
  ["overcorrection", `over[\\s-]?correct(?:ion|ing|ed)?`],
  ["planned ignoring", `planned[\\s-]+ignoring`],
  ["response blocking", `response[\\s-]+blocking`],
  ["hand-over-hand", `hand[\\s-]+over[\\s-]+hand`],
  ["physical guidance to force", `physical(?:ly)?\\s+guid(?:e|ed|es|ing|ance)[^.;:]{0,40}?\\bforc(?:e|es|ed|ing)`],
  ["restraint", `(?<!self[\\s-])restrain(?:t|ts|ed|ing|s)?(?![\\s-]?free)`],
  ["seclusion", `seclu(?:sion|de|ded)`],
  ["reprimand", `reprimand(?:s|ed|ing)?`],
  ["ignore the behavior", `ignor(?:e|es|ed|ing)\\s+(?:the|his|her|their|this)\\s+(?:behavior|tantrums?|crying|screaming|whining)`],
  ["do not allow escape", `(?:do(?:es)?\\s+not|don't|doesn't|never)\\s+(?:allow|permit|let)\\b[^.;:]{0,30}?\\bescap(?:e|ing)`],
  ["remove the privilege", `(?:remov|tak)(?:e|es|ed|ing)\\s+(?:away\\s+)?(?:a|the|his|her|their)?\\s*privileges?|loss\\s+of\\s+privileges?`],
  ["extinción", `extinci[oó]n`],
  ["castigo", `castig(?:o|os|ar|a|ado)`],
  ["tiempo fuera", `tiempo[\\s-]+fuera`],
  ["costo de respuesta", `cost[oe]\\s+de\\s+(?:la\\s+)?respuesta`],
  ["sobrecorrección", `sobre[\\s-]?correcci[oó]n`],
  ["ignorar planificado", `ignor(?:ar|ado)\\s+(?:planificado|planeado|de\\s+forma\\s+planificada)`],
  ["bloqueo de respuesta", `bloqueo\\s+de\\s+(?:la\\s+)?respuesta`],
  ["mano sobre mano", `mano\\s+sobre\\s+mano`],
  ["restricción física", `(?:restricci[oó]n|contenci[oó]n|sujeci[oó]n)\\s+f[ií]sica`],
  // "Aislamiento social" is a deficit, not a procedure: only seclusion as a consequence (review nit 11).
  ["aislamiento", `seclusi[oó]n|aislamiento\\s+(?:como\\s+consecuencia|en\\s+(?:un|una|el|la)\\s+(?:cuarto|sala|habitaci[oó]n|espacio))`],
  ["reprimenda", `reprimenda|rega[nñ](?:o|os|ar|arlo|arla)`],
  ["ignorar la conducta", `ignorar\\s+(?:la|su)\\s+(?:conducta|rabieta|berrinche)`],
  ["no permitir el escape", `no\\s+(?:permitir|dejar)\\b[^.;:]{0,30}?\\bescap\\p{L}*`],
  ["quitar privilegios", `(?:quit|retir)(?:ar|a|an|ó|aron|ará|arán)(?:le|les)?\\s+(?:el|los|un|sus)?\\s*privilegios?|p[eé]rdida\\s+de\\s+privilegios?`],
].map(([term, source]) => ({ term, pattern: new RegExp(`${B}(?:${source})${E}`, "giu") }));

/**
 * A negation that governs the name: right before it, with at most three small words between
 * ("does not use planned ignoring", "no extinction", "instead of time-out", "nunca se usa
 * castigo"). Only whole words count, with Unicode boundaries, so the "ni" of "niño" is no
 * negation; and a negation of the child's behavior earlier in the clause ("If he does not stop
 * within 10 seconds, the RBT uses planned ignoring") does not reach the name (review of PR 1,
 * findings 1 and 2).
 */
const NEGATION_BEFORE = new RegExp(
  [
    "(?<!\\p{L})(?:no|not|never|without|nor|neither|avoid|avoids|avoided|avoiding|instead\\s+of|rather\\s+than|other\\s+than|except|excluding",
    "|nunca|sin|ni|jam[aá]s|evita|evitar|evitando|en\\s+lugar\\s+de|en\\s+vez\\s+de|excepto)(?!\\p{L})",
    "(?:\\s+(?:the|any|a|an|use|uses|used|using|of|planned|apply|applies|applied|applying|be|is|are|will|el|la|los|las|un|una|uso|usar|usa|usan|usará|aplica|aplicar|aplicará|se|de|del|ning[uú]n|ninguna)(?!\\p{L})){0,3}\\s*$",
  ].join(""),
  "iu",
);
/** Or right after it, with at most one word between: "extinction is not used", "time-out procedures will never be used", "hand over hand prompting is avoided", "no se usa". */
const NEGATION_AFTER =
  /^[\s,)"']*(?:\p{L}+\s+)?(?:(?:is|are|was|were|will|would|should|shall|must|can|may)\s+)?(?:not|never|no)\s+(?:be\s+)?(?:used|implemented|applied|included|recommended|part|an?\s+option|considered)|^[\s,)"']*(?:\p{L}+\s+)?(?:is|are)\s+(?:never|not)(?!\p{L})|^[\s,)"']*(?:\p{L}+\s+)?(?:(?:is|are|will\s+be)\s+)?avoided(?!\p{L})|^[\s,)"']*(?:no|nunca)\s+(?:se\s+)?(?:usa|utiliza|aplica|emplea|incluye|recomienda)/iu;

/** The first name of the BCBA's never-list a text uses, not inside a negation; null when none. */
export function aversiveTerm(value: string): string | null {
  for (const { term, pattern } of AVERSIVE_TERMS) if (namedOutsideNegation(value, pattern)) return term;
  return null;
}

/** Whether a text names what a pattern (global) matches at least once outside a negation, read as aversiveTerm reads the BCBA's never-list. */
export function namedOutsideNegation(value: string, pattern: RegExp): boolean {
  pattern.lastIndex = 0;
  for (const match of value.matchAll(pattern)) {
    const at = match.index ?? 0;
    const before = value.slice(0, at);
    // The clause that names it: after a sentence's end, a colon, a comma, "then" or "entonces".
    const clause = before.split(/[.;:,!?\n]|(?<!\p{L})(?:then|entonces)(?!\p{L})/iu).at(-1) ?? "";
    // "Do not allow escape" carries its own "not": only what comes before it can negate it.
    if (NEGATION_BEFORE.test(clause)) continue;
    if (NEGATION_AFTER.test(value.slice(at + match[0].length))) continue;
    return true;
  }
  return false;
}

/* The checks */

/** A parameter's unit, as words that may follow its value ("1 to 2 min", "5 seconds"). */
const UNIT_WORDS: Readonly<Record<string, RegExp>> = {
  s: /\s*(?:s|secs?|seconds?)\.?$/iu,
  min: /\s*(?:mins?|minutes?)\.?$/iu,
  ft: /\s*(?:ft|feet|foot)\.?$/iu,
};

/**
 * The numbers a parameter's value gives: one plain number ("5"), each end of a range or a
 * choice ("1 to 2", "1-2", "1 or 2"), or a floor ("5 or more", "at least 5"), with the
 * parameter's own unit allowed after it ("1 to 2 min"). PR 2's real check flagged "2 minutes"
 * in an entry whose strategy gives "1 to 2" min, which no plain number reads. Anything else gives none.
 * (An emergency number such as 911 never needs an exemption: the glossary check reads only numbers with a unit.)
 */
export function parameterNumbers(value: string, unit = ""): number[] {
  let trimmed = value.trim();
  const unitWords = UNIT_WORDS[unit];
  if (unitWords) trimmed = trimmed.replace(unitWords, "").trim();
  const floor = /^(?:at\s+least\s+)?(\d+(?:[.,]\d+)?)(?:\s+or\s+(?:more|longer|above|over))?$/iu.exec(trimmed);
  if (floor) return [Number(floor[1].replace(",", "."))];
  const plain = plainNumber(trimmed);
  if (plain !== null) return [plain];
  if (!/^\d+(?:[.,]\d+)?(?:\s*(?:to|-|–|or|and|a|o|y)\s*\d+(?:[.,]\d+)?)+$/iu.test(trimmed)) return [];
  return [...trimmed.matchAll(/\d+(?:[.,]\d+)?/gu)].map((match) => Number(match[0].replace(",", ".")));
}

const nameOf = (claim: { value: string } | null | undefined, fallback: string) => claim?.value.trim() || fallback;

export function planChecks(input: PlanCheckInput): PlanFinding[] {
  const { plan, map } = input;
  const findings: PlanFinding[] = [];
  const blocks = functionBlocks(map);
  const strategies = plan.parts.strategies.items.filter((item) => !isRejected(item));
  const strategyById = new Map(strategies.map((strategy) => [strategy.id, strategy]));
  const programs = plan.parts.programs.items.filter((item) => !isRejected(item));
  const glossary = plan.parts.glossary.items.filter((item) => !isRejected(item));
  const behaviorsById = new Map(map.behaviors.map((behavior) => [behavior.id, behavior]));
  const strategyName = (id: string) => nameOf(strategyById.get(id)?.name, id);

  for (const block of blocks) {
    const fn = block.function;
    const view = `fn:${fn}` as const;
    const content = blockContent(plan, fn);

    // Clashes (D20): the block's preventive strategies, the strategies of the entries that cover the behavior, and the block's replacements.
    for (const behavior of block.behaviors) {
      const checked = behaviorsById.get(behavior.id);
      if (!checked) continue;
      const latency = latencySeconds(checked);
      const offset = offsetSeconds(checked);
      const elopement = elopementFeet(checked);
      if (latency === null && offset === null && elopement === null) continue;
      const linked: Array<{ item: ItemRef; name: string; parameters: readonly PlanParameter[] }> = [];
      const seen = new Set<string>();
      const link = (part: PlanPartId, id: string, name: string, parameters: readonly PlanParameter[]) => {
        if (seen.has(id)) return;
        seen.add(id);
        linked.push({ item: { part, id }, name, parameters });
      };
      for (const strategy of content.preventive) link("strategies", strategy.id, nameOf(strategy.name, strategy.id), strategy.parameters);
      for (const entry of [...content.positive, ...content.maladaptive]) {
        if (entry.kind === "maladaptive" && !entry.behaviorIds.includes(behavior.id)) continue;
        for (const id of entry.strategyIds) {
          const strategy = strategyById.get(id);
          if (strategy) link("strategies", id, nameOf(strategy.name, id), strategy.parameters);
        }
      }
      for (const program of content.replacements) link("programs", program.id, nameOf(program.title, program.id), program.parameters);
      for (const { item, name, parameters } of linked) {
        for (const parameter of parameters) {
          if (parameter.role === "prompt-delay" && latency !== null) {
            const seconds = parameterSeconds(parameter);
            if (seconds !== null && seconds < latency) findings.push({ view, function: fn, kind: "prompt-before-latency", behaviorName: behavior.name, latency, item, itemName: name, label: parameter.label, seconds });
          }
          if (parameter.role === "calm-before-delivery" && offset !== null) {
            const seconds = parameterSeconds(parameter);
            if (seconds !== null && seconds < offset) findings.push({ view, function: fn, kind: "delivery-before-offset", behaviorName: behavior.name, offset, item, itemName: name, label: parameter.label, seconds });
          }
          if (parameter.role === "proximity" && elopement !== null) {
            const feet = parameterFeet(parameter);
            if (feet !== null && feet > elopement) findings.push({ view, function: fn, kind: "proximity-beyond-elopement", behaviorName: behavior.name, elopementFeet: elopement, item, itemName: name, label: parameter.label, feet });
          }
        }
      }
    }

    // A functionally equivalent replacement for every function (§5.2).
    const fitting = content.replacements.filter((program) => program.outcome !== null && (EQUIVALENT_OUTCOMES[fn] as readonly string[]).includes(program.outcome));
    if (content.replacements.length === 0) findings.push({ view, function: fn, kind: "no-replacement" });
    else if (fitting.length === 0) {
      // A replacement whose outcome is not chosen yet says so on its own; it is not "another function's" (review nit 14).
      const others = content.replacements.filter((program) => program.outcome !== "other" && program.outcome !== null);
      if (others.length > 0)
        findings.push({ view, function: fn, kind: "no-equivalent-replacement", programs: others.map((program) => ({ item: { part: "programs", id: program.id }, name: nameOf(program.title, program.id), outcome: program.outcome })) });
    }
    for (const program of content.replacements) {
      if (program.outcome === "other") findings.push({ view, function: fn, kind: "replacement-outcome-other", item: { part: "programs", id: program.id }, itemName: nameOf(program.title, program.id) });
      if (program.outcome === null) findings.push({ view, function: fn, kind: "replacement-no-outcome", item: { part: "programs", id: program.id }, itemName: nameOf(program.title, program.id) });
    }

    // One management entry per behavior or group, the safety step first for a dangerous one (§5.4).
    for (const unit of block.units) {
      const entries = content.maladaptive.filter((entry) => entryCovers(entry, unit));
      if (entries.length === 0) findings.push({ view, function: fn, kind: "no-management", unitName: unit.name });
      if (entries.length > 1) findings.push({ view, function: fn, kind: "two-management", unitName: unit.name, items: entries.map((entry) => ({ part: "interventions", id: entry.id })) });
      if (unit.dangerous) for (const entry of entries) if (!entry.safetyFirst) findings.push({ view, function: fn, kind: "safety-first-missing", unitName: unit.name, item: { part: "interventions", id: entry.id } });
    }
  }

  // Extinction and punishment, on every plan text (D21).
  const scan = (part: PlanPartId, id: string, name: string, view: PlanViewId, fn: FunctionName | null, texts: ReadonlyArray<string>) => {
    for (const value of texts) {
      const term = aversiveTerm(value);
      if (term) {
        findings.push({ view, function: fn, kind: "aversive", item: { part, id }, itemName: name, term });
        return;
      }
    }
  };
  const paramTexts = (parameters: readonly PlanParameter[]) => parameters.flatMap((parameter) => [parameter.label, text(parameter.value)]);
  const blockOf = (fn: string | null): { view: PlanViewId; fn: FunctionName | null } =>
    fn && (FUNCTION_NAMES as readonly string[]).includes(fn) ? { view: `fn:${fn as FunctionName}`, fn: fn as FunctionName } : { view: "glossary", fn: null };
  for (const strategy of strategies) {
    const where = strategy.kind === "antecedent" && strategy.functions.length > 0 ? blockOf(strategy.functions[0]) : { view: "glossary" as const, fn: null };
    scan("strategies", strategy.id, nameOf(strategy.name, strategy.id), where.view, where.fn, [text(strategy.name), ...paramTexts(strategy.parameters)]);
  }
  for (const entry of plan.parts.interventions.items.filter((item) => !isRejected(item))) {
    const where = blockOf(entry.function);
    const unitName = entry.behaviorIds.map((id) => nameOf(behaviorsById.get(id)?.name, id)).join("; ") || "Positive";
    scan("interventions", entry.id, entry.kind === "positive" ? "Positive" : unitName, where.view, where.fn, [text(entry.text)]);
  }
  for (const program of programs) {
    scan("programs", program.id, nameOf(program.title, program.id), "programs", null, [text(program.title), text(program.definition), ...program.procedure.map(text), ...program.targets.map(text), ...paramTexts(program.parameters)]);
  }
  for (const entry of glossary) scan("glossary", entry.id, strategyName(entry.strategyId), "glossary", null, [text(entry.definition), text(entry.implementation)]);
  for (const goal of plan.parts.caregiverGoals.items.filter((item) => !isRejected(item))) scan("caregiverGoals", goal.id, nameOf(goal.title, goal.id), "goals", null, [text(goal.title), text(goal.procedure)]);
  if (input.hbiIntro) {
    const term = aversiveTerm(input.hbiIntro);
    // The intro is on the rail of the function views: "Ver" opens the first block (review nit 17).
    const first = blocks[0]?.function ?? null;
    if (term) findings.push({ view: first ? `fn:${first}` : "glossary", function: first, kind: "aversive", item: { part: "planInputs", id: "plan" }, itemName: "Hypothesis Based Interventions", term });
  }

  // The BCBA's writing answers on the texts the BCBA pastes into ABA Matrix (p1q4, p1q13 and the rest): one finding per item and kind.
  // Abbreviations (p1q7) are read per section of the report the texts are pasted into (item 179): one written in full, in
  // parentheses after its name, anywhere in that section's texts is spelled out (a glossary entry's name counts); one never
  // spelled out there is flagged once, on the first item that uses it.
  type Abbreviation = { part: PlanPartId; id: string; name: string; view: PlanViewId; fn: FunctionName | null; token: string; excerpt: string };
  const abbreviations = new Map<string, { texts: string[]; used: Abbreviation[] }>();
  /** Adds a text to its report section's pool, by the section ABA Matrix receives it in (plan-copy.ts). */
  const pool = (section: number, part: PlanPartId, id: string, name: string, view: PlanViewId, fn: FunctionName | null, own: string) => {
    const key = String(section);
    const group = abbreviations.get(key) ?? { texts: [], used: [] };
    abbreviations.set(key, group);
    group.texts.push(own);
    for (const hit of acronymHits(own)) if (hit.detail) group.used.push({ part, id, name, view, fn, token: hit.detail, excerpt: hit.sentence });
  };
  const write = (section: number, part: PlanPartId, id: string, name: string, view: PlanViewId, fn: FunctionName | null, texts: ReadonlyArray<string>, lead = "") => {
    const seen = new Set<WritingGroup>();
    for (const value of texts) {
      for (const found of writingFindings(value, { kind: "field" })) {
        if (seen.has(found.group)) continue;
        seen.add(found.group);
        findings.push({ view, function: fn, kind: "writing", item: { part, id }, itemName: name, group: found.group, excerpt: found.excerpt, ...(found.detail !== undefined ? { detail: found.detail } : {}) });
      }
    }
    pool(section, part, id, name, view, fn, [lead, ...texts].filter((value) => value.trim() !== "").join("\n\n"));
  };
  // Section 14 in the order it is pasted: the intro, then the blocks' strategy names and replacement titles, then the entries.
  if (input.hbiIntro) {
    const first = blocks[0]?.function ?? null;
    write(14, "planInputs", "plan", "Hypothesis Based Interventions", first ? `fn:${first}` : "glossary", first, [input.hbiIntro]);
  }
  for (const strategy of strategies) {
    if (strategy.kind !== "antecedent" || strategy.functions.length === 0) continue;
    const where = blockOf(strategy.functions[0]);
    pool(14, "strategies", strategy.id, nameOf(strategy.name, strategy.id), where.view, where.fn, text(strategy.name));
  }
  for (const program of programs) if (program.kind === "replacement") pool(14, "programs", program.id, nameOf(program.title, program.id), "programs", null, text(program.title));
  for (const entry of plan.parts.interventions.items.filter((item) => !isRejected(item))) {
    const where = blockOf(entry.function);
    const unitName = entry.behaviorIds.map((id) => nameOf(behaviorsById.get(id)?.name, id)).join("; ") || "Positive";
    write(14, "interventions", entry.id, entry.kind === "positive" ? "Positive" : unitName, where.view, where.fn, [text(entry.text)]);
  }
  for (const program of programs) write(program.kind === "replacement" ? 11 : 12, "programs", program.id, nameOf(program.title, program.id), "programs", null, [text(program.definition), ...program.procedure.map(text)]);
  for (const entry of glossary) write(15, "glossary", entry.id, strategyName(entry.strategyId), "glossary", null, [text(entry.definition), text(entry.implementation)], strategyName(entry.strategyId) + ":");
  for (const goal of plan.parts.caregiverGoals.items.filter((item) => !isRejected(item))) write(16, "caregiverGoals", goal.id, nameOf(goal.title, goal.id), "goals", null, [text(goal.procedure)]);
  for (const { texts, used } of abbreviations.values()) {
    const all = texts.join("\n\n");
    const flagged = new Set<string>();
    const items = new Set<string>();
    for (const use of used) {
      if (flagged.has(use.token) || items.has(use.part + ":" + use.id) || all.includes("(" + use.token + ")") || all.includes("(" + use.token + "s)")) continue;
      flagged.add(use.token);
      items.add(use.part + ":" + use.id);
      findings.push({ view: use.view, function: use.fn, kind: "writing", item: { part: use.part, id: use.id }, itemName: use.name, group: "acronym", excerpt: use.excerpt, detail: use.token });
    }
  }

  // The glossary (D13, D15; §5.4).
  const entryFor = new Map<string, (typeof glossary)[number]>();
  for (const entry of glossary) if (!entryFor.has(entry.strategyId)) entryFor.set(entry.strategyId, entry);
  for (const strategy of strategies) {
    if (!entryFor.has(strategy.id)) findings.push({ view: "glossary", function: null, kind: "glossary-missing", item: { part: "strategies", id: strategy.id }, itemName: nameOf(strategy.name, strategy.id) });
  }
  const openings = new Set<string>();
  let written = 0;
  for (const entry of glossary) {
    const strategy = strategyById.get(entry.strategyId);
    const item = { part: "glossary" as const, id: entry.id };
    if (!strategy) {
      findings.push({ view: "glossary", function: null, kind: "glossary-orphan", item });
      continue;
    }
    const itemName = nameOf(strategy.name, strategy.id);
    const body = `${text(entry.definition)} ${text(entry.implementation)}`;
    if (/(?:^|\n|\.\s+)\s*implementation\s*:/iu.test(body)) findings.push({ view: "glossary", function: null, kind: "implementation-label", item, itemName });
    if (entry.writtenFrom !== null && entry.writtenFrom !== strategyFingerprint(strategy)) findings.push({ view: "glossary", function: null, kind: "glossary-stale", item, itemName });
    const allowed = strategy.parameters.flatMap((parameter) => parameterNumbers(parameterValueText(text(parameter.value)), parameter.unit).map((value) => ({ value, unit: parameter.unit })));
    for (const pair of thresholdPairs(body)) {
      const unit = pair.unit === "m" ? null : pair.unit;
      if (unit === null) continue;
      if (!allowed.some((allow) => allow.value === Number(pair.value) && allow.unit === unit)) {
        findings.push({ view: "glossary", function: null, kind: "glossary-number", item, itemName, number: `${pair.value} ${unit}` });
        break;
      }
    }
    const implementation = text(entry.implementation).trim();
    if (implementation !== "") {
      written++;
      openings.add(implementation.split(/\s+/u).slice(0, 2).join(" ").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ""));
    }
  }
  // Fewer than three openings only matters once the glossary has a few entries.
  if (written >= 5 && openings.size < 3) findings.push({ view: "glossary", function: null, kind: "few-openings", distinct: openings.size, total: written });

  // Programs (§5.4).
  for (const program of programs) {
    const item = { part: "programs" as const, id: program.id };
    const itemName = nameOf(program.title, program.id);
    const steps = program.procedure.filter((step) => step.value.trim() !== "").length;
    if (program.measure === "task-analysis-steps" && steps > 0 && (steps < 4 || steps > 6)) findings.push({ view: "programs", function: null, kind: "task-analysis-steps", item, itemName, steps });
    for (const claim of [program.baseline.caregiverPercent, program.baseline.override]) {
      const percent = plainNumber(claim?.value, { percent: true });
      if (percent !== null && percent % 10 !== 0) {
        findings.push({ view: "programs", function: null, kind: "baseline-not-ten", item, itemName, percent });
        break;
      }
    }
  }
  for (const goal of plan.parts.caregiverGoals.items.filter((item) => !isRejected(item))) {
    const percent = plainNumber(goal.baselinePercent?.value, { percent: true });
    if (percent !== null && percent % 10 !== 0) findings.push({ view: "goals", function: null, kind: "baseline-not-ten", item: { part: "caregiverGoals", id: goal.id }, itemName: nameOf(goal.title, goal.id), percent });
  }
  return findings;
}


/**
 * The AI review's findings (PR 2, D19), as findings beside the code's: each on the items it
 * names, in the view where they are decided, marked when one of them changed since the review
 * read it ("Revisado antes de tu edición"). An item no longer in the plan is left out of it; a
 * finding with no item left goes to its behavior's (or its function's) block.
 */
export function reviewFindings(input: Pick<PlanCheckInput, "plan" | "map">): PlanFinding[] {
  const review = input.plan.review;
  if (!review || review.status !== "done") return [];
  const behaviors = new Map(input.map.behaviors.map((behavior) => [behavior.id, behavior]));
  const blocks = functionBlocks(input.map);
  const fnOfBehavior = (id: string): FunctionName | null => blocks.find((block) => block.behaviors.some((behavior) => behavior.id === id))?.function ?? null;
  const out: PlanFinding[] = [];
  for (const finding of review.findings) {
    const ids = finding.kind === "clash" || finding.kind === "not-equivalent" ? finding.itemIds : finding.kind === "aversive" ? [finding.itemId] : finding.itemId ? [finding.itemId] : [];
    const items = ids.flatMap((id) => {
      const part = partOfItem(input.plan, id);
      return part ? [{ part, id }] : [];
    });
    const first = items[0];
    const behaviorId = finding.kind === "clash" || finding.kind === "safety-missing" ? finding.behaviorId : null;
    let fn: FunctionName | null = finding.kind === "not-equivalent" ? finding.function : behaviorId ? fnOfBehavior(behaviorId) : null;
    let view: PlanViewId | null = fn ? ("fn:" + fn) as PlanViewId : null;
    if (first) {
      const item = (input.plan.parts[first.part].items as unknown as ReadonlyArray<Record<string, unknown>>).find((candidate) => candidate.id === first.id)!;
      if (first.part === "interventions" && typeof item.function === "string" && (FUNCTION_NAMES as readonly string[]).includes(item.function)) fn = item.function as FunctionName;
      if (first.part === "programs") fn = item.kind === "replacement" && typeof item.function === "string" ? (item.function as FunctionName) : null;
      if (first.part === "strategies") fn = item.kind === "antecedent" && Array.isArray(item.functions) && item.functions.length > 0 ? (item.functions[0] as FunctionName) : null;
      if (first.part === "glossary") fn = null;
      view = fn ? (("fn:" + fn) as PlanViewId) : first.part === "programs" ? "programs" : "glossary";
    }
    if (!view) continue;
    const name = behaviorId ? (behaviors.get(behaviorId)?.name?.value ?? behaviorId) : null;
    out.push({ view, function: fn, kind: "ai-review", review: finding.kind, items, why: finding.why, procedure: finding.kind === "aversive" ? finding.procedure : null, behaviorName: name, stale: reviewedBeforeEdit(review, input.plan, finding) });
  }
  return out;
}
