import type { TFunction } from "i18next";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { acceptedAsItWas, planCompletableFields, planCorrectableFields, planViewHasAccepted, planViewHasAiResult, type FillPart, type PlanFocus, type PlanView } from "../../../shared/plan.ts";
import { Button } from "../components/Button.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { CorrectBox } from "../components/CorrectBox.tsx";
import { Icon } from "../components/Icon.tsx";
import { useProviders } from "../drafting-provider.tsx";
import { dismissPlanRun, isRunning, planFocusKey, startAbcDraft, startPlanFocus, usePlanRun } from "./ai.ts";

/*
 * The AI's actions on the plan, beside her own editing (item 157, PR 3; the owner's decisions of 5 and 6 Dec 2026: one mode, she and
 * the AI work together), as on the case map (PR 2). On an item: "Complete this item" and Correct on what the AI wrote in it, and the
 * same on each field: Complete (✨) on an empty one, Correct (✏️) on one the AI wrote. On a view: Correct on its AI result. On an ABC
 * behavior: "Propose examples for this behavior". Each is one small request with the whole assessment's context. On an item of the
 * AI's she accepted as it was, she confirms first, and what the AI changes is a proposal again (D3).
 */

/** What she asks for; whether she confirmed is added here. */
export type PlanFocusAsk = Omit<PlanFocus, "acceptedConfirmed">;

function refusedLine(t: TFunction, outcome: string): string {
  return outcome === "busy" ? t("planStep.fieldAi.busy") : outcome === "not-connected" ? t("planStep.ai.notConnected") : outcome === "map-not-approved" ? t("planStep.ai.gate") : t("planStep.ai.notStarted");
}

/** Starts focused requests: asks first on an accepted item of the AI's (never reusing a confirmation), says once, where it was asked, when it could not start. */
export function usePlanFocus(caseId: string) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [pending, setPending] = useState<PlanFocusAsk | null>(null);
  const [refusal, setRefusal] = useState<{ outcome: string; at: string } | null>(null);
  const busy = isRunning(run);
  const working = busy && run?.kind === "change" ? run.target : null;
  async function go(ask: PlanFocusAsk, acceptedConfirmed: boolean) {
    if (!providers.provider) return;
    setRefusal(null);
    dismissPlanRun(caseId);
    const outcome = await startPlanFocus(caseId, providers.provider, { ...ask, acceptedConfirmed });
    if (outcome !== "started") setRefusal({ outcome, at: planFocusKey(ask) });
  }
  function start(ask: PlanFocusAsk, needsConfirm: boolean) {
    if (needsConfirm) setPending(ask);
    else void go(ask, false);
  }
  const refusedAt = (at: string) => (refusal?.at === at ? refusal.outcome : null);
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={pending?.itemId === null ? t("planStep.fieldAi.acceptedViewTitle") : t("planStep.fieldAi.acceptedTitle")}
      confirmLabel={t("planStep.fieldAi.acceptedConfirm")}
      cancelLabel={t("planStep.ai.cancel")}
      onConfirm={() => {
        const ask = pending;
        setPending(null);
        if (ask) void go(ask, true);
      }}
    >
      <p>{pending?.itemId === null ? t("planStep.fieldAi.acceptedViewBody") : t("planStep.fieldAi.acceptedBody")}</p>
    </ConfirmDialog>
  );
  return { connected: providers.provider !== null, busy, working, refusedAt, start, dialog };
}

export type PlanFocusControl = ReturnType<typeof usePlanFocus>;

function Working() {
  const { t } = useTranslation();
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-on-accent-subtle">
      <Icon name="sparkle" className="animate-pulse text-accent motion-reduce:animate-none" />
      {t("planStep.fieldAi.working")}
    </span>
  );
}

function Refused({ outcome }: { outcome: string | null }) {
  const { t } = useTranslation();
  if (!outcome) return null;
  return (
    <p role="alert" className="text-xs font-medium text-danger">
      {refusedLine(t, outcome)}
    </p>
  );
}

/**
 * An item's AI actions, on its card: "Complete this item" (✨) fills all its empty fields in one request, Correct (✏️) works on the
 * fields the AI wrote in it; under them, the same for one field at a time. A field of hers offers neither: she edits it. Nothing
 * shows when there is nothing to do, and never on a rejected item.
 */
