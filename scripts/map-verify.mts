/*
 * pnpm map-verify: one "Draft the map" through the real app, hidden, on an invented case
 * (step 1, pull request 2; the owner's decision D33). It starts the built app with
 * --hidden (no window shown, no Dock icon, never the focus; checked at launch, every few
 * seconds and at the end, as pnpm eval does), creates the case through window.aba as the BCBA
 * would, and asks for the draft. It writes what happened to eval-results/map-verify-<time>/:
 * the format the route took, the repairs, the problems the checks left, the tokens, and the
 * map itself (invented data only).
 *
 *   pnpm build && pnpm map-verify                 a real draft on the ChatGPT sign-in of the eval profile
 *   pnpm build && pnpm map-verify --rehearse      the same with a fake provider: nothing leaves the computer
 *   --case case-b-sofia                           the invented case (default; behaviors.md is left out: raw behaviors only)
 *   --planted file.json                           no draft: the behaviors in the file typed in by hand, then
 *                                                 "Review the definitions again" (T3) on them
 *
 * Requests on the real route (item 153, PR 2): 8 on case B, one per part of the map (the client,
 * caregivers, settings, deficits, strengths, facts, the behaviors with their risks), up to three
 * at a time, then the review of the definitions (T3); each part may add one repair, and one plain-
 * JSON resend if the route refuses the schema. With --planted: 1 (2 if asked again as plain JSON).
 *
 * The summary also gives the review's findings and the code's checks before QA on the
 * behaviors saved (src/shared/definition-checks.ts).
 */
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { AbaApi, GenerationUpdateEvent } from "../src/shared/api.ts";
import { MAP_UNITS } from "../src/shared/case-map.ts";
import { definitionWarnings, type CheckedBehavior } from "../src/shared/definition-checks.ts";
import { installRehearsalProvider, REHEARSAL_CLAUDE_KEY } from "../eval/rehearsal.ts";
import { fixtureSheet, saveFixtureSheet } from "../eval/client-sheet.ts";
import { sentAsOf } from "../eval/sent-as.ts";
import { describeSentAs } from "../eval/sent-as-record.ts";
import { describeSweepRecord, installRequestCapture, sweepBodies, takeCapturedRequests } from "../eval/payload-sweep.ts";

const { values: args } = parseArgs({ options: { case: { type: "string", default: "case-b-sofia" }, rehearse: { type: "boolean", default: false }, planted: { type: "string" } } });
const root = process.cwd();
const WINDOW_CHECK_MS = 5_000;
/** The real route took about 15 minutes for the facts request alone (with its repair) on 2026-11-23. */
const DRAFT_TIMEOUT_MS = 60 * 60 * 1000;

function fail(message: string): never {
  console.error(`map-verify: ${message}`);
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

/** A key's date ("07/30/2026") as the app's date field stores it ("2026-07-30"). */
function isoDate(date: string | undefined): string | undefined {
  const match = date ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date) : null;
  return match ? `${match[3]}-${match[1]}-${match[2]}` : undefined;
}

function aba<T>(page: Page, call: (api: AbaApi, input: unknown) => Promise<T>, input?: unknown): Promise<T> {
  return page.evaluate(`(${call.toString()})(globalThis.aba, ${JSON.stringify(input ?? null)})`) as Promise<T>;
}

const caseFolder = path.join(root, "fixtures", "cases", args.case!);
const caseJson = JSON.parse(readFileSync(path.join(caseFolder, "case.json"), "utf8")) as { sources: Array<{ id: string; title: string; file: string }> };
const keyJson = JSON.parse(readFileSync(path.join(caseFolder, "key.json"), "utf8")) as { sources: Array<{ id: string; type: string; date?: string }>; inputs?: { notes?: string } };
try {
  readdirSync(path.join(root, "out", "main"));
} catch {
  fail("build the app first: pnpm build");
}

