import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { LANGUAGES, isLanguage, type Language } from "../shared/api.ts";
import { isModelChoice, MODEL_CHOICES, type ModelProvider } from "../shared/models.ts";
import { removeLeftoverAppDataTemporaryFiles, writeFileDurably } from "./durable-write.ts";

/*
 * The user's settings, in one JSON file in the app's own data folder
 * (app.getPath("userData"): ~/Library/Application Support/ABA Workbench on macOS,
 * %APPDATA%\ABA Workbench on Windows, ~/.config/ABA Workbench on Linux). Only the main process reads or writes it; the
 * interface asks through window.aba. Nothing here imports Electron, so it is unit-tested.
 *
 * Reading never fails: a missing file means a first run, and a file that is not JSON, or
 * holds values this version does not know, falls back to the defaults field by field, so
 * one bad value does not cost the others. The next save writes a clean file.
 */

export const SETTINGS_FILE_NAME = "settings.json";
/** Written into the file. Raise it, and add a step to readStoredSettings, when the shape changes. */
export const SETTINGS_FILE_VERSION = 1;

/**
 * Everything the settings file holds. The interface sees only the language (Settings in
 * src/shared/api.ts); the cases folder's path stays in the main process.
 */
export interface StoredSettings {
  language: Language;
  /** The cases folder the user chose in Settings, or null for the default (ABA Workbench in the home folder). */
  casesFolder: string | null;
  /**
   * True once "You're using your ChatGPT plan" was dismissed: OpenAI's guidelines show it
   * only after the first sign-in with plan use. Written only when true.
   */
  chatgptWelcomeShown?: true;
  /** The model chosen in Settings for each provider; missing: the default (src/shared/models.ts). Written only when chosen. */
  models?: Partial<Record<ModelProvider, string>>;
  /** The provider the BCBA last drafted with, shown next to the generate button. Written once the BCBA has drafted. */
  lastProvider?: ModelProvider;
  /**
   * The cases folder the synced-folder notice was last shown on Home for (owner's decision 8
   * of the T9 plan, src/main/synced-folder.ts). Choosing another folder forgets it.
   */
  syncNoticeShownFor?: string;
}

/** Long enough for any real folder, short enough that a hostile file cannot make it a burden. */
export const MAX_FOLDER_PATH_LENGTH = 4096;

/** An absolute path with no NUL character: anything else in the file is ignored. */
const FolderPathSchema = z
  .string()
  .max(MAX_FOLDER_PATH_LENGTH)
  .refine((value) => !value.includes("\0") && (path.isAbsolute(value) || path.win32.isAbsolute(value)));

/** What a settings file may hold. Unknown keys are dropped; a bad value becomes "missing". */
const StoredSettingsSchema = z
  .object({
    language: z.enum(LANGUAGES).optional().catch(undefined),
    casesFolder: FolderPathSchema.optional().catch(undefined),
    chatgptWelcomeShown: z.literal(true).optional().catch(undefined),
    models: z
      .object({
        anthropic: z.enum(MODEL_CHOICES.anthropic.map((m) => m.id)).optional().catch(undefined),
        openai: z.enum(MODEL_CHOICES.openai.map((m) => m.id)).optional().catch(undefined),
      })
      .optional()
      .catch(undefined),
    lastProvider: z.enum(["anthropic", "openai"]).optional().catch(undefined),
    syncNoticeShownFor: FolderPathSchema.optional().catch(undefined),
  })
  .catch({});

export type SettingsProblem = "unreadable" | "invalid";

export interface ReadResult {
  settings: StoredSettings;
  /** Why some or all of the file was ignored, for the main-process log; null when it was used whole. */
  problem: SettingsProblem | null;
}

/**
 * Turns the file's text (null when there is no file) into settings, filling in the
 * defaults for anything missing or not understood.
 */
