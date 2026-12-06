/*
 * pnpm plan-verify: the plan's first real check (the Plan step, PR 2; D30), through the real
 * app, hidden, on invented cases. It starts the built app with --hidden (no window shown, no
 * Dock icon, never the focus; checked at launch, every few seconds and at the end, as pnpm
 * eval does) and, through window.aba as the BCBA would:
 *
 * 1. creates invented case B with its sources, and gives it the approved case map of the
 *    paused PR 0 (fixtures/cases/case-b-sofia/approved-map.json): the map's draft is answered
 *    inside the app by a fake (eval/map-fixture.ts) on a key only it accepts, then each part
 *    is approved. No request leaves the computer for the map;
 * 2. "Proponer el plan con la IA": the three plan requests and the review;
 * 3. one "Cambio" on a management entry the AI proposed;
 * 4. a second invented case with a planted plan (fixtures/plans/planted-review.json: a clash,
 *    a function with no replacement, a never-list procedure described), typed in by hand as
 *    the BCBA's, then "Revisar el plan otra vez".
 *
 * Requests on the real route: 6 (interventions, programs, glossary, review; the Cambio; the
 * planted review), at most 9 with one repair on each of the first three (coordinator's
 * answer of 2026-11-28). It writes what happened to eval-results/plan-verify-<time>/.
 *
 *   pnpm build && pnpm plan-verify              the real check on the ChatGPT sign-in of the eval profile
 *   pnpm build && pnpm plan-verify --rehearse   the same with fakes only: nothing leaves the computer
 */
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { AbaApi, GenerationUpdateEvent } from "../src/shared/api.ts";
import type { PlanFocus } from "../src/shared/plan.ts";
import { outgoingSourceTitle } from "../src/main/outgoing.ts";
import { caseMapView, planView } from "../src/main/case-map.ts";
import { planChecks, reviewFindings } from "../src/shared/plan-checks.ts";
import { planMapInputOf } from "../src/shared/plan.ts";
import { approveMapFromFixture, caseTexts, installMapFixtureProvider, MAP_FIXTURE_CLAUDE_KEY, readMapFixture } from "../eval/map-fixture.ts";
import { installPlanRehearsal, PLAN_REHEARSAL_CLAUDE_KEY } from "../eval/plan-rehearsal.ts";
import { fixtureSheet, saveFixtureSheet } from "../eval/client-sheet.ts";
import { sentAsOf } from "../eval/sent-as.ts";
import { describeSentAs } from "../eval/sent-as-record.ts";
import { describeSweepRecord, installRequestCapture, sweepBodies, takeCapturedRequests } from "../eval/payload-sweep.ts";
import type { CaseData } from "../src/main/case-file.ts";

const { values: args } = parseArgs({ options: { rehearse: { type: "boolean", default: false }, "skip-planted": { type: "boolean", default: false } } });
const root = process.cwd();
const WINDOW_CHECK_MS = 5_000;
/** The proposal was estimated at 15 to 25 minutes; a generous ceiling, then Stop. */
const RUN_TIMEOUT_MS = 60 * 60 * 1000;
const CASE = "case-b-sofia";

function fail(message: string): never {
  console.error("plan-verify: " + message);
  process.exit(1);
}

let stoppedBecause: string | null = null;

async function windowState(app: ElectronApplication) {
  return app.evaluate(({ app: electronApp, BrowserWindow }) => ({
    visibleWindows: BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    focusedWindows: BrowserWindow.getAllWindows().filter((window) => window.isFocused()).length,
    dockVisible: electronApp.dock ? electronApp.dock.isVisible() : null,
    dialogs: [...((globalThis as unknown as { evalDialogs?: string[] }).evalDialogs ?? [])],
  }));
}
const showsSomething = (state: Awaited<ReturnType<typeof windowState>>) => state.visibleWindows > 0 || state.focusedWindows > 0 || state.dockVisible === true || state.dialogs.length > 0;

