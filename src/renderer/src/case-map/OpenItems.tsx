import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MapSaveResult } from "../../../shared/api.ts";
import { TEMPLATE_SECTIONS, type MapPartId, type MapPartView } from "../../../shared/case-map.ts";
import { answerTarget, CLIENT_SHEET_PART, groupOpenItems, isNameLike, offeredName, OPEN_ITEM_LIMITS, type AnswerKind, type OpenItemDisplay, type OpenItemGroup } from "../../../shared/open-items.ts";
import { Button } from "../components/Button.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { StatusBadge } from "../components/StatusBadge.tsx";
import { cn } from "../components/cn.ts";

/*
 * The case map's open items as questions you answer (item 155): grouped by what you can do
 * about each ("Answer now", "A document is missing", "Check outside the app"), the most
 * important first, with how many are left. Each shows its short question; the details open on
 * demand. You answer with a button when the item has clear choices, or in one line, or mark it
 * as not applying or to check later. An answer is yours: it closes the item, and the main
 * process writes it into the value the item is about (window.aba.answerOpenItem).
 */

const GROUP_ICONS: Record<OpenItemGroup, IconName> = { "answer-now": "question", "missing-document": "document", "check-outside": "external" };

export function OpenItemsBoard({
  caseId,
  view,
  editingFor,
  onSaved,
  onEdit,
  onAdd,
  disabled,
}: {
  caseId: string;
  view: MapPartView;
  /** Her editing pass of each part (the open items', and the part an answer writes). */
  editingFor: () => Partial<Record<MapPartId, number | null>>;
  /** The answer saved (the whole map, as every change answers): false when it was not. */
  onSaved: (result: MapSaveResult | null) => boolean;
  /** Opens the item's full form (to correct it by hand, or remove it). */
  onEdit: (itemId: string) => void;
  onAdd: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const board = groupOpenItems(view.items);
  const answered = board.total - board.left;

  async function answer(itemId: string, value: { kind: AnswerKind; value: string } | null): Promise<boolean> {
    setBusy(itemId);
    setFailed(null);
    const result = await window.aba.answerOpenItem(caseId, itemId, value, editingFor()).catch(() => null);
    setBusy(null);
    const ok = onSaved(result);
    if (!ok) setFailed(itemId);
    return ok;
  }

  return (
    <div className="flex flex-col gap-5" data-testid="open-items">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-surface-muted p-4">
        <div className="flex min-w-60 flex-1 flex-col gap-2">
          <p className="text-lg font-semibold" data-testid="open-items-left">
            {board.left === 0 ? t("caseMap.open.noneLeft") : t("caseMap.open.left", { count: board.left })}
          </p>
          {board.total > 0 ? (
            <>
              <div
                role="progressbar"
                aria-label={t("caseMap.open.progressLabel")}
                aria-valuemin={0}
                aria-valuemax={board.total}
                aria-valuenow={answered}
                className="h-2 w-full max-w-96 overflow-hidden rounded-full bg-neutral-subtle"
              >
                <div className="h-full rounded-full bg-dot-done transition-[width]" style={{ width: `${Math.round((answered / board.total) * 100)}%` }} />
              </div>
              <p className="text-sm text-fg-muted">{t("caseMap.open.progress", { done: answered, total: board.total })}</p>
            </>
          ) : null}
        </div>
        <Button size="sm" disabled={disabled} onClick={onAdd}>
          <Icon name="plus" />
          {t("caseMap.open.add")}
        </Button>
      </div>

      {board.left === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-success-subtle bg-success-subtle/40 p-5" data-testid="open-items-empty">
          <span className="flex size-10 items-center justify-center rounded-full bg-success-subtle text-success">
            <Icon name="check" size={22} />
          </span>
          <p className="text-md font-semibold">{board.total === 0 ? t("caseMap.open.emptyTitle") : t("caseMap.open.allDoneTitle")}</p>
          <p className="max-w-measure text-sm text-fg-muted">{board.total === 0 ? t("caseMap.open.emptyBody") : t("caseMap.open.allDoneBody")}</p>
        </div>
      ) : null}

      {board.groups.map(({ group, items }) => (
        <section key={group} aria-labelledby={`open-group-${group}`} className="flex flex-col gap-2.5" data-testid={`open-group-${group}`}>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-full bg-accent-subtle text-fg-on-accent-subtle">
              <Icon name={GROUP_ICONS[group]} size={18} />
            </span>
            <h2 id={`open-group-${group}`} className="text-md font-semibold">
              {t(`caseMap.open.groups.${group}`)}
            </h2>
            <span className="rounded-full bg-neutral-subtle px-2 py-0.5 font-mono text-xs text-neutral">{items.length}</span>
            <span className="hidden text-sm text-fg-muted @3xl:inline">{t(`caseMap.open.groupHints.${group}`)}</span>
          </div>
          <ul className="flex flex-col gap-2.5">
            {items.map((item) => (
              <li key={item.id}>
                <QuestionCard item={item} busy={busy === item.id} disabled={disabled} failed={failed === item.id} onAnswer={(value) => answer(item.id, value)} onEdit={() => onEdit(item.id)} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {board.done.length > 0 ? (
        <details className="group rounded-lg border border-border" data-testid="open-items-done">
          <summary className="flex min-h-control cursor-pointer items-center gap-2 px-4 text-md font-semibold">
            <Icon name="chevron" className="transition-transform group-open:rotate-180" />
            <span className="text-success">
              <Icon name="check" />
            </span>
            {t("caseMap.open.doneHeading", { count: board.done.length })}
          </summary>
          <ul className="flex flex-col divide-y divide-border border-t border-border">
            {board.done.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span lang="en" className="text-sm break-words">
                    {item.question}
                  </span>
                  <span className="text-sm font-medium">
                    {item.answer?.kind === "not-applicable" ? (
                      <StatusBadge>{t("caseMap.open.notApplicable")}</StatusBadge>
                    ) : item.answer ? (
                      <>
                        {t("caseMap.open.yourAnswer")} <span className="text-fg">{item.answer.value}</span>
                      </>
                    ) : (
                      <StatusBadge tone="success">{t("caseMap.words.statuses.resolved")}</StatusBadge>
                    )}
                  </span>
                  {item.answer?.note ? (
                    <span className="flex items-center gap-1.5 text-sm text-warning" data-testid="open-item-note">
                      <Icon name="arrow" />
                      {t(`caseMap.open.notes.${item.answer.note}`)}
                    </span>
                  ) : null}
                </div>
                <Button size="sm" disabled={disabled || busy === item.id} onClick={() => void answer(item.id, null)}>
                  {t("caseMap.open.reopen")}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function QuestionCard({
  item,
  busy,
  disabled,
  failed,
  onAnswer,
  onEdit,
}: {
  item: OpenItemDisplay;
  busy: boolean;
  disabled: boolean;
  failed: boolean;
  onAnswer: (value: { kind: AnswerKind; value: string }) => Promise<boolean>;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  // The one-line box: open at once when the item has no choices, after "Other" when it has.
  const [typing, setTyping] = useState(item.choices.length === 0);
  const [text, setText] = useState("");
  // An answer about the client's name waits for a one-line confirmation: it changes the client details (M1).
  const [pending, setPending] = useState<{ kind: AnswerKind; value: string } | null>(null);
  const off = disabled || busy;
  const isName = item.target?.part === CLIENT_SHEET_PART;
  // A typed answer is as long as the value it is about can be (M2); the client's name is a name, but any answer may be kept on the item.
  const maxLength = item.target && !isName ? (answerTarget(item.target.part, item.target.field)?.max ?? OPEN_ITEM_LIMITS.answer) : OPEN_ITEM_LIMITS.answer;
  const send = (value: { kind: AnswerKind; value: string }) => {
    if (isName && !pending) {
      setPending(value);
      return;
    }
    setPending(null);
    void onAnswer(value).then((ok) => {
      if (ok && value.kind === "typed") setText("");
    });
  };
  const submit = () => {
    const value = text.trim();
    if (value !== "") send({ kind: "typed", value });
  };
  const section = item.homeSection !== null ? TEMPLATE_SECTIONS[item.homeSection - 1] : undefined;
  return (
    <article
      aria-label={item.question}
      data-testid="open-item"
      className={cn("flex flex-col gap-3 rounded-lg border bg-surface p-4", item.weight === "blocks" ? "border-accent" : "border-border", item.later && "bg-surface-muted")}
    >
      <div className="flex flex-wrap items-start gap-2">
        <p lang="en" className="min-w-0 flex-1 text-md font-semibold break-words">
          {item.question}
        </p>
        <span className="flex flex-wrap items-center gap-1.5">
          {item.later ? (
            <StatusBadge>
              <Icon name="clock" className="me-1" />
              {t("caseMap.open.laterBadge")}
            </StatusBadge>
          ) : null}
          {!item.weightGiven ? null : item.weight === "blocks" ? (
            <StatusBadge tone="warning">{t("caseMap.open.weights.blocks")}</StatusBadge>
          ) : item.weight === "changes" ? (
            <StatusBadge tone="accent">{t("caseMap.open.weights.changes")}</StatusBadge>
          ) : null}
          {section ? (
            <StatusBadge>
              <span lang="en">{section}</span>
            </StatusBadge>
          ) : null}
        </span>
      </div>
      {item.details ? (
        <details className="group text-sm">
          <summary className="flex w-fit cursor-pointer items-center gap-1 text-fg-muted hover:text-fg">
            <Icon name="chevron" className="transition-transform group-open:rotate-180" />
            {t("caseMap.open.details")}
          </summary>
          <p lang="en" className="mt-1.5 max-w-measure whitespace-pre-line text-fg">
            {item.details}
          </p>
        </details>
      ) : null}
      {item.target ? <TargetLine target={item.target} /> : null}
      {item.choices.length > 0 ? (
        <div role="group" aria-label={t("caseMap.open.choicesLabel")} className="flex flex-wrap gap-2">
          {item.choices.map((choice) => (
            <Button key={choice} size="sm" variant="ai" disabled={off || pending !== null} onClick={() => send({ kind: "choice", value: choice })}>
              <span lang="en">{choice}</span>
            </Button>
          ))}
          {!typing ? (
            <Button size="sm" disabled={off} onClick={() => setTyping(true)}>
              <Icon name="pencil" />
              {t("caseMap.open.other")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {typing ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label className="sr-only" htmlFor={`answer-${item.id}`}>
            {isName ? t("caseMap.open.typeName") : t("caseMap.open.answerLabel")}
          </label>
          <input
            id={`answer-${item.id}`}
            value={text}
            maxLength={maxLength}
            disabled={off || pending !== null}
            autoFocus={item.choices.length > 0}
            placeholder={isName ? t("caseMap.open.typeName") : t("caseMap.open.answerPlaceholder")}
            onChange={(event) => setText(event.target.value)}
            className="min-h-control-sm min-w-60 flex-1 rounded-md border border-border-control bg-surface px-3 text-base text-fg"
          />
          <Button size="sm" variant="primary" type="submit" disabled={off || pending !== null || text.trim() === ""}>
            <Icon name="check" />
            {t("caseMap.open.saveAnswer")}
          </Button>
        </form>
      ) : null}
      {pending ? (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-mark px-3 py-2" data-testid="open-item-confirm">
          <p className="min-w-0 flex-1 text-sm">
            {offeredName(pending.kind, pending.value, item.choices) !== null
              ? t("caseMap.open.confirmName", {
                  field: t(`caseMap.open.nameFields.${item.target!.field}` as "caseMap.title", { defaultValue: item.target!.field }),
                  name: offeredName(pending.kind, pending.value, item.choices),
                })
              : isNameLike(pending.value)
                ? t("caseMap.open.newNameConfirm")
                : t("caseMap.open.notNameConfirm")}
          </p>
          <Button size="sm" variant="primary" disabled={off} onClick={() => send(pending)}>
            <Icon name="check" />
            {t("caseMap.open.confirm")}
          </Button>
          <Button size="sm" disabled={off} onClick={() => setPending(null)}>
            {t("caseMap.cancel")}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-border pt-2.5">
        <QuietButton icon="close" disabled={off} onClick={() => void onAnswer({ kind: "not-applicable", value: "" })}>
          {t("caseMap.open.notApplicableAction")}
        </QuietButton>
        {!item.later ? (
          <QuietButton icon="clock" disabled={off} onClick={() => void onAnswer({ kind: "later", value: "" })}>
            {t("caseMap.open.later")}
          </QuietButton>
        ) : null}
        <span className="flex-1" />
        <QuietButton icon="pencil" disabled={disabled} onClick={onEdit}>
          {t("caseMap.open.edit")}
        </QuietButton>
      </div>
      {failed ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {t("caseMap.actionFailed")}
        </p>
      ) : null}
    </article>
  );
}

function QuietButton({ icon, disabled, onClick, children }: { icon: IconName; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-control-sm items-center gap-1.5 rounded-md px-2 text-sm text-fg-muted hover:bg-surface-muted hover:text-fg disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Icon name={icon} />
      {children}
    </button>
  );
}

/** What the answer writes: a value of the map, or the client's name in the client sheet. */
function TargetLine({ target }: { target: { part: string; field: string } }) {
  const { t } = useTranslation();
  const where =
    target.part === CLIENT_SHEET_PART
      ? t("caseMap.open.targetSheet", { field: t(`caseMap.open.nameFields.${target.field}` as "caseMap.title", { defaultValue: target.field }) })
      : t("caseMap.open.targetMap", {
          part: t(`caseMap.parts.${target.part}` as "caseMap.title", { defaultValue: target.part }),
          field: t(`caseMap.field.${target.part}.${target.field}` as "caseMap.title", { defaultValue: target.field }),
        });
  return (
    <p className="flex items-center gap-1.5 text-sm text-fg-muted">
      <Icon name="arrow" />
      {where}
    </p>
  );
}

