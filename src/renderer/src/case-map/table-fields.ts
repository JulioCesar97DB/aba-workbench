import { FUNCTION_NAMES, MAP_PART_LIMITS, MAP_TEXT_LIMITS, MEASURES, SETTING_EVIDENCE, SETTING_KINDS, STRENGTH_KINDS, type MapPartId } from "../../../shared/case-map.ts";
import { headerKey, type CellKind, type Grid, type HeaderVocabulary } from "../../../shared/table-import.ts";

/*
 * "Paste or import your table" (item 153, PR 1): which column of her table goes into which field of a part of the case map,
 * and the items her rows become. An imported row is sent exactly as an item she types is (window.aba.addMapItem, the same
 * values-and-[CHECK]s input, no [CHECK]s): hers, editable and removable, with no new path to the AI. Pure functions, unit-tested
 * (tests/table-import.test.ts); the screen is ImportTable.tsx.
 */

/** The parts whose items come in lists she may already keep as a table. */
export const IMPORT_PARTS = ["behaviors", "deficits", "strengths", "caregivers", "settings", "risks"] as const;
export type ImportPart = (typeof IMPORT_PARTS)[number];

export function isImportPart(part: MapPartId): part is ImportPart {
  return (IMPORT_PARTS as readonly string[]).includes(part);
}

type Shape = "title" | "text" | "list" | "choice" | "function" | "baseline" | "score";

export interface ImportField {
  id: string;
  /** Column names that go to it, compared lowercase, without punctuation at their ends. */
  names: readonly string[];
  kind: CellKind;
  shape: Shape;
  max: number;
}

const T = MAP_TEXT_LIMITS;
const f = (id: string, shape: Shape, kind: CellKind, max: number, names: readonly string[]): ImportField => ({ id, shape, kind, max, names });

