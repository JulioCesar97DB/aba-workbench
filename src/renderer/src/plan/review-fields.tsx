import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GetPlanResult, MapSaveResult } from "../../../shared/api.ts";
import { caseCopyGroups, isCopied, type CopyGroup } from "../../../shared/plan-copy.ts";
import type { PlanView } from "../../../shared/plan.ts";
import { Button } from "../components/Button.tsx";
import { ReviewCount } from "../components/ReviewMark.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { usePatchOpenedCase } from "../open-case.tsx";
import { useCopyFields } from "./copy.tsx";

/*
 * Revisión y copia's fields (T5): the behaviors' blocks and the plan's fields, as the Plan's
 * "Copiar para ABA Matrix" renders them (src/shared/plan-copy.ts), with the same copied marks
 * per field (D23), each copied from here as plain text. The screen places each group under
 * its ABA Matrix section (src/shared/matrix-order.ts).
 */

/** The opened case's plan and map, the groups to copy, and the copy itself; groups are empty until read. */
export function useReviewPlan(caseId: string) {
  const patch = usePatchOpenedCase();
  const [read, setRead] = useState<Extract<GetPlanResult, { outcome: "read" }> | null>(null);
  useEffect(() => {
    let current = true;
    window.aba.getPlan(caseId).then(
      (result) => {
        if (current && result.outcome === "read") setRead(result);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [caseId]);
  const onSaved = useCallback(
    (result: MapSaveResult) => {
      if (result.outcome !== "saved") return;
      setRead((previous) => (previous ? { ...previous, plan: result.plan, map: result.map } : previous));
      patch(caseId, { plan: result.planSummary });
    },
    [caseId, patch],
  );
  const { copy, last } = useCopyFields(caseId, onSaved);
  const groups: CopyGroup[] = read ? caseCopyGroups(read.plan, read.map, read.instructions.hbiIntro?.text ?? null) : [];
  return { read, groups, copy, last };
}

function CopiedMark() {
  const { t } = useTranslation();
  return (
    <span data-testid="plan-copied" className="flex shrink-0 items-center gap-1 text-sm font-medium text-success">
      <Icon name="check" />
      {t("planStep.copy.copied")}
    </span>
  );
}

/** The report's parts (item 178) by their group: an icon says what kind of part it is at a glance. */
function groupIcon(group: CopyGroup): IconName | null {
  if (group.section === 5) return "note";
  if (group.id === "s13:sessions") return "clock";
  if (group.id.startsWith("s13:behavior:")) return "pulse";
  if (group.id === "s13:prq") return "people";
  if (group.section === 13) return "document";
  return null;
}

/** One section's field groups: each group's name, the values she chooses in ABA Matrix (boxes to tick), and each field with its markers, its mark and its own Copiar. */
export function FieldGroups({ groups, plan, onCopy, last }: { groups: readonly CopyGroup[]; plan: PlanView; onCopy: (ids: string[]) => void; last: ReturnType<typeof useCopyFields>["last"] }) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col gap-2">
      {groups.map((group) => {
        const lastHere = last && group.fields.some((field) => last.ids.includes(field.id)) ? last : null;
        const icon = groupIcon(group);
        return (
          <li key={group.id} data-group={group.id} className="flex flex-col gap-1 rounded-md border border-border bg-surface px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              {icon ? <Icon name={icon} className="shrink-0 text-fg-muted" /> : null}
              <span lang="en" className="flex-1 text-sm font-semibold">
                {group.label}
              </span>
              {group.whole ? (
                <Button size="sm" onClick={() => onCopy(group.fields.map((field) => field.id))}>
                  {t("planStep.copy.block", { name: group.label })}
                </Button>
              ) : null}
            </div>
            <ul className="flex flex-col gap-1">
              {group.fields.map((field) => (
                <li key={field.id} data-field={field.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span lang="en" className="min-w-0 flex-1">
                    {field.label}
                  </span>
                  {field.markers > 0 ? <span className="text-xs text-warning">{t("planStep.copy.markers", { count: field.markers })}</span> : null}
                  <ReviewCount count={field.reviews} />
                  {isCopied(plan, field) ? <CopiedMark /> : null}
                  <Button size="sm" aria-label={t("planStep.copy.fieldNamed", { name: `${group.label} · ${field.label}` })} onClick={() => onCopy([field.id])}>
                    <Icon name="copy" />
                    {t("section.copyShort")}
                  </Button>
                  {/* A medication or a paragraph of section 13: its text, so you see which one you copy. */}
                  {field.preview ? (
                    <p data-testid="field-preview" lang="en" className="line-clamp-2 w-full text-fg-muted">
                      {field.text}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            {group.values.length > 0 ? (
              <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                {group.values.map((entry) => (
                  <div key={entry.label} className="flex gap-1.5">
                    <dt className="text-fg-muted" lang="en">
                      {entry.label}:
                    </dt>
                    <dd lang="en" className="font-medium">
                      {entry.value}
                    </dd>
                  </div>
                ))}
                <p className="w-full text-xs text-fg-muted">{t("planStep.copy.valuesNote")}</p>
              </dl>
            ) : null}
            {lastHere ? (
              <p data-testid="field-copied-line" className="text-sm">
                {lastHere.ok ? (lastHere.markers > 0 ? t("planStep.copy.doneMarked", { count: lastHere.markers }) : t("planStep.copy.done")) : t("planStep.copy.failed")}
                {lastHere.ok && lastHere.reviews > 0 ? ` ${t("reviewMark.copied", { count: lastHere.reviews })}` : ""}
                {lastHere.ok && !lastHere.marked ? ` ${t("planStep.copy.notMarked")}` : ""}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
