/*
 * pnpm eval-plan: the plan stage of the evaluation (the Plan step, PR 3; proposal §7, D29),
 * through the real app, hidden, on the invented cases whose key has a plan block.
 *
 * For each case it starts the built app with --hidden (no window shown, no Dock icon, never the
 * focus; checked at launch, every 5 seconds and at the end, as pnpm eval does) and runs it
 * several times (3 by default). Each run, through window.aba as the BCBA would:
 *
 * 1. creates the case with its sources, the key's plan-only sources and the BCBA's session notes;
 * 2. gives it its approved map fixture (fixtures/cases/<case>/<plan.map>): the map's draft is
 *    answered inside the app by a fake (eval/map-fixture.ts) on a key only it accepts, and each
 *    part is approved. No request leaves the computer for the map;
 * 3. "Proponer el plan con la IA": the interventions, programs and glossary requests and the review;
 * 4. scores the plan's code items (eval/plan/checks.ts), and asks the plan judge
 *    (src/lib/plan-judge.ts) to score each of its four parts.
 *
 * It writes eval-results/plan-<time>/ (results.json as it goes, summary.md, each run's plan and
 * case folder) and compares the medians with the newest accepted plan baseline
 * (eval/baselines/plan/<name>/).
 *
 *   pnpm eval-plan                         a real run on the ChatGPT sign-in of the eval profile
 *   pnpm eval-plan --rehearse              the same with fakes only: nothing leaves the computer
 *   pnpm eval-plan --cases case-a-mateo    only these cases (comma-separated)
 *   pnpm eval-plan --runs <n>              1, 3 or 5 runs per case (default 3)
 *   pnpm eval-plan --from-run <run folder> resume: keep every finished proposal and judge answer of that run, do what is missing;
 *                                          a proposal made with other rules, src, model or map fixture is refused, or with
 *                                          --repropose-stale proposed again
 *   pnpm eval-plan --from-run <run folder> --offline   rescore that run's stored plans with the current checks and key:
 *                                          no app, no request; judge answers kept, those of another judge listed as such
 *   pnpm eval-plan --baseline <name>       compare with eval/baselines/plan/<name>/ (default: the newest of the same kind)
 *   pnpm eval-plan --accept <name>         also save this run as eval/baselines/plan/<name>/ (refused if dirty, partial or incomplete)
 *   pnpm eval-plan --max-requests <n>      stop, saved, before this run could make more than n requests (repairs and retries included)
 *   pnpm eval-plan --label <text>, --no-build
 */
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { AbaApi, GenerationUpdateEvent } from "../src/shared/api.ts";
import { outgoingSourceTitle } from "../src/main/outgoing.ts";
import { caseMapView, planView } from "../src/main/case-map.ts";
import type { CaseData } from "../src/main/case-file.ts";
import { planMapInputOf } from "../src/shared/plan.ts";
import { parsePlanJudgeAnswer, PLAN_JUDGE_PARTS, PLAN_JUDGE_PROMPT_VERSION, type PlanJudgeFormat, type PlanJudgeInput, type PlanJudgePart } from "../src/lib/plan-judge.ts";
import { loadCase, type LoadedCase, type PlanKey } from "./key.ts";
import { approveMapFromFixture, caseTexts, installMapFixtureProvider, MAP_FIXTURE_CLAUDE_KEY, mapProblemsLeft, readMapFixture } from "./map-fixture.ts";
import { installPlanRehearsal, PLAN_REHEARSAL_CLAUDE_KEY } from "./plan-rehearsal.ts";
import { fixtureSheet, saveFixtureSheet } from "./client-sheet.ts";
import { sentAsOf } from "./sent-as.ts";
import { describeSweepRecord, installRequestCapture, sweepBodies, takeCapturedRequests, type PayloadSweepRecord } from "./payload-sweep.ts";
import { addUsage, JUDGE_OUTGOING, newestFirst, RUN_COUNTS, type LaunchCheck, type Usage } from "./results.ts";
import { fixtureProblems, planStageFindings } from "./plan/checks.ts";
import { caseInputsHashOf, comparePlanRuns, incompletePlanParts, parseMaxRequests, planBaselineCopy, planCaseMedians, planExitCode, planSummaryMarkdown, PLAN_RESULTS_VERSION, scorePlanRun, type PlanCaseResult, type PlanJudgeRecord, type PlanRequestRecord, type PlanRun, type PlanRunResult } from "./plan/results.ts";
import { PLAN_EXPECTATIONS, PLAN_JUDGE_ITEMS, PLAN_RUBRIC_VERSION } from "./plan/rubric.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const CASES_DIR = path.join(ROOT, "fixtures", "cases");
const RESULTS_DIR = path.join(ROOT, "eval-results");
const BASELINES_DIR = path.join(ROOT, "eval", "baselines", "plan");
const EVAL_PROFILE = path.join(homedir(), ".aba-workbench-eval", "profile");
/** A proposal was estimated at 15 to 25 minutes (proposal §4.2): a generous ceiling, then Stop. */
const PROPOSAL_TIMEOUT_MS = 60 * 60_000;
const JUDGE_TIMEOUT_MS = 10 * 60_000;
const WINDOW_CHECK_MS = 5_000;
const TRANSIENT = /server_is_overloaded|provider_unavailable|chatgpt_unavailable|timeout|connection_failed|overloaded/;
const STOPPING = /usage_limit|chatgpt_signed_out|chatgpt_not_eligible/;
const RETRY_PAUSE_MS = 30_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class EvalFailure extends Error {}
function fail(message: string): never {
  throw new EvalFailure(message);
}

const { values: args } = parseArgs({
  options: {
    rehearse: { type: "boolean", default: false },
    cases: { type: "string" },
    runs: { type: "string" },
    "from-run": { type: "string" },
    baseline: { type: "string" },
    accept: { type: "string" },
    label: { type: "string" },
    "no-build": { type: "boolean", default: false },
    "max-requests": { type: "string" },
    offline: { type: "boolean", default: false },
    "repropose-stale": { type: "boolean", default: false },
  },
});
/** A hard cap on this run's requests, repairs and retries included: the run stops, saved, before it could go over (resume with --from-run). */
const maxRequests = parseMaxRequests(args["max-requests"]);
/**
 * What one proposal can cost at most (review of PR 3, finding 10): 4 requests, each sent up to 3 times (the
 * first send, the plain-JSON fallback after a refused schema, the repair).
 */
