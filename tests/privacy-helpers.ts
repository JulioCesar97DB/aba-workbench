import { Deidentifier, type ClientSheet, type DeidentifyResult } from "../src/main/deidentify/index.ts";
import { OutgoingPrivacy, setDeidentifyEngine, type DeidentifyEngine, type DeidentifyEngineFactory } from "../src/main/outgoing-privacy.ts";

/*
 * De-identification for the tests of the wiring (T9, PR 4): the same engine as the worker thread (one Deidentifier per
 * request), in-process, so a test needs no thread; and engines that fail, for the fail-closed paths.
 */

/** The engine the thread runs, in-process. */
export const inProcessEngine: DeidentifyEngineFactory = (sheet, options) => {
  const engine = new Deidentifier(sheet, options);
  return {
    deidentify: async (text: string): Promise<DeidentifyResult> => engine.deidentify(text),
    close: async () => undefined,
  };
};

/** The in-process engine, counting the engines opened and closed: every one a request opens must be closed, however it ends. */
export function countingEngine(): { factory: DeidentifyEngineFactory; opened: number; closed: number } {
  const counts = {
    opened: 0,
    closed: 0,
    factory: ((sheet, options) => {
      counts.opened++;
      const engine = inProcessEngine(sheet, options);
      return {
        deidentify: (text: string) => engine.deidentify(text),
        close: async () => {
          counts.closed++;
          await engine.close();
        },
      };
    }) as DeidentifyEngineFactory,
  };
  return counts;
}

/** An engine whose every call fails as `error` says (a time-out, a crash). */
export function failingEngine(error: Error): DeidentifyEngineFactory {
  return (): DeidentifyEngine => ({ deidentify: () => Promise.reject(error), close: async () => undefined });
}

/** A request's de-identification with the in-process engine. */
export function testPrivacy(sheet: ClientSheet = { client: {} }, today = new Date("2026-11-30T12:00:00Z")): OutgoingPrivacy {
  const undo = setDeidentifyEngine(inProcessEngine);
  try {
    return OutgoingPrivacy.open(sheet, { today });
  } finally {
    undo();
  }
}

/** Runs `body` with every request de-identified by `factory` (the in-process engine by default), then puts the default back. */
export async function withEngine<T>(body: () => Promise<T>, factory: DeidentifyEngineFactory = inProcessEngine): Promise<T> {
  const undo = setDeidentifyEngine(factory);
  try {
    return await body();
  } finally {
    undo();
  }
}
