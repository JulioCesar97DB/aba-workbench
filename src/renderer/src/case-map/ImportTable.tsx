import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { SourceSummary } from "../../../shared/sources.ts";
import { looksLikeHeader, readPaste, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, rowIsShort, tableWidth, wasCut, type Grid, type PasteReading } from "../../../shared/table-import.ts";
import { Button } from "../components/Button.tsx";
import { Dialog, DialogClose } from "../components/Dialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { cn } from "../components/cn.ts";
import { sourceName } from "../source-labels.tsx";
import { buildItem, guessColumns, IGNORE, IMPORT_FIELDS, roomIn, rowHasContent, vocabularyOf, type ColumnChoice, type ImportPart } from "./table-fields.ts";

/*
 * "Paste or import your table" (item 153, PR 1): her own table of behaviors, skills or caregivers becomes items of the part,
 * with no AI and no wait. She pastes what she copied (Word, Excel, Google Docs, a PDF viewer, ABA Matrix in a browser) or
 * picks a table the app already read in one of her documents; the preview shows the rows found, each column's field (she can
 * change it or leave the column out) and a tick per row. "Add N" sends each row as an item she typed (addMapItem): hers,
 * editable and removable, and de-identified like anything she types before any request.
 */

type Origin = { kind: "paste"; html: string | null; text: string } | { kind: "document"; name: string; rows: Grid };

interface DocumentTable {
  sourceId: string;
  name: string;
  number: number;
  rows: Grid;
}

type DocumentTables = { status: "loading" } | { status: "failed" } | { status: "ready"; tables: DocumentTable[] };

/** The documents with text the app read: Word documents and PDFs, not removed. */
function readDocuments(sources: readonly SourceSummary[]): SourceSummary[] {
  return sources.filter((source) => source.removedAt === null && ((source.kind === "pdf" && source.text.state === "text") || (source.kind === "docx" && source.text.state === "text")));
}

export function ImportTableDialog({
  caseId,
  part,
  open,
  onOpenChange,
  existing,
  sources,
  onImport,
}: {
  caseId: string;
  part: ImportPart;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many items the part holds now (its limit counts them). */
  existing: number;
  sources: readonly SourceSummary[];
  /** Adds the items one after another, as she would by hand; resolves how many were added. */
  onImport: (inputs: Array<Record<string, unknown>>, onProgress: (done: number) => void) => Promise<number>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      variant="wide"
      keepOnOutsidePress
      title={
        <span className="flex items-center gap-2">
          <Icon name="table" size={18} className="text-accent" />
          {t("caseMap.import.title")}
        </span>
      }
      popupClassName="w-[min(64rem,calc(100vw-2rem))]"
    >
      {open ? <ImportBody caseId={caseId} part={part} existing={existing} sources={sources} onImport={onImport} onDone={() => onOpenChange(false)} /> : null}
    </Dialog>
  );
}

