import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AiReviewFinding, AiReviewKind } from "../../../shared/ai-review.ts";
import { acceptedAsItWas, DECIDING_VIEWS, planCorrectableFields, viewItems, type PlanView } from "../../../shared/plan.ts";
import { REPORT_SECTIONS, type ReportSectionId } from "../../../shared/report-sections.ts";
import { versionToCopy, type SectionSummary } from "../../../shared/sections.ts";
import { aiErrorKind } from "../ai-errors.ts";
import { failedLine } from "../ai-errors-line.ts";
import { dismissFinding, markFixing, startAiReview, stopAiReview, useAiReview, type AiReviewRun } from "../ai-review.ts";
import { casePath } from "../case-steps.tsx";
import { Button } from "../components/Button.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { ButtonLink, TextLink } from "../components/Link.tsx";
import { useProviders } from "../drafting-provider.tsx";
import { currentPlanRun, startPlanFocus, usePlanRun } from "../plan/ai.ts";
import { currentSectionGeneration, isRunning, startSectionGeneration, useSectionGeneration } from "../section-generation.tsx";

/*
 * "Review the whole assessment with the AI" in Review and copy (item 157, PR 5; the audit's G8), in place of the dashed "Soon" card.
 * The AI reads every section with text, the accepted Plan, the documents and the rest of the assessment, and reports contradictions,
 * missing parts, payer problems, open marks and writing-rule breaks. Each finding shows under the section (or the Plan's section of
 * ABA Matrix) it is about, with its paragraph, and three ways to act on it: "Fix with the AI" (one focused correction of that paragraph
 * or field, through the section's paragraph change or Correct and the Plan's Correct; on her own paragraph only after a confirmation
 * that quotes it), "Go there" (to fix it by hand), and "Dismiss". Nothing is saved in the case: a new review replaces the findings.
 */

const KIND_ICONS: Record<AiReviewKind, IconName> = { contradiction: "alert", "missing-part": "plus", payer: "report", "open-mark": "flag", writing: "pencil" };

/** The AI card of the two ways: what the review does, its button, and where it is. */
export function useAiReviewCard(caseId: string, hasText: boolean) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = useAiReview(caseId);
  const [refused, setRefused] = useState<string | null>(null);
  const running = run?.phase === "running";
  async function start() {
    if (!providers.provider) return;
    setRefused(null);
    const outcome = await startAiReview(caseId, providers.provider);
    if (outcome !== "started") setRefused(outcome);
  }
  const actions = running ? (
    <Button size="md" data-testid="ai-review-stop" onClick={() => run && stopAiReview(run)}>
      <Icon name="stop" />
      {t("review.ai.stop")}
    </Button>
  ) : (
    <Button variant="ai" data-testid="ai-review-start" disabled={!hasText || providers.loading} onClick={() => void start()}>
      <Icon name="sparkle" />
      {run?.findings ? t("review.ai.again") : t("review.ai.start")}
    </Button>
  );
  const body = (
    <>
      {t("review.ai.body")}
      {!hasText ? <span className="mt-1 block text-sm text-fg-muted">{t("review.ai.nothingYet")}</span> : null}
      <RunStatus run={run} refused={refused} />
    </>
  );
  return { title: t("review.ai.title"), body, actions, connected: providers.provider !== null || providers.loading };
}

