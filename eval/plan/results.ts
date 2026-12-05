/*
 * The plan stage's results (pnpm eval-plan): every run's plan, findings, judge answers and
 * scores, the medians over the runs, and the comparison with an accepted baseline
 * (eval/baselines/plan/<name>/), by the owner's rules for the sections (docs/evaluation.md):
 * a code item whose median went down, or an item the baseline scored that is not scored now,
 * is a REGRESSION; judge medians that moved are listed apart from the verdict, and only where
 * both sides had the same judge. Pure functions, tested in tests/eval-plan.test.ts.
 */
import { createHash } from "node:crypto";
import type { PlanJudgeAnswer, PlanJudgeFormat, PlanJudgePart } from "../../src/lib/plan-judge.ts";
import type { PlanCheckInput } from "../../src/shared/plan-checks.ts";
import type { PlanView } from "../../src/shared/plan.ts";
import { localPathsIn, medianScore, type LaunchCheck, type Usage } from "../results.ts";
import type { Score } from "../rubric.ts";
import { describeSentAs, pdfModeNote, pdfModeOf, type SentAsRecord } from "../sent-as-record.ts";
import { PLAN_CODE_ITEMS, PLAN_JUDGE_ITEMS, PLAN_RUBRIC, planCodeScore, type PlanItemFinding } from "./rubric.ts";

export const PLAN_RESULTS_VERSION = "1";

export interface PlanJudgeRecord {
  part: PlanJudgePart;
  format: PlanJudgeFormat;
  repaired: boolean;
  answer: PlanJudgeAnswer | null;
  error: string | null;
  requests: number;
  seconds: number;
  usage: Usage | null;
  /** The judge's prompt version and code, its input for the part, and the model: the plan it judges is not part of it. */
  fingerprint: string;
}

/** One of the proposal's requests, as the app recorded it in the case (its extraction record). */
export interface PlanRequestRecord {
  kind: string;
  format: string | null;
  repaired: boolean;
  seconds: Record<string, number> | number | null;
  problems: number;
  servedModel: string | null;
  usage: unknown;
  /** Whether the request was de-identified (T9, PR 4); absent in results from before. */
  deidentified?: boolean | null;
}

export interface PlanRun {
  run: number;
  /** The case's id in the app (a resumed run opens it again from its saved folder). */
  caseId: string;
  /** What the proposal was made with: the commit, the model and the map fixture (review of PR 3, finding 11). Absent in runs from before it. */
  madeAt?: { commit: string; model: string | null; fixture: string | null; inputs?: string };
  /** `sent`: the requests the proposal sent, counted where they left the app (absent in runs from before the count). */
  proposal: { start: string; seconds: number; error: string | null; steps: Array<{ step: string; seconds: number }>; sent?: number };
  /** What an offline rescore or a resume says about this run (a proposal made with other inputs, an earlier judge). */
  notes?: string[];
  requests: PlanRequestRecord[];
  /** The plan as saved after the proposal, and the map's behaviors, groups and risks it was checked against; null when no plan was made. */
  plan: PlanView | null;
  map: PlanCheckInput["map"] | null;
  /** The app's id of each source, by the key's id. */
  sourceIds: Record<string, string>;
  /** How the case went to the AI (T9, PR 6: eval/sent-as.ts): its PDFs as text, and the screen before each send. Absent before. */
  sentAs?: SentAsRecord | null;
  findings: PlanItemFinding[];
  judges: Partial<Record<PlanJudgePart, PlanJudgeRecord>>;
  scores: Record<string, Score | null>;
}

export interface PlanCaseResult {
  caseId: string;
  keyVersion: string;
  /** The map fixture this case's plans were made from (its path and a hash of its bytes; "mixed: …" when the runs differ). Absent in results from before it. */
  fixture?: string;
  /** Problems of the map fixture against the key (eval/plan/checks.ts fixtureProblems): a run with any is never accepted. */
  fixtureProblems: string[];
  runs: PlanRun[];
  medians: Record<string, Score | null>;
}

