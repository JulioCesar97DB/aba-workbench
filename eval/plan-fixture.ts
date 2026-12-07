import type { Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AbaApi } from "../src/shared/api.ts";

/*
 * pnpm eval --map <map> --plan <plan>: after the approved map, each run's case gets an invented
 * accepted plan (the Plan step's PR 4: section requests carry the BCBA's accepted plan in the case map
 * block). The plan is typed in through window.aba, as the BCBA would add items by hand (each added
 * item is the BCBA's, accepted), then the fixture's undecided items are brought back to undecided and
 * its rejected items rejected, so the block's leaving-out and its count are exercised.
 * The judge (prompt v5) reads the same accepted plan as the BCBA's (acceptedPlanForJudge).
 * The fixture holds invented data only (fixtures/cases/<case>/accepted-plan.json).
 */

interface Parameter {
  label: string;
  role: string;
  value: string;
  unit: string;
}

export interface PlanFixtureData {
  plan: {
    strategies: Array<{ key: string; name: string; kind: string; functions: string[]; parameters: Parameter[] }>;
    interventions: Array<{ function: string; kind: string; behaviors: string[]; groupId: string | null; strategies: string[]; text: string; safetyFirst: boolean }>;
    programs: Array<{ kind: string; title: string; function: string | null; outcome: string | null; area: string | null; definition: string; procedure: string[]; targets: string[]; measure: string; parameters: Parameter[]; mastery: { category: string } }>;
    glossary: Array<{ strategy: string; definition: string; implementation: string }>;
    caregiverGoals: Array<{ kind: string; title: string; procedure: string; baselinePercent: string }>;
    /** T6: the ABC examples the BCBA accepted, by behavior name, each part as the BCBA would keep it, with the source it was taken from. */
    abcExamples?: Array<{ behavior: string; antecedent: string; response: string; consequence: string; from: string }>;
    /** T6: the weekly hours of 97153 the BCBA typed. */
    weeklyHours?: string;
  };
  decisions: { undecided: Array<{ part: string; title: string }>; rejected: Array<{ part: string; title: string }> };
}

export interface PlanFixture {
  /** Its file, relative to the repository, and a hash of its bytes: what the results record. */
  label: string;
  data: PlanFixtureData;
}

export function readPlanFixture(root: string, file: string): PlanFixture {
  const full = path.resolve(file);
  const raw = readFileSync(full);
  const data = JSON.parse(raw.toString("utf8")) as PlanFixtureData;
  if (!data.plan?.strategies || !data.plan.programs || !data.decisions) throw new Error("the plan fixture has no plan or no decisions.");
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 12);
  return { label: `${path.relative(root, full)} (${hash})`, data };
}

const titled = (list: ReadonlyArray<{ part: string; title: string }>, part: string, title: string) => list.some((entry) => entry.part === part && entry.title === title);

/** Whether an item of the fixture is accepted: every item but those the fixture leaves undecided or rejects. */
function accepted(data: PlanFixtureData, part: string, title: string): boolean {
  return !titled(data.decisions.undecided, part, title) && !titled(data.decisions.rejected, part, title);
}

/**
 * The accepted plan as the section judge reads it (judge prompt v5; the owner's decision of 2026-12-02): every accepted item by
 * its exact name, what each strategy's parameters are, what each program is tied to, and the caregiver goals, so a section that
 * names one is not read as inventing it. What the BCBA has not decided or rejected is not in it.
 */
export function acceptedPlanForJudge(fixture: PlanFixture | null): string | null {
  if (!fixture) return null;
  const { plan } = fixture.data;
  const params = (list: Parameter[]) => (list.length > 0 ? ` (${list.map((p) => `${p.label} ${p.value} ${p.unit === "other" ? "" : p.unit}`.trim()).join("; ")})` : "");
  const strategies = plan.strategies.filter((s) => accepted(fixture.data, "strategies", s.name));
  const lines = [
    "Strategies and procedures the BCBA accepted:",
    ...strategies.map((s) => `- ${s.name}: ${s.kind}${s.functions.length > 0 ? `, preventive in ${s.functions.join(", ")}` : ""}${params(s.parameters)}`),
    "Programs the BCBA accepted:",
    ...plan.programs.filter((p) => accepted(fixture.data, "programs", p.title)).map((p) => `- ${p.title}: ${p.kind === "replacement" ? `replacement for ${p.function}` : "skill acquisition"}${p.area ? `, area ${p.area}` : ""}`),
    "Caregiver goals the BCBA accepted:",
    ...plan.caregiverGoals.filter((g) => accepted(fixture.data, "caregiverGoals", g.title)).map((g) => `- ${g.title}: ${g.procedure}${g.baselinePercent ? ` Baseline ${g.baselinePercent}%.` : ""}`),
    // T6: what Assessments Conducted and Summary and Recommendations are given, so a section that uses them is not read as inventing them.
    ...(plan.abcExamples?.length ? ["ABC examples the BCBA accepted (Assessments Conducted):", ...plan.abcExamples.map((e) => `- ${e.behavior}: before: ${e.antecedent} | behavior: ${e.response} | after: ${e.consequence} (from ${e.from})`)] : []),
    ...(plan.weeklyHours ? [`Weekly hours of direct therapy (97153) the BCBA entered: ${plan.weeklyHours}.`] : []),
  ];
  return lines.join("\n");
}