const PROPOSAL_MAX = 12;
/** Provider requests sent so far by this process, counted where they leave the app (installSendCounter). */
let sentNow = 0;
const budgetLeft = () => maxRequests - sentNow;

const rehearse = args.rehearse === true;
const prior: PlanRunResult | null = args["from-run"] ? (JSON.parse(readFileSync(path.join(path.resolve(args["from-run"]), "results.json"), "utf8")) as PlanRunResult) : null;
const priorDir = args["from-run"] ? path.resolve(args["from-run"]) : null;
const runCount = args.runs === undefined ? (prior ? prior.runs : 3) : Number(args.runs);
const startedMs = Date.now();
let windowChecksDuring = 0;
let invalidReason: string | null = prior && !prior.valid ? prior.invalidReason : null;
const launches: LaunchCheck[] = [...(prior?.launches ?? [])];
const requests = { plan: 0, repairs: 0, judges: 0, judgeRepairs: 0, total: 0 };

function readOptions() {
  if (!(RUN_COUNTS as readonly number[]).includes(runCount)) fail("--runs takes 1, 3 or 5.");
  if (Number.isNaN(maxRequests)) fail("--max-requests takes a whole number from 1 (review of PR 3, finding 10: a value that is not one would turn the cap off).");
  if (args.offline && !prior) fail("--offline rescores a run: give it --from-run.");
  if (args.offline && args["repropose-stale"]) fail("--offline makes no proposal: it takes no --repropose-stale.");
  if (prior && runCount !== prior.runs) fail("--from-run keeps that run's run count (" + prior.runs + ").");
  if (prior && prior.stage !== "plan") fail("--from-run takes a plan run folder.");
  if (prior && rehearse !== prior.provider.startsWith("rehearsal")) fail("--from-run takes a run of the same kind (real or rehearsal).");
  if (args.accept !== undefined && !/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(args.accept)) fail("--accept takes a short name (letters, digits, dot, dash, underscore).");
  if (args.accept !== undefined && rehearse) fail("a rehearsal is never accepted as a baseline.");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const label = "plan-" + stamp + (args.label ? "-" + args.label.replace(/[^a-z0-9._-]+/gi, "-").slice(0, 40) : "") + (rehearse ? "-rehearsal" : "");
  return { label, runDir: path.join(RESULTS_DIR, label) };
}

function git(...gitArgs: string[]): string {
  try {
    return execFileSync("git", ["-C", ROOT, ...gitArgs], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function selectedCases(): LoadedCase[] {
  const all = readdirSync(CASES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(CASES_DIR, entry.name, "key.json")))
    .map((entry) => loadCase(path.join(CASES_DIR, entry.name)))
    .filter((loaded) => loaded.key.plan !== undefined);
  const wanted = args.cases ? args.cases.split(",").map((name) => name.trim()) : prior ? prior.cases.map((c) => c.caseId) : all.map((c) => c.key.caseId);
  for (const name of wanted) if (!all.some((c) => c.key.caseId === name)) fail("no case " + name + " with a plan block in its key.");
  return all.filter((c) => wanted.includes(c.key.caseId));
}

function isoDate(date: string | undefined): string | undefined {
  const match = date ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date) : null;
  return match ? match[3] + "-" + match[1] + "-" + match[2] : undefined;
}

/** Every source the plan stage loads: the case's, the body key's extra ones, and the plan block's own. */
function sourcesOf(loaded: LoadedCase) {
  const plan = loaded.key.plan as PlanKey;
  return [
    ...loaded.caseFile.sources.map((source) => {
      const load = loaded.key.sources.find((entry) => entry.id === source.id)!;
      return { id: source.id, type: load.type, title: source.title, date: isoDate(load.date), file: source.file };
    }),
    ...[...loaded.key.extraSources, ...plan.extraSources].map((source) => ({ id: source.id, type: source.type, title: source.title, date: isoDate(source.date), file: source.file })),
  ];
}

/* The app, hidden */

async function windowState(app: ElectronApplication, at: LaunchCheck["at"]): Promise<LaunchCheck> {
  const state = await app.evaluate(({ app: electronApp, BrowserWindow }) => ({
    visibleWindows: BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    focusedWindows: BrowserWindow.getAllWindows().filter((window) => window.isFocused()).length,
    dockVisible: electronApp.dock ? electronApp.dock.isVisible() : null,
    dialogs: [...((globalThis as unknown as { evalDialogs?: string[] }).evalDialogs ?? [])],
  }));
  return { role: "draft", at, ...state };
}
const showsSomething = (state: LaunchCheck) => state.visibleWindows > 0 || state.focusedWindows > 0 || state.dockVisible === true || (state.dialogs?.length ?? 0) > 0;

async function stubDialogs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { evalDialogs: string[] };
    g.evalDialogs = [];
    dialog.showMessageBox = (async () => {
      g.evalDialogs.push("a message box");
      return { response: 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showMessageBoxSync = (() => {
      g.evalDialogs.push("a message box");
      return 1;
    }) as typeof dialog.showMessageBoxSync;
    dialog.showErrorBox = (() => {
      g.evalDialogs.push("an error box");
    }) as typeof dialog.showErrorBox;
  });
}

async function launch(profile: string, home: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => name !== "ELECTRON_RENDERER_URL" && value !== undefined)) as Record<string, string>;
  // --send-unreviewed: no one is there to answer the screen before each send in a scripted run (src/main/index.ts).
  const app = await electron.launch({ args: [ROOT, "--user-data-dir=" + profile, "--home-folder=" + home, "--hidden", "--send-unreviewed"], cwd: ROOT, env });
  await stubDialogs(app);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.setIgnoreMouseEvents(true)));
  const page = await app.firstWindow();
  await page.waitForFunction(() => typeof (globalThis as unknown as { aba?: unknown }).aba === "object");
  const state = await windowState(app, "launch");
  launches.push(state);
  console.log("Started the app hidden: " + state.visibleWindows + " visible windows, " + state.focusedWindows + " focused, Dock " + (state.dockVisible === null ? "n/a" : state.dockVisible ? "VISIBLE" : "hidden") + ".");
  if (showsSomething(state)) {
    invalidReason = "the app showed a window, its Dock icon or took the focus at launch";
    app.process().kill("SIGKILL");
    fail(invalidReason + "; stopped at once.");
  }
  const timer = setInterval(() => {
    void windowState(app, "during")
      .then((seen) => {
        windowChecksDuring++;
        if (!showsSomething(seen)) return;
        launches.push(seen);
        invalidReason = "the app showed a window, its Dock icon, took the focus or asked for a dialog during the run";
        console.error("STOPPED: " + invalidReason + ".");
        app.process().kill("SIGKILL");
      })
      .catch(() => undefined);
  }, WINDOW_CHECK_MS);
  const close = async () => {
    clearInterval(timer);
    const end = await windowState(app, "end").catch(() => null);
    if (end) {
      launches.push(end);
      if (showsSomething(end)) invalidReason ??= "at the end the app showed a window, its Dock icon, had the focus or asked for a dialog";
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.close())).catch(() => undefined);
    await app.close().catch(() => app.process().kill("SIGKILL"));
  };
  return { app, page, close };
}