function RunStatus({ run, refused }: { run: AiReviewRun | null; refused: string | null }) {
  const { t } = useTranslation();
  if (refused) {
    return (
      <span role="alert" data-testid="ai-review-refused" className="mt-2 block text-sm font-medium text-danger">
        {refused === "busy" ? t("review.ai.busy") : refused === "not-connected" ? t("review.ai.notConnected") : t("review.ai.notStarted")}
      </span>
    );
  }
  if (!run) return null;
  if (run.phase === "running") {
    return (
      <span role="status" data-testid="ai-review-running" className="mt-2 flex items-center gap-1.5 text-sm font-medium text-fg-on-accent-subtle">
        <Icon name="sparkle" className="animate-pulse text-accent motion-reduce:animate-none" />
        {run.requests > 1 ? t("review.ai.runningParts", { done: run.done, total: run.requests }) : t("review.ai.running")}
      </span>
    );
  }
  if (run.outcome?.kind === "stopped") return <span className="mt-2 block text-sm text-fg-muted">{t("review.ai.stopped")}</span>;
  if (run.outcome?.kind === "failed") {
    const kind = aiErrorKind(run.outcome.code);
    return (
      <span role="alert" data-testid="ai-review-failed" className="mt-2 block text-sm font-medium text-danger">
        {t("review.ai.failed")} {run.outcome.code === "nothing_to_review" ? t("review.ai.nothingYet") : t(`section.failedWhy.${kind}`)}
      </span>
    );
  }
  const findings = run.findings ?? [];
  const open = findings.filter((finding) => !run.dismissed.has(finding.id));
  const sections = new Set(open.map((finding) => (finding.target.kind === "section" ? finding.target.sectionId : "plan")));
  return (
    <span data-testid="ai-review-done" className="mt-2 flex flex-col gap-1 text-sm">
      <span className={open.length > 0 ? "font-medium text-warning" : "font-medium text-success"}>
        {findings.length === 0 ? t("review.ai.noFindings") : open.length === 0 ? t("review.ai.allHandled") : t("review.ai.found", { count: open.length, places: sections.size })}
      </span>
      {open.length > 0 ? <KindCounts findings={open} /> : null}
      {run.failed > 0 ? <span className="text-danger">{failedLine(t("review.ai.partFailed", { count: run.failed, total: run.requests }), run.failure, t)}</span> : null}
    </span>
  );
}

function KindCounts({ findings }: { findings: readonly AiReviewFinding[] }) {
  const { t } = useTranslation();
  const counts = new Map<AiReviewKind, number>();
  for (const finding of findings) counts.set(finding.kind, (counts.get(finding.kind) ?? 0) + 1);
  return (
    <span className="flex flex-wrap gap-1.5">
      {[...counts].map(([kind, count]) => (
        <span key={kind} className="inline-flex items-center gap-1 rounded-sm bg-warning-subtle px-1.5 font-medium text-warning">
          <Icon name={KIND_ICONS[kind]} />
          {t(`review.ai.kinds.${kind}`)} · {count}
        </span>
      ))}
    </span>
  );
}

/** The ABA Matrix section a Plan item is copied in (src/lib/plan-block.ts, PLAN_HOMES): where its findings show. */
export function planHome(plan: PlanView | null, part: string, itemId: string): number {
  if (part === "programs") {
    const item = plan?.parts.programs.items.find((candidate) => candidate.id === itemId) as { kind?: string } | undefined;
    return item?.kind === "replacement" ? 11 : 12;
  }
  return part === "glossary" ? 15 : part === "caregiverGoals" ? 16 : part === "abcExamples" ? 13 : 14;
}

/** The open findings of the case's last review that belong under one entry of ABA Matrix's list. */
export function useFindingsFor(caseId: string, entry: { number: number; section?: ReportSectionId | null }, plan: PlanView | null): AiReviewFinding[] {
  const run = useAiReview(caseId);
  const findings = run?.findings ?? [];
  return findings.filter((finding) => {
    if (run?.dismissed.has(finding.id)) return false;
    if (finding.target.kind === "section") return finding.target.sectionId === entry.section;
    return planHome(plan, finding.target.part, finding.target.itemId) === entry.number;
  });
}

