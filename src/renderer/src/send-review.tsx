import { useEffect, useSyncExternalStore } from "react";
import type { SendReviewUpdate, SendScreen } from "../../shared/send-review.ts";

/*
 * The screen before each send (T9, PR 5), on the interface's side: one store for the whole app,
 * fed by the main process (src/main/send-review.ts). A request with something new waits on its
 * screen; one with nothing new is sent, and the case's line says so ("Se envía sin identificar ·
 * N datos ocultos · Revisar"), whose "Revisar" shows that send's screen.
 */

interface State {
  /** The screens of the requests that wait for her, oldest first: the first one is shown. */
  waiting: SendScreen[];
  /** The request she changed the sheet on, being prepared again. */
  preparing: { reviewId: string; caseId: string } | null;
  /** The last send of each case, for its line and its "Revisar". */
  lastSent: Record<string, SendScreen>;
  /** A sent screen she opened with "Revisar". */
  viewing: SendScreen | null;
  /** Her "Puede ir tal cual" choices on the screens of each case not sent yet: kept when the request is prepared again (review round 1 of PR 5, S2). */
  asIs: Record<string, readonly string[]>;
}

let state: State = { waiting: [], preparing: null, lastSent: {}, viewing: null, asIs: {} };
const listeners = new Set<() => void>();

function set(next: State): void {
  state = next;
  for (const listener of listeners) listener();
}

/** Applies one update of the main process. */
function applySendReview(current: State, update: SendReviewUpdate): State {
  switch (update.type) {
    case "review":
      return {
        ...current,
        waiting: [...current.waiting.filter((screen) => screen.reviewId !== update.screen.reviewId), update.screen],
        preparing: current.preparing?.caseId === update.screen.caseId ? null : current.preparing,
      };
    case "preparing":
      return { ...current, waiting: current.waiting.filter((screen) => screen.reviewId !== update.reviewId), preparing: { reviewId: update.reviewId, caseId: update.caseId } };
    case "closed":
      return {
        ...current,
        waiting: current.waiting.filter((screen) => screen.reviewId !== update.reviewId),
        preparing: current.preparing?.reviewId === update.reviewId ? null : current.preparing,
      };
    case "sent":
      return {
        ...current,
        lastSent: { ...current.lastSent, [update.screen.caseId]: update.screen },
        preparing: current.preparing?.caseId === update.screen.caseId ? null : current.preparing,
      };
  }
}

let subscribed = false;
function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  window.aba.onSendReview((update) => set(applySendReview(state, update)));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What the screen before sending shows now. */
export function useSendReviews(): State {
  useEffect(ensureSubscribed, []);
  return useSyncExternalStore(subscribe, () => state);
}

/** Her "Puede ir tal cual" choices for a case's screen, kept across the screens of a request prepared again. */
export function setAsIs(caseId: string, texts: readonly string[]): void {
  set({ ...state, asIs: { ...state.asIs, [caseId]: texts } });
}

/** "Revisar" on the case's line: shows its last send's screen (null closes it). */
export function viewSent(screen: SendScreen | null): void {
  set({ ...state, viewing: screen });
}
