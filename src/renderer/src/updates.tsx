import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InstallUpdateResult, UpdateState } from "../../shared/api.ts";
import { Button } from "./components/Button.tsx";
import { Icon } from "./components/Icon.tsx";

const NONE: UpdateState = { notice: { kind: "none" }, dismissed: false, restarting: false };

/** The update's state from the main process (src/main/updates.ts), kept current. */
export function useUpdateState(): UpdateState {
  const [state, setState] = useState<UpdateState>(NONE);
  useEffect(() => {
    let current = true;
    const stop = window.aba.onUpdateState((next) => setState(next));
    window.aba.getUpdateState().then(
      (next) => {
        if (current) setState(next);
      },
      () => undefined,
    );
    return () => {
      current = false;
      stop();
    };
  }, []);
  return state;
}

type Message = Exclude<InstallUpdateResult["outcome"], "restarting"> | "failed";

/** "Actualizar ahora" (Windows) or "Abrir la página de descarga" (Mac), and what to say when it did not go. */
function useUpdateActions() {
  const [message, setMessage] = useState<Message | null>(null);
  const [working, setWorking] = useState(false);
  async function installNow() {
    setWorking(true);
    setMessage(null);
    try {
      const result = await window.aba.installUpdateNow();
      if (result.outcome !== "restarting") setMessage(result.outcome);
    } catch {
      setMessage("failed");
    } finally {
      setWorking(false);
    }
  }
  async function openPage() {
    setMessage(null);
    const opened = await window.aba.openUpdatePage().catch(() => false);
    if (!opened) setMessage("failed");
  }
  return { message, working, installNow, openPage };
}

function messageKey(message: Message) {
  return ({ "ai-running": "updates.aiRunning", "not-saved": "updates.notSaved", "still-saving": "updates.stillSaving", "not-ready": "updates.notReady", failed: "updates.failed" } as const)[message];
}

/**
 * The update notice, one line above every screen (AppShell), until she chooses "Más tarde".
 * Windows: the new version is downloaded; "Actualizar ahora" or it installs when she closes
 * the app. Mac: a newer release, with its download page.
 */
export function UpdateBar() {
  const { t } = useTranslation();
  const state = useUpdateState();
  const { message, working, installNow, openPage } = useUpdateActions();
  const { notice } = state;
  if (notice.kind === "none" || (state.dismissed && !state.restarting)) return null;
  return (
    <aside
      aria-label={t("updates.region")}
      data-testid="update-bar"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-accent-subtle px-5 py-2 text-sm text-fg-on-accent-subtle"
    >
      <Icon name="download" />
      <p className="min-w-0 flex-1">{state.restarting ? t("updates.restarting") : notice.kind === "ready" ? t("updates.ready", { version: notice.version }) : t("updates.available", { version: notice.version })}</p>
      {state.restarting ? null : (
        <div className="flex flex-wrap gap-2">
          {notice.kind === "ready" ? (
            <Button size="sm" variant="primary" disabled={working} focusableWhenDisabled onClick={() => void installNow()}>
              {t("updates.installNow")}
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={() => void openPage()}>
              {t("updates.openPage")}
            </Button>
          )}
          <Button size="sm" onClick={() => void window.aba.dismissUpdate()}>
            {t("updates.later")}
          </Button>
        </div>
      )}
      <p role="status" className="w-full empty:hidden font-medium" data-testid="update-message">
        {message ? t(messageKey(message)) : null}
      </p>
    </aside>
  );
}

/** Settings: what the update check does, and the update waiting, if any (even after "Más tarde"). */
export function UpdateSettings() {
  const { t } = useTranslation();
  const state = useUpdateState();
  const { message, working, installNow, openPage } = useUpdateActions();
  const { notice } = state;
  return (
    <div className="flex flex-col gap-2.5" data-testid="update-settings">
      <p className="max-w-measure text-fg-muted">{t("updates.settingsNote")}</p>
      {notice.kind !== "none" ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p>{notice.kind === "ready" ? t("updates.settingsReady", { version: notice.version }) : t("updates.settingsAvailable", { version: notice.version })}</p>
          {state.restarting ? null : notice.kind === "ready" ? (
            <Button size="sm" disabled={working} focusableWhenDisabled onClick={() => void installNow()}>
              {t("updates.installNow")}
            </Button>
          ) : (
            <Button size="sm" onClick={() => void openPage()}>
              {t("updates.openPage")}
            </Button>
          )}
        </div>
      ) : null}
      <p role="status" className={state.restarting ? "max-w-measure text-sm text-fg-muted empty:hidden" : "max-w-measure text-sm font-medium text-danger empty:hidden"}>
        {state.restarting ? t("updates.restarting") : message ? t(messageKey(message)) : null}
      </p>
    </div>
  );
}
