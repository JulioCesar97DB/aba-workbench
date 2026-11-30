import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { SyncService } from "../src/shared/api.ts";
import { syncServiceOf, syncServiceOnDisk, takeHomeSyncNotice, type SyncContext } from "../src/main/synced-folder.ts";
import { visibleSyncNotice } from "../src/renderer/src/synced-notice.ts";

/* Every user name, organization and account below is invented. */

const WIN_HOME = "C:\\Users\\Ana María Pérez";
const MAC_HOME = "/Users/anamaria";
const windows = (env: SyncContext["env"] = {}): SyncContext => ({ platform: "win32", home: WIN_HOME, env });
const mac: SyncContext = { platform: "darwin", home: MAC_HOME, env: {} };

function check(context: SyncContext, cases: [folder: string, service: SyncService | null][]) {
  for (const [folder, service] of cases) assert.equal(syncServiceOf(folder, context), service, folder);
}

test("synced folder, Windows: the folders the OneDrive variables name, at any depth, in any case", () => {
  const business = "C:\\Users\\Ana María Pérez\\OneDrive - Contoso Therapy";
  const personal = "D:\\Sync\\Personal cloud";
  for (const name of ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"]) {
    check(windows({ [name]: personal }), [
      [personal, "OneDrive"],
      ["D:\\Sync\\Personal cloud\\Cases", "OneDrive"],
      ["d:\\sync\\PERSONAL CLOUD\\cases\\2026", "OneDrive"],
      ["D:/Sync/Personal cloud/Cases", "OneDrive"],
      // Not inside: a sibling whose name starts the same, and the folder above.
      ["D:\\Sync\\Personal cloud backup\\Cases", null],
      ["D:\\Sync", null],
    ]);
  }
  // Windows' variables have no case.
  check(windows({ ONEDRIVECOMMERCIAL: business }), [[`${business}\\Casos`, "OneDrive"]]);
  // An empty or relative value names nothing.
  check(windows({ OneDrive: "" }), [["C:\\Cases", null]]);
  check(windows({ OneDrive: "OneDrive" }), [["C:\\OneDrive\\Cases", null]]);
});

test("synced folder, Windows: OneDrive, Google Drive, Dropbox and iCloud Drive folders in the home folder", () => {
  check(windows(), [
    [`${WIN_HOME}\\OneDrive\\ABA Workbench`, "OneDrive"],
    [`${WIN_HOME}\\OneDrive - Contoso Therapy\\Documents\\Cases`, "OneDrive"],
    [`${WIN_HOME}\\onedrive`, "OneDrive"],
    [`${WIN_HOME}\\Google Drive\\Cases`, "Google Drive"],
    [`${WIN_HOME}\\My Drive\\Cases`, "Google Drive"],
    [`${WIN_HOME}\\Dropbox\\Cases`, "Dropbox"],
    [`${WIN_HOME}\\Dropbox (Contoso Therapy)\\Cases`, "Dropbox"],
    [`${WIN_HOME}\\iCloudDrive\\Cases`, "iCloud Drive"],
    [`${WIN_HOME}\\Box\\Cases`, "Box"],
    [`${WIN_HOME}\\Boxes\\Cases`, null],
    // Today's default, and folders that only look alike.
    [`${WIN_HOME}\\ABA Workbench`, null],
    [`${WIN_HOME}\\Documents\\OneDrive\\Cases`, null],
    [`${WIN_HOME}\\OneDriveNotes`, null],
    [`${WIN_HOME}\\Dropbox old`, null],
    ["C:\\Users\\Someone Else\\OneDrive\\Cases", null],
    // The home folder itself is not synced.
    [WIN_HOME, null],
  ]);
});

test("synced folder, Windows: Google Drive's own drive letter", () => {
  check(windows(), [
    ["G:\\My Drive\\Cases", "Google Drive"],
    ["G:\\My Drive", "Google Drive"],
    ["H:\\Shared drives\\Contoso Therapy\\Cases", "Google Drive"],
    ["G:\\Mi unidad\\Casos", "Google Drive"],
    ["G:\\Unidades compartidas\\Casos", "Google Drive"],
    ["g:/my drive/cases", "Google Drive"],
    ["G:\\Cases\\My Drive", null],
    ["E:\\Cases", null],
  ]);
});