const profile = args.rehearse ? mkdtempSync(path.join(tmpdir(), "aba-map-verify-profile-")) : path.join(homedir(), ".aba-workbench-eval", "profile");
const home = mkdtempSync(path.join(tmpdir(), "aba-map-verify-home-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => name !== "ELECTRON_RENDERER_URL" && value !== undefined)) as Record<string, string>;
const app = await electron.launch({ args: [root, `--user-data-dir=${profile}`, `--home-folder=${home}`, "--hidden", "--send-unreviewed"], cwd: root, env });
const cleanUp = async () => {
  clearInterval(watch);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.close())).catch(() => undefined);
  await app.close().catch(() => undefined);
  rmSync(home, { recursive: true, force: true });
  if (args.rehearse) rmSync(profile, { recursive: true, force: true });
};
// On macOS the app may never become the active app nor show a Dock icon, as check:pdf-reader does (review of item 153 PR 2, S7):
// the real run of 2026-12-04 was stopped by this guard with no cause found in the app.
await app.evaluate(({ app: electronApp }) => {
  if (process.platform === "darwin") electronApp.setActivationPolicy("prohibited");
});
await stubDialogs(app);
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.setIgnoreMouseEvents(true)));
const page = await app.firstWindow();
await page.waitForFunction(() => typeof (globalThis as unknown as { aba?: unknown }).aba === "object");
const atLaunch = await windowState(app);
console.log(`Started the app hidden: ${atLaunch.visibleWindows} visible windows, Dock ${atLaunch.dockVisible === null ? "n/a" : atLaunch.dockVisible ? "VISIBLE" : "hidden"}, ${atLaunch.focusedWindows} focused.`);
if (showsSomething(atLaunch)) {
  app.process().kill("SIGKILL");
  fail("the app showed something at launch; stopped at once.");
}
const watch = setInterval(() => {
  void windowState(app)
    .then((state) => {
      if (!showsSomething(state)) return;
      // Which condition fired, with its counts, so a stop says what it saw (S7).
      const fired = [
        state.visibleWindows > 0 ? `${state.visibleWindows} visible window(s)` : null,
        state.focusedWindows > 0 ? `${state.focusedWindows} focused window(s)` : null,
        state.dockVisible === true ? "the Dock icon visible" : null,
        state.dialogs.length > 0 ? `dialog(s): ${state.dialogs.join(" | ").slice(0, 300)}` : null,
      ].filter((entry): entry is string => entry !== null);
      stoppedBecause = `the app showed something: ${fired.join("; ")}`;
      console.error(`STOPPED: ${stoppedBecause}.`);
      app.process().kill("SIGKILL");
    })
    .catch(() => undefined);
}, WINDOW_CHECK_MS);

let provider: "openai" | "anthropic" = "openai";
if (args.rehearse) {
  await installRehearsalProvider(app);
  // The payload sweep (T9, PR 4): every body the fake provider gets is read for the case's client sheet.
  await installRequestCapture(app);
  const saved = await aba(page, (api, key) => api.saveClaudeKey(key as string), REHEARSAL_CLAUDE_KEY);
  if ((saved as { outcome: string }).outcome !== "saved") fail("the rehearsal could not connect its fake provider.");
  provider = "anthropic";
} else {
  const connections = await aba(page, (api) => api.getConnections());
  if (connections.chatgpt.state !== "connected") {
    await cleanUp();
    fail(`ChatGPT is not connected in the eval profile (${connections.chatgpt.state}). Sign in once with pnpm eval --sign-in.`);
  }
}

