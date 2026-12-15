import type { TFunction } from "i18next";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import type { ReportSectionText } from "../../../shared/api.ts";
import { REPORT_SECTIONS, type ReportSection, type ReportSectionId } from "../../../shared/report-sections.ts";
import { splitParagraphs } from "../../../shared/section-text.ts";
import { versionToCopy, type SectionSummary } from "../../../shared/sections.ts";
import { CASE_STEPS, casePath, stepTitle } from "../case-steps.tsx";
import { Button } from "../components/Button.tsx";
import { cn } from "../components/cn.ts";
import { Icon } from "../components/Icon.tsx";
import { ButtonLink } from "../components/Link.tsx";
import { TwoWays } from "../components/TwoWays.tsx";
import { ReviewCount } from "../components/ReviewMark.tsx";
import { useOpenedCase, usePatchOpenedCase } from "../open-case.tsx";
import { beforePasting, firstToCopy, markedIn, reviewAction, wordsIn, type Marked } from "../review-view.ts";
import { copiedLead } from "../section-view.ts";
import { sectionStateText } from "../shell/Sidebar.tsx";
import { StepHeader } from "../shell/PageHeader.tsx";
import { Eyebrow, WorkArea } from "../shell/WorkArea.tsx";
import { copiedSections } from "../step-states.ts";
import { Highlighted, MarkNotSaved } from "./Section.tsx";
import { AiFindings, useAiReviewCard, useFindingsFor } from "../review/AiReview.tsx";
import { ExportPdfButton } from "../review/ExportPdf.tsx";
import { FieldGroups, useReviewPlan } from "../plan/review-fields.tsx";
import { DECLINED, useGuardedCopy } from "../copy-guard.tsx";
import { TextLink } from "../components/Link.tsx";
import { caseFacts, fieldTotals, matrixOrder, type MatrixEntry, type MatrixNote } from "../../../shared/matrix-order.ts";
import { copyFieldsProgress, isCopied as isFieldCopied, planItemNames, undecidedCount, type CopyGroup } from "../../../shared/plan-copy.ts";
import { planMapInputOf, type PlanView } from "../../../shared/plan.ts";
import { reportCopyGroups } from "../../../shared/report-copy.ts";
import { SOURCE_TYPE_NAMES, type SourceType } from "../../../shared/sources.ts";

/*
 * Step 5, Revisión y copia (#/cases/<id>/review), owner's proposal §4 "5 · Revisión y copia"
 * and mockup 10; decisions T8 (copied marks stored per section), P2 (copy and approval) and
 * P4 (this v0 now, the AI's whole review later):
 *
 * - the 22 sections of ABA Matrix, in its order (T5, src/shared/matrix-order.ts): each of the
 *   eleven report sections with its number, title, state, words and what is still marked,
 *   "✓ Copiada" once what she copied last is what she would copy now; the behaviors' blocks
 *   and the plan's fields under their sections, field by field, each with its own copied mark
 *   (D23); and where ABA Matrix has boxes or template text, what to tick or that there is
 *   nothing to write;
 * - one primary "Copiar" on the first section ready and not copied yet; the others secondary,
 *   "Copiar otra vez" once copied; a section not ready offers what comes first (review the
 *   AI's draft, or start it);
 * - a copy is the section screen's copy: the same IPC (plain text only on the clipboard, as
 *   the plan's fields), the same line (what is still marked, where to paste it, not approved yet);
 * - below, the two ways: "Lee la evaluación completa" [Leer todo] and "Review the whole assessment with
 *   the AI" (item 157, PR 5: review/AiReview.tsx), whose findings show under the entries they are about;
 * - the rail: how many are copied, and "Antes de pegar".
 *
 * "Leer todo" (#/cases/<id>/review/read): every section, read only, in one scroll.
 */

