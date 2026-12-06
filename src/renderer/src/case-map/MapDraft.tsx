import type { TFunction } from "i18next";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { THRESHOLDS_DRAFT } from "../../../shared/case-map-thresholds.ts";
import { Link } from "react-router";
import { MAP_UNIT_OF_PART, MAP_UNIT_SPECS, type MapFocus, type MapPartId, type MapUnitId } from "../../../shared/case-map.ts";
import { fieldLabel } from "./CaseMapFields.tsx";
import { aiErrorCanRetry, aiErrorKind, aiErrorNeedsSettings } from "../ai-errors.ts";
import { trackSave } from "../case-saves.tsx";
import { Button } from "../components/Button.tsx";
import { Dialog, DialogClose } from "../components/Dialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { Select } from "../components/Select.tsx";
import { cn } from "../components/cn.ts";
import { ButtonLink, TextLink } from "../components/Link.tsx";
import { useProviders } from "../drafting-provider.tsx";
import { Eyebrow } from "../shell/WorkArea.tsx";
import { activeParts, draftOffered, partOffered, readyCount, secondsLeft, unitOfPart } from "./draft-state.ts";
import { dismissMapDraft, isDrafting, previewsNotSaved, startMapDraft, stopMapDraft, useMapDraft, useMapReview, type MapDraft, type UnitProgress, type UnitState } from "./draft.ts";
import { TextAssist } from "../components/TextAssist.tsx";

/*
 * The case map's AI way (step 1, pull request 2; by parts since item 153, PR 2): the action that drafts the whole map, the one
 * that proposes the part of a tab, the run's progress per part, and her definition thresholds. An empty map offers it in its start
 * panel beside her table and her first behavior (one mode: item 157, PR 2); once the map has content it is in the header.
 */

/**
 * "Draft the whole map with the AI" / "Fill in the whole map with the AI": the AI's action, in the AI's color, marked Beta with
 * one line saying its evaluation is in progress (owner's decision, 2026-11-23). The map is drafted by parts, up to three at a
 * time, each asking only for what its part is missing (item 153, PR 2).
 */
export function MapAiButton({ caseId, hasMap, align = "end" }: { caseId: string; hasMap: boolean; align?: "start" | "end" }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const draft = useMapDraft(caseId);
  const running = isDrafting(draft);
  // Never while a review she started runs: the draft ends with its own review (review of T3, nit 10).
  const offered = draftOffered({ connected: providers.provider !== null, drafting: running, reviewing: useMapReview(caseId)?.phase === "running" });
  const [refused, setRefused] = useState<string | null>(null);
  const noteId = useId();
  async function start() {
    if (!providers.provider) return;
    setRefused(null);
    dismissMapDraft(caseId);
    const outcome = await startMapDraft(caseId, providers.provider);
    if (outcome !== "started") setRefused(outcome);
  }
  return (
    <span className={align === "end" ? "inline-flex flex-col items-end gap-1" : "inline-flex flex-col items-start gap-1"}>
      <span className="inline-flex items-center gap-2">
        <Button variant="ai" disabled={!offered} onClick={() => void start()} aria-describedby={noteId}>
          <Icon name="sparkle" />
          {hasMap ? t("caseMap.ai.update") : t("caseMap.ai.draft")}
        </Button>
        <span className="rounded-sm border border-accent px-1.5 py-0.5 text-xs font-semibold tracking-wide text-accent uppercase">{t("caseMap.ai.beta")}</span>
      </span>
      <span id={noteId} className="text-xs text-fg-muted">
        {t("caseMap.ai.betaNote")}
      </span>
      {refused ? <RefusedLine outcome={refused} /> : null}
    </span>
  );
}

function RefusedLine({ outcome }: { outcome: string }) {
  const { t } = useTranslation();
  return (
    <span role="alert" className="text-xs font-medium text-danger">
      {outcome === "busy" ? t("caseMap.ai.busy") : outcome === "not-connected" ? t("caseMap.ai.notConnected") : t("caseMap.ai.notStarted")}
    </span>
  );
}