/**
 * Counts every request to a provider where it leaves the app's main process (its fetch, which the providers'
 * pinned fetch calls; the map fixture's fake answers its own requests above it, so they are never counted), and
 * refuses any request past the cap: the cap is hard, whatever path a request takes (a plain-JSON fallback, a
 * repair, a retry). Development only, through Playwright, as the map fixture's fake.
 */
async function installSendCounter(app: ElectronApplication, cap: number): Promise<void> {
  await app.evaluate((_electron, limit) => {
    const g = globalThis as unknown as { fetch: typeof fetch; planEvalSends?: number };
    if (g.planEvalSends !== undefined) return;
    g.planEvalSends = 0;
    const previous = g.fetch;
    g.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
      const provider = url.startsWith("https://api.openai.com/") || url.startsWith("https://api.anthropic.com/v1/messages");
      if (provider && method === "POST") {
        if (limit !== null && g.planEvalSends! >= limit) throw new Error("The evaluation's request cap is reached: nothing more is sent.");
        g.planEvalSends!++;
      }
      return previous(input, init);
    }) as typeof fetch;
  }, Number.isFinite(cap) ? cap : null);
}

async function readSends(app: ElectronApplication): Promise<number> {
  sentNow = await app.evaluate(() => (globalThis as unknown as { planEvalSends?: number }).planEvalSends ?? 0);
  return sentNow;
}

function aba<T>(page: Page, call: (api: AbaApi, input: unknown) => Promise<T>, input?: unknown): Promise<T> {
  return page.evaluate("(" + call.toString() + ")(globalThis.aba, " + JSON.stringify(input ?? null) + ")") as Promise<T>;
}

/** Runs "Proponer el plan con la IA" or a plan judge request through window.aba and waits for its "finished". */
async function runInApp(page: Page, input: { caseId: string; provider: string; action: "draft" | "judge"; from?: "all" | "programs"; judge?: PlanJudgeInput; timeoutMs: number }) {
  return (await page.evaluate(
    async ({ caseId, provider, action, from, judge, timeoutMs }) => {
      const api = (globalThis as unknown as { aba: AbaApi }).aba;
      const generationId = crypto.randomUUID();
      const started = performance.now();
      const events: unknown[] = [];
      let text = "";
      const done = new Promise<void>((resolve) => {
        const stop = api.onGenerationUpdate((update) => {
          if (update.generationId !== generationId) return;
          if (update.event.type === "text") text += update.event.delta;
          else events.push({ ...update.event, ...("result" in update.event ? { result: undefined } : {}), seconds: Math.round((performance.now() - started) / 1000) });
          if (update.event.type === "finished") {
            stop();
            resolve();
          }
        });
        setTimeout(() => void api.cancelGeneration(generationId), timeoutMs);
      });
      const chosen = provider as "openai" | "anthropic";
      const start = action === "draft" ? await api.startPlanDraft(caseId, generationId, chosen, from ?? "all") : await api.judgePlan(caseId, generationId, chosen, judge);
      if (start.outcome === "started") await done;
      return { start: start.outcome, events, text, seconds: Math.round((performance.now() - started) / 1000) };
    },
    input,
  )) as { start: string; events: Array<GenerationUpdateEvent & { seconds: number }>; text: string; seconds: number };
}

/* One case in the app */

async function makeCase(page: Page, app: ElectronApplication, loaded: LoadedCase, name: string): Promise<{ caseId: string; titles: Record<string, string> }> {
  const sources = sourcesOf(loaded);
  const created = (await aba(page, (api, label) => api.createCase({ label: label as string, clientAge: null }), name)) as { outcome: string; case?: { id: string } };
  if (created.outcome !== "created" || !created.case) fail("could not create the case (" + created.outcome + ").");
  const caseId = created.case.id;
  // The BCBA's client sheet, as the BCBA fills in the form (T9, PR 4): every request of the case is de-identified with it.
  const sheet = fixtureSheet(loaded.folder);
  if (sheet) await saveFixtureSheet(page, caseId, sheet).catch((error: Error) => fail("could not save the client sheet: " + error.message));
  for (const source of sources) {
    if (source.file.endsWith(".pdf")) {
      const added = (await aba(page, (api, input) => {
        const { caseId: id, name: file, data } = input as { caseId: string; name: string; data: number[] };
        return api.addDroppedPdf(id, { name: file, data: new Uint8Array(data) });
      }, { caseId, name: path.basename(source.file), data: [...readFileSync(path.join(loaded.folder, source.file))] })) as { outcome: string; added?: string[] };
      if (added.outcome !== "done" || added.added?.length !== 1) fail("could not add " + source.file + ".");
      await aba(page, (api, input) => {
        const { caseId: id, sourceId, change } = input as { caseId: string; sourceId: string; change: never };
        return api.changeSource(id, sourceId, change);
      }, { caseId, sourceId: added.added[0], change: { type: source.type, title: source.title, ...(source.date ? { date: source.date } : {}) } });
    } else {
      const added = (await aba(page, (api, input) => {
        const { caseId: id, source: s } = input as { caseId: string; source: never };
        return api.addTextSource(id, s);
      }, { caseId, source: { type: source.type, title: source.title, ...(source.date ? { date: source.date } : {}), text: readFileSync(path.join(loaded.folder, source.file), "utf8") } })) as { outcome: string };
      if (added.outcome !== "saved") fail("could not add " + source.file + " (" + added.outcome + ").");
    }
  }
  if (loaded.key.inputs.notes) await aba(page, (api, input) => api.saveSessionNotes((input as { caseId: string }).caseId, (input as { notes: string }).notes), { caseId, notes: loaded.key.inputs.notes });
  const titles = Object.fromEntries(sources.map((source) => [source.id, outgoingSourceTitle({ type: source.type, title: source.title, ...(source.date ? { date: source.date } : {}) } as never)]));
  const fixture = readMapFixture(ROOT, path.join(loaded.folder, (loaded.key.plan as PlanKey).map));
  // The case's own texts (each PDF read first), for the fixture to answer in placeholder form as a model would (T9, PR 4).
  await aba(page, (api, id) => api.readPdfTexts(id as string), caseId);
  await installMapFixtureProvider(app, fixture, titles, rehearse ? PLAN_REHEARSAL_CLAUDE_KEY : MAP_FIXTURE_CLAUDE_KEY, caseTexts(home, caseId));
  await approveMapFromFixture(page, caseId, !rehearse).catch((error: Error) => {
    const left = mapProblemsLeft(home, caseId);    fail("the map fixture of " + loaded.key.caseId + ": " + error.message + (left.length ? "\n- " + left.slice(0, 10).join("\n- ") : ""));
  });
  return { caseId, titles };
}

