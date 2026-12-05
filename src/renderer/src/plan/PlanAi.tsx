import type { TFunction } from "i18next";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PlanChangeTarget, PlanStep } from "../../../shared/api.ts";
import type { PlanView } from "../../../shared/plan.ts";
import { aiErrorKind, aiErrorNeedsSettings } from "../ai-errors.ts";
import { Button } from "../components/Button.tsx";
import { Dialog, DialogClose } from "../components/Dialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { ButtonLink, TextLink } from "../components/Link.tsx";
import { PROVIDER_NAMES, useProviders } from "../drafting-provider.tsx";
import { formatDateTime } from "../format.ts";
import { useLanguage } from "../language.tsx";
import { Eyebrow } from "../shell/WorkArea.tsx";
import { dismissPlanRun, isRunning, startAbcDraft, startPlanChange, startPlanDraft, startPlanReview, stopPlanRun, usePlanRun, type PlanAiRun } from "./ai.ts";
import { fillFrom, herWaiting, namedWaiting, programsMissing, UPDATE_ENTRY_REQUEST } from "./ai-state.ts";
import { failedLine } from "../ai-errors-line.ts";

/*
 * The plan's AI way (the Plan step, PR 2): "Proponer el plan con la IA" (Beta, D32), its
 * progress with the items as they arrive (D8), "Cambio" on an item or a block (D18) and the
 * review's line with "Revisar el plan otra vez" (D19). Every item it saves arrives proposed.
 */

function refusedText(t: TFunction, outcome: string): string {
  return outcome === "busy" ? t("planStep.ai.busy") : outcome === "not-connected" ? t("planStep.ai.notConnected") : outcome === "map-not-approved" ? t("planStep.ai.gate") : t("planStep.ai.notStarted");
}

/** The AI's action, in the AI's color, marked Beta with its note (D32). */
export function PlanAiButton({ caseId, hasPlan, behaviorsApproved, align = "end" }: { caseId: string; hasPlan: boolean; behaviorsApproved: boolean; align?: "start" | "end" }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [refused, setRefused] = useState<string | null>(null);
  const noteId = useId();
  const betaId = useId();
  const offered = providers.provider !== null && !isRunning(run) && behaviorsApproved;
  async function start() {
    if (!providers.provider) return;
    setRefused(null);
    dismissPlanRun(caseId);
    const outcome = await startPlanDraft(caseId, providers.provider);
    if (outcome !== "started") setRefused(outcome);
  }
  return (
    <span className={align === "end" ? "inline-flex flex-col items-end gap-1" : "inline-flex flex-col items-start gap-1"}>
      <span className="inline-flex items-center gap-2">
        <Button variant="ai" disabled={!offered} onClick={() => void start()} aria-describedby={betaId + " " + noteId} data-testid="plan-ai-propose">
          <Icon name="sparkle" />
          {hasPlan ? t("planStep.ai.update") : t("planStep.ai.propose")}
        </Button>
        <span id={betaId} className="rounded-sm border border-accent px-1.5 py-0.5 text-xs font-semibold tracking-wide text-accent uppercase">
          {t("planStep.ai.beta")}
        </span>
      </span>
      <span id={noteId} className="text-xs text-fg-muted">
        {behaviorsApproved ? t("planStep.ai.betaNote") : t("planStep.ai.gate")}
      </span>
      {providers.provider === null && !providers.loading ? (
        <span className="text-xs text-fg-muted">
          {t("planStep.ai.notConnected")} <TextLink to="/settings">{t("planStep.ai.settingsLink")}</TextLink>
        </span>
      ) : null}
      {refused ? (
        <span role="alert" className="text-xs font-medium text-danger">
          {refusedText(t, refused)}
        </span>
      ) : null}
    </span>
  );
}