export const IMPORT_FIELDS: Record<ImportPart, readonly ImportField[]> = {
  behaviors: [
    f("name", "title", "name", T.name, ["behavior", "behaviors", "behaviour", "target", "target behavior", "target behaviors", "maladaptive behavior", "maladaptive behaviors", "problem behavior", "challenging behavior", "behavior name", "name"]),
    f("definition", "text", "text", T.definition, ["definition", "operational definition", "op def", "operational def", "description"]),
    f("topographies", "list", "text", T.text, ["topography", "topographies", "form", "forms"]),
    f("measure", "choice", "measure", T.short, ["measurement", "measure", "measurement system", "measurement type", "data collection", "recording method", "data collection method"]),
    f("baseline", "baseline", "number", T.text, ["baseline", "baseline data", "baseline level", "current level", "rate"]),
    f("frequency", "baseline", "number", T.text, ["frequency", "freq", "frequency per day", "frequency per week"]),
    f("duration", "baseline", "number", T.text, ["duration", "average duration"]),
    f("function", "function", "function", T.text, ["function", "functions", "hypothesized function", "function of behavior", "function of the behavior", "maintaining function"]),
    f("intensity", "baseline", "number", T.text, ["intensity", "severity", "intensity level"]),
    f("onset", "text", "text", T.text, ["onset"]),
    f("offset", "text", "text", T.text, ["offset"]),
    f("examples", "list", "text", T.text, ["example", "examples"]),
    f("nonExamples", "list", "text", T.text, ["non-example", "non-examples", "nonexample", "nonexamples", "non example", "non examples"]),
    f("antecedents", "list", "text", T.text, ["antecedent", "antecedents", "trigger", "triggers"]),
    f("consequences", "list", "text", T.text, ["consequence", "consequences"]),
  ],
  deficits: [
    f("area", "title", "name", T.name, ["skill", "skills", "skill area", "domain", "area", "deficit", "deficits", "deficit area", "skill deficit", "subdomain", "target skill", "target", "goal area"]),
    f("score", "score", "number", T.short, ["score", "scores", "standard score", "raw score", "scaled score", "v-scale score", "v-scale", "age equivalent"]),
    f("instrument", "score", "text", T.name, ["instrument", "assessment", "tool", "test"]),
    f("scale", "score", "text", T.name, ["scale", "subscale"]),
    f("percentile", "score", "number", T.short, ["percentile", "percentile rank", "%ile"]),
    f("level", "score", "text", T.name, ["level", "adaptive level", "classification", "descriptor", "range"]),
    f("evidence", "list", "text", T.text, ["evidence", "notes", "comments", "present level", "observations", "baseline"]),
    f("impact", "text", "text", T.text, ["impact", "impact on functioning", "why it matters", "description"]),
  ],
  strengths: [
    f("text", "title", "text", T.text, ["strength", "strengths", "skill", "skills", "interest", "interests", "preference", "preferences", "reinforcer", "reinforcers", "item", "items", "description"]),
    f("kind", "choice", "text", T.short, ["type", "kind", "category"]),
    f("setting", "text", "name", T.name, ["setting", "where", "context", "environment"]),
  ],
  caregivers: [
    f("role", "title", "name", T.name, ["caregiver", "caregivers", "role", "relationship", "relation", "caregiver role", "parent", "name"]),
    f("language", "text", "name", T.name, ["language", "languages", "primary language"]),
    f("availability", "text", "text", T.text, ["availability", "schedule", "available"]),
    f("participation", "text", "text", T.text, ["participation", "involvement", "training", "parent training"]),
    f("limits", "text", "text", T.text, ["limits", "limitations", "barriers"]),
    f("mitigation", "text", "text", T.text, ["mitigation", "plan", "support", "supports"]),
  ],
  settings: [
    f("name", "title", "name", T.name, ["setting", "settings", "name", "location", "place", "environment"]),
    f("kind", "choice", "name", T.short, ["type", "kind", "setting type"]),
    f("evidence", "choice", "name", T.short, ["evidence", "observed or reported", "observed/reported", "source"]),
    f("by", "text", "name", T.name, ["by", "observed by", "reported by", "who"]),
    f("dates", "text", "text", T.text, ["dates", "date", "when", "days"]),
  ],
  risks: [
    f("what", "title", "text", T.text, ["risk", "risks", "what", "hazard", "description"]),
    f("evidence", "list", "text", T.text, ["evidence", "notes", "comments"]),
    f("level", "text", "name", T.name, ["level", "risk level", "severity"]),
  ],
};

/** The field a column name goes to in this part, or null. */
export function fieldForHeader(part: ImportPart, name: string): ImportField | null {
  const key = headerKey(name);
  if (key === "") return null;
  return IMPORT_FIELDS[part].find((field) => field.names.includes(key)) ?? null;
}

/** What the table reader knows of this part's column names. */
export function vocabularyOf(part: ImportPart): HeaderVocabulary {
  const fields = IMPORT_FIELDS[part];
  return {
    fieldOf: (name) => fieldForHeader(part, name)?.id ?? null,
    kindOf: (id) => fields.find((field) => field.id === id)?.kind ?? "text",
    names: fields.flatMap((field) => field.names),
  };
}

/** A column's field, or "ignore". */
export type ColumnChoice = string;
export const IGNORE = "ignore";

/**
 * Each column's field, from the first row when it holds column names: a field already taken by a column to its left goes to
 * the next column only for fields that take several values (lists, the baseline); a title field once. Without names, the first
 * column is the title and the others are left out until she chooses.
 */
export function guessColumns(part: ImportPart, rows: Grid, header: boolean): ColumnChoice[] {
  const width = rows[0]?.length ?? 0;
  const taken = new Set<string>();
  return Array.from({ length: width }, (_, column) => {
    if (!header) return column === 0 ? IMPORT_FIELDS[part][0].id : IGNORE;
    const field = fieldForHeader(part, rows[0][column] ?? "");
    if (!field) return IGNORE;
    if (taken.has(field.id) && field.shape === "choice") return IGNORE;
    taken.add(field.id);
    return field.id;
  });
}

