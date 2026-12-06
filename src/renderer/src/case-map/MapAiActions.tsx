import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MapFocus } from "../../../shared/case-map.ts";
import { Button } from "../components/Button.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { CorrectBox } from "../components/CorrectBox.tsx";
import { Icon } from "../components/Icon.tsx";
import { cn } from "../components/cn.ts";
import { useProviders } from "../drafting-provider.tsx";
import { isDrafting, startMapDraft, useMapDraft, useMapReview } from "./draft.ts";

/*
 * The AI's actions on the map, beside her own editing (item 157, PR 2; the owner's decisions of 5 and 6 Dec 2026: one mode, she
 * and the AI work together). On a field: Complete (✨) when it is empty, Correct (✏️) when the AI wrote it; on an item: "Complete
 * this item" and Correct on its AI fields; on a part: Correct on the part's AI result. Each is one small request with the
 * assessment's whole context. Inside an approved part she confirms first, and the part loses its approval (D3).
 */

/** What she asks for; whether she confirmed an approved part is added here. */
export type FocusAsk = Omit<MapFocus, "approvedConfirmed">;

/** Where a request was asked for: a field, an item or the part, so a refusal is said there only (review of PR 2, S6). */
export function focusKey(ask: Pick<FocusAsk, "itemId" | "fields">): string {
  return ask.itemId === null ? "part" : ask.itemId + ":" + (ask.fields.length > 0 ? ask.fields.join(",") : "*");
}

/**
 * Starts focused requests: asks first when the part is approved now (also for "Try again": a confirmation is never reused, review
 * of PR 2, S5), says once, where it was asked, when it could not start.
 */
export function useMapFocus(caseId: string, approvedOf: (part: MapFocus["part"]) => boolean) {
  const { t } = useTranslation();
  const providers = useProviders();
  const draft = useMapDraft(caseId);
  const reviewing = useMapReview(caseId)?.phase === "running";
  const [pending, setPending] = useState<FocusAsk | null>(null);
  const [refusal, setRefusal] = useState<{ outcome: string; at: string } | null>(null);
  const busy = isDrafting(draft) || reviewing;
  const working = isDrafting(draft) ? (draft?.focus ?? null) : null;
  async function go(ask: FocusAsk, approvedConfirmed: boolean) {
    if (!providers.provider) return;
    setRefusal(null);
    const outcome = await startMapDraft(caseId, providers.provider, { units: [], onlySourceId: null, focus: { ...ask, approvedConfirmed } });
    if (outcome !== "started") setRefusal({ outcome, at: focusKey(ask) });
  }
  function start(ask: FocusAsk) {
    if (approvedOf(ask.part)) setPending(ask);
    else void go(ask, false);
  }
  /** The refusal of the request asked for at this place, or null. */
  const refusedAt = (at: string) => (refusal?.at === at ? refusal.outcome : null);
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={t("caseMap.fieldAi.approvedTitle")}
      confirmLabel={t("caseMap.fieldAi.approvedConfirm")}
      cancelLabel={t("caseMap.cancel")}
      onConfirm={() => {
        const ask = pending;
        setPending(null);
        if (ask) void go(ask, true);
      }}
    >
      <p>{t("caseMap.fieldAi.approvedBody")}</p>
    </ConfirmDialog>
  );
  return { connected: providers.provider !== null, busy, working, refusedAt, start, dialog };
}

export type MapFocusControl = ReturnType<typeof useMapFocus>;

/** Whether a request at work is about this field (or this whole item). */
function worksOn(working: MapFocus | null, itemId: string, field: string | null): boolean {
  if (!working || working.itemId !== itemId) return false;
  return field === null ? working.fields.length === 0 : working.fields.length === 0 || working.fields.includes(field);
}

function Refused({ outcome }: { outcome: string | null }) {
  const { t } = useTranslation();
  if (!outcome) return null;
  return (
    <p role="alert" className="text-xs font-medium text-danger">
      {outcome === "busy" ? t("caseMap.fieldAi.busy") : outcome === "not-connected" ? t("caseMap.ai.notConnected") : t("caseMap.ai.notStarted")}
    </p>
  );
}

function Working() {
  const { t } = useTranslation();
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-on-accent-subtle">
      <Icon name="sparkle" className="animate-pulse text-accent motion-reduce:animate-none" />
      {t("caseMap.fieldAi.working")}
    </span>
  );
}

/**
 * A field's AI actions, under it: shown when the field is hovered or holds the focus, always on a touch screen and while she
 * corrects it or the AI works on it, so they never clutter the form. Complete on an empty field; Correct on one the AI wrote.
 */