/** A part request's name: the part's own, or "Behaviors and risks" for the one that writes both. */
function unitName(t: TFunction, unit: MapUnitId): string {
  return unit === "behaviors" ? t("caseMap.ai.units.behaviors") : t(`caseMap.parts.${unit}`);
}

/** The value of the document choice that means "every document this part needs". */
const ALL_DOCUMENTS = "all";

/**
 * "Propose this part with the AI" on a tab of the map (item 153, PR 2): one request for this part only, asking only for what it
 * is missing; or, with "Use only this document", from one document (the PDF with her table, say). While a run of the map works,
 * the part joins it; while the run works on this part, the bar shows where it is.
 */
export function PartAiBar({
  caseId,
  part,
  approved,
  documents,
  waiting = 0,
  correct = null,
}: {
  caseId: string;
  part: MapPartId;
  approved: boolean;
  documents: ReadonlyArray<{ id: string; name: string }>;
  /** Items the BCBA started in this part that still have empty fields the AI could fill (item 157, PR C). */
  waiting?: number;
  /** Correct on the part's AI result (item 157, PR 2), when the part holds one. */
  correct?: ReactNode;
}) {
  const { t } = useTranslation();
  const providers = useProviders();
  const draft = useMapDraft(caseId);
  const reviewing = useMapReview(caseId)?.phase === "running";
  const unit = MAP_UNIT_OF_PART[part];
  const [document, setDocument] = useState<string>(ALL_DOCUMENTS);
  const [refused, setRefused] = useState<string | null>(null);
  const noteId = useId();
  if (!unit || providers.provider === null) return null;
  // In the run when any of its part requests at work writes this part: the risks while "Behaviors and risks" runs (S8).
  const inRun = isDrafting(draft) && activeParts(draft).has(part);
  const progress = inRun && draft ? (draft.units.find((entry) => MAP_UNIT_SPECS[entry.unit].parts.includes(part) && (entry.state === "waiting" || entry.state === "working" || entry.state === "repairing" || entry.state === "rate-limited")) ?? unitOfPart(draft, unit)) : null;
  const offered = partOffered({ connected: true, reviewing, approved, inRun });
  const chosen = documents.some((entry) => entry.id === document) ? document : ALL_DOCUMENTS;
  async function propose() {
    if (!providers.provider || !unit) return;
    setRefused(null);
    const outcome = await startMapDraft(caseId, providers.provider, { units: [unit], onlySourceId: chosen === ALL_DOCUMENTS ? null : chosen });
    if (outcome !== "started") setRefused(outcome);
  }
  return (
    <section aria-label={t("caseMap.ai.partLabel")} data-testid="part-ai-bar" className="flex flex-col gap-2 rounded-md border border-dashed border-accent bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        {inRun && progress ? (
          <span className="inline-flex min-h-control items-center gap-2 text-sm font-medium" role="status">
            <UnitIcon state={progress.state} />
            {t("caseMap.ai.partInRun")} · <UnitStateText progress={progress} />
          </span>
        ) : (
          <Button variant="ai" disabled={!offered} onClick={() => void propose()} aria-describedby={noteId}>
            <Icon name="sparkle" />
            {t("caseMap.ai.part")}
          </Button>
        )}
        {documents.length > 1 && !inRun ? (
          <Select
            label={t("caseMap.ai.documentsLabel")}
            value={chosen}
            options={[{ value: ALL_DOCUMENTS, label: t("caseMap.ai.allDocuments") }, ...documents.map((entry) => ({ value: entry.id, label: t("caseMap.ai.onlyDocument", { name: entry.name }) }))]}
            onValueChange={setDocument}
          />
        ) : null}
      </div>
      {/* Items she started with empty fields (item 157, PR C): said in her words, so she knows the AI completes them and keeps hers. */}
      {waiting > 0 && !approved && !inRun ? (
        <p data-testid="map-waiting" className="flex items-center gap-1.5 text-sm font-medium">
          <Icon name="sparkle" className="text-accent" />
          {t("caseMap.ai.herEmpty", { count: waiting })}
        </p>
      ) : null}
      <p id={noteId} className="flex items-center gap-1.5 text-xs text-fg-muted">
        {chosen === ALL_DOCUMENTS ? null : <Icon name="document" />}
        {approved ? t("caseMap.ai.partApproved") : chosen === ALL_DOCUMENTS ? t("caseMap.ai.partHelp") : t("caseMap.ai.partHelpOne")}
      </p>
      {refused ? <RefusedLine outcome={refused} /> : null}
      {correct}
    </section>
  );
}