export function PlanItemAi({ control, part, item, labelOf }: { control: PlanFocusControl; part: FillPart; item: Record<string, unknown> & { id: string }; labelOf: (field: string) => string }) {
  const { t } = useTranslation();
  // What is open: the item's correction ("*") or one field's.
  const [open, setOpen] = useState<string | null>(null);
  if (!control.connected) return null;
  const completable = planCompletableFields(part, item);
  const correctable = planCorrectableFields(part, item);
  if (completable.length === 0 && correctable.length === 0) return null;
  const confirm = acceptedAsItWas(item);
  const ask = (action: PlanFocus["action"], fields: string[], correction: string | null): PlanFocusAsk => ({ part, itemId: item.id, view: null, fields, action, correction });
  const send = (action: PlanFocus["action"], fields: string[], correction: string | null) => {
    setOpen(null);
    control.start(ask(action, fields, correction), confirm);
  };
  const workingHere = control.working !== null && control.working.startsWith(item.id + ":");
  const refused = [planFocusKey({ itemId: item.id, fields: [], view: null }), ...[...completable, ...correctable].map((field) => planFocusKey({ itemId: item.id, fields: [field], view: null }))].map(control.refusedAt).find((outcome) => outcome !== null) ?? null;
  const chip = (field: string, action: PlanFocus["action"]) => {
    const label = labelOf(field);
    return (
      <Button
        key={action + field}
        size="sm"
        variant="ai"
        data-testid={`plan-field-${action}-${field}`}
        aria-label={action === "complete" ? t("planStep.fieldAi.completeField", { field: label }) : t("planStep.fieldAi.correctField", { field: label })}
        aria-expanded={action === "correct" ? open === field : undefined}
        disabled={control.busy}
        onClick={() => (action === "complete" ? send("complete", [field], null) : setOpen(open === field ? null : field))}
      >
        <Icon name={action === "complete" ? "sparkle" : "pencil"} />
        {label}
      </Button>
    );
  };
  return (
    <section data-testid="plan-item-ai" aria-label={t("planStep.fieldAi.label")} className="flex flex-col gap-2 rounded-md border border-dashed border-accent px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {workingHere ? <Working /> : null}
        {completable.length > 0 && !workingHere ? (
          <Button size="sm" variant="ai" data-testid="plan-item-complete" disabled={control.busy} onClick={() => send("complete", [], null)}>
            <Icon name="sparkle" />
            {t("planStep.fieldAi.completeItem")}
          </Button>
        ) : null}
        {correctable.length > 0 && !workingHere ? (
          <Button size="sm" variant="ai" data-testid="plan-item-correct" aria-expanded={open === "*"} disabled={control.busy} onClick={() => setOpen(open === "*" ? null : "*")}>
            <Icon name="pencil" />
            {t("planStep.fieldAi.correctItem")}
          </Button>
        ) : null}
      </div>
      {workingHere ? null : (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
          <span>{t("planStep.fieldAi.oneField")}</span>
          {completable.map((field) => chip(field, "complete"))}
          {correctable.map((field) => chip(field, "correct"))}
        </div>
      )}
      {open !== null ? (
        <CorrectBox
          testId={open === "*" ? "plan-item-correct-box" : `plan-field-correct-box-${open}`}
          hint={open === "*" ? t("planStep.fieldAi.itemHint") : t("planStep.fieldAi.fieldHint", { field: labelOf(open) })}
          disabled={control.busy}
          onCorrect={(correction) => send("correct", open === "*" ? [] : [open], correction)}
        />
      ) : null}
      {workingHere ? null : <Refused outcome={refused} />}
    </section>
  );
}

/** Correct on a view's AI result (a function's block, the programs, the glossary, the caregiver goals, the ABC examples), after what proposes it. */
export function PlanViewCorrect({ caseId, plan, view, children }: { caseId: string; plan: PlanView; view: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const control = usePlanFocus(caseId);
  const [open, setOpen] = useState(false);
  const key = planFocusKey({ itemId: null, fields: [], view });
  const has = control.connected && planViewHasAiResult(plan, view);
  if (!has && !children) return null;
  const working = control.working === key;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {has ? (
          working ? (
            <Working />
          ) : (
            <Button size="sm" variant="ai" data-testid="plan-view-correct" aria-expanded={open} disabled={control.busy} onClick={() => setOpen((value) => !value)}>
              <Icon name="pencil" />
              {t("planStep.fieldAi.correctView")}
            </Button>
          )
        ) : null}
      </div>
      {open && has ? (
        <CorrectBox
          testId="plan-view-correct-box"
          hint={t("planStep.fieldAi.viewHint")}
          disabled={control.busy}
          onCorrect={(correction) => {
            setOpen(false);
            control.start({ part: null, itemId: null, view, fields: [], action: "correct", correction }, planViewHasAccepted(plan, view));
          }}
        />
      ) : null}
      {working ? null : <Refused outcome={control.refusedAt(key)} />}
      {control.dialog}
    </div>
  );
}

/** "Propose examples for this behavior" (item 157, PR 3): the ABC request for one behavior; it replaces only that behavior's undecided examples of the AI. */
export function AbcBehaviorPropose({ caseId, behaviorId, behaviorsApproved, hasExamples }: { caseId: string; behaviorId: string; behaviorsApproved: boolean; hasExamples: boolean }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [refused, setRefused] = useState<string | null>(null);
  if (providers.provider === null) return null;
  const working = isRunning(run) && run?.kind === "abc" && run.target === behaviorId;
  return (
    <span className="inline-flex flex-col items-start gap-1">
      {working ? (
        <Working />
      ) : (
        <Button
          size="sm"
          variant="ai"
          data-testid="plan-abc-behavior-propose"
          disabled={isRunning(run) || !behaviorsApproved}
          onClick={async () => {
            if (!providers.provider) return;
            setRefused(null);
            dismissPlanRun(caseId);
            const outcome = await startAbcDraft(caseId, providers.provider, behaviorId);
            if (outcome !== "started") setRefused(outcome);
          }}
        >
          <Icon name="sparkle" />
          {hasExamples ? t("planStep.fieldAi.abcBehaviorAgain") : t("planStep.fieldAi.abcBehavior")}
        </Button>
      )}
      {refused ? (
        <span role="alert" className="text-xs font-medium text-danger">
          {refusedLine(t, refused)}
        </span>
      ) : null}
    </span>
  );
}