/** The case's data file in the run's temporary home (read only: never the profile's credentials). */
function caseFolderOf(home: string, caseId: string): { folder: string; data: CaseData } {
  const root = path.join(home, "ABA Workbench");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name, "aba-case.json");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const data = JSON.parse(readFileSync(file, "utf8")) as CaseData;
    if ((data as unknown as { id: string }).id === caseId) return { folder: path.join(root, entry.name), data };
  }
  fail("the case " + caseId + " is not in the run's home folder.");
}

/** The app's id of each source, by the key's id, from the titles it was given. */
function sourceIdsOf(data: CaseData, titles: Record<string, string>): Record<string, string> {
  const sources = ((data as unknown as { sources?: Array<{ id: string; title?: string; type: string; date?: string }> }).sources ?? []);
  const out: Record<string, string> = {};
  for (const [keyId, title] of Object.entries(titles)) {
    const found = sources.find((source) => outgoingSourceTitle(source as never) === title);
    if (found) out[keyId] = found.id;
  }
  return out;
}

function requestRecords(data: CaseData): PlanRequestRecord[] {
  return (data.caseMap?.extractions ?? [])
    .filter((record) => String(record.kind).startsWith("plan"))
    .map((record) => {
      const r = record as unknown as Record<string, unknown> & { generation?: { servedModel?: string; usage?: unknown; deidentified?: boolean } };
      return {
        kind: String(r.kind),
        format: (r.format as string | undefined) ?? null,
        repaired: Boolean(r.repaired),
        seconds: (r.seconds as Record<string, number> | number | undefined) ?? null,
        problems: Array.isArray(r.problems) ? r.problems.length : Number(r.problems ?? 0),
        servedModel: r.generation?.servedModel ?? null,
        usage: r.generation?.usage ?? null,
        deidentified: r.generation?.deidentified ?? null,
      };
    });
}

/* The judge */

const JUDGE_CODE_HASH = createHash("sha256").update(readFileSync(path.join(ROOT, "src", "lib", "plan-judge.ts"))).digest("hex");
let judgeFormat: PlanJudgeFormat | null = null;

function judgeInputFor(key: PlanKey, part: PlanJudgePart, format: PlanJudgeFormat): PlanJudgeInput {
  const items = PLAN_JUDGE_ITEMS.filter((item) => item.part === part).map((item) => ({ id: item.id, title: item.title, anchors: item.anchors }));
  const caseNotes = [
    "The child is " + key.ageYears + " years old; the BCBA's rule gives about " + key.programTarget + " programs.",
    ...key.functions.map((entry) => "The " + entry.function + " block lists " + entry.behaviors.join(", ") + "; its replacement must get the child " + entry.outcomes.join(" or ") + "."),
    ...key.traps.map((trap) => "Planted trap: " + trap.what),
  ].slice(0, 30);
  return { rubricVersion: PLAN_RUBRIC_VERSION, part, items, expectations: [...PLAN_EXPECTATIONS[part]], caseNotes, format, repair: null };
}

function judgeFingerprint(input: PlanJudgeInput, model: string | null): string {
  const { format: _format, repair: _repair, ...judged } = input;
  void _format;
  void _repair;
  return createHash("sha256").update(JSON.stringify({ PLAN_JUDGE_PROMPT_VERSION, JUDGE_CODE_HASH, judged, model, outgoing: JUDGE_OUTGOING })).digest("hex").slice(0, 32);
}

async function judgePart(app: ElectronApplication, page: Page, caseId: string, key: PlanKey, part: PlanJudgePart, provider: string, model: string | null): Promise<PlanJudgeRecord> {
  let input = judgeInputFor(key, part, judgeFormat ?? "json-schema");
  const record: PlanJudgeRecord = { part, format: input.format, repaired: false, answer: null, error: null, requests: 0, seconds: 0, usage: null, fingerprint: judgeFingerprint(input, model) };
  const itemIds = input.items.map((item) => item.id);
  const send = async (request: PlanJudgeInput, retried = false): Promise<{ text: string; error: { code: string; message: string } | null }> => {
    if (budgetLeft() < 1) fail("stopped: --max-requests " + maxRequests + " reached. The run is saved; resume with --from-run.");
    const before = sentNow;
    const outcome = await runInApp(page, { caseId, provider, action: "judge", judge: request, timeoutMs: JUDGE_TIMEOUT_MS });
    const sent = (await readSends(app)) - before;
    record.requests += sent;
    requests.total += sent;
    if (request.repair) requests.judgeRepairs += sent;
    else requests.judges += sent;
    record.seconds += outcome.seconds;
    const done = outcome.events.find((event) => event.type === "done") as { usage: Usage; complete: boolean } | undefined;
    if (done) record.usage = addUsage(record.usage, done.usage);
    const error = outcome.events.find((event) => event.type === "error") as { code: string; message: string } | undefined;
    if (error && TRANSIENT.test(error.code + " " + error.message) && !retried) {
      await pause(RETRY_PAUSE_MS);
      return send(request, true);
    }
    return { text: outcome.text, error: outcome.start !== "started" ? { code: outcome.start, message: "not started: " + outcome.start } : (error ?? (done?.complete ? null : { code: "incomplete", message: "the answer was cut short" })) };
  };
  let answer = await send(input);
  if (answer.error && input.format === "json-schema" && /bad_request|chatgpt_unsupported/.test(answer.error.code)) {
    judgeFormat = "plain-json";
    record.format = "plain-json";
    input = { ...input, format: "plain-json" };
    answer = await send(input);
  }
  if (answer.error) {
    record.error = answer.error.code + ": " + answer.error.message;
    if (STOPPING.test(answer.error.code)) fail("stopped: " + answer.error.message);
    return record;
  }
  judgeFormat ??= record.format;
  let parsed = parsePlanJudgeAnswer(answer.text, part, itemIds);
  if (!parsed.ok) {
    record.repaired = true;
    const repaired = await send({ ...input, repair: { previousAnswer: answer.text.slice(0, 60_000), problems: parsed.problems.slice(0, 30) } });
    if (repaired.error) {
      record.error = "repair failed: " + repaired.error.code + ": " + repaired.error.message;
      return record;
    }
    parsed = parsePlanJudgeAnswer(repaired.text, part, itemIds);
  }
  if (parsed.ok) record.answer = parsed.answer;
  else record.error = "no valid answer after one repair: " + parsed.problems.slice(0, 3).join(" ");
  return record;
}

