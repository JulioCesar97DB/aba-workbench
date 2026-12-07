import { runPromptGeneration } from "../lib/generate.ts";
import type { GenerationEvent } from "../lib/generation-events.ts";
import type { Effort, GenerateEvent, OutputFormat, Provider, ProviderCredential } from "../lib/providers/types.ts";
import { isPreparedRequest, StreamRestorer, type PreparedRequest } from "./outgoing.ts";
import { clearToSend, SendHeld } from "./send-review.ts";

/** What a finished generation hands over to be saved as a new version. */
export interface FinishedText {
  /** The whole text as it arrived: restored to the case's own words, or in placeholder form when the caller restores it (restore "none"). */
  text: string;
  done: Extract<GenerateEvent, { type: "done" }>;
}

/** What the section workspace's generation reports: the provider's events, then whether the result was saved. */
export type SectionGenerationEvent<Saved> = GenerationEvent | { type: "saved"; result: Saved };

/**
 * One request of the section workspace, from a prepared request (src/main/outgoing.ts)
 * to a saved version. The text is restored as it streams in; once the model finishes on
 * its own, `save` turns the whole text into a version and its answer is the last event.
 * A refusal, a stop before the write, an error or a text cut short is never saved; a
 * version written is always reported, even when Stop came during the write.
 */
export async function* runSectionGeneration<Saved>(options: {
  prepared: PreparedRequest;
  provider: Provider;
  credential: ProviderCredential;
  model: string;
  effort: Effort;
  maxOutputTokens: number;
  section: string;
  signal: AbortSignal;
  /** The case's opaque prompt-cache key (src/main/cache-key.ts). */
  cacheKey?: string | null;
  /** The answer must be JSON in this schema (the case map's requests, the evaluation's judge). */
  outputFormat?: OutputFormat | null;
  /**
   * "stream" (the default): prose, restored as it streams. "none": a JSON answer, handed over in placeholder form, to be
   * parsed, checked and repaired as it was sent, and restored string by string only after (T9, PR 4).
   */
  restore?: "stream" | "none";
  /** Writes the version; null when it wrote nothing because Stop came first. */
  save: (finished: FinishedText) => Promise<Saved | null>;
  /** Called once the request has passed the screen before sending (the map's other part requests wait for the first). */
  onCleared?: () => void;
}): AsyncGenerator<SectionGenerationEvent<Saved>> {
  // The type system already asks for one; this also refuses anything built elsewhere.
  if (!isPreparedRequest(options.prepared)) throw new Error("A section request must be prepared by prepareOutgoingRequest.");
  const { prepared, signal } = options;
  // The screen before each send (T9, PR 5): a request goes only once the BCBA confirmed it, or when nothing is new since the BCBA last did.
  try {
    await clearToSend(prepared.privacy, signal);
  } catch (error) {
    if (!(error instanceof SendHeld) || error.code === "prepare_again") throw error;
    yield { type: "error", code: error.code, message: error.message, status: null };
    return;
  }
  options.onCleared?.();
  const restorer = new StreamRestorer(options.restore === "none" ? (text) => text : (text) => prepared.restore(text));
  let text = "";
  let refused = false;
  let done: Extract<GenerateEvent, { type: "done" }> | null = null;
  const events = runPromptGeneration({
    provider: options.provider,
    credential: options.credential,
    model: options.model,
    section: options.section,
    effort: options.effort,
    maxOutputTokens: options.maxOutputTokens,
    mode: "generate",
    prompt: prepared.prompt,
    rulesVersions: prepared.rulesVersions,
    signal,
    cacheKey: options.cacheKey ?? null,
    outputFormat: options.outputFormat ?? null,
  });
  for await (const event of events) {
    if (signal.aborted) return;
    if (event.type === "text") {
      const shown = restorer.push(event.delta);
      text += shown;
      if (shown) yield { type: "text", delta: shown };
      continue;
    }
    if (event.type === "refusal") refused = true;
    if (event.type === "done") {
      const rest = restorer.flush();
      text += rest;
      if (rest) yield { type: "text", delta: rest };
      done = event;
    }
    yield event;
  }
  if (signal.aborted || refused || !done?.complete || text.trim() === "") return;
  // `save` checks the stop again right before it writes and answers null when it wrote
  // nothing. Once it has written, its answer is always delivered, even if Stop came during
  // the write (review round 4, R4-1): the screen then shows the version that exists.
  const saved = await options.save({ text, done });
  if (saved !== null) yield { type: "saved", result: saved };
}
