import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sentAsOf } from "../eval/sent-as.ts";
import { describeSentAs } from "../eval/sent-as-record.ts";

/*
 * How a run's case went to the AI (T9, PR 6; eval/sent-as.ts): each PDF as the app read it, and what the screen before each send
 * would have held for her, from the app's data file in the run's home folder. Invented data only.
 */

function homeWith(data: unknown): string {
  const home = mkdtempSync(path.join(tmpdir(), "aba-sent-as-"));
  mkdirSync(path.join(home, "ABA Workbench", "Invented case"), { recursive: true });
  writeFileSync(path.join(home, "ABA Workbench", "Invented case", "aba-case.json"), JSON.stringify(data));
  return home;
}

test("sentAsOf: each PDF's text as the app read it, removed sources left out, and the values listed for the BCBA's review", async () => {
  const sheet = { client: { firstName: "Joy", lastName: "Inventada", dateOfBirth: "2018-03-09" }, caregivers: [], addresses: [], ids: [] };
  const home = homeWith({
    id: "case-1",
    sources: [
      { id: "s1", kind: "text", text: "Joy Inventada was seen at home. She showed joy when her brother came in. Joy smiled." },
      { id: "s2", kind: "pdf", file: "vineland-3.pdf", pdfText: { extractor: "reader 1", status: "text", text: "Adaptive Behavior Composite | 72", pageCount: 2, pagesWithoutText: [], pagesNeedingReview: [2] } },
      { id: "s3", kind: "pdf", file: "scan.pdf", pdfText: { extractor: "reader 1", status: "scan", pageCount: 1 } },
      { id: "s4", kind: "pdf", file: "old.pdf", removedAt: "2026-11-30T10:00:00.000Z", pdfText: { extractor: "reader 1", status: "text", text: "x" } },
    ],
    sessionNotes: { text: "" },
  });
  try {
    const record = await sentAsOf(home, "case-1", sheet, new Date("2026-12-01T12:00:00Z"));
    assert.equal(record.pdfMode, "text");
    assert.equal(record.gate, "send-unreviewed");
    assert.deepEqual(record.pdfs.map((pdf) => [pdf.file, pdf.status, pdf.characters, pdf.pagesNeedingReview]), [["vineland-3.pdf", "text", 32, [2]], ["scan.pdf", "scan", null, []]]);
    assert.ok(record.listedForReview.some((listed) => listed.text.toLowerCase() === "joy" && listed.reasons.length > 0), "the lower-case common word is listed for the BCBA's review: " + JSON.stringify(record.listedForReview));
    const line = describeSentAs(record);
    assert.match(line, /vineland-3\.pdf as text \(2 pages, pages 2 flagged, 32 characters\); scan\.pdf NOT SENT \(scan\) — read by reader 1/u);
    assert.match(line, /listed for the BCBA's review, sent as they are \(the app would wait for the BCBA's decision\)/u);
    await assert.rejects(sentAsOf(home, "case-2", sheet), /not in the home folder/u);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("sentAsOf: with no sheet nothing is de-identified, so nothing is listed", async () => {
  const home = homeWith({ id: "case-1", sources: [{ id: "s1", kind: "text", text: "Seen at home." }] });
  try {
    const record = await sentAsOf(home, "case-1", null);
    assert.deepEqual(record.listedForReview, []);
    assert.deepEqual(record.pdfs, []);
    assert.match(describeSentAs(record), /no PDF\. Screen before each send: not shown \(--send-unreviewed\); nothing listed for the BCBA's review/u);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
