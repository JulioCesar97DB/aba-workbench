import type { PromptParts, ProviderId } from "./providers/types.ts";

/**
 * Each provider's documented limits for one generation request, checked before anything is sent. Every source is text since
 * T9, PR 3 (a PDF's text is read on her computer, never sent as a file), so the limits are on text: Claude's on the whole
 * request and on what its context window reads; OpenAI documents no limit for text input beyond its models' context, which
 * the app does not check (a refusal is explained by the provider's own error). One entry per provider, next to its source:
 * update the entry, its source and checkedOn together when a provider changes its limits.
 *
 * Sizes are counted in decimal megabytes (1 MB = 1,000,000 bytes).
 */
export interface ProviderRequestLimit {
  /** The whole request body, in bytes, or null when the provider documents none for text. */
  maxBytes: number | null;
  /** The size limit in the provider's terms, as the user reads it. */
  label: string;
  /** Tokens the model reads in one request (its context window), or null when not checked. */
  contextTokens: number | null;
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
    source: "https://platform.claude.com/docs/en/api/overview",
    checkedOn: "2026-11-30",
  },
  // Text input: no request size limit documented (the 50 MB limit is for files, which the app no longer sends).
  openai: {
    maxBytes: null,
    label: "OpenAI accepts the text its model can read",
    contextTokens: null,
    source: "https://developers.openai.com/api/docs/guides/text",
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
}

/** The size of what a generation sends. */
export function measureRequest(prompt: PromptParts): RequestSize {
  const characters = prompt.system.length + prompt.task.length + prompt.sources.reduce((n, source) => n + source.text.length, 0);
  return { requestBytes: new TextEncoder().encode(JSON.stringify(prompt)).byteLength, characters };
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
  if (limit.contextTokens !== null && tokens > limit.contextTokens) {
    return `This request's text is about ${tokens.toLocaleString("en-US")} tokens; the model reads up to ${limit.contextTokens.toLocaleString("en-US")} in one request. ${WHAT_TO_DO}`;
  }
  return null;
}

/** For a provider's own "request too large" error (HTTP 413), when it comes anyway. */
export function providerTooLargeMessage(provider: Exclude<ProviderId, "mock">): string {
  return `The request was refused as too large; ${PROVIDER_REQUEST_LIMITS[provider].label}. ${WHAT_TO_DO}`;
}