/** The findings under one entry of the list. */
export function AiFindings({ caseId, findings, sections, plan }: { caseId: string; findings: readonly AiReviewFinding[]; sections: readonly SectionSummary[]; plan: PlanView | null }) {
  const { t } = useTranslation();
  if (findings.length === 0) return null;
  return (
    <section aria-label={t("review.ai.findingsLabel")} className="flex flex-col gap-2 pr-4 pl-12.5">
      <ul data-testid="ai-findings" className="flex flex-col gap-2">
        {findings.map((finding) => (
          <FindingCard key={finding.id} caseId={caseId} finding={finding} sections={sections} plan={plan} />
        ))}
      </ul>
    </section>
  );
}

/** A Plan item's name as the Plan shows it, or null. */
function planItemName(item: Record<string, unknown> | undefined): string | null {
  if (!item) return null;
  for (const key of ["name", "title", "term"]) {
    const value = item[key] as { value?: unknown } | string | undefined;
    const text = typeof value === "string" ? value : typeof value?.value === "string" ? value.value : "";
    if (text.trim() !== "") return text.trim();
  }
  return null;
}

function planItemOf(plan: PlanView | null, part: string, itemId: string): (Record<string, unknown> & { id: string }) | undefined {
  const items = (plan?.parts as Record<string, { items: ReadonlyArray<{ id: string }> }> | undefined)?.[part]?.items;
  return items?.find((item) => item.id === itemId) as (Record<string, unknown> & { id: string }) | undefined;
}

/** Where "Go there" leads: the section at its paragraph, or the Plan's view that holds the item, with the item named. */
function goTo(caseId: string, finding: AiReviewFinding, plan: PlanView | null): string {
  const target = finding.target;
  if (target.kind === "section") return casePath(caseId, "report", target.sectionId) + (target.paragraph !== null ? "?paragraph=" + (target.paragraph + 1) : "");
  const view = plan ? DECIDING_VIEWS.find((candidate) => viewItems(plan, candidate).some((entry) => entry.item.id === target.itemId)) : undefined;
  return casePath(caseId, "interventions") + (view ? "?view=" + encodeURIComponent(view) + "&item=" + encodeURIComponent(target.itemId) : "");
}

function cutQuote(text: string, max = 220): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : line.slice(0, line.lastIndexOf(" ", max - 1)) + "…";
}

type Pending = { kind: "hers-paragraph" | "hers-section" | "accepted" } | null;