async function stubDialogs(app: ElectronApplication) {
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

function isoDate(date: string | undefined): string | undefined {
  const match = date ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date) : null;
  return match ? match[3] + "-" + match[1] + "-" + match[2] : undefined;
}

function aba<T>(page: Page, call: (api: AbaApi, input: unknown) => Promise<T>, input?: unknown): Promise<T> {
  return page.evaluate("(" + call.toString() + ")(globalThis.aba, " + JSON.stringify(input ?? null) + ")") as Promise<T>;
}

/** Runs one AI action through window.aba and waits for its "finished", recording every event but the text with its second. */
async function run(page: Page, input: { caseId: string; provider: string; action: "draft" | "change" | "review"; focus?: PlanFocus }) {
  return (await page.evaluate(
    async ({ caseId, provider, action, focus, timeoutMs }) => {
      const api = (globalThis as unknown as { aba: AbaApi }).aba;
      const generationId = crypto.randomUUID();
      const started = performance.now();
      const events: unknown[] = [];
      const done = new Promise<void>((resolve) => {
        const stop = api.onGenerationUpdate((update) => {
          if (update.generationId !== generationId) return;
          if (update.event.type !== "text") events.push({ ...update.event, ...("result" in update.event ? { result: undefined } : {}), seconds: Math.round((performance.now() - started) / 1000) });
          if (update.event.type === "finished") {
            stop();
            resolve();
          }
        });
        setTimeout(() => void api.cancelGeneration(generationId), timeoutMs);
      });
      const chosen = provider as "openai" | "anthropic";
      const start =
        action === "draft" ? await api.startPlanDraft(caseId, generationId, chosen, "all") : action === "change" ? await api.startPlanFocus(caseId, generationId, chosen, focus!) : await api.startPlanReview(caseId, generationId, chosen);
      if (start.outcome === "started") await done;
      return { start: start.outcome, events, seconds: Math.round((performance.now() - started) / 1000) };
    },
    { ...input, timeoutMs: RUN_TIMEOUT_MS },
  )) as { start: string; events: Array<GenerationUpdateEvent & { seconds: number }>; seconds: number };
}

try {
  readdirSync(path.join(root, "out", "main"));
} catch {
  fail("build the app first: pnpm build");
}

const caseFolder = path.join(root, "fixtures", "cases", CASE);
const caseJson = JSON.parse(readFileSync(path.join(caseFolder, "case.json"), "utf8")) as { label: string; sources: Array<{ id: string; title: string; file: string }> };
const keyJson = JSON.parse(readFileSync(path.join(caseFolder, "key.json"), "utf8")) as { sources: Array<{ id: string; type: string; date?: string }>; extraSources: Array<{ id: string; type: string; title: string; date?: string; file: string }>; inputs?: { notes?: string } };
const sources = [
  ...caseJson.sources.map((source) => {
    const load = keyJson.sources.find((entry) => entry.id === source.id)!;
    return { id: source.id, type: load.type, title: source.title, date: isoDate(load.date), file: source.file };
  }),
  ...keyJson.extraSources.map((source) => ({ id: source.id, type: source.type, title: source.title, date: isoDate(source.date), file: source.file })),
];
const fixture = readMapFixture(root, path.join(caseFolder, "approved-map.json"));
const plantedFile = path.join(root, "fixtures", "plans", "planted-review.json");