/* ---------- From a row to the item's input ---------- */

type ClaimInput = { value: string; check: null };
const claim = (value: string): ClaimInput => ({ value, check: null });

/** A cell cut at a field's limit (the main process refuses longer values): the cut is shown in the preview. */
export function fitted(text: string, max: number): { text: string; cut: boolean } {
  const chars = [...text];
  return chars.length <= max ? { text, cut: false } : { text: chars.slice(0, max).join("").trimEnd(), cut: true };
}

/** A cell's lines as list values: bullets and numbers at their start dropped. */
export function listValues(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-•·*▪◦‣–]|\(?\d{1,2}[.)]|[a-z][.)])\s+/u, "").trim())
    .filter((line) => line !== "");
}

/** Her five functions named in a cell ("Escape / Attention", "Access to tangibles"), in the order she wrote them. */
export function functionsIn(text: string): string[] {
  const found: Array<{ name: string; at: number }> = [];
  const patterns: Record<(typeof FUNCTION_NAMES)[number], RegExp> = {
    tangibles: /\b(tangibles?|access to (?:items|tangibles|preferred))/i,
    attention: /\battention\b/i,
    escape: /\b(escape|avoidance|avoid)\b/i,
    sensory: /\bsensory\b/i,
    automatic: /\b(automatic|self-stimulat\w*|non-social)/i,
  };
  for (const name of FUNCTION_NAMES) {
    const match = patterns[name].exec(text);
    if (match) found.push({ name, at: match.index });
  }
  // "Automatic (sensory)" is one function: automatic reinforcement.
  const names = found.sort((a, b) => a.at - b.at).map((entry) => entry.name);
  return names.includes("automatic") && names.includes("sensory") ? names.filter((name) => name !== "sensory") : names;
}

/** A choice field's option for a cell, or null when the cell names none of them. */
export function choiceFor(part: ImportPart, field: string, text: string): string | null {
  const key = headerKey(text);
  if (key === "") return null;
  const options: readonly string[] = part === "behaviors" ? MEASURES : part === "strengths" ? STRENGTH_KINDS : field === "kind" ? SETTING_KINDS : SETTING_EVIDENCE;
  const direct = options.find((option) => key === option || key.startsWith(option) || key === option + "s");
  if (direct) return direct;
  if (part === "behaviors" && /\b(count|tally|rate|per (?:day|hour|session|week))\b/.test(key)) return "frequency";
  if (part === "settings" && field === "kind" && /\b(daycare|pre-?k|classroom|preschool)\b/.test(key)) return "school";
  return null;
}

export interface RowProblem {
  column: number;
  kind: "cut" | "unknown-choice";
}

export interface BuiltItem {
  input: Record<string, unknown>;
  /** The values that were cut at their limit, or that name no option of a choice (left empty). */
  problems: RowProblem[];
  /** The text of the item's title field, for the preview. */
  title: string;
}

