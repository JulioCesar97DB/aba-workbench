import assert from "node:assert/strict";
import { test } from "node:test";
import type { GenerationUpdate, UpdateState } from "../src/shared/api.ts";
import { GenerationRegistry } from "../src/main/generations.ts";
import {
  isNewerStable,
  LATEST_RELEASE_API,
  parseLatestRelease,
  parseStableVersion,
  RELEASES_PAGE,
  resolveFakeUpdate,
  UpdateService,
  type LatestRelease,
  type UpdateBlocker,
  type UpdateServiceOptions,
  type WindowsUpdater,
} from "../src/main/updates.ts";

/* In-app updates (src/main/updates.ts), with a fake electron-updater and a fake GitHub. */

class FakeUpdater implements WindowsUpdater {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowPrerelease = true;
  allowDowngrade = true;
  readonly listeners = new Map<string, (value: never) => void>();
  readonly installs: Array<[boolean, boolean]> = [];
  readonly behave: { download?: string; fail?: Error; downloadFails?: Error };
  constructor(behave: { download?: string; fail?: Error; downloadFails?: Error } = {}) {
    this.behave = behave;
  }
  on(event: string, listener: (value: never) => void) {
    this.listeners.set(event, listener);
    return this;
  }
  async checkForUpdates() {
    if (this.behave.fail) {
      (this.listeners.get("error") as ((error: unknown) => void) | undefined)?.(this.behave.fail);
      throw this.behave.fail;
    }
    if (this.behave.downloadFails) {
      // As electron-updater: the check resolves with the background download's promise, which then rejects, and "error" is emitted.
      const failure = this.behave.downloadFails;
      const downloadPromise = new Promise<string[]>((_, reject) => setTimeout(() => {
        (this.listeners.get("error") as ((error: unknown) => void) | undefined)?.(failure);
        reject(failure);
      }, 5));
      return { downloadPromise };
    }
    if (this.behave.download) (this.listeners.get("update-downloaded") as (info: { version: string }) => void)({ version: this.behave.download });
    return null;
  }
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean) {
    this.installs.push([isSilent, isForceRunAfter]);
  }
}

function harness(overrides: Partial<Omit<UpdateServiceOptions, "blocker">> & { updater?: FakeUpdater; blocker?: UpdateBlocker | null } = {}) {
  const updater = overrides.updater ?? new FakeUpdater({ download: "1.1.0" });
  const states: UpdateState[] = [];
  const logs: string[] = [];
  const calls: string[] = [];
  let made = 0;
  const service = new UpdateService({
    platform: "win32",
    enabled: true,
    currentVersion: "1.0.0",
    windowsUpdater: () => {
      made++;
      return updater;
    },
    quit: () => calls.push("quit"),
    openExternal: async (url) => void calls.push(`open ${url}`),
    onChange: (state) => states.push(state),
    log: (message) => logs.push(message),
    ...overrides,
    blocker: async () => overrides.blocker ?? null,
  });
  return { service, updater, states, logs, calls, made: () => made };
}

test("updates: nothing is checked when disabled (development, tests, --no-update-check)", async () => {
  const { service, made, states } = harness({ enabled: false });
  await service.checkAtLaunch();
  assert.equal(made(), 0);
  assert.deepEqual(states, []);
  assert.deepEqual(service.state, { notice: { kind: "none" }, dismissed: false, restarting: false });
});

test("updates: Windows downloads in the background, stable releases only, installs on quit, never downgrades", async () => {
  const { service, updater, states } = harness();
  await service.checkAtLaunch();
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  assert.deepEqual(service.state, { notice: { kind: "ready", version: "1.1.0" }, dismissed: false, restarting: false });
  assert.deepEqual(states.at(-1), service.state);
  // Once per launch.
  await service.checkAtLaunch();
  assert.equal(states.length, 1);
});

test("updates: a pre-release, the same or an older version that was downloaded is never offered", async () => {
  for (const version of ["1.1.0-beta.1", "1.0.0", "0.9.9", "not a version"]) {
    const { service, states } = harness({ updater: new FakeUpdater({ download: version }) });
    await service.checkAtLaunch();
    assert.equal(service.state.notice.kind, "none", version);
    assert.deepEqual(states, [], version);
  }
});

