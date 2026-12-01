import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HideTarget, ListedValue, SendReviewAnswer, SendScreen } from "../../../shared/send-review.ts";
import { Button } from "../components/Button.tsx";
import { Dialog, DialogDescription } from "../components/Dialog.tsx";
import { Select } from "../components/Select.tsx";
import { TextField } from "../components/TextField.tsx";
import { setAsIs, useSendReviews, viewSent } from "../send-review.tsx";

/*
 * The screen before each send (T9, PR 5; item 62, decision 6; the approved mockup "Antes de enviar
 * a Claude", Flow-Privacy): what is hidden and what is sent in its place, grouped by person and
 * value with every written form folded under its value; the values listed for her review, each of
 * which she hides or lets go as it is before anything is sent; "¿Algo más que ocultar?"; the PDF
 * pages left out or flagged; each source exactly as sent. One screen for the whole app (AppShell),
 * shown whenever a request waits for her, and, read-only, from the case's line ("Revisar").
 */

/** The quiet line above every screen, in the place of the old trial notice: what is sent, and in a case, its last send. */
export function PrivacyBar({ caseId }: { caseId: string | null }) {
  const { t } = useTranslation();
  const { lastSent } = useSendReviews();
  const last = caseId ? lastSent[caseId] : undefined;
  return (
    // A landmark of its own, so moving by landmarks reaches it too.
    <aside aria-label={t("sendReview.barRegion")} data-testid="privacy-bar" data-region="privacy-bar" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border px-5 py-1 text-xs text-fg-muted">
      <p>
        {t("sendReview.bar")}
        {last ? <span data-testid="privacy-summary"> · {t("sendReview.hidden", { count: last.hiddenCount })} · </span> : null}
      </p>
      {last ? (
        <button type="button" aria-label={t("sendReview.reviewLabel")} onClick={() => viewSent(last)} className="rounded-sm text-fg underline underline-offset-2 hover:decoration-2">
          {t("sendReview.review")}
        </button>
      ) : null}
    </aside>
  );
}

/** The screen itself, mounted once (AppShell). */
export function SendReviewHost() {
  const { t } = useTranslation();
  const { waiting, preparing, viewing, asIs } = useSendReviews();
  const screen = waiting[0] ?? null;
  const open = screen !== null || preparing !== null || viewing !== null;
  const [answering, setAnswering] = useState(false);
  const cancel = () => {
    if (!screen || answering) return;
    setAnswering(true);
    // Cancelar forgets her "Puede ir tal cual" choices on this screen: the next screen asks again, as one after a sheet change does (review round 2, R2-2).
    setAsIs(screen.caseId, []);
    void window.aba.answerSendReview(screen.reviewId, { kind: "cancel" }).finally(() => setAnswering(false));
  };
  return (
    <Dialog
      variant="wide"
      open={open}
      // A press outside the screen of a waiting request does nothing: only Escape or "Cancelar" cancels it (review round 1 of PR 5, N6).
      keepOnOutsidePress={screen !== null}
      onOpenChange={(next) => {
        if (next) return;
        // Escape or the backdrop: a waiting request is cancelled; one being prepared again keeps going.
        if (screen) cancel();
        else if (viewing && !preparing) viewSent(null);
      }}
      title={screen || preparing ? t("sendReview.title") : t("sendReview.titleSent")}
    >
      {screen ? (
        <ReviewBody key={screen.reviewId} screen={screen} mode="waiting" asIs={asIs[screen.caseId] ?? []} answering={answering} setAnswering={setAnswering} onCancel={cancel} />
      ) : preparing ? (
        <Preparing />
      ) : viewing ? (
        <ReviewBody key={viewing.reviewId} screen={viewing} mode="sent" asIs={[]} answering={false} setAnswering={() => undefined} onCancel={() => viewSent(null)} />
      ) : null}
    </Dialog>
  );
}

function Preparing() {
  const { t } = useTranslation();
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <p ref={ref} tabIndex={-1} role="status" data-testid="send-review-preparing" className="text-md text-fg-muted outline-none">
      {t("sendReview.preparing")}
    </p>
  );
}

