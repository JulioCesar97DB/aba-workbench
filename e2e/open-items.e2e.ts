import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newCaseData, serializeCaseFile, type CaseData } from "../src/main/case-file.ts";
import type { StoredCaseMap } from "../src/main/case-map.ts";
import { defaultCasesFolder, expect, firstScreen, goTo, test } from "./app.ts";

/*
 * The case map's open items as questions she answers (item 155): grouped, the most important
 * first, with how many are left; a name answered with a button updates the client sheet; a
 * date typed in one line becomes the map's value, hers; "Doesn't apply" and "I'll check
 * later"; an item from before (no question, no group) still shows. Invented case only.
 * With ABA_SCREENSHOTS set to a folder, it saves screenshots of the new screen there.
 */

const CASE = { id: "5d7e9f1a-2b3c-4d5e-8f6a-7b8c9d0e1f2a", label: "Invented open items case" };
const T = "2026-12-04T09:00:00.000Z";
const src = (value: string) => ({ value, refs: [{ kind: "app" }], origin: "extracted", check: "the documents disagree" });
const shots = process.env.ABA_SCREENSHOTS;

function caseData(): CaseData {
  const base = newCaseData({ id: CASE.id, label: CASE.label, clientAge: { years: 5, months: 2 }, now: new Date(T) });
  const open = (id: string, extra: Record<string, unknown>) => ({ id, kind: "check", text: "", itemRef: null, homeSection: null, status: "open", ...extra });
  const items = [
    open("oi-1", {
      question: "Which first name is right for the client?",
      text: "The referral says Matías; the evaluation and the school report say Mateo. Check the client's identity and the order of the names before drafting.",
      choices: ["Mateo", "Matías"],
      group: "answer-now",
      weight: "blocks",
      homeSection: 1,
      itemRef: { part: "client-sheet", itemId: "client", field: "firstName" },
    }),
    open("oi-2", {
      question: "When was the evaluation done?",
      text: "The evaluation's cover says 05/14/2026; its signature page says 05/21/2026.",
      group: "answer-now",
      weight: "changes",
      homeSection: 4,
      itemRef: { part: "client", itemId: "client", field: "evaluationDate" },
    }),
    open("oi-3", { kind: "missing", question: "Is there a physician order for ABA?", text: "No physician order is among the documents; Medical Necessity needs it.", group: "missing-document", weight: "blocks", homeSection: 4 }),
    // An item from before item 155: no question, no group; it shows its text, and "missing" puts it with the missing documents.
    open("oi-4", { kind: "missing", text: "No CDE date in the documents. Section 2 lists each document with its date.", homeSection: 2 }),
    open("oi-5", { question: "Does the payer cover parent training on weekends?", text: "The mother can only attend on Saturdays.", group: "check-outside", weight: "changes", homeSection: 16 }),
    open("oi-6", { question: "Is the school schedule still half days?", text: "", group: "answer-now", weight: "detail" }),
  ];
  const caseMap: StoredCaseMap = {
    parts: {
      client: { currentVersion: 1, approvedVersion: null, versions: [{ number: 1, kind: "ai", createdAt: T, extraction: "ex-1", content: { items: [{ id: "client", evaluationDate: src("05/14/2026") }] } }] },
      openItems: { currentVersion: 1, approvedVersion: null, versions: [{ number: 1, kind: "ai", createdAt: T, extraction: "ex-1", content: { items } }] },
    },
  };
  return {
    ...base,
    caseMap,
    clientSheet: { sheet: { client: { firstName: "Mateo", lastName: "Ficticio", nicknames: ["Teo"] } }, updatedAt: T, history: [] },
  } as CaseData;
}