export function readStoredSettings(text: string | null, defaults: StoredSettings): ReadResult {
  if (text === null) return { settings: defaults, problem: null };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { settings: defaults, problem: "unreadable" };
  }
  const stored = StoredSettingsSchema.parse(json);
  const settings: StoredSettings = {
    language: stored.language ?? defaults.language,
    casesFolder: stored.casesFolder ?? defaults.casesFolder,
    ...(stored.chatgptWelcomeShown ? { chatgptWelcomeShown: true as const } : {}),
    ...(modelsOf(stored.models) ? { models: modelsOf(stored.models) } : {}),
    ...(stored.lastProvider ? { lastProvider: stored.lastProvider } : {}),
    ...(stored.syncNoticeShownFor ? { syncNoticeShownFor: stored.syncNoticeShownFor } : {}),
  };
  const record = typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  const usedWhole =
    record !== null &&
    record.version === SETTINGS_FILE_VERSION &&
    stored.language !== undefined &&
    // A cases folder in the file that could not be used (not an absolute path, say).
    (record.casesFolder === undefined || stored.casesFolder !== undefined) &&
    (record.chatgptWelcomeShown === undefined || stored.chatgptWelcomeShown !== undefined) &&
    (record.lastProvider === undefined || stored.lastProvider !== undefined) &&
    (record.syncNoticeShownFor === undefined || stored.syncNoticeShownFor !== undefined) &&
    (record.models === undefined || JSON.stringify(record.models) === JSON.stringify(modelsOf(stored.models) ?? null));
  return { settings, problem: usedWhole ? null : "invalid" };
}

