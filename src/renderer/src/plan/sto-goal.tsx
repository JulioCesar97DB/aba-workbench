import { useCallback, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ProgramGoalItem } from "../../../shared/plan.ts";
import type { ProgramGoalView } from "../../../shared/program-goals.ts";
import type { FailedSave } from "../../../shared/sources.ts";
import { useAutosave, useKeptText } from "../autosave.tsx";
import { Icon } from "../components/Icon.tsx";
import { PeriodRow, ValueRow } from "./baseline.tsx";
import { planInput } from "./forms.tsx";
import type { PlanData } from "./data.ts";

/*
 * STO#1 and the period of a replacement, a skill or a caregiver goal (item 178), on its card, as a behavior's on the weekly baseline
 * view: STO#1 is proposed by code (the baseline plus 10, never above the mastery level; src/shared/program-goals.ts) until you
 * accept or type it, and clearing the box brings the proposal back. The period is yours only. Saved as you type, one programGoals
 * item per program or goal (made on your first change). Never sent to the AI.
 */

type ClaimIn = { value: string; check: string | null } | null;
type GoalIn = { itemId: string; sto1: ClaimIn; period: ClaimIn };

const claim = (text: string): ClaimIn => (text.trim() === "" ? null : { value: text, check: null });

export function StoGoal({ caseId, data, stored, view }: { caseId: string; data: PlanData; stored: ProgramGoalItem | undefined; view: ProgramGoalView }) {
  const { t } = useTranslation();
  const headingId = useId();
  // The item's id once made: saves wait in one queue, so a second change never makes a second item.
  const made = useRef<string | null>(null);
  const goalId = stored?.id ?? null;
  const save = useCallback(
    async (text: string) => {
      const id = goalId ?? made.current;
      if (id === null) {
        made.current = await data.add("programGoals", JSON.parse(text) as Record<string, unknown>);
        return made.current !== null;
      }
      return data.accept(await window.aba.saveMapItem(caseId, "programGoals", "items", id, text, data.editingFor("programGoals")).catch(() => null), "programGoals");
    },
    [caseId, data, goalId],
  );
  const empty: GoalIn = { itemId: view.itemId, sto1: null, period: null };
  const box = useAutosave({ caseId, initial: JSON.stringify(stored ? planInput("programGoals", stored) : empty), save });
  const ready = useKeptText(box, useCallback((failed: FailedSave) => failed.about === "map" && failed.caseId === caseId && goalId !== null && failed.mapItem === `programGoals/items/${goalId}`, [caseId, goalId]));
  const value = JSON.parse(box.value) as GoalIn;
  const set = (key: "sto1" | "period", text: string) => box.setValue(JSON.stringify({ ...value, [key]: claim(text) }));
  const line = view.sto1.proposed === null ? t("planStep.stoGoal.none") : view.sto1.capped ? t("planStep.stoGoal.capped", { mastery: view.mastery }) : t("planStep.stoGoal.rule", { baseline: view.baseline });
  return (
    <section aria-labelledby={headingId} data-testid="plan-sto-goal" data-sto-goal={view.itemId} className="rounded-md border border-border bg-surface px-3 py-2.5">
      <fieldset disabled={!ready} className="flex flex-col gap-2.5" onBlur={() => void box.flush()}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 id={headingId} className="flex items-center gap-1.5 text-sm font-semibold">
            <Icon name="flag" />
            {t("planStep.stoGoal.title")}
          </h4>
          <span aria-live="polite" className="text-xs text-fg-muted">
            {box.status === "saving" ? t("sources.saving") : box.status === "saved" ? t("caseMap.saved") : box.status === "failed" ? t("caseMap.actionFailed") : ""}
          </span>
        </div>
        <p className="text-xs text-fg-muted">{t("planStep.stoGoal.note")}</p>
        <ValueRow label={t("planStep.weekly.sto1")} testId="sto1" text={value.sto1?.value ?? ""} proposed={view.sto1.proposed} unit="%" onChange={(text) => set("sto1", text)} line={line} />
        <PeriodRow text={value.period?.value ?? ""} onChange={(text) => set("period", text)} />
      </fieldset>
    </section>
  );
}