test("open items: grouped questions she answers with a button, a line, Doesn't apply or later; the answers reach the map and the client sheet", async ({ launch, home }) => {
  const folder = path.join(defaultCasesFolder(home), CASE.label);
  mkdirSync(folder, { recursive: true });
  const caseFile = path.join(folder, "aba-case.json");
  writeFileSync(caseFile, serializeCaseFile(caseData()));
  const read = () => JSON.parse(readFileSync(caseFile, "utf8"));
  const openItems = () => read().caseMap.parts.openItems.versions.at(-1).content.items as Array<Record<string, unknown>>;

  const page = await firstScreen(await launch());
  await page.setViewportSize({ width: 1280, height: 1000 });
  await goTo(page, `/cases/${CASE.id}/case-map?part=openItems`);
  const board = page.getByTestId("open-items");
  await expect(page.getByTestId("open-items-left")).toHaveText("6 questions left");
  await expect(page.getByTestId("open-group-answer-now").getByRole("heading")).toHaveText("Answer now");
  await expect(page.getByTestId("open-group-missing-document").getByRole("heading")).toHaveText("A document is missing");
  await expect(page.getByTestId("open-group-check-outside").getByRole("heading")).toHaveText("Check outside the app");
  // The most important first: what blocks the report, then what changes it, then the details.
  await expect(page.getByTestId("open-group-answer-now").getByTestId("open-item").first()).toContainText("Which first name is right for the client?");
  await expect(page.getByTestId("open-group-answer-now").getByTestId("open-item").last()).toContainText("Is the school schedule still half days?");
  // The item from before shows its first sentence as its question, the rest under Details.
  await expect(page.getByTestId("open-group-missing-document")).toContainText("No CDE date in the documents.");
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(shots, "open-items-1-board.png"), fullPage: true }));

  // The details on demand.
  const nameCard = page.getByRole("article", { name: "Which first name is right for the client?" });
  await nameCard.getByText("Details", { exact: true }).click();
  await expect(nameCard).toContainText("The referral says Matías");
  await expect(nameCard).toContainText("Your answer updates the client's first name in the client details");
  if (shots) await nameCard.screenshot({ path: path.join(shots, "open-items-2-question.png") });

  // A name, with a button: the item is closed, hers, and the client sheet takes it, the other name hidden too.
  await nameCard.getByRole("button", { name: "Matías" }).click();
  // A name changes the client details: one line says so first, and nothing is saved until you confirm (M1).
  await expect(nameCard.getByTestId("open-item-confirm")).toContainText("The client's first name becomes Matías in the client details");
  expect(read().clientSheet.sheet.client.firstName).toBe("Mateo");
  if (shots) await nameCard.screenshot({ path: path.join(shots, "open-items-5-confirm-name.png") });
  await nameCard.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("open-items-left")).toHaveText("5 questions left");
  await expect.poll(() => openItems().find((item) => item.id === "oi-1")?.status).toBe("resolved");
  expect(read().clientSheet.sheet.client).toEqual({ firstName: "Matías", lastName: "Ficticio", nicknames: ["Teo", "Mateo"] });

  // A date, typed in one line: the map's value becomes hers.
  const dateCard = page.getByRole("article", { name: "When was the evaluation done?" });
  // The box stops at what the evaluation date holds, 40 characters (M2).
  await expect(dateCard.getByRole("textbox", { name: "Your answer" })).toHaveAttribute("maxlength", "40");
  await dateCard.getByRole("textbox", { name: "Your answer" }).fill("05/21/2026");
  await dateCard.getByRole("button", { name: "Save answer" }).click();
  await expect.poll(() => read().caseMap.parts.client.versions.at(-1).content.items[0].evaluationDate.value).toBe("05/21/2026");
  expect(read().caseMap.parts.client.versions.at(-1).content.items[0].evaluationDate.origin).toBe("her");

  // Doesn't apply, and later.
  await page.getByRole("article", { name: "Is the school schedule still half days?" }).getByRole("button", { name: "Doesn't apply" }).click();
  await expect.poll(() => openItems().find((item) => item.id === "oi-6")?.status).toBe("dismissed");
  await page.getByRole("article", { name: "Does the payer cover parent training on weekends?" }).getByRole("button", { name: "I'll check later" }).click();
  await expect(page.getByRole("article", { name: "Does the payer cover parent training on weekends?" })).toContainText("Checking later");
  await expect(page.getByTestId("open-items-left")).toHaveText("3 questions left");
  await expect(page.getByRole("progressbar", { name: "Questions answered" })).toHaveAttribute("aria-valuenow", "3");
  await page.getByTestId("open-items-done").getByText("3 answered").click();
  await expect(page.getByTestId("open-items-done")).toContainText("Your answer: Matías");  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(shots, "open-items-3-progress.png"), fullPage: true }));

  // Every one answered: the empty state.
  for (const question of ["Is there a physician order for ABA?", "No CDE date in the documents.", "Does the payer cover parent training on weekends?"]) {
    await board.getByRole("article", { name: question }).getByRole("button", { name: "Doesn't apply" }).click();
  }
  await expect(page.getByTestId("open-items-empty")).toContainText("All done");
  await expect(page.getByTestId("open-items-left")).toHaveText("Nothing left to answer");
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(shots, "open-items-4-all-done.png"), fullPage: true }));
});
