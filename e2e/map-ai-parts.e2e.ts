import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import type { AbaApi } from "../src/shared/api.ts";
import { defaultCasesFolder, expect, firstScreen, goTo, reviewSendsByHand, SAMPLE_CASE, seedCase, test, waitingSendScreen } from "./app.ts";

/*
 * The case map by parts with the AI (item 153, PR 2), in the app window with a fake Claude inside the app's main process:
 * "Propose this part with the AI" on one tab fills that part only; "Fill in the whole map with the AI" runs the parts up to three
 * at a time, each with its state, "N of M parts ready", a failed part with "Try again"; what she has is never added twice.
 * Invented case only; no request leaves the computer. With ABA_SCREENSHOTS set, the screens are also saved there for review.
 */

const KEY = "sk-ant-api03-map-parts-window-test-not-real";
const INTERVIEW = "Intake interview, invented. The mother works nights and attends parent training on Saturdays. The family speaks Spanish at home.";
const OBSERVATION = "Direct observation, invented. Home observation on 11/04/2026, 2 hours. The child left the table when the worksheet came out.";

async function stubMapAi(app: ElectronApplication, ids: { interview: string; observation: string }): Promise<void> {
  await app.evaluate((_electron, { claudeKey, ids }) => {
    const g = globalThis as unknown as { fetch: typeof fetch; mapStub: { units: string[]; failStrengths: number; now: number; most: number; tasks: string[] } };
    g.mapStub = { units: [], failStrengths: 1, now: 0, most: 0, tasks: [] };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const claim = (value: string, id: string, quote: string) => ({ value, refs: [{ kind: "source", id, quote }], origin: "extracted", check: "" });
    const none = { value: "", refs: [], origin: "extracted", check: "" };
    const empty = { client: null, caregivers: [], settings: [], deficits: [], strengths: [], facts: [], report: [], behaviors: [], groups: [], risks: [], openItems: [] };
    const answerFor = (unit: string): unknown => {
      if (unit === "caregivers") {
        const mother = { key: "new-1", role: claim("Mother", ids.interview, "The mother works nights"), language: claim("Spanish", ids.interview, "The family speaks Spanish at home"), availability: claim("Saturdays", ids.interview, "attends parent training on Saturdays"), participation: none, limits: claim("Works nights", ids.interview, "The mother works nights"), mitigation: none };
        return { ...empty, caregivers: [mother] };
      }
      if (unit === "settings") return { ...empty, settings: [{ key: "new-1", name: claim("Home", ids.observation, "Home observation on 11/04/2026, 2 hours"), kind: claim("home", ids.observation, "Home observation on 11/04/2026, 2 hours"), evidence: claim("observed", ids.observation, "Direct observation, invented"), by: none, dates: claim("11/04/2026", ids.observation, "Home observation on 11/04/2026, 2 hours") }] };
      return empty;
    };
    // How long each part takes here, so the run shows parts at work, waiting and ready together.
    const DELAY: Record<string, number> = { deficits: 4000, behaviors: 3500, client: 2500, strengths: 1500 };
    g.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      const key = (headers.get("authorization") ?? headers.get("x-api-key") ?? "").replace(/^Bearer /, "");
      if (url.startsWith("https://api.anthropic.com/v1/models")) {
        return key === claudeKey ? json({ data: [{ type: "model", id: "claude-fable-5-2", display_name: "Claude Fable 5.2", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null }) : json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401);
      }
      if (url.startsWith("https://api.anthropic.com/v1/messages") && key === claudeKey) {
        const request = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { model: string; messages: Array<{ content: Array<{ type: string; text?: string }> }> };
        const task = request.messages.flatMap((message) => message.content).map((block) => block.text ?? "").join("\n");
        // Complete or Correct on one field (item 157, PR 2): one small request on the caregivers' item it names.
        const focused = /one small request on the map's caregivers/.test(task) ? /(Complete|Correct) request for the field (\w+) of the item (cg-\d+)/.exec(task) : null;
        const unit = focused ? "focus" : /one part of the map \(([a-zA-Z]+)\)/.exec(task)?.[1];
        if (!unit) throw new Error("The map stub answers only the map's part requests.");
        if (focused) g.mapStub.tasks.push(task);
        g.mapStub.units.push(unit);
        g.mapStub.now++;
        g.mapStub.most = Math.max(g.mapStub.most, g.mapStub.now);
        await new Promise((resolve) => setTimeout(resolve, DELAY[unit] ?? 800));
        g.mapStub.now--;
        if (unit === "strengths" && g.mapStub.failStrengths > 0) {
          g.mapStub.failStrengths--;
          return json({ type: "error", error: { type: "invalid_request_error", message: "Stubbed refusal of this one request" } }, 400);
        }
        const text = JSON.stringify(
          focused
            ? {
                ...empty,
                caregivers: [
                  focused[1] === "Complete"
                    ? { key: focused[3], participation: none, limits: none, mitigation: none, role: claim("Mother", ids.interview, "The mother works nights"), availability: claim("Saturdays", ids.interview, "attends parent training on Saturdays"), language: claim("Spanish", ids.interview, "The family speaks Spanish at home") }
                    : { key: focused[3], availability: none, participation: none, mitigation: none, role: claim("Mother", ids.interview, "The mother works nights"), language: claim("Spanish, at home", ids.interview, "The family speaks Spanish at home"), limits: claim("Changed", ids.interview, "The mother works nights") },
                ],
              }
            : answerFor(unit),
        );
        const usage = { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
        const events: Array<[string, unknown]> = [
          ["message_start", { type: "message_start", message: { id: "msg_map", type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage } }],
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
  }, { claudeKey: KEY, ids });
}

const caseFileOf = (home: string) => path.join(defaultCasesFolder(home), SAMPLE_CASE.label, "aba-case.json");
const mapOf = (home: string) => JSON.parse(readFileSync(caseFileOf(home), "utf8")).caseMap;

async function shot(page: Page, name: string, outputPath: (name: string) => string): Promise<void> {
  const file = outputPath(name + ".png");
  await page.screenshot({ path: file, fullPage: true });
  const out = process.env.ABA_SCREENSHOTS;
  if (out) {
    mkdirSync(out, { recursive: true });
    copyFileSync(file, path.join(out, name + ".png"));
  }
}

test("the map by parts with the AI: one part on its tab, then the whole map, three at a time, each part with its state; nothing added twice", async ({ launch, home }, testInfo) => {
  test.setTimeout(120_000);
  seedCase(defaultCasesFolder(home));
  const app = await launch();
  const page = await firstScreen(app);
  const added = await page.evaluate(
    async ({ caseId, texts }) => {
      const api = (globalThis as unknown as { aba: AbaApi }).aba;
      const interview = await api.addTextSource(caseId, { type: "parent-interview", text: texts.interview });
      const observation = await api.addTextSource(caseId, { type: "direct-observation", text: texts.observation });
      return { interview: interview.outcome === "saved" ? interview.sourceId : "", observation: observation.outcome === "saved" ? observation.sourceId : "" };
    },
    { caseId: SAMPLE_CASE.id, texts: { interview: INTERVIEW, observation: OBSERVATION } },
  );
  expect(added.interview && added.observation).toBeTruthy();
  await stubMapAi(app, added);
  expect(await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), KEY)).toMatchObject({ outcome: "saved" });

  await goTo(page, "/cases/" + SAMPLE_CASE.id + "/case-map");
  const parts = page.getByRole("navigation", { name: "Parts of the case map" });
  await parts.getByRole("link", { name: /Caregivers/ }).click();
  // On the tab: "Propose this part with the AI", and what the AI reads.
  const bar = page.getByTestId("part-ai-bar");
  await expect(bar.getByRole("button", { name: "Propose this part with the AI" })).toBeEnabled();
  await expect(bar).toContainText("The AI fills only what this part is missing");
  await shot(page, "1-propose-this-part", (name) => testInfo.outputPath(name));
  await bar.getByRole("button", { name: "Propose this part with the AI" }).click();
  const run = page.getByTestId("map-run");
  await expect(run).toContainText("1 of 1 parts ready", { timeout: 20_000 });
  await expect.poll(() => mapOf(home)?.parts?.caregivers?.versions?.at(-1)?.content?.items?.length ?? 0).toBe(1);
  expect(mapOf(home).parts.settings).toBeUndefined();

  // The whole map: the parts it still lacks, up to three at a time, each shown with its state.
  await page.getByRole("button", { name: "Fill in the whole map with the AI" }).click();
  await expect(run).toContainText(/of 7 parts ready/, { timeout: 20_000 });
  await expect(run.getByTestId("map-unit-deficits")).toBeVisible();
  await expect(run).toContainText(/About|left/);
  await shot(page, "2-whole-map-running", (name) => testInfo.outputPath(name));
  // The strengths fail once: that part alone, with Try again; the others go on.
  const strengths = run.getByTestId("map-unit-strengths");
  await expect(strengths.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 30_000 });
  await expect(run).toContainText("6 of 7 parts ready", { timeout: 30_000 });
  await shot(page, "3-one-part-failed", (name) => testInfo.outputPath(name));
  await strengths.getByRole("button", { name: "Try again" }).click();
  await expect(run).toContainText("7 of 7 parts ready", { timeout: 30_000 });
  await shot(page, "4-all-parts-ready", (name) => testInfo.outputPath(name));

  // Never more than three at a time, and her caregiver is not added twice.
  const { units, most } = await app.evaluate(() => (globalThis as unknown as { mapStub: { units: string[]; most: number } }).mapStub);
  expect(most).toBeLessThanOrEqual(3);
  expect(most).toBeGreaterThanOrEqual(2);
  expect(units.filter((unit) => unit === "caregivers")).toHaveLength(2);
  expect(mapOf(home).parts.caregivers.versions.at(-1).content.items).toHaveLength(1);
  expect(mapOf(home).parts.settings.versions.at(-1).content.items).toHaveLength(1);
  expect(mapOf(home).parts.behaviors, "a part with nothing found gets no empty version").toBeUndefined();
});


test("items you started (item 157, PR C): the AI fills only what you left empty in your caregiver, and you keep or remove each field", async ({ launch, home }) => {
  test.setTimeout(90_000);
  seedCase(defaultCasesFolder(home));
  const app = await launch();
  const page = await firstScreen(app);
  const added = await page.evaluate(
    async ({ caseId, texts }) => {
      const api = (globalThis as unknown as { aba: AbaApi }).aba;
      const interview = await api.addTextSource(caseId, { type: "parent-interview", text: texts.interview });
      const observation = await api.addTextSource(caseId, { type: "direct-observation", text: texts.observation });
      // Her caregiver, started with its role only.
      await api.addMapItem(caseId, "caregivers", "items", JSON.stringify({ role: { value: "Mother", check: null } }), null);
      return { interview: interview.outcome === "saved" ? interview.sourceId : "", observation: observation.outcome === "saved" ? observation.sourceId : "" };
    },
    { caseId: SAMPLE_CASE.id, texts: { interview: INTERVIEW, observation: OBSERVATION } },
  );
  await stubMapAi(app, added);
  expect(await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), KEY)).toMatchObject({ outcome: "saved" });
  const herRole = mapOf(home).parts.caregivers.versions.at(-1).content.items[0].role;

  await goTo(page, "/cases/" + SAMPLE_CASE.id + "/case-map?part=caregivers");
  const bar = page.getByTestId("part-ai-bar");
  // Her item waits: the bar says so, to her.
  await expect(bar.getByTestId("map-waiting")).toHaveText("1 item you started still has empty fields. The AI fills only what you left empty: what you wrote stays as it is.");
  await bar.getByRole("button", { name: "Propose this part with the AI" }).click();
  await expect(page.getByTestId("map-run")).toContainText("1 of 1 parts ready", { timeout: 20_000 });
  await expect.poll(() => mapOf(home).parts.caregivers.versions.at(-1).content.items[0].aiFilled ?? []).toEqual(["language", "availability", "limits"]);
  const saved = mapOf(home).parts.caregivers.versions.at(-1).content.items;
  expect(saved).toHaveLength(1);
  expect(saved[0].role).toEqual(herRole);

  // Her item shows what the AI filled, field by field.
  await expect(page.getByTestId("map-ai-filled-count")).toHaveText("3 fields by the AI");
  await page.getByRole("button", { name: /^Mother/ }).click();
  const panel = page.getByTestId("map-ai-filled");
  await expect(panel).toContainText("The AI filled what you left empty.");
  await expect(panel.locator("[data-field]")).toHaveCount(3);
  await panel.getByRole("button", { name: "Remove the AI's Availability" }).click();
  await expect(panel.locator("[data-field]")).toHaveCount(2);
  await expect(page.getByLabel("Availability", { exact: true })).toHaveValue("");
  await panel.getByRole("button", { name: "Keep all" }).click();
  await expect(page.getByTestId("map-ai-filled")).toHaveCount(0);
  const after = mapOf(home).parts.caregivers.versions.at(-1).content.items[0];
  expect(after.aiFilled).toBeUndefined();
  expect(after.aiDeclined).toEqual(["availability"]);
  expect(after.availability).toBeNull();
  expect(after.language.value).toBe("Spanish");
  expect(after.role).toEqual(herRole);
});