// The invented case, as the BCBA would make it; behaviors.md (ready-made definitions) is left out: raw behaviors only.
const created = await aba(page, (api, label) => api.createCase({ label: label as string, clientAge: null }), `Map verify, ${args.case} (invented)`);
if ((created as { outcome: string }).outcome !== "created") fail(`could not create the case (${JSON.stringify(created)}).`);
const caseId = (created as unknown as { case: { id: string } }).case.id;
// The BCBA's client sheet, as the BCBA fills in the form (T9, PR 4): every request is de-identified with it.
const sheet = fixtureSheet(caseFolder);
if (sheet) await saveFixtureSheet(page, caseId, sheet);
// --planted: the behaviors of the file, typed in by hand as the BCBA's, and no sources: only the review runs.
const planted = args.planted ? (JSON.parse(readFileSync(path.resolve(args.planted), "utf8")) as { behaviors: Array<Record<string, string | string[]>> }).behaviors : null;
for (const behavior of planted ?? []) {
  const value = (text: unknown) => ({ value: typeof text === "string" ? text : "", check: null });
  const list = (texts: unknown) => (Array.isArray(texts) ? texts : []).map(value);
  const input = { name: value(behavior.name), definition: value(behavior.definition), onset: value(behavior.onset), offset: value(behavior.offset), topographies: list(behavior.topographies), examples: list(behavior.examples), nonExamples: list(behavior.nonExamples) };
  const added = await aba(page, (api, item) => {
    const { caseId: id, text } = item as { caseId: string; text: string };
    return api.addMapItem(id, "behaviors", "items", text, null);
  }, { caseId, text: JSON.stringify(input) });
  if ((added as { outcome: string }).outcome !== "saved") fail(`could not add the planted behavior ${String(behavior.name)}.`);
}
for (const source of planted ? [] : caseJson.sources) {
  if (source.file === "behaviors.md") continue;
  const load = keyJson.sources.find((entry) => entry.id === source.id);
  if (!load) continue;
  if (source.file.endsWith(".pdf")) {
    const bytes = [...readFileSync(path.join(caseFolder, source.file))];
    const added = await aba(page, (api, input) => {
      const { caseId: id, name, data } = input as { caseId: string; name: string; data: number[] };
      return api.addDroppedPdf(id, { name, data: new Uint8Array(data) });
    }, { caseId, name: source.file, data: bytes });
    const done = added as { outcome: string; added?: string[] };
    if (done.outcome !== "done" || done.added?.length !== 1) fail(`could not add ${source.file}.`);
    await aba(page, (api, input) => {
      const { caseId: id, sourceId, change } = input as { caseId: string; sourceId: string; change: never };
      return api.changeSource(id, sourceId, change);
    }, { caseId, sourceId: done.added[0], change: { type: load.type, title: source.title, ...(isoDate(load.date) ? { date: isoDate(load.date) } : {}) } });
  } else {
    const added = await aba(page, (api, input) => {
      const { caseId: id, source: s } = input as { caseId: string; source: never };
      return api.addTextSource(id, s);
    }, { caseId, source: { type: load.type, title: source.title, ...(isoDate(load.date) ? { date: isoDate(load.date) } : {}), text: readFileSync(path.join(caseFolder, source.file), "utf8") } });
    if ((added as { outcome: string }).outcome !== "saved") fail(`could not add ${source.file}.`);
  }
}
if (keyJson.inputs?.notes) await aba(page, (api, input) => api.saveSessionNotes((input as { caseId: string }).caseId, (input as { notes: string }).notes), { caseId, notes: keyJson.inputs.notes });

console.log(`${planted ? "Reviewing the planted definitions" : "Drafting the map"} with ${provider === "openai" ? "ChatGPT (eval profile)" : "the rehearsal's fake provider"}…`);
const outcome = (await page.evaluate(
  async ({ caseId: id, provider: chosen, timeoutMs, reviewOnly }) => {
    const api = (globalThis as unknown as { aba: AbaApi }).aba;
    const generationId = crypto.randomUUID();
    const started = performance.now();
    const events: unknown[] = [];
    const done = new Promise<void>((resolve) => {
      const stop = api.onGenerationUpdate((update) => {
        if (update.generationId !== generationId) return;
        if (update.event.type !== "text") events.push({ ...update.event, seconds: Math.round((performance.now() - started) / 1000) });
        if (update.event.type === "finished") {
          stop();
          resolve();
        }
      });
      setTimeout(() => void api.cancelGeneration(generationId), timeoutMs);
    });
    const start = reviewOnly ? await api.startMapReview(id, generationId, chosen) : await api.startMapDraft(id, generationId, chosen);
    if (start.outcome === "started") await done;
    return { start, events, seconds: (performance.now() - started) / 1000 };
  },
  { caseId, provider, timeoutMs: DRAFT_TIMEOUT_MS, reviewOnly: planted !== null },
)) as { start: { outcome: string }; events: GenerationUpdateEvent[]; seconds: number };

const atEnd = await windowState(app).catch(() => null);
const sweep = args.rehearse && sheet ? (() => ({ requests: 0, leaks: [] as ReturnType<typeof sweepBodies> }))() : null;
if (sweep && sheet) {
  const bodies = await takeCapturedRequests(app);
  sweep.requests = bodies.length;
  sweep.leaks = sweepBodies(root, sheet, bodies);
}
const folders = readdirSync(path.join(home, "ABA Workbench"));
const data = JSON.parse(readFileSync(path.join(home, "ABA Workbench", folders[0], "aba-case.json"), "utf8"));
// How the case went (T9, PR 6), read before the home folder goes.
const sentAs = await sentAsOf(home, caseId, sheet);
await cleanUp();

