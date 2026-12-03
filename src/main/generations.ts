import { isGenerationId, type GenerationUpdate, type GenerationUpdateEvent } from "../shared/api.ts";

/** What a generation reports before its "finished" (which the registry adds). */
type RunEvent = Exclude<GenerationUpdateEvent, { type: "finished" }>;

/**
 * How many generations one window may run at once. A generation spends the user's money
 * once real providers are connected, so the number is small; the interface runs one.
 */
export const MAX_RUNNING_PER_WINDOW = 2;

export type StartResult = "started" | "invalid-id" | "busy";

interface Running {
  /** Who started it: the id of the page's webContents. */
  owner: number;
  controller: AbortController;
  /** The page that started it is gone (reload, navigation, crash, close): send nothing more. */
  orphaned: boolean;
}

/**
 * The generations running in the main process. Each belongs to the page that started it
 * and can be cancelled only by that page; when the page goes away, its generations stop.
 * A generation ends with exactly one "finished" update after its last event, unless its
 * page went away, in which case nothing more is sent.
 */
export class GenerationRegistry {
  readonly #running = new Map<string, Running>();
  readonly #maxPerOwner: number;
  /** Set while the app is closing to install an update ("Actualizar ahora"): nothing new is sent. */
  #refusal: RunEvent | null = null;

  constructor(maxPerOwner = MAX_RUNNING_PER_WINDOW) {
    this.#maxPerOwner = maxPerOwner;
  }

  /** Nothing starts unless the id is a new UUID and the owner is under its limit. */
  start(
    owner: number,
    generationId: string,
    run: (signal: AbortSignal) => AsyncIterable<RunEvent>,
    emit: (update: GenerationUpdate) => void,
  ): StartResult {
    if (!isGenerationId(generationId) || this.#running.has(generationId)) return "invalid-id";
    if (this.countFor(owner) >= this.#maxPerOwner) return "busy";
    const entry: Running = { owner, controller: new AbortController(), orphaned: false };
    this.#running.set(generationId, entry);
    // Closing to install an update: the request ends at once with the reason, and nothing is sent to the AI.
    const refusal = this.#refusal;
    void this.#pump(generationId, entry, refusal ? async function* () { yield refusal; } : run, emit);
    return "started";
  }

  /** Cancels one of the owner's generations; false when it is not running or not theirs. */
  cancel(owner: number, generationId: string): boolean {
    const entry = this.#running.get(generationId);
    if (!entry || entry.owner !== owner) return false;
    entry.controller.abort();
    return true;
  }

  /** The owner's page went away: stop its generations and send nothing more for them. */
  orphan(owner: number): number {
    let stopped = 0;
    for (const entry of this.#running.values()) {
      if (entry.owner !== owner) continue;
      entry.orphaned = true;
      entry.controller.abort();
      stopped++;
    }
    return stopped;
  }

  /**
   * While the app restarts to install an update, every new request ends at once with
   * "app_updating" and sends nothing, so none is cut off by the restart; when the restart is
   * cancelled ("Volver" in the close dialog), requests start again.
   */
  refuseNew(refusing: boolean): void {
    this.#refusal = refusing ? { type: "error", code: "app_updating", message: "ABA Workbench is closing to install an update.", status: null } : null;
  }

  countFor(owner: number): number {
    let count = 0;
    for (const entry of this.#running.values()) if (entry.owner === owner) count++;
    return count;
  }

  get size(): number {
    return this.#running.size;
  }

  async #pump(
    generationId: string,
    entry: Running,
    run: (signal: AbortSignal) => AsyncIterable<RunEvent>,
    emit: (update: GenerationUpdate) => void,
  ): Promise<void> {
    const { signal } = entry.controller;
    const send = (update: GenerationUpdate) => {
      if (!entry.orphaned) emit(update);
    };
    try {
      for await (const event of run(signal)) {
        // After a Stop nothing more is sent, except a version already written: the interface
        // must learn of every version on disk (review round 4, R4-1).
        // A section's run yields nothing between its write and that "saved" (src/main/section-generation.ts);
        // a case map draft yields nothing between a write and its "map-saved" (src/main/case-map-draft.ts).
        if (signal.aborted && event.type !== "saved" && event.type !== "map-saved") break;
        send({ generationId, event });
      }
    } catch {
      // runGeneration already turns provider failures into error events; this is a bug
      // elsewhere, and its message could hold anything, so a generic one goes out.
      if (!signal.aborted) {
        send({ generationId, event: { type: "error", code: "internal_error", message: "The generation stopped unexpectedly.", status: null } });
      }
    } finally {
      this.#running.delete(generationId);
      send({ generationId, event: { type: "finished", cancelled: signal.aborted } });
    }
  }
}