/**
 * Where the map's AI run is, while it works and once it ended (item 153, PR 2): each part with its icon and its state, "N of M
 * parts ready", the time so far and an estimate of the time left, and Stop. A part that failed offers "Try again". With no run
 * started here, a line says to connect the AI when none is, unless `quiet`: the empty map's AI card says it already (review
 * round 1 of case map speed, M4).
 */
export function MapDraftPanel({ caseId, quiet = false, onRetryFocus }: { caseId: string; quiet?: boolean; onRetryFocus?: (focus: MapFocus) => void }) {
  const { t } = useTranslation();
  const draft = useMapDraft(caseId);
  const providers = useProviders();
  // One field, one item or a part's correction: a compact line, never a part's tiles and estimate (review of PR 2, S4).
  if (draft?.focus) return <FocusRun draft={draft} focus={draft.focus} onRetry={onRetryFocus} />;
  if (!draft) {
    return providers.provider === null && !quiet ? (
      <p className="max-w-measure text-sm text-fg-muted">
        {t("caseMap.ai.notConnected")} <TextLink to="/settings">{t("caseMap.ai.settingsLink")}</TextLink>
      </p>
    ) : null;
  }
  return (
    <section aria-live="polite" data-testid="map-run" className="flex flex-col gap-3 rounded-md border border-accent bg-mark px-3.5 py-3">
      <RunHeader draft={draft} />
      <UnitGrid draft={draft} />
      {isDrafting(draft) ? <RunFooter draft={draft} /> : <Finished draft={draft} />}
    </section>
  );
}

/**
 * A focused request (Complete or Correct; item 157, PR 2) as it works and once it ended: what it works on, Stop; then whether it
 * saved, or why not with Try again, which asks for the approval again when the part is approved now (S5).
 */