const profile = args.rehearse ? mkdtempSync(path.join(tmpdir(), "aba-plan-verify-profile-")) : path.join(homedir(), ".aba-workbench-eval", "profile");
const home = mkdtempSync(path.join(tmpdir(), "aba-plan-verify-home-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => name !== "ELECTRON_RENDERER_URL" && value !== undefined)) as Record<string, string>;
const app = await electron.launch({ args: [root, "--user-data-dir=" + profile, "--home-folder=" + home, "--hidden", "--send-unreviewed"], cwd: root, env });
const watch = setInterval(() => {
  void windowState(app)
    .then((state) => {
      if (!showsSomething(state)) return;
      stoppedBecause = "the app showed a window, its Dock icon, took the focus or asked for a dialog";
      console.error("STOPPED: " + stoppedBecause + ".");
      app.process().kill("SIGKILL");
    })
    .catch(() => undefined);
}, WINDOW_CHECK_MS);
const cleanUp = async () => {
  clearInterval(watch);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.close())).catch(() => undefined);
  await app.close().catch(() => undefined);
  rmSync(home, { recursive: true, force: true });
  if (args.rehearse) rmSync(profile, { recursive: true, force: true });
};
await stubDialogs(app);
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.setIgnoreMouseEvents(true)));
const page = await app.firstWindow();
await page.waitForFunction(() => typeof (globalThis as unknown as { aba?: unknown }).aba === "object");
const atLaunch = await windowState(app);
console.log("Started the app hidden: " + atLaunch.visibleWindows + " visible windows, " + atLaunch.focusedWindows + " focused.");
if (showsSomething(atLaunch)) {
  app.process().kill("SIGKILL");
  fail("the app showed something at launch; stopped at once.");
}

const provider = args.rehearse ? "anthropic" : "openai";
if (!args.rehearse) {
  const connections = await aba(page, (api) => api.getConnections());
  if (connections.chatgpt.state !== "connected") {
    await cleanUp();
    fail("ChatGPT is not connected in the eval profile (" + connections.chatgpt.state + "). Sign in once with pnpm eval --sign-in.");
  }
}

// 1. Case B, its sources, its notes; the map from the fixture, approved part by part.
const created = await aba(page, (api, label) => api.createCase({ label: label as string, clientAge: null }), "Plan verify, " + CASE + " (invented)");
if ((created as { outcome: string }).outcome !== "created") fail("could not create the case.");
const caseId = (created as unknown as { case: { id: string } }).case.id;
// The BCBA's client sheet, as the BCBA fills in the form (T9, PR 4): every request of the case is de-identified with it.
const sheet = fixtureSheet(caseFolder);
if (sheet) await saveFixtureSheet(page, caseId, sheet);
for (const source of sources) {
  if (source.file.endsWith(".pdf")) {
    const added = (await aba(page, (api, input) => {
      const { caseId: id, name, data } = input as { caseId: string; name: string; data: number[] };
      return api.addDroppedPdf(id, { name, data: new Uint8Array(data) });
    }, { caseId, name: source.file, data: [...readFileSync(path.join(caseFolder, source.file))] })) as { outcome: string; added?: string[] };
    if (added.outcome !== "done" || added.added?.length !== 1) fail("could not add " + source.file + ".");
    await aba(page, (api, input) => {
      const { caseId: id, sourceId, change } = input as { caseId: string; sourceId: string; change: never };
      return api.changeSource(id, sourceId, change);
    }, { caseId, sourceId: added.added[0], change: { type: source.type, title: source.title, ...(source.date ? { date: source.date } : {}) } });
  } else {
    const added = await aba(page, (api, input) => {
      const { caseId: id, source: s } = input as { caseId: string; source: never };
      return api.addTextSource(id, s);
    }, { caseId, source: { type: source.type, title: source.title, ...(source.date ? { date: source.date } : {}), text: readFileSync(path.join(caseFolder, source.file), "utf8") } });
    if ((added as { outcome: string }).outcome !== "saved") fail("could not add " + source.file + ".");
  }
}
if (keyJson.inputs?.notes) await aba(page, (api, input) => api.saveSessionNotes((input as { caseId: string }).caseId, (input as { notes: string }).notes), { caseId, notes: keyJson.inputs.notes });
const titles = Object.fromEntries(sources.map((source) => [source.id, outgoingSourceTitle({ type: source.type, title: source.title, ...(source.date ? { date: source.date } : {}) })]));
// The case's own texts (each PDF read first), for the fixture to answer in placeholder form as a model would (T9, PR 4).
await aba(page, (api, id) => api.readPdfTexts(id as string), caseId);
await installMapFixtureProvider(app, fixture, titles, MAP_FIXTURE_CLAUDE_KEY, caseTexts(home, caseId));
// The payload sweep (T9, PR 4): every body the fakes get is read for the case's client sheet (outermost, so none is missed).
if (args.rehearse) await installRequestCapture(app);
console.log("Giving the case its approved map from the fixture (answered inside the app)…");
const approved = await approveMapFromFixture(page, caseId, true).catch(async (error: Error) => {
  // What the checks left, so the fixture can be fixed (invented data only).
  const left = (() => {
    try {
      const folder = readdirSync(path.join(home, "ABA Workbench")).find((name) => name.startsWith("Plan verify"));
      const data = JSON.parse(readFileSync(path.join(home, "ABA Workbench", folder!, "aba-case.json"), "utf8")) as CaseData;
      return (data.caseMap?.extractions ?? []).flatMap((record) => (record as { problems?: string[] }).problems ?? []);
    } catch {
      return [];
    }
  })();
  await cleanUp();
  fail("the map fixture: " + error.message + (left.length ? "\n- " + left.slice(0, 10).join("\n- ") : ""));
});
if (args.rehearse) {
  await installPlanRehearsal(app);
  await installRequestCapture(app);
  const saved = (await aba(page, (api, key) => api.saveClaudeKey(key as string), PLAN_REHEARSAL_CLAUDE_KEY)) as { outcome: string };
  if (saved.outcome !== "saved") fail("the rehearsal could not connect its fake provider.");
}

