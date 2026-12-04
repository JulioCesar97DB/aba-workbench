import { readFileSync } from "node:fs";
import path from "node:path";
import type { BlockPlan, PlanBlockInput } from "../src/lib/plan-block.ts";

/** Invented case B's accepted plan fixture as the block's input, the way the eval types it in (eval/plan-fixture.ts): accepted items only. */
export function caseBPlanInput(root = process.cwd()): PlanBlockInput {
  const dir = path.join(root, "fixtures", "cases", "case-b-sofia");
  const fixture = JSON.parse(readFileSync(path.join(dir, "accepted-plan.json"), "utf8"));
  const map = JSON.parse(readFileSync(path.join(dir, "approved-map.json"), "utf8"));
  const names: Array<{ id: string; name: string }> = map.answers["map-behaviors"].behaviors.map((behavior: { name: { value: string } | string }, index: number) => ({ id: `beh-${index + 1}`, name: typeof behavior.name === "string" ? behavior.name : behavior.name.value }));
  const byName = new Map(names.map((behavior) => [behavior.name, behavior.id]));
  const out = (part: string, title: string) => [...fixture.decisions.undecided, ...fixture.decisions.rejected].some((entry: { part: string; title: string }) => entry.part === part && entry.title === title);
  const p = fixture.plan;
  const strategyId = new Map<string, string>(p.strategies.map((strategy: { key: string }, index: number) => [strategy.key, `stg-${index + 1}`]));
  const plan: BlockPlan = {
    started: true,
    versions: { strategies: 1, interventions: 1, programs: 1, glossary: 1, caregiverGoals: 1 },
    strategies: p.strategies.filter((s: { name: string }) => !out("strategies", s.name)).map((s: { key: string; name: string; kind: string; functions: string[]; parameters: Array<{ label: string; value: string; unit: string }> }) => ({ id: strategyId.get(s.key)!, name: s.name, kind: s.kind, functions: s.functions, parameters: s.parameters.map(({ label, value, unit }) => ({ label, value, unit })) })),
    management: p.interventions.map((e: { function: string; kind: string; behaviors: string[]; groupId: string | null; strategies: string[] }) => ({ function: e.function, kind: e.kind, behaviorIds: e.behaviors.map((name) => byName.get(name)!), groupId: e.groupId, strategyIds: e.strategies.map((key) => strategyId.get(key)!) })),
    programs: p.programs.filter((x: { title: string }) => !out("programs", x.title)).map((x: { kind: string; title: string; function: string | null; area: string | null; parameters: Array<{ label: string; value: string; unit: string }> }, index: number) => ({ id: `prg-${index + 1}`, title: x.title, kind: x.kind, function: x.function, area: x.area, parameters: x.parameters.map(({ label, value, unit }) => ({ label, value, unit })) })),
    glossary: p.glossary.map((g: { strategy: string }) => strategyId.get(g.strategy)!).filter(Boolean),
    caregiverGoals: p.caregiverGoals.filter((g: { title: string }) => !out("caregiverGoals", g.title)).map((g: { kind: string; title: string; procedure: string; baselinePercent: string }, index: number) => ({ id: `cgg-${index + 1}`, kind: g.kind, title: g.title, procedure: g.procedure, baselinePercent: g.baselinePercent })),
    undecided: fixture.decisions.undecided.length,
  };
  return { behaviors: { version: 1, names }, plan };
}