/** Types the fixture's plan into the case through window.aba, then sets the fixture's undecided and rejected items. */
export async function enterPlanFromFixture(page: Page, caseId: string, fixture: PlanFixture): Promise<{ items: number; undecided: number; rejected: number }> {
  return page.evaluate(
    async ({ caseId, data }) => {
      const api = (globalThis as unknown as { aba: AbaApi }).aba;
      const read = await api.getPlan(caseId);
      if (read.outcome !== "read") throw new Error("the plan could not be read (" + read.outcome + ").");
      const behaviorIds = new Map(read.map.parts.behaviors.items.map((item) => [((item as { name?: { value: string } | null }).name?.value ?? "").trim(), item.id]));
      const value = (text: string) => ({ value: text, check: null });
      const added: Array<{ part: string; title: string; id: string }> = [];
      const add = async (part: string, input: Record<string, unknown>, title: string) => {
        const result = (await api.addMapItem(caseId, part as never, "items", JSON.stringify(input), null)) as { outcome: string; itemId?: string };
        if (result.outcome !== "saved" || !result.itemId) throw new Error("could not add a " + part + " item (" + result.outcome + ").");
        added.push({ part, title, id: result.itemId });
        return result.itemId;
      };
      const strategyIds = new Map<string, string>();
      for (const s of data.plan.strategies) strategyIds.set(s.key, await add("strategies", { name: value(s.name), kind: s.kind, functions: s.functions, parameters: s.parameters.map((p) => ({ ...p, value: value(p.value) })), tracesTo: [] }, s.name));
      for (const e of data.plan.interventions) {
        const ids = e.behaviors.map((name) => behaviorIds.get(name));
        if (ids.some((id) => !id)) throw new Error("a management entry names a behavior the approved map does not have: " + e.behaviors.join(", "));
        await add("interventions", { function: e.function, kind: e.kind, behaviorIds: ids, groupId: e.groupId, text: value(e.text), strategyIds: e.strategies.map((key) => strategyIds.get(key)!), safetyFirst: e.safetyFirst }, e.function + ":" + e.behaviors.join(","));
      }
      for (const p of data.plan.programs)
        await add("programs", { kind: p.kind, title: value(p.title), function: p.function, outcome: p.outcome, area: p.area, definition: value(p.definition), procedure: p.procedure.map(value), targets: p.targets.map(value), measure: p.measure, parameters: p.parameters.map((q) => ({ ...q, value: value(q.value) })), mastery: { category: p.mastery.category, override: null } }, p.title);
      for (const g of data.plan.glossary) await add("glossary", { strategyId: strategyIds.get(g.strategy)!, definition: value(g.definition), implementation: value(g.implementation) }, g.strategy);
      for (const g of data.plan.caregiverGoals) await add("caregiverGoals", { kind: g.kind, title: value(g.title), procedure: value(g.procedure), baselinePercent: value(g.baselinePercent), masteryOverride: null }, g.title);
      // T6: the BCBA's accepted ABC examples, typed as the BCBA would (so with no ref: the section attributes them from the sources), and the BCBA's weekly hours.
      for (const [index, e] of (data.plan.abcExamples ?? []).entries()) {
        const behaviorId = behaviorIds.get(e.behavior);
        if (!behaviorId) throw new Error("an ABC example names a behavior the approved map does not have: " + e.behavior);
        await add("abcExamples", { behaviorId, antecedent: value(e.antecedent), response: value(e.response), consequence: value(e.consequence) }, e.behavior + ":" + index);
      }
      if (data.plan.weeklyHours) await add("planInputs", { weeklyHours: value(data.plan.weeklyHours) }, "planInputs");
      const pick = (list: Array<{ part: string; title: string }>, decision: "proposed" | "rejected") =>
        list.map((entry) => {
          const item = added.find((candidate) => candidate.part === entry.part && candidate.title === entry.title);
          if (!item) throw new Error("the fixture decides an item it does not have: " + entry.part + " " + entry.title);
          return { part: entry.part, itemId: item.id, decision };
        });
      const changes = [...pick(data.decisions.undecided, "proposed"), ...pick(data.decisions.rejected, "rejected")];
      if (changes.length > 0) {
        const decided = (await api.decidePlanItems(caseId, changes as never, {}, false)) as { outcome: string };
        if (decided.outcome !== "saved") throw new Error("could not set the fixture's decisions (" + decided.outcome + ").");
      }
      return { items: added.length, undecided: data.decisions.undecided.length, rejected: data.decisions.rejected.length };
    },
    { caseId, data: fixture.data },
  );
}