test("synced folder, macOS: every provider in ~/Library/CloudStorage, named by the start of its folder", () => {
  const storage = `${MAC_HOME}/Library/CloudStorage`;
  check(mac, [
    [`${storage}/OneDrive-Personal/Cases`, "OneDrive"],
    [`${storage}/OneDrive-ContosoTherapy/Documents/Cases`, "OneDrive"],
    [`${storage}/GoogleDrive-ana@example.com/My Drive/Cases`, "Google Drive"],
    [`${storage}/Dropbox/Cases`, "Dropbox"],
    [`${storage}/Dropbox-ContosoTherapy/Cases`, "Dropbox"],
    [`${storage}/Box-Box/Cases`, "Box"],
    [`${storage}/SomeOtherCloud/Cases`, "other"],
    [`${MAC_HOME}/library/cloudstorage/onedrive-personal/Cases`, "OneDrive"],
    // CloudStorage itself holds only the providers' folders.
    [storage, null],
  ]);
});

test("synced folder, macOS: iCloud Drive's Mobile Documents, the older clients' folders, and nothing else", () => {
  check(mac, [
    [`${MAC_HOME}/Library/Mobile Documents/com~apple~CloudDocs/Cases`, "iCloud Drive"],
    [`${MAC_HOME}/Library/Mobile Documents`, "iCloud Drive"],
    [`${MAC_HOME}/OneDrive/Cases`, "OneDrive"],
    [`${MAC_HOME}/OneDrive - Contoso Therapy/Cases`, "OneDrive"],
    [`${MAC_HOME}/Google Drive/Cases`, "Google Drive"],
    [`${MAC_HOME}/Dropbox/Cases`, "Dropbox"],
    ["/Volumes/GoogleDrive/My Drive/Cases", "Google Drive"],
    // Today's default, and folders that are not synced.
    [`${MAC_HOME}/ABA Workbench`, null],
    [`${MAC_HOME}/Library/Application Support/Cases`, null],
    [`${MAC_HOME}/Documents/Cases`, null],
    ["/Volumes/External drive/Cases", null],
    // Windows' names are not macOS's.
    [`${MAC_HOME}/iCloudDrive/Cases`, null],
  ]);
  // The OneDrive variables are Windows': on macOS they are ignored.
  check({ ...mac, env: { OneDrive: `${MAC_HOME}/Sync` } }, [[`${MAC_HOME}/Sync/Cases`, null]]);
});

test("synced folder: on Linux, and for a path that is not absolute, nothing is synced", () => {
  check({ platform: "linux", home: "/home/ana", env: { OneDrive: "/home/ana/OneDrive" } }, [
    ["/home/ana/OneDrive/Cases", null],
    ["/home/ana/Dropbox/Cases", null],
  ]);
  check(mac, [["Library/CloudStorage/OneDrive-Personal", null]]);
  check(windows(), [["OneDrive\\Cases", null]]);
});

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

test("synced folder on disk: a link into a synced folder is followed, and a folder not made yet is read as written", { skip: process.platform !== "darwin" && "macOS paths on the disk" }, async () => {
  const home = mkdtempSync(path.join(tmpdir(), "aba-synced-home-"));
  folders.push(home);
  const synced = path.join(home, "Library", "CloudStorage", "OneDrive-Personal", "Cases");
  mkdirSync(synced, { recursive: true });
  symlinkSync(synced, path.join(home, "Shortcut to cases"));
  const context: SyncContext = { platform: "darwin", home, env: {} };
  assert.equal(await syncServiceOnDisk(path.join(home, "Shortcut to cases"), context), "OneDrive");
  assert.equal(await syncServiceOnDisk(path.join(home, "Shortcut to cases", "Not made yet"), context), "OneDrive");
  assert.equal(await syncServiceOnDisk(path.join(home, "ABA Workbench"), context), null);
});

