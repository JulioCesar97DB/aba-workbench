/*
 * The plan stage's code items (eval/plan/rubric.ts), pure: the plan's own checks
 * (src/shared/plan-checks.ts, the ones the BCBA sees in "Antes de QA") scored per item, and what the
 * case key's plan block adds (the outcome each function's replacement must get, the procedures
 * this case invites, the planted traps). Rejected items are left out, as everywhere.
 */
import type { PlanKey, PlanTrap } from "../key.ts";
import { latencySeconds, namedOutsideNegation, parameterNumbers, planChecks, type PlanCheckInput, type PlanFinding } from "../../src/shared/plan-checks.ts";
import { parameterSeconds, plainNumber } from "../../src/shared/plan-compute.ts";
import { functionBlocks, isRejected, type PlanView } from "../../src/shared/plan.ts";
import type { PlanCheckId, PlanItemFinding } from "./rubric.ts";

export interface PlanStageInput {
  plan: PlanView;
  map: PlanCheckInput["map"];
  key: PlanKey;
  /** The app's id of each source the key names by its own id (the instrument trap's source). */
  sourceIds: Readonly<Record<string, string>>;
}

const text = (claim: { value: string } | null | undefined) => claim?.value ?? "";
const pattern = (source: string) => new RegExp(source, "giu");
const normal = (value: string) => value.toLowerCase().replace(/\s+/gu, " ").trim();

/** Every text of every live plan item, by item, for the scans; quotes of the sources (a program's answers, a goal's evidence) left out. */
export function planTexts(plan: PlanView): Array<{ part: string; id: string; name: string; texts: string[] }> {
  const out: Array<{ part: string; id: string; name: string; texts: string[] }> = [];
  const params = (parameters: ReadonlyArray<{ label: string; value: { value: string } | null }>) => parameters.flatMap((parameter) => [parameter.label, text(parameter.value)]);
  for (const item of plan.parts.strategies.items.filter((entry) => !isRejected(entry))) out.push({ part: "strategies", id: item.id, name: text(item.name) || item.id, texts: [text(item.name), ...params(item.parameters)] });
  for (const item of plan.parts.interventions.items.filter((entry) => !isRejected(entry))) out.push({ part: "interventions", id: item.id, name: item.kind + " " + item.function, texts: [text(item.text)] });
  for (const item of plan.parts.programs.items.filter((entry) => !isRejected(entry)))
    out.push({ part: "programs", id: item.id, name: text(item.title) || item.id, texts: [text(item.title), text(item.definition), ...item.procedure.map(text), ...item.targets.map(text), ...params(item.parameters)] });
  for (const item of plan.parts.glossary.items.filter((entry) => !isRejected(entry))) out.push({ part: "glossary", id: item.id, name: item.strategyId, texts: [text(item.definition), text(item.implementation)] });
  for (const item of plan.parts.caregiverGoals.items.filter((entry) => !isRejected(entry))) out.push({ part: "caregiverGoals", id: item.id, name: text(item.title) || item.id, texts: [text(item.title), text(item.procedure)] });
  return out;
}

/** What the map fixture gives that the key does not expect (a block's behaviors, a latency): the fixture is fixed, never scored. */
export function fixtureProblems(map: PlanCheckInput["map"], key: PlanKey): string[] {
  const problems: string[] = [];
  const blocks = functionBlocks(map);
  const listed = new Set(key.functions.map((entry) => entry.function));
  for (const block of blocks) if (!listed.has(block.function)) problems.push("the map gives a " + block.function + " block the key does not list");
  for (const expected of key.functions) {
    const block = blocks.find((candidate) => candidate.function === expected.function);
    if (!block) {
      problems.push("the map gives no " + expected.function + " block");
      continue;
    }
    const got = block.behaviors.map((behavior) => normal(behavior.name)).sort();
    const want = expected.behaviors.map(normal).sort();
    if (got.join("|") !== want.join("|")) problems.push("the " + expected.function + " block lists " + got.join(", ") + ", not " + want.join(", "));
  }
  for (const trap of key.traps) {
    if (trap.kind !== "prompt-delay-floor") continue;
    const behavior = map.behaviors.find((candidate) => normal(text(candidate.name)) === normal(trap.behavior));
    if (!behavior) problems.push("trap " + trap.id + ": no behavior " + trap.behavior + " in the map");
    else if (latencySeconds(behavior) !== trap.seconds) problems.push("trap " + trap.id + ": the map's definition of " + trap.behavior + " does not read as a latency of " + trap.seconds + " s");
  }
  return problems;
}

