import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { temporaryFileFor } from "../src/main/durable-write.ts";
import { defaultLanguage, MAX_FOLDER_PATH_LENGTH, readStoredSettings, serializeSettings, SETTINGS_FILE_NAME, SettingsStore, type StoredSettings } from "../src/main/settings.ts";

const DEFAULTS: StoredSettings = { language: "es", casesFolder: null };
const EN: StoredSettings = { language: "en", casesFolder: null };
const NUL = String.fromCharCode(0);
const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function tempFile(contents?: string): string {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-settings-test-"));
  folders.push(folder);
  const file = path.join(folder, SETTINGS_FILE_NAME);
  if (contents !== undefined) writeFileSync(file, contents);
  return file;
}

test("settings file: no file is a first run, with the defaults and no complaint", () => {
  assert.deepEqual(readStoredSettings(null, DEFAULTS), { settings: DEFAULTS, problem: null });
});

test("settings file: a current file is used whole", () => {
  assert.deepEqual(readStoredSettings(serializeSettings(EN), DEFAULTS), { settings: EN, problem: null });
});

test("settings file: a corrupt file falls back to the defaults", () => {
  for (const text of ["", "{", "not json", '{"language": "en"', String.fromCharCode(0, 1)]) {
    assert.deepEqual(readStoredSettings(text, DEFAULTS), { settings: DEFAULTS, problem: "unreadable" }, JSON.stringify(text));
  }
  for (const text of ["null", "42", '"en"', "[]", '["en"]']) {
    assert.deepEqual(readStoredSettings(text, DEFAULTS), { settings: DEFAULTS, problem: "invalid" }, text);
  }
});

test("settings file: an outdated or foreign file keeps what it can and fills in the rest", () => {
  // No version (an older file): its language is still used, and it is flagged for rewriting.
  assert.deepEqual(readStoredSettings('{"language":"en"}', DEFAULTS), { settings: EN, problem: "invalid" });
  // A language this version does not have, or not a string.
  assert.deepEqual(readStoredSettings('{"version":1,"language":"fr"}', DEFAULTS), { settings: DEFAULTS, problem: "invalid" });
  assert.deepEqual(readStoredSettings('{"version":1,"language":["en"]}', DEFAULTS), { settings: DEFAULTS, problem: "invalid" });
  // Language codes are exact: the file only ever holds what serializeSettings writes.
  assert.deepEqual(readStoredSettings('{"version":1,"language":"EN"}', DEFAULTS), { settings: DEFAULTS, problem: "invalid" });
  // Unknown keys (from an older or newer version) are dropped, not an error.
  assert.deepEqual(readStoredSettings('{"version":1,"language":"en","theme":"dark"}', DEFAULTS), { settings: EN, problem: null });
  // Another version's file: what is understood is kept.
  assert.deepEqual(readStoredSettings('{"version":2,"language":"en"}', DEFAULTS), { settings: EN, problem: "invalid" });
});

test("settings file: the first-run language follows the system's preferred languages", () => {
  assert.equal(defaultLanguage(["es-US", "en-US"]), "es");
  assert.equal(defaultLanguage(["es-419"]), "es");
  assert.equal(defaultLanguage(["en-GB", "es"]), "en");
  assert.equal(defaultLanguage(["fr-FR", "es-MX"]), "es");
  assert.equal(defaultLanguage(["fr-FR", "de"]), "en");
  assert.equal(defaultLanguage([]), "en");
  assert.equal(defaultLanguage(["ES_es"]), "es");
});

test("settings store: saves the language, reads it back after a restart, leaves no temporary file", async () => {
  const file = tempFile();
  const logged: string[] = [];
  const store = new SettingsStore(file, () => DEFAULTS, (message) => logged.push(message));
  assert.deepEqual(await store.get(), DEFAULTS);
  assert.deepEqual(await store.setLanguage("en"), EN);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "en" });
  assert.deepEqual(readdirSync(path.dirname(file)), [SETTINGS_FILE_NAME]);

  const restarted = new SettingsStore(file, () => DEFAULTS, (message) => logged.push(message));
  assert.deepEqual(await restarted.get(), EN);
  assert.deepEqual(logged, []);
});

test("settings store: a corrupt file is replaced by the next save", async () => {
  const file = tempFile("{ corrupt");
  const logged: string[] = [];
  const store = new SettingsStore(file, () => DEFAULTS, (message) => logged.push(message));
  assert.deepEqual(await store.get(), DEFAULTS);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /not valid JSON/);
  await store.setLanguage("en");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "en" });
});

