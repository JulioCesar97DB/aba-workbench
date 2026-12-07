import type { TFunction } from "i18next";
import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PlanFinding } from "../../../shared/plan-checks.ts";
import { FUNCTION_TITLES } from "../../../shared/plan-copy.ts";
import { decisionOf, isFillPart, type DecidedPart, type PlanDecisionFields, type PlanItemByPart, type PlanParameter } from "../../../shared/plan.ts";
import { useFailedSaveList } from "../case-saves.tsx";
import { Button } from "../components/Button.tsx";
import { cn } from "../components/cn.ts";
import { Icon } from "../components/Icon.tsx";
import { ReviewList } from "../components/ReviewMark.tsx";
import { reviewNotesOf } from "../../../shared/section-text.ts";
import { StatusBadge, type StatusTone } from "../components/StatusBadge.tsx";
import type { PlanData } from "./data.ts";
import { PlanItemForm, type PlanFormContext } from "./forms.tsx";
import { PlanItemAi, usePlanFocus } from "./PlanAiActions.tsx";
import { usePlanRun } from "./ai.ts";
import { writingExcerpt, writingLine } from "../writing-text.ts";

/*
 * A plan item on screen (the Plan step's D2 to D4): its state in words ("Propuesta",
 * "Aceptada", "Corregida por ti", "Escrita por ti"), its checks before QA, and its actions:
 * Aceptar (a proposal), Editar (in place, saved as she types: it accepts the item), Rechazar
 * (it moves under "Rechazadas", where Recuperar brings it back undecided).
 */

export type DecisionLook = "proposed" | "accepted" | "corrected" | "hers" | "rejected";

export function decisionLook(item: PlanDecisionFields): DecisionLook {
  const decision = decisionOf(item);
  if (decision === "rejected") return "rejected";
  if (decision === "proposed") return "proposed";
  if (item.by === "her") return "hers";
  return item.editedAt ? "corrected" : "accepted";
}

const TONES: Record<DecisionLook, StatusTone> = { proposed: "accent", accepted: "success", corrected: "success", hers: "success", rejected: "neutral" };

export function DecisionChip({ item }: { item: PlanDecisionFields }) {
  const { t } = useTranslation();
  const look = decisionLook(item);
  return (
    <span data-testid="plan-decision" data-decision={look}>
      <StatusBadge tone={TONES[look]}>{t(`planStep.decision.${look}`)}</StatusBadge>
    </span>
  );
}

/** A parameter as one short line: "Wait before prompting: 5 s". */
export function parameterLine(t: TFunction, parameter: PlanParameter): string {
  const unit = parameter.unit === "other" || parameter.unit === "count" ? "" : ` ${parameter.unit}`;
  const value = parameter.value?.value ?? "";
  return `${parameter.label ? `${parameter.label}: ` : ""}${value}${value === "" ? "" : unit}`.trim() || t("planStep.form.parameterEmpty");
}

/** A finding in one sentence, for the item's line, the rail and "Antes de QA". */
export function findingText(t: TFunction, finding: PlanFinding): { title: string; body: string } {
  const fn = finding.function ? FUNCTION_TITLES[finding.function] : "";
  const key = `planStep.finding.${finding.kind.replace(/-([a-z])/gu, (_m, c: string) => c.toUpperCase())}`;
  const values: Record<string, unknown> = { function: fn };
  if (finding.kind === "ai-review") {
    // The AI's reason stays in English (as T3's); the title is the app's, in her language.
    const sub = finding.review === "not-equivalent" ? "notEquivalent" : finding.review === "safety-missing" ? "safetyMissing" : finding.review;
    return { title: t(`planStep.finding.aiReview.${sub}.title`, { behavior: finding.behaviorName ?? "", function: fn, procedure: finding.procedure ?? "" }), body: finding.why };
  }
  if (finding.kind === "writing") {
    // What the check says is the app's, in her language; the words it is about stay as written.
    return { title: t("planStep.finding.writing.title", { item: finding.itemName }), body: `${writingLine(t, finding)} (${writingExcerpt(finding.excerpt)})` };
  }
  switch (finding.kind) {
    case "prompt-before-latency":
      Object.assign(values, { behavior: finding.behaviorName, item: finding.itemName, label: finding.label || finding.itemName, seconds: finding.seconds, latency: finding.latency });
      break;
    case "delivery-before-offset":
      Object.assign(values, { behavior: finding.behaviorName, item: finding.itemName, label: finding.label || finding.itemName, seconds: finding.seconds, offset: finding.offset });
      break;
    case "proximity-beyond-elopement":
      Object.assign(values, { behavior: finding.behaviorName, item: finding.itemName, feet: finding.feet, elopement: finding.elopementFeet });
      break;
    case "no-equivalent-replacement":
      Object.assign(values, { programs: finding.programs.map((program) => program.name).join(", ") });
      break;
    case "no-management":
    case "two-management":
    case "safety-first-missing":
      Object.assign(values, { behavior: finding.unitName });
      break;
    case "aversive":
      Object.assign(values, { item: finding.itemName, term: finding.term });
      break;
    case "glossary-number":
      Object.assign(values, { item: finding.itemName, number: finding.number });
      break;
    case "few-openings":
      Object.assign(values, { distinct: finding.distinct, total: finding.total });
      break;
    case "task-analysis-steps":
      Object.assign(values, { item: finding.itemName, steps: finding.steps });
      break;
    case "baseline-not-ten":
      Object.assign(values, { item: finding.itemName, percent: finding.percent });
      break;
    default:
      if ("itemName" in finding) values.item = finding.itemName;
  }
  return { title: t(`${key}.title` as "planStep.finding.aversive.title", values), body: t(`${key}.body` as "planStep.finding.aversive.body", values) };
}