const readCase = (label: string): CaseData => {
  const folder = readdirSync(path.join(home, "ABA Workbench")).find((name) => name.startsWith(label));
  if (!folder) fail("the case folder " + label + " is not there.");
  return JSON.parse(readFileSync(path.join(home, "ABA Workbench", folder, "aba-case.json"), "utf8")) as CaseData;
};

// 2. The proposal.
console.log("Proposing the plan with " + (args.rehearse ? "the rehearsal's fake" : "ChatGPT (eval profile)") + "…");
const proposal = await run(page, { caseId, provider, action: "draft" });
console.log("  " + proposal.start + ", " + proposal.seconds + " s");

// 3. One "Cambio" on a management entry the AI proposed (a Maladaptive one).
let afterProposal = readCase("Plan verify");
const entry = planView(afterProposal).parts.interventions.items.find((item) => item.kind === "maladaptive" && item.by === "ai");
const change = entry
  ? await run(page, { caseId, provider, action: "change", focus: { part: "interventions", itemId: entry.id, view: null, fields: [], action: "correct", correction: "Make it shorter, and name the replacement request it prompts.", acceptedConfirmed: false } })
  : null;
if (change) console.log("  Correct on " + entry!.id + ": " + change.start + ", " + change.seconds + " s");
// Case B's requests end here: the planted case below has a sheet of its own (none).
const sweep = args.rehearse && sheet ? { requests: 0, leaks: [] as ReturnType<typeof sweepBodies> } : null;
if (sweep && sheet) {
  const bodies = await takeCapturedRequests(app);
  sweep.requests = bodies.length;
  sweep.leaks = sweepBodies(root, sheet, bodies);
}

