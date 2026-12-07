import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import type { AbaApi } from "../src/shared/api.ts";
import { defaultCasesFolder, expect, firstScreen, goTo, test } from "./app.ts";
import { serializeCaseFile } from "../src/main/case-file.ts";
import type { StoredCaseMap } from "../src/main/case-map.ts";
import { PLAN_CASE, planCaseData, planCaseText } from "./plan-fixture.ts";

/*
 * The plan with the AI (the Plan step, PR 2), in the app window with a fake Claude inside
 * the app's main process: "Propose the plan with the AI" (Beta) runs the three requests and
 * the review, every item arrives proposed; "Correct" on one item she accepted asks first and
 * comes back as a proposal; the AI review's warning shows in "Before QA", marked as the AI's. Invented case
 * only (plan-fixture.ts); no request leaves the computer.
 */

const KEY = "sk-ant-api03-plan-ai-window-test-not-real";

/** A fake Claude for the plan's requests: a small valid answer for each, read from what the request sends. */
async function stubPlanAi(app: ElectronApplication): Promise<void> {
  await app.evaluate((_electron, claudeKey) => {
    const g = globalThis as unknown as { fetch: typeof fetch; planStub: { tasks: string[] } };
    g.planStub = { tasks: [] };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const param = (label: string, role: string, value: string, unit: string) => ({ label, role, value, unit });
    const none = { value: "", refs: [], origin: "extracted" };
    const answerFor = (task: string): unknown => {
      if (task.includes("Review request:")) {
        const id = /"id":"(stg-\d+)","name":"Redirection/.exec(task)?.[1] ?? "stg-2";
        return { clashes: [], notEquivalent: [], aversive: [{ item: id, procedure: "escape extinction", why: "The entry keeps presenting the task until Tomás complies." }], safetyMissing: [] };
      }
      if (task.includes("Correct request for the fields of the item")) {
        const id = /<focus-item>\n\{"part":"interventions","id":"(hbi-\d+)"/.exec(task)?.[1] ?? "hbi-1";
        return { strategies: [], management: [{ key: id, function: "escape", kind: "positive", unit: "", text: "Shorter: the RBT honors each break request at once.", strategyKeys: [], safetyFirst: false }], replacements: [] };
      }
      if (task.includes("Plan request: interventions")) {
        const start = task.indexOf("<plan-blocks>\n");
        const blocks = JSON.parse(task.slice(start + 14, task.indexOf("\n</plan-blocks>"))) as Array<{ function: string; units: Array<{ key: string; dangerous: boolean }> }>;
        const OUTCOMES: Record<string, string> = { escape: "break", attention: "attention", tangibles: "item" };
        return {
          strategies: [
            { key: "new-1", name: "First/Then", kind: "antecedent", functions: ["escape"], parameters: [param("Wait before prompting", "prompt-delay", "5", "s")], tracesTo: [] },
            { key: "new-2", name: "Redirection to an alternative response", kind: "consequence", functions: [], parameters: [], tracesTo: [] },
            { key: "new-3", name: "Scheduled attention", kind: "antecedent", functions: ["attention"], parameters: [param("Every", "interval", "5", "min")], tracesTo: [] },
            { key: "new-4", name: "Environmental manipulation", kind: "antecedent", functions: ["sensory"], parameters: [], tracesTo: [] },
          ],
          // Complete, as the checks ask: a Positive and one entry per unit for every block of <plan-blocks>, and a replacement each.
          management: blocks.flatMap((block, b) => [
            { key: "new-p" + b, function: block.function, kind: "positive", unit: "", text: block.function === "escape" ? "When Tomás asks for a break, the RBT gives it at once with specific praise." : "The RBT honors each request at once.", strategyKeys: [], safetyFirst: false },
            ...block.units.map((unit, u) => ({ key: "new-m" + b + "-" + u, function: block.function, kind: "maladaptive", unit: unit.key, text: unit.dangerous ? "The RBT first creates space and protects others, then redirects." : "The RBT redirects Tomás to the request with the least intrusive prompt.", strategyKeys: ["new-2"], safetyFirst: unit.dangerous })),
          ]),
          replacements: blocks.map((block, b) => ({ key: "new-r" + b, function: block.function, outcome: OUTCOMES[block.function] ?? "competing-activity", title: block.function === "escape" ? "Requesting a break" : "Requesting " + block.function })),
        };
      }
      if (task.includes("Plan request: programs")) {
        // Every stub filled under its id, as the checks ask.
        const stubs = [...task.matchAll(/"id":"(prg-\d+)","kind":"replacement","title":"([^"]*)","function":"([a-z]+)","outcome":"([a-z-]+)"/g)];
        const program = (key: string, kind: string, title: string, fn = "none", outcome = "none") => ({ key, kind, title, function: fn, outcome, area: "communication", answers: [], definition: "When asked, Tomás answers.", procedure: ["Set up the opportunity.", "Ask.", "Wait 5 seconds.", "Record each trial."], targets: [], measure: "percent-opportunities", parameters: [], baseline: { sessions: [], caregiverReport: none, caregiverPercent: "" }, mastery: "general" });
        return { programs: [...stubs.map((match) => program(match[1], "replacement", match[2], match[3], match[4])), program("new-1", "skill", "Saying his address")], procedures: [], caregiverGoals: [{ key: "new-2", kind: "interventions", title: "Carrying out the interventions", procedure: "The caregivers carry out the plan's strategies.", baselinePercent: "0", evidence: none }], shortfall: "" };
      }
      if (task.includes("Plan request: glossary")) {
        const plan = task.slice(task.indexOf("<plan-so-far>"), task.indexOf("</plan-so-far>"));
        const ids = [...new Set([...plan.matchAll(/"id":"(stg-\d+)"/g)].map((match) => match[1]))];
        return { entries: ids.map((id, index) => ({ strategy: id, definition: "A procedure the plan uses.", implementation: index % 2 === 0 ? "For Tomás, it is done this way." : "During homework, the RBT does it." })) };
      }
      return null;
    };
    g.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      const key = (headers.get("authorization") ?? headers.get("x-api-key") ?? "").replace(/^Bearer /, "");
      if (url.startsWith("https://api.anthropic.com/v1/models")) {
        return key === claudeKey ? json({ data: [{ type: "model", id: "claude-fable-5-2", display_name: "Claude Fable 5.2", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null }) : json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401);
      }
      if (url.startsWith("https://api.anthropic.com/v1/messages") && key === claudeKey) {
        const request = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { model: string; messages: Array<{ content: Array<{ type: string; text?: string }> }> };
        const task = request.messages.flatMap((message) => message.content).at(-1)?.text ?? "";
        g.planStub.tasks.push(task);
        const answer = answerFor(task);
        if (answer === null) throw new Error("The plan stub answers only the plan's requests.");
        const text = JSON.stringify(answer);
        const usage = { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
        const events: Array<[string, unknown]> = [
          ["message_start", { type: "message_start", message: { id: "msg_plan", type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage } }],
          ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
          ...(text.match(/.{1,200}/gs) ?? []).map((piece): [string, unknown] => ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } }]),
          ["content_block_stop", { type: "content_block_stop", index: 0 }],
          ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null, stop_details: null }, usage: { output_tokens: 400 } }],
          ["message_stop", { type: "message_stop" }],
        ];
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const [event, data] of events) controller.enqueue(encoder.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
            controller.close();
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      throw new Error("The test refused a request to " + new URL(url).host + ": no test reaches a real provider.");
    }) as typeof fetch;
  }, KEY);
}