const map = data.caseMap ?? null;
const counts = { found: 0, "not-found": 0, "not-checked": 0 } as Record<string, number>;
const walk = (value: unknown) => {
  if (Array.isArray(value)) return value.forEach(walk);
  if (typeof value !== "object" || value === null) return;
  const node = value as Record<string, unknown>;
  if (typeof node.checked === "string") counts[node.checked] = (counts[node.checked] ?? 0) + 1;
  Object.values(node).forEach(walk);
};
walk(map?.parts);
const summary = {
  case: args.case,
  rehearse: args.rehearse,
  started: outcome.start.outcome,
  seconds: Math.round(outcome.seconds),
  errors: outcome.events.filter((event) => event.type === "error"),
  saved: outcome.events.filter((event) => event.type === "map-saved").map((event) => event.type === "map-saved" && { step: event.step, written: event.written, problems: event.problems, seconds: (event as { seconds?: number }).seconds }),
  finished: outcome.events.find((event) => event.type === "finished") ?? null,
  failedParts: outcome.events.filter((event) => event.type === "map-unit-failed"),
  // The items shown as they arrived, checked and not saved yet: how many, and when the first of each part showed (item 153, PR 2).
  previews: MAP_UNITS.map((step) => {
    const shown = outcome.events.filter((event) => event.type === "map-preview" && event.step === step) as Array<{ seconds?: number }>;
    return { step, shown: shown.length, firstSeconds: shown[0]?.seconds ?? null };
  }),
  requests: (map?.extractions ?? []).map((record: Record<string, unknown>) => ({
    kind: record.kind,
    unit: record.unit,
    format: record.format,
    repaired: record.repaired,
    repairUsed: record.repairUsed,
    // Why the repair was needed and about how much, and how long each attempt took (case map speed).
    repairScope: record.repairScope,
    repairCauses: record.repairCauses,
    repairValues: record.repairValues,
    seconds: record.seconds,
    problemsBeforeRepair: record.problemsBeforeRepair,
    problems: record.problems,
    servedModel: (record.generation as Record<string, unknown>).servedModel,
    usage: (record.generation as Record<string, unknown>).usage,
  })),
  parts: map ? Object.fromEntries(Object.entries(map.parts as Record<string, { versions: Array<{ content: { items: unknown[]; groups?: unknown[] } }> }>).map(([part, stored]) => [part, { items: stored.versions.at(-1)?.content.items.length ?? 0, groups: stored.versions.at(-1)?.content.groups?.length ?? 0 }])) : null,
  quotes: counts,
  // The checks before QA (T3): the code's on the behaviors saved, and the newest review's, by behavior name.
  checksBeforeQa: (() => {
    const stored = map?.parts?.behaviors as { currentVersion?: number; versions: Array<{ number: number; content: { items: Array<CheckedBehavior & Record<string, unknown>> } }> } | undefined;
    const items = stored?.versions.find((version) => version.number === stored.currentVersion)?.content.items ?? [];
    const nameOf = (id: string) => ((items.find((item) => item.id === id)?.name as { value?: string } | null)?.value ?? id);
    const reviews = ((map?.extractions ?? []) as Array<Record<string, unknown>>).filter((record) => record.kind === "map-review");
    const review = reviews.at(-1)?.review as { status: string; failure: string | null; findings: Array<Record<string, unknown>> } | undefined;
    return {
      behaviors: items.map((item) => nameOf(item.id)),
      code: [...definitionWarnings(items)].map(([id, warnings]) => ({ behavior: nameOf(id), warnings })),
      review: review ? { status: review.status, failure: review.failure, findings: review.findings.map((finding) => ({ ...finding, names: finding.kind === "overlap" ? (finding.behaviorIds as string[]).map(nameOf) : [nameOf(finding.behaviorId as string)] })) } : null,
    };
  })(),
  windows: { launch: atLaunch, end: atEnd, stopped: stoppedBecause },
  // How the case went (T9, PR 6): its PDFs as text, and the screen before each send (eval/sent-as.ts).
  sentAs,
  deidentified: ((map?.extractions ?? []) as Array<{ generation?: { deidentified?: boolean } }>).map((record) => record.generation?.deidentified ?? null),
  ...(sweep ? { payloadSweep: sweep } : {}),
};
const outDir = path.join(root, "eval-results", `map-verify-${new Date().toISOString().replace(/[:.]/g, "-")}`);
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
writeFileSync(path.join(outDir, "case-map.json"), JSON.stringify(map, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Written to ${path.relative(root, outDir)}.`);
console.log(describeSentAs(summary.sentAs));
if (sweep) console.log(describeSweepRecord(sweep));
process.exit(stoppedBecause || (sweep && (sweep.leaks.length > 0 || sweep.requests === 0)) ? 1 : 0);