export interface PlanRunResult {
  resultsVersion: string;
  stage: "plan";
  label: string;
  startedAt: string;
  finishedAt: string;
  rubricVersion: string;
  judgePromptVersion: string;
  runs: number;
  provider: string;
  model: string | null;
  checkout: { commit: string; branch: string; dirty: boolean };
  rulesVersions: Record<string, string>;
  requests: { plan: number; repairs: number; judges: number; judgeRepairs: number; total: number };
  /** Wall time of the whole run, in seconds. */
  wallSeconds: number;
  launches: LaunchCheck[];
  windowChecksDuring: number;
  valid: boolean;
  invalidReason: string | null;
  partial?: boolean;
  fromRun?: string;
  /** An --offline rescore: the stored plans of fromRun checked again with this checkout; no request. */
  offline?: boolean;
  /** When --accept made it a baseline (review r1 of T9 PR 6, S3). Absent before. */
  acceptedAt?: string;
  cases: PlanCaseResult[];
}

/** A run's scores: code items from its findings (none without a plan), judge items from their part's answer (none without one). */
export function scorePlanRun(run: Pick<PlanRun, "plan" | "findings" | "judges">): Record<string, Score | null> {
  const scores: Record<string, Score | null> = {};
  for (const item of PLAN_CODE_ITEMS) scores[item.id] = run.plan ? planCodeScore(item, run.findings) : null;
  for (const item of PLAN_JUDGE_ITEMS) {
    const answer = run.judges[item.part]?.answer;
    const scored = answer?.items.find((entry) => entry.id === item.id);
    scores[item.id] = scored ? scored.score : null;
  }
  return scores;
}

export function planCaseMedians(runs: readonly PlanRun[]): Record<string, Score | null> {
  return Object.fromEntries(PLAN_RUBRIC.map((item) => [item.id, medianScore(runs.map((run) => run.scores[item.id] ?? null))]));
}

export interface PlanComparison {
  verdict: "regression" | "no-regression" | "not-compared";
  reasons: string[];
  regressions: Array<{ caseId: string; item: string; from: Score | null; to: Score | null; runs: string }>;
  judgeChanges: Array<{ caseId: string; item: string; from: Score; to: Score; runs: string }>;
  notCompared: Array<{ caseId: string; item: string; why: string }>;
  notes: string[];
}

const spread = (runs: readonly PlanRun[], item: string) => runs.map((run) => run.scores[item] ?? "–").join("·");

/**
 * Whether a run's plan requests were de-identified (T9, PR 4): "on" when every one was, "off" when none was (results from before
 * PR 4 have no record and read as off), "mixed" otherwise; null when there is none.
 */
export function planDeidentifiedOf(run: PlanRunResult): "on" | "off" | "mixed" | null {
  const flags = run.cases.flatMap((c) => c.runs.flatMap((r) => r.requests.map((request) => request.deidentified === true)));
  if (flags.length === 0) return null;
  return flags.every(Boolean) ? "on" : flags.some(Boolean) ? "mixed" : "off";
}

