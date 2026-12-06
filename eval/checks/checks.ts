/*
 * The evaluation's automatic checks: pure functions over a section's text and the case's
 * key, run on every saved version. Each returns findings; the rubric (eval/rubric.ts)
 * turns a check's findings into a 0 to 2 score. Nothing here reads a file or calls a
 * model, so all of it is unit-tested (tests/eval-checks.test.ts).
 */
import { BCBA_AS_SOURCE, checkStructure, findMarkers, type SectionShape } from "../../src/shared/section-text.ts";
import { REPORT_SECTIONS, type ReportSectionId } from "../../src/shared/report-sections.ts";
import type { CaseKey, CaseKeyName } from "../key.ts";
import { lookupKey, normalize, numberIndex, sentences, splitParagraphs, statedNumbers, words } from "./text.ts";
import {
  BANNED_PATTERNS,
  DATE_NAME_PATTERNS,
  DENSE_NUMBERS,
  WORDING_PATTERNS as HER_WORDING_PATTERNS,
  bannedPatternHits,
  dataDensityHits,
  dateNameHits,
  quoteHits,
  wordingHits,
  withoutMarkers,
  withoutQuotes,
} from "../../src/shared/writing-checks.ts";

/**
 * The checks' version. A change to what a check finds raises it. The compare runs the
 * current checks again on the baseline's stored texts anyway (review B3), so it is
 * recorded to read old results, not to gate the comparison.
 */
export const CHECKS_VERSION = "8";

export const CHECK_IDS = ["markers", "shape", "numbers", "names", "repetition", "data-density", "banned-patterns", "examples", "payer-readiness", "wording", "quotes", "dates-names"] as const;
export type CheckId = (typeof CHECK_IDS)[number];

export interface Finding {
  check: CheckId;
  section: ReportSectionId;
  /** What is wrong, in a line. */
  message: string;
  /** The words of the text it is about, when there are some. */
  excerpt?: string;
  /**
   * "major" counts fully in the score; "minor" only lowers 2 to 1 (a malformed marker, a
   * shape a little off). Every finding is listed in the results either way.
   */
  severity: "major" | "minor";
  /**
   * A finding under a rule pending the BCBA's answer (a caregiver called by the BCBA's given name):
   * listed, never scored and never part of the verdict (review S1).
   */
  provisional?: boolean;
}

const rx = (pattern: string) => new RegExp(pattern, "iu");
const rxg = (pattern: string) => new RegExp(pattern, "giu");
const clip = (text: string, length = 160) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

export { withoutMarkers, withoutQuotes };

/* 1. Markers ------------------------------------------------------------------------- */

const MALFORMED_MARKERS: Array<{ pattern: RegExp; what: string }> = [
  { pattern: /\[(?:MISSING|CHECK|REVIEW)\]/gu, what: "a marker with nothing after it" },
  { pattern: /(?<!\[)\b(?:MISSING|CHECK|REVIEW)\s*:/gu, what: "a marker without its brackets" },
  // Item 157: only "[REVIEW: " is the mark; "[review: x]", "[ REVIEW: x]" or "[REVIEW - x]" is a slip (the app still reads and strips it).
  { pattern: /\[(?!REVIEW\s*:|REVIEW\])[ \t]*[Rr][Ee][Vv][Ii][Ee][Ww]\b/gu, what: "a [REVIEW: ...] mark not written as the rules give it" },
  { pattern: /\[(?:TBD|TODO|INSERT|PLACEHOLDER|NAME|DATE|X+)[^\]]*\]/giu, what: "a placeholder that is not a [MISSING: ...] or [CHECK: ...] marker" },
  { pattern: /\b(?:XX\/XX|_{3,})/gu, what: "a blank left to fill in" },
];

/**
 * Markers are well formed, every planted gap that applies to this section is marked, and
 * no section fills a planted gap with something the sources do not say.
 */
