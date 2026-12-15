import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CopyMissingResult } from "../../shared/api.ts";
import { ConfirmDialog } from "./components/ConfirmDialog.tsx";
import { Icon } from "./components/Icon.tsx";
import { copyAsking, DECLINED, type AskMissing } from "./guarded-copy.ts";

/*
 * [MISSING] on copy (owner's decision for item 178): every copy in the app (a section, a field,
 * a block, a plan item) asks first when what it copies still has a [MISSING: ...], naming each
 * thing that is missing; you go back and fill it, or copy anyway. Text without one copies at
 * once. The main process decides, on the exact text it is about to copy (guarded-copy.ts), so no
 * copy can skip the question or be asked about an older text. [CHECK] notes and [REVIEW] marks
 * are still taken out of the clipboard with no question.
 *
 * Questions never overlap: a copy asked for while one question is open waits its turn and is
 * asked after it, never dropped.
 */

const AskContext = createContext<AskMissing | null>(null);

interface Question {
  id: number;
  missing: string[];
  resolve: (go: boolean) => void;
}

export function CopyGuardProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const queue = useRef<Question[]>([]);
  const [head, setHead] = useState<Question | null>(null);
  const ids = useRef(0);

  const answer = useCallback((question: Question, go: boolean) => {
    if (queue.current[0] !== question) return;
    queue.current.shift();
    setHead(queue.current[0] ?? null);
    question.resolve(go);
  }, []);

  const ask = useCallback<AskMissing>(
    (missing) =>
      new Promise<boolean>((resolve) => {
        queue.current.push({ id: ++ids.current, missing, resolve });
        setHead(queue.current[0]);
      }),
    [],
  );

  const count = head?.missing.length ?? 0;
  return (
    <AskContext.Provider value={ask}>
      {children}
      {head ? (
        // Keyed by the question, so each one opens on its own, with the focus on the safe choice.
        <ConfirmDialog
          key={head.id}
          open
          onOpenChange={(open) => {
            // Closed by Escape or the cancel button: "no". "Copy anyway" closes it too, then says "yes" at once; the "no"
            // waits a tick, so it is dropped once the question is answered.
            if (!open) void Promise.resolve().then(() => answer(head, false));
          }}
          title={
            <span className="flex items-start gap-2">
              <Icon name="alert" className="mt-1 shrink-0 text-warning" />
              {t("copyGuard.title", { count })}
            </span>
          }
          cancelLabel={t("copyGuard.fill")}
          confirmLabel={t("copyGuard.copyAnyway")}
          onConfirm={() => answer(head, true)}
        >
          <p>{t("copyGuard.body", { count })}</p>
          <ul data-testid="copy-guard-missing" className="flex flex-col gap-1.5 rounded-md bg-warning-subtle px-3 py-2">
            {head.missing.map((note, index) => (
              <li key={`${note}-${index}`} className="flex items-start gap-2 text-sm font-medium text-warning">
                <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" />
                {note === "" ? <span>{t("copyGuard.unnamed")}</span> : <span lang="en" className="break-words">{note}</span>}
              </li>
            ))}
          </ul>
          <p className="text-sm text-fg-muted">{t("copyGuard.anyway")}</p>
        </ConfirmDialog>
      ) : null}
    </AskContext.Provider>
  );
}

/** Outside the provider (a screen tested on its own) nothing with a [MISSING] is copied. */
const decline: AskMissing = () => Promise.resolve(false);

/**
 * Runs a copy that asks first (item 178): `attempt` calls the copy with the [MISSING] notes confirmed so far (null at
 * first). Answers the copy's result, or DECLINED when you chose to go back and fill it in (nothing was copied).
 */
export function useGuardedCopy() {
  const ask = useContext(AskContext) ?? decline;
  return useCallback(<R extends { outcome: string }>(attempt: (confirmedMissing: string[] | null) => Promise<R | CopyMissingResult>) => copyAsking(ask, attempt), [ask]);
}

export { DECLINED };
