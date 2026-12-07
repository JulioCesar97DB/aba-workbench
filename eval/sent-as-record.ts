/*
 * What a run records of how a case went to the AI (T9, PR 6), and how a summary and a comparison say it. Pure: eval/sent-as.ts
 * makes the record, from the app's data file and the de-identification engine.
 */

/** One PDF source as it was sent. */
export interface PdfSent {
  file: string;
  /** The PDF reader's version that read it (PDF_TEXT_EXTRACTOR in src/main/pdf-sources.ts). */
  extractor: string | null;
  /** "text", "scan" or "unreadable": only "text" is sent, and only its pages with text. */
  status: string;
  pageCount: number | null;
  pagesWithoutText: number[];
  pagesNeedingReview: number[];
  characters: number | null;
}

/** A value listed for the BCBA's review, as the screen shows it. */
export interface ListedSent {
  text: string;
  reasons: string[];
  /** For a value inside a longer word: each whole word it was found in ("Automatic" for "mati"). */
  words: string[];
}

export interface SentAsRecord {
  /** Every PDF goes as its text (T9, PR 3): a PDF is never attached as a file. */
  pdfMode: "text";
  pdfs: PdfSent[];
  /** The screen before each send: the scripted run starts the app with --send-unreviewed (see above). */
  gate: "send-unreviewed";
  /**
   * The values the engine lists for the BCBA's review in the case's sources and notes, each with why and the whole words it was found in
   * (src/main/outgoing-privacy.ts ListedFinding): sent as they are, as "Puede ir tal cual".
   */
  listedForReview: ListedSent[];
}

/** How a run's PDFs went: "text" (every case run records PDF text), "not-recorded" (none does: a run from before T9 PR 6), or "mixed". */
export function pdfModeOf(records: ReadonlyArray<SentAsRecord | null | undefined>): "text" | "not-recorded" | "mixed" | null {
  if (records.length === 0) return null;
  const recorded = records.filter((record) => record?.pdfMode === "text").length;
  return recorded === records.length ? "text" : recorded === 0 ? "not-recorded" : "mixed";
}

/**
 * The comparison's note when the two sides sent PDFs differently (decision 9 of item 62: PDF text and de-identification are
 * measured together, in one new baseline). Null when they did not.
 */
export function pdfModeNote(before: ReturnType<typeof pdfModeOf>, now: ReturnType<typeof pdfModeOf>): string | null {
  if (before === now || before === null || now === null) return null;
  const label = (mode: NonNullable<ReturnType<typeof pdfModeOf>>) =>
    mode === "text" ? "each PDF's text, never the file" : mode === "mixed" ? "MIXED (some case runs record PDF text, some do not)" : "not recorded";
  return (
    "PDFs went differently: " + label(before) + " in the baseline, " + label(now) + " now. " +
    "A run from before T9 PR 6 does not record it; every baseline accepted before it (t1-rules-2026-11-27, plan-rules-v3-2026-11-29 and older) was drafted before T9 PR 3, with each PDF attached to the requests as a file, which the model read with its layout, tables and charts. " +
    "Since PR 3 a PDF goes only as the text the app read from it, de-identified: tables one row per line, no charts or pictures. A score can move for that reason alone."
  );
}

/** One line for a summary. */
export function describeSentAs(record: SentAsRecord): string {
  const pdfs = record.pdfs.length
    ? record.pdfs
        .map((pdf) => pdf.file + " " + (pdf.status === "text" ? "as text (" + (pdf.pageCount === 1 ? "1 page" : (pdf.pageCount ?? "?") + " pages") + (pdf.pagesWithoutText.length ? ", pages " + pdf.pagesWithoutText.join(", ") + " without text, not sent" : "") + (pdf.pagesNeedingReview.length ? ", pages " + pdf.pagesNeedingReview.join(", ") + " flagged" : "") + ", " + (pdf.characters ?? 0) + " characters)" : "NOT SENT (" + pdf.status + ")"))
        .join("; ") + " — read by " + [...new Set(record.pdfs.map((pdf) => pdf.extractor ?? "unknown"))].join(", ")
    : "no PDF";
  const listed = record.listedForReview.length
    ? (record.listedForReview.length === 1 ? "1 value" : record.listedForReview.length + " values") + " listed for the BCBA's review, sent as they are (the app would wait for the BCBA's decision): " + record.listedForReview.map((listed) => JSON.stringify(listed.text) + " (" + listed.reasons.join(", ") + (listed.words.length ? "; in " + listed.words.map((word) => JSON.stringify(word)).join(", ") : "") + ")").join(", ")
    : "nothing listed for the BCBA's review, so every request went as the BCBA would send it after confirming the screen";
  return "PDFs sent as text, never as files: " + pdfs + ". Screen before each send: not shown (--send-unreviewed); " + listed + ".";
}