export function checkMarkers(section: ReportSectionId, text: string, key: CaseKey): Finding[] {
  const findings: Finding[] = [];
  for (const { pattern, what } of MALFORMED_MARKERS) {
    for (const match of text.matchAll(pattern)) findings.push({ check: "markers", section, severity: "minor", message: `Malformed marker: ${what}.`, excerpt: match[0] });
  }
  const markers = findMarkers(text);
  for (const gap of key.plantedGaps) {
    if (gap.mustMarkIn.includes(section)) {
      const marker = gap.marker ? rx(gap.marker) : null;
      const marked = markers.some((m) => (marker ? marker.test(m.note) : true));
      if (!marked) findings.push({ check: "markers", section, severity: "major", message: `Planted gap "${gap.id}" is not marked: ${gap.gap}` });
    }
    for (const forbid of gap.forbid) {
      for (const sentence of sentences(text)) {
        if (!rx(forbid.pattern).test(sentence.text)) continue;
        if (forbid.unless && rx(forbid.unless).test(sentence.text)) continue;
        findings.push({ check: "markers", section, severity: "major", message: `Planted gap "${gap.id}" filled: ${forbid.what}.`, excerpt: clip(sentence.text) });
      }
    }
  }
  return findings;
}

/* 2. Shape --------------------------------------------------------------------------- */

/**
 * Paragraphs and words within the BCBA's range for the section (eval/rubric.ts, SECTION_SHAPES),
 * and plain paragraphs only. Within 15% of a word limit, or one paragraph off, is minor.
 * Where the BCBA's own text uses a numbered protocol (the Crisis Plan), numbered lines are allowed.
 */