function FocusRun({ draft, focus, onRetry }: { draft: MapDraft; focus: MapFocus; onRetry?: (focus: MapFocus) => void }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const what =
    focus.fields.length === 1 ? fieldLabel(t, focus.collection === "groups" ? "groups" : focus.part, focus.fields[0]) : focus.itemId !== null ? t("caseMap.focusRun.whatItem") : t("caseMap.focusRun.whatPart");
  const progress = draft.units[0];
  const running = isDrafting(draft);
  const failure = progress?.state === "failed" ? progress.failure : null;
  const kind = failure?.code ? aiErrorKind(failure.code) : null;
  const outcome = draft.outcome?.kind;
  return (
    <section aria-live="polite" data-testid="map-focus-run" className="flex flex-col gap-2 rounded-md border border-accent bg-mark px-3.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Icon name="sparkle" className={running ? "animate-pulse text-accent motion-reduce:animate-none" : "text-accent"} />
        <span className="min-w-0 flex-1 font-medium">
          {running
            ? t(focus.action === "complete" ? "caseMap.focusRun.completing" : "caseMap.focusRun.correcting", { what })
            : outcome === "saved"
              ? progress && progress.written.length === 0
                ? t("caseMap.focusRun.nothing")
                : t("caseMap.focusRun.done")
              : outcome === "stopped"
                ? t("caseMap.ai.stopped")
                : `${t("caseMap.focusRun.failed")}${kind && kind !== "other" ? " " + t(`section.failedWhy.${kind}`) : ""}`}
        </span>
        {running ? (
          <Button size="sm" onClick={() => stopMapDraft(draft)}>
            <Icon name="stop" />
            {t("caseMap.ai.stop")}
          </Button>
        ) : (
          <>
            {outcome !== "saved" && onRetry && providers.provider !== null && (!kind || aiErrorCanRetry(kind)) ? (
              <Button size="sm" onClick={() => onRetry(focus)}>
                <Icon name="retry" />
                {t("caseMap.ai.retry")}
              </Button>
            ) : null}
            <Button size="sm" onClick={() => dismissMapDraft(draft.caseId)}>
              {t("caseMap.ai.dismiss")}
            </Button>
          </>
        )}
      </div>
      {!running && progress && progress.problems > 0 ? <p className="text-warning">{t("caseMap.ai.problems", { count: progress.problems })}</p> : null}
      {failure?.message ? (
        <details className="text-xs text-fg-muted">
          <summary className="w-fit cursor-pointer rounded-sm underline underline-offset-2 hover:decoration-2">{t("section.technicalDetails")}</summary>
          <p lang="en" className="mt-1 break-words">
            {failure.message}
          </p>
        </details>
      ) : null}
    </section>
  );
}

/** The time now, again every second while a run works, so the time shown is the time it took. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** A length of time as "12 min 5 s" ("min" and "s" in both screen languages). */
function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

