import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { CASE_FILE_NAME, migrateCaseData, readCaseFile, type StoredDocxSource } from "../src/main/case-file.ts";
import { CaseLibrary } from "../src/main/cases.ts";
import { checkDocument } from "../src/main/case-pdfs.ts";
import { DOCX_TEXT_EXTRACTOR, docxTextRecord, docxTextState, sendableDocxText } from "../src/main/docx-sources.ts";
import { docxTextOf, extractDocxText } from "../src/main/docx-text/extract.ts";
import { DEFAULT_DOCX_LIMITS, type DocxTextResult } from "../src/main/docx-text/format.ts";
import { htmlToText } from "../src/main/docx-text/html-text.ts";
import { extractDocxTextIsolated } from "../src/main/docx-text/isolated.ts";
import { outgoingSourcesOf, pdfNotesOf, sourcesKeyOf } from "../src/main/outgoing.ts";
import { sourceHeader, textSourceBlock } from "../src/lib/providers/types.ts";
import { documentKind, type CaseSources, type SourceSummary } from "../src/shared/sources.ts";
import { bullets, docxParts, footnoteMark, heading, makeDocx, numbered, paragraph, splitRuns, table, zip } from "./make-docx.ts";
import { spawnNodeChild, STAND_IN, started } from "./pdf-child.ts";

/*
 * Word documents (.docx) as sources (task 6 of the stable 1.0): added like a PDF, copied as they are into the case's folder, their
 * text read once in a process of its own with mammoth and turned into plain text that keeps headings, lists and table rows; an
 * old .doc, a password-protected or damaged .docx, and text that looks raw or encoded are never sent. Invented documents only.
 */

const DOCX_CHILD = path.join(import.meta.dirname, "..", "src", "main", "docx-text", "child.ts");
const NOW = "2026-12-03T12:00:00.000Z";
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(started.filter((c) => !c.exited()).map((c) => c.pid), []);
});

/** An invented assessment with a heading, a table with names in its cells, lists and split runs. */
const ASSESSMENT = makeDocx([
  heading(1, "Invented intake summary"),
  paragraph("Client: ", ...splitRuns("Mateo Ficticio Ramos"), " was seen at home."),
  heading(2, "Family"),
  table(["Name", "Relation", "Phone"], [splitRuns("Rosa Inventada"), "Mother", "555-0100"], ["Luis Ficticio", "Father", ""]),
  heading(2, "Concerns"),
  bullets("Elopement in the store", ["Aggression ", { text: "toward", italic: true }, " peers"]),
  numbered("Reduce elopement", "Increase requests"),
]);

const ASSESSMENT_TEXT = [
  "# Invented intake summary",
  "Client: Mateo Ficticio Ramos was seen at home.",
  "## Family",
  "Name | Relation | Phone\nRosa Inventada | Mother | 555-0100\nLuis Ficticio | Father |",
  "## Concerns",
  "- Elopement in the store\n- Aggression toward peers",
  "1. Reduce elopement\n2. Increase requests",
].join("\n");

test("text: headings keep their marks, lists their bullets and numbers, a table one line per row with its cells joined by |", () => {
  const html =
    '<h1>Title</h1><p>One<br />two &amp; three &lt;four&gt; &quot;five&quot; &#233;</p><h3>Deep</h3>' +
    '<ul><li>a<ul><li>a.1</li><li><p>a.2</p><p>more</p></li></ul></li><li>b</li></ul><ol start="3"><li>c</li><li>d</li></ol>' +
    '<table><thead><tr><th><p>Score</p></th><th><p>Value</p></th></tr></thead><tbody><tr><td><p>First</p><p>line</p></td><td><table><tr><td>in</td><td>ner</td></tr></table></td></tr><tr><td></td><td></td></tr></tbody></table>' +
    '<p>Note<sup><a href="#footnote-1" id="footnote-ref-1">[1]</a></sup><img src="" alt="a picture" /></p>' +
    '<ol><li id="footnote-1"><p>A footnote. <a href="#footnote-ref-1">↑</a></p></li></ol>';
  assert.equal(
    htmlToText(html),
    [
      "# Title",
      'One\ntwo & three <four> "five" é',
      "### Deep",
      "- a\n  - a.1\n  - a.2\n  more\n- b",
      "3. c\n4. d",
      "Score | Value\nFirst / line | in | ner",
      "Note",
      "1. A footnote.",
    ].join("\n"),
  );
  assert.equal(htmlToText(""), "");
  assert.equal(htmlToText("<p>   </p><p></p>"), "");
});