test("updates: a failed check (offline) shows nothing and logs one line with no address, path or message", async () => {
  const error = Object.assign(new Error("net::ERR_INTERNET_DISCONNECTED https://github.com/JulioCesar97DB/aba-workbench/releases.atom C:\\Users\\Ana"), { code: "ERR_INTERNET_DISCONNECTED" });
  const { service, states, logs } = harness({ updater: new FakeUpdater({ fail: error }) });
  await assert.doesNotReject(service.checkAtLaunch());
  assert.equal(service.state.notice.kind, "none");
  assert.deepEqual(states, []);
  // One line per failure: the "error" event's, not again for the rejection that follows it.
  assert.equal(logs.length, 1, logs.join("\n"));
  for (const line of logs) {
    assert.doesNotMatch(line, /https?:|github|Users|Ana/i, line);
    assert.match(line, /^Updates: /);
  }
  assert.ok(logs.some((line) => line.includes("ERR_INTERNET_DISCONNECTED")));
});

test("updates: \"Más tarde\" hides the notice and leaves the install to the app's close (no restart, no installer now)", async () => {
  const { service, updater, calls } = harness();
  await service.checkAtLaunch();
  service.dismiss();
  assert.equal(service.state.dismissed, true);
  assert.equal(service.state.notice.kind, "ready", "Settings still says it");
  // She closes the app later: electron-updater's own install on quit does it (autoInstallOnAppQuit), silently.
  service.willQuit();
  assert.deepEqual(updater.installs, []);
  assert.deepEqual(calls, []);
});

test("updates: \"Actualizar ahora\" never quits while an AI request runs or a change is unsaved, and says why", async () => {
  for (const blocker of ["ai-running", "not-saved", "still-saving"] as const) {
    const { service, updater, calls } = harness({ blocker });
    await service.checkAtLaunch();
    assert.deepEqual(await service.installNow(), { outcome: blocker });
    assert.deepEqual(calls, [], blocker);
    assert.equal(service.state.restarting, false);
    service.willQuit();
    assert.deepEqual(updater.installs, [], blocker);
  }
});

test("updates: \"Actualizar ahora\" quits through the close flow, then starts the installer silently with a restart", async () => {
  const { service, updater, calls } = harness();
  await service.checkAtLaunch();
  assert.deepEqual(await service.installNow(), { outcome: "restarting" });
  assert.deepEqual(calls, ["quit"]);
  assert.equal(service.state.restarting, true);
  // Not before the app really quits.
  assert.deepEqual(updater.installs, []);
  service.willQuit();
  assert.deepEqual(updater.installs, [[true, true]]);
  // A second will-quit does not start it again.
  service.willQuit();
  assert.equal(updater.installs.length, 1);
});

test("updates: she chose \"Volver\" in the close flow: no restart, and the notice comes back", async () => {
  const { service, updater } = harness();
  await service.checkAtLaunch();
  await service.installNow();
  service.quitCancelled();
  assert.equal(service.state.restarting, false);
  service.willQuit();
  assert.deepEqual(updater.installs, []);
  // She can try again.
  assert.deepEqual(await service.installNow(), { outcome: "restarting" });
});

test("updates: \"Actualizar ahora\" with nothing downloaded does nothing", async () => {
  const { service, calls } = harness({ updater: new FakeUpdater() });
  await service.checkAtLaunch();
  assert.deepEqual(await service.installNow(), { outcome: "not-ready" });
  assert.deepEqual(calls, []);
});

function mac(release: LatestRelease | null | Error, currentVersion = "1.0.0") {
  return harness({
    platform: "darwin",
    currentVersion,
    windowsUpdater: () => assert.fail("the Mac never installs"),
    latestRelease: async () => {
      if (release instanceof Error) throw release;
      return release;
    },
  });
}
const stable = (tag: string, extra: Partial<LatestRelease> = {}): LatestRelease => ({ tag, url: `${RELEASES_PAGE}tag/${tag}`, draft: false, prerelease: false, ...extra });

test("updates: the Mac shows a newer stable release, opens its page, and never installs", async () => {
  const { service, calls } = mac(stable("v1.2.0"));
  await service.checkAtLaunch();
  assert.deepEqual(service.state.notice, { kind: "available", version: "1.2.0" });
  // The interface never gets the address.
  assert.doesNotMatch(JSON.stringify(service.state), /https?:/);
  assert.equal(await service.openReleasePage(), true);
  assert.deepEqual(calls, [`open ${RELEASES_PAGE}tag/v1.2.0`]);
  assert.deepEqual(await service.installNow(), { outcome: "not-ready" });
});