/** A finding on its item: the body says it whole for a clash, a replacement or a procedure she never uses; otherwise its title leads. */
function lineOf(t: TFunction, finding: PlanFinding): string {
  const text = findingText(t, finding);
  const whole = ["prompt-before-latency", "delivery-before-offset", "proximity-beyond-elopement", "no-equivalent-replacement", "aversive"].includes(finding.kind);
  return whole ? text.body : `${text.title}. ${text.body}`;
}

/** An item's checks before QA, as amber lines (never offering a rewrite). */
export function FindingLines({ findings }: { findings: readonly PlanFinding[] }) {
  const { t } = useTranslation();
  if (findings.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1" data-testid="plan-item-findings">
      {findings.map((finding, index) => (
        <li key={index} className="flex items-start gap-1.5 rounded-sm bg-warning-subtle px-2 py-1 text-sm text-warning">
          <span aria-hidden="true">⚠</span>
          <span>
            {finding.kind === "ai-review" ? t("planStep.ai.qaPrefix") : t("planStep.qaPrefix")} <span lang={finding.kind === "ai-review" ? "en" : undefined}>{lineOf(t, finding)}</span>
            {finding.kind === "ai-review" && finding.stale ? <span className="ml-1 text-fg-muted">{t("planStep.ai.stale")}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Focuses what the selector names once the screen shows it (the answer re-renders the plan a moment later), for a few frames at most. */
function focusWhenShown(selector: string, frames = 30): void {
  const target = document.querySelector<HTMLElement>(selector);
  if (target) target.focus();
  else if (frames > 0) requestAnimationFrame(() => focusWhenShown(selector, frames - 1));
}

/** A field's label on screen, for the AI-filled panel and the AI's actions (item 157): the form's own label for that field. */
export function aiFieldLabel(t: TFunction, part: DecidedPart, field: string): string {
  const key = part === "interventions" && field === "text" ? "management" : part === "glossary" && field === "definition" ? "definitionSentence" : part === "programs" && field === "baseline" ? "baselinePercent" : part === "programs" && field === "mastery" ? "masteryCategory" : field;
  return t(`planStep.field.${key}` as "planStep.field.definition");
}

/**
 * What the AI filled in an item of hers because she left it empty (item 157, D1): each field a proposal of its own, to keep or
 * remove one by one or all at once, or to edit in the form (an edited field is hers). Her decision on the item stays.
 */
function AiFilledPanel({ part, item, data, disabled }: { part: DecidedPart; item: PlanDecisionFields & { id: string }; data: PlanData; disabled: boolean }) {
  const { t } = useTranslation();
  const fields = item.aiFilled ?? [];
  if (fields.length === 0 || decisionOf(item) === "rejected") return null;
  const settle = (decision: "accepted" | "rejected", chosen: string[]) => void data.decide([{ part, itemId: item.id, decision, fields: chosen }]);
  return (
    <section data-testid="plan-ai-filled" className="flex flex-col gap-1.5 rounded-md border border-accent bg-mark px-2.5 py-2 text-xs">
      <p className="flex items-center gap-1.5">
        <Icon name="sparkle" />
        {t("planStep.aiFilled")}
      </p>
      <ul className="flex flex-col gap-1">
        {fields.map((field) => {
          const label = aiFieldLabel(t, part, field);
          return (
            <li key={field} data-field={field} className="flex flex-wrap items-center gap-1.5">
              <span className="min-w-0 flex-1 font-semibold">{label}</span>
              <Button size="sm" aria-label={t("planStep.aiFilledKeepField", { field: label })} disabled={disabled} onClick={() => settle("accepted", [field])}>
                <Icon name="check" />
                {t("planStep.aiFilledKeep")}
              </Button>
              <Button size="sm" aria-label={t("planStep.aiFilledRemoveField", { field: label })} disabled={disabled} onClick={() => settle("rejected", [field])}>
                {t("planStep.aiFilledRemove")}
              </Button>
            </li>
          );
        })}
      </ul>
      {fields.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={disabled} onClick={() => settle("accepted", fields)}>
            <Icon name="check" />
            {t("planStep.aiFilledKeepAll")}
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => settle("rejected", fields)}>
            {t("planStep.aiFilledRemoveAll")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** One item: its card, and its form in place while she edits it. */
export function ItemCard<P extends DecidedPart>({
  caseId,
  part,
  item,
  title,
  titleLang = "en",
  children,
  findings,
  data,
  context,
  startEditing = false,
  extraActions,
}: {
  caseId: string;
  part: P;
  item: PlanItemByPart[P];
  title: string;
  titleLang?: string;
  children?: ReactNode;
  findings: readonly PlanFinding[];
  data: PlanData;
  context: PlanFormContext;
  startEditing?: boolean;
  extraActions?: ReactNode;
}) {
  const { t } = useTranslation();
  // What she typed in this item and could not save is kept by the main process: the form opens
  // again with it, wherever the card is shown (review of PR 1, finding 7).
  const kept = useFailedSaveList().some((failed) => failed.about === "map" && failed.caseId === caseId && failed.mapItem === `${part}/items/${item.id}`);
  const [editing, setEditing] = useState(startEditing || kept);
  const [sawKept, setSawKept] = useState(kept);
  if (kept && !sawKept) {
    setSawKept(true);
    setEditing(true);
  }
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const look = decisionLook(item);
  // While a Complete or a Correct on this item runs, the card waits: her decision or edit would race the answer (review of PR 2, finding 1).
  const run = usePlanRun(caseId);
  const changing = run !== null && run.phase === "running" && run.kind === "change" && (run.target?.startsWith(item.id + ":") ?? false);
  const focus = usePlanFocus(caseId);
  // The button she pressed goes away with the decision: the focus moves to the item's heading,
  // or to "Rechazadas" when the item went there, never back to the top (review of PR 1, finding 6).
  const decide = async (decision: "accepted" | "rejected" | "proposed") => {
    const result = await data.decide([{ part, itemId: item.id, decision }]);
    if (result?.outcome !== "saved") return;
    focusWhenShown(decision === "rejected" ? '[data-testid="plan-rejected"] summary' : `[data-testid="plan-item"][data-item="${CSS.escape(item.id)}"][data-decision="${decision === "accepted" ? (item.by === "her" ? "hers" : item.editedAt ? "corrected" : "accepted") : "proposed"}"] h3`);
  };
  const closeForm = () => {
    setEditing(false);
    requestAnimationFrame(() => headingRef.current?.focus());
  };
  return (
    <article
      aria-labelledby={titleId}
      data-testid="plan-item"
      data-item={item.id}
      data-decision={look}
      className={cn(
        "flex flex-col gap-2 rounded-md border p-3",
        look === "proposed" ? "border-dashed border-accent bg-ai-subtle" : look === "rejected" ? "border-border bg-surface-muted text-fg-muted" : "border-border border-l-4 border-l-success bg-surface",
      )}
    >
      <div className="flex flex-wrap items-start gap-2">
        <h3 id={titleId} ref={headingRef} tabIndex={-1} lang={titleLang} className="min-w-0 flex-1 text-base font-semibold break-words">
          {title}
        </h3>
        <DecisionChip item={item} />
      </div>
      {editing ? null : <AiFilledPanel part={part} item={item} data={data} disabled={changing} />}
      {children}
      {/* What the AI wrote because the documents lack it (item 157): listed on the card; in the form, each field has its own "Reviewed". */}
      {editing ? null : <ReviewList notes={reviewNotesOf(item)} />}
      {/* The AI's actions on the item and its fields (item 157, PR 3): Complete what is empty, Correct what the AI wrote. */}
      {editing || look === "rejected" || !isFillPart(part) ? null : <PlanItemAi control={focus} part={part} item={item as unknown as Record<string, unknown> & { id: string }} labelOf={(field) => aiFieldLabel(t, part, field)} />}
      {focus.dialog}
      <FindingLines findings={findings} />
      {editing ? <PlanItemForm caseId={caseId} part={part} item={item} data={data} context={context} title={title} onDone={closeForm} autoFocus /> : null}
      <div className="flex flex-wrap gap-1.5">
        {look === "rejected" ? (
          <Button size="sm" disabled={changing} onClick={() => void decide("proposed")}>
            {t("planStep.recover")}
          </Button>
        ) : (
          <>
            {look === "proposed" ? (
              <Button size="sm" aria-describedby={titleId} disabled={changing} onClick={() => void decide("accepted")}>
                <Icon name="check" />
                {t("planStep.accept")}
              </Button>
            ) : null}
            {editing ? null : (
              <Button size="sm" aria-describedby={titleId} disabled={changing} onClick={() => setEditing(true)}>
                <Icon name="pencil" />
                {t("planStep.edit")}
              </Button>
            )}
            <Button size="sm" aria-describedby={titleId} disabled={changing} onClick={() => void decide("rejected")}>
              {t("planStep.reject")}
            </Button>
            {extraActions}
          </>
        )}
      </div>
    </article>
  );
}

/** "Rechazadas (n)": the rejected items of a view, folded, each with Recuperar (D4). */
export function RejectedList({ children, count }: { children: ReactNode; count: number }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <details data-testid="plan-rejected" className="rounded-md border border-border bg-surface px-3 py-2">
      <summary className="cursor-pointer text-sm font-semibold text-fg-muted">{t("planStep.rejected", { count })}</summary>
      <div className="mt-2 flex flex-col gap-2">{children}</div>
    </details>
  );
}
