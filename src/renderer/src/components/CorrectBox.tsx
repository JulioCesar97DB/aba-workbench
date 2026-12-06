import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MAX_REQUEST_LENGTH } from "../../../shared/section-text.ts";
import { Button } from "./Button.tsx";
import { Icon } from "./Icon.tsx";
import { cn } from "./cn.ts";

/*
 * "Correct" (item 157, the owner's decision of 5 Dec 2026): the small box under every AI result. She writes what she wants changed in
 * her own words; the AI applies that correction and keeps everything else it wrote, and never changes her own text. It stays under the
 * new result, so she can correct again as many times as she wants. "Nothing is saved" (the owner's decision of 5 Dec 2026): a
 * correction adds no history of its own. The report sections keep their existing versions, each with the words that asked for it,
 * as before; where the box reaches the map, the Plan and the ABC examples, it saves only the corrected result, no earlier version
 * and no record of her words (review of PR 1, S4).
 * Shared by every part that shows an AI result: the report sections first; the map, the Plan and the ABC examples in later steps.
 */
export function CorrectBox({
  onCorrect,
  disabled = false,
  before,
  after,
  className,
  hint,
  testId = "correct-box",
}: {
  /** What the box says under it; the shared hint when left out. */
  hint?: string;
  /** Sends her correction; the box empties once it is sent. */
  onCorrect: (correction: string) => void;
  /** No AI connected, or the AI is busy. */
  disabled?: boolean;
  /** Shown left of the box (a section's "Edit by hand"). */
  before?: ReactNode;
  /** Shown in place of the button (a "Connect" button when no AI is connected). */
  after?: ReactNode;
  className?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const fieldId = useId();
  const hintId = useId();
  return (
    <form
      data-testid={testId}
      className={cn("flex max-w-list flex-col gap-1.5", className)}
      onSubmit={(event) => {
        event.preventDefault();
        const correction = text.trim();
        if (!correction || disabled) return;
        onCorrect(correction);
        setText("");
      }}
    >
      <label htmlFor={fieldId} className="flex items-center gap-1.5 text-sm font-semibold">
        <Icon name="sparkle" className="text-fg-on-accent-subtle" />
        {t("correct.label")}
      </label>
      <div className="flex flex-wrap items-center gap-2 @split:flex-nowrap">
        {before}
        <input
          id={fieldId}
          aria-describedby={hintId}
          value={text}
          maxLength={MAX_REQUEST_LENGTH}
          placeholder={t("correct.placeholder")}
          onChange={(event) => setText(event.target.value)}
          className="min-h-control min-w-48 flex-1 rounded-md border border-border-control bg-surface px-3 text-base @split:min-w-0"
        />
        {after ?? (
          <Button type="submit" variant="ai" disabled={disabled || text.trim() === ""} className="shrink-0">
            <Icon name="sparkle" />
            {t("correct.button")}
          </Button>
        )}
      </div>
      <p id={hintId} className="text-xs text-fg-muted">
        {hint ?? t("correct.hint")}
      </p>
    </form>
  );
}