const PLAN = "/cases/" + PLAN_CASE.id + "/interventions";
const card = (page: Page, id: string) => page.locator('[data-testid="plan-item"][data-item="' + id + '"]');

test("the plan with the AI: propose it (Beta), every item proposed; Correct one item; the AI review's warning in Before QA", async ({ launch, home }) => {
  const folder = path.join(defaultCasesFolder(home), PLAN_CASE.label);
  mkdirSync(folder, { recursive: true });
  const caseFile = path.join(folder, "aba-case.json");
  writeFileSync(caseFile, planCaseText({ withPlan: false }));
  const app = await launch();
  await stubPlanAi(app);
  const page = await firstScreen(app);
  const saved = await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), KEY);
  expect(saved.outcome).toBe("saved");
  const plan = () => JSON.parse(readFileSync(caseFile, "utf8")).caseMap.parts as Record<string, { versions: Array<{ kind: string; content: { items: Array<Record<string, unknown>> } }> }>;

  await goTo(page, PLAN);
  const propose = page.getByTestId("plan-ai-propose");
  await expect(propose).toHaveText("Propose the plan with the AI");
  await expect(page.getByText("Beta", { exact: true }).first()).toBeVisible();
  await expect(propose).toBeEnabled();
  await propose.click();
  await expect(page.getByTestId("plan-ai-outcome")).toHaveAttribute("data-outcome", "saved", { timeout: 30_000 });
  await expect(page.getByTestId("plan-ai-outcome")).toHaveText("The AI's proposal is saved: every item stays proposed until you decide it.");
  // Every item the AI saved is proposed, by the AI, in an AI version.
  for (const part of ["strategies", "interventions", "programs", "glossary", "caregiverGoals"]) {
    const latest = plan()[part].versions.at(-1)!;
    expect(latest.content.items.length, part).toBeGreaterThan(0);
    for (const item of latest.content.items) {
      expect(item.decision, part).toBe("proposed");
      expect(item.by, part).toBe("ai");
    }
  }

  // Correct one item (item 157, PR 3): one small request; an item she accepted asks first, then comes back a proposal.
  await goTo(page, PLAN + "?view=fn:escape");
  const positive = plan().interventions.versions.at(-1)!.content.items.find((item) => item.kind === "positive" && item.function === "escape")!;
  const id = String(positive.id);
  await card(page, id).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card(page, id)).toHaveAttribute("data-decision", "accepted");
  await card(page, id).getByTestId("plan-item-correct").click();
  const box = card(page, id).getByTestId("plan-item-correct-box");
  await box.getByLabel("What do you want to change?").fill("Shorter.");
  await box.getByRole("button", { name: "Correct", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toContainText("You accepted this item");
  await page.getByRole("alertdialog").getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("plan-ai-outcome")).toHaveText("Done: the result is in the plan. Keep it, correct it again, or edit it by hand.", { timeout: 30_000 });
  await expect(card(page, id)).toHaveAttribute("data-decision", "proposed");
  await expect(card(page, id)).toContainText("Shorter: the RBT honors each break request at once.");

  // The AI review's warning, beside the app's, marked as the AI's, with its reason in English.
  await goTo(page, PLAN + "?view=checks");
  await expect(page.getByTestId("plan-review-line")).toContainText("The AI reviewed the plan");
  const aiFinding = page.locator('[data-testid="plan-finding"][data-kind="ai-review"]');
  await expect(aiFinding).toHaveCount(1);
  await expect(aiFinding).toContainText("escape extinction, described in the plan");
  await expect(aiFinding).toContainText("The entry keeps presenting the task until Tomás complies.");
});