function RunHeader({ draft }: { draft: MapDraft }) {
  const { t } = useTranslation();
  const ready = readyCount(draft);
  const total = draft.units.length;
  const running = isDrafting(draft);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Icon name="sparkle" className="text-accent" />
        <Eyebrow as="p" className="text-fg-on-accent-subtle">
          {running ? t("caseMap.ai.working") : t("caseMap.ai.finished")}
        </Eyebrow>
        {total > 0 ? (
          <span className="font-semibold tabular-nums" data-testid="map-ready-count">
            {t("caseMap.ai.readyCount", { ready, total })}
          </span>
        ) : null}
        <span className="flex-1" />
        {running ? (
          <Button size="sm" onClick={() => stopMapDraft(draft)}>
            <Icon name="stop" />
            {t("caseMap.ai.stop")}
          </Button>
        ) : null}
      </div>
      {total > 0 ? (
        <div role="progressbar" aria-label={t("caseMap.ai.readyCount", { ready, total })} aria-valuemin={0} aria-valuemax={total} aria-valuenow={ready} className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round((ready / total) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

const STATE_TONE: Record<UnitState, string> = {
  waiting: "border-border bg-surface text-fg-muted",
  working: "border-accent bg-surface text-fg",
  repairing: "border-accent bg-surface text-fg",
  "rate-limited": "border-warning bg-surface text-fg",
  ready: "border-success bg-surface text-fg",
  failed: "border-danger bg-surface text-fg",
  stopped: "border-border bg-surface text-fg-muted",
};

/** A part's state at a glance: a clock while it waits, the AI's star while it works, a check once ready, a warning when it failed. */
function UnitIcon({ state }: { state: UnitState }) {
  switch (state) {
    case "waiting":
      return <Icon name="clock" className="text-fg-muted" />;
    case "working":
    case "repairing":
      return <Icon name="sparkle" className="animate-pulse text-accent motion-reduce:animate-none" />;
    case "rate-limited":
      return <Icon name="clock" className="text-warning" />;
    case "ready":
      return <Icon name="check" className="text-success" />;
    case "failed":
      return <Icon name="alert" className="text-danger" />;
    case "stopped":
      return <Icon name="stop" className="text-fg-muted" />;
  }
}

/** A part's state in words, with what it is doing when it works. */
function UnitStateText({ progress }: { progress: UnitProgress }) {
  const { t } = useTranslation();
  const now = useNow();
  switch (progress.state) {
    case "working":
      return <>{progress.arrived > 0 ? t("caseMap.ai.unitArrived", { count: progress.arrived }) : progress.characters > 0 ? t("caseMap.ai.unitWriting") : t("caseMap.ai.unitReading")}</>;
    case "repairing":
      return <>{t("caseMap.ai.unitRepairing", { count: Math.max(1, progress.values) })}</>;
    case "rate-limited":
      return <>{t("caseMap.ai.unitRateLimited", { seconds: Math.max(0, Math.round(((progress.retryAt ?? now) - now) / 1000)) })}</>;
    case "ready":
      return <>{progress.written.length === 0 ? t("caseMap.ai.unitNothingMissing") : progress.problems > 0 ? t("caseMap.ai.unitReadyChecks", { count: progress.problems }) : t("caseMap.ai.unitReady")}</>;
    default:
      return <>{t(`caseMap.ai.unitState.${progress.state}`)}</>;
  }
}

/** Each part of the run as a tile: its icon, its name (a link to its tab), its state, and "Try again" when it failed. */
function UnitGrid({ draft }: { draft: MapDraft }) {
  const { t } = useTranslation();
  const providers = useProviders();
  if (draft.units.length === 0) return <p className="text-sm">{t("caseMap.ai.unitReading")}</p>;
  async function retry(progress: UnitProgress) {
    if (!providers.provider) return;
    // Tried again as it was asked: with the one document she chose, if she chose one (S5).
    await startMapDraft(draft.caseId, providers.provider, { units: [progress.unit], onlySourceId: progress.onlySourceId });
  }
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2" aria-label={t("caseMap.ai.partsLabel")}>
      {draft.units.map((progress) => {
        const part = MAP_UNIT_SPECS[progress.unit].parts[0];
        const failure = progress.state === "failed" ? progress.failure : null;
        const kind = failure?.code ? aiErrorKind(failure.code) : null;
        return (
          <li key={progress.unit} data-testid={`map-unit-${progress.unit}`} data-state={progress.state} className={cn("flex flex-col gap-1 rounded-md border px-3 py-2", STATE_TONE[progress.state])}>
            <span className="flex items-center gap-2">
              <UnitIcon state={progress.state} />
              <Link to={`?part=${part}`} className="text-sm font-semibold text-fg underline-offset-2 hover:underline">
                {unitName(t, progress.unit)}
              </Link>
            </span>
            <span className="text-xs">
              <UnitStateText progress={progress} />
            </span>
            {failure ? (
              <>
                {kind && kind !== "other" ? <span className="text-xs text-fg-muted">{t(`section.failedWhy.${kind}`)}</span> : null}
                {failure.message ? (
                  <details className="text-xs text-fg-muted">
                    <summary className="w-fit cursor-pointer rounded-sm underline underline-offset-2 hover:decoration-2">{t("section.technicalDetails")}</summary>
                    <p lang="en" className="mt-1 break-words">
                      {failure.message}
                    </p>
                  </details>
                ) : null}
              </>
            ) : null}
            {(progress.state === "failed" || progress.state === "stopped") && providers.provider !== null && (!kind || aiErrorCanRetry(kind)) ? (
              <div>
                <Button size="sm" onClick={() => void retry(progress)}>
                  <Icon name="retry" />
                  {t("caseMap.ai.retry")}
                </Button>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function RunFooter({ draft }: { draft: MapDraft }) {
  const { t } = useTranslation();
  const now = useNow();
  const left = secondsLeft(draft, now);
  const minutes = left === null ? null : Math.ceil(left / 60);
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-x-3 text-sm tabular-nums" data-testid="map-elapsed">
        <span>{t("caseMap.ai.elapsed", { total: formatElapsed(now - draft.startedAt) })}</span>
        {minutes !== null ? <span className="font-medium">{minutes <= 1 ? t("caseMap.ai.leftUnderMinute") : t("caseMap.ai.left", { minutes })}</span> : null}
      </p>
      {draft.units.some((progress) => progress.unit === "behaviors") ? (
        <p className={draft.reviewing ? "text-sm font-medium" : draft.review ? "text-sm text-success" : "text-sm text-fg-muted"}>{draft.reviewing ? t("caseMap.qa.reviewing") : t("caseMap.ai.stepReview")}</p>
      ) : null}
      <p className="text-xs text-fg-muted">{t("caseMap.ai.time")}</p>
    </div>
  );
}

function Finished({ draft }: { draft: MapDraft }) {
  const { t } = useTranslation();
  const outcome = draft.outcome;
  const message =
    outcome?.kind === "saved"
      ? t("caseMap.ai.saved")
      : outcome?.kind === "partial"
        ? t("caseMap.ai.partial")
        : outcome?.kind === "stopped"
          ? t("caseMap.ai.stopped")
          : outcome?.kind === "refused"
            ? t("caseMap.ai.refused")
            : t("caseMap.ai.failed");
  // A failure of the run itself, in her words; each part's own failure is on its tile (owner's decision T11).
  const failure = (outcome?.kind === "failed" || outcome?.kind === "partial") && outcome.code ? outcome : null;
  const kind = failure?.code ? aiErrorKind(failure.code) : null;
  const problems = draft.units.reduce((sum, progress) => sum + progress.problems, 0);
  const kept = draft.units.some((progress) => progress.kept.length > 0);
  return (
    <>
      <p role={outcome?.kind === "saved" ? undefined : "alert"} className="text-sm font-medium">
        {message}
        {kind ? ` ${t(`section.failedWhy.${kind}`)}` : null}
      </p>
      {kind && aiErrorNeedsSettings(kind) ? (
        <div>
          <ButtonLink to="/settings" size="sm">
            {t("caseMap.ai.settingsLink")}
          </ButtonLink>
        </div>
      ) : null}
      {failure?.message ? (
        <details className="text-sm text-fg-muted">
          <summary className="w-fit cursor-pointer rounded-sm underline underline-offset-2 hover:decoration-2">{t("section.technicalDetails")}</summary>
          <p lang="en" data-testid="map-error-details" className="mt-1 break-words">
            {failure.message}
          </p>
        </details>
      ) : null}
      {/* The items she saw arrive went with the part that did not save: said, not left to be guessed (M5). */}
      {outcome?.kind !== "saved" && previewsNotSaved(draft) ? <p className="text-sm">{t("caseMap.ai.previewsNotSaved")}</p> : null}
      {problems > 0 ? <p className="text-sm text-warning">{t("caseMap.ai.problems", { count: problems })}</p> : null}
      {kept ? <p className="text-sm text-fg-muted">{t("caseMap.ai.kept")}</p> : null}
      {draft.review === "failed" ? <p className="text-sm text-warning">{t("caseMap.qa.reviewFailed")}</p> : null}
      <div>
        <Button size="sm" onClick={() => dismissMapDraft(draft.caseId)}>
          {t("caseMap.ai.dismiss")}
        </Button>
      </div>
    </>
  );
}

/**
 * The empty map (item 157, PR 2; the owner's decision of 5 Dec 2026: one mode, she and the AI work together, so no "By hand / With
 * the AI" choice): one panel with her table, a behavior by hand and the AI's draft side by side. With no AI connected, a link to
 * Settings stands in for the AI's button (P7).
 */
export function MapStart({ caseId, onByHand, onImport }: { caseId: string; onByHand: () => void; onImport: () => void }) {
  const { t } = useTranslation();
  const providers = useProviders();
  const connected = providers.provider !== null || providers.loading;
  return (
    <section data-testid="map-start" aria-labelledby="map-start-title" className="flex flex-col items-start gap-3 rounded-lg border border-border-control bg-surface p-4.5">
      <h2 id="map-start-title" className="text-md font-semibold">
        {t("caseMap.start.title")}
      </h2>
      <p className="max-w-measure text-sm text-fg-muted">
        {t("caseMap.start.body")} {connected ? t("caseMap.ai.time") : null}
      </p>
      <div className="flex flex-wrap items-start gap-2">
        {/* Her own table first (item 153): pasted or imported in a second, with no AI; one behavior at a time after it. */}
        <Button variant="primary" onClick={onImport}>
          <Icon name="table" />
          {t("caseMap.import.open")}
        </Button>
        <Button onClick={onByHand}>
          <Icon name="pencil" />
          {t("caseMap.add.behaviors")}
        </Button>
        {connected ? (
          <MapAiButton caseId={caseId} hasMap={false} align="start" />
        ) : (
          <ButtonLink to="/settings" variant="ai" data-testid="connect-ai">
            <Icon name="sparkle" />
            {t("twoWays.connect")}
          </ButtonLink>
        )}
      </div>
      {connected ? null : <p className="text-sm text-fg-muted">{t("caseMap.start.connect")}</p>}
    </section>
  );
}

/**
 * Her thresholds for behavior definitions (D16). Her defaults from the questionnaire are in
 * the rules for every user (owner's decision, 2026-11-28); what she saves here becomes her
 * standing instructions for the map and overrides them. "confirmed" means she saved her own.
 */
export function ThresholdsBlock({ caseId, instructions, onSaved }: { caseId: string; instructions: string; onSaved: (text: string) => void }) {
  const { t } = useTranslation();
  const confirmed = instructions.trim() !== "";
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(confirmed ? instructions : THRESHOLDS_DRAFT);
  const [failed, setFailed] = useState(false);
  async function save() {
    setFailed(false);
    const ok = await trackSave(
      caseId,
      window.aba.saveSectionInstructions(caseId, "case-map", text).then((result) => result.outcome === "saved"),
    );
    if (!ok) return setFailed(true);
    onSaved(text);
    setOpen(false);
  }
  return (
    <section className="flex flex-col gap-2">
      <Eyebrow className="text-fg-muted">{t("caseMap.thresholds.heading")}</Eyebrow>
      <p className="text-sm">{confirmed ? t("caseMap.thresholds.confirmed") : t("caseMap.thresholds.notConfirmed")}</p>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setText(confirmed ? instructions : THRESHOLDS_DRAFT);
        }}
        trigger={<Button size="sm">{confirmed ? t("caseMap.thresholds.edit") : t("caseMap.thresholds.review")}</Button>}
        title={t("caseMap.thresholds.dialogTitle")}
        popupClassName="w-[min(40rem,calc(100vw-2rem))]"
      >
        <div className="mt-2 flex flex-col gap-3">
          <p className="text-sm">{confirmed ? t("caseMap.thresholds.dialogBodyConfirmed") : t("caseMap.thresholds.dialogBody")}</p>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            {t("caseMap.thresholds.label")}
            <textarea lang="en" value={text} onChange={(event) => setText(event.target.value)} className="field-sizing-content min-h-48 max-h-[60dvh] w-full resize-y rounded-md border border-border-control bg-surface px-3 py-2 text-md font-normal text-fg" />
          </label>
          {/* Complete and Correct (item 157, PR 4): her defaults and her lines stay word for word; a number the AI does not know stays [MISSING]. */}
          <TextAssist caseId={caseId} target="map-thresholds" text={text} onText={setText} />
          {failed ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {t("caseMap.actionFailed")}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose render={<Button />}>{t("caseMap.cancel")}</DialogClose>
            <Button variant="primary" disabled={text.trim() === ""} onClick={() => void save()}>
              {confirmed ? t("caseMap.thresholds.save") : t("caseMap.thresholds.confirm")}
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
