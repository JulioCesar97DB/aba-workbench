import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CASE_FILE_NAME, CASE_SCHEMA_VERSION, newCaseData, readCaseFile, type StoredPdfSource } from "../src/main/case-file.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import { outgoingSourcesOf, prepareOutgoingRequest } from "../src/main/outgoing.ts";
import { testPrivacy } from "./privacy-helpers.ts";
import { extractPdfText, NO_TEXT_NOTE, type PdfTextResult } from "../src/main/pdf-text/extract.ts";
import { pdfjsReader } from "../src/main/pdf-text/pdfjs-reader.ts";
import { hasCurrentText, PDF_TEXT_EXTRACTOR, pdfTextRecord, pdfTextState, sendablePdfText } from "../src/main/pdf-sources.ts";
import type { CaseSources, SourceSummary } from "../src/shared/sources.ts";

/*
 * PDFs as text (T9, PR 3; item 62's decisions 4 and 5): a PDF's text is read once, when it is added, kept in the case with the
 * reader's version, read again when the reader changes or on demand, and only that text is sent. Invented fixture PDFs only.
 */

const fixture = (name: string) => new Uint8Array(readFileSync(path.join("fixtures", name)));
const NOW = "2026-11-30T12:00:00.000Z";

function library(folder: string, reads: { count: number }, extractor = PDF_TEXT_EXTRACTOR, read?: (bytes: Uint8Array) => Promise<PdfTextResult>) {
  let n = 0;
  return new CaseLibrary({
    location: async () => ({ folder, isDefault: false }),
    newId: () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"),
    log: () => undefined,
    pdfExtractor: extractor,
    readPdfText: async (bytes) => {
      reads.count++;
      return read ? read(bytes) : extractPdfText(bytes, pdfjsReader);
    },
  });
}

const pdfs = (sources: CaseSources | null) => (sources?.sources ?? []).filter((s): s is Extract<SourceSummary, { kind: "pdf" }> => s.kind === "pdf");

test("records: text, a partial scan, a scan and an unreadable PDF; only text is sent, and a newer reader's record reads as not read", () => {
  const text: StoredPdfSource = { id: "a", kind: "pdf", type: "vineland-3", file: "v.pdf", bytes: 10, addedAt: NOW, updatedAt: NOW };
  const withText = { ...text, pdfText: pdfTextRecord({ status: "text", text: "--- Page 1 of 2 ---\nScores\n\n--- Page 2 of 2 ---\n" + NO_TEXT_NOTE, pageCount: 2, pagesWithoutText: [2], pagesNeedingReview: [] }, PDF_TEXT_EXTRACTOR, NOW) };
  assert.deepEqual(pdfTextState(withText, PDF_TEXT_EXTRACTOR), { state: "text", pageCount: 2, pagesWithoutText: [2], pagesNeedingReview: [], characters: withText.pdfText.text!.length });
  assert.match(sendablePdfText(withText, PDF_TEXT_EXTRACTOR) ?? "", /Scores[\s\S]*No text on this page/);
  const scan = { ...text, pdfText: pdfTextRecord({ status: "no-text", pageCount: 3 }, PDF_TEXT_EXTRACTOR, NOW) };
  assert.deepEqual(pdfTextState(scan, PDF_TEXT_EXTRACTOR), { state: "scan", pageCount: 3 });
  assert.equal(sendablePdfText(scan, PDF_TEXT_EXTRACTOR), null);
  for (const reason of ["password", "damaged", "too-large", "timed-out", "crashed", "not-a-pdf", "too-many-pages"] as const) {
    const unreadable = { ...text, pdfText: pdfTextRecord({ status: "unreadable", reason }, PDF_TEXT_EXTRACTOR, NOW) };
    assert.deepEqual(pdfTextState(unreadable, PDF_TEXT_EXTRACTOR), { state: "unreadable", reason });
    assert.equal(sendablePdfText(unreadable, PDF_TEXT_EXTRACTOR), null);
  }
  assert.deepEqual(pdfTextState(text, PDF_TEXT_EXTRACTOR), { state: "reading" });
  assert.deepEqual(pdfTextState(withText, "a newer reader"), { state: "reading" });
  assert.equal(hasCurrentText(withText, "a newer reader"), false);
  assert.deepEqual(pdfTextState({ ...text, pdfText: { ...withText.pdfText, status: "a-new-status" } }, PDF_TEXT_EXTRACTOR), { state: "reading" });
});

