/*
 * Copy for ABA Matrix by parts, beyond the plan's fields (item 178): the Diagnosis Code's
 * medication table (section 5) and Assessments Conducted (section 13) pasted piece by piece.
 *
 * - 5: one field per medication of the case map's client, as the map holds it (the BCBA puts
 *   them in Background Information and in this table; the diagnosis code is the agency's);
 * - 13: the text of the version the BCBA would copy, split into the parts its rules
 *   (rules/sections/assessments-conducted.md) say it is pasted in: one note per observation
 *   row (the session paragraphs, first), the ABC paragraph and the hypothesis statement of each
 *   behavior, and the BASC-3 PRQ paragraph last. The split reads the text as the AI writes it
 *   now; what the AI receives and how it writes are not changed here. A text the split cannot
 *   read (no paragraph names a behavior) gives no parts: the section is copied whole.
 *
 * The fields are CopyFields, so they are copied and marked like the plan's (D23): the same IPC,
 * a fingerprint of the text, and the clipboard without [CHECK] notes or [REVIEW] marks.
 * Plain data, no React: tests/report-copy.test.ts checks it.
 */

import type { CaseMapView, ClientItem, TextClaim } from "./case-map.ts";
import { resolveItemIds } from "./copy-text.ts";
import type { CopyField, CopyGroup } from "./plan-copy.ts";
import { reviewNotes, splitParagraphs } from "./section-text.ts";