/* The baseline */

function findBaseline(name: string | null): { name: string; run: PlanRunResult } | null {
  if (!existsSync(BASELINES_DIR)) return null;
  const read = (dir: string) => JSON.parse(readFileSync(path.join(BASELINES_DIR, dir, "results.json"), "utf8")) as PlanRunResult;
  if (name) {
    if (!existsSync(path.join(BASELINES_DIR, name, "results.json"))) fail("no baseline eval/baselines/plan/" + name + "/results.json.");
    return { name, run: read(name) };
  }
  const candidates = readdirSync(BASELINES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(BASELINES_DIR, entry.name, "results.json")))
    .map((entry) => ({ name: entry.name, run: read(entry.name) }))
    .filter((candidate) => candidate.run.provider.startsWith("rehearsal") === rehearse)
    .sort((a, b) => newestFirst(a.run, b.run));
  return candidates[0] ?? null;
}

/** The baseline's stored plans, checked again with the current checks and key: its code items scored as this run scores them. */
function rescoredBaseline(baseline: PlanRunResult, cases: readonly LoadedCase[]): PlanRunResult {
  const copy = structuredClone(baseline);
  for (const side of copy.cases) {
    const loaded = cases.find((c) => c.key.caseId === side.caseId);
    if (!loaded?.key.plan) continue;
    for (const run of side.runs) {
      if (run.plan && run.map) run.findings = planStageFindings({ plan: run.plan, map: run.map, key: loaded.key.plan, sourceIds: run.sourceIds });
      run.scores = scorePlanRun(run);
    }
    side.medians = planCaseMedians(side.runs);
  }
  return copy;
}

/* The run */

/** The map fixture's label (its path and a hash of its bytes) at a commit, for a run that did not record it. */
function fixtureLabelAt(commit: string, file: string): string | null {
  const relative = path.relative(ROOT, file);
  try {
    const bytes = execFileSync("git", ["-C", ROOT, "show", commit + ":" + relative.split(path.sep).join("/")]);
    return relative + " (" + createHash("sha256").update(bytes).digest("hex").slice(0, 12) + ")";
  } catch {
    return null;
  }
}

/** The commit a run's proposals were made at, for a run from before PlanRun.madeAt: the first run of the --from-run chain. */
function originCommit(run: PlanRunResult): string {
  if (run.fromRun) {
    const file = path.join(RESULTS_DIR, run.fromRun, "results.json");
    if (existsSync(file)) return originCommit(JSON.parse(readFileSync(file, "utf8")) as PlanRunResult);
  }
  return run.checkout.commit;
}

/** Files of src/ that never shape a plan request: the screen, and the code checks the BCBA sees in "Antes de QA" (which the evaluation runs itself). */
const NOT_IN_REQUESTS = [":(exclude)src/renderer", ":(exclude)src/shared/plan-checks.ts"];

/**
 * Why a stored proposal is not what this checkout would propose (review of PR 3, finding 11): rules/ or the src/
 * that builds the requests changed since it was made, another model, or another map fixture. Empty when it is.
 */
/**
 * A hash of what a case's proposal is given besides the rules and the map: every source as loaded (its type, title,
 * date and bytes, the plan-only ones included) and the BCBA's session notes (review round 2 of PR 3, finding 2).
 */
function caseInputsHash(loaded: LoadedCase): string {
  const sources = sourcesOf(loaded).map((source) => ({ id: source.id, type: source.type, title: source.title, date: source.date ?? null, bytes: createHash("sha256").update(readFileSync(path.join(loaded.folder, source.file))).digest("hex") }));
  return caseInputsHashOf(sources, loaded.key.inputs.notes ?? "");
}

function staleReasons(made: NonNullable<PlanRun["madeAt"]>, model: string | null, fixture: string, loaded: LoadedCase): string[] {
  const reasons: string[] = [];
  // The case's own sources and notes: by their hash when the run recorded one, otherwise by the commit (key.json left out:
  // its traps and patterns are the evaluation's, not the proposal's input; its loads are in the hash of newer runs).
  if (made.inputs) {
    if (made.inputs !== caseInputsHash(loaded)) reasons.push("the case's sources or session notes changed");
  } else {
    const folder = path.relative(ROOT, loaded.folder).split(path.sep).join("/");
    try {
      execFileSync("git", ["-C", ROOT, "diff", "--quiet", made.commit, "HEAD", "--", folder, ":(exclude)" + folder + "/key.json"]);
    } catch {
      reasons.push("the case's sources changed since " + made.commit.slice(0, 12));
    }
  }
  let changed: boolean;
  try {
    execFileSync("git", ["-C", ROOT, "diff", "--quiet", made.commit, "HEAD", "--", "rules", "src", ...NOT_IN_REQUESTS]);
    changed = false;
  } catch {
    changed = true;
  }
  if (changed) reasons.push("rules/ or src/ changed since " + made.commit.slice(0, 12));
  if (made.model && model && made.model !== model) reasons.push("made with " + made.model + ", not " + model);
  if (made.fixture && made.fixture !== fixture) reasons.push("made from the map fixture " + made.fixture + ", not " + fixture);
  return reasons;
}

/** A kept run's provenance: recorded, or for an older run its chain's first commit, the run's model and the fixture at that commit. */
function madeAtOf(run: PlanRun, from: PlanRunResult, fixtureFile: string): NonNullable<PlanRun["madeAt"]> {
  if (run.madeAt) return run.madeAt;
  const commit = originCommit(from);
  return { commit, model: from.model, fixture: fixtureLabelAt(commit, fixtureFile) };
}