/** A row's item, as addMapItem takes it: only the fields her columns fill. */
export function buildItem(part: ImportPart, row: readonly string[], columns: readonly ColumnChoice[], header: readonly string[] | null): BuiltItem {
  const fields = IMPORT_FIELDS[part];
  const input: Record<string, unknown> = {};
  const problems: RowProblem[] = [];
  const texts = new Map<string, string[]>();
  const lists = new Map<string, string[]>();
  const baseline: string[] = [];
  const score: Record<string, string> = {};
  const functions: string[] = [];
  const reasoning: string[] = [];
  let measure: string | null = null;
  let intensity: string | null = null;
  columns.forEach((choice, column) => {
    const field = fields.find((entry) => entry.id === choice);
    const cell = (row[column] ?? "").trim();
    if (!field || cell === "") return;
    const note = (text: string) => {
      const out = fitted(text, field.max);
      if (out.cut) problems.push({ column, kind: "cut" });
      return out.text;
    };
    switch (field.shape) {
      case "title":
      case "text": {
        const joined = field.shape === "title" || field.max <= T.name ? cell.replace(/\s*\n\s*/g, " ") : cell;
        texts.set(field.id, [...(texts.get(field.id) ?? []), joined]);
        break;
      }
      case "list":
        lists.set(field.id, [...(lists.get(field.id) ?? []), ...listValues(cell).map(note)]);
        break;
      case "choice": {
        const option = choiceFor(part, field.id, cell);
        if (option === null) problems.push({ column, kind: "unknown-choice" });
        else if (part === "behaviors") measure = option;
        else input[field.id] = claim(option);
        break;
      }
      case "function": {
        const named = functionsIn(cell);
        for (const name of named) if (!functions.includes(name)) functions.push(name);
        if (named.length === 0) reasoning.push(cell.replace(/\s*\n\s*/g, " "));
        break;
      }
      case "baseline": {
        const flat = cell.replace(/\s*\n\s*/g, " ");
        if (field.id === "intensity" && /^(?:level\s*)?[123]$/i.test(flat)) {
          intensity = flat.slice(-1);
          break;
        }
        // A "Frequency" or "Duration" column that holds the measure itself, or a value of that measure.
        if ((field.id === "frequency" || field.id === "duration") && headerKey(flat) === field.id) {
          measure ??= field.id;
          break;
        }
        if (field.id === "frequency" || field.id === "duration") measure ??= field.id;
        const label = header?.[column]?.trim() || null;
        baseline.push(note(field.id === "baseline" || !label ? flat : label + ": " + flat));
        break;
      }
      case "score":
        score[field.id] = score[field.id] ? score[field.id] + " " + cell.replace(/\s*\n\s*/g, " ") : cell.replace(/\s*\n\s*/g, " ");
        break;
    }
  });
  for (const [id, values] of texts) {
    const field = fields.find((entry) => entry.id === id)!;
    const column = columns.indexOf(id);
    const out = fitted(values.join(field.max <= T.name ? " – " : "\n"), field.max);
    if (out.cut) problems.push({ column, kind: "cut" });
    input[id] = claim(out.text);
  }
  for (const [id, values] of lists) input[id] = values.slice(0, 30).map(claim);
  if (part === "behaviors") {
    if (measure) input.measure = claim(measure);
    if (intensity) input.intensity = claim(intensity);
    if (baseline.length > 0) input.baseline = { observations: [], other: baseline.slice(0, 30).map(claim) };
    if (functions.length > 0 || reasoning.length > 0) {
      const text = reasoning.length > 0 ? fitted(reasoning.join(" "), T.text).text : null;
      input.function = { primary: functions.slice(0, 5), secondary: [], evidence: [], reasoning: text, check: null };
    }
  }
  if (part === "deficits" && Object.keys(score).length > 0) {
    const limits: Record<string, number> = { instrument: T.name, scale: T.name, score: T.short, percentile: T.short, level: T.name };
    input.scores = [
      Object.fromEntries(
        Object.entries(limits).map(([key, max]) => {
          if (!score[key]) return [key, null];
          const out = fitted(score[key], max);
          if (out.cut) problems.push({ column: columns.indexOf(key), kind: "cut" });
          return [key, claim(out.text)];
        }),
      ),
    ];
  }
  const titleField = fields[0].id;
  const titleValue = input[titleField] as ClaimInput | undefined;
  return { input, problems, title: titleValue?.value ?? "" };
}

/** Whether a row has anything to import in the columns she kept, and is not the column names again (a table over two pages). */
export function rowHasContent(row: readonly string[], columns: readonly ColumnChoice[], header: readonly string[] | null): boolean {
  if (header && row.every((cell, index) => headerKey(cell) === headerKey(header[index] ?? ""))) return false;
  return columns.some((choice, column) => choice !== IGNORE && (row[column] ?? "").trim() !== "");
}

/** How many more items this part holds. */
export function roomIn(part: ImportPart, count: number): number {
  return Math.max(0, MAP_PART_LIMITS[part] - count);
}
