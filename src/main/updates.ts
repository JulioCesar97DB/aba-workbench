import { z } from "zod";
import type { InstallUpdateResult, UpdateState } from "../shared/api.ts";

/*
 * In-app updates (task 7 of the stable 1.0; owner's decisions, 2026-12-03). Nothing here
 * imports Electron, so the logic is unit-tested with a fake updater (tests/updates.test.ts);
 * src/main/index.ts wires it to electron-updater, the window and the close flow.
 *
 * - Windows: electron-updater, from the repository's GitHub Releases (only a stable release:
 *   GitHub's "latest", never a pre-release or a draft). At launch, in the packaged app only,
 *   it checks and downloads in the background; electron-updater checks the download's SHA-512
 *   against latest.yml. Once it is ready, the interface says so with "Actualizar ahora" and
 *   "Más tarde". "Más tarde" leaves it to electron-updater's install on quit
 *   (autoInstallOnAppQuit, silent, no restart), after the app's own close flow. "Actualizar
 *   ahora" never quits while an AI request runs or a change is unsaved (blocker(), which
 *   reuses the close guard's flush and the case work's idle): it says why and the BCBA tries
 *   again. Otherwise it quits through the same close flow and, once the app is really
 *   quitting (will-quit), starts the installer silently with a restart.
 * - Mac: no install (Squirrel.Mac needs an Apple Developer ID signature). It asks GitHub for
 *   the latest stable release and, when it is newer, shows a notice whose link opens the
 *   release page in the BCBA's browser.
 *
 * A check that fails (offline, GitHub down, no update feed yet) is logged in one line, with
 * no address, path or response, and never shown to the BCBA.
 */

/** The part of electron-updater's NsisUpdater the app uses. */
export interface WindowsUpdater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  on(event: "update-downloaded", listener: (info: { version: string }) => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  /** Starts the installer (silent; with --force-run when isForceRunAfter) and quits. */
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
}

/** GitHub's latest stable release, as the Mac check reads it. */
export interface LatestRelease {
  tag: string;
  url: string;
  draft: boolean;
  prerelease: boolean;
}

/** Why "Actualizar ahora" waits: an AI request is running, a change could not be saved, or saving has not finished. */
export type UpdateBlocker = "ai-running" | "not-saved" | "still-saving";

/** Where releases are published (electron-builder.yml's publish, the release workflow). */
export const UPDATE_REPOSITORY = { owner: "JulioCesar97DB", repo: "aba-workbench" } as const;

/** The only pages the Mac notice may open: this repository's releases. */
export const RELEASES_PAGE = `https://github.com/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.repo}/releases/`;

/** GitHub's latest release: the newest that is neither a pre-release nor a draft. */
export const LATEST_RELEASE_API = `https://api.github.com/repos/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.repo}/releases/latest`;

const LatestReleaseSchema = z.object({
  tag_name: z.string().max(100),
  html_url: z.string().max(500),
  draft: z.boolean(),
  prerelease: z.boolean(),
});

/** GitHub's answer for the latest release, read strictly: only what the check needs. Throws on anything else. */
export function parseLatestRelease(json: unknown): LatestRelease {
  const release = LatestReleaseSchema.parse(json);
  return { tag: release.tag_name, url: release.html_url, draft: release.draft, prerelease: release.prerelease };
}

/**
 * A fake update for the window tests, in a development build only (--fake-update=ready:1.2.3
 * shows the Windows notice, available:1.2.3 the Mac one); null in a packaged app or without it.
 */
