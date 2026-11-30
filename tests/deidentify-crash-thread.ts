/* A stand-in worker that crashes on its first text: for the wiring's fail-closed test. */
import { parentPort } from "node:worker_threads";

parentPort?.on("message", () => {
  throw new Error("invented crash");
});
