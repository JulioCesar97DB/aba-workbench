import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { BehaviorGoalItem, PlanMapInput, PlanView } from "../../../shared/plan.ts";
import type { FailedSave } from "../../../shared/sources.ts";
import { AGENCY_STEPS, agencyStep, behaviorGoalView, type BehaviorGoalView } from "../../../shared/weekly-baseline.ts";
import { useAutosave, useKeptText } from "../autosave.tsx";
import { Button } from "../components/Button.tsx";
import { planInput } from "./forms.tsx";
import type { PlanData } from "./data.ts";

/*
 * "Baseline semanal y STO#1" (T7): for each maladaptive behavior of the map, the weekly baseline, its three points and
 * STO#1, computed by code (src/shared/weekly-baseline.ts) and proposed; she accepts each value or types her own (an edit
 * accepts it), and clearing a box brings the proposal back. The period is hers only. Next to each value, one plain line says
 * how the app read her formula, so she can correct it. Her values are saved as she types, one behaviorGoals item per
 * behavior; the agency's step (5 or 10) is one choice for the case, on the plan's inputs. ABA Matrix generates the STO
 * ladder and the LTO.
 */

type ClaimIn = { value: string; check: string | null } | null;
type GoalKey = "weekly" | "point1" | "point2" | "point3" | "sto1" | "period";
type GoalIn = { behaviorId: string } & Record<GoalKey, ClaimIn>;

const claim = (text: string): ClaimIn => (text.trim() === "" ? null : { value: text, check: null });
const EMPTY_GOAL = (behaviorId: string): GoalIn => ({ behaviorId, weekly: null, point1: null, point2: null, point3: null, sto1: null, period: null });
const inputClass = "min-h-control-sm w-28 rounded-md border border-border-control bg-surface px-2.5 text-base";

export function BaselineView({ caseId, plan, map, data }: { caseId: string; plan: PlanView; map: PlanMapInput; data: PlanData }) {
  const { t } = useTranslation();
  const inputs = plan.parts.planInputs.items[0];
  const step = agencyStep(inputs?.stoStep?.value);
  const stepId = useId();
  const [stepFailed, setStepFailed] = useState(false);
  const setStep = async (value: string) => {
    setStepFailed(false);
    const input = { ...(inputs ? planInput("planInputs", inputs) : { weeklyHours: null, targetOverride: null }), stoStep: claim(value) };
    const ok = inputs
      ? data.accept(await window.aba.saveMapItem(caseId, "planInputs", "items", "plan", JSON.stringify(input), data.editingFor("planInputs")).catch(() => null), "planInputs")
      : (await data.add("planInputs", input)) !== null;
    if (!ok) setStepFailed(true);
  };
  const goals = plan.parts.behaviorGoals.items;
  return (
    <div data-testid="plan-weekly" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={stepId} className="text-sm font-semibold">
          {t("planStep.weekly.step")}
        </label>
        <select
          id={stepId}
          data-testid="plan-sto-step"
          value={String(step)}
          onChange={(event) => void setStep(event.target.value)}
          className="min-h-control-sm rounded-md border border-border-control bg-surface px-2 text-sm text-fg"
        >
          {AGENCY_STEPS.map((option) => (
            <option key={option} value={String(option)}>
              {t(`planStep.weekly.stepOption${option}`)}
            </option>
          ))}
        </select>
        {stepFailed ? (
          <span role="alert" className="text-sm text-danger">
            {t("caseMap.actionFailed")}
          </span>
        ) : null}
      </div>
      <p className="max-w-reading text-sm text-fg-muted">{t(`planStep.weekly.stepRule${step}`)}</p>
      <p className="max-w-reading text-sm text-fg-muted">{t("planStep.weekly.never")}</p>
      {map.behaviors.length === 0 ? <p className="text-sm text-fg-muted">{t("planStep.weekly.noBehaviors")}</p> : null}
      <ul className="flex flex-col gap-3">
        {map.behaviors.map((behavior) => {
          const goal = goals.find((item) => item.behaviorId === behavior.id);
          return <BehaviorCard key={behavior.id} caseId={caseId} data={data} goal={goal} behaviorId={behavior.id} view={behaviorGoalView(behavior, goal, step)} />;
        })}
      </ul>
    </div>
  );
}

