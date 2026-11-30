import assert from "node:assert/strict";
import { test } from "node:test";
import { CHARACTERS_PER_TOKEN, measureRequest, PROVIDER_REQUEST_LIMITS, providerTooLargeMessage, requestTooLargeMessage } from "../src/lib/limits.ts";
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
  assert.equal(requestTooLargeMessage("anthropic", { requestBytes: 1_000, characters: 1_000_000 * CHARACTERS_PER_TOKEN }), null);
  const tokens = requestTooLargeMessage("anthropic", { requestBytes: 1_000, characters: 1_000_000 * CHARACTERS_PER_TOKEN + 3 }) ?? "";
  assert.match(tokens, /about 1,000,001 tokens; the model reads up to 1,000,000 in one request\. Remove a source, or paste a shorter text/);
  const bytes = requestTooLargeMessage("anthropic", { requestBytes: 131_200_000, characters: 10 }) ?? "";
  assert.match(bytes, /This request is 131\.2 MB; Claude accepts requests of up to 128 MB\./);
});

test("limits: OpenAI documents no text limit the app checks; the mock never refuses", () => {
  assert.equal(requestTooLargeMessage("openai", { requestBytes: 500_000_000, characters: 500_000_000 }), null);
  assert.equal(requestTooLargeMessage("mock", { requestBytes: 1e12, characters: 1e12 }), null);
  assert.match(providerTooLargeMessage("openai"), /refused as too large/);
});