test("synced folder on disk: links are resolved with the given lookup", { skip: process.platform === "win32" && "POSIX paths" }, async () => {
  const lookup = {
    realpath: async (folder: string) => {
      if (folder === "/Users/anamaria/Cases") return "/Users/anamaria/Library/CloudStorage/Dropbox/Cases";
      if (folder === "/Users/anamaria") return "/Users/anamaria";
      throw Object.assign(new Error("not found"), { code: "ENOENT" });
    },
    identity: async () => ({ dev: 0n, ino: 0n }),
  };
  assert.equal(await syncServiceOnDisk("/Users/anamaria/Cases", mac, lookup), "Dropbox");
  assert.equal(await syncServiceOnDisk("/Users/anamaria/Cases", { ...mac, platform: "linux" }, lookup), null);
});

test("Home's notice: shown once for a synced folder, again for another synced folder, never for one not synced", async () => {
  let current: { folder: string; syncedWith: SyncService | null } = { folder: "/Users/anamaria/ABA Workbench", syncedWith: null };
  let shownFor: string | undefined;
  const marks: string[] = [];
  const sources = {
    folderInfo: async () => current,
    shownFor: async () => shownFor,
    markShown: async (folder: string) => {
      marks.push(folder);
      shownFor = folder;
    },
  };
  assert.equal(await takeHomeSyncNotice(sources), null);
  assert.deepEqual(marks, []);

  current = { folder: "/Users/anamaria/Library/CloudStorage/OneDrive-Personal/Cases", syncedWith: "OneDrive" };
  assert.equal(await takeHomeSyncNotice(sources), "OneDrive");
  assert.equal(await takeHomeSyncNotice(sources), null, "once");
  assert.equal(await takeHomeSyncNotice(sources), null);

  current = { folder: "/Users/anamaria/Library/Mobile Documents/com~apple~CloudDocs/Cases", syncedWith: "iCloud Drive" };
  assert.equal(await takeHomeSyncNotice(sources), "iCloud Drive", "another synced folder");
  assert.equal(await takeHomeSyncNotice(sources), null);
  assert.deepEqual(marks, ["/Users/anamaria/Library/CloudStorage/OneDrive-Personal/Cases", "/Users/anamaria/Library/Mobile Documents/com~apple~CloudDocs/Cases"]);
});

test("Home's notice: a failure to remember it still shows it, and is logged", async () => {
  const logged: string[] = [];
  const service = await takeHomeSyncNotice(
    {
      folderInfo: async () => ({ folder: "C:\\Users\\Ana\\OneDrive\\Cases", syncedWith: "OneDrive" }),
      shownFor: async () => undefined,
      markShown: async () => {
        throw new Error("disk full");
      },
    },
    (message) => logged.push(message),
  );
  assert.equal(service, "OneDrive");
  assert.match(logged.join("\n"), /could not be saved \(error\)/);
  assert.doesNotMatch(logged.join("\n"), /disk full/, "never the message");
  const coded: string[] = [];
  await takeHomeSyncNotice(
    {
      folderInfo: async () => ({ folder: "C:\\Users\\Ana\\OneDrive\\Cases", syncedWith: "OneDrive" }),
      shownFor: async () => undefined,
      markShown: async () => {
        throw Object.assign(new Error("EACCES: permission denied, open 'C:\\Users\\Ana\\AppData\\settings.json'"), { code: "EACCES" });
      },
    },
    (message) => coded.push(message),
  );
  assert.deepEqual(coded, ["That the synced-folder notice was shown could not be saved (EACCES); it may show again."]);
});

test("Home's notice on screen: it goes as soon as the folder listed is not synced, a folder chosen on Home included", () => {
  // Before the list is loaded, the notice the main process gave stands.
  assert.equal(visibleSyncNotice("OneDrive", null), "OneDrive");
  // A synced folder that cannot be used (missing, not allowed): Home shows the notice beside its problem.
  assert.equal(visibleSyncNotice("OneDrive", { syncedWith: "OneDrive" }), "OneDrive");
  // She chooses a folder that is not synced on Home: the notice's new answer is null, which
  // Home ignores, but the list now says the folder is not synced.
  assert.equal(visibleSyncNotice("OneDrive", { syncedWith: null }), null);
  assert.equal(visibleSyncNotice(null, { syncedWith: "Dropbox" }), null);
  assert.equal(visibleSyncNotice(null, null), null);
});
