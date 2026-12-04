import type { Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, firstScreen, goTo, stubFolderDialog, test } from "./app.ts";

/*
 * The warning for a cases folder that a cloud service syncs (owner's decision 8 of the T9
 * plan): beside the folder in Settings for as long as it is synced, and once on Home for
 * each synced folder chosen. It never blocks anything. Every folder is made in the test's
 * temporary home folder; only invented names.
 *
 * How a test folder is made synced: on macOS, a provider folder in <home>/Library/CloudStorage
 * (the built app takes the test's home folder, --home-folder); on Windows, folders that
 * OneDrive's environment variables name (the app inherits the test's environment, so the
 * packaged app is covered too). Linux has no synced folders to detect.
 */

const darwin = process.platform === "darwin";

interface SyncedFolders {
  first: { folder: string; service: string };
  second: { folder: string; service: string };
}

/** Two synced folders for this system, made in `home`; Windows' are named by OneDrive's variables. */
function syncedFolders(home: string): SyncedFolders {
  if (darwin) {
    const storage = path.join(home, "Library", "CloudStorage");
    return {
      first: { folder: path.join(storage, "OneDrive-Personal", "Cases"), service: "OneDrive" },
      second: { folder: path.join(storage, "Dropbox", "Cases"), service: "Dropbox" },
    };
  }
  return {
    first: { folder: path.join(home, "Work cloud", "Cases"), service: "OneDrive" },
    second: { folder: path.join(home, "Personal cloud", "Cases"), service: "OneDrive" },
  };
}

const englishText = (service: string) => `This folder syncs with ${service}: your clients' data is copied to your cloud account. Check whether your agency allows it.`;

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, testInfo) => {
  test.skip(process.platform === "linux", "Linux has no synced folders to detect");
  // The packaged app ignores --home-folder, so on macOS its CloudStorage is the real home folder's.
  test.skip(darwin && testInfo.project.name === "packaged", "the packaged app reads the real home folder on macOS");
});

/** OneDrive's variables pointing at the test's folders (Windows), restored after the test. */
function nameOneDriveFolders(home: string): () => void {
  const saved = { OneDriveCommercial: process.env.OneDriveCommercial, OneDriveConsumer: process.env.OneDriveConsumer, OneDrive: process.env.OneDrive };
  if (process.platform === "win32") {
    process.env.OneDriveCommercial = path.join(home, "Work cloud");
    process.env.OneDriveConsumer = path.join(home, "Personal cloud");
    delete process.env.OneDrive;
  }
  return () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

async function backHome(page: Page) {
  await page.getByRole("link", { name: "Cases", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No cases yet" })).toBeVisible();
}

const folderSection = (page: Page) => page.getByRole("region", { name: "Cases folder" });

function stored(profile: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(profile, "settings.json"), "utf8"));
}

test("a synced cases folder: warned in Settings for as long as it is synced, once on Home, and again after another synced folder is picked", async ({ launch, home, profile }) => {
  const restore = nameOneDriveFolders(home);
  try {
    const { first, second } = syncedFolders(home);
    const plain = path.join(home, "Elsewhere", "Cases");
    for (const folder of [first.folder, second.folder, plain]) mkdirSync(folder, { recursive: true });

    let app = await launch({ casesFolder: first.folder });
    let page = await firstScreen(app);
    const notice = page.getByTestId("synced-folder-notice");
    await expect(notice).toHaveText(englishText(first.service));
    // It blocks nothing: Home works as always.
    await expect(page.getByRole("heading", { name: "No cases yet" })).toBeVisible();
    await expect.poll(() => stored(profile).syncNoticeShownFor).toBe(first.folder);

    await goTo(page, "/settings");
    let section = folderSection(page);
    await expect(section.getByTestId("cases-folder-path")).toHaveText(first.folder);
    await expect(section.getByTestId("cases-folder-synced")).toHaveText(englishText(first.service));

    // Once: not on the next visit to Home, nor after a restart. Settings still says it.
    await backHome(page);
    await expect(notice).toHaveCount(0);
    await app.close();
    app = await launch();
    page = await firstScreen(app);
    await expect(page.getByRole("heading", { name: "No cases yet" })).toBeVisible();
    await expect(page.getByTestId("synced-folder-notice")).toHaveCount(0);
    await goTo(page, "/settings");
    section = folderSection(page);
    await expect(section.getByTestId("cases-folder-synced")).toHaveText(englishText(first.service));

    // A folder that is not synced: no warning anywhere.
    await stubFolderDialog(app, plain);
    await section.getByRole("button", { name: "Choose another folder…" }).click();
    await expect(section.getByTestId("cases-folder-path")).toHaveText(plain);
    await expect(section.getByTestId("cases-folder-synced")).toHaveCount(0);
    await backHome(page);
    await expect(page.getByTestId("synced-folder-notice")).toHaveCount(0);

    // Another synced folder: Settings names its service, and Home shows the notice once more.
    await goTo(page, "/settings");
    await stubFolderDialog(app, second.folder);
    await section.getByRole("button", { name: "Choose another folder…" }).click();
    await expect(section.getByTestId("cases-folder-path")).toHaveText(second.folder);
    await expect(section.getByTestId("cases-folder-synced")).toHaveText(englishText(second.service));
    await backHome(page);
    await expect(page.getByTestId("synced-folder-notice")).toHaveText(englishText(second.service));
    await expect.poll(() => stored(profile).syncNoticeShownFor).toBe(second.folder);
    await goTo(page, "/settings");
    await backHome(page);
    await expect(page.getByTestId("synced-folder-notice")).toHaveCount(0);
  } finally {
    restore();
  }
});

test("a synced folder chosen away on Home: the notice goes with it", async ({ launch, home }) => {
  const restore = nameOneDriveFolders(home);
  try {
    // The synced folder is gone (a missing folder reads the same as macOS refusing access to
    // cloud storage): Home shows its problem and, beside it, the notice.
    const { first } = syncedFolders(home);
    const plain = path.join(home, "Elsewhere", "Cases");
    mkdirSync(plain, { recursive: true });
    const app = await launch({ casesFolder: first.folder });
    const page = await firstScreen(app);
    await expect(page.getByRole("heading", { name: "Your cases folder cannot be used" })).toBeVisible();
    await expect(page.getByTestId("synced-folder-notice")).toHaveText(englishText(first.service));

    await stubFolderDialog(app, plain);
    await page.getByRole("button", { name: "Choose another folder…" }).click();
    await expect(page.getByRole("heading", { name: "No cases yet" })).toBeVisible();
    await expect(page.getByTestId("synced-folder-notice")).toHaveCount(0);
  } finally {
    restore();
  }
});

test("the synced-folder warning in Spanish, with tú, naming the service", async ({ launch, home }) => {
  const restore = nameOneDriveFolders(home);
  try {
    const { first } = syncedFolders(home);
    mkdirSync(first.folder, { recursive: true });
    const text = "Esta carpeta se sincroniza con OneDrive: los datos de tus clientes se copian a tu cuenta en la nube. Revisa si tu agencia lo permite.";
    const app = await launch({ language: "es", casesFolder: first.folder });
    const page = await firstScreen(app);
    await expect(page.getByTestId("synced-folder-notice")).toHaveText(text);
    await goTo(page, "/settings");
    await expect(page.getByTestId("cases-folder-synced")).toHaveText(text);
  } finally {
    restore();
  }
});