// 4. The planted plan, typed in by hand, then the review on its own.
let plantedResult: Record<string, unknown> | null = null;
if (!args["skip-planted"]) {
  const planted = JSON.parse(readFileSync(plantedFile, "utf8")) as {
    behaviors: Array<{ name: string; definition: string; offset: string; primary: string[]; secondary: string[]; risks: string[] }>;
    plan: {
      strategies: Array<{ ref: string; name: string; kind: string; functions: string[]; parameters: Array<{ label: string; role: string; value: string; unit: string }> }>;
      interventions: Array<{ function: string; kind: string; behaviors: string[]; text: string; strategies: string[]; safetyFirst: boolean }>;
      programs: Array<{ kind: string; title: string; function: string; outcome: string; area: string; definition: string; procedure: string[]; measure: string }>;
      glossary: Array<{ strategy: string; definition: string; implementation: string }>;
    };
  };
  const made = (await aba(page, (api, label) => api.createCase({ label: label as string, clientAge: null }), "Planted plan (invented)")) as unknown as { case: { id: string } };
  const plantedId = made.case.id;
  const value = (text: string) => ({ value: text, check: null });
  const add = async (part: string, input: Record<string, unknown>) => {
    const result = (await aba(page, (api, payload) => {
      const { id, part: p, text } = payload as { id: string; part: never; text: string };
      return api.addMapItem(id, p, "items", text, null);
    }, { id: plantedId, part, text: JSON.stringify(input) })) as { outcome: string; itemId?: string; version?: number };
    if (result.outcome !== "saved") fail("could not add a planted " + part + " item (" + result.outcome + ").");
    return result;
  };
  const behaviorIds = new Map<string, string>();
  let last: { version?: number } = {};
  for (const behavior of planted.behaviors) {
    last = await add("behaviors", { name: value(behavior.name), definition: value(behavior.definition), offset: value(behavior.offset), function: { primary: behavior.primary, secondary: behavior.secondary, evidence: [], reasoning: null, check: null }, risks: behavior.risks.map(value) });
    behaviorIds.set(behavior.name, (last as { itemId: string }).itemId);
  }
  await aba(page, (api, payload) => {
    const { id, version } = payload as { id: string; version: number };
    return api.approveMapPart(id, "behaviors", version);
  }, { id: plantedId, version: last.version });
  const strategyIds = new Map<string, string>();
  for (const strategy of planted.plan.strategies) {
    const added = await add("strategies", { name: value(strategy.name), kind: strategy.kind, functions: strategy.functions, parameters: strategy.parameters.map((parameter) => ({ ...parameter, value: value(parameter.value) })), tracesTo: [] });
    strategyIds.set(strategy.ref, (added as { itemId: string }).itemId);
  }
  for (const item of planted.plan.interventions) await add("interventions", { function: item.function, kind: item.kind, behaviorIds: item.behaviors.map((name) => behaviorIds.get(name)!), groupId: null, text: value(item.text), strategyIds: item.strategies.map((ref) => strategyIds.get(ref)!), safetyFirst: item.safetyFirst });
  for (const program of planted.plan.programs) await add("programs", { kind: program.kind, title: value(program.title), function: program.function, outcome: program.outcome, area: program.area, definition: value(program.definition), procedure: program.procedure.map(value), measure: program.measure });
  for (const entry of planted.plan.glossary) await add("glossary", { strategyId: strategyIds.get(entry.strategy)!, definition: value(entry.definition), implementation: value(entry.implementation) });
  console.log("Reviewing the planted plan…");
  const review = await run(page, { caseId: plantedId, provider, action: "review" });
  console.log("  " + review.start + ", " + review.seconds + " s");
  const data = readCase("Planted plan");
  const map = planMapInputOf(caseMapView(data));
  const plan = planView(data);
  const nameOf = (id: string) => {
    for (const part of ["strategies", "interventions", "programs", "glossary"] as const) {
      const item = (plan.parts[part].items as unknown as Array<Record<string, unknown>>).find((candidate) => candidate.id === id);
      if (item) return String(((item.name ?? item.title ?? item.text) as { value?: string } | null)?.value ?? id).slice(0, 80);
    }
    return id;
  };
  plantedResult = {
    seconds: review.seconds,
    events: review.events.filter((event) => event.type !== "plan-review"),
    code: planChecks({ plan, map }).map((finding) => ({ kind: finding.kind, view: finding.view })),
    ai: plan.review ? { status: plan.review.status, failure: plan.review.failure, findings: plan.review.findings.map((finding) => ({ ...finding, names: ("itemIds" in finding ? finding.itemIds : "itemId" in finding && finding.itemId ? [finding.itemId] : []).map(nameOf) })) } : null,
    aiAsShown: reviewFindings({ plan, map }).map((finding) => finding.kind === "ai-review" && { review: finding.review, view: finding.view, behavior: finding.behaviorName }),
    record: (data.caseMap?.extractions ?? []).filter((record) => record.kind === "plan-review").map((record) => ({ format: record.format, seconds: record.seconds, generation: record.generation })),
  };
}

