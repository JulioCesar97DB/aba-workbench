import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ClientSheet } from "../src/main/deidentify/index.ts";
import { OutgoingPrivacy } from "../src/main/outgoing-privacy.ts";
import type { ListedSent, PdfSent, SentAsRecord } from "./sent-as-record.ts";

/*
 * How a run's case went to the AI (T9, PR 6; item 62, decision 9): each PDF as the app read it (PDF text, T9 PR 3), and what the
 * screen before each send (PR 5) would have held for the BCBA.
 *
 * The harnesses (pnpm eval, eval-plan, map-verify, plan-verify) start the app with --send-unreviewed: no one is there to answer
 * the screen, so nothing is held. That is the app's own request: the screen decides only whether a prepared (de-identified)
 * request goes, never what it holds (runSectionGeneration sends the prompt prepareOutgoingRequest built, after clearToSend), and
 * every choice the BCBA makes on it edits the client sheet, which the fixture sheet already is. The one place where the two could
 * part is a value listed for the BCBA's review: the app waits for the BCBA's decision, and a scripted run sends it as it is, which is the BCBA
 * "Puede ir tal cual". So each run records those values (from the case's sources and notes, through the same engine), and its
 * summary says so; with none, every request went exactly as the BCBA would send it after confirming the screen.
 */

interface StoredCase {
  id: string;
  sources?: Array<{ id: string; kind: string; file?: string; text?: string; removedAt?: string | null; pdfText?: { extractor?: string; status?: string; text?: string; pageCount?: number; pagesWithoutText?: number[]; pagesNeedingReview?: number[] } }>;
  sessionNotes?: { text?: string };
}

function storedCase(home: string, caseId: string): StoredCase {
  const root = path.join(home, "ABA Workbench");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name, "aba-case.json");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const data = JSON.parse(readFileSync(file, "utf8")) as StoredCase;
    if (data.id === caseId) return data;
  }
  throw new Error("the case " + caseId + " is not in the home folder.");
}

/** How the case in `home` goes to the AI: its PDFs' texts and the values the screen would list for the BCBA's review. */
export async function sentAsOf(home: string, caseId: string, sheet: ClientSheet | null, today = new Date()): Promise<SentAsRecord> {
  const data = storedCase(home, caseId);
  const sources = (data.sources ?? []).filter((source) => !source.removedAt);
  const pdfs = sources
    .filter((source) => source.kind === "pdf")
    .map((source): PdfSent => ({
      file: source.file ?? "",
      extractor: source.pdfText?.extractor ?? null,
      status: source.pdfText?.status ?? "reading",
      pageCount: source.pdfText?.pageCount ?? null,
      pagesWithoutText: source.pdfText?.pagesWithoutText ?? [],
      pagesNeedingReview: source.pdfText?.pagesNeedingReview ?? [],
      characters: typeof source.pdfText?.text === "string" ? source.pdfText.text.length : null,
    }));
  let listedForReview: ListedSent[] = [];
  if (sheet) {
    const privacy = OutgoingPrivacy.open(sheet, { today });
    try {
      for (const source of sources) {
        const text = source.kind === "text" ? source.text : source.pdfText?.status === "text" ? source.pdfText.text : undefined;
        if (typeof text === "string") await privacy.text(text, "a source");
      }
      if (typeof data.sessionNotes?.text === "string" && data.sessionNotes.text) await privacy.text(data.sessionNotes.text, "the session notes");
      listedForReview = privacy.listedFindings.map((listed) => ({ text: listed.text, reasons: [...listed.reasons], words: [...listed.words] }));
    } finally {
      await privacy.close();
    }
  }
  return { pdfMode: "text", pdfs, gate: "send-unreviewed", listedForReview };
}