/** The opened case's sections, each with the text of the version she would copy (read from the main process; null until read). */
function useReport(): { rows: Array<{ summary: SectionSummary; text: string | null }>; failed: boolean; read: boolean } {
  const opened = useOpenedCase();
  const [report, setReport] = useState<ReportSectionText[] | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  // Read again whenever the sections change (a copy, a version saved elsewhere): the texts follow them.
  useEffect(() => {
    const ask = ++asked.current;
    window.aba.readReport(opened.id).then(
      (result) => {
        if (ask !== asked.current) return;
        if (result.outcome === "read") {
          setReport(result.sections);
          setFailed(false);
        } else setFailed(true);
      },
      () => {
        if (ask === asked.current) setFailed(true);
      },
    );
  }, [opened.id, opened.sections]);
  const texts = new Map((report ?? []).map((item) => [item.summary.id, item]));
  const rows = REPORT_SECTIONS.map((section) => {
    const summary = opened.sections.find((item) => item.id === section.id) ?? emptySummary(section.id);
    const read = texts.get(section.id);
    // A text read for another version than the one she would copy now is not shown: it is being read again.
    return { summary, text: read && read.version === versionToCopy(summary) ? read.text : null };
  });
  return { rows, failed, read: report !== null };
}

function emptySummary(id: ReportSectionId): SectionSummary {
  return { id, state: "not-started", currentVersion: null, approvedVersion: null, versionCount: 0, costUsd: 0, copiedVersion: null, copied: false };
}

function reviewEyebrow(t: TFunction): string {
  return t("steps.position", { number: CASE_STEPS.indexOf("review") + 1, total: CASE_STEPS.length });
}

/** What the last copy did, shown under its row and said by the screen's live region; the markers are the main process's count of what it copied (review round 1, S1). */
/** The last copy on this screen: `version` is the version copied; `serial` counts the copies, so a mark that fails again is said again. */
type LastCopy =
  | { sectionId: ReportSectionId; outcome: "copied"; version: number; serial: number; markers: number; allMissing: boolean; reviews: number; approved: boolean; marked: boolean }
  | { sectionId: ReportSectionId; outcome: "failed" };