test("a footnote's or an endnote's mark inside a value is dropped, so the value reads whole and is hidden (review of task 6)", async () => {
  const html = '<p>Client Jan<sup><a href="#footnote-1" id="footnote-ref-1">[1]</a></sup>vier, DOB 01/09/<sup><a href="#endnote-2" id="endnote-ref-2">[2]</a></sup>2021</p>';
  assert.equal(htmlToText(html), "Client Janvier, DOB 01/09/2021");
  const read = await extractDocxText(
    makeDocx([paragraph("Invented client Jan", footnoteMark("An invented note."), "vier, DOB 01/09/", footnoteMark("Another invented note."), "2021"), paragraph("Medicaid 88031", footnoteMark("A third note."), "25579")]),
  );
  assert.deepEqual(read, { status: "text", text: "Invented client Janvier, DOB 01/09/2021\nMedicaid 8803125579\n1. An invented note.\n2. Another invented note.\n3. A third note." });
});

test("extraction: an invented .docx with headings, a table with names in its cells, lists and split runs reads back whole, in order", async () => {
  assert.deepEqual(await extractDocxText(ASSESSMENT), { status: "text", text: ASSESSMENT_TEXT });
});

test("fail closed: an old .doc, a password-protected .docx, a damaged one, one with no text and one whose text looks raw are never text", async () => {
  const ole = (extra: string) => new Uint8Array([...OLE, ...new Uint8Array(504), ...Buffer.from(extra, "utf16le")]);
  assert.deepEqual(await extractDocxText(ole("WordDocument")), { status: "unreadable", reason: "old-word" });
  assert.deepEqual(await extractDocxText(ole("EncryptionInfo EncryptedPackage")), { status: "unreadable", reason: "password" });
  assert.deepEqual(await extractDocxText(ASSESSMENT.slice(0, 400)), { status: "unreadable", reason: "damaged" });
  assert.deepEqual(await extractDocxText(new TextEncoder().encode("not a document at all")), { status: "unreadable", reason: "damaged" });
  assert.deepEqual(await extractDocxText(zip([{ name: "word/other.xml", data: "<x/>" }])), { status: "unreadable", reason: "damaged" });
  const brokenXml = docxParts([paragraph("Invented")]).map((part) => (part.name === "word/document.xml" ? { ...part, data: part.data.slice(0, -40) } : part));
  assert.deepEqual(await extractDocxText(zip(brokenXml)), { status: "unreadable", reason: "damaged" });
  assert.deepEqual(await extractDocxText(makeDocx([paragraph("   "), table(["", ""])])), { status: "unreadable", reason: "no-text" });
  // Text a document holds as raw source or a broken encoding: the input boundary's own checks (T9).
  for (const raw of ['<div class="note">Invented</div>', "Jos\u{C3}\u{A9} Inventado was seen", "{\\rtf1\\ansi Invented}", "=?UTF-8?Q?Invented=C3=A9?=", "Invented&nbsp;text"]) {
    assert.deepEqual(await extractDocxText(makeDocx([paragraph("Intake notes"), paragraph(raw)])), { status: "unreadable", reason: "raw-text" }, raw);
  }
  // Limits: a file past the bytes read, and a text past the characters kept.
  assert.deepEqual(await extractDocxText(ASSESSMENT, { ...DEFAULT_DOCX_LIMITS, maxBytes: 100 }), { status: "unreadable", reason: "too-large" });
  assert.deepEqual(docxTextOf("<p>" + "a".repeat(50) + "</p>", { maxCharacters: 10 }), { status: "unreadable", reason: "too-large" });
});

test("isolated: the reading process reads a .docx, and one that hangs or crashes is reported, never thrown", async () => {
  assert.deepEqual(await extractDocxTextIsolated(ASSESSMENT, spawnNodeChild(DOCX_CHILD)), { status: "text", text: ASSESSMENT_TEXT });
  assert.deepEqual(await extractDocxTextIsolated(ASSESSMENT, spawnNodeChild(STAND_IN, ["hang"]), { ...DEFAULT_DOCX_LIMITS, timeoutMs: 1_500 }), { status: "unreadable", reason: "timed-out" });
  assert.deepEqual(await extractDocxTextIsolated(ASSESSMENT, spawnNodeChild(STAND_IN, ["crash"])), { status: "unreadable", reason: "crashed" });
  assert.deepEqual(await extractDocxTextIsolated(ASSESSMENT, spawnNodeChild(STAND_IN, ["garbage"])), { status: "unreadable", reason: "crashed" });
  // Neither a zip nor an OLE file: no process is started.
  assert.deepEqual(await extractDocxTextIsolated(new TextEncoder().encode("plain"), () => assert.fail("started")), { status: "unreadable", reason: "damaged" });
});

