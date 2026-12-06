import type { TFunction } from "i18next";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import type { MapSaveResult } from "../../../shared/api.ts";
import { MAP_FILLABLE_FIELDS, MAP_PARTS, isEmptyMapValue, isMapPartId, mapCompletableFields, mapCorrectableFields, mapFillListOf, mapPartHasAiResult, mapWaitingCount, type CaseMapView, type MapCollection, type MapPartId, type MapPartView } from "../../../shared/case-map.ts";
import { isOlderRevision } from "../../../shared/sections.ts";
import type { FailedSave } from "../../../shared/sources.ts";
import { useAutosave, useKeptText } from "../autosave.tsx";
import { onRetried, retry, useMapFailures } from "../case-saves.tsx";
import { MapFields, fieldLabel, type MapFormContext } from "../case-map/CaseMapFields.tsx";
import { MapAiButton, MapDraftPanel, MapStart, PartAiBar, ThresholdsBlock } from "../case-map/MapDraft.tsx";
import { FieldAi, ItemAi, PartCorrect, useMapFocus, type MapFocusControl } from "../case-map/MapAiActions.tsx";
import { activeParts } from "../case-map/draft-state.ts";
import { ImportTableDialog } from "../case-map/ImportTable.tsx";
import { isImportPart, type ImportPart } from "../case-map/table-fields.ts";
import { Icon, type IconName } from "../components/Icon.tsx";
import { OpenItemsBoard } from "../case-map/OpenItems.tsx";
import { isDrafting, useMapDraft, useOnMapSaved, type MapPreview } from "../case-map/draft.ts";
import { checksOf, countChecks, fieldsOf, itemInput, itemTitle } from "../case-map/specs.ts";
import { BehaviorWarnings, LineParts, ReviewStatus } from "../case-map/definition-warnings.tsx";
import { behaviorCountLine, warningLines, type WarningLine, type WarningPart } from "../case-map/warnings.ts";
import { MAP_TERMS } from "../i18n/terms.ts";
import { Button } from "../components/Button.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { ReviewCount } from "../components/ReviewMark.tsx";
import { reviewNotesOf } from "../../../shared/section-text.ts";
import { StatusBadge, type StatusTone } from "../components/StatusBadge.tsx";
import { cn } from "../components/cn.ts";
import { useLanguage } from "../language.tsx";
import { useOpenedCase, usePatchOpenedCase, useSetCaseSources } from "../open-case.tsx";
import { sourceName } from "../source-labels.tsx";
import { PageHeader } from "../shell/PageHeader.tsx";
import { Eyebrow, WorkArea } from "../shell/WorkArea.tsx";
import { useStepMeta } from "./Case.tsx";

/*
 * Step 2 of a case: the case map (owner's decisions D1-D35, step 1 of the AI knowledge
 * plan). Its parts (client, caregivers, settings, deficits, strengths, behaviors and
 * groups, risks, facts, open items, the report on her sections) each have their own
 * versions, status and approval. In this first pull request she types, corrects and
 * approves the map by hand; the AI drafts it from the next one on.
 *
 * What she types in an item is saved as she types (no Save button), like a section's
 * text: into the part's editing pass, kept by the main process when it cannot be saved,
 * and put back in its form after a reload.
 */

type MapState = { status: "loading" } | { status: "failed" } | { status: "ready"; map: CaseMapView; instructions: string };

/** The part whose items are behaviors also holds groups; an id says which list it is in. */
function collectionOf(itemId: string): MapCollection {
  return itemId.startsWith("grp-") ? "groups" : "items";
}