export function FieldAi({
  control,
  itemId,
  field,
  label,
  can,
  beforeStart,
  ask,
}: {
  control: MapFocusControl;
  itemId: string;
  field: string;
  label: string;
  can: "complete" | "correct";
  /** Saves what she typed first, so the request reads it; false when it could not be saved. */
  beforeStart: () => Promise<boolean>;
  ask: (action: "complete" | "correct", fields: string[], correction: string | null) => FocusAsk;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const working = worksOn(control.working, itemId, field);
  const refused = control.refusedAt(focusKey({ itemId, fields: [field] }));
  const shown = open || working || refused !== null;
  async function send(action: "complete" | "correct", correction: string | null) {
    if (!(await beforeStart())) return;
    control.start(ask(action, [field], correction));
  }
  return (
    <div className={cn("flex flex-col gap-1.5 @lg:pl-44", shown ? "" : "opacity-0 group-focus-within/field:opacity-100 group-hover/field:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100")}>
      <div className="flex flex-wrap items-center gap-1.5">
        {working ? (
          <Working />
        ) : can === "complete" ? (
          <Button size="sm" variant="ai" data-testid={`field-complete-${field}`} aria-label={t("caseMap.fieldAi.completeField", { field: label })} disabled={control.busy} onClick={() => void send("complete", null)}>
            <Icon name="sparkle" />
            {t("caseMap.fieldAi.complete")}
          </Button>
        ) : (
          <Button size="sm" variant="ai" data-testid={`field-correct-${field}`} aria-expanded={open} aria-label={t("caseMap.fieldAi.correctField", { field: label })} disabled={control.busy} onClick={() => setOpen((value) => !value)}>
            <Icon name="pencil" />
            {t("caseMap.fieldAi.correct")}
          </Button>
        )}
      </div>
      {open && can === "correct" ? (
        <CorrectBox
          testId={`field-correct-box-${field}`}
          hint={t("caseMap.fieldAi.fieldHint")}
          disabled={control.busy}
          onCorrect={(correction) => void send("correct", correction)}
        />
      ) : null}
      {working ? null : <Refused outcome={refused} />}
    </div>
  );
}

/**
 * An item's AI actions, by its title: "Complete this item" fills all its empty fields in one request (PR C's merge), and Correct
 * works on the fields the AI wrote in it. Offered only when there is something to do.
 */
export function ItemAi({
  control,
  itemId,
  completable,
  correctable,
  beforeStart,
  ask,
}: {
  control: MapFocusControl;
  itemId: string;
  completable: boolean;
  correctable: boolean;
  beforeStart: () => Promise<boolean>;
  ask: (action: "complete" | "correct", fields: string[], correction: string | null) => FocusAsk;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!control.connected || (!completable && !correctable)) return null;
  const working = worksOn(control.working, itemId, null);
  async function send(action: "complete" | "correct", correction: string | null) {
    if (!(await beforeStart())) return;
    control.start(ask(action, [], correction));
  }
  return (
    <div data-testid="item-ai" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {working ? <Working /> : null}
        {completable && !working ? (
          <Button size="sm" variant="ai" data-testid="item-complete" disabled={control.busy} onClick={() => void send("complete", null)}>
            <Icon name="sparkle" />
            {t("caseMap.fieldAi.completeItem")}
          </Button>
        ) : null}
        {correctable && !working ? (
          <Button size="sm" variant="ai" data-testid="item-correct" aria-expanded={open} disabled={control.busy} onClick={() => setOpen((value) => !value)}>
            <Icon name="pencil" />
            {t("caseMap.fieldAi.correctItem")}
          </Button>
        ) : null}
      </div>
      {open && correctable ? <CorrectBox testId="item-correct-box" hint={t("caseMap.fieldAi.itemHint")} disabled={control.busy} onCorrect={(correction) => void send("correct", correction)} /> : null}
      {working ? null : <Refused outcome={control.refusedAt(focusKey({ itemId, fields: [] }))} />}
    </div>
  );
}

/** Correct on the part's AI result, under "Propose this part with the AI" (item 157, PR 2). */
export function PartCorrect({ control, ask, children }: { control: MapFocusControl; ask: (correction: string) => FocusAsk; children?: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const working = control.working !== null && control.working.itemId === null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {working ? (
          <Working />
        ) : (
          <Button size="sm" variant="ai" data-testid="part-correct" aria-expanded={open} disabled={control.busy} onClick={() => setOpen((value) => !value)}>
            <Icon name="pencil" />
            {t("caseMap.fieldAi.correctPart")}
          </Button>
        )}
        {children}
      </div>
      {open ? <CorrectBox testId="part-correct-box" hint={t("caseMap.fieldAi.partHint")} disabled={control.busy} onCorrect={(correction) => control.start(ask(correction))} /> : null}
      {working ? null : <Refused outcome={control.refusedAt("part")} />}
    </div>
  );
}