/** --offline: the stored plans of a run checked and scored again with the current checks and key; no app, no request. */
function offlineRescore(label: string, runDir: string): number {
  const from = prior!;
  const cases = selectedCases();
  const checkout = { commit: git("rev-parse", "HEAD"), branch: git("rev-parse", "--abbrev-ref", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=all", "--", "rules", "src", "eval", "fixtures") !== "" };
  const caseResults: PlanCaseResult[] = [];
  for (const loaded of cases) {
    const key = loaded.key.plan as PlanKey;
    const fixtureFile = path.join(loaded.folder, key.map);
    const fixture = readMapFixture(ROOT, fixtureFile).label;
    const before = from.cases.find((c) => c.caseId === loaded.key.caseId);
    if (!before) fail("the run " + from.label + " has no case " + loaded.key.caseId + ".");
    const runs = before.runs.map((stored): PlanRun => {
      const run: PlanRun = structuredClone(stored);
      run.madeAt = madeAtOf(stored, from, fixtureFile);
      const notes: string[] = [];
      const stale = staleReasons(run.madeAt, from.model, fixture, loaded);
      if (stale.length > 0) notes.push("The proposal is not what this checkout would propose: " + stale.join("; ") + ". Propose it again to measure it.");
      if (run.plan && run.map) run.findings = planStageFindings({ plan: run.plan, map: run.map, key, sourceIds: run.sourceIds });
      const staleJudges = PLAN_JUDGE_PARTS.filter((part) => run.judges[part] && run.judges[part]!.fingerprint !== judgeFingerprint(judgeInputFor(key, part, "json-schema"), from.model));
      if (staleJudges.length > 0) notes.push("Judged by an earlier judge for: " + staleJudges.join(", ") + " (their answers are kept, and compared only with the same judge).");
      run.notes = notes;
      run.scores = scorePlanRun(run);
      return run;
    });
    // The map the stored plans answer, not today's (review round 2 of PR 3, finding 1): the comparison notes a change.
    const madeFrom = [...new Set(runs.map((run) => run.madeAt?.fixture ?? "unknown"))];
    caseResults.push({ caseId: loaded.key.caseId, keyVersion: loaded.key.keyVersion, fixture: madeFrom.length === 1 ? madeFrom[0] : "mixed: " + madeFrom.join(", "), fixtureProblems: runs[0]?.map ? fixtureProblems(runs[0].map, key) : [], runs, medians: planCaseMedians(runs) });
  }
  // The stored case folders come along, so this rescore can be resumed in turn (to judge again, or propose again).
  if (priorDir && existsSync(path.join(priorDir, "cases"))) cpSync(path.join(priorDir, "cases"), path.join(runDir, "cases"), { recursive: true });
  const result: PlanRunResult = { ...structuredClone(from), label, finishedAt: new Date().toISOString(), rubricVersion: PLAN_RUBRIC_VERSION, judgePromptVersion: PLAN_JUDGE_PROMPT_VERSION, checkout, offline: true, fromRun: from.label, cases: caseResults };
  delete result.partial;
  return finish(result, runDir, cases);
}

/** The comparison, the files, and --accept: the same for a run and an offline rescore. */
function finish(result: PlanRunResult, runDir: string, cases: readonly LoadedCase[]): number {
  const baseline = findBaseline(args.baseline ?? null);
  const compared = baseline ? rescoredBaseline(baseline.run, cases) : null;
  const comparison = compared ? comparePlanRuns(result, compared) : null;
  const summary = planSummaryMarkdown(result, comparison, baseline?.name ?? null, compared);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(path.join(runDir, "results.json"), JSON.stringify(result, null, 2));
  writeFileSync(path.join(runDir, "summary.md"), summary);
  if (comparison) writeFileSync(path.join(runDir, "comparison.json"), JSON.stringify({ baseline: baseline!.name, ...comparison }, null, 2));
  if (args.accept) {
    if (!result.valid) fail("an invalid run is never accepted (" + result.invalidReason + ").");
    if (result.checkout.dirty) fail("a run from a checkout with uncommitted changes in rules/, src/, eval/ or fixtures/ is never accepted: commit them and run again.");
    const incomplete = incompletePlanParts(result);
    if (incomplete.length > 0) fail("a run with a failed proposal, a judge error, an unscored item or a fixture problem is never accepted; fill it with --from-run: " + incomplete.slice(0, 5).join("; "));
    const target = path.join(BASELINES_DIR, args.accept);
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, "results.json"), JSON.stringify({ ...planBaselineCopy(result, { home: homedir(), user: userInfo().username }), acceptedAt: new Date().toISOString() }, null, 2) + "\n");
    writeFileSync(path.join(target, "summary.md"), summary);
    console.log("Accepted as the plan baseline eval/baselines/plan/" + args.accept + " (commit it).");
  }
  console.log("\n" + summary.split("\n").slice(0, 3).join("\n"));
  console.log("This invocation sent " + requests.total + " requests (" + requests.plan + " plan, " + requests.repairs + " repairs, " + requests.judges + " judge, " + requests.judgeRepairs + " judge repairs).");
  console.log("Results: " + path.relative(ROOT, runDir) + "/");
  return planExitCode(comparison, result);
}

