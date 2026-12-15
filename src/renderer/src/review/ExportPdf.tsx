import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ExportPdfResult } from "../../../shared/api.ts";
import { EXPORT_FOLDER, type ExportStatus, type ExportSummary } from "../../../shared/assessment-export.ts";
import { Button } from "../components/Button.tsx";
import { cn } from "../components/cn.ts";
import { Dialog, DialogDescription } from "../components/Dialog.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { StatusBadge, type StatusTone } from "../components/StatusBadge.tsx";
import { Mono } from "../shell/PageHeader.tsx";

/*
 * "Exportar a PDF" (owner's decisions of 2026-12-15), in Revisión y copia and in the case's summary: a panel with
 * what goes in the PDF (each section with its state), how many [REVIEW], [MISSING] and [CHECK] marks are left,
 * the choice to show them highlighted (on by default) or leave them out, and "Guardar PDF". The main process makes
 * the PDF and saves it in the case's folder (src/main/assessment-export.ts): the interface sends the case and the
 * choice, never a path, and gets back the file's name, to show it in Finder or Explorer.
 */

/** Each state's icon and badge: approved in green, written plain, not written yet in amber (a gap to fill), a template note outlined (nothing to write). */
const STATUS_LOOK: Record<ExportStatus, { icon: IconName; tone: StatusTone | null; className: string }> = {
  approved: { icon: "check", tone: "success", className: "text-success" },
  written: { icon: "pencil", tone: "neutral", className: "text-fg" },
  "not-written": { icon: "clock", tone: "warning", className: "text-warning" },
  template: { icon: "note", tone: null, className: "text-fg-muted" },
};

const MARK_LOOK = {
  review: "bg-accent-subtle text-fg-on-accent-subtle",
  missing: "bg-warning-subtle text-warning",
  check: "bg-neutral-subtle text-neutral",
} as const;

/** The button, and the panel it opens. */
export function ExportPdfButton({ caseId, size = "md" }: { caseId: string; size?: "md" | "sm" }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      variant="wide"
      open={open}
      onOpenChange={setOpen}
      title={t("exportPdf.title")}
      trigger={
        <Button size={size} data-testid="export-pdf">
          <Icon name="export" />
          {t("exportPdf.button")}
        </Button>
      }
    >
      {open ? <ExportPanel caseId={caseId} onClose={() => setOpen(false)} /> : null}
    </Dialog>
  );
}

type Saving = { state: "idle" } | { state: "saving" } | { state: "done"; result: ExportPdfResult };