function ImportBody({
  caseId,
  part,
  existing,
  sources,
  onImport,
  onDone,
}: {
  caseId: string;
  part: ImportPart;
  existing: number;
  sources: readonly SourceSummary[];
  onImport: (inputs: Array<Record<string, unknown>>, onProgress: (done: number) => void) => Promise<number>;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [text, setText] = useState("");
  const [noTable, setNoTable] = useState(false);
  const documents = useMemo(() => readDocuments(sources), [sources]);
  const [docTables, setDocTables] = useState<DocumentTables>(() => (documents.length > 0 ? { status: "loading" } : { status: "ready", tables: [] }));
  const vocabulary = useMemo(() => vocabularyOf(part), [part]);

  useEffect(() => {
    if (documents.length === 0) return;
    let current = true;
    void Promise.all(
      documents.map((source) =>
        window.aba
          .readDocumentTables(caseId, source.id)
          .then((result) => (result.outcome === "read" ? result.tables.map((rows, index) => ({ sourceId: source.id, name: sourceName(t, source), number: index + 1, rows })) : []))
          .catch(() => null),
      ),
    ).then((lists) => {
      if (!current) return;
      if (lists.every((list) => list === null)) setDocTables({ status: "failed" });
      else setDocTables({ status: "ready", tables: lists.flatMap((list) => list ?? []) });
    });
    return () => {
      current = false;
    };
  }, [caseId, documents, t]);

  /** What she pasted, read; she stays on the paste box when it holds no table. */
  function take(html: string | null, plain: string) {
    const reading = readPaste({ html, text: plain }, vocabulary);
    if (reading.tables.length === 0) {
      setNoTable(true);
      return;
    }
    setNoTable(false);
    setOrigin({ kind: "paste", html, text: plain });
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const html = event.clipboardData.getData("text/html") || null;
    const plain = event.clipboardData.getData("text/plain");
    if (!html && plain === "") return;
    event.preventDefault();
    setText(plain);
    take(html, plain);
  }

  if (origin) {
    return <Preview key={origin.kind === "paste" ? origin.text.length + ":" + (origin.html?.length ?? 0) : origin.name} part={part} origin={origin} existing={existing} onBack={() => setOrigin(null)} onImport={onImport} onDone={onDone} />;
  }

  const pasteId = "import-paste";
  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-measure text-sm text-fg-muted">{t("caseMap.import.intro")}</p>
      <div className="flex flex-col gap-2">
        <label htmlFor={pasteId} className="flex items-center gap-2 text-sm font-semibold">
          <Icon name="paste" size={16} className="text-accent" />
          {t("caseMap.import.pasteLabel")}
        </label>
        <textarea
          id={pasteId}
          data-testid="import-paste"
          value={text}
          onPaste={onPaste}
          onChange={(event) => {
            setText(event.target.value);
            setNoTable(false);
          }}
          placeholder={t("caseMap.import.pastePlaceholder")}
          className="min-h-36 w-full resize-y rounded-lg border-2 border-dashed border-border-control bg-surface-muted px-4 py-3 font-mono text-sm text-fg placeholder:font-sans placeholder:text-md placeholder:text-fg-muted focus:border-accent focus:bg-surface"
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={text.trim() === ""} onClick={() => take(null, text)}>
            {t("caseMap.import.read")}
          </Button>
          <span className="flex items-center gap-1.5 text-xs text-fg-muted">
            <Icon name="lock" size={12} />
            {t("caseMap.import.local")}
          </span>
        </div>
        {noTable ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {t("caseMap.import.noTable")}
          </p>
        ) : null}
      </div>
      {documents.length > 0 ? (
        <section className="flex flex-col gap-2 border-t border-border pt-4" aria-label={t("caseMap.import.fromDocuments")}>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Icon name="document" size={16} className="text-fg-muted" />
            {t("caseMap.import.fromDocuments")}
          </h3>
          {docTables.status === "loading" ? (
            <p className="text-sm text-fg-muted">{t("caseMap.import.documentsLoading")}</p>
          ) : docTables.status === "failed" ? (
            <p className="text-sm text-danger">{t("caseMap.import.documentsFailed")}</p>
          ) : docTables.tables.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("caseMap.import.documentsNone")}</p>
          ) : (
            <ul className="grid gap-2 @2xl:grid-cols-2">
              {docTables.tables.map((table) => (
                <li key={table.sourceId + ":" + table.number}>
                  <button
                    type="button"
                    onClick={() => setOrigin({ kind: "document", name: table.name, rows: table.rows })}
                    className="flex w-full items-start gap-3 rounded-md border border-border-control bg-surface px-3 py-2.5 text-left hover:border-accent hover:bg-surface-muted"
                  >
                    <Icon name="table" size={18} className="mt-0.5 text-fg-muted" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-sm font-semibold">{table.name}</span>
                      <span className="text-xs text-fg-muted">{t("caseMap.import.documentTable", { number: table.number, count: Math.max(0, table.rows.length - 1) })}</span>
                      <span lang="en" className="truncate font-mono text-xs text-fg-muted">
                        {table.rows[0].join(" · ")}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      <div className="flex justify-end">
        <DialogClose render={<Button />}>{t("caseMap.cancel")}</DialogClose>
      </div>
    </div>
  );
}

function Preview({
  part,
  origin,
  existing,
  onBack,
  onImport,
  onDone,
}: {
  part: ImportPart;
  origin: Origin;
  existing: number;
  onBack: () => void;
  onImport: (inputs: Array<Record<string, unknown>>, onProgress: (done: number) => void) => Promise<number>;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const vocabulary = useMemo(() => vocabularyOf(part), [part]);
  const [columnCount, setColumnCount] = useState<number | undefined>(undefined);
  const reading: PasteReading = useMemo(() => {
    if (origin.kind === "document") return { shape: "pipes", tables: [{ rows: origin.rows, header: origin.rows.length > 0 && looksLikeHeader(origin.rows[0], vocabulary) }] };
    return readPaste({ html: origin.html, text: origin.text }, vocabulary, columnCount);
  }, [origin, vocabulary, columnCount]);
  const [tableIndex, setTableIndex] = useState(() => {
    // Several tables: the one with the most known column names first, then the longest.
    let best = 0;
    reading.tables.forEach((table, index) => {
      const score = (entry: typeof table) => (entry.header ? 1000 : 0) + entry.rows.length;
      if (score(table) > score(reading.tables[best])) best = index;
    });
    return best;
  });
  const table = reading.tables[Math.min(tableIndex, reading.tables.length - 1)] ?? { rows: [], header: false };
  const [header, setHeader] = useState(table.header);
  const [columns, setColumns] = useState<ColumnChoice[]>(() => guessColumns(part, table.rows, table.header));
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number; failed: boolean } | null>(null);
  const [added, setAdded] = useState<ReadonlySet<number>>(new Set());
  const checkAllRef = useRef<HTMLInputElement | null>(null);
  const columnsId = useId();

  // Another table, another header choice or another column count: the columns are guessed again.
  const shapeKey = tableIndex + ":" + header + ":" + reading.tables.map((entry) => entry.rows.length + "x" + (entry.rows[0]?.length ?? 0)).join(",");
  const [lastShape, setLastShape] = useState(shapeKey);
  if (shapeKey !== lastShape) {
    setLastShape(shapeKey);
    setColumns(guessColumns(part, table.rows, header));
    setUnticked(new Set());
  }

  const headerRow = header ? (table.rows[0] ?? null) : null;
  const body = header ? table.rows.slice(1) : table.rows;
  const width = tableWidth(table.rows);
  const room = roomIn(part, existing);
  const built = body.map((row) => buildItem(part, row, columns, headerRow));
  const candidates = body.map((row, index) => !added.has(index) && rowHasContent(row, columns, headerRow));
  const chosen: number[] = [];
  body.forEach((_, index) => {
    if (candidates[index] && !unticked.has(index) && chosen.length < room) chosen.push(index);
  });
  const overRoom = body.filter((_, index) => candidates[index] && !unticked.has(index)).length - chosen.length;
  const mapped = columns.some((choice) => choice !== IGNORE);
  const found = candidates.filter(Boolean).length;
  const allTicked = candidates.every((candidate, index) => !candidate || !unticked.has(index));
  const someTicked = candidates.some((candidate, index) => candidate && !unticked.has(index));
  useEffect(() => {
    if (checkAllRef.current) checkAllRef.current.indeterminate = someTicked && !allTicked;
  }, [someTicked, allTicked]);

  async function add() {
    const rows = chosen;
    const inputs = rows.map((index) => built[index].input);
    setProgress({ done: 0, total: inputs.length, failed: false });
    const done = await onImport(inputs, (count) => setProgress({ done: count, total: inputs.length, failed: false }));
    if (done === inputs.length) {
      onDone();
      return;
    }
    setAdded((previous) => new Set([...previous, ...rows.slice(0, done)]));
    setProgress({ done, total: inputs.length, failed: true });
  }

  const fields = IMPORT_FIELDS[part];
  const fieldLabel = (id: string) => t(("caseMap.import.fields." + part + "." + id) as "caseMap.import.open");
  const adding = progress !== null && !progress.failed;
  const shapeText = origin.kind === "document" ? t("caseMap.import.shape.document", { name: origin.name }) : t(`caseMap.import.shape.${reading.shape}`);

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p data-testid="import-found" className="flex items-center gap-2 text-lg font-semibold" aria-live="polite">
          <span className="flex size-7 items-center justify-center rounded-full bg-success-subtle text-success">
            <Icon name="check" size={16} />
          </span>
          {t(`caseMap.import.found.${part}`, { count: found })}
        </p>
        <span className="text-sm text-fg-muted">{shapeText}</span>
        <span className="flex-1" />
        <Button size="sm" onClick={onBack} disabled={adding}>
          <Icon name="paste" />
          {t("caseMap.import.back")}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-md bg-surface-muted px-3.5 py-2.5 text-sm">
        {reading.tables.length > 1 ? (
          <label className="flex items-center gap-2">
            <span className="font-medium">{t("caseMap.import.tableChoice")}</span>
            <select value={tableIndex} onChange={(event) => setTableIndex(Number(event.target.value))} className="min-h-control-sm rounded-md border border-border-control bg-surface px-2">
              {reading.tables.map((entry, index) => (
                <option key={index} value={index}>
                  {t("caseMap.import.tableOption", { number: index + 1, count: entry.rows.length })}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={header} onChange={(event) => setHeader(event.target.checked)} className="size-4 accent-accent" />
          {t("caseMap.import.headerRow")}
        </label>
        {reading.shape === "lines" && reading.columns ? (
          <div className="flex items-center gap-2" role="group" aria-labelledby={columnsId}>
            <span id={columnsId} className="font-medium">
              {t("caseMap.import.columnsLabel")}
            </span>
            <Button size="sm" aria-label={t("caseMap.import.fewerColumns")} disabled={reading.columns.count <= 1} onClick={() => setColumnCount(reading.columns!.count - 1)}>
              −
            </Button>
            <span className="min-w-6 text-center font-mono" aria-live="polite">
              {reading.columns.count}
            </span>
            <Button size="sm" aria-label={t("caseMap.import.moreColumns")} disabled={reading.columns.count >= 12} onClick={() => setColumnCount(reading.columns!.count + 1)}>
              +
            </Button>
            <span className="text-xs text-fg-muted">{t("caseMap.import.columnsHint")}</span>
          </div>
        ) : null}
      </div>

      <div className="max-h-[min(28rem,55dvh)] overflow-auto rounded-md border border-border">
        <table className="w-full border-collapse text-sm" data-testid="import-preview">
          <thead className="sticky top-0 z-[1] bg-surface">
            <tr className="border-b border-border">
              <th scope="col" className="w-10 px-2.5 py-2 text-left">
                <input
                  ref={checkAllRef}
                  type="checkbox"
                  aria-label={t("caseMap.import.allRows")}
                  checked={allTicked && someTicked}
                  onChange={(event) => setUnticked(event.target.checked ? new Set() : new Set(body.map((_, index) => index)))}
                  className="size-4 accent-accent"
                />
              </th>
              {Array.from({ length: width }, (_, column) => (
                <th key={column} scope="col" className="min-w-40 px-2.5 py-2 text-left align-bottom font-normal">
                  <label className="flex flex-col gap-1">
                    {headerRow ? (
                      <span lang="en" className="truncate text-2xs font-semibold tracking-eyebrow text-fg-muted uppercase">
                        {headerRow[column] || t("caseMap.import.columnNumber", { number: column + 1 })}
                      </span>
                    ) : (
                      <span className="text-2xs font-semibold tracking-eyebrow text-fg-muted uppercase">{t("caseMap.import.columnNumber", { number: column + 1 })}</span>
                    )}
                    <span className="sr-only">{t("caseMap.import.columnField", { number: column + 1 })}</span>
                    <select
                      data-testid={"import-column-" + (column + 1)}
                      value={columns[column] ?? IGNORE}
                      onChange={(event) => setColumns((previous) => previous.map((choice, at) => (at === column ? event.target.value : choice)))}
                      className={cn(
                        "min-h-control-sm w-full rounded-md border px-2 text-sm",
                        (columns[column] ?? IGNORE) === IGNORE ? "border-border bg-surface-muted text-fg-muted" : "border-accent bg-surface font-semibold text-fg",
                      )}
                    >
                      <option value={IGNORE}>{t("caseMap.import.ignore")}</option>
                      {fields.map((field) => (
                        <option key={field.id} value={field.id}>
                          {fieldLabel(field.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, index) => {
              const isCandidate = candidates[index];
              const ticked = isCandidate && !unticked.has(index);
              const problems = built[index].problems;
              return (
                <tr key={index} className={cn("border-b border-border align-top last:border-b-0", !ticked && "bg-surface-muted text-fg-muted", added.has(index) && "opacity-60")}>
                  <td className="px-2.5 py-2">
                    <input
                      type="checkbox"
                      aria-label={t("caseMap.import.rowLabel", { number: index + 1 })}
                      checked={ticked}
                      disabled={!isCandidate}
                      onChange={(event) =>
                        setUnticked((previous) => {
                          const next = new Set(previous);
                          if (event.target.checked) next.delete(index);
                          else next.add(index);
                          return next;
                        })
                      }
                      className="size-4 accent-accent"
                    />
                  </td>
                  {Array.from({ length: width }, (_, column) => {
                    const problem = problems.find((entry) => entry.column === column);
                    const ignored = (columns[column] ?? IGNORE) === IGNORE;
                    return (
                      <td key={column} className={cn("px-2.5 py-2", ignored && "text-fg-muted opacity-60")}>
                        <span lang="en" className="line-clamp-4 break-words whitespace-pre-line">
                          {row[column]}
                        </span>
                        {column === 0 && rowIsShort(row, table.rows) ? (
                          <span data-testid="import-short-row" className="mt-1 flex w-fit items-center gap-1 rounded-sm bg-warning-subtle px-1.5 py-0.5 text-xs text-warning">
                            <Icon name="alert" size={12} />
                            {t("caseMap.import.shortRow")}
                          </span>
                        ) : null}
                        {problem && !ignored ? (
                          <span className="mt-1 inline-flex items-center gap-1 rounded-sm bg-warning-subtle px-1.5 py-0.5 text-xs text-warning">
                            <Icon name="alert" size={12} />
                            {problem.kind === "cut" ? t("caseMap.import.cut") : problem.kind === "function-text" ? t("caseMap.import.functionText") : t("caseMap.import.unknownChoice")}
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-1 text-sm">
        <p className="flex items-center gap-1.5 text-fg-muted">
          <Icon name="pencil" size={14} />
          {t("caseMap.import.hers")}
        </p>
        {!mapped ? <p className="font-medium text-warning">{t("caseMap.import.noField")}</p> : null}
        {wasCut(table.rows) ? <p className="font-medium text-warning">{t("caseMap.import.notWhole", { rows: MAX_TABLE_ROWS, columns: MAX_TABLE_COLUMNS })}</p> : null}
        {overRoom > 0 ? <p className="font-medium text-warning">{t("caseMap.import.room", { count: room, left: overRoom })}</p> : null}
        {progress?.failed ? (
          <p role="alert" className="font-medium text-danger">
            {t("caseMap.import.failed", { done: progress.done, total: progress.total })}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {adding ? (
          <span className="me-auto text-sm text-fg-muted" aria-live="polite">
            {t("caseMap.import.adding", { done: progress.done, total: progress.total })}
          </span>
        ) : null}
        <DialogClose render={<Button disabled={adding} />}>{t("caseMap.cancel")}</DialogClose>
        <Button variant="primary" data-testid="import-add" disabled={adding || !mapped || chosen.length === 0} onClick={() => void add()}>
          <Icon name="plus" />
          {t(`caseMap.import.add.${part}`, { count: chosen.length })}
        </Button>
      </div>
    </div>
  );
}