test("Complete and Correct on one field (item 157, PR 2): one small request, only that field changes, her role stays", async ({ launch, home }) => {
  test.setTimeout(90_000);
  seedCase(defaultCasesFolder(home));
  const app = await launch();
  const page = await firstScreen(app);
  const added = await page.evaluate(
    async ({ caseId, texts }) => {
      const api = (globalThis as unknown as { aba: AbaApi }).aba;
      const interview = await api.addTextSource(caseId, { type: "parent-interview", text: texts.interview });
      const observation = await api.addTextSource(caseId, { type: "direct-observation", text: texts.observation });
      await api.addMapItem(caseId, "caregivers", "items", JSON.stringify({ role: { value: "Mother", check: null } }), null);
      return { interview: interview.outcome === "saved" ? interview.sourceId : "", observation: observation.outcome === "saved" ? observation.sourceId : "" };
    },
    { caseId: SAMPLE_CASE.id, texts: { interview: INTERVIEW, observation: OBSERVATION } },
  );
  await stubMapAi(app, added);
  expect(await page.evaluate((key) => (globalThis as unknown as { aba: AbaApi }).aba.saveClaudeKey(key), KEY)).toMatchObject({ outcome: "saved" });
  const herRole = mapOf(home).parts.caregivers.versions.at(-1).content.items[0].role;
  const id = mapOf(home).parts.caregivers.versions.at(-1).content.items[0].id;

  await goTo(page, "/cases/" + SAMPLE_CASE.id + "/case-map?part=caregivers&item=" + id);
  // One mode: no "By hand / With the AI" choice on the map.
  await expect(page.getByTestId("two-ways")).toHaveCount(0);
  // The screen before sending (de-identified, like every request) is answered here as she would, while each request is awaited.
  await reviewSendsByHand(page);
  const screen = waitingSendScreen(page);
  const saved = (field: string) => async () => {
    if (await screen.isVisible()) await screen.getByTestId("send-review-send").click();
    return mapOf(home).parts.caregivers.versions.at(-1).content.items[0][field]?.value ?? "";
  };
  // Complete one empty field.
  await page.getByTestId("field-complete-availability").click();
  await expect.poll(saved("availability"), { timeout: 20_000 }).toBe("Saturdays");
  let item = mapOf(home).parts.caregivers.versions.at(-1).content.items[0];
  expect(item.aiFilled).toEqual(["availability"]);
  expect(item.language).toBeNull();
  expect(item.role).toEqual(herRole);

  // Correct the field the AI wrote: the box takes her words; only that field changes.
  await page.getByTestId("field-complete-language").click();
  await expect.poll(saved("language"), { timeout: 20_000 }).toBe("Spanish");
  await page.getByTestId("field-correct-language").click();
  const box = page.getByTestId("field-correct-box-language");
  await box.getByRole("textbox").fill("Say that Spanish is spoken at home");
  await box.getByRole("button", { name: "Correct" }).click();
  await expect.poll(saved("language"), { timeout: 20_000 }).toBe("Spanish, at home");
  item = mapOf(home).parts.caregivers.versions.at(-1).content.items[0];
  expect(item.limits, "a field not asked for stays as it was").toBeNull();
  expect(item.role).toEqual(herRole);
  expect([...item.aiFilled].sort()).toEqual(["availability", "language"]);
  const { tasks } = await app.evaluate(() => (globalThis as unknown as { mapStub: { tasks: string[] } }).mapStub);
  expect(tasks).toHaveLength(3);
  expect(tasks[2]).toContain("Say that Spanish is spoken at home");
  expect(tasks[2]).toContain("<assessment-so-far>");
  // Her words are not stored.
  expect(readFileSync(caseFileOf(home), "utf8")).not.toContain("Say that Spanish is spoken at home");
});