export function ReviewScreen() {
  const { t } = useTranslation();
  const opened = useOpenedCase();
  const patch = usePatchOpenedCase();
  const { rows, failed, read } = useReport();
  const [last, setLast] = useState<LastCopy | null>(null);
  /** What the live region says after a copy, a section's or a field's (review of T5, S2); emptied while a copy runs, so the same sentence after "Copiar otra vez" is announced again. */
  const [said, setSaid] = useState("");
  const primaryId = firstToCopy(rows.map((row) => row.summary));
  const copied = copiedSections(rows.map((row) => row.summary));
  const total = REPORT_SECTIONS.length;
  const plan = useReviewPlan(opened.id);
  const rowById = new Map(rows.map((row) => [row.summary.id, row]));
  const { entries, unsplit, fields } = useMatrixView(plan, rows);
  const guardedCopy = useGuardedCopy();
  // Everything to copy (item 178): the sections and every field; the step is done once all of it is copied as it is now.
  const allDone = copied === total && (fields === null || fields.copied === fields.fields);
  const undecided = plan.read ? undecidedCount(plan.read.plan) : 0;
  const aiCard = useAiReviewCard(opened.id, rows.some((row) => (row.text ?? "").trim() !== ""));

  /** The sections being copied now: a second press while one runs does nothing (review round 1, minor 7). */
  const copying = useRef(new Set<ReportSectionId>());
  const copies = useRef(0);

  async function copy(summary: SectionSummary) {
    const version = versionToCopy(summary);
    if (version === null || copying.current.has(summary.id)) return;
    copying.current.add(summary.id);
    setSaid("");
    // A [MISSING] still in what the main process would copy: asked first (item 178); "fill it first" copies nothing.
    const answer = await guardedCopy((confirmed) => window.aba.copySection(opened.id, summary.id, version, confirmed)).catch(() => null);
    copying.current.delete(summary.id);
    if (answer === DECLINED) return;
    const result = answer;
    let next: LastCopy;
    if (result?.outcome === "copied") {
      if (result.marked) patch(opened.id, { sections: result.marked.sections });
      next = { sectionId: summary.id, outcome: "copied", version, serial: ++copies.current, markers: result.markers, allMissing: result.allMissing, reviews: result.reviews, approved: summary.approvedVersion === version, marked: result.marked !== null };
    } else {
      next = { sectionId: summary.id, outcome: "failed" };
    }
    setLast(next);
    setSaid(copySentence(t, next));
  }

  /** A field's copy (T5): the same live region says it, done, done with markers, or failed. */
  async function copyFields(ids: string[]) {
    setSaid("");
    const done = await plan.copy(ids);
    if (done === null) return;
    const copiedWords = done.ok ? (done.markers > 0 ? t("planStep.copy.doneMarked", { count: done.markers }) : t("planStep.copy.done")) : t("planStep.copy.failed");
    const words = done.ok && done.reviews > 0 ? `${copiedWords} ${t("reviewMark.copied", { count: done.reviews })}` : copiedWords;
    setSaid(done.ok && !done.marked ? `${words} ${t("planStep.copy.notMarked")}` : words);
  }

  const header = <StepHeader eyebrow={reviewEyebrow(t)} title={stepTitle(t, "review")} secondary={<ExportPdfButton caseId={opened.id} />} />;
  return (
    <WorkArea header={header} rail={<ReviewRail rows={rows} copied={copied} fields={fields} />} railLabel={t("review.progressHeading")} contentClassName="max-w-list">
      <div className="flex flex-col gap-5">
        <p role="status" data-testid="review-announcer" className="sr-only">
          {said}
        </p>
        <p className="max-w-reading text-md">{t("review.intro")}</p>
        {allDone ? (
          <p data-testid="review-all-copied" className="flex max-w-reading items-start gap-2 text-md font-medium text-success">
            <Icon name="check" className="mt-1 shrink-0" />
            {fields && fields.fields > 0 ? t("review.allCopiedFields", { total: total + fields.fields }) : t("review.allCopied", { total })}
          </p>
        ) : null}
        {undecided > 0 ? (
          // Plan items neither accepted nor rejected are never copied (item 178): said here, with the way to decide them.
          <div data-testid="review-undecided" role="note" className="flex max-w-reading items-start gap-2.5 rounded-md bg-warning-subtle px-3 py-2.5 text-sm text-warning">
            <Icon name="alert" className="mt-0.5 shrink-0" />
            <p className="flex flex-col gap-1">
              <span className="font-medium">{t("review.undecided", { count: undecided })}</span>
              <TextLink to={casePath(opened.id, "interventions")} data-testid="review-undecided-link">
                {t("review.undecidedLink")}
              </TextLink>
            </p>
          </div>
        ) : null}
        {failed ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {t("review.readFailed")}
          </p>
        ) : null}
        <ol data-testid="review-list" aria-busy={!read} className="flex flex-col rounded-lg border border-border bg-surface">
          {entries.map((entry) => {
            const row = entry.section ? rowById.get(entry.section) : undefined;
            return (
              <li key={entry.number} data-matrix={entry.number} className="flex flex-col gap-2 border-b border-border py-2.5 last:border-b-0">
                {row ? (
                  <ReviewRow
                    caseId={opened.id}
                    section={REPORT_SECTIONS.find((section) => section.id === row.summary.id)!}
                    number={entry.number}
                    summary={row.summary}
                    text={row.text}
                    primary={row.summary.id === primaryId}
                    last={last?.sectionId === row.summary.id ? last : null}
                    onCopy={() => void copy(row.summary)}
                  />
                ) : (
                  <MatrixHeading entry={entry} />
                )}
                <MatrixBody caseId={opened.id} entry={entry} plan={plan} unsplit={entry.number === 13 && unsplit} onCopy={(ids) => void copyFields(ids)} />
                <EntryFindings caseId={opened.id} entry={entry} plan={plan.read?.plan ?? null} sections={opened.sections} />
              </li>
            );
          })}
        </ol>
        <TwoWays
          layout="cards"
          hand={{
            title: t("review.readAllTitle"),
            body: t("review.readAllBody"),
            actions: (
              <ButtonLink to={`${casePath(opened.id, "review")}/read`} data-testid="read-all">
                {t("review.readAll")}
              </ButtonLink>
            ),
          }}
          ai={{ title: aiCard.title, body: aiCard.body, actions: aiCard.actions }}
          aiConnected={aiCard.connected}
        />
      </div>
    </WorkArea>
  );
}

/** Under an entry of the list: what the AI's last review of the whole assessment found there (item 157, PR 5). */
function EntryFindings({ caseId, entry, plan, sections }: { caseId: string; entry: MatrixEntry; plan: PlanView | null; sections: readonly SectionSummary[] }) {
  const findings = useFindingsFor(caseId, entry, plan);
  return <AiFindings caseId={caseId} findings={findings} sections={sections} plan={plan} />;
}