const atEnd = await windowState(app).catch(() => null);
afterProposal = readCase("Plan verify");
// How the case went (T9, PR 6), read before the home folder goes.
const sentAs = await sentAsOf(home, caseId, sheet);
await cleanUp();

const plan = planView(afterProposal);
const map = planMapInputOf(caseMapView(afterProposal));
const records = (afterProposal.caseMap?.extractions ?? []).filter((record) => String(record.kind).startsWith("plan"));
const stepTimes = (events: Array<GenerationUpdateEvent & { seconds: number }>) => events.filter((event) => event.type === "plan-saved" || event.type === "plan-review-saved").map((event) => ({ type: event.type, step: (event as { step?: string }).step ?? "review", seconds: event.seconds }));
const summary = {
  case: CASE,
  rehearse: args.rehearse,
  map: { label: fixture.label, approved: approved?.approved, checksCleared: approved?.cleared },
  proposal: {
    started: proposal.start,
    seconds: proposal.seconds,
    steps: stepTimes(proposal.events),
    errors: proposal.events.filter((event) => event.type === "error"),
    previews: proposal.events.filter((event) => event.type === "plan-preview").length,
    firstPreviewSeconds: proposal.events.find((event) => event.type === "plan-preview")?.seconds ?? null,
  },
  change: change ? { item: entry?.id, started: change.start, seconds: change.seconds, errors: change.events.filter((event) => event.type === "error") } : null,
  requests: records.map((record) => ({
    kind: record.kind,
    format: record.format,
    repaired: record.repaired,
    repairUsed: record.repairUsed,
    repairScope: record.repairScope,
    repairCauses: record.repairCauses,
    repairValues: record.repairValues,
    seconds: record.seconds,
    problemsBeforeRepair: record.problemsBeforeRepair,
    problems: record.problems,
    shortfall: record.shortfall,
    servedModel: (record.generation as Record<string, unknown>).servedModel,
    usage: (record.generation as Record<string, unknown>).usage,
  })),
  plan: Object.fromEntries((["strategies", "interventions", "programs", "glossary", "caregiverGoals"] as const).map((part) => [part, plan.parts[part].items.length])),
  checks: planChecks({ plan, map }).map((finding) => ({ kind: finding.kind, view: finding.view })),
  review: plan.review,
  planted: plantedResult,
  windows: { launch: atLaunch, end: atEnd, stopped: stoppedBecause },
  // How the case went (T9, PR 6): its PDFs as text, and the screen before each send (eval/sent-as.ts).
  sentAs,
  deidentified: records.map((record) => (record.generation as { deidentified?: boolean }).deidentified ?? null),
  ...(sweep ? { payloadSweep: sweep } : {}),
};
const outDir = path.join(root, "eval-results", "plan-verify-" + new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
writeFileSync(path.join(outDir, "plan.json"), JSON.stringify(plan, null, 2));
console.log(JSON.stringify({ ...summary, review: summary.review ? { status: summary.review.status, findings: summary.review.findings.length } : null }, null, 2));
console.log("Written to " + path.relative(root, outDir) + ".");
console.log(describeSentAs(summary.sentAs));
if (sweep) console.log(describeSweepRecord(sweep));
process.exit(stoppedBecause || (sweep && (sweep.leaks.length > 0 || sweep.requests === 0)) ? 1 : 0);