/** The chosen models that were understood, or undefined when none was. */
function modelsOf(models: { anthropic?: string; openai?: string } | undefined): Partial<Record<ModelProvider, string>> | undefined {
  if (!models) return undefined;
  const kept = Object.fromEntries(Object.entries(models).filter(([, model]) => model !== undefined));
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** The default cases folder is not written: only a folder the user chose is. */
export function serializeSettings(settings: StoredSettings): string {
  const body = settings.casesFolder === null ? {} : { casesFolder: settings.casesFolder };
  const welcome = settings.chatgptWelcomeShown ? { chatgptWelcomeShown: true } : {};
  const models = settings.models && Object.keys(settings.models).length > 0 ? { models: settings.models } : {};
  const last = settings.lastProvider ? { lastProvider: settings.lastProvider } : {};
  const notice = settings.syncNoticeShownFor ? { syncNoticeShownFor: settings.syncNoticeShownFor } : {};
  return `${JSON.stringify({ version: SETTINGS_FILE_VERSION, language: settings.language, ...body, ...welcome, ...models, ...last, ...notice }, null, 2)}\n`;
}

/**
 * The first-run language: the first of the system's preferred languages that the app
 * has (Spanish for "es-US", "es-419", "es"...), English otherwise.
 */
export function defaultLanguage(preferredSystemLanguages: readonly string[]): Language {
  for (const tag of preferredSystemLanguages) {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    if (isLanguage(base)) return base;
  }
  return "en";
}

export class SettingsStore {
  private current: StoredSettings | null = null;
  /** Saves run one after another, so the last one asked for is the one on disk. */
  private queue: Promise<unknown> = Promise.resolve();

  private readonly file: string;
  private readonly defaults: () => StoredSettings;
  private readonly log: (message: string) => void;

  constructor(file: string, defaults: () => StoredSettings, log: (message: string) => void = (message) => console.warn(message)) {
    this.file = file;
    this.defaults = defaults;
    this.log = log;
  }

  /** The settings as saved (or the defaults): a failed save leaves them as they were. */
  async get(): Promise<StoredSettings> {
    if (this.current) return this.current;
    // A save cut short by a crash in an earlier run left its temporary file behind.
    await removeLeftoverAppDataTemporaryFiles(this.file);
    let text: string | null = null;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log(`The settings file could not be read (${(error as Error).message}); using the defaults.`);
    }
    const { settings, problem } = readStoredSettings(text, this.defaults());
    if (problem === "unreadable") this.log("The settings file is not valid JSON; using the defaults. The next change rewrites it.");
    if (problem === "invalid") this.log("Parts of the settings file were missing or not understood; the defaults fill them in. The next change rewrites it.");
    this.current ??= settings;
    return this.current;
  }

  async setLanguage(language: unknown): Promise<StoredSettings> {
    if (!isLanguage(language)) throw new Error("Refused: unknown language.");
    return this.update({ language });
  }

  /**
   * Remembers the cases folder. Only the main process calls it, with a folder the user
   * chose in the system's dialog and that was checked (src/main/cases-folder.ts).
   */
  async setCasesFolder(folder: string): Promise<StoredSettings> {
    if (!FolderPathSchema.safeParse(folder).success) throw new Error("Refused: not an absolute folder path.");
    // The synced-folder notice shows again on Home for a synced folder chosen now, unless it is the one it was shown for.
    const current = await this.get();
    const forget = current.syncNoticeShownFor !== undefined && current.syncNoticeShownFor !== folder;
    return this.update({ casesFolder: folder }, forget ? ["syncNoticeShownFor"] : []);
  }

  /**
   * Remembers that Home showed the synced-folder notice for `folder`. If the file cannot be
   * written, it is still remembered for this run and the error is thrown.
   */
  async markSyncNoticeShown(folder: string): Promise<StoredSettings> {
    if (!FolderPathSchema.safeParse(folder).success) throw new Error("Refused: not an absolute folder path.");
    const current = await this.get();
    if (current.syncNoticeShownFor === folder) return current;
    try {
      return await this.update({ syncNoticeShownFor: folder });
    } catch (error) {
      this.current = { ...(this.current ?? current), syncNoticeShownFor: folder };
      throw error;
    }
  }

  /**
   * Remembers that the ChatGPT plan welcome was seen. If the file cannot be written, it
   * is still remembered for this run (the dialog never stays stuck open) and the error is
   * thrown, so the interface can say it may show again next time.
   */
  async markChatGptWelcomeShown(): Promise<StoredSettings> {
    const current = await this.get();
    if (current.chatgptWelcomeShown) return current;
    try {
      return await this.update({ chatgptWelcomeShown: true });
    } catch (error) {
      this.current = { ...(this.current ?? current), chatgptWelcomeShown: true };
      throw error;
    }
  }

  /** The model to use for a provider, as chosen in Settings. Anything not offered is refused. */
  async setModel(provider: unknown, model: unknown): Promise<StoredSettings> {
    if (provider !== "anthropic" && provider !== "openai") throw new Error("Refused: unknown provider.");
    if (!isModelChoice(provider, model)) throw new Error("Refused: not a model offered for this provider.");
    const current = await this.get();
    return this.update({ models: { ...current.models, [provider]: model } });
  }

  /** Remembers the provider the BCBA drafted with last. */
  async setLastProvider(provider: ModelProvider): Promise<StoredSettings> {
    const current = await this.get();
    if (current.lastProvider === provider) return current;
    return this.update({ lastProvider: provider });
  }

  /** Saves `change`, with the optional fields in `remove` taken out. */
  private update(change: Partial<StoredSettings>, remove: ("syncNoticeShownFor")[] = []): Promise<StoredSettings> {
    const save = this.queue.then(async () => {
      const next: StoredSettings = { ...(await this.get()), ...change };
      for (const key of remove) delete next[key];
      await this.write(next);
      this.current = next;
      return next;
    });
    this.queue = save.catch(() => undefined);
    return save;
  }

  /**
   * Durable (src/main/durable-write.ts): a crash or a power cut mid-save leaves the old
   * file or the new one, never half of either. The app's data folder is Electron's own,
   * so creating it is expected.
   */
  private async write(settings: StoredSettings): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFileDurably(this.file, serializeSettings(settings));
  }
}
