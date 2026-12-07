import type { PromptParts, ProviderId } from "./providers/types.ts";

/**
 * Each provider's documented limits for one generation request, checked before anything is sent. Every source is text since
 * T9, PR 3 (a PDF's text is read on the BCBA's computer, never sent as a file), so the limits are on text: Claude's on the whole
 * request and on its context window, which holds the request and the output room it asks for; OpenAI's on its models' maximum
 * input, the smaller of the models the app offers (review round 1 of PR 3, S7). One entry per provider, next to its source:
 * update the entry, its source and checkedOn together when a provider changes its limits.
 *
 * Sizes are counted in decimal megabytes (1 MB = 1,000,000 bytes).
 */
export interface ProviderRequestLimit {
  /** The whole request body, in bytes, or null when the provider documents none for text. */
  maxBytes: number | null;
  /** The size limit in the provider's terms, as the user reads it. */
  label: string;
  /** Tokens one request may hold, or null when not checked. */
  contextTokens: number | null;
  /** Whether the output room a request asks for (its max tokens) counts against contextTokens, as in Claude's context window. */
  countsOutput: boolean;
  source: string;
  checkedOn: string;
}

export const PROVIDER_REQUEST_LIMITS: Record<Exclude<ProviderId, "mock">, ProviderRequestLimit> = {
  // API overview, "Request size limits": "Messages, Token Counting: 128 MB", and "If you exceed these limits, you'll receive a
  // 413 request_too_large error." The models overview gives Claude Opus 5.5 and Claude Fable 5.2 a 1M-token context window.
  anthropic: {
    maxBytes: 128_000_000,
    label: "Claude accepts requests of up to 128 MB",
    contextTokens: 1_000_000,
    countsOutput: true,
    source: "https://platform.claude.com/docs/en/api/overview",
    checkedOn: "2026-11-30",
  },
  // Text input: no request size limit documented (the 50 MB limit is for files, which the app no longer sends). The models
  // pages give GPT-6.2 Astra and GPT-6.2 Sol, the two the app offers, a 1,050,000-token context window and "Maximum input
  // tokens: 922,000"; the smaller of the two models' input is the limit (both are the same today). Over it, OpenAI answers 400.
  // The ChatGPT sign-in route uses the same figure: its own window is not documented, and an overflow there is still explained by
  // isContextOverflow (review round 2 of PR 3, N-g).
  openai: {
    maxBytes: null,
    label: "OpenAI's models read up to 922,000 tokens in one request",
    contextTokens: 922_000,
    countsOutput: false,
    source: "https://developers.openai.com/api/docs/models/gpt-6.2-sol",
    checkedOn: "2026-11-30",
  },
};

/**
 * Characters per token, counted low on purpose (Spanish, numbers and table bars take more tokens than English prose), so the
 * estimate errs toward too many tokens.
 */
export const CHARACTERS_PER_TOKEN = 3;

export interface RequestSize {
  /** The prompt as JSON: rules, sources and the request. */
  requestBytes: number;
  /** The characters of the prompt's text: rules, sources (a PDF's text included) and the request. */
  characters: number;
  /** The output room the request asks for (its max tokens), counted in Claude's context window. */
  outputTokens: number;
}

/** The output room a section request asks for (docs/sections.md), when the request does not say. */
export const DEFAULT_OUTPUT_TOKENS = 32_000;

/** The size of what a generation sends. */
export function measureRequest(prompt: PromptParts, outputTokens: number = DEFAULT_OUTPUT_TOKENS): RequestSize {
  const characters = prompt.system.length + prompt.task.length + prompt.sources.reduce((n, source) => n + source.text.length, 0);
  return { requestBytes: new TextEncoder().encode(JSON.stringify(prompt)).byteLength, characters, outputTokens };
}

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const WHAT_TO_DO = "Remove a source, or paste a shorter text of a long report.";

/**
 * A message for the user when a request is over its provider's limits, or null when it fits (and always for the mock
 * provider). It says how large the request is, what the limit is, and what to do.
 */
export function requestTooLargeMessage(provider: ProviderId, size: RequestSize): string | null {
  if (provider === "mock") return null;
  const limit = PROVIDER_REQUEST_LIMITS[provider];
  if (limit.maxBytes !== null && size.requestBytes > limit.maxBytes) return `This request is ${megabytes(size.requestBytes)}; ${limit.label}. ${WHAT_TO_DO}`;
  const tokens = Math.ceil(size.characters / CHARACTERS_PER_TOKEN);
  const room = limit.contextTokens === null ? null : limit.countsOutput ? limit.contextTokens - (size.outputTokens ?? DEFAULT_OUTPUT_TOKENS) : limit.contextTokens;
  if (room !== null && tokens > room) {
    const output = limit.countsOutput ? ` with ${(size.outputTokens ?? DEFAULT_OUTPUT_TOKENS).toLocaleString("en-US")} kept for its answer` : "";
    return `This request's text is about ${tokens.toLocaleString("en-US")} tokens; the model reads up to ${room.toLocaleString("en-US")} in one request${output}. ${WHAT_TO_DO}`;
  }
  return null;
}

/**
 * For a provider's own "request too large" error, when it comes anyway: a 413 for a body over the byte limit, and a 400 that
 * says the prompt is longer than the model's context ("prompt is too long", "context_length_exceeded").
 */
export function isContextOverflow(message: string): boolean {
  return /context[_ ]length[_ ]exceeded|maximum context length|prompt is too long|exceeds the context window|input tokens? exceed/iu.test(message);
}

/** For a provider's own "request too large" error (HTTP 413, or a 400 for a context overflow), when it comes anyway. */
export function providerTooLargeMessage(provider: Exclude<ProviderId, "mock">): string {
  return `The request was refused as too large; ${PROVIDER_REQUEST_LIMITS[provider].label}. ${WHAT_TO_DO}`;
}