export function resolveFakeUpdate(options: { isPackaged: boolean; value: string }): {
  kind: "ready" | "available";
  updater: () => WindowsUpdater;
  latestRelease: () => Promise<LatestRelease | null>;
} | null {
  if (options.isPackaged) return null;
  const match = /^(ready|available):(\d{1,6}\.\d{1,6}\.\d{1,6})$/.exec(options.value);
  if (!match) return null;
  const kind = match[1] as "ready" | "available";
  const version = match[2];
  return {
    kind,
    updater: () => {
      const listeners = new Map<string, (value: never) => void>();
      return {
        autoDownload: false,
        autoInstallOnAppQuit: false,
        allowPrerelease: true,
        allowDowngrade: true,
        on(event: string, listener: (value: never) => void) {
          listeners.set(event, listener);
          return this;
        },
        async checkForUpdates() {
          (listeners.get("update-downloaded") as ((info: { version: string }) => void) | undefined)?.({ version });
          return null;
        },
        // Nothing to install: the app just quits.
        quitAndInstall() {},
      };
    },
    latestRelease: async () => ({ tag: `v${version}`, url: `${RELEASES_PAGE}tag/v${version}`, draft: false, prerelease: false }),
  };
}

export interface UpdateServiceOptions {
  platform: NodeJS.Platform;
  /** False in development, in tests (unless one opts in) and with --no-update-check: nothing is checked. */
  enabled: boolean;
  currentVersion: string;
  /** Windows: makes the updater (electron-updater's NsisUpdater), only when a check runs. */
  windowsUpdater?: () => WindowsUpdater;
  /** Mac: GitHub's latest stable release, or null when there is none. */
  latestRelease?: () => Promise<LatestRelease | null>;
  /** What stops a restart now (src/main/index.ts: the AI requests, then the close guard's flush and the case work's idle). */
  blocker: () => Promise<UpdateBlocker | null>;
  /** Quits through the app's close flow (app.quit()). */
  quit: () => void;
  openExternal: (url: string) => Promise<void>;
  onChange: (state: UpdateState) => void;
  log?: (message: string) => void;
}

