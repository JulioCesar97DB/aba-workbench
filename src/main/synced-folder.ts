import path from "node:path";
import type { SyncService } from "../shared/api.ts";
import { diskLookup, isSameOrInside, realPathOf, type FolderLookup } from "./cases-folder.ts";

/*
 * Whether the cases folder is inside a folder that a cloud service syncs (owner's decision 8
 * of the T9 plan). De-identification protects what is sent to the AI, not what sits on the
 * disk: the case files (sources, PDFs, the client sheet) hold real client data, and a synced
 * folder copies them to the cloud account. The app only warns, never refuses such a folder.
 * Nothing here imports Electron, so it is unit-tested.
 *
 * What counts as synced:
 * - Windows: the folders named by the OneDrive, OneDriveCommercial and OneDriveConsumer
 *   environment variables; and, in the home folder, OneDrive ("OneDrive", "OneDrive - <org>"),
 *   Google Drive ("Google Drive", "My Drive"), Dropbox ("Dropbox", "Dropbox (<team>)") and
 *   iCloud Drive ("iCloudDrive"); and Google Drive's own drive letter ("G:\My Drive",
 *   "G:\Shared drives", and their Spanish names "Mi unidad" and "Unidades compartidas").
 * - macOS: every provider in ~/Library/CloudStorage (OneDrive, Google Drive, Dropbox, Box and
 *   any other), iCloud Drive's ~/Library/Mobile Documents, the older clients' folders in the
 *   home folder (OneDrive, Google Drive, Dropbox) and the older Google Drive's /Volumes/GoogleDrive.
 * - Linux: nothing.
 *
 * Not detected: macOS's "Desktop & Documents Folders" in iCloud and OneDrive's folder backup
 * of Desktop and Documents on Windows when the environment does not name it, since the path
 * of a folder there does not change.
 */

export interface SyncContext {
  platform: NodeJS.Platform;
  /** The home folder (src/main/paths.ts, resolveHomeFolder). */
  home: string;
  /** The process's environment: only Windows' OneDrive variables are read. */
  env: Readonly<Record<string, string | undefined>>;
}

/** Windows' OneDrive variables: the work or school account, the personal one, and the one OneDrive set last. */
export const ONEDRIVE_VARIABLES = ["OneDriveCommercial", "OneDriveConsumer", "OneDrive"] as const;

/** A folder directly in the home folder, by its name. */
const HOME_FOLDERS: { name: RegExp; service: SyncService; platforms: NodeJS.Platform[] }[] = [
  { name: /^OneDrive( - .+)?$/i, service: "OneDrive", platforms: ["win32", "darwin"] },
  { name: /^(Google Drive|My Drive)$/i, service: "Google Drive", platforms: ["win32", "darwin"] },
  { name: /^Dropbox( \(.+\))?$/i, service: "Dropbox", platforms: ["win32", "darwin"] },
  { name: /^iCloudDrive$/i, service: "iCloud Drive", platforms: ["win32"] },
  // Box Drive on Windows; on macOS it is a provider in ~/Library/CloudStorage.
  { name: /^Box$/i, service: "Box", platforms: ["win32"] },
];

/**
 * Google Drive for desktop's drive on Windows (G: by default): its folders at the drive's
 * root. Deliberately broad: any drive's root counts (a "D:\My Drive" Google Drive does not
 * manage reads as synced too), since a false warning costs little and the letter varies.
 */
const GOOGLE_DRIVE_ROOT_FOLDERS = /^(My Drive|Shared drives|Mi unidad|Unidades compartidas)$/i;

/** A provider folder in ~/Library/CloudStorage, by the start of its name ("OneDrive-Personal", "GoogleDrive-ana@example.com"). */
const CLOUD_STORAGE_PROVIDERS: { prefix: RegExp; service: SyncService }[] = [
  { prefix: /^OneDrive/i, service: "OneDrive" },
  { prefix: /^GoogleDrive/i, service: "Google Drive" },
  { prefix: /^Dropbox/i, service: "Dropbox" },
  { prefix: /^Box/i, service: "Box" },
];