export function CaseMapScreen() {
  const { t } = useTranslation();
  const opened = useOpenedCase();
  const caseId = opened.id;
  const patch = usePatchOpenedCase();
  const meta = useStepMeta("case-map");
  const [params, setParams] = useSearchParams();
  const part: MapPartId = isMapPartId(params.get("part")) ? (params.get("part") as MapPartId) : "behaviors";
  const selectedId = params.get("item");
  const [state, setState] = useState<MapState>({ status: "loading" });
  const [actionFailed, setActionFailed] = useState(false);
  const [removing, setRemoving] = useState<{ part: MapPartId; collection: MapCollection; id: string; title: string } | null>(null);
  // Each part's editing pass: the version her changes keep writing to (the last answer's).
  const editing = useRef<Partial<Record<MapPartId, number>>>({});
  // Grows when another version is shown, so the forms start again from what it holds.
  const [epoch, setEpoch] = useState(0);
  const failures = useMapFailures(caseId);
  // The item just added, whose first field takes the focus; after a removal, the list's Add button does (review round 1, minor 7).
  const [focusItem, setFocusItem] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusItem(null), [setFocusItem]);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const setSources = useSetCaseSources();
  // "Paste or import your table" (item 153): the part it adds to while open, and what the last import added.
  const [importing, setImporting] = useState<ImportPart | null>(null);
  const [imported, setImported] = useState<{ part: MapPartId; count: number } | null>(null);
  // While her rows are being added the dialog stays open, so what is left to add is always shown (review of item 153, S5).
  const importBusy = useRef(false);

  const load = useCallback(async () => {
    const result = await window.aba.getCaseMap(caseId).catch(() => null);
    setState(result?.outcome === "read" ? { status: "ready", map: result.map, instructions: result.instructions } : { status: "failed" });
  }, [caseId, setState]);

  useEffect(() => {
    // Read once when the screen opens; every change answers with the whole map.
    void load(); // eslint-disable-line react-hooks/set-state-in-effect -- the first read of the map
  }, [load]);

  /**
   * Every answer is a whole snapshot: an older one (an answer that came back late) never
   * replaces a newer one. Only her own changes (an item saved, added or removed) set the
   * part's editing pass: an approval or a version shown never does, so an edit after
   * taking an approval back starts a new version and the approved content stays recorded
   * (review round 1, minor 3).
   */
  const accept = useCallback(
    (result: MapSaveResult | null, changedPart: MapPartId, ownChange: boolean): boolean => {
      if (result?.outcome !== "saved") return false;
      setState((previous) =>
        previous.status !== "ready" ? { status: "ready", map: result.map, instructions: "" } : isOlderRevision(result.map.revision, previous.map.revision) ? previous : { ...previous, map: result.map },
      );
      patch(caseId, { caseMap: result.summary });
      // An approval, a take-back or a version shown ends her editing pass: her next change starts a new version (review round 2, R2-1).
      if (!ownChange) delete editing.current[changedPart];
      else if (result.version !== null) editing.current[changedPart] = result.version;
      return true;
    },
    [caseId, patch, setState],
  );

  // A part of the AI's run saved: new versions of the parts it wrote, so their editing passes end and, when she is on one of them,
  // the open form shows what is saved now. A part it did not write is left alone: she keeps typing there (item 153, PR 2).
  const draft = useMapDraft(caseId);
  const drafting = isDrafting(draft);
  const busyParts = activeParts(draft);
  const shownPart = useRef(part);
  useEffect(() => {
    shownPart.current = part;
  }, [part]);
  useOnMapSaved(
    useCallback(
      (savedCase: string, result: Extract<MapSaveResult, { outcome: "saved" }>, written: readonly MapPartId[]) => {
        if (savedCase !== caseId) return;
        setState((previous) => (previous.status === "ready" ? { ...previous, map: result.map } : { status: "ready", map: result.map, instructions: "" }));
        patch(caseId, { caseMap: result.summary });
        for (const writtenPart of written) delete editing.current[writtenPart];
        if (written.includes(shownPart.current)) setEpoch((value) => value + 1);
      },
      [caseId, patch, setState, setEpoch],
    ),
  );

  // "Try again" saved what she typed in an item: read the map again.
  useEffect(
    () =>
      onRetried((item) => {
        if (item.about === "map" && item.caseId === caseId) void load();
      }),
    [caseId, load],
  );

  const act = useCallback(
    async (changedPart: MapPartId, work: () => Promise<MapSaveResult>, ownChange = false): Promise<MapSaveResult | null> => {
      setActionFailed(false);
      const result = await work().catch(() => null);
      if (!accept(result, changedPart, ownChange)) setActionFailed(true);
      return result;
    },
    [accept],
  );

  const select = (nextPart: MapPartId, item: string | null) => setParams(item ? { part: nextPart, item } : { part: nextPart });

  async function add(collection: MapCollection) {
    const result = await act(part, () => window.aba.addMapItem(caseId, part, collection, "{}", editing.current[part] ?? null), true);
    if (result?.outcome === "saved" && result.itemId) {
      setFocusItem(result.itemId);
      select(part, result.itemId);
    }
  }

  /**
   * Her table's rows, added one after another exactly as "Add" adds an item she then types: the same call with the row's
   * values, in her editing pass, so they are hers and take the path of anything she types (no new path to the AI).
   * Stops at the first that cannot be saved; resolves how many were added.
   */
  async function importRows(target: ImportPart, inputs: Array<Record<string, unknown>>, onProgress: (done: number) => void): Promise<number> {
    let done = 0;
    let first: string | null = null;
    importBusy.current = true;
    try {
      for (const input of inputs) {
        const result = await act(target, () => window.aba.addMapItem(caseId, target, "items", JSON.stringify(input), editing.current[target] ?? null), true);
        if (result?.outcome !== "saved") break;
        first ??= result.itemId ?? null;
        done += 1;
        onProgress(done);
      }
    } finally {
      importBusy.current = false;
    }
    if (done > 0) {
      setImported({ part: target, count: done });
      select(target, first);
    }
    return done;
  }

  function openImport(target: ImportPart) {
    setImported(null);
    if (target !== part) select(target, null);
    setImporting(target);
  }

  async function show(version: number) {
    const result = await act(part, () => window.aba.setMapPartVersion(caseId, part, version));
    if (result?.outcome === "saved") setEpoch((value) => value + 1);
  }

  /** Her decision on fields the AI filled in an item she started (item 157, PR C): the form starts again from what is saved. */
  async function decideFields(collection: MapCollection, id: string, fields: string[], decision: "accepted" | "rejected") {
    const result = await act(part, () => window.aba.decideMapFields(caseId, part, collection, id, fields, decision, editing.current[part] ?? null), true);
    if (result?.outcome === "saved") setEpoch((value) => value + 1);
  }

  async function remove() {
    if (!removing) return;
    const target = removing;
    const result = await act(target.part, () => window.aba.removeMapItem(caseId, target.part, target.collection, target.id, editing.current[target.part] ?? null), true);
    if (result?.outcome === "saved") {
      select(target.part, null);
      requestAnimationFrame(() => addButton.current?.focus());
    }
  }

  const view = state.status === "ready" ? state.map.parts[part] : null;
  // Complete and Correct on this part's fields, items and AI result (item 157, PR 2); an approved part asks first (D3).
  const focusControl = useMapFocus(caseId, (asked) => state.status === "ready" && state.map.parts[asked].status === "approved");
  const header = (
    <PageHeader
      title={t("steps.caseMap")}
      meta={meta}
      afterTitle={view ? <PartStatus view={view} /> : null}
      actions={
        state.status === "ready" ? (
          <>
            {view && view.currentVersion !== null ? (
              view.status === "approved" ? (
                <Button disabled={busyParts.has(part)} onClick={() => void act(part, () => window.aba.approveMapPart(caseId, part, null))}>
                  {t("caseMap.unapprove")}
                </Button>
              ) : (
                <Button disabled={busyParts.has(part)} onClick={() => void act(part, () => window.aba.approveMapPart(caseId, part, view.currentVersion))}>
                  {t("caseMap.approve")}
                </Button>
              )
            ) : null}
            {/* The AI's draft, for a map with content. An empty map's start panel holds the action, so the header has none
                (review round 1 of case map speed, M4; P7, U4). */}
            {opened.caseMap.withContent > 0 ? <MapAiButton caseId={caseId} hasMap /> : null}
          </>
        ) : null
      }
    />
  );

  if (state.status !== "ready" || !view) {
    return (
      <WorkArea header={header}>
        {state.status === "failed" ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-md">
              {t("caseMap.loadFailed")}
            </p>
            <Button onClick={() => void load()}>{t("home.retry")}</Button>
          </div>
        ) : (
          <p className="text-md text-fg-muted">{t("caseMap.loading")}</p>
        )}
      </WorkArea>
    );
  }

  const map = state.map;
  // The documents she may point a part at ("Use only this document"), named as the Sources step names them.
  const documents = opened.sources.sources.filter((source) => !source.removedAt).map((source) => ({ id: source.id, name: sourceName(t, source) }));
  // The checks before QA, on the behaviors only (T3): the code's and the AI review's.
  const warnings: ReadonlyMap<string, WarningLine[]> = part === "behaviors" ? warningLines(t, map) : new Map();
  const context: MapFormContext = {
    part,
    behaviors: map.parts.behaviors.items.map((item) => ({ id: item.id, title: itemTitle("behaviors", item as unknown as Record<string, unknown>) ?? t("caseMap.untitled") })),
    settings: map.parts.settings.items.map((item) => ({ id: item.id, title: itemTitle("settings", item as unknown as Record<string, unknown>) ?? t("caseMap.untitled") })),
    sourceLabel: (id) => {
      const source = opened.sources.sources.find((entry) => entry.id === id);
      return source ? sourceName(t, source) : null;
    },
  };
  /** For a group's form: the other group each behavior is in, by its name. */
  const groupContext = (groupId: string): MapFormContext => ({
    ...context,
    otherGroupOf: (behaviorId) => {
      const other = map.parts.behaviors.groups.find((group) => group.id !== groupId && group.behaviorIds.includes(behaviorId));
      return other ? (itemTitle("groups", other as unknown as Record<string, unknown>) ?? other.id) : null;
    },
  });
  // The items of the answer that passed their checks and are not saved yet, in this part (case map speed).
  const previews = (draft?.previews ?? []).filter((preview) => preview.part === part);
  const selectedPreview = selectedId?.startsWith("preview:") ? previews.find((preview) => preview.id === selectedId) : undefined;
  const previewView = selectedPreview ? <PreviewItem key={selectedPreview.id} part={part} preview={selectedPreview} context={context} /> : null;
  const selectedCollection = selectedId ? collectionOf(selectedId) : "items";
  const selected = selectedId ? (selectedCollection === "groups" ? view.groups : view.items).find((item) => item.id === selectedId) : undefined;
  const clientItem = part === "client" ? view.items[0] : undefined;
  const editorItem = part === "client" ? clientItem : selected;
  const editorCollection = part === "client" ? "items" : selectedCollection;
  // An empty map offers its start panel; the behaviors' own list and Add button wait until it has content.
  const showStart = opened.caseMap.withContent === 0 && !drafting;
  const editor = editorItem ? (
    <ItemEditor
      key={`${part}/${editorItem.id}/${epoch}`}
      caseId={caseId}
      part={part}
      collection={editorCollection}
      item={editorItem as unknown as Record<string, unknown>}
      context={editorCollection === "groups" ? groupContext(editorItem.id) : context}
      warnings={editorCollection === "items" ? (warnings.get(editorItem.id) ?? []) : []}
      autoFocus={focusItem === editorItem.id}
      onFocused={clearFocus}
      editingFor={() => editing.current[part] ?? null}
      onSaved={(result) => accept(result, part, true)}
      onDecideFields={(fields, decision) => void decideFields(editorCollection, editorItem.id, fields, decision)}
      approved={view.status === "approved"}
      control={focusControl}
      onRemove={
        part === "client"
          ? null
          : () =>
              setRemoving({
                part,
                collection: editorCollection,
                id: editorItem.id,
                title: itemTitle(editorCollection === "groups" ? "groups" : part, editorItem as unknown as Record<string, unknown>) ?? t("caseMap.untitled"),
              })
      }
    />
  ) : null;

  return (
    <WorkArea
      header={header}
      rail={
        <>
          {part === "behaviors" ? <ReviewStatus caseId={caseId} map={map} /> : null}
          <PartRail view={view} part={part} warnings={warnings} onShow={(version) => void show(version)} onSelect={(id) => select(part, id)} />
          <ThresholdsBlock caseId={caseId} instructions={state.instructions} onSaved={(text) => setState((previous) => (previous.status === "ready" ? { ...previous, instructions: text } : previous))} />
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <PartBar map={map} part={part} />
        <MapDraftPanel caseId={caseId} quiet={showStart} onRetryFocus={(focus) => focusControl.start({ part: focus.part, collection: focus.collection, itemId: focus.itemId, fields: focus.fields, action: focus.action, correction: focus.correction })} />
        {/* "Propose this part with the AI": this tab's part only, asking only for what it is missing (item 153, PR 2). */}
        <PartAiBar
          caseId={caseId}
          part={part}
          approved={view.status === "approved"}
          documents={documents}
          waiting={mapWaitingCount(view)}
          correct={focusControl.connected && mapPartHasAiResult(view) ? <PartCorrect control={focusControl} ask={(correction) => ({ part, collection: "items", itemId: null, fields: [], action: "correct", correction })} /> : null}
        />
        {focusControl.dialog}
        {showStart ? (
          <MapStart
            caseId={caseId}
            onImport={() => openImport("behaviors")}
            onByHand={() => {
              if (part !== "behaviors") select("behaviors", null);
              void act("behaviors", () => window.aba.addMapItem(caseId, "behaviors", "items", "{}", editing.current.behaviors ?? null), true).then((result) => {
                if (result?.outcome === "saved" && result.itemId) {
                  setFocusItem(result.itemId);
                  select("behaviors", result.itemId);
                }
              });
            }}
          />
        ) : null}
        {failures.map((item) => (
          <div key={item.id} role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-danger px-3.5 py-2 text-md font-medium text-danger">
            <span>{t("caseMap.failedSave")}</span>
            <Button size="sm" onClick={() => retry(item, (sources) => setSources(caseId, sources))}>
              {t("sources.tryAgain")}
            </Button>
          </div>
        ))}
        {actionFailed ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {t("caseMap.actionFailed")}
          </p>
        ) : null}
        {imported && imported.part === part ? (
          <div role="status" data-testid="import-done" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-success bg-success-subtle px-3.5 py-2 text-md text-success">
            <Icon name="check" size={16} />
            <span className="font-medium">{t("caseMap.import.done", { count: imported.count })}</span>
            <span className="flex-1" />
            <Button size="sm" onClick={() => setImported(null)}>
              {t("caseMap.ai.dismiss")}
            </Button>
          </div>
        ) : null}
        {view.outOfDate ? <p className="text-sm text-warning">{t("caseMap.outOfDate", { reasons: view.outOfDate.reasons.join("; ") })}</p> : null}
        {part === "report" && view.items.length === 0 && previews.length === 0 ? (
          <p className="max-w-measure text-md text-fg-muted">{t("caseMap.reportEmpty")}</p>
        ) : part === "client" ? (
          (editor ?? (previews[0] ? <PreviewItem part={part} preview={previews[0]} context={context} /> : null)) ?? (
            <div className="flex flex-col items-start gap-3">
              <p className="max-w-measure text-md text-fg-muted">{t("caseMap.clientEmpty")}</p>
              <Button onClick={() => void add("items")}>{t("caseMap.add.client")}</Button>
            </div>
          )
        ) : part === "openItems" && !selectedId?.startsWith("oi-") ? (
          <OpenItemsBoard
            caseId={caseId}
            view={view}
            disabled={drafting}
            editingFor={() => ({ ...editing.current })}
            onSaved={(result) => {
              // An answer may also write the value it is about: that part's editing pass goes on too (S4).
              const ok = accept(result, "openItems", true);
              if (ok && result?.outcome === "saved") for (const [changed, version] of Object.entries(result.versions ?? {})) if (isMapPartId(changed) && changed !== "openItems") editing.current[changed] = version;
              return ok;
            }}
            onEdit={(id) => select("openItems", id)}
            onAdd={() => void add("items")}
          />
        ) : part === "openItems" ? (
          <div className="flex flex-col items-start gap-3">
            <Button size="sm" onClick={() => select("openItems", null)}>
              <Icon name="arrow" className="rotate-180" />
              {t("caseMap.open.back")}
            </Button>
            <div className="w-full min-w-0">{editor}</div>
          </div>
        ) : showStart && part === "behaviors" ? null : view.items.length === 0 && view.groups.length === 0 && previews.length === 0 && part !== "report" ? (
          <EmptyPart part={part} quiet={showStart} addRef={addButton} onAdd={() => void add("items")} onImport={isImportPart(part) ? () => openImport(part) : null} />
        ) : (
          <div className="grid items-start gap-5 @3xl:grid-cols-[15rem_1fr]">
            <ItemList
              view={view}
              part={part}
              warnings={warnings}
              previews={previews}
              selectedId={selectedId}
              addRef={addButton}
              onAdd={(collection) => void add(collection)}
              onImport={isImportPart(part) ? () => openImport(part) : null}
              onSelect={(id) => select(part, id)}
            />
            <div className="min-w-0">{previewView ?? editor ?? <p className="text-md text-fg-muted">{view.items.length === 0 && previews.length === 0 ? t("caseMap.emptyPart") : t("caseMap.chooseItem")}</p>}</div>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t("caseMap.removeTitle", { name: removing?.title ?? "" })}
        confirmLabel={t("caseMap.remove")}
        cancelLabel={t("caseMap.cancel")}
        onConfirm={() => void remove()}
      >
        <p>{t("caseMap.removeBody")}</p>
      </ConfirmDialog>
      <ImportTableDialog
        caseId={caseId}
        part={importing ?? "behaviors"}
        open={importing !== null}
        onOpenChange={(open) => {
          if (!open && !importBusy.current) setImporting(null);
        }}
        existing={importing ? map.parts[importing].items.length : 0}
        sources={opened.sources.sources}
        onImport={(inputs, onProgress) => (importing ? importRows(importing, inputs, onProgress) : Promise.resolve(0))}
      />
    </WorkArea>
  );
}