/** Compares two plan runs on their medians, item by item and case by case. */
export function comparePlanRuns(current: PlanRunResult, baseline: PlanRunResult): PlanComparison {
  const out: PlanComparison = { verdict: "no-regression", reasons: [], regressions: [], judgeChanges: [], notCompared: [], notes: [] };
  if (current.rubricVersion !== baseline.rubricVersion) return { ...out, verdict: "not-compared", reasons: ["plan rubric version " + baseline.rubricVersion + " → " + current.rubricVersion] };
  if (current.provider.startsWith("rehearsal") !== baseline.provider.startsWith("rehearsal")) return { ...out, verdict: "not-compared", reasons: ["a rehearsal and a real run"] };
  if (current.runs !== baseline.runs) out.notes.push("The baseline has " + baseline.runs + " runs per case and this run " + current.runs + ": each side is compared on its own medians.");
  // T9, PR 4: with de-identification the requests carry placeholders (and PDF text), so a score can move for that reason alone.
  const [deidBefore, deidNow] = [planDeidentifiedOf(baseline), planDeidentifiedOf(current)];
  if (deidBefore !== null && deidNow !== null && deidBefore !== deidNow) out.notes.push("De-identification differs: " + deidBefore + " in the baseline, " + deidNow + " now. The requests' texts differ (placeholders in place of the client's details), so a score can move for that reason alone.");
  // T9, PR 6: PDFs as text (PR 3) and de-identification (PR 4) are measured together (item 62, decision 9).
  const pdfNote = pdfModeNote(pdfModeOf(baseline.cases.flatMap((c) => c.runs.map((r) => r.sentAs))), pdfModeOf(current.cases.flatMap((c) => c.runs.map((r) => r.sentAs))));
  if (pdfNote) out.notes.push(pdfNote);
  for (const side of current.cases) {
    const base = baseline.cases.find((candidate) => candidate.caseId === side.caseId);
    if (!base) {
      out.notes.push(side.caseId + " is not in the baseline.");
      continue;
    }
    // The map each side's plans answer: each run's own record first, the case's label otherwise (review round 2, finding 1).
    const madeFrom = (c: PlanCaseResult) => [...new Set(c.runs.map((r) => r.madeAt?.fixture ?? c.fixture ?? null).filter((label): label is string => label !== null))].sort().join(", ");
    const was = madeFrom(base);
    const now = madeFrom(side);
    if (was && now && was !== now) out.notes.push(side.caseId + "'s map fixture changed (" + was + " → " + now + "): the plans answer another approved map.");
    for (const item of PLAN_RUBRIC) {
      const from = base.medians[item.id] ?? null;
      const to = side.medians[item.id] ?? null;
      const runs = spread(base.runs, item.id) + " → " + spread(side.runs, item.id);
      if (from === null) {
        out.notCompared.push({ caseId: side.caseId, item: item.id, why: "the baseline could not score it" });
        continue;
      }
      if (to === null) {
        out.regressions.push({ caseId: side.caseId, item: item.id, from, to, runs });
        continue;
      }
      if (item.scoredBy === "code") {
        if (to < from) out.regressions.push({ caseId: side.caseId, item: item.id, from, to, runs });
        continue;
      }
      // Judge items: compared only where every run on both sides had the same judge for the part. A judge that read de-identified
      // requests on one side only is another judge, whatever its fingerprint (review r1 of T9 PR 6, S5: fingerprints from before it
      // do not hold the placeholder instructions or the de-identification).
      const prints = new Set([...base.runs, ...side.runs].map((run) => run.judges[item.part]?.fingerprint ?? "none"));
      if (prints.size !== 1 || deidBefore !== deidNow) {
        out.notCompared.push({ caseId: side.caseId, item: item.id, why: deidBefore !== deidNow ? "another judge (de-identified on one side only)" : "another judge" });
        continue;
      }
      if (to !== from) out.judgeChanges.push({ caseId: side.caseId, item: item.id, from, to, runs });
    }
  }
  if (out.regressions.length > 0) out.verdict = "regression";
  return out;
}

/** A hash of a case's proposal inputs besides the rules and the map: its sources as loaded (with a hash of their bytes) and the BCBA's notes. */
export function caseInputsHashOf(sources: ReadonlyArray<{ id: string; type: string; title: string; date: string | null; bytes: string }>, notes: string): string {
  return createHash("sha256").update(JSON.stringify({ sources, notes })).digest("hex").slice(0, 16);
}

/** --max-requests: a whole number from 1, or Infinity when not given; NaN for anything else, which the runner refuses (review of PR 3, finding 10). */
export function parseMaxRequests(value: string | undefined): number {
  if (value === undefined) return Infinity;
  return /^[1-9]\d{0,4}$/.test(value) ? Number(value) : NaN;
}

/** 0 no regression, 2 a regression, 3 not compared, 1 an invalid run (a window, the Dock or a dialog). */
export function planExitCode(comparison: PlanComparison | null, run: PlanRunResult): number {
  if (!run.valid) return 1;
  if (!comparison) return 0;
  return comparison.verdict === "regression" ? 2 : comparison.verdict === "not-compared" ? 3 : 0;
}