const MARKER = /\[(?:MISSING|CHECK):/gu;
const field = (id: string, label: string, text: string, preview = false): CopyField => ({
  id,
  label,
  text,
  markers: text.match(MARKER)?.length ?? 0,
  reviews: reviewNotes(text).length,
  ...(preview ? { preview: true } : {}),
});

/** An id part the copied marks accept (lowercase letters, digits and "-"). */
const idPart = (id: string) => id.toLowerCase().replace(/[^a-z0-9-]+/gu, "-").slice(0, 40) || "x";

/** The case map's client, or null when the map has none yet. */
export function clientOf(map: Pick<CaseMapView, "parts">): ClientItem | null {
  return ((map.parts.client?.items ?? [])[0] as unknown as ClientItem | undefined) ?? null;
}

/** The medications the case map holds, each as its text with its [CHECK] when it has one. */
export function medicationTexts(medications: ReadonlyArray<Pick<TextClaim, "value" | "check">>): string[] {
  return medications
    .filter((claim) => claim.value.trim() !== "")
    .map((claim) => (claim.check ? `${claim.value.trim()} [CHECK: ${claim.check}]` : claim.value.trim()));
}

/** Section 5: one field per medication, in the map's order; no group when the map has none. */
export function medicationCopy(medications: ReadonlyArray<Pick<TextClaim, "value" | "check">>): CopyGroup[] {
  const texts = medicationTexts(medications);
  if (texts.length === 0) return [];
  return [{ id: "s5:medications", section: 5, label: "Medications", fields: texts.map((text, index) => field(`s5:medication:${index + 1}`, `Medication ${index + 1}`, text, true)), values: [], whole: null }];
}

export type AssessmentPartKind = "session" | "abc" | "hypothesis" | "prq" | "other";

export interface AssessmentPart {
  kind: AssessmentPartKind;
  /** The behavior a paragraph is about (abc, hypothesis), when one of the map's names is in it. */
  behaviorId: string | null;
  text: string;
}

const lead = (text: string) => text.replace(/^[\s*_#>-]+/u, "").toLowerCase();
const PRQ = /BASC-3 PRQ|Parenting Relationship Questionnaire|\bPRQ\b/iu;

/**
 * Section 13's paragraphs by part: the session paragraphs before the first behavior's, then per
 * behavior its ABC paragraph (opens with its exact name) and its hypothesis ("When ..., ... in
 * order to ..."), then the BASC-3 PRQ paragraph. Null when no paragraph is a behavior's: the
 * split cannot be trusted, and the section is copied whole.
 */
export function assessmentParts(text: string, behaviors: ReadonlyArray<{ id: string; name: { value: string } | null }>): AssessmentPart[] | null {
  const named = behaviors
    .map((behavior) => ({ id: behavior.id, name: behavior.name?.value.trim().toLowerCase() ?? "" }))
    .filter((behavior) => behavior.name !== "")
    .sort((a, b) => b.name.length - a.name.length);
  const paragraphs = splitParagraphs(text);
  const read = paragraphs.map((paragraph): AssessmentPart => {
    const start = lead(paragraph);
    if (/^when\b/u.test(start) && /\bin order to\b/iu.test(paragraph)) {
      const lower = paragraph.toLowerCase();
      return { kind: "hypothesis", behaviorId: named.find((behavior) => lower.includes(behavior.name))?.id ?? null, text: paragraph };
    }
    const opens = named.find((behavior) => start.startsWith(behavior.name));
    if (opens) return { kind: "abc", behaviorId: opens.id, text: paragraph };
    return { kind: "other", behaviorId: null, text: paragraph };
  });
  const first = read.findIndex((part) => part.kind !== "other");
  if (first === -1) return null;
  let last = read.length - 1;
  while (read[last].kind === "other") last--;
  return read.map((part, index) => {
    if (index < first) return { ...part, kind: "session" };
    if (index > last && PRQ.test(part.text)) return { ...part, kind: "prq" };
    return part;
  });
}

/**
 * Section 13's groups: the observation notes (one field per session), each behavior's ABC data
 * and hypothesis, the BASC-3 PRQ, and any paragraph the split could not place. Item ids are
 * resolved to names, as the whole section's copy does.
 */
export function assessmentsCopy(text: string | null, behaviors: ReadonlyArray<{ id: string; name: { value: string } | null }>, names: ReadonlyMap<string, string>): CopyGroup[] {
  if (text === null || text.trim() === "") return [];
  const parts = assessmentParts(text, behaviors);
  if (parts === null) return [];
  const used = new Set<string>();
  const unique = (id: string) => {
    let next = id;
    for (let count = 2; used.has(next); count++) next = `${id}-${count}`;
    used.add(next);
    return next;
  };
  const textOf = (part: AssessmentPart) => resolveItemIds(part.text, names);
  const groups: CopyGroup[] = [];
  const sessions = parts.filter((part) => part.kind === "session");
  if (sessions.length > 0) {
    groups.push({ id: "s13:sessions", section: 13, label: "Observation notes", fields: sessions.map((part, index) => field(unique(`s13:session:${index + 1}`), `Session ${index + 1} · Notes`, textOf(part), true)), values: [], whole: null });
  }
  const behaviorName = (id: string | null) => behaviors.find((behavior) => behavior.id === id)?.name?.value.trim() || null;
  // One group per behavior, in the order the text gives them; a hypothesis that names no behavior is its own.
  const byBehavior = new Map<string, CopyGroup>();
  let unnamed = 0;
  for (const part of parts) {
    if (part.kind !== "abc" && part.kind !== "hypothesis") continue;
    const key = part.behaviorId ?? `unnamed-${++unnamed}`;
    let group = byBehavior.get(key);
    if (!group) {
      group = { id: `s13:behavior:${idPart(key)}`, section: 13, label: behaviorName(part.behaviorId) ?? `Hypothesis ${unnamed}`, fields: [], values: [], whole: null };
      byBehavior.set(key, group);
      groups.push(group);
    }
    const kind = part.kind === "abc" ? "abc" : "hypothesis";
    group.fields.push(field(unique(`s13:${kind}:${idPart(key)}`), part.kind === "abc" ? "ABC data" : "Hypothesis statement", textOf(part), true));
  }
  const prq = parts.filter((part) => part.kind === "prq");
  if (prq.length > 0) groups.push({ id: "s13:prq", section: 13, label: "BASC-3 PRQ", fields: prq.map((part) => field(unique("s13:prq"), "Results", textOf(part), true)), values: [], whole: null });
  const other = parts.filter((part) => part.kind === "other");
  if (other.length > 0) groups.push({ id: "s13:other", section: 13, label: "Other paragraphs", fields: other.map((part, index) => field(unique(`s13:other:${index + 1}`), `Paragraph ${index + 1}`, textOf(part), true)), values: [], whole: null });
  return groups;
}

/** The report's copy groups (5 and 13) from the map, section 13's text to copy and the item names: the main process and the screen alike. */
export function reportCopyGroups(input: { map: Pick<CaseMapView, "parts">; assessments: string | null; names: ReadonlyMap<string, string> }): CopyGroup[] {
  const behaviors = (input.map.parts.behaviors?.items ?? []) as unknown as Array<{ id: string; name: { value: string } | null }>;
  return [...medicationCopy(clientOf(input.map)?.medications ?? []), ...assessmentsCopy(input.assessments, behaviors, input.names)];
}
