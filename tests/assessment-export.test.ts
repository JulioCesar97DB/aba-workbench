import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { assessmentHtml, headerFooter, markedHtml } from "../src/main/assessment-html.ts";
import { AssessmentExportService, exportFileName, exportProblem, localDate } from "../src/main/assessment-export.ts";
import { isExportedFile } from "../src/main/case-pdfs.ts";
import { CaseLibrary, scanCaseFiles } from "../src/main/cases.ts";
import { assessmentExport, EXPORT_FOLDER, isExportedPath, withoutExportMarks, type ExportInput } from "../src/shared/assessment-export.ts";
import type { CopyGroup } from "../src/shared/plan-copy.ts";
import { REPORT_SECTIONS } from "../src/shared/report-sections.ts";
import type { SectionSummary } from "../src/shared/sections.ts";

// Invented cases and invented PDFs only.
const NOW = new Date("2026-12-15T15:00:00.000Z");
const PDF = (label: string) => Buffer.from(`%PDF-1.4\n% invented: ${label}\n%%EOF\n`);

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));
function tempFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "aba-export-test-"));
  folders.push(folder);
  return folder;
}

function summary(id: SectionSummary["id"], state: SectionSummary["state"], version: number | null): SectionSummary {
  return { id, state, currentVersion: version, approvedVersion: state === "approved" ? version : null, versionCount: version ?? 0, costUsd: 0, copiedVersion: null, copied: false };
}

/** An invented case: two sections written (one approved, with marks), a replacement program with a [MISSING], nothing else. */
function input(): ExportInput {
  const texts: Partial<Record<SectionSummary["id"], { state: SectionSummary["state"]; text: string }>> = {
    "background-information": { state: "approved", text: "Leo R. (invented) is a 5-year-old boy who lives with his mother.\n\nHe attends kindergarten (stg-1)." },
    "medical-necessity": {
      state: "drafted",
      text: "Leo needs ABA services to reduce elopement. [REVIEW: the documents give no hours per week] He has [MISSING: diagnosis date] a diagnosis of autism. [CHECK: confirm the payer]",
    },
  };
  const group: CopyGroup = {
    id: "prg-1",
    section: 11,
    label: "Requesting a break",
    fields: [
      { id: "prg-1:name", label: "Name", text: "Requesting a break", markers: 0, reviews: 0 },
      { id: "prg-1:baseline", label: "Baseline", text: "[MISSING: baseline]", markers: 1, reviews: 0 },
    ],
    values: [{ label: "Mastery criterion", value: "80%" }],
    whole: null,
  };
  return {
    sections: REPORT_SECTIONS.map((section) => {
      const written = texts[section.id];
      return { summary: summary(section.id, written?.state ?? "not-started", written ? 1 : null), text: written?.text ?? null };
    }),
    groups: [group],
    names: new Map([["stg-1", "First/Then"]]),
    sources: [{ type: "cde", removedAt: null }],
    behaviors: [],
  };
}

test("export: the 22 sections in ABA Matrix's order, each with its state, and the marks counted", () => {
  const doc = assessmentExport(input());
  assert.deepEqual(
    doc.entries.map((entry) => entry.number),
    Array.from({ length: 22 }, (_, index) => index + 1),
  );
  const status = (number: number) => doc.entries[number - 1].status;
  assert.equal(status(3), "approved");
  assert.equal(status(4), "written");
  assert.equal(status(6), "not-written");
  assert.equal(status(11), "written");
  assert.equal(status(12), "not-written");
  for (const number of [1, 2, 5, 8, 9, 22]) assert.equal(status(number), "template", `section ${number}`);
  assert.deepEqual(doc.marks, { review: 1, missing: 2, check: 1 });
  // The app's item ids become their names, as in a copy.
  assert.match(doc.entries[2].text ?? "", /kindergarten \(First\/Then\)/u);
});