test("extraction: a PDF's text is read once, when it is added, kept in the case with the reader's version, and read again only when the reader changes or on demand", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-pdf-text-"));
  try {
    const reads = { count: 0 };
    const cases = library(folder, reads);
    const created = await cases.create({ label: "Invented PDF case" });
    assert.ok(created.outcome === "created");
    const caseId = created.case.id;
    const added = await cases.addDroppedPdf(caseId, { name: "vineland-3.pdf", data: fixture("cases/case-a-mateo/vineland-3.pdf") });
    assert.ok(added.outcome === "done");
    // Adding answers once the PDF is copied: its text is "reading", which the Documents step reads at once (review round 1, N7).
    assert.equal(reads.count, 0);
    assert.equal(pdfs(added.sources)[0].text.state, "reading");
    const [pdf] = pdfs(await cases.readPdfTexts(caseId));
    assert.equal(reads.count, 1);
    assert.equal(pdf.text.state, "text");
    // Kept in the case's own file, beside its source, with the reader's version; the same text as the reader's fixture.
    const caseFile = path.join(folder, "Invented PDF case", CASE_FILE_NAME);
    const stored = readCaseFile(readFileSync(caseFile, "utf8"));
    assert.ok(stored.ok);
    assert.equal(stored.data.schemaVersion, CASE_SCHEMA_VERSION);
    const source = stored.data.sources[0] as StoredPdfSource;
    assert.equal(source.pdfText?.extractor, PDF_TEXT_EXTRACTOR);
    assert.equal(source.pdfText?.text, readFileSync("fixtures/pdf-text/expected/case-a-mateo-vineland-3.txt", "utf8").trimEnd());
    // Cached: reading again reads nothing.
    await cases.readPdfTexts(caseId);
    assert.equal(reads.count, 1);
    // On demand: read again.
    await cases.readPdfTexts(caseId, { sourceIds: [pdf.id], force: true });
    assert.equal(reads.count, 2);
    // A new reader: the text shows as not read, and is read again before it is used.
    const newer = { count: 0 };
    const upgraded = library(folder, newer, "pdfjs-dist 7; layout 2");
    const opened = await upgraded.readPdfTexts(caseId, { sourceIds: [] });
    assert.equal(pdfs(opened)[0]?.text.state, "reading");
    const reread = await upgraded.readPdfTexts(caseId);
    assert.equal(newer.count, 1);
    assert.equal(pdfs(reread)[0]?.text.state, "text");
    const again = readCaseFile(readFileSync(caseFile, "utf8"));
    assert.ok(again.ok);
    assert.equal((again.data.sources[0] as StoredPdfSource).pdfText?.extractor, "pdfjs-dist 7; layout 2");
    // A file gone from the folder: "missing", never sent, read again next time.
    unlinkSync(path.join(folder, "Invented PDF case", pdf.fileName));
    const gone = await upgraded.readPdfTexts(caseId, { sourceIds: [pdf.id], force: true });
    assert.deepEqual(pdfs(gone)[0]?.text, { state: "unreadable", reason: "missing" });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("scans and unreadable PDFs: a scan and an unreadable PDF are never sent; a partly scanned one sends its pages with text and names the others", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-pdf-text-"));
  try {
    const reads = { count: 0 };
    const cases = library(folder, reads);
    const created = await cases.create({ label: "Invented scan case" });
    assert.ok(created.outcome === "created");
    const caseId = created.case.id;
    for (const [name, file] of [["scan.pdf", "pdf-text/scan.pdf"], ["mixed.pdf", "pdf-text/mixed.pdf"], ["basc-3-prq.pdf", "cases/case-a-mateo/basc-3-prq.pdf"]]) {
      const result = await cases.addDroppedPdf(caseId, { name, data: fixture(file) });
      assert.ok(result.outcome === "done", name);
    }
    // A damaged PDF (cut short): its own reason.
    const damaged = await cases.addDroppedPdf(caseId, { name: "damaged.pdf", data: fixture("cases/case-a-mateo/vineland-3.pdf").subarray(0, 3000) });
    assert.ok(damaged.outcome === "done");
    const states = Object.fromEntries(pdfs(await cases.readPdfTexts(caseId)).map((s) => [s.fileName, s.text]));
    assert.deepEqual(states["scan.pdf"], { state: "scan", pageCount: 1 });
    assert.equal(states["mixed.pdf"].state, "text");
    assert.deepEqual(states["mixed.pdf"].state === "text" ? states["mixed.pdf"].pagesWithoutText : null, [2]);
    assert.deepEqual(states["damaged.pdf"], { state: "unreadable", reason: "damaged" });

    // What a request sends: text only, never a file; nothing of the scan or the damaged PDF; the readable pages of the mixed one.
    const read = await cases.changeCase(caseId, () => ({ save: null, value: null }));
    assert.ok(read.kind === "unchanged");
    const outgoing = outgoingSourcesOf(read.data);
    assert.deepEqual(outgoing.map((s) => s.title).sort(), ["BASC-3: basc-3-prq.pdf", "Other document: mixed.pdf"]);
    assert.ok(outgoing.every((s) => s.kind === "text" && s.fromPdf === true));
    const mixed = outgoing.find((s) => s.title.endsWith("mixed.pdf"))!;
    assert.match(mixed.text, /Page 2 of 2 ---\n\[No text on this page/);
    const prepared = await prepareOutgoingRequest({ section: "background-information", request: { kind: "draft" }, sources: outgoing, herSections: [], instructions: null, notes: null, rulesDir: path.join(process.cwd(), "rules"), privacy: testPrivacy() });
    const body = JSON.stringify(prepared.prompt);
    assert.doesNotMatch(body, /%PDF|base64|application\/pdf|"kind":"pdf"/);
    assert.ok(prepared.prompt.sources.every((s) => s.kind === "text"));
    assert.match(body, /format=\\"pdf-text\\"/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("reading: a reader that times out or crashes leaves its reason, the PDF is never sent, and 'read again' can fix it", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-pdf-text-"));
  try {
    const reads = { count: 0 };
    let answer: PdfTextResult = { status: "unreadable", reason: "timed-out" };
    const cases = library(folder, reads, PDF_TEXT_EXTRACTOR, async () => answer);
    const created = await cases.create({ label: "Invented slow case" });
    assert.ok(created.outcome === "created");
    const added = await cases.addDroppedPdf(created.case.id, { name: "slow.pdf", data: fixture("cases/case-a-mateo/vineland-3.pdf") });
    assert.ok(added.outcome === "done");
    assert.deepEqual(pdfs(await cases.readPdfTexts(created.case.id))[0].text, { state: "unreadable", reason: "timed-out" });
    answer = { status: "unreadable", reason: "crashed" };
    const crashed = await cases.readPdfTexts(created.case.id, { sourceIds: [added.added[0]], force: true });
    assert.deepEqual(pdfs(crashed)[0].text, { state: "unreadable", reason: "crashed" });
    const read = await cases.changeCase(created.case.id, () => ({ save: null, value: null }));
    assert.ok(read.kind === "unchanged");
    assert.deepEqual(outgoingSourcesOf(read.data), []);
    answer = { status: "text", text: "--- Page 1 of 1 ---\nInvented scores", pageCount: 1, pagesWithoutText: [], pagesNeedingReview: [] };
    const fixed = await cases.readPdfTexts(created.case.id, { sourceIds: [added.added[0]], force: true });
    assert.equal(pdfs(fixed)[0].text.state, "text");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("review round 1 of PR 3 (S4, N4, N5, N6): one reading per PDF, two at once; a missing file never rewrites the case; a file back or replaced is read again; one that cannot be opened says so", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-pdf-text-"));
  try {
    const reads = { count: 0 };
    let running = 0;
    let most = 0;
    const cases = library(folder, reads, PDF_TEXT_EXTRACTOR, async (bytes) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 30));
      running--;
      return extractPdfText(bytes, pdfjsReader);
    });
    const created = await cases.create({ label: "Invented reading case" });
    assert.ok(created.outcome === "created");
    const caseId = created.case.id;
    const names = ["a.pdf", "b.pdf", "c.pdf", "d.pdf"];
    const sources = [fixture("cases/case-a-mateo/vineland-3.pdf"), fixture("cases/case-a-mateo/basc-3-prq.pdf"), fixture("cases/case-b-sofia/vineland-3.pdf"), fixture("cases/case-b-sofia/basc-3-prq.pdf")];
    for (const [i, name] of names.entries()) assert.ok((await cases.addDroppedPdf(caseId, { name, data: sources[i] })).outcome === "done");
    // Three callers at once (the Documents step, a request, "read again"): each PDF is read once, at most two at a time.
    await Promise.all([cases.readPdfTexts(caseId), cases.readPdfTexts(caseId), cases.readPdfTexts(caseId)]);
    assert.equal(reads.count, 4);
    assert.equal(most, 2);

    const caseFolder = path.join(folder, "Invented reading case");
    const caseFile = path.join(caseFolder, CASE_FILE_NAME);
    const all = pdfs(await cases.readPdfTexts(caseId, { sourceIds: [] }));
    const a = all.find((s) => s.fileName === "a.pdf")!;
    // A missing file: "missing", saved once; reading it again while it is still gone does not rewrite the case.
    const bytesA = readFileSync(path.join(caseFolder, "a.pdf"));
    unlinkSync(path.join(caseFolder, "a.pdf"));
    assert.deepEqual(pdfs(await cases.readPdfTexts(caseId, { sourceIds: [a.id], force: true })).find((s) => s.id === a.id)?.text, { state: "unreadable", reason: "missing" });
    const before = readFileSync(caseFile, "utf8");
    await cases.readPdfTexts(caseId);
    await cases.readPdfTexts(caseId);
    assert.equal(readFileSync(caseFile, "utf8"), before);
    // Back in the folder: shown as not read, and read again (N6).
    writeFileSync(path.join(caseFolder, "a.pdf"), bytesA);
    assert.equal(pdfs(await cases.readPdfTexts(caseId, { sourceIds: [] })).find((s) => s.id === a.id)?.text.state, "reading");
    assert.equal(pdfs(await cases.readPdfTexts(caseId)).find((s) => s.id === a.id)?.text.state, "text");
    // Replaced under the same name (another size and time): read again, its new text (N4).
    const count = reads.count;
    writeFileSync(path.join(caseFolder, "a.pdf"), fixture("pdf-text/scan.pdf"));
    utimesSync(path.join(caseFolder, "a.pdf"), new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));
    assert.equal(pdfs(await cases.readPdfTexts(caseId, { sourceIds: [] })).find((s) => s.id === a.id)?.text.state, "reading");
    const replaced = pdfs(await cases.readPdfTexts(caseId)).find((s) => s.id === a.id);
    assert.equal(reads.count, count + 1);
    assert.deepEqual(replaced?.text, { state: "scan", pageCount: 1 });
    // A file there that cannot be opened (no permission): its own reason, not "missing" (N5). Not on Windows, nor as root.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const b = all.find((s) => s.fileName === "b.pdf")!;
      chmodSync(path.join(caseFolder, "b.pdf"), 0o000);
      try {
        assert.deepEqual(pdfs(await cases.readPdfTexts(caseId, { sourceIds: [b.id], force: true })).find((s) => s.id === b.id)?.text, { state: "unreadable", reason: "cannot-read" });
      } finally {
        chmodSync(path.join(caseFolder, "b.pdf"), 0o644);
      }
      assert.equal(pdfs(await cases.readPdfTexts(caseId)).find((s) => s.id === b.id)?.text.state, "text");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("review round 2 of PR 3 (R2-S1): when the case's file would be too large, only the largest texts are kept as too-large, the others as read", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-pdf-text-"));
  try {
    const reads = { count: 0 };
    // 25 PDFs of 1.96 million characters and one of 2 million: 51 MB together, over the case file's 50 MB.
    const cases = library(folder, reads, PDF_TEXT_EXTRACTOR, async (bytes) => {
      const big = new TextDecoder().decode(bytes).includes("big");
      return { status: "text", text: (big ? "y" : "x").repeat(big ? 2_000_000 : 1_960_000), pageCount: 1, pagesWithoutText: [], pagesNeedingReview: [] };
    });
    const created = await cases.create({ label: "Invented full case" });
    assert.ok(created.outcome === "created");
    const caseId = created.case.id;
    const pdf = (label: string) => new TextEncoder().encode("%PDF-1.4\n% Invented " + label + "\n%%EOF\n");
    for (let i = 0; i < 25; i++) assert.ok((await cases.addDroppedPdf(caseId, { name: "report-" + i + ".pdf", data: pdf("report " + i) })).outcome === "done");
    assert.ok((await cases.addDroppedPdf(caseId, { name: "big.pdf", data: pdf("big") })).outcome === "done");
    const states = pdfs(await cases.readPdfTexts(caseId)).map((s) => [s.fileName, s.text.state === "unreadable" ? s.text.reason : s.text.state]);
    assert.deepEqual(states.filter(([, state]) => state !== "text"), [["big.pdf", "too-large"]]);
    assert.equal(states.filter(([, state]) => state === "text").length, 25);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("schema 8: a version 7 case reads with its PDFs not read yet; an older app (version 7) refuses a version 8 file", async () => {
  const { MIGRATIONS, migrateCaseData, serializeCaseFile } = await import("../src/main/case-file.ts");
  const data = newCaseData({ id: "00000000-0000-4000-8000-000000000001", label: "Invented case", clientAge: null, now: new Date(NOW) });
  const v8 = JSON.parse(serializeCaseFile({ ...data, sources: [{ id: "00000000-0000-4000-8000-000000000002", kind: "pdf", type: "basc-3", file: "b.pdf", bytes: 3, addedAt: NOW, updatedAt: NOW }] }));
  // Written in the current version (9, T9 PR 5); read as version 8 to check the step from 7.
  assert.equal(v8.schemaVersion, CASE_SCHEMA_VERSION);
  v8.schemaVersion = 8;
  const v7 = { ...v8, schemaVersion: 7 };
  const migrated = readCaseFile(JSON.stringify(v7));
  assert.ok(migrated.ok);
  assert.equal(migrated.migratedFrom, 7);
  assert.equal((migrated.data.sources[0] as StoredPdfSource).pdfText, undefined);
  const olderSteps = Object.fromEntries(Object.entries(MIGRATIONS).filter(([step]) => Number(step) < 7));
  assert.deepEqual(migrateCaseData(v8, 7, olderSteps), { ok: false, problem: "newer-version" });
});