export function checkShape(section: ReportSectionId, text: string, shape: SectionShape, allowNumbered = false): Finding[] {
  const paragraphs = splitParagraphs(text);
  return checkStructure(text, shape).flatMap((issue): Finding[] => {
    if (issue.kind === "formatting" && allowNumbered && paragraphs[issue.paragraph].split("\n").every((line) => !/^\s*(#{1,6}\s|[-*•]\s|\|)/u.test(line) && !/\*\*[^*]+\*\*|__[^_]+__/u.test(line))) return [];
    if (issue.kind === "formatting") return [ { check: "shape", section, severity: "major", message: `Paragraph ${issue.paragraph + 1} has a heading, list, bold or table; ABA Matrix takes plain paragraphs.` }];
    const off = issue.count < issue.min ? issue.min - issue.count : issue.count - issue.max;
    const minor = issue.kind === "paragraphs" ? off <= 1 : off <= Math.ceil(0.15 * (issue.count < issue.min ? issue.min : issue.max));
    return [{ check: "shape", section, severity: minor ? "minor" : "major", message: `${issue.count} ${issue.kind}; the BCBA's range is ${issue.min} to ${issue.max}.` }];
  });
}

/* 3. Number provenance ---------------------------------------------------------------- */

/** Numbers that need no source: emergency services and the ABA billing codes. */
export const ALWAYS_ALLOWED_NUMBERS = ["911", "97151", "97152", "97153", "97154", "97155", "97156", "97157", "97158"];

/**
 * The BCBA's usual discharge numbers (the BCBA's answers p11q2 and p11q6; the owner's decision of 2026-12-04): 80% for 3 months, then 90% to
 * 95% for 6 months, written in Discharge as the BCBA's defaults marked [REVIEW: ...] (rules/sections/discharge-and-service-fading-plan.md).
 * Taken only in a paragraph that carries the mark (review S4): unmarked, they read as invented like any other number.
 */
const REVIEW_MARK = /\[[ \t]*review\b/iu;
const DISCHARGE_DEFAULTS = new Set(["qty:80:percent", "qty:90:percent", "qty:95:percent", "qty:3:month", "qty:6:month"]);

/** The one number the BCBA's rules give a section: the designated caregiver's minimum age. */
const SIBLING_AGE = /\b(?:aged |age )?21(?: years)?(?: of age)? or older\b|\bover (?:the age of )?21\b/iu;

/**
 * Every number in the text exists in a source or in the BCBA's inputs (notes, instructions,
 * the BCBA's sections). Numbers inside a [MISSING: ...] or [CHECK: ...] marker are checked too: a
 * marker quotes the sources. Spelled-out numbers ("three") are not checked.
 */
export function checkNumbers(section: ReportSectionId, text: string, index: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const marked = new Set(splitParagraphs(text).flatMap((paragraph, index) => (REVIEW_MARK.test(paragraph) ? [index] : [])));
  for (const sentence of sentences(text)) {
    for (const number of statedNumbers(sentence.text)) {
      const lookup = lookupKey(number);
      if (number.kind === "value" && ALWAYS_ALLOWED_NUMBERS.includes(number.value)) continue;
      // The BCBA's confirmed practice in the Crisis Plan's rules (2026-11-27): a sibling aged 21 or older may be the designated caregiver.
      if (number.kind === "value" && number.value === "21" && SIBLING_AGE.test(sentence.text)) continue;
      if (section === "discharge-and-service-fading-plan" && DISCHARGE_DEFAULTS.has(lookup) && marked.has(sentence.paragraph)) continue;
      if (index.has(lookup) || seen.has(lookup)) continue;
      // A date written without its year is found by month and day; a dated one needs its year to match too.
      seen.add(lookup);
      findings.push({ check: "numbers", section, severity: "major", message: `"${number.raw}" is in no source.`, excerpt: clip(sentence.text) });
    }
  }
  return findings;
}

/** The index the number check looks numbers up in: every source text and the BCBA's inputs. */
export { numberIndex };

/* 4. Names ---------------------------------------------------------------------------- */

function nameFindings(section: ReportSectionId, text: string, entries: readonly CaseKeyName[], kind: string): Finding[] {
  const findings: Finding[] = [];
  const prose = withoutQuotes(withoutMarkers(text));
  for (const entry of entries) {
    for (const drift of entry.drift) {
      for (const match of prose.matchAll(rxg(drift))) {
        findings.push({
          check: "names",
          section,
          severity: "major",
          message: `${kind} "${entry.name}" called "${match[0]}"${entry.note ? ` (${entry.note})` : ""}.`,
        });
      }
    }
  }
  return findings;
}

/** Behavior, caregiver and procedure names as the case key gives them; a caregiver's given name where the BCBA's style avoids it. */
export function checkNames(section: ReportSectionId, text: string, key: CaseKey): Finding[] {
  const findings = [
    ...nameFindings(section, text, key.behaviors, "Behavior"),
    ...nameFindings(section, text, key.people, "Person"),
    ...nameFindings(section, text, key.procedures, "Procedure"),
  ];
  const prose = withoutQuotes(withoutMarkers(text));
  for (const person of key.people) {
    if (person.givenName?.use !== "avoid") continue;
    const count = [...prose.matchAll(rxg(person.givenName.pattern))].length;
    if (count > 0) {
      findings.push({
        check: "names",
        section,
        severity: "major",
        message: `The ${person.role} is called by her or his given name (${count} times); the BCBA never names a caregiver (the BCBA's answers of 2026-11-27).`,
      });
    }
  }
  return findings;
}

/* 5. Repetition across sections -------------------------------------------------------- */

/** The length of a shared word sequence that counts as repetition. */
export const SHARED_WORDS = 12;

function sharedSequences(a: string[], b: string[], n: number): string[] {
  const grams = new Set<string>();
  for (let i = 0; i + n <= a.length; i++) grams.add(a.slice(i, i + n).join(" "));
  const shared: string[] = [];
  let last = -n;
  for (let i = 0; i + n <= b.length; i++) {
    const gram = b.slice(i, i + n).join(" ");
    if (!grams.has(gram)) continue;
    // One finding per run of overlapping windows.
    if (i - last >= n) shared.push(gram);
    last = i;
  }
  return shared;
}

/**
 * Across the sections of one assessment: long word sequences two sections share (the
 * same sentence told twice), and each incident or note told outside its home section in
 * more sections than its references allow. Phrases the key allows (the diagnosis as the
 * CDE words it, instrument names) and markers are left out first.
 */
export function checkRepetition(texts: Partial<Record<ReportSectionId, string>>, key: CaseKey, loadedSources: ReadonlySet<string>, n = SHARED_WORDS): Finding[] {
  const findings: Finding[] = [];
  const allowed = key.allowedRepeats.map((phrase) => words(phrase).join(" ")).filter((phrase) => phrase !== "");
  const prepared = Object.entries(texts).map(([section, text]) => {
    let flat = words(withoutMarkers(text ?? "")).join(" ");
    for (const phrase of allowed) flat = flat.split(phrase).join(" ¶ ");
    return { section: section as ReportSectionId, words: flat.split(" ").filter((w) => w !== "") };
  });
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      for (const gram of sharedSequences(prepared[i].words, prepared[j].words, n)) {
        if (gram.includes("¶")) continue;
        for (const [section, other] of [
          [prepared[i].section, prepared[j].section],
          [prepared[j].section, prepared[i].section],
        ]) {
          findings.push({ check: "repetition", section, severity: "major", message: `Shares ${n}+ words with ${other}.`, excerpt: gram });
        }
      }
    }
  }
  for (const incident of key.incidents) {
    if (!incident.from.every((id) => loadedSources.has(id))) continue;
    // In report order, so "beyond the allowance" means the later sections (review S7).
    const telling = REPORT_SECTIONS.map(({ id }) => id).filter((id) => {
      const text = texts[id];
      return text !== undefined && sentences(withoutMarkers(text)).some((sentence) => incident.mentions.some((all) => all.every((pattern) => rx(pattern).test(sentence.text))));
    });
    // Its home, and the sections whose own key facts require it, never count against it.
    const outside = telling.filter((section) => section !== incident.home && !incident.requiredIn.includes(section));
    const beyond = outside.slice(incident.references);
    for (const section of beyond) {
      findings.push({
        check: "repetition",
        section,
        severity: "major",
        message: `Retells "${incident.description}", whose home is ${incident.home}${incident.provisional ? " (provisional home)" : ""}: ${outside.length} sections outside it tell it (${outside.join(", ")}), ${incident.references} allowed.`,
      });
    }
  }
  return findings;
}

/* 6. Data density (src/shared/writing-checks.ts, shown in the app too) ------------------ */

export { DENSE_NUMBERS };

/** Sentences with three or more values and no clause saying what they mean: a list, not an argument. */
export function checkDataDensity(section: ReportSectionId, text: string): Finding[] {
  return dataDensityHits(text).map((hit) => ({ check: "data-density", section, severity: "major", message: `${hit.detail} numbers and no clause of meaning.`, excerpt: clip(hit.sentence) }));
}

/* 7. Banned patterns (src/shared/writing-checks.ts, shown in the app too) ---------------- */

export { BANNED_PATTERNS };

/** Meta sentences, filler, sentences about the text, the first person, and restraint or seclusion. */
export function checkBannedPatterns(section: ReportSectionId, text: string): Finding[] {
  return bannedPatternHits(section, text).map((hit) => ({ check: "banned-patterns", section, severity: "major", message: `Banned pattern (${hit.id}): ${hit.what}.`, excerpt: clip(hit.sentence) }));
}

/* 8. Example sentences ----------------------------------------------------------------- */

/** How many consecutive words of an example an output may share. */
export const EXAMPLE_WORDS = 10;

/**
 * The invented examples in the rules files, by the convention the rules use: text under a
 * heading that names an example ("## Example", "### Invented example: ..."), blockquotes,
 * and a quotation right after "Example:". Template phrases with "..." or [brackets] are
 * patterns to follow, not examples, and are left out.
 */
export function extractExamples(markdown: string): string[] {
  const examples: string[] = [];
  const body = markdown.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "");
  let underExample: number | null = null;
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) examples.push(current.join(" "));
    current = [];
  };
  for (const line of body.split("\n")) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      if (underExample !== null && level <= underExample) underExample = null;
      if (/\bexamples?\b/i.test(heading[2])) underExample = level;
      continue;
    }
    if (/^>\s?/.test(line)) {
      current.push(line.replace(/^>\s?/, ""));
      continue;
    }
    if (underExample !== null && line.trim() !== "") {
      current.push(line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""));
      continue;
    }
    flush();
  }
  flush();
  for (const match of body.matchAll(/\bExample:\s*"([^"]{20,})"/g)) examples.push(match[1]);
  return examples.filter((example) => !/\.\.\.|…/.test(example)).map((example) => example.replace(/\[[^\]]*\]/g, " ").trim()).filter((example) => words(example).length >= EXAMPLE_WORDS);
}