function ReviewBody({
  screen,
  mode,
  asIs: chosen,
  answering,
  setAnswering,
  onCancel,
}: {
  screen: SendScreen;
  mode: "waiting" | "sent";
  /** Her "Puede ir tal cual" choices in this case so far, kept when the request is prepared again. */
  asIs: readonly string[];
  answering: boolean;
  setAnswering: (answering: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const asIs: ReadonlySet<string> = new Set(chosen);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const intro = useRef<HTMLParagraphElement>(null);
  // A screen that replaces another (prepared again): focus goes to its start, not nowhere.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) intro.current?.focus();
  }, []);
  const undecided = screen.listed.filter((value) => !asIs.has(value.text));
  const answer = async (value: SendReviewAnswer) => {
    setAnswering(true);
    setError(null);
    try {
      const result = await window.aba.answerSendReview(screen.reviewId, value);
      if (result.outcome === "undecided") setError(t("sendReview.undecided"));
      else if (result.outcome === "cannot-hide" && value.kind === "hide-listed") setError(t("sendReview.check.cannotHide", { value: value.text }));
      else if (result.outcome === "not-added") setError(t("sendReview.more.notAdded"));
      else if (result.outcome === "ok" && value.kind === "send") setAsIs(screen.caseId, []);
      else if (result.outcome === "not-saved") setError(value.kind === "send" ? t("sendReview.notSaved") : t("sendReview.more.notSaved"));
      return result.outcome;
    } catch {
      setError(value.kind === "send" ? t("sendReview.notSaved") : t("sendReview.more.notSaved"));
      return "error";
    } finally {
      setAnswering(false);
    }
  };
  const hide = (text: string, target: HideTarget) => answer({ kind: "hide", text, target });
  return (
    <div className="flex flex-col gap-4" data-testid="send-review" data-mode={mode}>
      <DialogDescription render={<p ref={intro} tabIndex={-1} className="max-w-measure text-md text-fg-muted outline-none" />}>{mode === "waiting" ? t("sendReview.intro") : t("sendReview.introSent")}</DialogDescription>
      {mode === "waiting" && screen.startedBy === "app" ? (
        <p data-testid="send-review-app" className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">
          {t("sendReview.startedByApp")}
        </p>
      ) : null}
      {mode === "waiting" && screen.reasons.length > 0 ? (
        <p className="text-sm text-fg-muted">
          {t("sendReview.why")} {screen.reasons.map((reason) => t(`sendReview.reasons.${reason}`)).join("; ")}.
        </p>
      ) : null}
      <HiddenTable screen={screen} />
      {mode === "waiting" && screen.listed.length > 0 ? (
        <ListedSection
          listed={screen.listed}
          asIs={asIs}
          disabled={answering}
          onHide={(text) => void answer({ kind: "hide-listed", text })}
          onToggle={(text) => setAsIs(screen.caseId, asIs.has(text) ? [...asIs].filter((value) => value !== text) : [...asIs, text])}
        />
      ) : null}
      {screen.confirmedAsIs.length > 0 ? <p className="text-sm text-fg-muted">{t("sendReview.check.confirmed", { values: screen.confirmedAsIs.map((value) => `«${value.text}»`).join(", ") })}</p> : null}
      {mode === "waiting" ? <MoreToHide screen={screen} disabled={answering} onHide={hide} /> : null}
      <PdfNotes screen={screen} />
      <SentText screen={screen} />
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
        {mode === "waiting" && undecided.length > 0 ? (
          <p id={hintId} className="mr-auto text-sm text-fg-muted">
            {t("sendReview.undecided")}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mr-auto w-full text-sm font-medium text-danger">
            {error}
          </p>
        ) : null}
        {mode === "waiting" ? (
          <>
            <Button onClick={onCancel} disabled={answering}>
              {t("sendReview.cancel")}
            </Button>
            <Button
              variant="primary"
              data-testid="send-review-send"
              disabled={answering || undecided.length > 0}
              focusableWhenDisabled
              aria-describedby={undecided.length > 0 ? hintId : undefined}
              onClick={() => void answer({ kind: "send", asIs: [...asIs] })}
            >
              {t("sendReview.send")}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={onCancel}>
            {t("sendReview.close")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** What is hidden: a group per person (or per value of another kind), a row per value, its written forms folded under it. */
function HiddenTable({ screen }: { screen: SendScreen }) {
  const { t } = useTranslation();
  if (screen.groups.length === 0) return <p className="text-sm text-fg-muted">{t("sendReview.nothingHidden")}</p>;
  return (
    <div className="max-h-[22rem] overflow-y-auto rounded-md border border-border" tabIndex={0} aria-label={t("sendReview.found")}>
      <table className="w-full border-collapse text-left text-sm" data-testid="send-review-hidden">
        <thead className="sticky top-0 bg-surface">
          <tr className="border-b border-border text-xs font-semibold tracking-wide text-fg-muted uppercase">
            <th scope="col" className="px-3 py-2">
              {t("sendReview.found")}
            </th>
            <th scope="col" className="px-3 py-2">
              {t("sendReview.sentAs")}
            </th>
          </tr>
        </thead>
        {screen.groups.map((group) => (
          <tbody key={group.key} className="border-b border-border last:border-b-0">
            {group.values.length > 1 ? (
              <tr className="bg-surface-muted">
                <th scope="rowgroup" colSpan={2} className="px-3 py-1.5 font-semibold">
                  {group.title} <span className="font-normal text-fg-muted">({t(`sendReview.kinds.${group.kind}`)})</span>
                </th>
              </tr>
            ) : null}
            {group.values.map((value) => (
              <tr key={value.placeholders.join(" ")} className="align-top">
                <th scope="row" className="px-3 py-2 font-normal">
                  <span className="font-medium">{value.value}</span>
                  {group.values.length === 1 ? <span className="text-fg-muted"> ({t(`sendReview.kinds.${value.kind}`)})</span> : null}
                  {value.forms.length === 1 && value.forms[0] === value.value ? (
                    <span className="block text-xs text-fg-muted">{t("sendReview.times", { count: value.count })}</span>
                  ) : (
                    <details className="mt-0.5 text-xs text-fg-muted">
                      <summary className="w-fit cursor-pointer rounded-sm">{t("sendReview.formsCount", { count: value.forms.length })}</summary>
                      <p className="mt-1">{t("sendReview.forms", { count: value.count, forms: value.forms.join(" · ") })}</p>
                    </details>
                  )}
                </th>
                <td className="px-3 py-2 font-mono text-xs">{value.placeholders.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/**
 * "Revisar": each value listed for her review, grouped by value, with why and what "Ocultar" would send in its place; she hides it
 * or lets it go as it is. A part of a longer word cannot be hidden alone: the screen names the word and says so (review round 1 of
 * PR 5, M1).
 */
function ListedSection({ listed, asIs, disabled, onHide, onToggle }: { listed: ListedValue[]; asIs: ReadonlySet<string>; disabled: boolean; onHide: (text: string) => void; onToggle: (text: string) => void }) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-testid="send-review-listed" className="flex flex-col gap-2 rounded-md border border-accent bg-ai-subtle p-3">
      <h3 id={headingId} className="font-semibold">
        {t("sendReview.check.title")}
      </h3>
      <p className="max-w-measure text-sm">{t("sendReview.check.lead")}</p>
      <ul className="flex flex-col divide-y divide-border">
        {listed.map((value) => {
          const chosen = asIs.has(value.text);
          const why = value.reasons.map((reason) => t(`sendReview.check.reasons.${reason}`)).join("; ");
          const ifHidden = value.hide === null ? null : value.hide.as === "person" ? t("sendReview.check.sentAsPerson", { placeholder: value.hide.placeholder }) : t("sendReview.check.sentAsOther");
          return (
            <li key={value.text} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <div className="mr-auto min-w-0">
                <p className="font-medium">«{value.text}»</p>
                <p className="text-xs text-fg-muted">
                  {why}
                  {ifHidden ? ` · ${ifHidden}` : null}
                </p>
                {value.hide === null ? <p className="max-w-measure text-xs text-fg-muted">{t("sendReview.check.insideWord", { words: value.words.map((word) => `«${word}»`).join(", ") })}</p> : null}
              </div>
              {value.hide !== null ? (
                <Button size="sm" aria-label={t("sendReview.check.hideValue", { value: value.text })} disabled={disabled} onClick={() => onHide(value.text)}>
                  {t("sendReview.check.hide")}
                </Button>
              ) : null}
              <Button size="sm" aria-pressed={chosen} aria-label={t("sendReview.check.asIsValue", { value: value.text })} disabled={disabled} onClick={() => onToggle(value.text)} className={chosen ? "border-accent bg-accent-subtle" : undefined}>
                {chosen ? <span aria-hidden="true">✓</span> : null}
                {t("sendReview.check.asIs")}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "¿Algo más que ocultar?": the text joins the sheet (another detail, another person, or another name of someone on it). */
function MoreToHide({ screen, disabled, onHide }: { screen: SendScreen; disabled: boolean; onHide: (text: string, target: HideTarget) => Promise<string> }) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [target, setTarget] = useState("other");
  const [empty, setEmpty] = useState(false);
  const options = [
    { value: "other", label: t("sendReview.more.other") },
    { value: "new-person", label: t("sendReview.more.newPerson") },
    ...screen.people.map((person) => ({ value: `${person.group}:${person.index}`, label: t("sendReview.more.nameOf", { label: person.label }) })),
  ];
  const targetOf = (value: string): HideTarget => {
    if (value === "other" || value === "new-person") return { to: value };
    const [group, index] = value.split(":");
    return { to: "person", group: group as Extract<HideTarget, { to: "person" }>["group"], index: Number(index) };
  };
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      data-testid="send-review-more"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() === "") {
          setEmpty(true);
          return;
        }
        void onHide(text, targetOf(target));
      }}
    >
      <TextField
        className="min-w-60 flex-1"
        label={t("sendReview.more.label")}
        placeholder={t("sendReview.more.placeholder")}
        value={text}
        maxLength={300}
        error={empty ? t("sendReview.more.empty") : null}
        onChange={(event) => {
          setText(event.target.value);
          setEmpty(false);
        }}
      />
      <Select label={t("sendReview.more.target")} value={target} options={options} onValueChange={setTarget} />
      <Button type="submit" disabled={disabled}>
        {t("sendReview.more.add")}
      </Button>
    </form>
  );
}

function PdfNotes({ screen }: { screen: SendScreen }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 rounded-md bg-surface-muted px-3 py-2 text-sm" data-testid="send-review-pdfs">
      {screen.pdfs.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {screen.pdfs.map((note) => (
            <li key={note.sourceId + note.state}>{t(`sendReview.pdfs.${note.state}`, { name: note.name, pages: note.pages.join(", ") })}</li>
          ))}
        </ul>
      ) : null}
      <p className="text-fg-muted">{t("sendReview.pdfsNote")}</p>
    </div>
  );
}

/** "Ver el texto tal como se envía": one source of this send, exactly as sent. */
function SentText({ screen }: { screen: SendScreen }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [sourceId, setSourceId] = useState(screen.sources[0]?.id ?? "");
  const [text, setText] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const panelId = useId();
  useEffect(() => {
    if (!open || !sourceId) return;
    let live = true;
    void window.aba.readSentSource(screen.reviewId, sourceId).then(
      (result) => {
        if (!live) return;
        setMissing(result.outcome !== "read");
        setText(result.outcome === "read" ? `${result.title}\n\n${result.text}` : null);
      },
      () => live && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [open, sourceId, screen.reviewId]);
  if (screen.sources.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" className="w-fit" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        {open ? t("sendReview.hideText") : t("sendReview.viewText")}
      </Button>
      {open ? (
        <div id={panelId} className="flex flex-col gap-2">
          {screen.sources.length > 1 ? <Select label={t("sendReview.viewSource")} value={sourceId} options={screen.sources.map((source) => ({ value: source.id, label: source.title }))} onValueChange={setSourceId} /> : null}
          {missing ? (
            <p className="text-sm text-fg-muted">{t("sendReview.textNotFound")}</p>
          ) : (
            <pre tabIndex={0} data-testid="send-review-text" className="max-h-72 overflow-auto rounded-md border border-border bg-surface-muted p-3 font-mono text-xs whitespace-pre-wrap">
              {text ?? ""}
            </pre>
          )}
        </div>
      ) : null}
    </div>
  );
}
