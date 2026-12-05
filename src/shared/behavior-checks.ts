import type { CheckedBehavior } from "./definition-checks.ts";
import { writingFindings, type WritingGroup } from "./writing-checks.ts";

/*
 * The BCBA's answers on the target behaviors as checks on the case map (questionnaire of 2026-11-27):
 * 8 to 14 behaviors (p6q11), 2 or 3 examples and 3 non-examples each (p6q12), and the BCBA's writing
 * rules on the texts the BCBA pastes into ABA Matrix field by field (the definition, its onset and
 * offset, the examples and non-examples). Deterministic, no AI, beside the dead-man and overlap
 * checks of definition-checks.ts.
 */

/** How many behaviors the BCBA writes (p6q11). */
export const BEHAVIOR_COUNT = { min: 8, max: 14 } as const;
/** How many examples (p6q12: 2 to 3, covering the functions) and non-examples (3). */
export const EXAMPLE_COUNT = { min: 2, max: 3 } as const;
export const NON_EXAMPLE_COUNT = 3;

/** The behaviors' fields the BCBA pastes into ABA Matrix, in the order the form shows them. */
export const BEHAVIOR_TEXT_FIELDS = ["definition", "onset", "offset", "examples", "nonExamples"] as const;
export type BehaviorTextField = (typeof BEHAVIOR_TEXT_FIELDS)[number];

export type BehaviorTextWarning =
  | { kind: "examples"; count: number }
  | { kind: "non-examples"; count: number }
  | { kind: "writing"; field: BehaviorTextField; group: WritingGroup; excerpt: string; detail?: string };

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && typeof (value as { value?: unknown }).value === "string") return (value as { value: string }).value;
  return "";
}

function textsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map(textOf).filter((text) => text.trim() !== "") : [];
}

/** Too few or too many behaviors for the BCBA's practice, once the map has any. */
export function behaviorCountWarning(count: number): { kind: "few" | "many"; count: number } | null {
  if (count === 0) return null;
  if (count < BEHAVIOR_COUNT.min) return { kind: "few", count };
  if (count > BEHAVIOR_COUNT.max) return { kind: "many", count };
  return null;
}

/**
 * Each behavior's warnings, by its id: the counts of examples and non-examples, once it has a
 * definition (an empty item the BCBA just added is not warned about), and one writing finding per
 * field and kind.
 */
export function behaviorTextWarnings(behaviors: readonly CheckedBehavior[]): Map<string, BehaviorTextWarning[]> {
  const out = new Map<string, BehaviorTextWarning[]>();
  for (const behavior of behaviors) {
    const warnings: BehaviorTextWarning[] = [];
    if (textOf(behavior.definition).trim() !== "") {
      const examples = textsOf(behavior.examples).length;
      const nonExamples = textsOf(behavior.nonExamples).length;
      if (examples < EXAMPLE_COUNT.min || examples > EXAMPLE_COUNT.max) warnings.push({ kind: "examples", count: examples });
      if (nonExamples !== NON_EXAMPLE_COUNT) warnings.push({ kind: "non-examples", count: nonExamples });
    }
    for (const field of BEHAVIOR_TEXT_FIELDS) {
      const raw = (behavior as unknown as Record<string, unknown>)[field];
      const texts = field === "examples" || field === "nonExamples" ? textsOf(raw) : [textOf(raw)];
      const seen = new Set<WritingGroup>();
      for (const text of texts) {
        for (const found of writingFindings(text, { kind: "field" })) {
          if (seen.has(found.group)) continue;
          seen.add(found.group);
          warnings.push({ kind: "writing", field, group: found.group, excerpt: found.excerpt, ...(found.detail !== undefined ? { detail: found.detail } : {}) });
        }
      }
    }
    if (warnings.length > 0) out.set(behavior.id, warnings);
  }
  return out;
}
