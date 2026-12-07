/*
 * What a failed AI request means for her, by kind (owner's decision T11). The screen says
 * the failure in a sentence of her language and what to do; the provider's own text, in
 * English, is only under "Technical details". No React here, so tests/ai-errors.test.ts
 * can check that every error code the app makes has its kind.
 */

export const AI_ERROR_KINDS = ["signIn", "plan", "connection", "busy", "limit", "tooLarge", "notAllowed", "refused", "caseFiles", "appFiles", "rawText", "privacy", "pdfNotRead", "notSent", "notReviewed", "updating", "other"] as const;
export type AiErrorKind = (typeof AI_ERROR_KINDS)[number];

/**
 * Every code a failed request can carry (src/lib/providers/*.ts with OpenAI's ChatGPT
 * table, src/lib/generate.ts, src/main/), with its kind. A code missing here reads as
 * "other"; tests/ai-errors.test.ts reads the error tables and the source, so a new code
 * without a kind fails it. Each sentence says only what the code tells us.
 */
export const AI_ERROR_CODES: Record<string, AiErrorKind> = {
  // The saved sign-in or key no longer works, or the sign-in did not allow plan use: sign in or connect again in Settings.
  invalid_key: "signIn",
  chatgpt_signed_out: "signIn",
  chatgpt_not_authorized: "signIn",
  unsupported_credential: "signIn",
  // ChatGPT refused the account's plan: a paid plan may be needed; another account or Claude in Settings.
  chatgpt_not_eligible: "plan",
  chatgpt_not_allowed: "plan",
  // The provider could not be reached, or the connection dropped.
  connection_failed: "connection",
  timeout: "connection",
  stream_error: "connection",
  // The provider is busy just now: wait a few minutes.
  chatgpt_unavailable: "busy",
  provider_unavailable: "busy",
  // A usage limit (the plan's, or a key's rate or quota): wait a while, check the usage, or use the other AI.
  rate_limited: "limit",
  chatgpt_usage_limit: "limit",
  quota_exceeded: "limit",
  // The case's documents are too large to send together.
  request_too_large: "tooLarge",
  too_many_pdf_pages: "tooLarge",
  // An API key not allowed to use the model: another model or the other AI.
  forbidden: "notAllowed",
  model_not_found: "notAllowed",
  // The provider refused this request. Another try can pass; if it happens again, the other AI.
  bad_request: "refused",
  // The case's documents could not be read before sending (a section, or the case map's draft).
  prepare_failed: "caseFiles",
  case_unavailable: "caseFiles",
  // "Use only this document" on a document that was removed from the case meanwhile (item 153, PR 2).
  source_unavailable: "caseFiles",
  // A part of the case map the AI refused to write (item 153, PR 2): as any refusal.
  refused: "refused",
  // Nothing was sent because the client's details could not be hidden first (T9, PR 4; fail closed, item 62 decision 7):
  // a text that looks raw or encoded, which she pastes again as normal text; de-identification failing or timing out;
  // a PDF that has not been read.
  raw_input: "rawText",
  deidentify_failed: "privacy",
  pdf_not_read: "pdfNotRead",
  // Nothing was sent from the screen before sending (T9, PR 5): she cancelled it, or changed what is hidden while the app waited
  // to send its own request; "prepare_again" never reaches the screen (the request is prepared again at once).
  send_cancelled: "notSent",
  sheet_changed: "notSent",
  prepare_again: "notSent",
  // A request that did not come through the screen before sending (a path that skipped it): nothing was sent, as when hiding fails.
  not_reviewed: "notReviewed",
  // The app is closing to install an update ("Actualizar ahora"): nothing was sent; it starts again on the new version.
  app_updating: "updating",
  // A "Cambio" on a plan item that is no longer in the plan (another version is shown).
  item_not_found: "caseFiles",
  // A "Cambio" on an item she edited or decided while it ran (her edit wins), and a review of an empty plan: the plan screen says these in its own words.
  item_changed: "other",
  accepted_meanwhile: "other",
  nothing_to_review: "other",
  // The app's own writing rules could not be loaded.
  rules_error: "appFiles",
  // Anything else: try again in a moment. The case map's draft: an answer cut short, or one it could not read even after asking again.
  bad_response: "other",
  incomplete: "other",
  unreadable_answer: "other",
  provider_error: "other",
  internal_error: "other",
  blocked_endpoint: "other",
  blocked_redirect: "other",
  cancelled: "other",
  chatgpt_unsupported: "other",
};

/**
 * The sentence for a request that sent nothing because the client's details could not be hidden first (raw text, a failure, a
 * PDF not read), or null for any other failure: what a failed review or consistency check says about why (review r1 of PR 4, S4).
 */
export function failedClosedKind(code: string | null | undefined): Extract<AiErrorKind, "rawText" | "privacy" | "pdfNotRead" | "notSent" | "notReviewed"> | null {
  const kind = code ? aiErrorKind(code) : null;
  return kind === "rawText" || kind === "privacy" || kind === "pdfNotRead" || kind === "notSent" || kind === "notReviewed" ? kind : null;
}

export function aiErrorKind(code: string): AiErrorKind {
  return Object.hasOwn(AI_ERROR_CODES, code) ? AI_ERROR_CODES[code] : "other";
}

/** The kinds whose way out is in Settings, so the message links there. */
export function aiErrorNeedsSettings(kind: AiErrorKind): boolean {
  return kind === "signIn" || kind === "plan" || kind === "notAllowed";
}

/**
 * Whether sending the same request again can work, so "Try again" is offered (UX-2 follow-up,
 * in UX-3): not when the way out is in Settings (a key or plan refused, a model not allowed),
 * the documents are too large together, or the app's own rules are missing. A request the
 * provider refused is offered again: one refusal is often not repeated, and its sentence says
 * what to do if it is (UX-3 review round 1, B1).
 */
export function aiErrorCanRetry(kind: AiErrorKind): boolean {
  return kind === "connection" || kind === "busy" || kind === "limit" || kind === "refused" || kind === "caseFiles" || kind === "privacy" || kind === "pdfNotRead" || kind === "notSent" || kind === "notReviewed" || kind === "other";
}