function ExportPanel({ caseId, onClose }: { caseId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<ExportSummary | "failed" | null>(null);
  const [marks, setMarks] = useState(true);
  const [saving, setSaving] = useState<Saving>({ state: "idle" });
  const [shown, setShown] = useState<"failed" | null>(null);
  const toggleId = useId();
  const contentsId = useId();
  const marksId = useId();

  useEffect(() => {
    let live = true;
    window.aba.previewAssessmentExport(caseId).then(
      (result) => {
        if (live) setSummary(result.outcome === "read" ? result.summary : "failed");
      },
      () => {
        if (live) setSummary("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [caseId]);

  async function save() {
    if (saving.state === "saving") return;
    setSaving({ state: "saving" });
    setShown(null);
    const result = await window.aba.exportAssessmentPdf(caseId, { marks }).catch((): ExportPdfResult => ({ outcome: "failed", problem: "failed" }));
    setSaving({ state: "done", result });
  }

  async function showInFolder(fileName: string) {
    const ok = await window.aba.showExportedPdf(caseId, fileName).catch(() => false);
    setShown(ok ? null : "failed");
  }

  const folder = <Mono>{EXPORT_FOLDER}</Mono>;
  const [introBefore, introAfter] = t("exportPdf.intro", { folder: "%%FOLDER%%" }).split("%%FOLDER%%");
  const result = saving.state === "done" ? saving.result : null;

  return (
    <div data-testid="export-panel" className="flex flex-col gap-4">
      <DialogDescription className="flex max-w-reading items-start gap-2 text-md">
        <Icon name="lock" className="mt-1 text-fg-muted" />
        <span>
          {introBefore}
          {folder}
          {introAfter}
        </span>
      </DialogDescription>
      {summary === null ? (
        <p role="status" className="text-sm text-fg-muted">
          {t("exportPdf.loading")}
        </p>
      ) : summary === "failed" ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {t("exportPdf.readFailed")}
        </p>
      ) : (
        <div className="grid gap-5 @split:grid-cols-[minmax(0,1fr)_18rem] md:grid-cols-[minmax(0,1fr)_18rem]">
          <section aria-labelledby={contentsId} className="flex min-w-0 flex-col gap-2">
            <h3 id={contentsId} className="text-base font-semibold">
              {t("exportPdf.contentsHeading")}
            </h3>
            <p className="text-sm text-fg-muted">{t("exportPdf.contentsNote")}</p>
            <ol data-testid="export-contents" className="flex max-h-[22rem] flex-col overflow-y-auto rounded-md border border-border">
              {summary.entries.map((entry) => {
                const look = STATUS_LOOK[entry.status];
                return (
                  <li key={entry.number} data-status={entry.status} className="flex items-center gap-2.5 border-b border-border px-3 py-1.5 text-sm last:border-b-0">
                    <Icon name={look.icon} className={look.className} />
                    <span aria-hidden="true" className="w-5 shrink-0 text-right font-mono text-xs text-fg-muted tabular-nums">
                      {entry.number}
                    </span>
                    <span lang="en" className="min-w-0 flex-1 truncate">
                      <span className="sr-only">{entry.number}. </span>
                      {entry.title}
                    </span>
                    {look.tone ? (
                      <StatusBadge tone={look.tone}>{t(`exportPdf.status.${entry.status}`)}</StatusBadge>
                    ) : (
                      <span className="inline-flex items-center rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-fg-muted">{t(`exportPdf.status.${entry.status}`)}</span>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
          <div className="flex flex-col gap-4">
            <section aria-labelledby={marksId} data-testid="export-marks" className="flex flex-col gap-2 rounded-md border border-border px-3.5 py-3">
              <h3 id={marksId} className="text-base font-semibold">
                {t("exportPdf.marksHeading")}
              </h3>
              {summary.marks.review + summary.marks.missing + summary.marks.check === 0 ? (
                <p className="text-sm text-fg-muted">{t("exportPdf.marksNone")}</p>
              ) : (
                <ul className="flex flex-col gap-1.5 text-sm">
                  {(["review", "missing", "check"] as const).map((kind) => (
                    <li key={kind} data-mark={kind} data-count={summary.marks[kind]} className="flex flex-col gap-0.5">
                      <span className={cn("self-start rounded-sm px-1.5 font-mono text-xs font-medium", MARK_LOOK[kind])} lang="en">
                        {t(`exportPdf.${kind}`, { count: summary.marks[kind] })}
                      </span>
                      <span className="text-fg-muted">{t(`exportPdf.${kind}Hint`)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <label htmlFor={toggleId} className="relative flex cursor-pointer items-start gap-3 rounded-md border border-border px-3.5 py-3 has-checked:border-accent has-checked:bg-accent-subtle/40">
              <input
                id={toggleId}
                type="checkbox"
                role="switch"
                data-testid="export-marks-toggle"
                checked={marks}
                onChange={(event) => setMarks(event.target.checked)}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full border border-border-control bg-surface-muted transition-colors peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
              >
                <span className={cn("absolute top-0.5 size-3.5 rounded-full bg-surface shadow-sm transition-transform", marks ? "translate-x-4.5" : "translate-x-0.5")} />
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold">{t("exportPdf.toggle")}</span>
                <span className="text-sm text-fg-muted">{marks ? t("exportPdf.toggleOn") : t("exportPdf.toggleOff")}</span>
              </span>
            </label>
          </div>
        </div>
      )}
      {result?.outcome === "saved" ? (
        <div role="status" data-testid="export-saved" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-success bg-success-subtle px-3.5 py-3">
          <p className="flex min-w-60 flex-1 items-start gap-2 text-sm">
            <Icon name="check" className="mt-0.5 text-success" />
            <span className="min-w-0 break-words">
              <span className="font-semibold text-success">{t("exportPdf.saved")}</span>{" "}
              <SavedBody name={result.fileName} />
            </span>
          </p>
          <Button size="sm" data-testid="export-show" onClick={() => void showInFolder(result.fileName)}>
            <Icon name="external" />
            {t("exportPdf.showInFolder")}
          </Button>
        </div>
      ) : null}
      {shown === "failed" ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {t("exportPdf.showFailed", { folder: EXPORT_FOLDER })}
        </p>
      ) : null}
      {result && result.outcome !== "saved" ? (
        <p role="alert" data-testid="export-failed" className="flex items-start gap-2 text-sm font-medium text-danger">
          <Icon name="alert" className="mt-0.5" />
          {t(`exportPdf.errors.${result.outcome === "failed" ? result.problem : "case-unavailable"}`)}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{t("exportPdf.close")}</Button>
        <Button variant="primary" data-testid="export-save" disabled={summary === null || summary === "failed" || saving.state === "saving"} focusableWhenDisabled onClick={() => void save()}>
          <Icon name="download" />
          {saving.state === "saving" ? t("exportPdf.saving") : t("exportPdf.save")}
        </Button>
      </div>
    </div>
  );
}

/** "<name> is in the Exportaciones folder of this case", the name and the folder in Plex Mono. */
function SavedBody({ name }: { name: string }) {
  const { t } = useTranslation();
  const parts = t("exportPdf.savedBody", { name: "%%NAME%%", folder: "%%FOLDER%%" }).split(/(%%NAME%%|%%FOLDER%%)/u);
  return (
    <>
      {parts.map((part, index) =>
        part === "%%NAME%%" ? (
          <span key={index} data-testid="export-file-name" className="font-mono">
            {name}
          </span>
        ) : part === "%%FOLDER%%" ? (
          <span key={index} className="font-mono">
            {EXPORT_FOLDER}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
