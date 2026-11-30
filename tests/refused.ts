import { looksRawOrEncoded } from "../src/main/deidentify/raw-input.ts";

/*
 * The input boundary (review round 16, part 2): text that looks raw or encoded is refused, never sent, so it cannot leak. The
 * earlier rounds' tests skip such inputs as refused; tests/deidentify-raw-input.test.ts proves each family is refused.
 */

/** Inputs the boundary refused in the tests that ran so far. */
export const refusedInputs: string[] = [];

/** Whether de-identification refuses `text` (it would throw a RawInputError); recorded in refusedInputs. */
export function refusedInput(text: string): boolean {
  const raw = looksRawOrEncoded(text.normalize("NFC")).raw;
  if (raw) refusedInputs.push(text);
  return raw;
}
