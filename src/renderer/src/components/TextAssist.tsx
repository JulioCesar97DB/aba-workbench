import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { assistLines, herLineIndexes, type TextAssistTarget } from "../../../shared/text-assist.ts";
import { failedLine } from "../ai-errors-line.ts";
import { useProviders } from "../drafting-provider.tsx";
import { Button } from "./Button.tsx";
import { CorrectBox } from "./CorrectBox.tsx";
import { Icon } from "./Icon.tsx";
import { ButtonLink } from "./Link.tsx";

/*
 * Complete and Correct under the open box of the HBI intro or the map's thresholds (item 157, PR 4; the audit's G9), as on every
 * other field. The owner's decisions of 6 Dec 2026: the request carries only the rules and this text, never the case's context; the
 * answer goes into the box, unsaved, and she saves or confirms it as before. Her lines stay word for word: every line of the box but
 * the app's own draft and what the AI wrote here is hers. Correct is offered once the box holds something the AI wrote. Her words are
 * never stored.
 */

type Outcome = "ready" | "her-text-changed" | "number-not-hers" | "changed-meanwhile" | "not-saved" | "failed" | "stopped";

export function TextAssist({
  caseId,
  target,
  text,
  onText,
  notHers = [],
}: {
  caseId: string;
  target: TextAssistTarget;
  text: string;
  /** Puts the AI's answer in the box. */
  onText: (text: string) => void;
  /** Lines of the app's own draft: not hers, so the AI may complete them. */
  notHers?: readonly string[];
}) {
  const { t } = useTranslation();
  const providers = useProviders();
  const [aiLines, setAiLines] = useState<ReadonlySet<string>>(new Set());
  const [running, setRunning] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ kind: Outcome; failure?: string } | null>(null);
  const before = useRef<{ text: string; lines: Set<string> }>({ text: "", lines: new Set() });
  // What the box holds now (review of PR 4, M1): an answer never replaces what she typed while the AI worked.
  const current = useRef(text);
  // The request under way, stopped when the box closes (review of PR 4, S4): no answer is paid for that nobody will see.
  const runningRef = useRef<string | null>(null);
  useEffect(() => {
    current.current = text;
    runningRef.current = running;
  }, [text, running]);
  useEffect(
    () => () => {
      if (runningRef.current) void window.aba.cancelGeneration(runningRef.current);
    },
    [],
  );

  useEffect(() => {
    if (running === null) return;
    return window.aba.onGenerationUpdate((update) => {
      if (update.generationId !== running) return;
      const event = update.event;
      if (event.type === "assist") {
        if (event.result.outcome === "ready" && current.current !== before.current.text) {
          // She changed the box while the AI worked: her text stays, the answer is not used.
          setOutcome({ kind: "changed-meanwhile" });
          return;
        }
        if (event.result.outcome === "ready") {
          const answer = event.result.text;
          // What the AI added or changed is the AI's; what it kept of the box stays what it was.
          const kept = before.current.lines;
          setAiLines((previous) => new Set([...assistLines(answer).filter((line) => !kept.has(line) || previous.has(line))]));
          onText(answer);
        }
        setOutcome({ kind: event.result.outcome });
      } else if (event.type === "error") setOutcome({ kind: "failed", failure: event.code });
      else if (event.type === "refusal") setOutcome({ kind: "failed" });
      else if (event.type === "finished") {
        setRunning(null);
        if (event.cancelled) setOutcome((current) => current ?? { kind: "stopped" });
        else setOutcome((current) => current ?? { kind: "not-saved" });
      }
    });
  }, [running, onText]);

  const notHersSet = new Set([...notHers.map((line) => line.trim()), ...aiLines]);
  const hasAiText = assistLines(text).some((line) => aiLines.has(line));

  async function start(action: "complete" | "correct", correction: string | null) {
    if (!providers.provider || running !== null) return;
    const id = crypto.randomUUID();
    before.current = { text, lines: new Set(assistLines(text)) };
    setOutcome(null);
    setRunning(id);
    const result = await window.aba
      .startTextAssist(caseId, id, providers.provider, { target, action, text, hers: herLineIndexes(text, notHersSet), correction })
      .catch(() => null);
    if (result?.outcome !== "started") {
      setRunning(null);
      setOutcome({ kind: "failed" });
    }
  }

  if (providers.provider === null && !providers.loading) {
    return (
      <div data-testid={`text-assist-${target}`} className="flex flex-wrap items-center gap-2">
        <ButtonLink to="/settings" variant="ai" size="sm" data-testid="connect-ai">
          <Icon name="sparkle" />
          {t("twoWays.connect")}
        </ButtonLink>
        <p className="text-xs text-fg-muted">{t("textAssist.connect")}</p>
      </div>
    );
  }

  return (
    <div data-testid={`text-assist-${target}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ai" data-testid="text-assist-complete" disabled={providers.provider === null || running !== null} onClick={() => void start("complete", null)}>
          <Icon name="sparkle" />
          {t("textAssist.complete")}
        </Button>
        {running !== null ? (
          <>
            <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-on-accent-subtle">
              <Icon name="sparkle" className="animate-pulse text-accent motion-reduce:animate-none" />
              {t("textAssist.working")}
            </span>
            <Button size="sm" onClick={() => void window.aba.cancelGeneration(running)}>
              <Icon name="stop" />
              {t("section.stop")}
            </Button>
          </>
        ) : null}
      </div>
      <p className="text-xs text-fg-muted">{t(target === "map-thresholds" ? "textAssist.hintThresholds" : "textAssist.hint")}</p>
      {hasAiText ? <CorrectBox testId="text-assist-correct" disabled={providers.provider === null || running !== null} hint={t("textAssist.correctHint")} onCorrect={(correction) => void start("correct", correction)} /> : null}
      {outcome && outcome.kind !== "ready" ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {outcome.kind === "her-text-changed"
            ? t("textAssist.herTextChanged")
            : outcome.kind === "changed-meanwhile"
              ? t("textAssist.changedMeanwhile")
              : outcome.kind === "number-not-hers"
                ? t("textAssist.numberNotHers")
            : outcome.kind === "stopped"
              ? t("textAssist.stopped")
              : failedLine(t("textAssist.failed"), outcome.failure, t)}
        </p>
      ) : outcome?.kind === "ready" ? (
        <p role="status" className="text-sm text-fg-muted">
          {t("textAssist.ready")}
        </p>
      ) : null}
    </div>
  );
}