function FindingCard({ caseId, finding, sections, plan }: { caseId: string; finding: AiReviewFinding; sections: readonly SectionSummary[]; plan: PlanView | null }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const run = useAiReview(caseId);
  const [pending, setPending] = useState<Pending>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const target = finding.target;
  const sectionTitle = target.kind === "section" ? (REPORT_SECTIONS.find((section) => section.id === target.sectionId)?.title ?? target.sectionId) : null;
  const fixId = run?.fixes.get(finding.id) ?? null;
  const fixState = useFixState(caseId, finding, fixId);
  // After a fix that failed, she can press it again.
  const fixOpen = fixId === null || fixState.state === "failed";
  const item = target.kind === "plan" ? planItemOf(plan, target.part, target.itemId) : undefined;
  const summary = target.kind === "section" ? sections.find((section) => section.id === target.sectionId) : undefined;
  // What "Fix with the AI" can do now: a section changed since the review, a Plan item gone or holding no field of the AI's, cannot.
  const stale = target.kind === "section" ? !summary || versionToCopy(summary) !== finding.version : !item;
  const correctable = target.kind === "plan" && item ? planCorrectableFields(target.part, item) : [];
  const planFields = target.kind === "plan" ? (target.field === null ? correctable : correctable.includes(target.field) ? [target.field] : []) : [];
  const canFix = !stale && (target.kind === "section" || planFields.length > 0);

  async function fix(confirmed: boolean) {
    if (!providers.provider) return;
    setRefused(null);
    if (target.kind === "section") {
      const request = target.paragraph === null ? { kind: "change" as const, fromVersion: finding.version!, request: finding.fix } : { kind: "paragraph" as const, fromVersion: finding.version!, paragraphIndex: target.paragraph, request: finding.fix };
      const outcome = await startSectionGeneration(caseId, target.sectionId, providers.provider, request);
      if (outcome === "started") {
        const generation = currentSectionGeneration(caseId, target.sectionId);
        if (generation) markFixing(caseId, finding.id, generation.id);
      } else setRefused(outcome);
      return;
    }
    const outcome = await startPlanFocus(caseId, providers.provider, { part: target.part, itemId: target.itemId, view: null, fields: planFields, action: "correct", correction: finding.fix, acceptedConfirmed: confirmed });
    if (outcome === "started") {
      const planRun = currentPlanRun(caseId);
      if (planRun) markFixing(caseId, finding.id, planRun.id);
    } else setRefused(outcome);
  }
  function press() {
    if (target.kind === "section" && finding.hers) setPending({ kind: target.paragraph === null ? "hers-section" : "hers-paragraph" });
    else if (target.kind === "plan" && item && acceptedAsItWas(item)) setPending({ kind: "accepted" });
    else void fix(false);
  }

  const where: ReactNode =
    target.kind === "section" ? (
      <>
        <span lang="en">{sectionTitle}</span> · {target.paragraph === null ? t("review.ai.wholeSection") : t("section.paragraphLink", { number: target.paragraph + 1 })}
      </>
    ) : (
      <>
        {t("review.ai.inPlan")} · <span lang="en">{planItemName(item) ?? t("review.ai.planItem")}</span>
        {target.field ? (
          <>
            {" "}
            · <span lang="en">{target.field}</span>
          </>
        ) : null}
      </>
    );
  return (
    <li data-testid="ai-finding" data-kind={finding.kind} className="flex flex-col gap-2 rounded-md border border-border border-l-4 border-l-warning bg-surface px-3 py-2.5">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold text-warning">
          <Icon name={KIND_ICONS[finding.kind]} />
          {t(`review.ai.kinds.${finding.kind}`)}
        </span>
        <span className="text-fg-muted">{where}</span>
        {finding.hers ? <span className="rounded-sm bg-surface-muted px-1.5 text-xs font-medium">{t("review.ai.yourText")}</span> : null}
      </p>
      {finding.paragraphText ? (
        <blockquote lang="en" className="border-l-2 border-border pl-3 text-sm text-fg-muted">
          {cutQuote(finding.paragraphText)}
        </blockquote>
      ) : null}
      <p lang="en" className="text-md">
        {finding.problem}
      </p>
      <p className="text-sm">
        <span className="font-medium">{t("review.ai.suggested")}</span> <span lang="en">{finding.fix}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {canFix && fixOpen && providers.provider ? (
          <Button size="sm" variant="ai" data-testid="ai-finding-fix" onClick={press}>
            <Icon name="sparkle" />
            {t("review.ai.fix")}
          </Button>
        ) : null}
        <ButtonLink size="sm" to={goTo(caseId, finding, plan)} data-testid="ai-finding-go">
          <Icon name="arrow" />
          {t("review.ai.go")}
        </ButtonLink>
        <Button size="sm" data-testid="ai-finding-dismiss" onClick={() => dismissFinding(caseId, finding.id)}>
          <Icon name="close" />
          {t("review.ai.dismiss")}
        </Button>
      </div>
      <FixStatus caseId={caseId} finding={finding} fix={fixState} />
      {!fixId && stale ? <p className="text-sm text-fg-muted">{target.kind === "section" ? t("review.ai.sectionChanged") : t("review.ai.itemGone")}</p> : null}
      {!fixId && !stale && target.kind === "plan" && planFields.length === 0 ? <p className="text-sm text-fg-muted">{t("review.ai.planHers")}</p> : null}
      {refused ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {refused === "busy" ? t("review.ai.busy") : refused === "not-connected" ? t("review.ai.notConnected") : t("review.ai.notStarted")}
        </p>
      ) : null}
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={pending?.kind === "accepted" ? t("planStep.fieldAi.acceptedTitle") : t("review.ai.hersTitle")}
        confirmLabel={pending?.kind === "accepted" ? t("planStep.fieldAi.acceptedConfirm") : t("review.ai.hersConfirm")}
        cancelLabel={t("review.ai.cancel")}
        onConfirm={() => {
          const was = pending;
          setPending(null);
          if (was) void fix(was.kind === "accepted");
        }}
      >
        {pending?.kind === "accepted" ? (
          <p>{t("planStep.fieldAi.acceptedBody")}</p>
        ) : (
          <>
            <p>
              {pending?.kind === "hers-section" ? t("review.ai.hersSectionBody", { section: sectionTitle ?? "" }) : t("review.ai.hersParagraphBody", { number: target.kind === "section" ? (target.paragraph ?? 0) + 1 : 0, section: sectionTitle ?? "" })}
            </p>
            {finding.paragraphText ? (
              <blockquote lang="en" className="border-l-2 border-border pl-3 text-sm">
                {cutQuote(finding.paragraphText, 600)}
              </blockquote>
            ) : null}
            <p>
              {t("review.ai.hersAsks")} <span lang="en">{finding.fix}</span>
            </p>
            <p className="text-sm text-fg-muted">{t("review.ai.hersKept")}</p>
          </>
        )}
      </ConfirmDialog>
    </li>
  );
}

