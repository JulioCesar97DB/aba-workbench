/*
 * The HBI intro the BCBA confirmed (D16) lives in instructions.json, outside every case, and is read
 * asynchronously; a case's plan summary (planSummaryOf, sync) needs it to say whether the intro field is
 * copied as it is now (item 178). The instructions store keeps it here each time it reads or saves the
 * plan's instructions, and the app reads them once before its first window.
 */

let confirmed: string | null = null;

/** The intro as last read or saved; null while it is our draft. */
export function confirmedHbiIntro(): string | null {
  return confirmed;
}

export function rememberHbiIntro(text: string | null | undefined): void {
  confirmed = text?.trim() || null;
}