/** A plain stable version, X.Y.Z (a "v" before it allowed); null for anything else, a pre-release included. */
export function parseStableVersion(text: string): [number, number, number] | null {
  const match = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `candidate` is a stable version newer than `current`. */
export function isNewerStable(candidate: string, current: string): boolean {
  const next = parseStableVersion(candidate);
  // The running version may itself carry a suffix (0.4.0-beta.1): compare its X.Y.Z.
  const now = parseStableVersion(current.split("-")[0] ?? "");
  if (!next || !now) return false;
  for (let i = 0; i < 3; i++) if (next[i] !== now[i]) return next[i] > now[i];
  return false;
}

/** A short, fixed description of a failure for the log: never its message, which can hold an address or a path. */
function failureKind(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : error instanceof Error ? error.name.replace(/[^A-Za-z]/g, "").slice(0, 40) || "Error" : "unknown";
}

export class UpdateService {
  readonly #options: UpdateServiceOptions;
  #state: UpdateState = { notice: { kind: "none" }, dismissed: false, restarting: false };
  #updater: WindowsUpdater | null = null;
  /** "Actualizar ahora" passed its checks and asked the app to quit: install with a restart when it really quits. */
  #restartRequested = false;
  #checked = false;
  /** The "error" listener has logged this check's failure, so the rejection that follows is not logged again. */
  #failureLogged = false;
  /** Mac: the newer release's page (kept here; the interface never gets an address). */
  #releaseUrl: string | null = null;

  constructor(options: UpdateServiceOptions) {
    this.#options = options;
  }

  get state(): UpdateState {
    return this.#state;
  }

  #set(next: Partial<UpdateState>): void {
    this.#state = { ...this.#state, ...next };
    this.#options.onChange(this.#state);
  }

  #log(message: string): void {
    this.#options.log?.(`Updates: ${message}`);
  }

  /** The launch check: once, only when enabled, on Windows and the Mac. Never throws. */
  async checkAtLaunch(): Promise<void> {
    if (!this.#options.enabled || this.#checked) return;
    this.#checked = true;
    try {
      if (this.#options.platform === "win32" && this.#options.windowsUpdater) await this.#checkWindows(this.#options.windowsUpdater);
      else if (this.#options.platform === "darwin" && this.#options.latestRelease) await this.#checkMac(this.#options.latestRelease);
    } catch (error) {
      if (!this.#failureLogged) this.#log(`the check failed (${failureKind(error)}).`);
    }
  }

  async #checkWindows(make: () => WindowsUpdater): Promise<void> {
    const updater = make();
    this.#updater = updater;
    // Downloaded in the background; installed silently when the BCBA closes the app, unless the BCBA restarts now.
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    // Only stable releases, and never an older version.
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on("update-downloaded", (info) => {
      const version = typeof info?.version === "string" ? info.version : "";
      // electron-updater offers what GitHub marks latest; a pre-release that slipped through is still not offered.
      if (!isNewerStable(version, this.#options.currentVersion)) {
        this.#log("a downloaded version that is not a newer stable release was ignored.");
        return;
      }
      this.#log("an update is ready.");
      this.#set({ notice: { kind: "ready", version }, dismissed: false });
    });
    // electron-updater reports a failed download here as well as rejecting: one quiet line.
    updater.on("error", (error) => {
      this.#failureLogged = true;
      this.#log(`the update could not be checked or downloaded (${failureKind(error)}).`);
    });
    const result = (await updater.checkForUpdates()) as { downloadPromise?: Promise<unknown> | null } | null | undefined;
    // The background download: a failure is logged once by the "error" listener above. Its
    // rejection is handled here so it never reaches the process as an unhandled rejection,
    // whose message holds the download's address and the BCBA's cache folder's path.
    void result?.downloadPromise?.catch(() => undefined);
  }

  async #checkMac(latest: () => Promise<LatestRelease | null>): Promise<void> {
    const release = await latest();
    if (!release || release.draft || release.prerelease) return;
    if (!isNewerStable(release.tag, this.#options.currentVersion)) return;
    if (!release.url.startsWith(RELEASES_PAGE)) {
      this.#log("the release's page is not on this repository's releases; ignored.");
      return;
    }
    const version = release.tag.replace(/^v/, "");
    this.#log("a newer version is available.");
    this.#releaseUrl = release.url;
    this.#set({ notice: { kind: "available", version }, dismissed: false });
  }

  /** "Más tarde": the notice goes away for this run (Settings still says it). On Windows it installs when the BCBA closes the app. */
  dismiss(): void {
    if (this.#state.notice.kind === "none" || this.#state.dismissed) return;
    this.#set({ dismissed: true });
  }

  /** Mac: opens the newer release's page in the BCBA's browser. */
  async openReleasePage(): Promise<boolean> {
    const url = this.#releaseUrl;
    if (this.#state.notice.kind !== "available" || !url?.startsWith(RELEASES_PAGE)) return false;
    await this.#options.openExternal(url);
    return true;
  }

  /**
   * "Actualizar ahora" (Windows): never while an AI request runs or a change is unsaved; the BCBA
   * is told why and tries again. Otherwise the app quits through its close flow; the
   * installer starts once it is really quitting (willQuit).
   */
  async installNow(): Promise<InstallUpdateResult> {
    if (this.#state.notice.kind !== "ready" || !this.#updater) return { outcome: "not-ready" };
    if (this.#state.restarting) return { outcome: "restarting" };
    const blocker = await this.#options.blocker();
    if (blocker) return { outcome: blocker };
    this.#restartRequested = true;
    this.#set({ restarting: true });
    this.#options.quit();
    return { outcome: "restarting" };
  }

  /** The close flow kept the app open (the BCBA chose "Volver"): no restart; it still installs when the BCBA closes it later. */
  quitCancelled(): void {
    if (!this.#restartRequested && !this.#state.restarting) return;
    this.#restartRequested = false;
    this.#set({ restarting: false });
  }

  /** The app is really quitting (will-quit): start the installer with a restart if the BCBA asked for one. */
  willQuit(): void {
    if (!this.#restartRequested || !this.#updater) return;
    this.#restartRequested = false;
    try {
      // Silent, and the app starts again once the new version is in place (--force-run).
      this.#updater.quitAndInstall(true, true);
    } catch (error) {
      // electron-updater's own install on quit is still there to try.
      this.#log(`the installer could not be started (${failureKind(error)}).`);
    }
  }
}