const STATUS_TONES: Record<MapPartView["status"], StatusTone> = { empty: "neutral", draft: "neutral", corrected: "accent", approved: "success" };

/** A part's status in words. A part she typed with no AI version is "typed by you". */
function statusText(t: TFunction, view: MapPartView): string {
  if (view.status === "corrected" && !view.versions.some((version) => version.kind !== "edited")) return t("caseMap.status.typed");
  return t(`caseMap.status.${view.status}`);
}

function PartStatus({ view }: { view: MapPartView }) {
  const { t } = useTranslation();
  if (view.status === "empty") return null;
  return (
    <span data-testid="map-part-status">
      <StatusBadge tone={STATUS_TONES[view.status]}>{statusText(t, view)}</StatusBadge>
    </span>
  );
}

function PartName({ part }: { part: MapPartId }) {
  const { t } = useTranslation();
  return <span>{t(`caseMap.parts.${part}`)}</span>;
}

/** Each part's icon (item 153): the same one on its tab and in its empty state. */
export const PART_ICONS: Record<MapPartId, IconName> = {
  client: "person",
  caregivers: "people",
  settings: "place",
  deficits: "growth",
  strengths: "star",
  behaviors: "pulse",
  risks: "alert",
  facts: "note",
  openItems: "flag",
  report: "report",
};