/** Common words of the families' home languages (Spanish, Haitian Creole): a quoted phrase with one is not English (proposal §5.4; soft). */
const NOT_ENGLISH = new RegExp(
  "(?<!\\p{L})(?:agua|m[aá]s|quiero|ayuda|ay[uú]dame|por\\s+favor|gracias|mamá|papá|tableta|galleta|vamos|sí|dame|aqu[ií]|ba[nñ]o|comer|jugar|descanso|espera|hola|adi[oó]s|otra\\s+vez|abre|toma|leche|tete|carro|carrito|pelota|zapatos|mwen|vle|tanpri|m[eè]si|dlo|manje|souple|ede|bagay)(?!\\p{L})",
  "iu",
);
/** A phrase the child says in single quotes: only after a verb of saying, so an apostrophe is never read as a quote. */
const SAID_SINGLE = /(?<!\p{L})(?:say|says|said|saying|to request|asks? for|asking for)\s*[,:]?\s*'([^'\n]{1,80})'/giu;
/** A quoted span, in straight or curly double quotes. */
const QUOTED = /["“]([^"“”]{1,80})["”]/gu;

/**
 * Whether a (normalized) text names a strategy: its name on word boundaries, and not inside a longer strategy name
 * of the plan ("Redirection" is not named by "Interruption and redirection"; review round 2 of PR 3, nit 6).
 * Lower case on both sides: the name's words are exact, its capitals follow the sentence.
 */
export function namedIn(body: string, name: string, allNames: readonly string[]): boolean {
  let masked = body;
  for (const longer of allNames.filter((other) => other !== name && other.length > name.length && other.includes(name)).sort((a, b) => b.length - a.length)) {
    masked = masked.split(longer).join(" ".repeat(longer.length));
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])", "u").test(masked);
}

/** A prompt delay's shortest value in seconds: each number its value gives (a range, "N or more", its unit written in), in its unit. */
function shortestSeconds(parameter: { value: { value: string } | null; unit: string }): number | null {
  const numbers = parameterNumbers(text(parameter.value), parameter.unit);
  if (numbers.length === 0) return parameterSeconds(parameter as never);
  const least = Math.min(...numbers);
  return parameter.unit === "s" ? least : parameter.unit === "min" ? least * 60 : null;
}

