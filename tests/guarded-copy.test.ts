import assert from "node:assert/strict";
import { test } from "node:test";
import { copyAsking, DECLINED } from "../src/renderer/src/guarded-copy.ts";

type Answer = { outcome: "copied"; text: string } | { outcome: "missing"; missing: string[] };

/** A copy as the main process answers it: the text it would copy now, asked about until its [MISSING] are confirmed. */
function mainCopy(texts: string[][]) {
  const calls: Array<string[] | null> = [];
  let at = 0;
  const attempt = async (confirmed: string[] | null): Promise<Answer> => {
    calls.push(confirmed);
    const missing = texts[Math.min(at++, texts.length - 1)];
    return missing.length === 0 || (confirmed !== null && missing.every((note) => confirmed.includes(note))) ? { outcome: "copied", text: "copied" } : { outcome: "missing", missing };
  };
  return { attempt, calls };
}

test("item 178: no [MISSING], no question; one, asked once and copied with it confirmed; declined, nothing copied", async () => {
  const asked: string[][] = [];
  const yes = async (missing: string[]) => (asked.push(missing), true);
  const plain = mainCopy([[]]);
  assert.deepEqual(await copyAsking(yes, plain.attempt), { outcome: "copied", text: "copied" });
  assert.deepEqual([plain.calls, asked], [[null], []]);

  const gap = mainCopy([["school"]]);
  assert.deepEqual(await copyAsking(yes, gap.attempt), { outcome: "copied", text: "copied" });
  assert.deepEqual([gap.calls, asked], [[null, ["school"]], [["school"]]]);

  const no = mainCopy([["school"]]);
  assert.equal(await copyAsking(async () => false, no.attempt), DECLINED);
  assert.deepEqual(no.calls, [null], "nothing sent after she declined");
});

test("item 178: the text changed while she was asked: she is asked again about what it has now; a text that never settles copies nothing", async () => {
  const asked: string[][] = [];
  const changed = mainCopy([["school"], ["age"]]);
  assert.deepEqual(await copyAsking(async (missing) => (asked.push(missing), true), changed.attempt), { outcome: "copied", text: "copied" });
  assert.deepEqual(asked, [["school"], ["age"]]);
  let round = 0;
  const restless = async (confirmed: string[] | null): Promise<Answer> => (void confirmed, { outcome: "missing", missing: [`gap ${round++}`] });
  assert.equal(await copyAsking(async () => true, restless), DECLINED);
});