/**
 * A part's count at a glance (item 153): hollow "0" when empty; amber while it holds the AI's draft; grey once she typed or
 * corrected it; green with a check once approved. The color only repeats the status said in words (sr-only, and the header).
 */
function PartCount({ id, view }: { id: MapPartId; view: MapPartView }) {
  const count = view.items.length;
  const empty = count === 0 && view.groups.length === 0;
  const tone = empty
    ? "border border-border-control text-fg-muted"
    : view.status === "approved"
      ? "bg-success-subtle text-success"
      : view.status === "draft"
        ? "bg-accent-subtle text-fg-on-accent-subtle"
        : "bg-neutral-subtle text-fg";
  return (
    <span data-testid={`part-count-${id}`} data-state={empty ? "empty" : view.status} className={cn("inline-flex h-4.5 min-w-4.5 items-center justify-center gap-0.5 rounded-full px-1.5 font-mono text-2xs leading-none font-semibold", tone)}>
      {!empty && view.status === "approved" ? <Icon name="check" size={10} /> : null}
      {id === "behaviors" && view.groups.length > 0 ? `${count} · ${view.groups.length}` : count}
    </span>
  );
}

/** The parts, each with its icon, its status and how many items it holds; the one shown is the current page. */
function PartBar({ map, part }: { map: CaseMapView; part: MapPartId }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t("caseMap.partsLabel")}>
      <ul className="flex flex-wrap gap-1 rounded-md bg-surface-muted p-1.5">
        {MAP_PARTS.map((id) => {
          const view = map.parts[id];
          return (
            <li key={id}>
              <Link
                to={`?part=${id}`}
                aria-current={id === part ? "true" : undefined}
                className="group flex min-h-control-sm items-center gap-1.5 rounded-md border border-transparent px-2.5 text-sm text-fg no-underline hover:bg-surface aria-[current=true]:border-border-control aria-[current=true]:bg-surface aria-[current=true]:font-semibold aria-[current=true]:shadow-[inset_0_-2px_0_var(--color-accent)]"
              >
                <Icon name={PART_ICONS[id]} size={15} className="text-fg-muted group-aria-[current=true]:text-accent" />
                <PartName part={id} />
                <PartCount id={id} view={view} />
                <span className="sr-only">{view.status === "empty" ? t("caseMap.status.empty") : statusText(t, view)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * An empty part (item 153): its icon and one line on what to do first: import her table where the part takes one, add an
 * item by hand, or ask the AI (the AI's way is the card above while the map is empty, the header's button once it is not).
 */
function EmptyPart({ part, quiet, addRef, onAdd, onImport }: { part: Exclude<MapPartId, "report">; quiet: boolean; addRef: RefObject<HTMLButtonElement | null>; onAdd: () => void; onImport: (() => void) | null }) {
  const { t } = useTranslation();
  return (
    <section data-testid="map-empty-part" className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border-control px-6 py-8 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-surface-muted text-fg-muted">
        <Icon name={PART_ICONS[part]} size={24} />
      </span>
      <p className="max-w-measure text-md">{t(`caseMap.empty.${part}`)}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {onImport ? (
          <Button variant={quiet ? "secondary" : "primary"} onClick={onImport}>
            <Icon name="table" />
            {t("caseMap.import.open")}
          </Button>
        ) : null}
        <Button ref={addRef} onClick={onAdd}>
          <Icon name="plus" />
          {t(`caseMap.add.${part}`)}
        </Button>
      </div>
    </section>
  );
}

/** The items of a part (and its groups, for behaviors), to choose one; and the buttons that add one. */
function ItemList({
  view,
  part,
  warnings,
  previews,
  selectedId,
  addRef,
  onAdd,
  onImport,
  onSelect,
}: {
  view: MapPartView;
  part: MapPartId;
  /** The checks before QA of each behavior (T3), counted with its [CHECK]s. */
  warnings: ReadonlyMap<string, WarningLine[]>;
  previews: readonly MapPreview[];
  selectedId: string | null;
  addRef: RefObject<HTMLButtonElement | null>;
  onAdd: (collection: MapCollection) => void;
  /** "Paste or import your table", in a part that takes one (item 153). */
  onImport: (() => void) | null;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  /** A behavior's functions, primary first, as clinical terms ("Escape · Attention"). */
  const functionsOf = (item: Record<string, unknown>): string | null => {
    const fn = item.function as { primary?: string[]; secondary?: string[] } | undefined;
    const names = [...(fn?.primary ?? []), ...(fn?.secondary ?? [])].map((name) => (MAP_TERMS.functions as Record<string, string>)[name] ?? name);
    return names.length > 0 ? names.join(" · ") : null;
  };
  const previewRow = (preview: MapPreview) => (
    <li key={preview.id} className={preview.replaces ? "ms-3" : undefined}>
      <button
        type="button"
        aria-current={selectedId === preview.id ? "true" : undefined}
        onClick={() => onSelect(preview.id)}
        className="flex w-full flex-col items-start gap-0.5 rounded-md border border-dashed border-accent px-2.5 py-2 text-left hover:bg-surface-muted aria-current:bg-mark"
      >
        <span lang="en" className="text-sm font-semibold break-words">
          {itemTitle(part, preview.item) ?? t("caseMap.untitled")}
        </span>
        <span className="text-xs text-fg-muted">
          <StatusBadge tone="accent">{preview.replaces ? t("caseMap.previewReplaces") : t("caseMap.preview")}</StatusBadge>
        </span>
      </button>
    </li>
  );
  // On an update, the AI's new version of a saved item is shown under that item, not as a new row (S4).
  const savedIds = new Set(view.items.map((item) => item.id));
  const replacing = new Map(previews.filter((preview) => preview.replaces !== null && savedIds.has(preview.replaces)).map((preview) => [preview.replaces!, preview]));
  const added = previews.filter((preview) => preview.replaces === null || !savedIds.has(preview.replaces));
  const row = (item: Record<string, unknown> & { id: string; editedAt: string | null }, collection: MapCollection) => {
    const checks = countChecks(item) + (collection === "items" ? (warnings.get(item.id)?.length ?? 0) : 0);
    const reviews = reviewNotesOf(item).length;
    const filledByAi = Array.isArray(item.aiFilled) ? item.aiFilled.length : 0;
    const next = collection === "items" ? replacing.get(item.id) : undefined;
    return (
      <Fragment key={item.id}>
        <li>
          <button
            type="button"
            aria-current={selectedId === item.id ? "true" : undefined}
            onClick={() => onSelect(item.id)}
            className="flex w-full flex-col items-start gap-0.5 rounded-md border border-transparent px-2.5 py-2 text-left hover:bg-surface-muted aria-current:border-border-control aria-current:bg-mark"
          >
            <span lang="en" className="text-sm font-semibold break-words">
              {itemTitle(collection === "groups" ? "groups" : part, item) ?? t("caseMap.untitled")}
            </span>
            <span className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
              {item.editedAt ? <StatusBadge tone="accent">{t("caseMap.editedByYou")}</StatusBadge> : <StatusBadge>{t("caseMap.status.draft")}</StatusBadge>}
              {part === "behaviors" && collection === "items" && functionsOf(item) ? <span lang="en">{functionsOf(item)}</span> : null}
              {checks > 0 ? <span>{t("caseMap.checks", { count: checks })}</span> : null}
              <ReviewCount count={reviews} />
              {filledByAi > 0 ? (
                <span data-testid="map-ai-filled-count" className="inline-flex items-center gap-1 text-accent">
                  <Icon name="sparkle" size={12} />
                  {t("caseMap.aiFilledCount", { count: filledByAi })}
                </span>
              ) : null}
            </span>
          </button>
        </li>
        {next ? previewRow(next) : null}
      </Fragment>
    );
  };
  return (
    <div className="flex flex-col gap-3">
      {part !== "report" ? (
        <div className="flex flex-wrap gap-2">
          {onImport ? (
            <Button size="sm" onClick={onImport}>
              <Icon name="table" />
              {t("caseMap.import.open")}
            </Button>
          ) : null}
          <Button ref={addRef} size="sm" onClick={() => onAdd("items")}>
            <Icon name="plus" />
            {t(`caseMap.add.${part as Exclude<MapPartId, "report">}`)}
          </Button>
        </div>
      ) : null}
      <ul className="flex flex-col gap-0.5">{view.items.map((item) => row(item as unknown as Record<string, unknown> & { id: string; editedAt: string | null }, "items"))}</ul>
      {added.length > 0 ? (
        <ul aria-label={t("caseMap.preview")} className="flex flex-col gap-0.5">
          {added.map(previewRow)}
        </ul>
      ) : null}
      {part === "behaviors" ? (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <Eyebrow className="flex items-center gap-1.5 text-fg-muted">
            <Icon name="layers" size={13} />
            {t("caseMap.groupsHeading")}
          </Eyebrow>
          <p className="text-xs text-fg-muted">{t("caseMap.groupsHint")}</p>
          <ul className="flex flex-col gap-0.5">{view.groups.map((group) => row(group as unknown as Record<string, unknown> & { id: string; editedAt: string | null }, "groups"))}</ul>
          <div>
            <Button size="sm" onClick={() => onAdd("groups")}>
              <Icon name="plus" />
              {t("caseMap.add.groups")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One item's form, saved as she types. The form's text is the item's fields as JSON
 * (values and [CHECK]s), so the autosave and the kept-text paths of a section's text
 * serve it as they are.
 */
function ItemEditor({
  caseId,
  part,
  collection,
  item,
  context,
  warnings,
  autoFocus,
  onFocused,
  editingFor,
  onSaved,
  onDecideFields,
  approved,
  control,
  onRemove,
}: {
  caseId: string;
  part: MapPartId;
  collection: MapCollection;
  item: Record<string, unknown>;
  context: MapFormContext;
  /** Its checks before QA (T3): shown above its fields, never offering to rewrite them. */
  warnings: readonly WarningLine[];
  autoFocus: boolean;
  /** The first field took the focus: it never takes it again (review round 2, R2-4). */
  onFocused: () => void;
  editingFor: () => number | null;
  onSaved: (result: MapSaveResult | null) => boolean;
  /** Keep or remove fields the AI filled in this item (item 157, PR C). */
  onDecideFields: (fields: string[], decision: "accepted" | "rejected") => void;
  /** The part is approved: Keep leaves it approved; Remove waits until the approval is taken back (S1). */
  approved: boolean;
  /** Complete and Correct on its fields and on the item (item 157, PR 2). */
  control: MapFocusControl;
  onRemove: (() => void) | null;
}) {
  const { t } = useTranslation();
  const itemId = String(item.id);
  const fields = fieldsOf(part, collection);
  const [initial] = useState(() => JSON.stringify(itemInput(fields, item)));
  const save = useCallback(
    async (text: string) => {
      const result = await window.aba.saveMapItem(caseId, part, collection, itemId, text, editingFor()).catch(() => null);
      return onSaved(result);
    },
    [caseId, part, collection, itemId, editingFor, onSaved],
  );
  const box = useAutosave({ caseId, initial, save });
  const mapItem = `${part}/${collection}/${itemId}`;
  const ready = useKeptText(
    box,
    useCallback((failed: FailedSave) => failed.about === "map" && failed.caseId === caseId && failed.mapItem === mapItem, [caseId, mapItem]),
  );
  const value = useMemo(() => {
    try {
      return JSON.parse(box.value) as Record<string, unknown>;
    } catch {
      return JSON.parse(initial) as Record<string, unknown>;
    }
  }, [box.value, initial]);
  const labelPart = collection === "groups" ? "groups" : part;
  const sectionRef = useRef<HTMLElement | null>(null);
  // What the AI may do here, read from the item as saved and the form as she types (item 157, PR 2): Complete an empty field,
  // Correct a field it wrote. A field of hers offers neither: she edits it. Never intensity or the severity level.
  const list = mapFillListOf(part, collection);
  const aiOn = control.connected && list !== null;
  const completable = aiOn ? mapCompletableFields(list, item, true).filter((field) => isEmptyMapValue(value[field])) : [];
  const correctable = aiOn ? mapCorrectableFields(list, item) : [];
  const itemCompletable = aiOn && mapCompletableFields(list, item).some((field) => isEmptyMapValue(value[field]));
  const ask = (action: "complete" | "correct", asked: string[], correction: string | null) => ({ part, collection, itemId, fields: asked, action, correction });
  const fieldActions = (key: string) => {
    if (!aiOn || !MAP_FILLABLE_FIELDS[list].includes(key)) return null;
    const can = completable.includes(key) ? "complete" : correctable.includes(key) ? "correct" : null;
    if (!can) return null;
    return <FieldAi control={control} itemId={itemId} field={key} label={fieldLabel(t, labelPart, key)} can={can} beforeStart={() => box.flush()} ask={ask} />;
  };
  // A new item: its first field takes the focus, so she types at once (review round 1, minor 7).
  useEffect(() => {
    if (!autoFocus) return;
    sectionRef.current?.querySelector<HTMLElement>("input, textarea, select")?.focus();
    onFocused();
  }, [autoFocus, onFocused]);
  return (
    <section ref={sectionRef} aria-label={itemTitle(labelPart, item) ?? t("caseMap.untitled")} className="@container flex flex-col gap-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 lang="en" className="text-md font-semibold break-words">
          {itemTitle(labelPart, item) ?? t("caseMap.untitled")}
        </h2>
        <span className="flex-1" />
        <span aria-live="polite" className="text-xs text-fg-muted">
          {box.status === "saving" ? t("sources.saving") : box.status === "saved" ? t("caseMap.saved") : ""}
        </span>
        {onRemove ? (
          // What she typed is saved before she is asked: never sent after the item is gone. When
          // it cannot be saved she is not asked (the failure shows, with Try again: review round 2, R2-5).
          <Button
            size="sm"
            onClick={() =>
              void box.flush().then((saved) => {
                if (saved) onRemove();
              })
            }
          >
            {t("caseMap.remove")}
          </Button>
        ) : null}
      </div>
      {part === "report" ? <ReportText item={item} /> : null}
      <ItemAi control={control} itemId={itemId} completable={itemCompletable} correctable={correctable.length > 0} beforeStart={() => box.flush()} ask={ask} />
      <AiFilledFields
        labelPart={labelPart}
        approved={approved}
        fields={Array.isArray(item.aiFilled) ? (item.aiFilled as string[]) : []}
        disabled={!ready}
        // What she typed is saved first, so the form that starts again from what is saved loses none of it.
        onDecide={(fields, decision) =>
          void box.flush().then((saved) => {
            if (saved) onDecideFields(fields, decision);
          })
        }
      />
      <BehaviorWarnings lines={warnings} />
      {box.status === "failed" ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm font-medium text-danger">
          {t("caseMap.actionFailed")}
          <Button size="sm" onClick={() => void box.retry()}>
            {t("sources.tryAgain")}
          </Button>
        </p>
      ) : null}
      <fieldset disabled={!ready} className="contents" onBlur={() => void box.flush()}>
        <MapFields fields={fields} labelPart={labelPart} value={value} saved={item} onChange={(next) => box.setValue(JSON.stringify(next))} context={context} actions={fieldActions} />
      </fieldset>
    </section>
  );
}

/**
 * The fields the AI filled in an item she started, because she left them empty (item 157, PR C; the Plan's panel, for the map):
 * each a proposal she keeps or removes, one by one or all at once. Editing one in the form below makes it hers.
 */
function AiFilledFields({
  labelPart,
  approved,
  fields,
  disabled,
  onDecide,
}: {
  labelPart: MapPartId | "groups";
  approved: boolean;
  fields: string[];
  disabled: boolean;
  onDecide: (fields: string[], decision: "accepted" | "rejected") => void;
}) {
  const { t } = useTranslation();
  if (fields.length === 0) return null;
  return (
    <section data-testid="map-ai-filled" className="flex flex-col gap-1.5 rounded-md border border-accent bg-mark px-2.5 py-2 text-sm">
      <p className="flex items-center gap-1.5">
        <Icon name="sparkle" />
        {t("caseMap.aiFilled")}
      </p>
      {approved ? <p className="text-xs text-fg-muted">{t("caseMap.aiFilledApproved")}</p> : null}
      <ul className="flex flex-col gap-1">
        {fields.map((field) => {
          const label = fieldLabel(t, labelPart, field);
          return (
            <li key={field} data-field={field} className="flex flex-wrap items-center gap-1.5">
              <span className="min-w-0 flex-1 font-semibold">{label}</span>
              <Button size="sm" aria-label={t("planStep.aiFilledKeepField", { field: label })} disabled={disabled} onClick={() => onDecide([field], "accepted")}>
                <Icon name="check" />
                {t("planStep.aiFilledKeep")}
              </Button>
              {approved ? null : (
                <Button size="sm" aria-label={t("planStep.aiFilledRemoveField", { field: label })} disabled={disabled} onClick={() => onDecide([field], "rejected")}>
                  {t("planStep.aiFilledRemove")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {fields.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={disabled} onClick={() => onDecide(fields, "accepted")}>
            <Icon name="check" />
            {t("planStep.aiFilledKeepAll")}
          </Button>
          {approved ? null : (
            <Button size="sm" disabled={disabled} onClick={() => onDecide(fields, "rejected")}>
              {t("planStep.aiFilledRemoveAll")}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}

/**
 * An item of the AI's answer that passed its checks and is not saved yet (case map speed,
 * 2026-11-23): its fields read-only, with their chips, marked "checked, not saved yet". It
 * becomes an item she can correct when its request saves. On an update, an item the AI
 * wrote again is marked as the saved item's new version (review round 1 of case map speed, S4).
 */
function PreviewItem({ part, preview, context }: { part: MapPartId; preview: MapPreview; context: MapFormContext }) {
  const { t } = useTranslation();
  const fields = fieldsOf(part, "items");
  const value = itemInput(fields, preview.item) as Record<string, unknown>;
  return (
    <section aria-label={itemTitle(part, preview.item) ?? t("caseMap.untitled")} data-testid="map-preview" className="@container flex flex-col gap-4 rounded-lg border border-dashed border-accent p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 lang="en" className="text-md font-semibold break-words">
          {itemTitle(part, preview.item) ?? t("caseMap.untitled")}
        </h2>
        <StatusBadge tone="accent">{preview.replaces ? t("caseMap.previewReplaces") : t("caseMap.preview")}</StatusBadge>
      </div>
      <p className="max-w-measure text-sm text-fg-muted">{preview.replaces ? t("caseMap.previewReplacesNote") : t("caseMap.previewNote")}</p>
      {part === "report" ? <ReportText item={preview.item} /> : null}
      <fieldset disabled className="contents">
        <MapFields fields={fields} labelPart={part} value={value} saved={preview.item} onChange={() => undefined} context={context} />
      </fieldset>
    </section>
  );
}

/** A report item is the AI's: its kind and text are read here; she marks its status. */
function ReportText({ item }: { item: Record<string, unknown> }) {
  const { t } = useTranslation();
  const kind = typeof item.kind === "string" ? item.kind : "";
  return (
    <div className="flex flex-col gap-1">
      <Eyebrow as="p" className="text-fg-muted">
        {t(`caseMap.reportKinds.${kind}` as "caseMap.title", { defaultValue: kind })}
      </Eyebrow>
      <p lang="en" className="max-w-measure text-md">
        {typeof item.text === "string" ? item.text : ""}
      </p>
    </div>
  );
}

/** The rail: what approving means, what is still to check in this part, and its versions, newest first, to show another one. */
function PartRail({
  view,
  part,
  warnings,
  onShow,
  onSelect,
}: {
  view: MapPartView;
  part: MapPartId;
  warnings: ReadonlyMap<string, WarningLine[]>;
  onShow: (version: number) => void;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const when = (iso: string) => new Intl.DateTimeFormat(language, { dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
  const toCheck = [...view.items.map((item) => ({ item: item as unknown as Record<string, unknown> & { id: string }, list: part })), ...view.groups.map((group) => ({ item: group as unknown as Record<string, unknown> & { id: string }, list: "groups" as const }))].flatMap(({ item, list }) =>
    [
      ...checksOf(item).map((text, index) => ({ key: `${item.id}-${index}`, id: item.id, title: itemTitle(list, item) ?? t("caseMap.untitled"), parts: [{ text, lang: "en" as const }] as WarningPart[] })),
      // What the AI wrote because the documents lack it (item 157), after its [CHECK]s.
      ...reviewNotesOf(item).map((text, index) => ({ key: `${item.id}-review-${index}`, id: item.id, title: itemTitle(list, item) ?? t("caseMap.untitled"), parts: [{ text: `${t("reviewMark.label")}: `, lang: undefined }, { text, lang: "en" as const }] as WarningPart[] })),
      // The checks before QA of a behavior (T3), after its [CHECK]s.
      ...(list === "groups" ? [] : (warnings.get(item.id) ?? [])).map((line) => ({ key: `${item.id}-${line.key}`, id: item.id, title: itemTitle(list, item) ?? t("caseMap.untitled"), parts: line.stale ? [...line.parts, { text: t("caseMap.qa.stale"), lang: undefined }] : line.parts })),
    ],
  );
  // Her 8 to 14 behaviors (p6q11), on the behaviors' part only.
  const countLine = part === "behaviors" ? behaviorCountLine(t, view.items.length) : null;
  return (
    <>
      <section className="flex flex-col gap-2">
        <Eyebrow className="text-fg-muted">{t("caseMap.aboutHeading")}</Eyebrow>
        <p className="text-sm">{t("caseMap.approvalNote")}</p>
        <p className="text-sm text-fg-muted">{t("caseMap.chipsNote")}</p>
      </section>
      <section className="flex flex-col gap-2">
        <Eyebrow className="text-fg-muted">{t("caseMap.toCheckHeading", { count: toCheck.length + (countLine ? 1 : 0) })}</Eyebrow>
        {countLine ? (
          <p data-testid="map-behavior-count" className="text-sm text-warning">
            {countLine}
          </p>
        ) : null}
        {toCheck.length === 0 && !countLine ? (
          <p className="text-sm text-fg-muted">{t("caseMap.toCheckEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {toCheck.map((entry) => (
              <li key={entry.key} className="text-sm">
                <button type="button" onClick={() => onSelect(entry.id)} className="text-left underline-offset-2 hover:underline">
                  <span lang="en" className="font-semibold">
                    {entry.title}
                  </span>
                  : <LineParts parts={entry.parts} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <Eyebrow className="text-fg-muted">{t("caseMap.history")}</Eyebrow>
        {view.versions.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("caseMap.historyEmpty")}</p>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {[...view.versions].reverse().map((version) => (
              <li key={version.number} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  <span className="font-mono">v{version.number}</span> · {t(`caseMap.versionKind.${version.kind}`)}
                  <span className="block font-mono text-xs text-fg-muted">{when(version.updatedAt ?? version.createdAt)}</span>
                  {version.deidentified !== null ? <span className="block text-xs text-fg-muted">{version.deidentified ? t("sendReview.sentFlag") : t("sendReview.sentBare")}</span> : null}
                </span>
                <span className="flex items-center gap-1.5">
                  {view.approvedVersion === version.number ? <StatusBadge tone="success">{t("caseMap.status.approved")}</StatusBadge> : null}
                  {view.currentVersion === version.number ? (
                    <StatusBadge>{t("caseMap.versionShown")}</StatusBadge>
                  ) : (
                    <Button size="sm" onClick={() => onShow(version.number)}>
                      {t("caseMap.show", { number: version.number })}
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