/** "Proponer ejemplos ABC" (T6): the ABC request on its own, gated like the plan's, in the AI's color. */
export function AbcAiButton({ caseId, hasExamples, behaviorsApproved }: { caseId: string; hasExamples: boolean; behaviorsApproved: boolean }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [refused, setRefused] = useState<string | null>(null);
  const noteId = useId();
  const offered = providers.provider !== null && !isRunning(run) && behaviorsApproved;
  async function start() {
    if (!providers.provider) return;
    setRefused(null);
    dismissPlanRun(caseId);
    const outcome = await startAbcDraft(caseId, providers.provider);
    if (outcome !== "started") setRefused(outcome);
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button variant="ai" disabled={!offered} onClick={() => void start()} aria-describedby={noteId} data-testid="plan-abc-propose">
        <Icon name="sparkle" />
        {hasExamples ? t("planStep.abc.proposeAgain") : t("planStep.abc.propose")}
      </Button>
      <span id={noteId} className="text-xs text-fg-muted">
        {behaviorsApproved ? t("planStep.abc.proposeNote") : t("planStep.ai.gate")}
      </span>
      {providers.provider === null && !providers.loading ? (
        <span className="text-xs text-fg-muted">
          {t("planStep.ai.notConnected")} <TextLink to="/settings">{t("planStep.ai.settingsLink")}</TextLink>
        </span>
      ) : null}
      {refused ? (
        <span role="alert" className="text-xs font-medium text-danger">
          {refusedText(t, refused)}
        </span>
      ) : null}
    </span>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? minutes + " min " + (seconds % 60) + " s" : seconds + " s";
}

const STEP_KEYS: Record<Exclude<PlanStep, "plan-change" | "plan-abc">, "planStep.ai.stepInterventions" | "planStep.ai.stepPrograms" | "planStep.ai.stepGlossary"> = {
  "plan-interventions": "planStep.ai.stepInterventions",
  "plan-programs": "planStep.ai.stepPrograms",
  "plan-glossary": "planStep.ai.stepGlossary",
};

/** Where a run is, while it runs, and how it ended. */
export function PlanAiPanel({ caseId, plan }: { caseId: string; plan: PlanView }) {
  const run = usePlanRun(caseId);
  if (!run) return null;
  return (
    <section aria-live="polite" data-testid="plan-ai-panel" className="flex flex-col gap-2 rounded-md border border-accent bg-mark px-3.5 py-3">
      {run.phase === "running" ? <Running run={run} /> : <Finished run={run} plan={plan} />}
    </section>
  );
}

/**
 * The offer, from the plan (D8; item 157): "Proponer los programas" while only the AI's replacement stubs or her named programs
 * wait, and "Fill what you left empty" while other items she started have empty required fields. It starts the AI where it
 * reaches every waiting item (`fillFrom`).
 */
export function ProposeProgramsOffer({ caseId, plan, fillOnly = false }: { caseId: string; plan: PlanView; fillOnly?: boolean }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [refused, setRefused] = useState<string | null>(null);
  if (!programsMissing(run, plan) || providers.provider === null) return null;
  const from = fillFrom(plan) ?? "programs";
  // Only programs wait (her named ones, or the AI's stubs): the programs offer as before; anything else of hers: the fill offer.
  const fill = herWaiting(plan) - namedWaiting(plan) > 0;
  // The views other than the programs show the offer only when something of hers waits there too.
  if (fillOnly && !fill) return null;
  return (
    <div className="flex flex-col items-start gap-1" data-testid="plan-ai-programs-offer">
      <p className="text-sm">{fill ? t("planStep.ai.fillWaiting", { count: herWaiting(plan) }) : t(namedWaiting(plan) > 0 ? "planStep.ai.programsNamed" : "planStep.ai.programsMissing")}</p>
      <Button
        size="sm"
        variant="ai"
        data-from={from}
        onClick={async () => {
          if (!providers.provider) return;
          setRefused(null);
          dismissPlanRun(caseId);
          const outcome = from === "abc" ? await startAbcDraft(caseId, providers.provider) : await startPlanDraft(caseId, providers.provider, fill ? from : "programs");
          if (outcome !== "started") setRefused(outcome);
        }}
      >
        <Icon name="sparkle" />
        {fill ? t("planStep.ai.fillEmpty") : t("planStep.ai.proposePrograms")}
      </Button>
      {refused ? (
        <p role="alert" className="text-xs font-medium text-danger">
          {refusedText(t, refused)}
        </p>
      ) : null}
    </div>
  );
}

function Running({ run }: { run: PlanAiRun }) {
  const { t } = useTranslation();
  const now = useNow();
  const line = run.reviewing
    ? t("planStep.ai.reviewing")
    : run.stepPhase === "repairing"
      ? run.values > 0
        ? t("planStep.ai.repairing", { count: run.values })
        : t("planStep.ai.repairingAnswer")
      : run.stepPhase === "plain-json"
        ? t("planStep.ai.plainJson")
        : run.characters > 0
          ? t("planStep.ai.writing", { count: run.characters })
          : t("planStep.ai.reading", { provider: PROVIDER_NAMES[run.provider] });
  const steps = Object.keys(STEP_KEYS) as Array<keyof typeof STEP_KEYS>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Eyebrow as="p" className="text-fg-on-accent-subtle">
          {run.kind === "draft" ? t("planStep.ai.working") : run.kind === "change" ? t("planStep.ai.workingChange") : run.kind === "abc" ? t("planStep.ai.workingAbc") : t("planStep.ai.workingReview")}
        </Eyebrow>
        <span className="flex-1" />
        <Button size="sm" onClick={() => stopPlanRun(run)}>
          {t("planStep.ai.stop")}
        </Button>
      </div>
      {run.kind === "draft" ? (
        <ol className="flex flex-col gap-1 text-sm">
          {steps.map((step) => (
            <li key={step} className={step === run.step ? "font-semibold" : run.saved.includes(step) ? "text-success" : "text-fg-muted"}>
              {run.saved.includes(step) ? t("planStep.ai.done") : step === run.step ? t("planStep.ai.now") : t("planStep.ai.next")} {t(STEP_KEYS[step])}
            </li>
          ))}
          <li className={run.reviewing ? "font-semibold" : run.review ? "text-success" : "text-fg-muted"}>
            {run.review ? t("planStep.ai.done") : run.reviewing ? t("planStep.ai.now") : t("planStep.ai.next")} {t("planStep.ai.stepReview")}
          </li>
        </ol>
      ) : null}
      <p className="text-sm">{line}</p>
      {run.previews.length > 0 && run.stepPhase !== "repairing" ? (
        <div className="flex flex-col gap-1" data-testid="plan-ai-arriving">
          <p className="text-xs font-semibold text-fg-on-accent-subtle">
            {t("planStep.ai.arrivedHeading")} · {t("planStep.ai.arrived", { count: run.previews.length })}
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {run.previews.slice(-24).map((preview) => (
              <li key={preview.id} lang="en" className="rounded-sm border border-dashed border-accent bg-ai-subtle px-2 py-0.5 text-xs">
                {preview.title}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs tabular-nums" data-testid="plan-ai-elapsed">
        {t("planStep.ai.elapsed", { total: formatElapsed(now - run.startedAt), step: formatElapsed(now - run.stepStartedAt) })}
      </p>
      {run.kind === "draft" ? <p className="text-xs text-fg-muted">{t("planStep.ai.time")}</p> : null}
    </>
  );
}

/** Errors of the plan's own that say what happened in her terms, not as a provider's failure. */
const PLAN_ERRORS: Record<string, "planStep.ai.changeConflict" | "planStep.ai.nothingToReview"> = { item_changed: "planStep.ai.changeConflict", nothing_to_review: "planStep.ai.nothingToReview" };

function Finished({ run, plan }: { run: PlanAiRun; plan: PlanView }) {
  const { t } = useTranslation();
  const outcome = run.outcome;
  const own = outcome && "code" in outcome && outcome.code ? PLAN_ERRORS[outcome.code] : undefined;
  const message =
    outcome?.kind === "saved"
      ? run.kind === "review"
        ? t("planStep.ai.savedReview", { count: run.findings })
        : run.kind === "change"
          ? t("planStep.ai.savedChange")
          : run.kind === "abc"
            ? t("planStep.ai.savedAbc")
            : t("planStep.ai.saved")
      : outcome?.kind === "partial"
        ? t("planStep.ai.partial")
        : outcome?.kind === "stopped"
          ? t("planStep.ai.stopped")
          : outcome?.kind === "refused"
            ? t("planStep.ai.refused")
            : t("planStep.ai.failed");
  const failure = !own && (outcome?.kind === "failed" || outcome?.kind === "partial") ? outcome : null;
  const kind = failure?.code ? aiErrorKind(failure.code) : null;
  return (
    <>
      <p role={outcome?.kind === "saved" ? undefined : "alert"} className="text-sm font-medium" data-testid="plan-ai-outcome" data-outcome={outcome?.kind} data-code={own ? (outcome as { code: string }).code : undefined}>
        {own ? t(own) : message}
        {kind ? ` ${t(`section.failedWhy.${kind}`)}` : null}
      </p>
      {kind && aiErrorNeedsSettings(kind) ? (
        <div>
          <ButtonLink to="/settings" size="sm">
            {t("planStep.ai.settingsLink")}
          </ButtonLink>
        </div>
      ) : null}
      {failure?.message ? (
        <details className="text-sm text-fg-muted">
          <summary className="w-fit cursor-pointer rounded-sm underline underline-offset-2 hover:decoration-2">{t("section.technicalDetails")}</summary>
          <p lang="en" className="mt-1 break-words">
            {failure.message}
          </p>
        </details>
      ) : null}
      {outcome?.kind !== "saved" && run.previews.length > 0 ? <p className="text-sm">{t("planStep.ai.previewsNotSaved")}</p> : null}
      {run.problems > 0 ? <p className="text-sm text-warning">{t("planStep.ai.problems", { count: run.problems })}</p> : null}
      {run.shortfall ? (
        <p className="text-sm">
          {t("planStep.ai.shortfall")} <span lang="en">{run.shortfall}</span>
        </p>
      ) : null}
      {run.kind === "draft" && run.review === "failed" ? <p className="text-sm text-warning">{t("planStep.ai.reviewFailedLine")}</p> : null}
      {run.kind === "draft" || run.kind === "change" ? <ProposeProgramsOffer caseId={run.caseId} plan={plan} /> : null}
      <div>
        <Button size="sm" onClick={() => dismissPlanRun(run.caseId)}>
          {t("planStep.ai.dismiss")}
        </Button>
      </div>
    </>
  );
}

/** "Cambio" (D18): her words for one item, or for a whole block; one small request. */
export function PlanChangeButton({ caseId, target, name, block = false, describedBy, disabled = false }: { caseId: string; target: PlanChangeTarget; name: string; block?: boolean; describedBy?: string; disabled?: boolean }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  if (providers.provider === null) return null;
  async function send() {
    if (!providers.provider || text.trim() === "") return;
    setRefused(null);
    dismissPlanRun(caseId);
    const outcome = await startPlanChange(caseId, providers.provider, target, text.trim());
    if (outcome !== "started") return setRefused(outcome);
    setOpen(false);
    setText("");
  }
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="sm" variant={block ? "ai" : "secondary"} disabled={disabled || isRunning(run)} aria-describedby={describedBy} data-testid={block ? "plan-block-change" : "plan-item-change"}>
          <Icon name="sparkle" />
          {block ? t("planStep.ai.blockChange") : t("planStep.ai.change")}
        </Button>
      }
      title={block ? t("planStep.ai.blockChangeTitle", { name }) : t("planStep.ai.changeTitle", { name })}
      popupClassName="w-[min(36rem,calc(100vw-2rem))]"
    >
      <div className="mt-2 flex flex-col gap-3">
        <p className="text-sm">{block ? t("planStep.ai.blockChangeNote") : t("planStep.ai.changeNote")}</p>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {t("planStep.ai.changeLabel")}
          <textarea value={text} placeholder={t("planStep.ai.changePlaceholder")} onChange={(event) => setText(event.target.value)} className="field-sizing-content min-h-24 max-h-[50dvh] w-full resize-y rounded-md border border-border-control bg-surface px-3 py-2 text-md font-normal text-fg" />
        </label>
        {refused ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {refusedText(t, refused)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose render={<Button />}>{t("planStep.ai.cancel")}</DialogClose>
          <Button variant="ai" disabled={text.trim() === ""} onClick={() => void send()}>
            {t("planStep.ai.changeSend")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** "Actualizar la entrada" (D14): on an entry marked out of date with its strategy, a Cambio with a fixed request. */
export function PlanEntryUpdateButton({ caseId, itemId }: { caseId: string; itemId: string }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const [refused, setRefused] = useState<string | null>(null);
  if (providers.provider === null) return null;
  return (
    <>
      <Button
        size="sm"
        variant="ai"
        disabled={isRunning(run)}
        data-testid="plan-entry-update"
        onClick={async () => {
          if (!providers.provider) return;
          setRefused(null);
          dismissPlanRun(caseId);
          const outcome = await startPlanChange(caseId, providers.provider, { part: "glossary", itemId }, UPDATE_ENTRY_REQUEST);
          if (outcome !== "started") setRefused(outcome);
        }}
      >
        <Icon name="sparkle" />
        {t("planStep.ai.updateEntry")}
      </Button>
      {refused ? (
        <span role="alert" className="text-xs font-medium text-danger">
          {refusedText(t, refused)}
        </span>
      ) : null}
    </>
  );
}

/** The review's line (D19): when the AI last reviewed the plan and how many warnings, and "Revisar el plan otra vez". */
export function PlanReviewLine({ caseId, plan }: { caseId: string; plan: PlanView }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const providers = useProviders();
  const run = usePlanRun(caseId);
  const review = plan.review;
  const [refused, setRefused] = useState<string | null>(null);
  // Nothing to review in an empty plan (review of PR 2, nit 11).
  const empty = (["strategies", "interventions", "programs", "glossary"] as const).every((part) => plan.parts[part].items.every((item) => item.decision === "rejected"));
  const status = !review ? t("planStep.ai.reviewNone") : review.status === "failed" ? failedLine(t("planStep.ai.reviewFailed"), review.failure, t) : t("planStep.ai.reviewDone", { count: review.findings.length, when: formatDateTime(language, review.at) });
  return (
    <div className="flex flex-col items-start gap-1.5" data-testid="plan-review-line">
      <p className={review?.status === "failed" ? "text-sm text-warning" : "text-sm"}>{status}</p>
      {providers.provider ? (
        <Button
          size="sm"
          variant="ai"
          disabled={isRunning(run) || empty}
          onClick={async () => {
            if (!providers.provider) return;
            setRefused(null);
            dismissPlanRun(caseId);
            const outcome = await startPlanReview(caseId, providers.provider);
            if (outcome !== "started") setRefused(outcome);
          }}
        >
          <Icon name="sparkle" />
          {t("planStep.ai.reviewAgain")}
        </Button>
      ) : null}
      {refused ? (
        <p role="alert" className="text-xs font-medium text-danger">
          {refusedText(t, refused)}
        </p>
      ) : null}
    </div>
  );
}
