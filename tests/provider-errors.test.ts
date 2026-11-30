import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { toProviderError as anthropicError } from "../src/lib/providers/anthropic.ts";
import { toProviderError as openaiError } from "../src/lib/providers/openai.ts";

const headers = new Headers();

test("Claude 413 request_too_large: the size limit and what to do", () => {
  const error = anthropicError(
    Anthropic.APIError.generate(413, { type: "error", error: { type: "request_too_large", message: "Request exceeds the maximum size" } }, undefined, headers),
  );
  assert.equal(error?.code, "request_too_large");
  assert.match(error?.message ?? "", /128 MB/);
  assert.match(error?.message ?? "", /Remove a source, or paste a shorter text/);
});

test("other Claude 400s still pass Claude's message on", () => {
  const error = anthropicError(
    Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message: "max_tokens: too large" } }, undefined, headers),
  );
  assert.equal(error?.code, "bad_request");
  assert.match(error?.message ?? "", /max_tokens: too large/);
});

test("OpenAI 413: the request is refused as too large, and what to do", () => {
  const error = openaiError(OpenAI.APIError.generate(413, { error: { message: "Request too large" } }, undefined, headers));
  assert.equal(error?.code, "request_too_large");
  assert.match(error?.message ?? "", /refused as too large/);
  assert.match(error?.message ?? "", /Remove a source, or paste a shorter text/);
});