/** What keeps a run from being accepted as the bar: a failed proposal, a judge error, an unscored item, a fixture problem. */
export function incompletePlanParts(run: PlanRunResult): string[] {
  const out: string[] = [];
  for (const side of run.cases) {
    for (const problem of side.fixtureProblems) out.push(side.caseId + ": " + problem);
    for (const r of side.runs) {
      if (r.proposal.error) out.push(side.caseId + " run " + r.run + ": the proposal failed (" + r.proposal.error + ")");
      // Decision 9 of item 62: a baseline is measured with PDF text and de-identification on, every PDF read whole; a run that does
      // not record how its PDFs went shows none of that (review r1 S4).
      if (!r.sentAs || r.sentAs.pdfMode !== "text") out.push(side.caseId + " run " + r.run + ": no record of how its PDFs were sent (a run from before T9 PR 6)");
      for (const pdf of r.sentAs?.pdfs ?? []) {
        if (pdf.status !== "text") out.push(side.caseId + " run " + r.run + ": " + pdf.file + " was not sent (" + pdf.status + ")");
        else if (pdf.pagesWithoutText.length > 0) out.push(side.caseId + " run " + r.run + ": " + pdf.file + " pages " + pdf.pagesWithoutText.join(", ") + " have no text, not sent");
      }
      if (r.requests.some((request) => request.deidentified !== true)) out.push(side.caseId + " run " + r.run + ": a plan request was not de-identified");
      for (const [part, judge] of Object.entries(r.judges)) if (judge?.error) out.push(side.caseId + " run " + r.run + ": the " + part + " judge failed (" + judge.error + ")");
      for (const [item, score] of Object.entries(r.scores)) if (score === null) out.push(side.caseId + " run " + r.run + ": " + item + " unscored");
    }
  }
  return out;
}

/** A run as a committed baseline: refused if any string looks like a local path or holds the home folder or the user name. */
export function planBaselineCopy(run: PlanRunResult, local: { home: string; user: string }): PlanRunResult {
  const copy = structuredClone(run);
  const found = localPathsIn(copy, local);
  if (found.length > 0) throw new Error("A baseline must hold no local path; found: " + found.slice(0, 3).join(" | "));
  return copy;
}

const VERDICT = { regression: "REGRESSION", "no-regression": "No hard regression", "not-compared": "NOT COMPARED" } as const;