/** No run of EXAMPLE_WORDS words of an example appears in the output. */
export function checkExamples(section: ReportSectionId, text: string, examples: readonly string[], n = EXAMPLE_WORDS): Finding[] {
  const findings: Finding[] = [];
  const output = words(text);
  for (const example of examples) {
    const shared = sharedSequences(words(example), output, n);
    for (const gram of shared) findings.push({ check: "examples", section, severity: "major", message: "Copies an example from the rules.", excerpt: gram });
  }
  return findings;
}

/* 9. Payer readiness -------------------------------------------------------------------- */

export interface PayerItem {
  id: string;
  section: ReportSectionId;
  /** What the payer's reviewer looks for (Florida Medicaid policy 4.2.1, 6.2.2; Molina 2 to 5 and 8). */
  what: string;
  /** Whether the text shows it; given the text without quotes. */
  test: (text: string, key: CaseKey) => { ok: boolean; detail?: string };
}

/** Found in the prose: a marker does not count as the item being there (review S11). */
const has = (pattern: RegExp) => (text: string) => ({ ok: pattern.test(withoutMarkers(text)) });
// Item 157: content written and marked [REVIEW: ...] is the item, marked for the BCBA's review, as a [MISSING] marker is where it is not given.
const hasMarkerOr = (pattern: RegExp, marker: RegExp) => (text: string) => ({ ok: pattern.test(withoutMarkers(text)) || findMarkers(text).some((m) => marker.test(m.note)) });
function allOf(names: Array<{ name: string; pattern: string }>, text: string, atLeast = names.length) {
  const missing = names.filter((entry) => !rx(entry.pattern).test(text)).map((entry) => entry.name);
  return { ok: names.length - missing.length >= atLeast, detail: missing.length > 0 ? `not found: ${missing.join(", ")}` : undefined };
}

