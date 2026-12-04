import { useTranslation } from "react-i18next";
import { reviewNotes, withoutReviewMark } from "../../../shared/section-text.ts";
import { Button } from "./Button.tsx";
import { cn } from "./cn.ts";

/*
 * The [REVIEW: ...] mark (owner's decision of 2026-12-04, item 157): clinical content the AI
 * wrote because the documents lack it. Handled like a [CHECK]: shown as a chip, counted, never
 * copied to ABA Matrix, never blocking. "Reviewed" takes the mark out and keeps the text.
 */

export const reviewChipClass = "rounded-sm bg-accent-subtle px-1.5 text-fg-on-accent-subtle";

/** "2 to review": how many [REVIEW] marks something holds. Nothing when none. */
export function ReviewCount({ count, className }: { count: number; className?: string }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <span data-testid="review-count" className={cn(reviewChipClass, "text-xs font-medium", className)}>
      {t("reviewMark.count", { count })}
    </span>
  );
}

/** The [REVIEW] marks of one value she can edit, each with "Reviewed", which gives the value without that mark. */
export function ReviewMarks({ text, onChange }: { text: string; onChange: (next: string) => void }) {
  const { t } = useTranslation();
  const notes = reviewNotes(text);
  if (notes.length === 0) return null;
  return (
    <ul data-testid="review-marks" className="flex flex-col gap-1">
      {notes.map((note, index) => (
        <li key={index} className="flex flex-wrap items-center gap-2 text-sm">
          <span className={cn(reviewChipClass, "py-0.5")}>
            <span className="font-semibold">{t("reviewMark.label")}</span> <span lang="en">{note === "" ? "[REVIEW]" : t("reviewMark.text", { text: note })}</span>
          </span>
          <Button size="sm" title={t("reviewMark.reviewedHint")} onClick={() => onChange(withoutReviewMark(text, index))}>
            {t("reviewMark.reviewed")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** The [REVIEW] notes of a whole item, read only, on its card: what the AI wrote for her to review. */
export function ReviewList({ notes }: { notes: readonly string[] }) {
  const { t } = useTranslation();
  if (notes.length === 0) return null;
  return (
    <div data-testid="review-list" className={cn(reviewChipClass, "flex flex-col gap-0.5 rounded-md px-2 py-1 text-sm")}>
      <span className="font-medium">{t("reviewMark.cardLead", { count: notes.length })}</span>
      <ul lang="en" className="flex list-disc flex-col gap-0.5 pl-4">
        {notes.map((note, index) => (
          <li key={index}>{note === "" ? "[REVIEW]" : note}</li>
        ))}
      </ul>
    </div>
  );
}