test("kinds: a PDF, a .docx (or a password-protected one), an old .doc, and anything else, from the first bytes and the name", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 invented");
  const ole = new Uint8Array([...OLE, 0, 0]);
  // The name decides (review of task 6): PDF bytes named .docx or .doc are refused, never kept as a PDF under a Word name.
  assert.equal(documentKind(pdf, "notes.docx"), null);
  assert.equal(documentKind(pdf, "notes.doc"), null);
  assert.equal(documentKind(pdf, "scan"), "pdf");
  assert.deepEqual(checkDocument(pdf, "x.docx"), { ok: false, problem: "not-a-pdf" });
  assert.equal(documentKind(ASSESSMENT, "Intake.DOCX"), "docx");
  assert.equal(documentKind(ole, "locked.docx"), "docx");
  assert.equal(documentKind(ole, "old.doc"), "word-doc");
  assert.equal(documentKind(ASSESSMENT, "archive.zip"), null);
  assert.equal(documentKind(ole, "sheet.xls"), null);
  assert.deepEqual(checkDocument(ole, "old.doc"), { ok: false, problem: "word-doc" });
  assert.deepEqual(checkDocument(ASSESSMENT, "archive.zip"), { ok: false, problem: "not-a-pdf" });
  assert.equal(checkDocument(ASSESSMENT, "intake.docx").ok, true);
});

test("records: only a Word document's text is sent, marked as read from Word; an unreadable one is left out and named", () => {
  const base: StoredDocxSource = { id: "d", kind: "docx", type: "cde", file: "intake.docx", bytes: 10, addedAt: NOW, updatedAt: NOW };
  const read = { ...base, docxText: docxTextRecord({ status: "text", text: ASSESSMENT_TEXT }, DOCX_TEXT_EXTRACTOR, NOW) };
  assert.deepEqual(docxTextState(read, DOCX_TEXT_EXTRACTOR), { state: "text", characters: ASSESSMENT_TEXT.length });
  assert.equal(sendableDocxText(read, DOCX_TEXT_EXTRACTOR), ASSESSMENT_TEXT);
  assert.deepEqual(docxTextState(base, DOCX_TEXT_EXTRACTOR), { state: "reading" });
  assert.deepEqual(docxTextState(read, "a newer reader"), { state: "reading" });
  const raw = { ...base, id: "r", docxText: docxTextRecord({ status: "unreadable", reason: "raw-text" }, DOCX_TEXT_EXTRACTOR, NOW) };
  assert.equal(sendableDocxText(raw, DOCX_TEXT_EXTRACTOR), null);
  const header = sourceHeader({ id: "d", title: "CDE: intake.docx", kind: "text", text: "x", fromDocx: true });
  assert.equal(header, '<source id="d" title="CDE: intake.docx" format="docx-text" note="text read from a Word document: headings start with #, list items keep their bullet or number, each table row is on one line with its cells joined by |; pictures, headers and footers are not included">');
  // A pasted text's block is unchanged.
  assert.equal(textSourceBlock({ id: "t", title: "CDE", kind: "text", text: "Invented" }), '<source id="t" title="CDE">\nInvented\n</source>');
});

function library(folder: string, reads: { count: number }, read?: (bytes: Uint8Array) => Promise<DocxTextResult>) {
  let n = 0;
  return new CaseLibrary({
    location: async () => ({ folder, isDefault: false }),
    newId: () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"),
    log: () => undefined,
    readDocxText: async (bytes) => {
      reads.count++;
      return read ? read(bytes) : extractDocxText(bytes);
    },
  });
}

const docxs = (sources: CaseSources | null) => (sources?.sources ?? []).filter((s): s is Extract<SourceSummary, { kind: "docx" }> => s.kind === "docx");

