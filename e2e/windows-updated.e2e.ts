import { _electron as electron } from "@playwright/test";
import type { AbaApi } from "../src/shared/api.ts";
import { expect, firstScreen, packagedExecutable, test } from "./app.ts";

/*
 * The installed Windows app after an update, run by the release workflow
 * (.github/workflows/release.yml) on a windows-2025 runner, after
 * scripts/windows-installer-check.ps1 -Step update has installed a newer build over the
 * installed app the way electron-updater does (/S --updated) and checked every file she made
 * is still there, byte for byte. Here the updated app starts with her real folders, as on her
 * laptop: it is the new version, it still reads her settings and her (fake) Claude key, and
 * her case still opens.
 *
 * Like e2e/windows-installed.e2e.ts it uses the machine's real home and data folders, so it
 * runs only when ABA_UPDATED_APP_CHECK=1 on a CI runner with Windows, against the installed
 * app; everywhere else it is skipped. Only invented data. --no-update-check: the app looks for
 * no update of its own during the test.
 */

const requested = process.env.ABA_UPDATED_APP_CHECK === "1";

/** The case e2e/windows-installed.e2e.ts made at the first start. */
const CASE_LABEL = "Invented installer check";

// eslint-disable-next-line no-empty-pattern -- the test needs no fixture: it starts the installed app itself.
test("the updated app: the new version, her settings and her key still read, her case still opens", async ({}, testInfo) => {
  test.skip(!requested, "only on a CI Windows runner, against the updated app (ABA_UPDATED_APP_CHECK=1)");
  expect(testInfo.project.name, "the packaged project").toBe("packaged");
  expect(process.platform, "Windows").toBe("win32");
  expect(process.env.CI, "a CI runner, never a computer someone uses").toBe("true");
  expect(process.env.ABA_PACKAGED_EXECUTABLE, "the installed app").toBeTruthy();
  // window.aba inside the page is reached through globalThis: the e2e code has no DOM types.
  const version = process.env.ABA_UPDATED_VERSION;
  expect(version, "the version the update installed").toBeTruthy();

  const env = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => name !== "ELECTRON_RENDERER_URL" && value !== undefined)) as Record<string, string>;
  const app = await electron.launch({ executablePath: packagedExecutable(), args: ["--no-update-check"], env });
  try {
    expect(await app.evaluate(({ app: electronApp }) => ({ packaged: electronApp.isPackaged, version: electronApp.getVersion() }))).toEqual({ packaged: true, version });
    const page = await firstScreen(app);
    // Her settings: the screen language she had (Spanish, from the first start).
    expect((await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.getSettings())).language).toBe("es");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    // Her (fake) Claude key, from the credentials file the update left alone.
    const connections = await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.getConnections());
    expect(connections.problem).toBeNull();
    expect(connections.claude.state).not.toBe("not-connected");
    // Her case: listed and opened.
    const list = await page.evaluate(() => (globalThis as unknown as { aba: AbaApi }).aba.listCases());
    // The invented folder the update step put in the cases folder holds no case: listed as such, untouched.
    expect(list.unreadable).toEqual([{ folderName: "Invented update check", reason: "not-a-case" }]);
    const listed = list.cases.find((item) => item.label === CASE_LABEL);
    expect(listed, "her case is listed").toBeTruthy();
    const opened = await page.evaluate((caseId) => (globalThis as unknown as { aba: AbaApi }).aba.openCase(caseId), listed!.id);
    expect(opened.outcome).toBe("opened");
  } finally {
    await app.close();
  }
});
