/*
 * The process that reads one Word document (task 6 of the stable 1.0, as for a PDF: src/main/pdf-text/child.ts): started by the
 * main process for each .docx, sent its bytes and limits, answers with the result, and exits. A hostile document (a zip bomb,
 * an XML bomb) can only exhaust this process: it has its own heap cap, and the main process kills it at a hard time limit or
 * above a memory limit (src/main/docx-text/isolated.ts, src/main/pdf-text/electron-child.ts).
 *
 * Runs as an Electron utility process in the app (`process.parentPort`), and as a Node.js child process in the unit tests
 * (`process.send`): the same messages either way.
 */
import { extractDocxText } from "./extract.ts";
import type { DocxReadLimits } from "./format.ts";

export interface DocxChildRequest {
  bytes: Uint8Array;
  limits: DocxReadLimits;
}

interface ParentPort {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

function send(message: unknown): void {
  if (parentPort) parentPort.postMessage(message);
  else process.send?.(message);
}

async function handle(message: unknown): Promise<void> {
  const request = message as DocxChildRequest;
  send(await extractDocxText(new Uint8Array(request.bytes), request.limits));
}

if (parentPort) parentPort.on("message", (event) => void handle(event.data));
else process.on("message", (message) => void handle(message));
