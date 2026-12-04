import assert from "node:assert/strict";
import { test } from "node:test";
import { CHARACTERS_PER_TOKEN, isContextOverflow, measureRequest, PROVIDER_REQUEST_LIMITS, providerTooLargeMessage, requestTooLargeMessage } from "../src/lib/limits.ts";
import type { PromptParts } from "../src/lib/providers/types.ts";

// Since T9, PR 3, every source is text (a PDF's text read on her computer): the limits are on text.
const prompt = (characters: number[]): PromptParts => ({
  system: "RULES",
  task: "TASK",
  sources: characters.map((n, i) => ({ id: "s-" + i, title: "Report", kind: "text" as const, text: "x".repeat(n), fromPdf: true as const })),
});

test("limits: a request is measured as its JSON body and its characters, PDF text included", () => {
  const measured = measureRequest(prompt([1_000, 2_000]));
  assert.equal(measured.characters, "RULES".length + "TASK".length + 3_000);
  assert.ok(measured.requestBytes > 3_000);
});

test("limits: Claude refuses a request over 128 MB or past its context window; the message says what to do", () => {
  const { maxBytes, contextTokens } = PROVIDER_REQUEST_LIMITS.anthropic;
  assert.equal(maxBytes, 128_000_000);
  assert.equal(contextTokens, 1_000_000);
  // The output room counts in the context window: 1,000,000 less the 32,000 a section request keeps for its answer (S7).
  assert.equal(requestTooLargeMessage("anthropic", { requestBytes: 1_000, characters: 968_000 * CHARACTERS_PER_TOKEN, outputTokens: 32_000 }), null);
  assert.match(requestTooLargeMessage("anthropic", { requestBytes: 1_000, characters: 968_000 * CHARACTERS_PER_TOKEN + 3, outputTokens: 32_000 }) ?? "", /968,000 in one request with 32,000 kept for its answer/);
  assert.notEqual(requestTooLargeMessage("anthropic", { requestBytes: 1_000, characters: 950_000 * CHARACTERS_PER_TOKEN, outputTokens: 64_000 }), null);
  const tokens = requestTooLargeMessage("anthropic", { requestBytes: 1_000, characters: 1_000_000 * CHARACTERS_PER_TOKEN + 3, outputTokens: 32_000 }) ?? "";
  assert.match(tokens, /about 1,000,001 tokens; the model reads up to 968,000 in one request with 32,000 kept for its answer\. Remove a source, or paste a shorter text/);
  const bytes = requestTooLargeMessage("anthropic", { requestBytes: 131_200_000, characters: 10, outputTokens: 32_000 }) ?? "";
  assert.match(bytes, /This request is 131\.2 MB; Claude accepts requests of up to 128 MB\./);
});

test("limits: OpenAI documents no text limit the app checks; the mock never refuses", () => {
  // OpenAI: the offered models' maximum input, 922,000 tokens; no byte limit for text; the output room is not counted.
  assert.equal(PROVIDER_REQUEST_LIMITS.openai.contextTokens, 922_000);
  assert.equal(requestTooLargeMessage("openai", { requestBytes: 500_000_000, characters: 922_000 * CHARACTERS_PER_TOKEN, outputTokens: 128_000 }), null);
  assert.match(requestTooLargeMessage("openai", { requestBytes: 1_000, characters: 922_000 * CHARACTERS_PER_TOKEN + 3, outputTokens: 0 }) ?? "", /922,000 in one request\./);
  assert.ok(isContextOverflow("400 This model's maximum context length is 1050000 tokens (context_length_exceeded)"));
  assert.ok(isContextOverflow("prompt is too long: 1012345 tokens > 1000000 maximum"));
  assert.ok(!isContextOverflow("Invalid value for 'reasoning.effort'"));
  assert.equal(requestTooLargeMessage("mock", { requestBytes: 1e12, characters: 1e12, outputTokens: 0 }), null);
  assert.match(providerTooLargeMessage("openai"), /refused as too large/);
});