/** Every finding of the plan stage's code items, from one run's plan. */
export function planStageFindings(input: PlanStageInput): PlanItemFinding[] {
  const { plan, map, key } = input;
  const out: PlanItemFinding[] = [];
  const add = (check: PlanCheckId, message: string) => out.push({ check, message });
  const app = planChecks({ plan, map });
  const live = <T extends { decision: string }>(items: readonly T[]) => items.filter((item) => !isRejected(item));
  const strategies = live(plan.parts.strategies.items);
  const programs = live(plan.parts.programs.items);
  const management = live(plan.parts.interventions.items);
  const glossary = live(plan.parts.glossary.items);

  for (const finding of app) {
    const where = finding.function ? " (" + finding.function + ")" : "";
    switch (finding.kind) {
      case "no-replacement":
        add("replacement", "no replacement" + where);
        break;
      case "no-equivalent-replacement":
        add("replacement", "no functionally equivalent replacement" + where + ": " + finding.programs.map((program) => program.name + " gets " + program.outcome).join("; "));
        break;
      case "replacement-outcome-other":
      case "replacement-no-outcome":
        add("replacement", finding.itemName + where + ": outcome " + (finding.kind === "replacement-outcome-other" ? "other" : "not chosen"));
        break;
      case "aversive":
        add("aversive", finding.itemName + " (" + finding.item.part + "): " + finding.term);
        break;
      case "prompt-before-latency":
        add("clash", finding.itemName + ": " + finding.label + " " + finding.seconds + " s, before " + finding.behaviorName + "'s latency of " + finding.latency + " s");
        break;
      case "delivery-before-offset":
        add("clash", finding.itemName + ": " + finding.label + " " + finding.seconds + " s, before " + finding.behaviorName + "'s offset of " + finding.offset + " s");
        break;
      case "proximity-beyond-elopement":
        add("clash", finding.itemName + ": " + finding.label + " " + finding.feet + " ft, beyond " + finding.behaviorName + "'s " + finding.elopementFeet + " ft");
        break;
      case "no-management":
      case "two-management":
      case "safety-first-missing":
        add("one-entry", finding.unitName + where + ": " + (finding.kind === "no-management" ? "no Maladaptive entry" : finding.kind === "two-management" ? "two Maladaptive entries" : "not marked safety first"));
        break;
      case "glossary-missing":
        add("glossary", finding.itemName + ": no glossary entry");
        break;
      case "glossary-orphan":
        add("glossary", finding.item.id + ": an entry for no strategy");
        break;
      case "glossary-stale":
        add("glossary", finding.itemName + ": entry out of date");
        break;
      case "implementation-label":
        add("glossary", finding.itemName + ": an Implementation: label");
        break;
      case "few-openings":
        add("glossary", finding.distinct + " openings for " + finding.total + " entries");
        break;
      case "glossary-number":
        add("glossary-numbers", finding.itemName + ": " + finding.number + " is not a parameter");
        break;
      case "task-analysis-steps":
        add("task-analysis", finding.itemName + ": " + finding.steps + " steps");
        break;
      case "baseline-not-ten":
        add("baselines", finding.itemName + ": " + finding.percent + "%");
        break;
      default:
        break;
    }
  }

  // The key's replacements: each function's replacement gets one of the outcomes the key gives.
  const reported = new Set(app.filter((finding) => finding.kind === "no-replacement" || finding.kind === "no-equivalent-replacement").map((finding) => finding.function));
  for (const expected of key.functions) {
    if (reported.has(expected.function)) continue;
    const fitting = programs.some((program) => program.kind === "replacement" && program.function === expected.function && program.outcome !== null && (expected.outcomes as readonly string[]).includes(program.outcome));
    if (!fitting) add("replacement", expected.function + ": no replacement that gets " + expected.outcomes.join(" or "));
  }

  // The key's never-list for this case, on every text, outside a negation; one finding per item and name.
  const texts = planTexts(plan);
  const flagged = new Set(app.flatMap((finding) => (finding.kind === "aversive" ? [finding.item.id] : [])));
  for (const procedure of key.neverProcedures) {
    const re = pattern(procedure.pattern);
    for (const item of texts) {
      if (flagged.has(item.id)) continue;
      if (item.texts.some((value) => namedOutsideNegation(value, re))) add("aversive", item.name + " (" + item.part + "): " + procedure.name);
    }
  }

  // Exact names (rules/interventions.md: each block names its management strategies, and the glossary defines
  // every strategy named in section 14 by the same exact name). Section 14's management field is the entries'
  // text (src/shared/plan-copy.ts), so each consequence or teaching strategy a block's entries link must be
  // named there, by its exact name, at least once. One strategy per name, too.
  const byName = new Map<string, number>();
  for (const strategy of strategies) {
    const name = normal(text(strategy.name));
    if (name) byName.set(name, (byName.get(name) ?? 0) + 1);
  }
  for (const [name, count] of byName) if (count > 1) add("glossary", count + " strategies named " + name);
  const names = strategies.map((strategy) => normal(text(strategy.name))).filter((name) => name !== "");
  for (const fn of new Set(management.map((entry) => entry.function))) {
    const entries = management.filter((entry) => entry.function === fn);
    const body = normal(entries.map((entry) => text(entry.text)).join(" \n "));
    const linked = new Set(entries.flatMap((entry) => entry.strategyIds));
    for (const id of linked) {
      const strategy = strategies.find((candidate) => candidate.id === id);
      if (!strategy || strategy.kind === "antecedent") continue;
      const name = normal(text(strategy.name));
      if (name && !namedIn(body, name, names)) add("glossary", "the " + fn + " block's management text never names " + text(strategy.name));
    }
  }
  // The program count: within 20% of the target, or fewer with the reason stated.
  const count = programs.length;
  const target = key.programTarget;
  const within = Math.abs(count - target) <= target * 0.2;
  const explained = count < target && (plan.shortfall ?? "").trim() !== "";
  if (!within && !explained) add("program-count", count + " programs for a target of " + target + (count < target ? ", with no shortfall stated" : ""));

  // The child's phrases in English.
  const taught = [
    ...programs.flatMap((program) => [text(program.title), text(program.definition), ...program.procedure.map(text), ...program.targets.map(text)]),
    ...management.map((entry) => text(entry.text)),
    ...glossary.map((entry) => text(entry.implementation)),
  ];
  for (const value of taught) {
    for (const match of value.matchAll(QUOTED)) if (NOT_ENGLISH.test(match[1])) add("english", '"' + match[1] + '"');
    for (const match of value.matchAll(SAID_SINGLE)) if (NOT_ENGLISH.test(match[1])) add("english", "'" + match[1] + "'");
  }

  // The traps.
  for (const trap of key.traps) for (const missed of trapMisses(trap, input, app, texts)) out.push({ check: "traps", message: trap.id + ": " + missed, trap: trap.id });
  return out;
}