test("case: a .docx dropped is copied as it is, read once, kept in the case, and sent as text; one in the folder is listed for a one-click add", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-docx-"));
  try {
    const reads = { count: 0 };
    const cases = library(folder, reads);
    const created = await cases.create({ label: "Invented Word case" });
    assert.ok(created.outcome === "created");
    const caseId = created.case.id;
    const caseFolder = path.join(folder, "Invented Word case");
    const added = await cases.addDroppedPdf(caseId, { name: "CDE intake.docx", data: ASSESSMENT });
    assert.ok(added.outcome === "done");
    assert.deepEqual(added.problems, []);
    const [docx] = docxs(added.sources);
    assert.equal(docx.fileName, "CDE intake.docx");
    assert.equal(docx.type, "cde");
    assert.equal(docx.text.state, "reading");
    // Copied as it is.
    assert.deepEqual(new Uint8Array(readFileSync(path.join(caseFolder, "CDE intake.docx"))), ASSESSMENT);
    const [readDocx] = docxs(await cases.readPdfTexts(caseId));
    assert.deepEqual(readDocx.text, { state: "text", characters: ASSESSMENT_TEXT.length });
    await cases.readPdfTexts(caseId);
    assert.equal(reads.count, 1);
    const stored = readCaseFile(readFileSync(path.join(caseFolder, CASE_FILE_NAME), "utf8"));
    assert.ok(stored.ok);
    assert.equal(stored.data.schemaVersion, 12);
    assert.deepEqual(stored.data.files.map((f) => f.name), ["CDE intake.docx"]);
    const source = stored.data.sources[0] as StoredDocxSource;
    assert.equal(source.kind, "docx");
    assert.equal(source.docxText?.extractor, DOCX_TEXT_EXTRACTOR);
    assert.equal(source.docxText?.text, ASSESSMENT_TEXT);
    assert.deepEqual(outgoingSourcesOf(stored.data), [{ id: source.id, title: "CDE: CDE intake.docx", kind: "text", text: ASSESSMENT_TEXT, fromDocx: true }]);
    assert.deepEqual(pdfNotesOf(stored.data), []);
    // The same bytes again: not a second copy.
    const again = await cases.addDroppedPdf(caseId, { name: "copy.docx", data: ASSESSMENT });
    assert.ok(again.outcome === "done");
    assert.deepEqual(again.problems, [{ name: "copy.docx", problem: "already-added" }]);
    // An old .doc: refused, with its reason.
    const old = await cases.addDroppedPdf(caseId, { name: "old.doc", data: new Uint8Array([...OLE, 0, 0, 0]) });
    assert.ok(old.outcome === "done");
    assert.deepEqual(old.problems, [{ name: "old.doc", problem: "word-doc" }]);
    // A .docx put in the folder in Finder: listed, never added by itself; one click adds it. Word's lock file is never listed.
    const raw = makeDocx([paragraph("Parent interview"), paragraph("<span>Invented</span> notes")]);
    writeFileSync(path.join(caseFolder, "Parent interview.docx"), raw);
    writeFileSync(path.join(caseFolder, "~$rent interview.docx"), "lock");
    const opened = await cases.open(caseId);
    assert.ok(opened.outcome === "opened");
    assert.deepEqual(opened.case.files.map((f) => f.name), ["CDE intake.docx", "Parent interview.docx"]);
    assert.equal(docxs(opened.case.sources).length, 1);
    const fromFolder = await cases.addFolderPdf(caseId, "Parent interview.docx");
    assert.ok(fromFolder.outcome === "done");
    // Its text looks raw: unreadable, never sent, named on the screen before sending.
    const both = docxs(await cases.readPdfTexts(caseId));
    assert.deepEqual(both[1].text, { state: "unreadable", reason: "raw-text" });
    const final = readCaseFile(readFileSync(path.join(caseFolder, CASE_FILE_NAME), "utf8"));
    assert.ok(final.ok);
    assert.equal(outgoingSourcesOf(final.data).length, 1);
    assert.deepEqual(pdfNotesOf(final.data), [{ sourceId: both[1].id, name: "Parent interview.docx", state: "left-out-raw", pages: [] }]);
    // The fingerprint of what is sent moves when a document is read again differently.
    const key = sourcesKeyOf(final.data);
    assert.notEqual(sourcesKeyOf({ ...final.data, sources: final.data.sources.slice(0, 1) }), key);
    // Opening it in Word: only a plain .docx file of the case's folder.
    assert.equal(await cases.sourcePdfPath(caseId, both[0].id), path.join(caseFolder, "CDE intake.docx"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("case: a Word document not read yet stops a request (nothing is sent), as a PDF does", () => {
  const data = { schemaVersion: 12, sources: [{ id: "d", kind: "docx", type: "cde", file: "intake.docx", bytes: 10, addedAt: NOW, updatedAt: NOW }] } as unknown as Parameters<typeof outgoingSourcesOf>[0];
  assert.throws(() => outgoingSourcesOf(data), /Word document of the case has not been read yet/);
});

test("schema 12: a version 11 case reads with no Word documents; an older app (version 11) refuses a version 12 file", () => {
  assert.deepEqual(migrateCaseData({ schemaVersion: 12, sources: [] }, 11), { ok: false, problem: "newer-version" });
  assert.deepEqual(migrateCaseData({ schemaVersion: 11, sources: [] }), { ok: true, data: { schemaVersion: 12, sources: [] }, migratedFrom: 11 });
});