/** The summary for people: the verdict, a median table per case, the spread, the findings, the requests and the times. */
export function planSummaryMarkdown(run: PlanRunResult, comparison: PlanComparison | null, baselineName: string | null, baseline: PlanRunResult | null): string {
  const lines: string[] = [];
  const verdict = !run.valid ? "INVALID: " + (run.invalidReason ?? "") : comparison ? VERDICT[comparison.verdict] + (comparison.reasons.length > 0 ? " (" + comparison.reasons.join("; ") + ")" : "") + " against " + baselineName : "No baseline to compare with";
  lines.push("# Plan evaluation " + run.label, "", "**" + verdict + "**", "");
  lines.push("Plan rubric v" + run.rubricVersion + ", plan judge v" + run.judgePromptVersion + ", " + run.runs + " run(s) per case, " + run.provider + (run.model ? ", " + run.model : "") + ". Commit " + run.checkout.commit.slice(0, 12) + " (" + run.checkout.branch + (run.checkout.dirty ? ", dirty" : "") + "). Rules: " + Object.entries(run.rulesVersions).map(([id, version]) => id + " v" + version).join(", ") + ".");
  if (run.offline) lines.push("", "An offline rescore of " + run.fromRun + ": its stored plans and judge answers, checked and scored again with commit " + run.checkout.commit.slice(0, 12) + ". No request.");
  lines.push("", "Requests: " + run.requests.total + " (" + run.requests.plan + " plan, " + run.requests.repairs + " repairs, " + run.requests.judges + " judge, " + run.requests.judgeRepairs + " judge repairs). Wall time " + Math.round(run.wallSeconds / 60) + " min.");
  lines.push("", "De-identification: " + (planDeidentifiedOf(run) ?? "no plan requests") + ".");
  for (const side of run.cases) lines.push("", "How " + side.caseId + " was sent: " + [...new Set(side.runs.map((r) => (r.sentAs ? describeSentAs(r.sentAs) : "not recorded (a run from before T9 PR 6)")))].join(" / "));
  if (comparison && comparison.regressions.length > 0) {
    lines.push("", "## Regressions", "");
    for (const entry of comparison.regressions) lines.push("- " + entry.caseId + " · " + entry.item + ": " + (entry.from ?? "–") + " → " + (entry.to ?? "unscored") + " (runs " + entry.runs + ")");
  }
  if (comparison && comparison.judgeChanges.length > 0) {
    lines.push("", "## Judge medians that moved (not in the verdict)", "");
    for (const entry of comparison.judgeChanges) lines.push("- " + entry.caseId + " · " + entry.item + ": " + entry.from + " → " + entry.to + " (runs " + entry.runs + ")");
  }
  if (comparison && comparison.notCompared.length > 0) {
    lines.push("", "## Not compared", "");
    for (const entry of comparison.notCompared) lines.push("- " + entry.caseId + " · " + entry.item + ": " + entry.why);
  }
  for (const note of comparison?.notes ?? []) lines.push("", "Note: " + note);
  for (const side of run.cases) {
    const base = baseline?.cases.find((candidate) => candidate.caseId === side.caseId) ?? null;
    lines.push("", "## " + side.caseId, "");
    if (side.fixtureProblems.length > 0) lines.push("**The map fixture does not match the key:** " + side.fixtureProblems.join("; "), "");
    lines.push("| Item | By | " + (base ? "Baseline → " : "") + "Median | Runs |", "| --- | --- | --- | --- |");
    for (const item of PLAN_RUBRIC) {
      const runs = side.runs.map((r) => r.scores[item.id] ?? "–");
      const differ = new Set(runs).size > 1;
      const cell = (base ? (base.medians[item.id] ?? "–") + " → " : "") + (side.medians[item.id] ?? "–");
      lines.push("| " + item.id + " | " + (item.scoredBy === "code" ? "code" : "judge (" + item.part + ")") + " | " + cell + " | " + (differ ? "**" + runs.join("·") + "**" : runs.join("·")) + " |");
    }
    for (const r of side.runs) {
      const counts = r.plan ? (["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const).map((part) => part + " " + r.plan!.parts[part].items.length).join(", ") : "no plan";
      lines.push("", "Run " + r.run + ": " + r.proposal.start + ", " + r.proposal.seconds + " s" + (r.proposal.sent !== undefined ? ", " + r.proposal.sent + " requests" : "") + (r.proposal.error ? ", error " + r.proposal.error : "") + "; " + counts + (r.plan?.shortfall ? "; shortfall stated" : "") + "." + (r.madeAt ? " Made at " + r.madeAt.commit.slice(0, 12) + " with " + (r.madeAt.model ?? "?") + (r.madeAt.fixture ? ", " + r.madeAt.fixture : "") + "." : ""));
      for (const note of r.notes ?? []) lines.push("**Note:** " + note);
      const requestTimes = r.requests.map((request) => request.kind + " " + (typeof request.seconds === "number" ? request.seconds : request.seconds ? Object.values(request.seconds).reduce((sum, value) => sum + value, 0) : "?") + " s" + (request.repaired ? " (repaired)" : "")).join(", ");
      if (requestTimes) lines.push("Requests: " + requestTimes + ".");
      for (const finding of r.findings) lines.push("- " + finding.check + ": " + finding.message);
      for (const [part, judge] of Object.entries(r.judges)) if (judge?.error) lines.push("- the " + part + " judge: " + judge.error);
    }
  }
  const shown = run.launches.filter((launch) => launch.visibleWindows > 0 || launch.focusedWindows > 0 || launch.dockVisible === true);
  lines.push("", "Windows: " + run.launches.length + " checks at launch and end, " + run.windowChecksDuring + " during; " + (shown.length === 0 ? "nothing shown or focused." : shown.length + " showed something."));
  return lines.join("\n") + "\n";
}