test("updates: the Mac ignores a pre-release, a draft, the same or an older version, and a page outside the repository", async () => {
  for (const release of [
    stable("v1.2.0", { prerelease: true }),
    stable("v1.2.0", { draft: true }),
    stable("v1.2.0-beta.1"),
    stable("v1.0.0"),
    stable("v0.9.0"),
    stable("v1.2.0", { url: "https://example.com/tag/v1.2.0" }),
    null,
  ]) {
    const { service, calls } = mac(release);
    await service.checkAtLaunch();
    assert.equal(service.state.notice.kind, "none", JSON.stringify(release));
    assert.equal(await service.openReleasePage(), false);
    assert.deepEqual(calls, []);
  }
  const { service, states } = mac(new Error("offline"));
  await assert.doesNotReject(service.checkAtLaunch());
  assert.deepEqual(states, []);
});

test("updates: Linux checks nothing", async () => {
  const { service, made } = harness({ platform: "linux" });
  await service.checkAtLaunch();
  assert.equal(made(), 0);
  assert.equal(service.state.notice.kind, "none");
});

test("updates: versions, GitHub's answer, and the window tests' fake update (development only)", () => {
  assert.deepEqual(parseStableVersion("v1.2.3"), [1, 2, 3]);
  assert.equal(parseStableVersion("1.2.3-beta.1"), null);
  assert.equal(isNewerStable("v0.10.0", "0.9.9"), true);
  assert.equal(isNewerStable("v1.0.0", "1.0.0-beta.2"), false);
  assert.equal(isNewerStable("v1.0.1", "1.0.0-beta.2"), true);
  assert.equal(LATEST_RELEASE_API, "https://api.github.com/repos/JulioCesar97DB/aba-workbench/releases/latest");
  assert.deepEqual(parseLatestRelease({ tag_name: "v1.2.0", html_url: `${RELEASES_PAGE}tag/v1.2.0`, draft: false, prerelease: false, assets: [] }), stable("v1.2.0"));
  assert.throws(() => parseLatestRelease({ tag_name: 1 }));
  assert.equal(resolveFakeUpdate({ isPackaged: true, value: "ready:9.9.9" }), null);
  assert.equal(resolveFakeUpdate({ isPackaged: false, value: "" }), null);
  assert.equal(resolveFakeUpdate({ isPackaged: false, value: "ready:9.9.9-beta" }), null);
  assert.equal(resolveFakeUpdate({ isPackaged: false, value: "available:9.9.9" })?.kind, "available");
});

test("updates: a background download that fails is never an unhandled rejection (its message holds the address and her cache path), and is logged once", async () => {
  const failure = Object.assign(new Error("Cannot download https://github.com/JulioCesar97DB/aba-workbench/releases/download/v1.1.0/x.exe to C:\\Users\\Ana\\AppData\\Local\\aba-workbench-updater"), { code: "ERR_UPDATER_ZIP_FILE_NOT_FOUND" });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { service, logs } = harness({ updater: new FakeUpdater({ downloadFails: failure }) });
    await service.checkAtLaunch();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(unhandled, []);
    assert.equal(service.state.notice.kind, "none");
    assert.deepEqual(logs, ["Updates: the update could not be checked or downloaded (ERR_UPDATER_ZIP_FILE_NOT_FOUND)."]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("updates: while the app restarts to install, a new AI request ends at once and sends nothing; after \"Volver\" requests run again", async () => {
  const registry = new GenerationRegistry();
  const { service } = harness({ onChange: (state) => registry.refuseNew(state.restarting) });
  await service.checkAtLaunch();
  const run = async (id: string) => {
    const updates: GenerationUpdate[] = [];
    let ran = false;
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    const result = registry.start(
      1,
      id,
      async function* () {
        ran = true;
        yield { type: "delta", text: "x" } as never;
      },
      (update) => {
        updates.push(update);
        if (update.event.type === "finished") finished();
      },
    );
    await done;
    return { result, ran, events: updates.map((update) => update.event) };
  };
  assert.deepEqual(await service.installNow(), { outcome: "restarting" });
  const refused = await run("0b1c6a3e-5f2d-4a8b-9c7e-1d2f3a4b5c6d");
  assert.equal(refused.ran, false, "nothing sent to the AI");
  assert.deepEqual(refused.events, [
    { type: "error", code: "app_updating", message: "ABA Workbench is closing to install an update.", status: null },
    { type: "finished", cancelled: false },
  ]);
  service.quitCancelled();
  const allowed = await run("1c2d7b4f-6e3a-4b9c-8d1f-2e3a4b5c6d7e");
  assert.equal(allowed.ran, true);
});