test("export: with the marks off nothing that looks like a code is left", () => {
  assert.equal(withoutExportMarks("He has [MISSING: diagnosis date] a diagnosis. [CHECK: confirm] Done [REVIEW: hours]."), "He has ______ a diagnosis. Done.");
  // A missing detail leaves a blank to fill in, so the sentence never reads as complete.
  assert.equal(withoutExportMarks("He was diagnosed on [MISSING: date]."), "He was diagnosed on ______.");
  assert.equal(withoutExportMarks("[MISSING: baseline]"), "______");
  assert.equal(withoutExportMarks("Caregiver's report: [MISSING: baseline point]"), "Caregiver's report: ______");
  assert.equal(withoutExportMarks("x [MISSING: a [b]] y"), "x ______ y");
  const html = assessmentHtml(assessmentExport(input()), { marks: false, language: "en", label: "Leo R. (invented)", date: "2026-12-15" });
  for (const code of ["[MISSING", "[CHECK", "[REVIEW", "stg-1", "<mark"]) assert.ok(!html.includes(code), code);
  // A field that is all missing shows the blank to fill in.
  assert.match(html, /Baseline<\/div><div class="field-text">______<\/div>/u);
  // No count of marks on the first page either.
  assert.ok(!html.includes("Marks still pending"));
});

