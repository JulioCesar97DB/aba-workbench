import { expect, type Page } from "@playwright/test";
import { PLAN_CASE } from "./plan-fixture.ts";

/*
 * The Plan step's main flows (PR 1, by hand), written once and driven by the window tests
 * (plan.e2e.ts, in CI) and by the headless check the worker uses to take screenshots
 * without a window. Invented case only (plan-fixture.ts).
 */

export interface PlanFlowDeps {
  /** Shows a screen by its address (the part after #). */
  goTo: (address: string) => Promise<void>;
  /** The case's data file as saved now. */
  caseData: () => Record<string, unknown> & { caseMap?: { parts: Record<string, { versions: Array<{ kind: string; content: { items: Array<Record<string, unknown>> } }>; currentVersion: number }>; planCopied?: Record<string, unknown> } };
  /** What the clipboard holds. */
  clipboard: () => Promise<string>;
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const PLAN = `/cases/${PLAN_CASE.id}/interventions`;
const card = (page: Page, id: string) => page.locator(`[data-testid="plan-item"][data-item="${id}"]`);
const tabs = (page: Page) => page.getByRole("navigation", { name: "Parts of the plan" });

function itemOf(deps: PlanFlowDeps, part: string, id: string): Record<string, unknown> | undefined {
  const stored = deps.caseData().caseMap?.parts[part];
  const current = stored?.versions.find((version) => (version as unknown as { number: number }).number === stored.currentVersion) ?? stored?.versions.at(-1);
  return current?.content.items.find((item) => item.id === id);
}

/** A plan part's items as saved now. */
function planItems(deps: PlanFlowDeps, part: string): Array<Record<string, unknown>> {
  const stored = deps.caseData().caseMap?.parts[part];
  const current = stored?.versions.find((version) => (version as unknown as { number: number }).number === stored.currentVersion) ?? stored?.versions.at(-1);
  return current?.content.items ?? [];
}

/** The AI's proposals (as PR 2 will write them) decided by hand: the blocks, accept, edit, reject and recover, "Aceptar lo que queda", the checks, and copy with its marks. */
export async function proposalsFlow(page: Page, deps: PlanFlowDeps): Promise<void> {
  await deps.goTo(`${PLAN}?view=fn:escape`);
  await expect(heading(page)).toHaveText("Escape");
  // The blocks come from the map's functions, in her order; a behavior is in every block of its functions.
  // Every function has its tab; one with no behavior is dashed ("no behaviors").
  await expect(tabs(page).getByRole("button")).toHaveText([/^Tangiblesno behaviors/, /^Attention/, /^Escape/, /^Sensory/, /^Automatic Reinforcementno behaviors/, /^Programs/, /^Interventions glossary/, /^Caregiver goals/, /^ABC examples/, /^Weekly baseline and STO#1/, /^Before QA/, /^Copy for ABA Matrix/]);
  // T6: the ABC examples, by behavior of the approved map; with none, each says so and the AI can propose them.
  await tabs(page).getByRole("button", { name: /^ABC examples/ }).click();
  await expect(page.getByTestId("plan-abc-behavior").filter({ hasText: "Physical aggression" })).toContainText("No example yet: Assessments Conducted will mark it missing.");
  await expect(page.getByTestId("plan-abc-propose")).toBeVisible();
  await tabs(page).getByRole("button", { name: /^Escape/ }).click();
  await expect(page.getByTestId("plan-block-behaviors")).toHaveText("Non-compliant behavior · Physical aggression · Elopement");
  await expect(page.getByTestId("plan-view-count")).toHaveText("0 of 6 decided");
  // The clash of her definition at 5 s with a prompt at 3 s, on the item itself.
  await expect(card(page, "stg-1").getByTestId("plan-item-findings")).toContainText("Non-compliant behavior is counted when it does not start within 5 s");

  // Accept one: a decision is an edit, in a new version; the AI's version keeps the proposal.
  await card(page, "stg-2").getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card(page, "stg-2")).toHaveAttribute("data-decision", "accepted");
  // The button she pressed is gone: the focus is on the item, not back at the top.
  await expect(card(page, "stg-2").getByRole("heading")).toBeFocused();
  await expect.poll(() => itemOf(deps, "strategies", "stg-2")?.decision).toBe("accepted");
  expect(deps.caseData().caseMap!.parts.strategies.versions[0].content.items[1].decision).toBe("proposed");

  // Edit one: it becomes hers and accepted, "Corrected by you"; the clash goes once her wait is 5 s.
  await card(page, "stg-1").getByRole("button", { name: "Edit", exact: true }).click();
  const form = card(page, "stg-1").getByTestId("plan-form");
  // The form takes the focus on its first field.
  await expect(form.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
  await form.getByRole("textbox", { name: "Value 1", exact: true }).fill("5");
  await form.getByRole("button", { name: "Done", exact: true }).click();
  await expect(card(page, "stg-1").getByRole("heading")).toBeFocused();
  await expect(card(page, "stg-1")).toHaveAttribute("data-decision", "corrected");
  await expect(card(page, "stg-1").getByTestId("plan-item-findings")).toHaveCount(0);
  await expect.poll(() => (itemOf(deps, "strategies", "stg-1")?.parameters as Array<{ value: { value: string; origin: string } }> | undefined)?.[0]?.value).toEqual({ value: "5", refs: [{ kind: "her" }], origin: "her", check: null });

  // Reject one: it goes under "Rejected (1)"; Recover brings it back undecided.
  await card(page, "stg-3").getByRole("button", { name: "Reject", exact: true }).click();
  const rejected = page.getByTestId("plan-rejected");
  await expect(rejected).toContainText("Rejected (1)");
  await expect(rejected.locator("summary")).toBeFocused();
  await page.keyboard.press("Enter");
  await card(page, "stg-3").getByRole("button", { name: "Recover", exact: true }).click();
  await expect(page.getByTestId("plan-rejected")).toHaveCount(0);
  await expect(card(page, "stg-3").getByRole("heading")).toBeFocused();
  await expect(card(page, "stg-3")).toHaveAttribute("data-decision", "proposed");

  // Reject it again, then "Accept what is left": it stays rejected.
  await card(page, "stg-3").getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByTestId("plan-accept-rest").click();
  await expect(page.getByTestId("plan-view-count")).toHaveText("6 of 6 decided");
  await expect(page.getByTestId("plan-accept-rest")).toHaveCount(0);
  await expect.poll(() => itemOf(deps, "programs", "prg-1")?.decision).toBe("accepted");
  expect(itemOf(deps, "strategies", "stg-3")?.decision).toBe("rejected");
  // The sidebar counts the plan's items decided.
  await expect(page.getByRole("navigation", { name: "Steps of the case" }).getByRole("link", { name: /Plan/ })).toContainText("6/13");

  // Before QA: every check together; See opens the item's view.
  await tabs(page).getByRole("button", { name: /^Before QA/ }).click();
  await expect(heading(page)).toHaveText("Before QA");
  await expect(page.locator('[data-testid="plan-finding"][data-kind="aversive"]')).toContainText("planned ignoring");
  await expect(page.locator('[data-testid="plan-finding"][data-kind="no-equivalent-replacement"]')).toContainText("Attention has no equivalent replacement");
  await expect(page.locator('[data-testid="plan-finding"][data-kind="prompt-before-latency"]')).toHaveCount(0);
  await page.locator('[data-testid="plan-finding"][data-kind="aversive"]').getByRole("button", { name: "See" }).click();
  await expect(heading(page)).toHaveText("Attention");

  // Copy for ABA Matrix: only what she accepted, field by field, marked once copied.
  await tabs(page).getByRole("button", { name: /^Copy for ABA Matrix/ }).click();
  await expect(heading(page)).toHaveText("Copy for ABA Matrix");
  // One row per program and block, as mockup 07; a block opens on its fields.
  await expect(page.locator('[data-group="prg-1"]')).toContainText("Requesting a break6 fields");
  await page.locator('[data-group="hbi:escape"]').click();
  const field = page.locator('[data-field="hbi:escape:preventive"]');
  await field.click();
  await expect(page.getByTestId("plan-copy-text")).toHaveText("Effective instruction delivery\nScheduled breaks");
  await page.getByTestId("plan-copy-field").click();
  await expect.poll(() => deps.clipboard()).toBe("Effective instruction delivery\nScheduled breaks");
  await expect(field.getByTestId("plan-copied")).toBeVisible();
  await expect.poll(() => Object.keys(deps.caseData().caseMap?.planCopied ?? {})).toContain("hbi:escape:preventive");
  await page.getByTestId("plan-copy-block").click();
  await expect.poll(() => deps.clipboard()).toMatch(/^Behaviors:\nNon-compliant behavior, Physical aggression, Elopement\n\nPreventive Strategies:\nEffective instruction delivery\nScheduled breaks\n\nReplacement Skills:\nRequesting a break\n\nManagement Strategies:\nPositive:/);

  // A change to a copied field takes its mark away.
  await deps.goTo(`${PLAN}?view=fn:escape`);
  await card(page, "stg-2").getByRole("button", { name: "Edit", exact: true }).click();
  await card(page, "stg-2").getByRole("textbox", { name: "Name", exact: true }).fill("Scheduled breaks during table work");
  await card(page, "stg-2").getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(() => (itemOf(deps, "strategies", "stg-2")?.name as { value: string } | undefined)?.value).toBe("Scheduled breaks during table work");
  await tabs(page).getByRole("button", { name: /^Copy for ABA Matrix/ }).click();
  await page.locator('[data-group="hbi:escape"]').click();
  await expect(page.locator('[data-field="hbi:escape:preventive"]').getByTestId("plan-copied")).toHaveCount(0);
  await expect(page.locator('[data-field="hbi:escape:behaviors"]').getByTestId("plan-copied")).toBeVisible();

  // Review and copy (T5): the 22 sections of ABA Matrix in order, the same fields under theirs, with the same marks.
  await deps.goTo(`/cases/${PLAN_CASE.id}/review`);
  const matrix = page.getByTestId("review-list");
  await expect(matrix.locator("[data-matrix]")).toHaveCount(22);
  const hbi = matrix.locator('[data-matrix="14"]');
  await expect(hbi).toContainText("Hypothesis Based Interventions");
  await expect(hbi.locator('[data-field="hbi:escape:behaviors"]').getByTestId("plan-copied")).toBeVisible();
  // A behavior's Name, copied from here as plain text, and marked.
  const behavior = matrix.locator('[data-matrix="10"] [data-group^="s10:"]').first();
  const name = behavior.locator('[data-field$=":name"]');
  const label = (await behavior.locator("span[lang='en']").first().textContent())?.trim() ?? "";
  // Each field shows the text it copies (item 178).
  await expect(name.getByTestId("field-text")).toHaveText(label);
  await name.getByRole("button", { name: /^Copy / }).click();
  await expect.poll(() => deps.clipboard()).toBe(label);
  await expect(name.getByTestId("plan-copied")).toBeVisible();
  // Said in the screen's live region, as a section's copy is (review of T5, S2).
  await expect(page.getByTestId("review-announcer")).toHaveText(/^Copied/);
  await expect(behavior.locator('[data-field$=":topography"]')).toBeVisible();
  // What ABA Matrix has as boxes or template: what to tick, or nothing to write.
  await expect(matrix.locator('[data-matrix="13"] [data-note="functionsTick"]').first()).toContainText("tick");
  await expect(matrix.locator('[data-matrix="20"] [data-note="crisisBlocks"]')).toBeVisible();
  await expect(matrix.locator('[data-matrix="22"]')).toContainText("nothing to write");
  // Item 178: each behavior's Status to select; 5's medications from the case map (none here: where to add them); the tables you fill in 13, 18 and 21.
  await expect(behavior).toContainText("Status (select):Ongoing");
  const diagnosis = matrix.locator('[data-matrix="5"]');
  await expect(diagnosis.locator('[data-note="diagnosis"]')).toContainText("the agency fills it in");
  await expect(diagnosis).toContainText("The case map has no medications.");
  await expect(diagnosis.getByRole("link", { name: "Go to the case map" })).toBeVisible();
  for (const note of ["observationTable", "preferenceTable"]) await expect(matrix.locator(`[data-matrix="13"] [data-note="${note}"]`)).toBeVisible();
  await expect(matrix.locator('[data-matrix="13"] [data-note^="tools"]')).toContainText("Tools list");
  await expect(matrix.locator('[data-matrix="18"] [data-note="dischargePhases"]')).toContainText("proposes no hours");
  await expect(matrix.locator('[data-matrix="21"] [data-note="servicesTable"]')).toContainText("never proposes hours or units");
  await expect(matrix.locator('[data-matrix="21"] [data-note="weeklySchedule"]')).toBeVisible();
  // Plan items still undecided are never copied: said here, with the way to the Plan (item 178).
  const undecided = ["strategies", "interventions", "programs", "glossary", "caregiverGoals"].reduce((sum, part) => sum + (planItems(deps, part).filter((item) => item.decision !== "accepted" && item.decision !== "rejected").length), 0);
  await expect(page.getByTestId("review-undecided")).toHaveCount(undecided > 0 ? 1 : 0);
  // The progress counts the sections and the fields (item 178).
  await expect(page.getByTestId("review-progress-all")).toHaveText(/^\d+ of \d+ copied$/);
  await expect(page.getByTestId("fields-progress")).toBeVisible();

  // Read all: the fields too, under their sections, in ABA Matrix's order (item 178).
  await page.getByTestId("read-all").click();
  await expect(page.locator("article")).toHaveCount(22);
  await expect(page.locator('article[data-matrix="14"] [data-field="hbi:escape:behaviors"]')).toContainText("Non-compliant behavior");
  await expect(page.locator('article[data-matrix="10"] [data-field$=":name"]').first()).toContainText(label);
}

/** An empty plan, written by hand: the two ways, her weekly hours and the count, a strategy, a program with its computed baseline and mastery. */
export async function byHandFlow(page: Page, deps: PlanFlowDeps): Promise<void> {
  await deps.goTo(PLAN);
  await expect(heading(page)).toHaveText("Plan");
  await expect(page.getByRole("heading", { name: "Start your plan" })).toBeVisible();
  // The AI's way (PR 2), Beta; with no AI connected it waits and says how to connect one.
  await expect(page.getByTestId("plan-ai-propose")).toHaveText("Propose the plan with the AI");
  await expect(page.getByTestId("plan-ai-propose")).toBeDisabled();
  await expect(page.getByText("Connect ChatGPT or Claude so the AI can propose the plan.")).toBeVisible();
  // No hours yet: the app counts 30 and says so; her hours give the count by her rule.
  await expect(page.getByTestId("plan-target")).toContainText("~30");
  await page.getByLabel("Weekly hours of direct therapy (97153)").fill("20");
  await expect(page.getByTestId("plan-target")).toContainText("~20");
  await expect.poll(() => (itemOf(deps, "planInputs", "plan")?.weeklyHours as { value: string } | undefined)?.value).toBe("20");

  await page.getByRole("button", { name: "Start with Attention" }).click();
  await expect(heading(page)).toHaveText("Attention");
  await page.getByRole("button", { name: "Add a preventive strategy" }).click();
  const form = page.getByTestId("plan-form");
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Noncontingent attention");
  await expect.poll(() => (itemOf(deps, "strategies", "stg-1")?.name as { value: string } | undefined)?.value).toBe("Noncontingent attention");
  const stored = itemOf(deps, "strategies", "stg-1")!;
  expect([stored.decision, stored.by, stored.functions]).toEqual(["accepted", "her", ["attention"]]);
  await form.getByRole("button", { name: "Done", exact: true }).click();
  await expect(card(page, "stg-1")).toHaveAttribute("data-decision", "hers");
  // Its management entry: the block lists each behavior without one.
  await expect(page.getByTestId("plan-missing-entry")).toHaveCount(2);

  await tabs(page).getByRole("button", { name: /^Programs/ }).click();
  await page.getByRole("button", { name: "Add a skill program" }).click();
  const program = page.getByTestId("plan-form");
  await program.getByRole("textbox", { name: "Title", exact: true }).fill("Tacting colors");
  await program.getByRole("button", { name: "Add a session" }).click();
  await program.getByRole("button", { name: "Add a session" }).click();
  await program.getByRole("textbox", { name: "Correct 1", exact: true }).fill("3");
  await program.getByRole("textbox", { name: "Correct 2", exact: true }).fill("4");
  await program.getByRole("button", { name: "Done", exact: true }).click();
  // 30% and 40%: a mean of 35%, rounded to the nearest 10%.
  await expect(page.getByTestId("plan-baseline")).toContainText("A baseline of 40%.");
  await expect(page.getByTestId("plan-mastery")).toContainText("Mastery criterion: 90%");
  await expect(page.getByTestId("plan-program-count")).toHaveText("Programs · 1 of ~20");
}

/** T7: each behavior's weekly baseline and STO#1, proposed by code, accepted or corrected, the agency's step, her period, and their copy fields. */
export async function weeklyFlow(page: Page, deps: PlanFlowDeps): Promise<void> {
  await deps.goTo(`${PLAN}?view=baseline`);
  await expect(heading(page)).toHaveText("Weekly baseline and STO#1");
  const mouthing = page.locator('[data-behavior="beh-5"]');
  // 4, 6 and 5 a session: a mean of 5, 25 a week; each point is its session x 5; STO#1 is 25 - 5.
  await expect(mouthing.getByTestId("line-weekly")).toContainText("the mean of the three sessions × 5");
  await expect(mouthing.getByTestId("goal-weekly")).toHaveAttribute("placeholder", "25");
  await expect(mouthing.getByTestId("goal-sto1")).toHaveAttribute("placeholder", "20");
  await expect(mouthing.getByTestId("goal-point2")).toHaveAttribute("placeholder", "30");
  await mouthing.getByTestId("accept-weekly").click();
  await expect(mouthing.getByTestId("goal-weekly")).toHaveValue("25");
  await mouthing.getByTestId("accept-points").click();
  await mouthing.getByTestId("goal-period").fill("12 weeks");
  await mouthing.getByTestId("goal-period").blur();
  const goal = () => deps.caseData().caseMap?.parts.behaviorGoals?.versions.at(-1)?.content.items.find((item) => item.behaviorId === "beh-5") as Record<string, { value: string } | null> | undefined;
  await expect.poll(() => [goal()?.weekly?.value, goal()?.point2?.value, goal()?.period?.value]).toEqual(["25", "30", "12 weeks"]);
  // The agency's step of 10: STO#1 is 25 - 10, down to the ten below.
  await page.getByTestId("plan-sto-step").selectOption("10");
  await expect(mouthing.getByTestId("goal-sto1")).toHaveAttribute("placeholder", "10");
  await expect.poll(() => (itemOf(deps, "planInputs", "plan")?.stoStep as { value: string } | undefined)?.value).toBe("10");
  // A behavior with no counts gets no proposal, and says why.
  await expect(page.locator('[data-behavior="beh-1"]').getByTestId("line-weekly")).toContainText("No session counts");

  // Copy: section 10 of the behavior, field by field; STO#1 not accepted yet shows a [CHECK], and the clipboard gets it without the note (task 8, step 2).
  await tabs(page).getByRole("button", { name: /^Copy for ABA Matrix/ }).click();
  await page.locator('[data-group="s10:beh-5"]').click();
  await page.locator('[data-field="s10:beh-5:points"]').click();
  await expect(page.getByTestId("plan-copy-text")).toHaveText("11/17/2026: 20\n11/18/2026: 30\n11/19/2026: 25");
  await page.locator('[data-field="s10:beh-5:sto1"]').click();
  await expect(page.getByTestId("plan-copy-text")).toHaveText("10 [CHECK: proposed by the app; accept or correct it]");
  await page.getByTestId("plan-copy-field").click();
  await expect.poll(() => deps.clipboard()).toBe("10");
  await page.locator('[data-field="s10:beh-5:period"]').click();
  await page.getByTestId("plan-copy-field").click();
  await expect.poll(() => deps.clipboard()).toBe("12 weeks");
}

/** Item 178: STO#1 and the period of a program and a caregiver goal, proposed by code (the baseline plus 10), accepted or typed, her period, and their copy fields. */
export async function stoGoalFlow(page: Page, deps: PlanFlowDeps): Promise<void> {
  const stored = (itemId: string) => deps.caseData().caseMap?.parts.programGoals?.versions.at(-1)?.content.items.find((item) => item.itemId === itemId) as Record<string, { value: string } | null> | undefined;
  await deps.goTo(`${PLAN}?view=programs&item=prg-1`);
  const program = page.locator('[data-sto-goal="prg-1"]');
  // 1, 0 and 2 of 10: a baseline of 10%; STO#1 is 10 + 10, proposed until she accepts it.
  await expect(program.getByTestId("goal-sto1")).toHaveAttribute("placeholder", "20");
  await expect(program.getByTestId("line-sto1")).toContainText("plus 10");
  const decision = await card(page, "prg-1").getAttribute("data-decision");
  await program.getByTestId("accept-sto1").click();
  await expect(program.getByTestId("goal-sto1")).toHaveValue("20");
  await expect(program).toContainText("Yours");
  // Her own value: the plus-10 rule gives way to a line saying it is hers.
  await expect(program.getByTestId("line-sto1")).toHaveText("Your STO#1. Clear the box to see the app's proposal again.");
  await program.getByTestId("goal-period").fill("4 months");
  await program.getByTestId("goal-period").blur();
  await expect.poll(() => [stored("prg-1")?.sto1?.value, stored("prg-1")?.period?.value]).toEqual(["20", "4 months"]);
  // Her STO#1 and period never decide the program for her.
  await expect(card(page, "prg-1")).toHaveAttribute("data-decision", decision ?? "");

  // A caregiver goal: its baseline of 0 plus 10; she types her own.
  await tabs(page).getByRole("button", { name: /^Caregiver goals/ }).click();
  const goal = page.locator('[data-sto-goal="cgg-1"]');
  await expect(goal.getByTestId("goal-sto1")).toHaveAttribute("placeholder", "10");
  await goal.getByTestId("goal-sto1").fill("15");
  await goal.getByTestId("goal-sto1").blur();
  await expect.poll(() => stored("cgg-1")?.sto1?.value).toBe("15");

  // Copy: accepted, the program's STO#1 and period are fields of their own in section 11.
  await tabs(page).getByRole("button", { name: /^Programs/ }).click();
  if (decision === "proposed") await card(page, "prg-1").getByRole("button", { name: "Accept", exact: true }).click();
  await tabs(page).getByRole("button", { name: /^Copy for ABA Matrix/ }).click();
  await page.locator('[data-group="prg-1"]').click();
  await page.locator('[data-field="prg-1:sto1"]').click();
  await expect(page.getByTestId("plan-copy-text")).toHaveText("20");
  await page.locator('[data-field="prg-1:period"]').click();
  await page.getByTestId("plan-copy-field").click();
  await expect.poll(() => deps.clipboard()).toBe("4 months");
}