/** One section: its number, title, state, words and what is still marked; "✓ Copiada"; its one button (layout rule 5). */
function ReviewRow({
  caseId,
  section,
  number,
  summary,
  text,
  primary,
  last,
  onCopy,
}: {
  caseId: string;
  section: ReportSection;
  number: number;
  summary: SectionSummary;
  text: string | null;
  primary: boolean;
  last: LastCopy | null;
  onCopy: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const action = reviewAction(summary);
  const words = wordsIn(text);
  const marked = markedIn(text);
  const meta = [sectionStateText(t, summary).long, words !== null ? t("review.words", { count: words }) : null].filter(Boolean).join(" · ");
  // She copied another version before (a newer one since, or another approved): say which, so the mark is not a surprise.
  const copiedBefore = !summary.copied && summary.copiedVersion !== null && summary.state !== "not-started";
  return (
    <div data-section={section.id} data-copied={summary.copied || undefined} className="flex flex-col gap-1.5 px-4">
      <div className="flex items-center gap-3.5">
        <span aria-hidden="true" className="w-5 shrink-0 text-right font-mono text-sm text-fg-muted tabular-nums">
          {number}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id={titleId} className="text-base font-semibold">
            <span className="sr-only">{number}. </span>
            {/* The title opens the section; plain until hovered, as in mockup 10 (the row's button is its action). */}
            <Link to={casePath(caseId, "report", section.id)} lang="en" className="rounded-sm text-fg underline-offset-2 hover:underline">
              {section.title}
            </Link>
          </h2>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
            <span>{meta}</span>
            {marked.count - marked.reviews > 0 ? <MarkedChip marked={marked} /> : null}
            <ReviewCount count={marked.reviews} />
            {copiedBefore ? <span>{t("review.copiedBefore", { number: summary.copiedVersion })}</span> : null}
          </p>
        </div>
        {summary.copied ? (
          <span data-testid="copied-mark" className="flex shrink-0 items-center gap-1.5 text-sm font-medium text-success">
            <Icon name="check" />
            {t("chip.copied")}
          </span>
        ) : null}
        <div className="flex shrink-0">
          {action === "copy" || action === "copy-again" ? (
            // One element for both, so the focus stays on it when "Copiar" becomes "Copiar otra vez".
            <Button size="sm" variant={primary ? "primary" : "secondary"} data-testid="review-copy" aria-describedby={titleId} onClick={onCopy}>
              <Icon name="copy" />
              {action === "copy" ? t("section.copyShort") : t("section.copyAgain")}
            </Button>
          ) : (
            <ButtonLink to={casePath(caseId, "report", section.id)} size="sm" data-testid="review-open" aria-describedby={titleId}>
              {action === "review" ? t("review.reviewDraft") : t("summary.start")}
            </ButtonLink>
          )}
        </div>
      </div>
      {last ? <CopiedLine last={last} section={section} copiedVersion={summary.copiedVersion} /> : null}
    </div>
  );
}

/** A section of ABA Matrix with no report section of the app: its number and title. */
function MatrixHeading({ entry }: { entry: MatrixEntry }) {
  return (
    <div className="flex items-center gap-3.5 px-4">
      <span aria-hidden="true" className="w-5 shrink-0 text-right font-mono text-sm text-fg-muted tabular-nums">
        {entry.number}
      </span>
      <h2 className="text-base font-semibold">
        <span className="sr-only">{entry.number}. </span>
        <span lang="en">{entry.title}</span>
      </h2>
    </div>
  );
}

/**
 * ABA Matrix's 22 sections for the opened case (src/shared/matrix-order.ts), for Revisión y copia and "Leer todo": the plan's
 * field groups and the report's parts (item 178: 5's medications and 13's paragraphs, as the main process copies them), the
 * notes, whether 13 has text the app cannot tell apart, and the fields' count, counted as the sidebar, Home and the summary
 * count them (copyFieldsProgress, through the plan summary), so they agree.
 */
function useMatrixView(plan: ReturnType<typeof useReviewPlan>, rows: ReadonlyArray<{ summary: SectionSummary; text: string | null }>) {
  const opened = useOpenedCase();
  const behaviors = (plan.read?.map.parts.behaviors.items ?? []) as unknown as Parameters<typeof matrixOrder>[0]["behaviors"];
  const assessments = rows.find((row) => row.summary.id === "assessments-conducted")?.text ?? null;
  const reportGroups = plan.read ? reportCopyGroups({ map: plan.read.map, assessments, names: planItemNames(plan.read.plan, planMapInputOf(plan.read.map).behaviors) }) : [];
  const groups: CopyGroup[] = [...plan.groups, ...reportGroups];
  const entries = matrixOrder({
    groups,
    sources: opened.sources.sources,
    behaviors,
    behaviorsApproved: plan.read ? plan.read.map.parts.behaviors.status === "approved" : undefined,
    facts: plan.read ? caseFacts(plan.read.map) : undefined,
  });
  // Section 13 has text but the app cannot tell its parts apart: it says so, and the section's own copy stays.
  const unsplit = plan.read !== null && (assessments ?? "").trim() !== "" && !reportGroups.some((group) => group.section === 13);
  const counted = plan.read ? copyFieldsProgress(plan.read.plan, plan.read.map, plan.read.instructions.hbiIntro?.text ?? null, reportGroups) : null;
  const fields = plan.read && counted ? { ...fieldTotals(groups, (field) => isFieldCopied(plan.read!.plan, field)), copied: counted.copied, fields: counted.total } : null;
  return { entries, groups, unsplit, fields };
}

/** The sections copied field by field: with nothing to copy yet, they say what is missing (5: the case map's medications). */
const FIELD_SECTIONS = new Set([5, 10, 11, 12, 14, 15]);

/** Under a section's heading: its field groups (T5), and what ABA Matrix expects where it has boxes or template text. */
function MatrixBody({ caseId, entry, plan, unsplit, onCopy }: { caseId: string; entry: MatrixEntry; plan: ReturnType<typeof useReviewPlan>; unsplit: boolean; onCopy: (ids: string[]) => void }) {
  if (!hasMatrixExtras(entry, plan, unsplit) && entry.groups.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 pr-4 pl-12.5">
      {entry.groups.length > 0 && plan.read ? <FieldGroups groups={entry.groups} plan={plan.read.plan} onCopy={onCopy} last={plan.last} /> : null}
      <MatrixExtras caseId={caseId} entry={entry} plan={plan} unsplit={unsplit} />
    </div>
  );
}

function hasMatrixExtras(entry: MatrixEntry, plan: ReturnType<typeof useReviewPlan>, unsplit: boolean): boolean {
  const empty = plan.read !== null && entry.groups.length === 0 && FIELD_SECTIONS.has(entry.number);
  return entry.notes.length > 0 || empty || (unsplit && entry.number === 13);
}

/** What a section says besides its fields (Revisión y copia and "Leer todo"): nothing to copy yet and where to add it, parts it cannot tell apart, and what ABA Matrix expects where it has boxes, tables or template text. */
function MatrixExtras({ caseId, entry, plan, unsplit: unsplitCase }: { caseId: string; entry: MatrixEntry; plan: ReturnType<typeof useReviewPlan>; unsplit: boolean }) {
  const { t } = useTranslation();
  const empty = plan.read !== null && entry.groups.length === 0 && FIELD_SECTIONS.has(entry.number);
  const unsplit = unsplitCase && entry.number === 13;
  return (
    <>
      {empty ? (
        <p className="text-sm text-fg-muted">
          {entry.number === 10 ? (
            t("review.matrix.behaviorsEmpty")
          ) : entry.number === 5 ? (
            <>
              {t("review.matrix.medicationsEmpty")} <TextLink to={casePath(caseId, "case-map")}>{t("review.matrix.toMap")}</TextLink>
            </>
          ) : (
            <>
              {t("review.matrix.planEmpty")} <TextLink to={casePath(caseId, "interventions")}>{t("review.matrix.toPlan")}</TextLink>
            </>
          )}
        </p>
      ) : null}
      {unsplit ? (
        <p data-testid="parts-unsplit" className="text-sm text-fg-muted">
          {t("review.matrix.partsUnsplit")}
        </p>
      ) : null}
      {entry.groups.some((group) => group.id === "s13:other") ? (
        <p data-testid="parts-other" className="flex items-start gap-2 text-sm text-warning">
          <Icon name="alert" className="mt-0.5 shrink-0" />
          {t("review.matrix.partsOther")}
        </p>
      ) : null}
      {entry.notes.length > 0 ? (
        <ul data-testid="matrix-notes" className="flex flex-col gap-1 text-sm">
          {entry.notes.map((note, index) => (
            <li key={`${note.key}-${index}`} data-note={note.key} className="flex items-start gap-2">
              {note.kind === "fill" ? (
                // A table you fill in: a table icon, so it reads apart from boxes to tick and template text.
                <Icon name="table" className="mt-0.5 shrink-0 text-accent" />
              ) : (
                <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full", note.kind === "tick" || note.kind === "upload" ? "bg-accent" : "bg-border")} />
              )}
              <span className="break-words">
                {noteText(t, note)}
                {note.check ? (
                  <span lang="en" data-testid="note-check" className="font-medium text-warning">
                    {" "}
                    [CHECK: {note.check}]
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

// Private-use characters stand for the English parts inside a translated sentence.
const ITEMS = "\u{E000}";
const LABEL = "\u{E001}";

/** A note's words; the box names and the behavior's name stay in English, as ABA Matrix writes them. */
function noteText(t: TFunction, note: MatrixNote): ReactNode {
  const items = (note.items ?? []).map((item) => (note.kind === "no-box" ? (item === "other" ? t("sources.typeOther") : (SOURCE_TYPE_NAMES[item as Exclude<SourceType, "other">] ?? item)) : item));
  const text = t(`review.matrix.${note.key}`, { items: ITEMS, label: LABEL });
  return text.split(/(\u{E000}|\u{E001})/u).map((part, index) =>
    part === ITEMS ? (
      <span key={index} lang="en" className="font-medium">
        {items.join(note.kind === "fill" ? "; " : ", ")}
      </span>
    ) : part === LABEL ? (
      <span key={index} lang="en" className="font-medium">
        {note.label}
      </span>
    ) : (
      part
    ),
  );
}

/** "1 dato por completar", "2 datos marcados": what the version she would copy still has marked. */
function MarkedChip({ marked }: { marked: Marked }) {
  const { t } = useTranslation();
  return (
    <span data-testid="marked-chip" className="rounded-sm bg-warning-subtle px-1.5 font-medium text-warning">
      {marked.allMissing ? t("review.toComplete", { count: marked.count }) : t("review.marked", { count: marked.count - marked.reviews })}
    </span>
  );
}

/** After a copy, under its row: the section screen's copied line (P2), in the same words. */
function CopiedLine({ last, section, copiedVersion }: { last: LastCopy; section: ReportSection; copiedVersion: number | null }) {
  const { t } = useTranslation();
  if (last.outcome === "failed") {
    return (
      <p data-testid="copied-line" className="pl-8.5 text-sm font-medium text-danger">
        {t("section.copyFailed")}
      </p>
    );
  }
  const lead = copiedLead(last);
  const warn = lead.key !== "copiedLead" || last.reviews > 0 || !last.approved;
  return (
    <>
      <p data-testid="copied-line" className={cn("max-w-reading pl-8.5 text-sm font-medium", warn ? "text-warning" : "text-success")}>
        {lead.key === "copiedLead" ? t("section.copiedLead") : t(`section.${lead.key}`, { count: lead.count })} {last.reviews > 0 ? `${t("reviewMark.copied", { count: last.reviews })} ` : null}
        {pasteWhere(t, section)}
        {last.approved ? null : ` ${t("section.copiedNotApprovedYet")}`}
      </p>
      {/*
       * A mark the case already holds for this version still makes it "Copiada": only its newer
       * time was lost, so nothing is said (UX-7 review round 2, minor 1). Keyed by the copy, so a
       * mark that fails again is announced again (minor 2).
       */}
      {last.marked || copiedVersion === last.version ? null : <MarkNotSaved key={last.serial} className="pl-8.5" />}
    </>
  );
}

function pasteWhere(t: TFunction, section: ReportSection): ReactNode {
  const [before, after] = t("section.pasteWhere", { section: "\u0000" }).split("\u0000");
  return (
    <>
      {before}
      <span lang="en">{section.title}</span>
      {after}
    </>
  );
}

/** The copied line as one sentence, for the live region. */
function copySentence(t: TFunction, last: LastCopy): string {
  if (last.outcome === "failed") return t("section.copyFailed");
  const section = REPORT_SECTIONS.find((item) => item.id === last.sectionId);
  const lead = copiedLead(last);
  const parts = [lead.key === "copiedLead" ? t("section.copiedLead") : t(`section.${lead.key}`, { count: lead.count })];
  if (last.reviews > 0) parts.push(t("reviewMark.copied", { count: last.reviews }));
  parts.push(t("section.pasteWhere", { section: section?.title ?? "" }));
  if (!last.approved) parts.push(t("section.copiedNotApprovedYet"));
  return parts.join(" ");
}

/** The rail (layout rule 7): how many are copied, then "Antes de pegar". */
function ReviewRail({ rows, copied, fields }: { rows: Array<{ summary: SectionSummary; text: string | null }>; copied: number; fields: ReturnType<typeof fieldTotals> | null }) {
  const { t } = useTranslation();
  const progressId = useId();
  const pasteId = useId();
  const total = REPORT_SECTIONS.length;
  const notes = beforePasting(rows);
  return (
    <>
      <section aria-labelledby={progressId} data-testid="review-progress" className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-4 py-3.5">
        <Eyebrow id={progressId} className="text-fg-muted">
          {t("review.progressHeading")}
        </Eyebrow>
        {/* Everything to copy, sections and fields (item 178): "12 of 40 copied". */}
        <p data-testid="review-progress-all" className="text-md font-semibold">
          {t("review.progress", { copied: copied + (fields?.copied ?? 0), total: total + (fields?.fields ?? 0) })}
        </p>
        {fields && fields.fields > 0 ? <p className="text-sm font-medium">{t("review.sectionsProgress", { copied, total })}</p> : null}
        <span aria-hidden="true" className="flex gap-1">
          {rows.map((row) => (
            <span key={row.summary.id} className={cn("h-1.5 flex-1 rounded-full", row.summary.copied ? "bg-dot-done" : "bg-border")} />
          ))}
        </span>
        {fields && fields.fields > 0 ? (
          <>
            <p data-testid="fields-progress" className="text-sm font-medium">
              {t("review.matrix.fieldsProgress", { copied: fields.copied, total: fields.fields })}
            </p>
            <p data-testid="fields-markers" className={cn("text-sm", fields.markers > 0 ? "text-warning" : "text-fg-muted")}>
              {fields.markers > 0 ? t("review.matrix.fieldsMarked", { count: fields.markers }) : t("review.matrix.fieldsNoMarkers")}
            </p>
            {fields.reviews > 0 ? (
              <p data-testid="fields-reviews" className="text-sm text-fg-on-accent-subtle">
                {t("reviewMark.fieldsMarked", { count: fields.reviews })}
              </p>
            ) : null}
          </>
        ) : null}
        <p className="text-sm text-fg-muted">{t("review.progressNote")}</p>
      </section>
      <section aria-labelledby={pasteId} data-testid="before-pasting" className="flex flex-col gap-1.5">
        <Eyebrow id={pasteId} className="text-fg-muted">
          {t("review.beforePasting")}
        </Eyebrow>
        {notes.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("review.nothingMarked")}</p>
        ) : (
          <ul className="flex flex-col text-sm">
            {notes.map((note) => {
              const title = REPORT_SECTIONS.find((section) => section.id === note.sectionId)?.title ?? note.sectionId;
              const words =
                note.kind === "draft" ? t("review.noteDraft") : note.marked.allMissing ? t("review.noteToComplete", { count: note.marked.count }) : t("review.noteMarked", { count: note.marked.count });
              return (
                <li key={`${note.sectionId}-${note.kind}`} className="flex gap-2 border-b border-border py-2 last:border-b-0">
                  <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" />
                  <span className="break-words">
                    <span lang="en" className="font-medium">
                      {title}
                    </span>
                    : {words}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

/**
 * "Leer todo" (#/cases/<id>/review/read): everything that goes to ABA Matrix, read only, in ABA Matrix's order, in one
 * scroll (item 178): its 22 sections, each report section's text, each field of the behaviors' blocks and the plan as it
 * is copied, and what ABA Matrix fills itself or has as boxes and template text.
 */
export function ReadAllScreen() {
  const { t } = useTranslation();
  const opened = useOpenedCase();
  const { rows, failed, read } = useReport();
  const plan = useReviewPlan(opened.id);
  const { entries, unsplit } = useMatrixView(plan, rows);
  const rowById = new Map(rows.map((row) => [row.summary.id, row]));
  const headings = useRef(new Map<number, HTMLHeadingElement>());
  const header = (
    <StepHeader
      eyebrow={`${reviewEyebrow(t)} · ${stepTitle(t, "review")}`}
      title={t("review.readTitle")}
      secondary={
        <ButtonLink to={casePath(opened.id, "review")} data-testid="back-to-review">
          {t("review.backToReview")}
        </ButtonLink>
      }
    />
  );
  const rail = (
    <nav aria-label={t("review.contents")} className="flex flex-col gap-1.5">
      <Eyebrow as="p" className="text-fg-muted">
        {t("review.contents")}
      </Eyebrow>
      <ol className="flex flex-col text-sm">
        {entries.map((entry) => (
          <li key={entry.number}>
            <button
              type="button"
              onClick={() => {
                const heading = headings.current.get(entry.number);
                heading?.scrollIntoView({ block: "start" });
                heading?.focus({ preventScroll: true });
              }}
              className="flex min-h-control-sm w-full items-baseline gap-2 rounded-sm py-1 text-left hover:underline"
            >
              <span className="w-5 shrink-0 text-right font-mono text-xs text-fg-muted tabular-nums">{entry.number}</span>
              <span lang="en">{entry.title}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
  return (
    <WorkArea header={header} rail={rail} railLabel={t("review.contents")}>
      <div className="flex max-w-reading flex-col gap-8" aria-busy={!read || plan.read === null}>
        <p className="text-md">{t("review.readIntro")}</p>
        {failed ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {t("review.readFailed")}
          </p>
        ) : null}
        {entries.map((entry) => {
          const row = entry.section ? rowById.get(entry.section) : undefined;
          const paragraphs = row?.text ? splitParagraphs(row.text) : [];
          return (
            <article key={entry.number} data-matrix={entry.number} data-section={row?.summary.id} className="flex flex-col gap-3">
              <header className="flex flex-col gap-0.5 border-b border-border pb-2">
                <h2
                  tabIndex={-1}
                  ref={(element) => {
                    if (element) headings.current.set(entry.number, element);
                    else headings.current.delete(entry.number);
                  }}
                  className="scroll-mt-4 text-lg font-semibold outline-none"
                >
                  <span className="mr-2 font-mono text-sm font-normal text-fg-muted tabular-nums">{entry.number}</span>
                  <span lang="en">{entry.title}</span>
                </h2>
                {row ? (
                  <p className="text-sm text-fg-muted">
                    {sectionStateText(t, row.summary).long}
                    {row.summary.copied ? ` · ${t("chip.copied")}` : null}
                  </p>
                ) : null}
              </header>
              {row ? (
                row.summary.state === "not-started" ? (
                  <p className="text-sm text-fg-muted">{t("review.readNotStarted")}</p>
                ) : (
                  paragraphs.map((paragraph, paragraphIndex) => (
                    <p key={paragraphIndex} lang="en" className="text-md whitespace-pre-line">
                      <Highlighted text={paragraph} />
                    </p>
                  ))
                )
              ) : null}
              {entry.groups.map((group) => (
                <section key={group.id} data-group={group.id} className="flex flex-col gap-2">
                  <h3 lang="en" className="text-md font-semibold">
                    {group.label}
                  </h3>
                  {group.fields.map((field) => (
                    <div key={field.id} data-field={field.id} className="flex flex-col gap-1">
                      {group.fields.length > 1 ? (
                        <p lang="en" className="text-sm font-medium text-fg-muted">
                          {field.label}
                        </p>
                      ) : null}
                      <p lang="en" className="text-md whitespace-pre-line">
                        <Highlighted text={field.text} />
                      </p>
                    </div>
                  ))}
                  {group.values.length > 0 ? (
                    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                      {group.values.map((value) => (
                        <div key={value.label} className="flex gap-1.5">
                          <dt className="text-fg-muted" lang="en">
                            {value.label}:
                          </dt>
                          <dd lang="en" className="font-medium">
                            {value.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                </section>
              ))}
              <MatrixExtras caseId={opened.id} entry={entry} plan={plan} unsplit={unsplit} />
            </article>
          );
        })}
      </div>
    </WorkArea>
  );
}