test("export: with the marks on each is highlighted, and the first page counts them", () => {
  const html = assessmentHtml(assessmentExport(input()), { marks: true, language: "en", label: "Leo R. (invented)", date: "2026-12-15" });
  assert.match(html, /<mark class="m-review">\[REVIEW: the documents give no hours per week\]<\/mark>/u);
  assert.match(html, /<mark class="m-missing">\[MISSING: diagnosis date\]<\/mark>/u);
  assert.match(html, /<mark class="m-check">\[CHECK: confirm the payer\]<\/mark>/u);
  assert.match(html, /Marks still pending/u);
  assert.match(html, /1 \[REVIEW\]/u);
  assert.match(html, /2 \[MISSING\]/u);
  // Each section from its number and ABA Matrix title; one not written says so; the notes of a template section are there.
  assert.match(html, /<h2><span class="num">6<\/span> <span lang="en">Strengths and Weaknesses<\/span><\/h2><p class="placeholder">Not written yet\.<\/p>/u);
  assert.match(html, /<h2><span class="num">12<\/span> <span lang="en">Skills Acquisition Info<\/span><\/h2><p class="placeholder">Not written yet\. Nothing accepted in the plan/u);
  assert.match(html, /ABA Matrix fills it in: nothing to write\./u);
  assert.match(html, /Tick: Diagnostic report\./u);
  // Nothing loaded from anywhere.
  assert.match(html, /default-src 'none'/u);
  assert.ok(!/https?:\/\//u.test(html));
});

test("export: the case's label is escaped, the PDF's words follow the screen language, the footer numbers the pages", () => {
  assert.equal(markedHtml("<b>x</b> & [CHECK: y]", true), '&lt;b&gt;x&lt;/b&gt; &amp; <mark class="m-check">[CHECK: y]</mark>');
  const html = assessmentHtml(assessmentExport(input()), { marks: true, language: "es", label: "<Caso> \"inventado\"", date: "2026-12-15" });
  assert.match(html, /<h1>&lt;Caso&gt; &quot;inventado&quot;<\/h1>/u);
  assert.match(html, /Exportado el 2026-12-15/u);
  assert.match(html, /Sin escribir todavía\./u);
  const { headerTemplate, footerTemplate } = headerFooter({ language: "en", label: "A & B", date: "2026-12-15" });
  assert.match(headerTemplate, /A &amp; B/u);
  assert.match(footerTemplate, /Page <span class="pageNumber"><\/span> of <span class="totalPages"><\/span>/u);
});

test("export: the file's name follows the case folders' rules and the export folder is told by name", () => {
  assert.equal(exportFileName("Leo R. (invented)", "2026-12-15"), "Leo R. (invented) - Assessment - 2026-12-15.pdf");
  assert.equal(exportFileName('A/B: "case"?', "2026-12-15"), "A-B- -case-- - Assessment - 2026-12-15.pdf");
  assert.equal(exportFileName("CON", "2026-12-15"), "CON case - Assessment - 2026-12-15.pdf");
  assert.ok(exportFileName("x".repeat(300), "2026-12-15").length <= 60 + " - Assessment - 2026-12-15.pdf".length);
  assert.equal(localDate(new Date(2026, 11, 5, 23, 30)), "2026-12-05");
  assert.equal(exportProblem(Object.assign(new Error("x"), { code: "ENOSPC" })), "disk-full");
  assert.equal(exportProblem(Object.assign(new Error("x"), { code: "EACCES" })), "not-allowed");
  assert.equal(exportProblem(new Error("x")), "failed");
  for (const name of ["Exportaciones", "exportaciones/a.pdf", "Exportaciones\\a.pdf", " EXPORTACIONES "]) assert.equal(isExportedPath(name), true, name);
  for (const name of ["Exportaciones.pdf", "a.pdf", "Mis exportaciones/a.pdf"]) assert.equal(isExportedPath(name), false, name);
});

async function newCase(folder: string) {
  let ids = 0;
  const lib = new CaseLibrary({
    location: async () => ({ folder, isDefault: false }),
    now: () => NOW,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    log: () => undefined,
  });
  const created = await lib.create({ label: "Leo R. (invented)" });
  assert.ok(created.outcome === "created");
  return { lib, id: created.case.id, caseFolder: path.join(folder, "Leo R. (invented)") };
}

function service(lib: CaseLibrary, extra: Partial<ConstructorParameters<typeof AssessmentExportService>[0]> = {}) {
  const rendered: string[] = [];
  const exporter = new AssessmentExportService({
    cases: lib,
    hbiIntro: async () => null,
    language: async () => "en",
    render: async (html) => {
      rendered.push(html);
      return PDF("export");
    },
    now: () => NOW,
    ...extra,
  });
  return { exporter, rendered };
}

test("export: saved in the case's Exportaciones, made when missing, never overwriting; shown only from there", async () => {
  const { lib, id, caseFolder } = await newCase(tempFolder());
  const { exporter, rendered } = service(lib);
  const preview = await exporter.preview(id);
  assert.ok(preview.outcome === "read");
  assert.equal(preview.summary.entries.length, 22);
  const first = await exporter.export(id, { marks: true });
  const date = localDate(NOW);
  assert.deepEqual(first, { outcome: "saved", fileName: `Leo R. (invented) - Assessment - ${date}.pdf` });
  const second = await exporter.export(id, { marks: false });
  assert.deepEqual(second, { outcome: "saved", fileName: `Leo R. (invented) - Assessment - ${date} 2.pdf` });
  assert.deepEqual(readdirSync(path.join(caseFolder, EXPORT_FOLDER)).sort(), [`Leo R. (invented) - Assessment - ${date} 2.pdf`, `Leo R. (invented) - Assessment - ${date}.pdf`]);
  assert.deepEqual(readFileSync(path.join(caseFolder, EXPORT_FOLDER, first.fileName)), PDF("export"));
  assert.equal(rendered.length, 2);
  // "Show in folder": only a file of that name in that folder; a path is refused.
  assert.equal(await exporter.exportedFile(id, first.fileName), path.join(caseFolder, EXPORT_FOLDER, first.fileName));
  assert.equal(await exporter.exportedFile(id, "missing.pdf"), null);
  await assert.rejects(exporter.exportedFile(id, "../aba-case.json"), /Refused/u);
  await assert.rejects(exporter.export(id, { marks: "yes" }), /Refused/u);
});

test("export: a full disk, a folder it may not write in, or a link for the folder say so and write nothing", async () => {
  const { lib, id, caseFolder } = await newCase(tempFolder());
  const failing = (code: string) => service(lib, { writeFile: async () => Promise.reject(Object.assign(new Error(code), { code })) }).exporter;
  assert.deepEqual(await failing("ENOSPC").export(id, { marks: true }), { outcome: "failed", problem: "disk-full" });
  assert.deepEqual(await failing("EACCES").export(id, { marks: true }), { outcome: "failed", problem: "not-allowed" });
  assert.deepEqual(readdirSync(path.join(caseFolder, EXPORT_FOLDER)), []);
  const broken = service(lib, { render: async () => Promise.reject(new Error("no window")) }).exporter;
  assert.deepEqual(await broken.export(id, { marks: true }), { outcome: "failed", problem: "failed" });

  if (process.platform !== "win32") {
    const other = await newCase(tempFolder());
    const elsewhere = tempFolder();
    symlinkSync(elsewhere, path.join(other.caseFolder, EXPORT_FOLDER));
    assert.deepEqual(await service(other.lib).exporter.export(other.id, { marks: true }), { outcome: "failed", problem: "failed" });
    assert.deepEqual(readdirSync(elsewhere), []);
  }
});

test("export: an exported PDF is never offered or added as a source", async () => {
  const { lib, id, caseFolder } = await newCase(tempFolder());
  const saved = await service(lib).exporter.export(id, { marks: true });
  assert.ok(saved.outcome === "saved");
  const exported = path.join(caseFolder, EXPORT_FOLDER, saved.fileName);
  // A loose PDF beside it is offered, to show the listing works.
  writeFileSync(path.join(caseFolder, "Vineland-3.pdf"), PDF("vineland"));

  // Not listed: the case's files (what "Add" offers) hold only the loose PDF.
  assert.deepEqual((await scanCaseFiles(caseFolder)).map((item) => item.name), ["Vineland-3.pdf"]);
  const opened = await lib.open(id);
  assert.ok(opened.outcome === "opened");
  assert.deepEqual(opened.case.sources.files.map((item) => item.name), ["Vineland-3.pdf"]);

  // Not added from the folder, by any name that reaches it.
  await assert.rejects(lib.addFolderPdf(id, `${EXPORT_FOLDER}/${saved.fileName}`), /Refused/u);
  const byFolderName = await lib.addFolderPdf(id, EXPORT_FOLDER);
  assert.ok(byFolderName.outcome === "done");
  assert.deepEqual(byFolderName.problems, [{ name: EXPORT_FOLDER, problem: "exported-pdf" }]);
  assert.deepEqual(byFolderName.added, []);

  // Not added when chosen in the dialog, from this case or through a link to it.
  assert.equal(await isExportedFile(exported), true);
  const chosen = await lib.addChosenPdfs(id, [exported]);
  assert.ok(chosen.outcome === "done");
  assert.deepEqual(chosen.problems, [{ name: saved.fileName, problem: "exported-pdf" }]);
  assert.deepEqual(chosen.added, []);
  assert.deepEqual(chosen.sources.sources, []);
  if (process.platform !== "win32") {
    const link = path.join(tempFolder(), "link.pdf");
    symlinkSync(exported, link);
    assert.equal(await isExportedFile(link), true);
  }
  // A folder named Exportaciones that is not in a case is not an export.
  const plain = path.join(tempFolder(), EXPORT_FOLDER);
  mkdirSync(plain);
  writeFileSync(path.join(plain, "report.pdf"), PDF("report"));
  assert.equal(await isExportedFile(path.join(plain, "report.pdf")), false);

  // Not added when dropped onto the window (a name and bytes, no path), nor when a copy made elsewhere is chosen: told by its bytes.
  const dropped = await lib.addDroppedPdf(id, { name: saved.fileName, data: readFileSync(exported) });
  assert.ok(dropped.outcome === "done");
  assert.deepEqual(dropped.problems, [{ name: saved.fileName, problem: "exported-pdf" }]);
  assert.deepEqual(dropped.added, []);
  const copyElsewhere = path.join(tempFolder(), "assessment copy.pdf");
  writeFileSync(copyElsewhere, readFileSync(exported));
  const chosenCopy = await lib.addChosenPdfs(id, [copyElsewhere]);
  assert.ok(chosenCopy.outcome === "done");
  assert.deepEqual(chosenCopy.problems, [{ name: "assessment copy.pdf", problem: "exported-pdf" }]);
  assert.deepEqual(chosenCopy.sources.sources, []);
  // A different PDF dropped is still added: only the export's bytes are refused.
  const other = await lib.addDroppedPdf(id, { name: "IEP.pdf", data: PDF("iep") });
  assert.ok(other.outcome === "done");
  assert.equal(other.added.length, 1);

  // Nothing was copied to the top of the case folder but the other PDF; the export is where it was.
  assert.deepEqual(readdirSync(caseFolder).sort(), [EXPORT_FOLDER, "IEP.pdf", "Vineland-3.pdf", "aba-case.json"].sort());
  assert.deepEqual(readFileSync(exported), PDF("export"));
});

test("export: a copy of an export put at the top of the case folder is neither offered nor added (review F1)", async () => {
  const { lib, id, caseFolder } = await newCase(tempFolder());
  const saved = await service(lib).exporter.export(id, { marks: false });
  assert.ok(saved.outcome === "saved");
  // Copied in Finder or Explorer to the case's top, under another name, beside a PDF of the same size that is not an export.
  writeFileSync(path.join(caseFolder, "Assessment copy.pdf"), readFileSync(path.join(caseFolder, EXPORT_FOLDER, saved.fileName)));
  const sameSize = Buffer.from(PDF("export"));
  sameSize[sameSize.length - 2] ^= 1;
  writeFileSync(path.join(caseFolder, "Same size.pdf"), sameSize);
  writeFileSync(path.join(caseFolder, "Vineland-3.pdf"), PDF("vineland"));

  assert.deepEqual((await scanCaseFiles(caseFolder)).map((item) => item.name), ["Same size.pdf", "Vineland-3.pdf"]);
  const copy = await lib.addFolderPdf(id, "Assessment copy.pdf");
  assert.ok(copy.outcome === "done");
  assert.deepEqual(copy.problems, [{ name: "Assessment copy.pdf", problem: "exported-pdf" }]);
  assert.deepEqual(copy.added, []);
  // The PDFs that are not exports are still added with one click.
  for (const name of ["Same size.pdf", "Vineland-3.pdf"]) {
    const added = await lib.addFolderPdf(id, name);
    assert.ok(added.outcome === "done");
    assert.deepEqual(added.problems, []);
    assert.equal(added.added.length, 1);
  }
});

test("export: one case's export is not added to another case, dropped, chosen, or copied into its folder (review F2)", async () => {
  const root = tempFolder();
  const { lib, id: caseA } = await newCase(root);
  const saved = await service(lib).exporter.export(caseA, { marks: true });
  assert.ok(saved.outcome === "saved");
  const exportedA = readFileSync(path.join(root, "Leo R. (invented)", EXPORT_FOLDER, saved.fileName));
  const created = await lib.create({ label: "Mia S. (invented)" });
  assert.ok(created.outcome === "created");
  const caseB = created.case.id;
  const folderB = path.join(root, "Mia S. (invented)");

  const dropped = await lib.addDroppedPdf(caseB, { name: "assessment.pdf", data: exportedA });
  assert.ok(dropped.outcome === "done");
  assert.deepEqual(dropped.problems, [{ name: "assessment.pdf", problem: "exported-pdf" }]);
  assert.deepEqual(dropped.added, []);
  const elsewhere = path.join(tempFolder(), "assessment.pdf");
  writeFileSync(elsewhere, exportedA);
  const chosen = await lib.addChosenPdfs(caseB, [elsewhere]);
  assert.ok(chosen.outcome === "done");
  assert.deepEqual(chosen.problems, [{ name: "assessment.pdf", problem: "exported-pdf" }]);
  writeFileSync(path.join(folderB, "assessment.pdf"), exportedA);
  assert.deepEqual(await scanCaseFiles(folderB), []);
  const oneClick = await lib.addFolderPdf(caseB, "assessment.pdf");
  assert.ok(oneClick.outcome === "done");
  assert.deepEqual(oneClick.problems, [{ name: "assessment.pdf", problem: "exported-pdf" }]);
  // An Exportaciones folder in a folder that is not a case does not count.
  const notACase = path.join(root, "Notes");
  mkdirSync(path.join(notACase, EXPORT_FOLDER), { recursive: true });
  writeFileSync(path.join(notACase, EXPORT_FOLDER, "x.pdf"), PDF("iep"));
  const iep = await lib.addDroppedPdf(caseB, { name: "IEP.pdf", data: PDF("iep") });
  assert.ok(iep.outcome === "done");
  assert.equal(iep.added.length, 1);
});