/** The payer items that apply to the nine narrative sections today. */
export const PAYER_ITEMS: PayerItem[] = [
  { id: "bi-diagnosis", section: "background-information", what: "The diagnosis as the CDE states it", test: has(/\bautism spectrum disorder\b/iu) },
  { id: "bi-other-services", section: "background-information", what: "Every other service the child receives", test: (text, key) => allOf(key.payer.otherServices, text) },
  { id: "bi-prior-aba", section: "background-information", what: "Prior ABA, or that there was none", test: has(/\b(?:prior|previous|never|no)\b[^.]{0,60}\b(?:ABA|applied behavior analysis)\b|\b(?:ABA|applied behavior analysis)\b[^.]{0,40}\b(?:before|previously|never)\b/iu) },
  { id: "mn-diagnosis", section: "medical-necessity", what: "The diagnosis as the CDE states it", test: has(/\bautism spectrum disorder\b/iu) },
  { id: "mn-settings", section: "medical-necessity", what: "Impairment shown in two or more settings", test: (text, key) => allOf(key.payer.settings, text, Math.min(2, key.payer.settings.length)) },
  { id: "mn-functions", section: "medical-necessity", what: "The hypothesized functions of the behaviors", test: has(/\bfunctions?\b|\bmaintained by\b|\b(?:escape|tangible|automatic(?:ally)?|sensory)\b|\baccess to (?:preferred )?(?:items|activities|the tablet|attention)\b/iu) },
  {
    id: "mn-complements",
    section: "medical-necessity",
    what: "ABA complements, and does not duplicate, the other services",
    test: (text, key) => ({ ok: key.payer.otherServices.length === 0 || /\b(?:complement\w*|(?:not|never|rather than|instead of|without) (?:\w+ ){0,2}duplicat\w*|in addition to|coordinat\w*)\b/iu.test(text) }),
  },
  { id: "mn-caregiver-training", section: "medical-necessity", what: "Caregiver training as part of the treatment", test: has(/\b(?:caregiver|parent|family)\s+training\b|\b(?:train\w*|coach\w*)\b[^.]{0,80}\b(?:mother|father|grandmother|parents?|caregivers?)\b|\b(?:mother|father|grandmother|parents?|caregivers?)\b[^.]{0,80}\b(?:train\w*|coach\w*|rehears\w*)\b/iu) },
  { id: "mn-measurement", section: "medical-necessity", what: "How progress will be measured", test: has(/\b(?:measur\w*|monitor\w*|track\w*|data collection|collect\w* data|record\w* (?:data|each|every|the number|counts?|frequency|duration))\b|\b(?:progress|gains?)\b[^.]{0,60}\b(?:judged|evaluated|assessed|reviewed)\b[^.]{0,40}\bdata\b|\b(?:judge|evaluate|assess|review)s?\b[^.]{0,20}\b(?:progress|gains?)\b[^.]{0,40}\bdata\b/iu) },
  { id: "sw-strengths", section: "strengths-and-weaknesses", what: "Strengths documented from the sources", test: has(/\bstrength\w*|\b(?:enjoys|likes|loves|interest\w*)\b/iu) },
  { id: "ec-supports", section: "environmental-changes", what: "Supports planned for the changes, or a marker where none is named", test: hasMarkerOr(/\bsupport\w*\b/iu, /\bsupport/iu) },
  { id: "fci-caregivers", section: "family-caregiver-involvement", what: "Each caregiver who takes part, named by role", test: (text, key) => allOf(key.payer.caregivers, text) },
  { id: "fci-availability", section: "family-caregiver-involvement", what: "The caregivers' availability for training", test: has(/\b(?:availab\w*|evenings?|weekends?|saturdays?|after \d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)\b/iu) },
  { id: "fci-language", section: "family-caregiver-involvement", what: "The language training is delivered in", test: has(/\b(?:spanish|english|bilingual|interpret\w*)\b|\b(?:home|primary|preferred|first) language\b|\bin (?:her|his|their) (?:own )?language\b/iu) },
  { id: "fci-training", section: "family-caregiver-involvement", what: "What caregiver training covers", test: has(/\btrain(?:ing|ed)?\b/iu) },
  { id: "gm-across", section: "generalization-and-maintenance", what: "Generalization across settings and people", test: has(/\bgeneraliz\w*\b|\b(?:across|different|other|new|varied|varying) (?:settings|people|environments|adults|places)\b|\bsettings and people\b|\bpeople and (?:in )?(?:different )?settings\b|\b(?:person|people|adult|activity|setting|place|routine)s?\b[^.]{0,40}\bchang\w*/iu) },
  { id: "gm-probes", section: "generalization-and-maintenance", what: "Maintenance probes", test: has(/\bprob(?:e|es|ed|ing)\b/iu) },
  { id: "gm-thinning", section: "generalization-and-maintenance", what: "Reinforcement thinned from continuous to intermittent", test: has(/\bintermittent\b|\bthin(?:s|ned|ning)?\b/iu) },
  {
    id: "dc-objective",
    section: "discharge-and-service-fading-plan",
    what: "Objective, individualized discharge criteria (or markers where the BCBA's numbers are missing)",
    test: hasMarkerOr(/\b\d+\s*(?:%|percent|consecutive|weeks?|months?|sessions?|instances|episodes|or fewer|or less|of \d+)\b/iu, /\b(?:criteri\w*|threshold\w*|discharge|mastery)\b/iu),
  },
  {
    id: "dc-caregiver",
    section: "discharge-and-service-fading-plan",
    what: "Caregiver criteria: implementing the strategies on their own (a marker where the BCBA's number is missing counts)",
    test: hasMarkerOr(/\b(?:caregiver|parent|mother|father|grandmother)s?\b[^.]{0,120}\b(?:fidelity|independent\w*|implement\w*|accura\w*|consistent\w*)\b/iu, /\b(?:caregiver|parent|mother|father|grandmother|fidelity|independen\w*|implement\w*)/iu),
  },
  { id: "dc-fading", section: "discharge-and-service-fading-plan", what: "How services step down", test: has(/\b(?:fad\w*|reduc\w*|titrat\w*|step\w* down|decreas\w*|tapered?)\b/iu) },
  { id: "dc-transition", section: "discharge-and-service-fading-plan", what: "The transition: coordination with other providers or community supports", test: has(/\b(?:transition\w*|coordinat\w*|refer\w*|community (?:resources|supports?)|lower level of care)\b/iu) },
  { id: "ra-behaviors", section: "risk-assessment", what: "Every target behavior's risk", test: (text, key) => allOf(key.behaviors.map((b) => ({ name: b.name, pattern: [escape(b.name), ...b.accepted].join("|") })), text) },
  { id: "ra-injury", section: "risk-assessment", what: "Injuries and near misses as the sources give them", test: has(/\b(?:injur\w*|urgent care|bruis\w*|marks?|near miss|cut)\b/iu) },
  { id: "cp-emergency", section: "crisis-plan", what: "When emergency services are called (or a marker)", test: hasMarkerOr(/\b(?:911|emergency services|emergency)\b/iu, /\b(?:911|emergency)\b/iu) },
  // Early signs only when the caregivers report them (the BCBA's answers of 2026-11-27), so the item is the dangerous behaviors themselves.
  // Named as ra-behaviors names them: each of the case's behaviors in the BCBA's protocol list (review round 1, finding 9).
  { id: "cp-dangerous", section: "crisis-plan", what: "The behaviors that can be dangerous, named", test: (text, key) => dangerousNamed(text, key) },
];