test("items you started (item 157): the AI's fields kept or removed one by one, and 'Fill what you left empty' fills only your empty entry", async ({ launch, home }) => {
  const folder = path.join(defaultCasesFolder(home), PLAN_CASE.label);
  mkdirSync(folder, { recursive: true });
  const caseFile = path.join(folder, "aba-case.json");
  // Her caregiver goal, with two fields the AI filled; her own entry for Non-compliance, with no text yet.
  const data = planCaseData();
  const parts = (data.caseMap as StoredCaseMap).parts as Record<string, { versions: Array<{ content: { items: Array<Record<string, unknown>> } }> }>;
  const hers = { decision: "accepted", decidedAt: "2026-11-28T09:00:00.000Z", by: "her", editedAt: "2026-11-28T09:00:00.000Z" };
  const goals = parts.caregiverGoals.versions[0].content.items;
  goals[0] = { ...goals[0], ...hers, aiFilled: ["procedure", "baselinePercent"] };
  parts.interventions.versions[0].content.items.push({ id: "hbi-4", function: "escape", kind: "maladaptive", behaviorIds: ["beh-1"], groupId: null, text: null, strategyIds: [], safetyFirst: false, ...hers });
  writeFileSync(caseFile, serializeCaseFile(data));
  const app = await launch();
  await stubPlanAi(app);
  const page = await firstScreen(app);
  const saved = await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), KEY);
  expect(saved.outcome).toBe("saved");
  const stored = (part: string, id: string) => (JSON.parse(readFileSync(caseFile, "utf8")).caseMap.parts[part].versions.at(-1).content.items as Array<Record<string, unknown>>).find((item) => item.id === id)!;

  await goTo(page, PLAN + "?view=goals");
  const goal = card(page, "cgg-1");
  const panel = goal.getByTestId("plan-ai-filled");
  await expect(panel).toContainText("The AI filled what you left empty. What you wrote stays as it was: keep or remove each field.");
  await expect(panel.locator("[data-field]")).toHaveCount(2);
  await panel.getByRole("button", { name: "Remove the AI's Baseline" }).click();
  await expect(panel.locator("[data-field]")).toHaveCount(1);
  await panel.getByRole("button", { name: "Keep the AI's Procedure" }).click();
  await expect(goal.getByTestId("plan-ai-filled")).toHaveCount(0);
  await expect(goal).toHaveAttribute("data-decision", "hers");
  const goalSaved = stored("caregiverGoals", "cgg-1");
  expect(goalSaved.aiFilled).toBeUndefined();
  expect(goalSaved.aiDeclined).toEqual(["baselinePercent"]);
  expect(goalSaved.baselinePercent).toBeNull();
  expect(goalSaved.decision).toBe("accepted");
  // Her empty entry waits: the offer speaks to her, and starts the whole proposal, which reaches it.
  const offer = page.getByTestId("plan-ai-programs-offer");
  await expect(offer).toContainText("1 item you started still has empty fields. The AI fills only what you left empty");
  await goTo(page, PLAN + "?view=fn:escape");
  const fill = page.getByTestId("plan-ai-programs-offer").getByRole("button", { name: "Fill what you left empty" });
  await expect(fill).toHaveAttribute("data-from", "all");
  await fill.click();
  await expect(page.getByTestId("plan-ai-outcome")).toHaveAttribute("data-outcome", "saved", { timeout: 30_000 });
  const entry = card(page, "hbi-4");
  await expect(entry).toContainText("The RBT redirects Tomás to the request with the least intrusive prompt.");
  await expect(entry).toHaveAttribute("data-decision", "hers");
  await expect(entry.getByTestId("plan-ai-filled").locator('[data-field="text"]')).toHaveCount(1);
  const entrySaved = stored("interventions", "hbi-4");
  expect(entrySaved.decision).toBe("accepted");
  expect(entrySaved.aiFilled).toContain("text");
  const escapeUnit = (JSON.parse(readFileSync(caseFile, "utf8")).caseMap.parts.interventions.versions.at(-1).content.items as Array<Record<string, unknown>>).filter((item) => item.function === "escape" && JSON.stringify(item.behaviorIds) === '["beh-1"]' && item.decision !== "rejected");
  expect(escapeUnit.map((item) => item.id)).toEqual(["hbi-4"]);
  await expect(page.getByTestId("plan-ai-programs-offer")).toHaveCount(0);
});
