import type { ElectronApplication } from "@playwright/test";

/*
 * pnpm plan-verify --rehearse: a fake Claude for the plan's requests inside the app's main
 * process (its fetch wrapped, as the window tests do), so the script proves itself without
 * one request leaving the computer. It answers each plan request with a small valid answer
 * read from what the request sends (the blocks and their units, the stubs, the strategies),
 * the review with nothing found, and the plan judge (pnpm eval-plan --rehearse) with every item at 2. Development only: installed through Playwright into a
 * build started with --hidden. Any other request on its key is refused.
 */

export const PLAN_REHEARSAL_CLAUDE_KEY = "sk-ant-api03-plan-rehearsal-not-a-real-key";

export async function installPlanRehearsal(app: ElectronApplication): Promise<void> {
  await app.evaluate((_electron, claudeKey) => {
    const g = globalThis as unknown as { fetch: typeof fetch; planRehearsal?: boolean };
    if (g.planRehearsal) return;
    g.planRehearsal = true;
    const previous = g.fetch;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const between = (text: string, tag: string) => {
      const start = text.indexOf("<" + tag + ">\n");
      const end = text.indexOf("\n</" + tag + ">");
      return start >= 0 && end > start ? text.slice(start + tag.length + 3, end) : "";
    };
    const none = { value: "", refs: [], origin: "extracted" };
    const answerFor = (task: string): unknown => {
      if (task.includes("Review request:")) return { clashes: [], notEquivalent: [], aversive: [], safetyMissing: [] };
      const judged = /<part-under-review part="([a-z]+)">/.exec(task);
      if (judged) {
        const ids = [...between(task, "rubric").matchAll(/^- ([a-z0-9-]+): /gm)].map((match) => match[1]);
        return { part: judged[1], items: ids.map((id) => ({ id, score: 2, reason: "Rehearsal.", evidence: [] })) };
      }
      const blocks = JSON.parse(between(task, "plan-blocks") || "[]") as Array<{ function: string; units: Array<{ key: string; dangerous: boolean }> }>;
      const soFar = between(task, "plan-so-far");
      if (task.includes("Correct request for the item")) {
        const item = JSON.parse(between(task, "changed-item") || "{}") as Record<string, unknown>;
        if (item.part === "interventions") return { strategies: [], management: [{ key: item.id, function: item.function, kind: item.kind, unit: (item.groupId as string | null) ?? ((item.behaviorIds as string[])[0] ?? ""), text: "Rehearsal: rewritten as asked.", strategyKeys: [], safetyFirst: Boolean(item.safetyFirst) }], replacements: [] };
        return { strategies: [], management: [], replacements: [] };
      }
      if (task.includes("Plan request: interventions")) {
        let n = 0;
        const key = () => "new-" + ++n;
        const strategies: unknown[] = [];
        const management: unknown[] = [];
        const replacements: unknown[] = [];
        for (const block of blocks) {
          strategies.push({ key: key(), name: "Rehearsal strategy for " + block.function, kind: "antecedent", functions: [block.function], parameters: [], tracesTo: [] });
          management.push({ key: key(), function: block.function, kind: "positive", unit: "", text: "Rehearsal Positive.", strategyKeys: [], safetyFirst: false });
          for (const unit of block.units) management.push({ key: key(), function: block.function, kind: "maladaptive", unit: unit.key, text: "Rehearsal entry.", strategyKeys: [], safetyFirst: unit.dangerous });
          const outcome = block.function === "escape" ? "break" : block.function === "tangibles" ? "item" : block.function === "attention" ? "attention" : "competing-activity";
          replacements.push({ key: key(), function: block.function, outcome, title: "Rehearsal replacement for " + block.function });
        }
        return { strategies, management, replacements };
      }
      if (task.includes("Plan request: programs")) {
        const stubs = [...soFar.matchAll(/"id":"(prg-\d+)","kind":"replacement","title":"([^"]*)","function":"([a-z]+)","outcome":"([a-z-]+)"/g)];
        const program = (key: string, kind: string, title: string, fn: string, outcome: string) => ({ key, kind, title, function: fn, outcome, area: "communication", answers: [], definition: "Rehearsal definition.", procedure: ["Set up.", "Cue.", "Wait.", "Record."], targets: [], measure: "percent-opportunities", parameters: [], baseline: { sessions: [], caregiverReport: none, caregiverPercent: "" }, mastery: "general" });
        return {
          programs: [...stubs.map((match) => program(match[1], "replacement", match[2], match[3], match[4])), program("new-1", "skill", "Rehearsal skill", "none", "none")],
          procedures: [],
          caregiverGoals: [{ key: "new-2", kind: "interventions", title: "Rehearsal goal", procedure: "Rehearsal procedure.", baselinePercent: "0", evidence: none }],
          shortfall: "Rehearsal: two programs only.",
        };
      }
      if (task.includes("Plan request: glossary")) {
        const ids = [...new Set([...soFar.matchAll(/"id":"(stg-\d+)"/g)].map((match) => match[1]))];
        return { entries: ids.map((id) => ({ strategy: id, definition: "Rehearsal definition.", implementation: "For the child, rehearsal." })) };
      }
      return null;
    };
    g.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith("https://api.anthropic.com/")) return previous(input, init);
      const headers = new Headers(init?.headers);
      const key = (headers.get("x-api-key") ?? headers.get("authorization") ?? "").replace(/^Bearer /, "");
      if (key !== claudeKey) return previous(input, init);
      if (url.startsWith("https://api.anthropic.com/v1/models")) return json({ data: [{ type: "model", id: "claude-fable-5-2", display_name: "Claude Fable 5.2", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null });
      const request = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { model?: string; messages?: Array<{ content: Array<{ type: string; text?: string }> }> };
      const task = (request.messages ?? []).flatMap((message) => message.content).map((block) => block.text ?? "").at(-1) ?? "";
      const answer = answerFor(task);
      if (answer === null) throw new Error("The plan rehearsal answers only the plan's requests.");
      const text = JSON.stringify(answer);
      const usage = { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      const events: Array<[string, unknown]> = [
        ["message_start", { type: "message_start", message: { id: "msg_plan_rehearsal", type: "message", role: "assistant", model: request.model ?? "claude-fable-5-2", content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null, stop_details: null }, usage: { output_tokens: 50 } }],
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
    }) as typeof fetch;
  }, PLAN_REHEARSAL_CLAUDE_KEY);
}