/** One behavior: its values, saved as she types into its behaviorGoals item (made on her first change). */
function BehaviorCard({ caseId, data, goal, behaviorId, view }: { caseId: string; data: PlanData; goal: BehaviorGoalItem | undefined; behaviorId: string; view: BehaviorGoalView }) {
  const { t } = useTranslation();
  const headingId = useId();
  // The item's id once made: saves wait in one queue, so a second change never makes a second item.
  const made = useRef<string | null>(null);
  const goalId = goal?.id ?? null;
  const save = useCallback(
    async (text: string) => {
      const id = goalId ?? made.current;
      if (id === null) {
        made.current = await data.add("behaviorGoals", JSON.parse(text) as Record<string, unknown>);
        return made.current !== null;
      }
      return data.accept(await window.aba.saveMapItem(caseId, "behaviorGoals", "items", id, text, data.editingFor("behaviorGoals")).catch(() => null), "behaviorGoals");
    },
    [caseId, data, goalId],
  );
  const box = useAutosave({ caseId, initial: JSON.stringify(goal ? planInput("behaviorGoals", goal) : EMPTY_GOAL(behaviorId)), save });
  const ready = useKeptText(box, useCallback((failed: FailedSave) => failed.about === "map" && failed.caseId === caseId && goalId !== null && failed.mapItem === `behaviorGoals/items/${goalId}`, [caseId, goalId]));
  const value = JSON.parse(box.value) as GoalIn;
  const set = (changes: Partial<Record<GoalKey, string>>) => {
    const next = { ...value };
    for (const [key, text] of Object.entries(changes) as Array<[GoalKey, string]>) next[key] = claim(text);
    box.setValue(JSON.stringify(next));
  };
  const typed = (key: GoalKey) => value[key]?.value ?? "";
  const unit = t(`planStep.weekly.unit.${view.proposal.unit}`);
  const reading = view.proposal.reading ? t(`planStep.weekly.reading.${view.proposal.reading}`, { unit }) : t(`planStep.weekly.none.${view.proposal.none ?? "no-baseline"}`);
  const points = [typed("point1"), typed("point2"), typed("point3")];
  const pointsProposed = view.points.some((point, index) => point.proposed !== null && points[index].trim() === "");
  return (
    <li aria-labelledby={headingId} data-behavior={behaviorId} className="rounded-lg border border-border bg-surface px-4 py-3">
      <fieldset disabled={!ready} className="flex flex-col gap-3" onBlur={() => void box.flush()}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={headingId} lang="en" className="text-base font-semibold">
            {view.name}
          </h3>
          <span aria-live="polite" className="text-xs text-fg-muted">
            {box.status === "saving" ? t("sources.saving") : box.status === "saved" ? t("caseMap.saved") : box.status === "failed" ? t("caseMap.actionFailed") : ""}
          </span>
        </div>
        <ValueRow label={t("planStep.weekly.weekly")} testId="weekly" text={typed("weekly")} proposed={view.weekly.proposed} unit={unit} onChange={(text) => set({ weekly: text })} line={reading} />
        <div role="group" aria-label={t("planStep.weekly.points")} className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-fg-muted">{t("planStep.weekly.points")}</span>
          <div className="flex flex-wrap items-end gap-3">
            {view.points.map((point, index) => (
              <PointBox key={index} index={index} date={point.date} text={points[index]} proposed={point.proposed} onChange={(text) => set({ [`point${index + 1}`]: text })} />
            ))}
            {pointsProposed ? (
              <Button size="sm" data-testid="accept-points" onClick={() => set(Object.fromEntries(view.points.map((point, index) => [`point${index + 1}`, points[index].trim() !== "" ? points[index] : point.proposed === null ? "" : String(point.proposed)])))}>
                {t("planStep.weekly.acceptPoints")}
              </Button>
            ) : null}
          </div>
        </div>
        <ValueRow
          label={t("planStep.weekly.sto1")}
          testId="sto1"
          text={typed("sto1")}
          proposed={view.sto1.proposed}
          unit={unit}
          onChange={(text) => set({ sto1: text })}
          line={view.sto1.proposed === null ? t("planStep.weekly.stoNone") : view.sto1.floor ? t("planStep.weekly.stoFloor") : t(`planStep.weekly.stoRule${view.step}`)}
        />
        <PeriodRow text={typed("period")} onChange={(text) => set({ period: text })} />
      </fieldset>
    </li>
  );
}

export function ValueRow({ label, testId, text, proposed, unit, onChange, line }: { label: string; testId: string; text: string; proposed: number | null; unit: string; onChange: (text: string) => void; line: ReactNode }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="w-40 text-sm font-semibold text-fg-muted">
          {label}
        </label>
        <input id={id} data-testid={`goal-${testId}`} inputMode="numeric" value={text} placeholder={proposed === null ? "" : String(proposed)} onChange={(event) => onChange(event.target.value)} className={inputClass} />
        <span className="text-sm text-fg-muted">{unit}</span>
        {proposed !== null && text.trim() === "" ? (
          <>
            <span className="text-sm">{t("planStep.weekly.proposed", { value: proposed })}</span>
            <Button size="sm" data-testid={`accept-${testId}`} onClick={() => onChange(String(proposed))}>
              {t("planStep.accept")}
            </Button>
          </>
        ) : text.trim() !== "" ? (
          <span className="text-xs text-fg-muted">{t("planStep.weekly.hers")}</span>
        ) : null}
      </div>
      <p data-testid={`line-${testId}`} className="text-xs text-fg-muted">
        {line}
      </p>
    </div>
  );
}

function PointBox({ index, date, text, proposed, onChange }: { index: number; date: string | null; text: string; proposed: number | null; onChange: (text: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-fg-muted">
        {t("planStep.weekly.point", { number: index + 1 })}
        {date ? ` · ${date}` : ""}
      </label>
      <input id={id} data-testid={`goal-point${index + 1}`} inputMode="numeric" value={text} placeholder={proposed === null ? "" : String(proposed)} onChange={(event) => onChange(event.target.value)} className={inputClass} />
    </div>
  );
}

export function PeriodRow({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="w-40 text-sm font-semibold text-fg-muted">
          {t("planStep.weekly.period")}
        </label>
        <input id={id} data-testid="goal-period" value={text} onChange={(event) => onChange(event.target.value)} className="min-h-control-sm w-48 rounded-md border border-border-control bg-surface px-2.5 text-base" />
      </div>
      <p className="text-xs text-fg-muted">{t("planStep.weekly.periodHelp")}</p>
    </div>
  );
}
