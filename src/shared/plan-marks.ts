/*
 * Out-of-date marks on the plan (the Plan step's D27 and §8 row 4): a part of the case map that changed
 * after a part of the plan was last written marks that plan part, naming what changed. Computed from the
 * versions both keep (no stored mark): a plan part is marked while the newest version of a map part it is
 * built from is later than its own current version; the BCBA's next change to the plan part clears it. The update
 * that proposes only for the gaps is PR 5's.
 */

import type { MapPartId } from "./case-map.ts";
import type { PlanPartId } from "./plan.ts";

/** The map parts each plan part is built from (proposal §3; plan.md). The glossary follows its strategies (its own check). */
export const PLAN_MAP_DEPENDENCIES: Readonly<Record<PlanPartId, readonly MapPartId[]>> = {
  strategies: ["behaviors", "risks"],
  interventions: ["behaviors", "risks"],
  programs: ["behaviors", "deficits", "strengths"],
  glossary: [],
  caregiverGoals: ["caregivers", "behaviors"],
  abcExamples: ["behaviors"],
  behaviorGoals: ["behaviors"],
  // Built from the plan's own programs and goals, not from the map.
  programGoals: [],
  planInputs: [],
};

interface VersionTimes {
  versions: ReadonlyArray<{ number: number; createdAt: string; updatedAt?: string | null }>;
  currentVersion: number | null;
}

const lastTouched = (version: { createdAt: string; updatedAt?: string | null }) => version.updatedAt ?? version.createdAt;

/** For each plan part with a version, the map parts that changed after it, in the map's order; parts with none left out. */
export function planOutOfDate(map: Partial<Record<MapPartId, VersionTimes>>, plan: Partial<Record<PlanPartId, VersionTimes>>): Array<{ part: PlanPartId; changed: MapPartId[] }> {
  const out: Array<{ part: PlanPartId; changed: MapPartId[] }> = [];
  for (const [part, dependencies] of Object.entries(PLAN_MAP_DEPENDENCIES) as Array<[PlanPartId, readonly MapPartId[]]>) {
    const own = plan[part];
    const current = own?.versions.find((version) => version.number === own.currentVersion);
    if (!current) continue;
    const since = lastTouched(current);
    const changed = dependencies.filter((dependency) => (map[dependency]?.versions ?? []).some((version) => Date.parse(lastTouched(version)) > Date.parse(since)));
    if (changed.length > 0) out.push({ part, changed });
  }
  return out;
}