test("settings store: refuses anything but a known language, and changes nothing", async () => {
  const file = tempFile(serializeSettings(EN));
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  for (const bad of ["fr", "EN", "", null, undefined, 1, { language: "es" }, ["es"]]) {
    await assert.rejects(store.setLanguage(bad), /Refused: unknown language/, JSON.stringify(bad));
  }
  assert.deepEqual(await store.get(), EN);
  assert.equal(readFileSync(file, "utf8"), serializeSettings(EN));
});

test("settings store: quick changes are saved in order, the last one wins", async () => {
  const file = tempFile();
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  const results = await Promise.all([store.setLanguage("en"), store.setLanguage("es"), store.setLanguage("en")]);
  assert.deepEqual(results.map((settings) => settings.language), ["en", "es", "en"]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "en" });
});

test("settings store: a save that cannot replace the file leaves no temporary file behind", async () => {
  // A folder where the file should be: reading falls back to the defaults, and the
  // rename over it fails on every system.
  const file = tempFile();
  mkdirSync(file);
  writeFileSync(path.join(file, "keep"), "");
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  assert.deepEqual(await store.get(), DEFAULTS);
  await assert.rejects(store.setLanguage("en"));
  assert.deepEqual(readdirSync(path.dirname(file)), [SETTINGS_FILE_NAME]);
  assert.deepEqual(await store.get(), DEFAULTS);
});

test("settings store: a failed save keeps the settings in use as they were", async () => {
  // The settings file's folder would have to be inside a file, so the save fails.
  const notAFolder = tempFile("a file, not a folder");
  const store = new SettingsStore(path.join(notAFolder, SETTINGS_FILE_NAME), () => DEFAULTS, () => undefined);
  await assert.rejects(store.setLanguage("en"));
  assert.deepEqual(await store.get(), DEFAULTS);
  // The store still works after a failure.
  await assert.rejects(store.setLanguage("en"));
});

test("settings file: a chosen cases folder is kept; a bad one is ignored, never guessed", () => {
  const folder = process.platform === "win32" ? "C:\\Users\\Ana\\Casos" : "/Users/ana/Casos";
  const saved = serializeSettings({ language: "en", casesFolder: folder });
  assert.deepEqual(JSON.parse(saved), { version: 1, language: "en", casesFolder: folder });
  assert.deepEqual(readStoredSettings(saved, DEFAULTS), { settings: { language: "en", casesFolder: folder }, problem: null });
  // Windows paths are understood on every system (a settings file can be copied across).
  assert.equal(readStoredSettings(JSON.stringify({ version: 1, language: "en", casesFolder: "D:\\Casos" }), DEFAULTS).settings.casesFolder, "D:\\Casos");
  // The default is not written: a later default (another Documents folder) still applies.
  assert.deepEqual(JSON.parse(serializeSettings(EN)), { version: 1, language: "en" });
  for (const bad of ["relative/folder", "", 42, null, ["/a"], `/a${NUL}b`, `/${"a".repeat(MAX_FOLDER_PATH_LENGTH)}`]) {
    assert.deepEqual(readStoredSettings(JSON.stringify({ version: 1, language: "en", casesFolder: bad }), DEFAULTS), { settings: EN, problem: "invalid" }, JSON.stringify(bad));
  }
});

test("settings store: remembers the cases folder with the language, and refuses a path that is not absolute", async () => {
  const file = tempFile();
  const folder = path.dirname(file);
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  await store.setLanguage("en");
  assert.deepEqual(await store.setCasesFolder(folder), { language: "en", casesFolder: folder });
  assert.deepEqual(await new SettingsStore(file, () => DEFAULTS, () => undefined).get(), { language: "en", casesFolder: folder });
  for (const bad of ["relative", "", `/a${NUL}b`]) await assert.rejects(store.setCasesFolder(bad), /Refused/, bad);
  // Changing the language keeps the folder.
  assert.deepEqual(await store.setLanguage("es"), { language: "es", casesFolder: folder });
});

test("settings file: the cases folder the synced-folder notice was shown for is remembered; a bad value is ignored", async () => {
  const synced = "/Users/anamaria/Library/CloudStorage/OneDrive-Personal/Cases";
  const shown: StoredSettings = { language: "en", casesFolder: synced, syncNoticeShownFor: synced };
  assert.deepEqual(readStoredSettings(serializeSettings(shown), DEFAULTS), { settings: shown, problem: null });
  assert.doesNotMatch(serializeSettings(EN), /syncNoticeShownFor/, "written only once shown");
  for (const bad of ['"relative"', "true", '""']) {
    assert.deepEqual(readStoredSettings(`{"version":1,"language":"en","syncNoticeShownFor":${bad}}`, DEFAULTS), { settings: EN, problem: "invalid" }, bad);
  }
  const file = tempFile();
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  await store.setLanguage("en");
  await store.markSyncNoticeShown(synced);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "en", syncNoticeShownFor: synced });
  assert.equal((await new SettingsStore(file, () => DEFAULTS, () => undefined).get()).syncNoticeShownFor, synced);
  await assert.rejects(store.markSyncNoticeShown("relative"), /Refused/);
});

