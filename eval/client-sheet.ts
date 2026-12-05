import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import type { AbaApi } from "../src/shared/api.ts";

/*
 * The invented fixture cases' client sheets (T9, PR 4): each case.json holds one ("clientSheet", invented data only), and the
 * harnesses (pnpm eval, eval-plan, map-verify, plan-verify) give it to the case through window.aba, as the BCBA fills in the form, so
 * every request of a run is de-identified as the BCBA's are.
 */

/** The fixture case's sheet, from its case.json; null when it has none. */
export function fixtureSheet(caseFolder: string): ClientSheet | null {
  const json = JSON.parse(readFileSync(path.join(caseFolder, "case.json"), "utf8")) as { clientSheet?: ClientSheet };
  return json.clientSheet ?? null;
}

/** Saves the sheet into the case through window.aba; throws when the app refuses it. */
export async function saveFixtureSheet(page: Page, caseId: string, sheet: ClientSheet): Promise<void> {
  const input = JSON.stringify({ caseId, sheet: JSON.stringify(sheet) });
  const result = (await page.evaluate(`(async (input) => { const api = globalThis.aba; return api.saveClientSheet(input.caseId, input.sheet); })(${input})`)) as Awaited<ReturnType<AbaApi["saveClientSheet"]>>;
  if (result.outcome !== "saved") throw new Error("the client sheet was not saved (" + result.outcome + ").");
}