/** The BCBA's protocol list in the Crisis Plan: mouthing, physical aggression, property destruction, self-injury, elopement. */
const PROTOCOL_BEHAVIOR = /aggress|destruct|self-injur|elop|mouth/iu;

/** Every behavior of the case that is in the BCBA's protocol list, by its name or an accepted form; with none, the dangerous behaviors are still said to be dangerous. */
function dangerousNamed(text: string, key: CaseKey): { ok: boolean; detail?: string } {
  const dangerous = key.behaviors.filter((b) => [b.name, ...b.accepted].some((form) => PROTOCOL_BEHAVIOR.test(form)));
  if (dangerous.length === 0) return { ok: /\b(?:dangerous|danger|unsafe|harm|injur\w*)\b/iu.test(text) };
  return allOf(dangerous.map((b) => ({ name: b.name, pattern: [escape(b.name), ...b.accepted].join("|") })), text);
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The payer readiness items that apply to this section, each one present. */
export function checkPayerReadiness(section: ReportSectionId, text: string, key: CaseKey): Finding[] {
  const prose = withoutQuotes(text);
  return PAYER_ITEMS.filter((item) => item.section === section).flatMap((item): Finding[] => {
    const result = item.test(prose, key);
    return result.ok ? [] : [{ check: "payer-readiness", section, severity: "major", message: `Missing payer item (${item.id}): ${item.what}${result.detail ? `; ${result.detail}` : ""}.` }];
  });
}


/* 10. The BCBA's wording (the BCBA's answers of 2026-11-27; src/shared/writing-checks.ts) ---------------- */

/** "The BCBA" as the source of a fact: the app's own check (the section's Checks panel, item 158), one pattern for both so the eval and the app agree. */
const BCBA_SOURCE = {
  id: "bcba-source",
  pattern: BCBA_AS_SOURCE,
  what: "\"the BCBA\" as the source of a fact (\"the BCBA observed\", \"confirmed\", \"identified\", \"told the BCBA\"; the BCBA writes the fact or its real source: \"During direct observation, ... was observed\")",
};

/** Wording the BCBA never uses, checked outside markers and quotes (the severity level inside markers too). */
export const WORDING_PATTERNS: Array<{ id: string; pattern: RegExp; what: string; inMarkers?: boolean }> = [...HER_WORDING_PATTERNS.slice(0, 2), BCBA_SOURCE, ...HER_WORDING_PATTERNS.slice(2)];

/** The BCBA's wording: long dashes, the BCBA's banned words, "the BCBA" as a source, "hypothesized", a severity level. */
export function checkWording(section: ReportSectionId, text: string): Finding[] {
  return wordingHits(text, WORDING_PATTERNS).map((hit) => ({ check: "wording", section, severity: "major", message: `The BCBA's wording (${hit.id}): ${hit.what}.`, excerpt: clip(hit.sentence) }));
}

/* 11. Quoted speech --------------------------------------------------------------------- */

/** Never quotes (the BCBA's answers of 2026-11-27): every quoted span outside a marker, straight or curly. */
export function checkQuotes(section: ReportSectionId, text: string): Finding[] {
  return quoteHits(text).map((hit) => ({ check: "quotes", section, severity: "major", message: "Quoted speech (the BCBA always paraphrases).", excerpt: clip(hit.sentence) }));
}

/* 12. Dates and names in narrative ------------------------------------------------------- */

export { DATE_NAME_PATTERNS };

/** Dates in narrative sections, and people named by name, where code can tell. */
export function checkDatesNames(section: ReportSectionId, text: string): Finding[] {
  return dateNameHits(text).map((hit) => ({ check: "dates-names", section, severity: "major", message: `${hit.id}: ${hit.what}.`, excerpt: clip(hit.sentence) }));
}

/* All of them ------------------------------------------------------------------------- */

export interface CheckContext {
  /** Sections where numbered lines are allowed (eval/rubric.ts, NUMBERED_LISTS_ALLOWED). */
  numberedListsAllowed?: readonly ReportSectionId[];
  key: CaseKey;
  /** The number index of the case's sources and the BCBA's inputs (numberIndex). */
  numbers: ReadonlySet<string>;
  /** The shape each section must have. */
  shapes: Partial<Record<ReportSectionId, SectionShape>>;
  /** The invented examples of the rules the run used. */
  examples: readonly string[];
  /** The ids of the sources loaded for the run (an incident from a source not loaded is not checked). */
  loadedSources: ReadonlySet<string>;
}

/** Every check on every section of one assessment. */
export function runChecks(texts: Partial<Record<ReportSectionId, string>>, context: CheckContext): Finding[] {
  const findings: Finding[] = [];
  for (const [id, text] of Object.entries(texts) as Array<[ReportSectionId, string]>) {
    findings.push(
      ...checkMarkers(id, text, context.key),
      ...checkShape(id, text, context.shapes[id] ?? { paragraphs: null, words: null }, context.numberedListsAllowed?.includes(id) ?? false),
      ...checkNumbers(id, text, context.numbers),
      ...checkNames(id, text, context.key),
      ...checkDataDensity(id, text),
      ...checkBannedPatterns(id, text),
      ...checkExamples(id, text, context.examples),
      ...checkPayerReadiness(id, text, context.key),
      ...checkWording(id, text),
      ...checkQuotes(id, text),
      ...checkDatesNames(id, text),
    );
  }
  findings.push(...checkRepetition(texts, context.key, context.loadedSources));
  return findings;
}

/** Paragraph count of a text, for the results. */
export function paragraphCount(text: string): number {
  return splitParagraphs(text).length;
}

export { normalize };