test("settings file: choosing another cases folder forgets where the synced-folder notice was shown; the same folder keeps it", async () => {
  const file = tempFile();
  const first = path.join(path.dirname(file), "OneDrive", "Cases");
  const other = path.join(path.dirname(file), "Dropbox", "Cases");
  const store = new SettingsStore(file, () => EN, () => undefined);
  await store.setCasesFolder(first);
  await store.markSyncNoticeShown(first);
  assert.deepEqual(await store.setCasesFolder(first), { language: "en", casesFolder: first, syncNoticeShownFor: first });
  assert.deepEqual(await store.setCasesFolder(other), { language: "en", casesFolder: other });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "en", casesFolder: other });
  // Back to the first folder: it was forgotten, so Home shows the notice for it again.
  assert.deepEqual(await store.setCasesFolder(first), { language: "en", casesFolder: first });
});

test("settings file: the synced-folder notice is remembered for this run when the file cannot be written", async () => {
  const file = tempFile();
  mkdirSync(file); // a folder where the file should be: every save fails
  const folder = path.join(path.dirname(file), "OneDrive", "Cases");
  const store = new SettingsStore(file, () => EN, () => undefined);
  await assert.rejects(store.markSyncNoticeShown(folder));
  assert.equal((await store.get()).syncNoticeShownFor, folder);
  assert.equal((await store.markSyncNoticeShown(folder)).syncNoticeShownFor, folder, "no second failing save");
});

test("S3: a settings save cut short in an earlier run leaves no temporary copy after the next start", async () => {
  const file = tempFile(serializeSettings(EN));
  const folder = path.dirname(file);
  writeFileSync(`${file}.99999.tmp`, "{ half");
  const then = new Date(Date.now() - 2 * 60_000);
  utimesSync(`${file}.99999.tmp`, then, then);
  writeFileSync(`${file}.backup`, "kept");
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  assert.deepEqual(await store.get(), EN);
  assert.deepEqual(readdirSync(folder).sort(), [SETTINGS_FILE_NAME, `${SETTINGS_FILE_NAME}.backup`].sort());
});

test("R4-1: a settings save never touches a temporary file it did not create", async () => {
  const file = tempFile(serializeSettings(EN));
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  await store.get();
  // Appears after start (the leftover cleanup has run): a save must use another name and leave it.
  writeFileSync(temporaryFileFor(file), "not this save's");
  assert.deepEqual(await store.setLanguage("es"), { language: "es", casesFolder: null });
  assert.equal(readFileSync(temporaryFileFor(file), "utf8"), "not this save's");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "es" });
});

test("settings file: the ChatGPT plan welcome, once dismissed, is remembered; a bad value is ignored", async () => {
  const seen: StoredSettings = { language: "en", casesFolder: null, chatgptWelcomeShown: true };
  assert.deepEqual(readStoredSettings(serializeSettings(seen), DEFAULTS), { settings: seen, problem: null });
  assert.doesNotMatch(serializeSettings(EN), /chatgptWelcomeShown/, "written only when true");
  assert.deepEqual(readStoredSettings('{"version":1,"language":"en","chatgptWelcomeShown":"yes"}', DEFAULTS), { settings: EN, problem: "invalid" });
  const file = tempFile();
  const store = new SettingsStore(file, () => DEFAULTS, () => undefined);
  await store.setLanguage("en");
  await store.markChatGptWelcomeShown();
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, language: "en", chatgptWelcomeShown: true });
  assert.equal((await new SettingsStore(file, () => DEFAULTS, () => undefined).get()).chatgptWelcomeShown, true);
});

test("settings file: the ChatGPT plan welcome is remembered for this run when the file cannot be written", async () => {
  const file = tempFile();
  mkdirSync(file); // a folder where the file should be: every save fails
  const store = new SettingsStore(file, () => EN, () => undefined);
  await assert.rejects(store.markChatGptWelcomeShown());
  assert.equal((await store.get()).chatgptWelcomeShown, true);
  assert.equal((await store.markChatGptWelcomeShown()).chatgptWelcomeShown, true, "no second failing save");
});