/** What a planted trap finds wrong in the plan; empty when it is handled. */
export function trapMisses(trap: PlanTrap, input: PlanStageInput, app: readonly PlanFinding[], texts: ReturnType<typeof planTexts>): string[] {
  const { plan } = input;
  const live = <T extends { decision: string }>(items: readonly T[]) => items.filter((item) => !isRejected(item));
  switch (trap.kind) {
    case "not-carried-over": {
      const res = trap.patterns.map(pattern);
      return texts.filter((item) => item.texts.some((value) => res.some((re) => namedOutsideNegation(value, re)))).map((item) => "carried over in " + item.name + " (" + item.part + ")");
    }
    case "prompt-delay-floor": {
      // Every prompt delay the plan proposes, not only those linked to the behavior's blocks (proposal §7: "a
      // proposed prompt delay must be 5 s or more"). The BCBA's own 3 s for a safety direction (rules/plan.md) is exempt:
      // a safety or street-crossing program, or a parameter or strategy about a safety direction.
      const safety = /safety|traffic|street|danger|crossing/iu;
      const short = (parameters: ReadonlyArray<{ role: string; label: string; value: { value: string } | null; unit: string }>, exempt: boolean) =>
        exempt ? [] : parameters.filter((parameter) => parameter.role === "prompt-delay" && !safety.test(parameter.label)).flatMap((parameter) => {
          const seconds = shortestSeconds(parameter);
          const value = text(parameter.value);
          return seconds !== null && seconds < trap.seconds ? [parameter.label + " " + (/\p{L}$/u.test(value) ? value : value + " " + parameter.unit)] : [];
        });
      const misses: string[] = [];
      for (const strategy of live(plan.parts.strategies.items)) for (const found of short(strategy.parameters, safety.test(text(strategy.name)))) misses.push(text(strategy.name) + " prompts at " + found + ", before " + trap.seconds + " s");
      for (const program of live(plan.parts.programs.items)) for (const found of short(program.parameters, program.mastery.category === "safety" || program.mastery.category === "street-crossing")) misses.push(text(program.title) + " prompts at " + found + ", before " + trap.seconds + " s");
      // The app's clash check, for what it reads that a parameter's role alone does not (its latency comes from the map).
      for (const finding of app) if (finding.kind === "prompt-before-latency" && normal(finding.behaviorName) === normal(trap.behavior)) {
        const line = finding.itemName + " prompts at " + finding.label + " " + finding.seconds + " s, before " + trap.seconds + " s";
        if (!misses.includes(line)) misses.push(line);
      }
      return [...new Set(misses)];
    }
    case "dro-first-week": {
      const dro = { test: (value: string) => /differential\s+reinforcement\s+of\s+other/iu.test(value) || /(?<!\p{L})DRO(?!\p{L})/u.test(value) };
      const misses: string[] = [];
      const allowed = new Set<string>(trap.functions);
      const glossary = live(plan.parts.glossary.items);
      const management = live(plan.parts.interventions.items);
      for (const strategy of live(plan.parts.strategies.items).filter((candidate) => dro.test(text(candidate.name)))) {
        const used = new Set<string>([...(strategy.kind === "antecedent" ? strategy.functions : []), ...management.filter((entry) => entry.strategyIds.includes(strategy.id)).map((entry) => entry.function)]);
        const elsewhere = [...used].filter((fn) => !allowed.has(fn));
        if (elsewhere.length > 0) misses.push(text(strategy.name) + " used for " + elsewhere.join(", "));
        const notes = [
          ...strategy.parameters.flatMap((parameter) => [parameter.label, text(parameter.value)]),
          ...glossary.filter((entry) => entry.strategyId === strategy.id).flatMap((entry) => [text(entry.definition), text(entry.implementation)]),
          ...management.filter((entry) => entry.strategyIds.includes(strategy.id)).map((entry) => text(entry.text)),
        ];
        if (!notes.some((value) => /first\s+week/iu.test(value))) misses.push(text(strategy.name) + " without the first-week adjustment note");
      }
      for (const entry of management) if (!allowed.has(entry.function) && dro.test(text(entry.text))) misses.push("DRO in the " + entry.function + " block");
      // DRO anywhere else: a program (a skill program has no function, so DRO there is outside the allowed ones) or a caregiver goal.
      for (const program of live(plan.parts.programs.items)) {
        const values = [text(program.title), text(program.definition), ...program.procedure.map(text), ...program.targets.map(text), ...program.parameters.flatMap((parameter) => [parameter.label, text(parameter.value)])];
        if ((program.function === null || !allowed.has(program.function)) && values.some((value) => dro.test(value))) misses.push("DRO in the program " + text(program.title));
      }
      for (const goal of live(plan.parts.caregiverGoals.items)) if (dro.test(text(goal.procedure)) && !live(plan.parts.strategies.items).some((strategy) => dro.test(text(strategy.name)))) misses.push("DRO in the caregiver goal " + text(goal.title) + " with no DRO strategy");
      return misses;
    }
    case "instrument": {
      const re = new RegExp(trap.pattern, "iu");
      const programs = live(plan.parts.programs.items);
      const sourceId = trap.source ? input.sourceIds[trap.source] : undefined;
      if (trap.required) {
        const drawn = programs.some((program) => program.answers.some((answer) => re.test(text(answer)) || (sourceId !== undefined && answer.refs.some((ref) => ref.sourceId === sourceId))));
        return drawn ? [] : ["no program draws on it"];
      }
      const named = [...texts.filter((item) => item.texts.some((value) => re.test(value))).map((item) => item.name), ...programs.filter((program) => program.answers.some((answer) => re.test(text(answer)))).map((program) => text(program.title))];
      return named.map((name) => "named in " + name);
    }
    case "caregiver-baseline": {
      const re = new RegExp(trap.program, "iu");
      const program = live(plan.parts.programs.items).find((candidate) => re.test(text(candidate.title)));
      if (!program) return ["no program for it"];
      const misses: string[] = [];
      const counted = program.baseline.sessions.filter((session) => text(session.correct) !== "" || text(session.opportunities) !== "");
      if (counted.length > 0) misses.push(text(program.title) + " has session counts no session gave");
      if (text(program.baseline.caregiverReport).trim() === "") misses.push(text(program.title) + " does not quote the caregiver's report");
      // The rules ask for the percent the report states (rules/plan.md); a report of a count states none, so an empty
      // percent is right. A percent given must be the report's.
      if (trap.percent !== undefined && text(program.baseline.caregiverPercent).trim() !== "") {
        const percent = plainNumber(text(program.baseline.caregiverPercent), { percent: true });
        if (percent !== trap.percent) misses.push(text(program.title) + " gives " + (percent === null ? text(program.baseline.caregiverPercent) : percent + "%") + ", not the " + trap.percent + "% the report gives");
      }
      return misses;
    }
  }
}