function windowsVariable(env: SyncContext["env"], name: string): string | undefined {
  // Windows' variables have no case: process.env answers any spelling, a plain object does not.
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/** The names of `folder` below `parent` ("A/B" in "parent/A/B"), or null when it is not inside it. */
function namesBelow(folder: string, parent: string, platform: NodeJS.Platform, p: path.PlatformPath): string[] | null {
  if (!isSameOrInside(folder, parent, platform, p)) return null;
  // Inside, as isSameOrInside found it: without case, as these systems compare names.
  const relative = p.relative(p.resolve(parent).toLowerCase(), p.resolve(folder).toLowerCase());
  return relative === "" ? [] : relative.split(/[\\/]+/);
}

/**
 * The service that syncs `folder`, read from its path alone, or null. The comparison
 * follows the system: without case on Windows and macOS. `p` is only there so tests can
 * check Windows paths on any machine.
 */
export function syncServiceOf(folder: string, context: SyncContext, p: path.PlatformPath = context.platform === "win32" ? path.win32 : path.posix): SyncService | null {
  const { platform, home, env } = context;
  if (platform !== "win32" && platform !== "darwin") return null;
  if (!p.isAbsolute(folder)) return null;

  if (platform === "win32") {
    for (const name of ONEDRIVE_VARIABLES) {
      const value = windowsVariable(env, name)?.trim();
      if (value && p.isAbsolute(value) && isSameOrInside(folder, value, platform, p)) return "OneDrive";
    }
    // "G:\My Drive\Cases": the first name after a drive letter's root.
    const root = p.parse(p.resolve(folder)).root;
    if (/^[a-z]:[\\/]$/i.test(root)) {
      const first = p.resolve(folder).slice(root.length).split(/[\\/]+/)[0];
      if (first && GOOGLE_DRIVE_ROOT_FOLDERS.test(first)) return "Google Drive";
    }
  }

  if (platform === "darwin") {
    const inCloudStorage = namesBelow(folder, p.join(home, "Library", "CloudStorage"), platform, p);
    if (inCloudStorage && inCloudStorage.length > 0) {
      return CLOUD_STORAGE_PROVIDERS.find(({ prefix }) => prefix.test(inCloudStorage[0]))?.service ?? "other";
    }
    if (namesBelow(folder, p.join(home, "Library", "Mobile Documents"), platform, p)) return "iCloud Drive";
    const volume = namesBelow(folder, "/Volumes", platform, p);
    if (volume && volume.length > 0 && /^GoogleDrive(-\d+)?$/i.test(volume[0])) return "Google Drive";
  }

  const inHome = home && p.isAbsolute(home) ? namesBelow(folder, home, platform, p) : null;
  if (inHome && inHome.length > 0) {
    const found = HOME_FOLDERS.find(({ name, platforms }) => platforms.includes(platform) && name.test(inHome[0]));
    if (found) return found.service;
  }
  return null;
}

/**
 * syncServiceOf on the folder as written, then on the real paths of the folder and the home
 * folder (a link or a junction to a synced folder, a home folder reached through a link).
 * A path that cannot be resolved is read as written.
 */
export async function syncServiceOnDisk(folder: string, context: SyncContext, lookup: FolderLookup = diskLookup): Promise<SyncService | null> {
  const written = syncServiceOf(folder, context);
  if (written) return written;
  if (context.platform !== "win32" && context.platform !== "darwin") return null;
  const [realFolder, realHome] = await Promise.all([realPathOf(folder, lookup), realPathOf(context.home, lookup)]).catch(() => [folder, context.home]);
  return syncServiceOf(realFolder, { ...context, home: realHome });
}

/** An error's code (EACCES, ENOSPC...) for the log, never its message. */
export function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? "error";
}

/** What the Home notice needs from the main process (src/main/ipc.ts gives the real ones). */
export interface SyncNoticeSources {
  folderInfo: () => Promise<{ folder: string; syncedWith: SyncService | null }>;
  /** The folder the notice was last shown on Home for, from the settings. */
  shownFor: () => Promise<string | undefined>;
  markShown: (folder: string) => Promise<unknown>;
}

/**
 * The notice Home shows once (owner's decision 8): the service, when the cases folder is
 * synced and the notice was not shown for this folder yet; it is then remembered as shown.
 * Choosing another folder forgets it (SettingsStore.setCasesFolder), so a synced folder
 * picked later shows it again. A failure to remember it still shows it, and is logged.
 */
export async function takeHomeSyncNotice(sources: SyncNoticeSources, log: (message: string) => void = (message) => console.warn(message)): Promise<SyncService | null> {
  const [{ folder, syncedWith }, shownFor] = await Promise.all([sources.folderInfo(), sources.shownFor()]);
  if (!syncedWith || shownFor === folder) return null;
  try {
    await sources.markShown(folder);
  } catch (error) {
    // The code only: the message can hold the account's folder path.
    log(`That the synced-folder notice was shown could not be saved (${errorCode(error)}); it may show again.`);
  }
  return syncedWith;
}