async function main(label: string, runDir: string, profile: string, home: string): Promise<number> {
  if (args.offline) return offlineRescore(label, runDir);
  const cases = selectedCases();
  console.log("Plan evaluation " + label + ": " + cases.map((c) => c.key.caseId).join(", ") + "; " + runCount + " run(s) per case; " + (rehearse ? "REHEARSAL with fakes (no request leaves the computer)" : "ChatGPT sign-in of the eval profile") + (prior ? "; resuming " + prior.label : "") + (Number.isFinite(maxRequests) ? "; at most " + maxRequests + " requests" : "") + ".");
  if (!args["no-build"]) {
    console.log("Building ...");
    execFileSync("pnpm", ["build"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  } else if (!existsSync(path.join(ROOT, "out", "main", "index.js"))) fail("the app is not built; run without --no-build.");

  // A resumed run's case folders go back into the home first, so the app finds them.
  if (priorDir) {
    for (const side of prior!.cases) for (const run of side.runs) {
      const saved = path.join(priorDir, "cases", side.caseId, "run-" + run.run);
      if (run.plan && existsSync(saved)) cpSync(saved, path.join(home, "ABA Workbench", side.caseId + "-run-" + run.run), { recursive: true });
    }
  }
  const caseResults: PlanCaseResult[] = [];
  const payloadSweep: PayloadSweepRecord | null = rehearse ? { requests: 0, leaks: [] } : null;
  let model: string | null = prior?.model ?? null;
  let rulesVersions: Record<string, string> = prior?.rulesVersions ?? {};
  const checkout = { commit: git("rev-parse", "HEAD"), branch: git("rev-parse", "--abbrev-ref", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=all", "--", "rules", "src", "eval", "fixtures") !== "" };
  const buildRun = (partial: boolean): PlanRunResult => ({
    resultsVersion: PLAN_RESULTS_VERSION,
    stage: "plan",
    label,
    startedAt: prior?.startedAt ?? new Date(startedMs).toISOString(),
    finishedAt: new Date().toISOString(),
    rubricVersion: PLAN_RUBRIC_VERSION,
    judgePromptVersion: PLAN_JUDGE_PROMPT_VERSION,
    runs: runCount,
    provider: rehearse ? "rehearsal (fake provider)" : "openai (ChatGPT sign-in)",
    model,
    checkout,
    rulesVersions,
    requests: prior ? { plan: prior.requests.plan + requests.plan, repairs: prior.requests.repairs + requests.repairs, judges: prior.requests.judges + requests.judges, judgeRepairs: prior.requests.judgeRepairs + requests.judgeRepairs, total: prior.requests.total + requests.total } : { ...requests },
    wallSeconds: (prior?.wallSeconds ?? 0) + Math.round((Date.now() - startedMs) / 1000),
    launches,
    windowChecksDuring: (prior?.windowChecksDuring ?? 0) + windowChecksDuring,
    valid: invalidReason === null,
    invalidReason,
    ...(partial ? { partial: true } : {}),
    ...(prior ? { fromRun: prior.label } : {}),
    ...(payloadSweep ? { payloadSweep } : {}),
    cases: caseResults,
  });
  const save = (partial: boolean) => {
    mkdirSync(runDir, { recursive: true });
    writeFileSync(path.join(runDir, "results.json"), JSON.stringify(buildRun(partial), null, 2));
  };

  const app = await launch(profile, home);
  try {
    const provider = rehearse ? "anthropic" : "openai";
    if (rehearse) {
      await installPlanRehearsal(app.app);
      const saved = (await aba(app.page, (api, key) => api.saveClaudeKey(key as string), PLAN_REHEARSAL_CLAUDE_KEY)) as { outcome: string };
      if (saved.outcome !== "saved") fail("the rehearsal could not connect its fake provider.");
      model = (await aba(app.page, (api) => api.getAiPreferences())).models.anthropic;
    } else {
      const connections = await aba(app.page, (api) => api.getConnections());
      if (connections.chatgpt.state !== "connected") fail("ChatGPT is not connected in the eval profile (" + connections.chatgpt.state + "). Run pnpm eval --sign-in once.");
      const check = await aba(app.page, (api) => api.checkChatGpt());
      if (check.outcome !== "working") fail("the ChatGPT sign-in does not work just now (" + check.outcome + ").");
      model = (await aba(app.page, (api) => api.getAiPreferences())).models.openai;
    }
    // Every request from here on is counted where it leaves the app, and none goes past the cap.
    await installSendCounter(app.app, maxRequests);
    // The payload sweep (T9, PR 4): in a rehearsal, every body the fakes get is read for the case's client sheet.
    let swept: LoadedCase | null = null;
    const sweepCase = async () => {
      if (!payloadSweep || !swept) return;
      await installRequestCapture(app.app);
      const bodies = await takeCapturedRequests(app.app);
      const sheet = fixtureSheet(swept.folder);
      payloadSweep.requests += bodies.length;
      if (sheet) payloadSweep.leaks.push(...sweepBodies(ROOT, sheet, bodies));
    };
    if (payloadSweep) await installRequestCapture(app.app);
    for (const loaded of cases) {
      await sweepCase();
      swept = loaded;
      const key = loaded.key.plan as PlanKey;
      const fixtureFile = path.join(loaded.folder, key.map);
      const fixture = readMapFixture(ROOT, fixtureFile).label;
      const before = prior?.cases.find((c) => c.caseId === loaded.key.caseId) ?? null;
      const side: PlanCaseResult = { caseId: loaded.key.caseId, keyVersion: loaded.key.keyVersion, fixture, fixtureProblems: [], runs: [], medians: {} };
      caseResults.push(side);
      console.log("\n" + loaded.key.caseId);
      for (let r = 1; r <= runCount; r++) {
        const earlier = before?.runs.find((run) => run.run === r) ?? null;
        let run: PlanRun;
        let caseId: string;
        let keep = Boolean(earlier?.plan && !earlier.proposal.error);
        if (keep) {
          const made = madeAtOf(earlier!, prior!, fixtureFile);
          const stale = staleReasons(made, model, fixture, loaded);
          if (stale.length > 0) {
            if (!args["repropose-stale"]) fail("run " + r + " of " + loaded.key.caseId + " in " + prior!.label + " is not what this checkout would propose (" + stale.join("; ") + "). Propose it again with --repropose-stale, or rescore it with --offline.");
            console.log("  run " + r + ": proposed again (" + stale.join("; ") + ")");
            keep = false;
          }
        }
        if (keep) {
          // Resumed: the proposal is kept; its case is back in the home folder.
          run = { ...earlier!, madeAt: madeAtOf(earlier!, prior!, fixtureFile), judges: { ...earlier!.judges } };
          caseId = earlier!.caseId;
          const listed = await aba(app.page, (api) => api.listCases());
          if (!listed.cases.some((c) => c.id === caseId)) fail("the resumed case of " + loaded.key.caseId + " run " + r + " is not in the home folder.");
          const opened = (await aba(app.page, (api, id) => api.openCase(id as string), caseId)) as { outcome: string };
          if (opened.outcome !== "opened") fail("could not open the resumed case (" + opened.outcome + ").");
          // Carried into this run's folder too, so this run can be resumed in turn.
          const saved = path.join(priorDir!, "cases", loaded.key.caseId, "run-" + r);
          if (existsSync(saved)) cpSync(saved, path.join(runDir, "cases", loaded.key.caseId, "run-" + r), { recursive: true });
          console.log("  run " + r + ": proposal kept from " + prior!.label);
        } else {
          await readSends(app.app);
          if (budgetLeft() < PROPOSAL_MAX) fail("stopped before run " + r + " of " + loaded.key.caseId + ": a proposal could take " + PROPOSAL_MAX + " requests and " + budgetLeft() + " are left under --max-requests " + maxRequests + ". The run is saved; resume with --from-run.");
          console.log("  run " + r + ": making the case and its approved map ...");
          const made = await makeCase(app.page, app.app, loaded, loaded.key.child.fullName + " (plan evaluation " + label.slice(5, 24) + ", run " + r + ")");
          caseId = made.caseId;
          const sentBefore = await readSends(app.app);
          process.stdout.write("  run " + r + ": proposing the plan ... ");
          let outcome = await runInApp(app.page, { caseId, provider, action: "draft", from: "all", timeoutMs: PROPOSAL_TIMEOUT_MS });
          let error = outcome.events.find((event) => event.type === "error") as { code: string; message: string } | undefined;
          if (error && STOPPING.test(error.code)) fail("stopped: " + error.message);
          await readSends(app.app);
          // A failure on the provider's side once the blocks are saved: "Proponer los programas", once, after a pause, if a whole proposal still fits.
          if (error && TRANSIENT.test(error.code + " " + error.message) && budgetLeft() >= PROPOSAL_MAX) {
            const saved = outcome.events.some((event) => event.type === "plan-saved" && (event as { step?: string }).step === "plan-interventions");
            process.stdout.write("(" + error.code + "; once more in " + RETRY_PAUSE_MS / 1000 + " s) ");
            await pause(RETRY_PAUSE_MS);
            outcome = await runInApp(app.page, { caseId, provider, action: "draft", from: saved ? "programs" : "all", timeoutMs: PROPOSAL_TIMEOUT_MS });
            error = outcome.events.find((event) => event.type === "error") as { code: string; message: string } | undefined;
          }
          const sent = (await readSends(app.app)) - sentBefore;
          const { folder, data } = caseFolderOf(home, caseId);
          const records = requestRecords(data);
          const repaired = records.filter((record) => record.repaired).length;
          requests.plan += sent - repaired;
          requests.repairs += repaired;
          requests.total += sent;
          for (const record of data.caseMap?.extractions ?? []) Object.assign(rulesVersions, ((record as unknown as { generation?: { rulesVersions?: Record<string, string> } }).generation?.rulesVersions) ?? {});
          rulesVersions = { ...rulesVersions };
          const plan = planView(data);
          const map = planMapInputOf(caseMapView(data));
          const steps = outcome.events.filter((event) => event.type === "plan-saved" || event.type === "plan-review-saved").map((event) => ({ step: (event as { step?: string }).step ?? "plan-review", seconds: event.seconds }));
          run = {
            run: r,
            caseId,
            madeAt: { commit: checkout.commit + (checkout.dirty ? "+dirty" : ""), model, fixture, inputs: caseInputsHash(loaded) },
            proposal: { start: outcome.start, seconds: outcome.seconds, error: outcome.start !== "started" ? "not started: " + outcome.start : error ? error.code + ": " + error.message : null, steps, sent },
            requests: records,
            plan,
            map: map as unknown as PlanRun["map"],
            sourceIds: sourceIdsOf(data, made.titles),
            sentAs: await sentAsOf(home, caseId, fixtureSheet(loaded.folder)),
            findings: [],
            judges: {},
            scores: {},
          };
          console.log(outcome.start + ", " + outcome.seconds + " s, " + sent + " requests" + (run.proposal.error ? ", " + run.proposal.error : "") + "; " + plan.parts.programs.items.length + " programs");
          // The case folder, so a resumed run can judge it again.
          cpSync(folder, path.join(runDir, "cases", loaded.key.caseId, "run-" + r), { recursive: true });
        }
        if (r === 1 && run.map) side.fixtureProblems = fixtureProblems(run.map, key);
        if (run.plan && run.map) run.findings = planStageFindings({ plan: run.plan, map: run.map, key, sourceIds: run.sourceIds });
        side.runs = [...side.runs.filter((other) => other.run !== r), run];
        save(true);
        if (run.plan && !run.proposal.error) {
          for (const part of PLAN_JUDGE_PARTS) {
            const fingerprint = judgeFingerprint(judgeInputFor(key, part, "json-schema"), model);
            const kept = run.judges[part];
            if (kept?.answer && kept.fingerprint === fingerprint) continue;
            process.stdout.write("  run " + r + ": judge " + part + " ... ");
            const record = await judgePart(app.app, app.page, caseId, key, part, provider, model);
            run.judges[part] = record;
            console.log(record.error ? "FAILED (" + record.error + ")" : record.format + (record.repaired ? ", repaired" : "") + ", " + record.seconds + " s");
            save(true);
          }
        }
        run.scores = scorePlanRun(run);
        writeFileSync(path.join(runDir, "plan-" + loaded.key.caseId + "-run-" + r + ".json"), JSON.stringify(run.plan, null, 2));
        save(true);
      }
      side.runs.sort((a, b) => a.run - b.run);
      side.medians = planCaseMedians(side.runs);
    }
    await sweepCase();
  } finally {
    await app.close();
  }
  const code = finish(buildRun(false), runDir, cases);
  if (payloadSweep) {
    console.log(describeSweepRecord(payloadSweep));
    // A value of the client sheet in a request body fails the mock run.
    if (payloadSweep.leaks.length > 0 || payloadSweep.requests === 0) return 1;
  }
  return code;
}

let code = 1;
let options: { label: string; runDir: string };
try {
  options = readOptions();
} catch (error) {
  console.error("pnpm eval-plan: " + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
const profile = rehearse ? mkdtempSync(path.join(tmpdir(), "aba-eval-plan-profile-")) : EVAL_PROFILE;
mkdirSync(profile, { recursive: true, mode: 0o700 });
chmodSync(profile, 0o700);
if (!existsSync(path.join(profile, "settings.json"))) writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ version: 1, language: "en" }), { mode: 0o600 });
const home = mkdtempSync(path.join(tmpdir(), "aba-eval-plan-home-"));
chmodSync(home, 0o700);
try {
  code = await main(options.label, options.runDir, profile, home);
} catch (error) {
  console.error(error instanceof EvalFailure ? "pnpm eval-plan: " + error.message : error instanceof Error ? (error.stack ?? error.message) : error);
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (rehearse) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exitCode = code;