type FixState = { state: "running" | "fixed" | "failed" | "other"; code: string | null };

/** What the request "Fix with the AI" started for a finding is doing: running, saved, failed, or nothing known (none started). */
function useFixState(caseId: string, finding: AiReviewFinding, fixId: string | null): FixState {
  const target = finding.target;
  const generation = useSectionGeneration(caseId, target.kind === "section" ? target.sectionId : "");
  const planRun = usePlanRun(caseId);
  let state: FixState["state"] = "other";
  let code: string | null = null;
  if (fixId === null) return { state, code };
  if (target.kind === "section" && generation?.id === fixId) {
    if (isRunning(generation) && generation.phase !== "checking") state = "running";
    else if (generation.outcome?.kind === "saved" || generation.outcome?.kind === "saved-before-stop") state = "fixed";
    else if (generation.outcome) {
      state = "failed";
      code = generation.outcome.kind === "failed" ? generation.outcome.code : null;
    }
  } else if (target.kind === "plan" && planRun?.id === fixId) {
    if (planRun.phase === "running") state = "running";
    else if (planRun.outcome?.kind === "saved") state = "fixed";
    else if (planRun.outcome) {
      state = "failed";
      code = "code" in planRun.outcome ? planRun.outcome.code : null;
    }
  }
  return { state, code };
}

/** What the request "Fix with the AI" started is doing, in the words of the section screen and the Plan. */
function FixStatus({ caseId, finding, fix }: { caseId: string; finding: AiReviewFinding; fix: FixState }) {
  const { t } = useTranslation();
  const target = finding.target;
  const { state, code } = fix;
  if (state === "other") return null;
  if (state === "running") {
    return (
      <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-fg-on-accent-subtle">
        <Icon name="sparkle" className="animate-pulse text-accent motion-reduce:animate-none" />
        {t("review.ai.fixing")}
      </p>
    );
  }
  if (state === "fixed") {
    return (
      <p role="status" data-testid="ai-finding-fixed" className="flex items-center gap-1.5 text-sm font-medium text-success">
        <Icon name="check" />
        {target.kind === "section" ? t("review.ai.fixedSection") : t("review.ai.fixedPlan")}{" "}
        <TextLink to={goTo(caseId, finding, null)}>{t("review.ai.check")}</TextLink>
      </p>
    );
  }
  return (
    <p role="alert" className="text-sm font-medium text-danger">
      {failedLine(t("review.ai.fixFailed"), code, t)}
    </p>
  );
}

