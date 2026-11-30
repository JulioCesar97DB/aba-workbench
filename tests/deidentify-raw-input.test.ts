import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { Deidentifier, DeidentifyThread, looksRawOrEncoded, RawInputError, reidentify, type ClientSheet, type RawReason } from "../src/main/deidentify/index.ts";

/*
 * The input boundary (the owner's decision of 2026-11-29, review round 16, part 2): text that looks raw or encoded is refused
 * whole and nothing of it is sent. Every markup and encoding attempt of round 16 (M1 to M6) and of the earlier rounds is refused,
 * not decoded; her pasted text, her sections, the case map's and the plan's JSON, PDF text and the app's own text never are.
 * Invented data only: the review rounds' own sheets and attempts.
 */

// A path on every system ("D:\\a\\..." on Windows, not "/D:/a/...").
const ROOT = fileURLToPath(new URL("..", import.meta.url));
// Git's file list without a shell, so it runs where cmd.exe is not on the path (the Windows runners).
const gitFiles = (...args: string[]) => execFileSync("git", ["ls-files", ...args], { cwd: ROOT }).toString().trim().split(/\r?\n/u);
const TODAY = new Date("2026-11-29T12:00:00Z");
const U = "\\" + "u";
const SHEET: ClientSheet = {
  client: { firstName: "Anaëlle Carolina", lastName: "Delmas Saint-Fleur", nicknames: ["Nana"], dateOfBirth: "2020-09-07" },
  caregivers: [{ firstName: "Rosemène", lastName: "Saint-Fleur", relation: "mother" }, { firstName: "Domingo", lastName: "Delmas", relation: "father" }],
  family: [{ firstName: "Lòrvens", lastName: "Kaufman", nicknames: ["Ti Lò"], relation: "uncle" }],
  professionals: [{ firstName: "Dakota", lastName: "Mullen" }, { firstName: "Edwige", lastName: "Barton" }, { firstName: "June", lastName: "Bayley" }],
  schools: ["Coquí Ficticia Elementary"],
  addresses: ["15402 NW 7th Court, Unit 12C, Opa-locka, FL 33054"],
  phones: ["(305) 555-0193"],
  emails: ["rsaintfleur.2020@example.org"],
  ids: ["9052177341", "MRN 00862-AD"],
};

const refuses = (text: string) => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  try {
    engine.deidentify(text);
    return false;
  } catch (error) {
    if (error instanceof RawInputError) return true;
    throw error;
  }
};

test("raw input (rounds 16 and 17): every markup and encoding attempt the core would have sent is refused, not decoded", (t) => {
  const attempts = JSON.parse(readFileSync(new URL("./raw-input-attempts.json", import.meta.url), "utf8")) as Array<{ fam: string; text: string; leaked: boolean }>;
  const leaking = attempts.filter((a) => a.leaked);
  // Refused, or read and hidden: "Del\\_mas", a Markdown escape, is read as "Delmas" (review round 18, S1).
  const NAMES = ["delmas", "anaelle", "rosemene", "saintfleur", "kaufman", "lorvens", "mullen", "barton", "bayley", "9052177341", "5550193", "33054", "15402"];
  const sentWhole = (text: string) => {
    const out = new Deidentifier(SHEET, { today: TODAY }).deidentify(text).text.replace(/\[[A-Z][A-Z0-9 ]*\]/gu, " ");
    const letters = out.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    return NAMES.some((n) => letters.includes(n));
  };
  const sent = leaking.filter((a) => !refuses(a.text) && sentWhole(a.text)).map((a) => a.fam + " " + JSON.stringify(a.text));
  const refused = attempts.filter((a) => refuses(a.text)).length;
  t.diagnostic(attempts.length + " markup and encoding attempts of rounds 16 (R1 to R5) and 17, " + leaking.length + " that leaked before the boundary; " + refused + " refused now, " + sent.length + " of the leaking ones still sent");
  assert.deepEqual(sent, []);
  // What is not refused is ordinary text the core reads (PDF text with "?" for a lost letter, a table row, a list): it restores.
  for (const { text } of attempts.filter((a) => !refuses(a.text))) {
    const engine = new Deidentifier(SHEET, { today: TODAY });
    assert.equal(reidentify(engine.deidentify(text).text, engine.map).text, text, text);
  }
});

test("raw input: the earlier rounds' markup families are refused at every split; a name in angle brackets is not markup", (t) => {
  const wrappers: Array<[string, string]> = [
    ['<span class="ff2">', "</span>"], ['<b style="font-weight:700">', "</b>"], ['<font face="Arial">', "</font>"], ['<sup class="s">', "</sup>"], ["<b>", "</b>"], ["<i>", "</i>"],
    ['<span lang="FR">', "</span>"], ["<nobr>", "</nobr>"], ["<kbd>", "</kbd>"], ["<o:p>", "</o:p>"], ["</w:t></w:r><w:r><w:t>", ""], ["<!-- x -->", ""], ["<br>", ""],
    ["&lt;b&gt;", "&lt;/b&gt;"], ["&amp;lt;b&amp;gt;", "&amp;lt;/b&amp;gt;"], ["&shy;", ""], ["&#173;", ""], ["{\\b ", "}"], ["\\cf2 ", ""], ["**", "**"], ["*", "*"], ["~", "~"], ["==", "=="],
  ];
  const values = ["Delmas", "Anaëlle", "Rosemène", "Kaufman", "Barton"];
  let count = 0;
  const sent: string[] = [];
  for (const [open, close] of wrappers) for (const value of values) for (let k = 1; k < value.length - 1; k++) {
    const text = "Notes: " + value.slice(0, k) + open + value.slice(k, k + 2) + close + value.slice(k + 2) + " was seen.";
    count++;
    if (!refuses(text)) sent.push(text);
  }
  const attributes = [
    '<td title="Anaëlle Delmas">x</td>', '<img alt="Anaëlle Delmas">', '<span data-name="Rosemène Saint-Fleur">mom</span>', "<!-- Anaëlle Delmas -->", '{"html":"<span class=\\"x\\">Del</span>mas"}',
    '{"note":"Del' + U + "003cb" + U + '003emas"}', "Ana&eacute;lle", "Ana&#235;lle", "Ana&euml;lle Delmas", "Rosem\\'e8ne Saint-Fleur", "Ana=C3=ABlle", "=?UTF-8?Q?Ana=C3=ABlle?=", "Ana%C3%ABlle",
    "AnaÃ«lle Delmas", "Nad\\xe8ge", "J" + U + "00e9r" + U + "00e9mie Dixon",
  ];
  for (const text of attributes) {
    count++;
    if (!refuses(text)) sent.push(text);
  }
  t.diagnostic(count + " markup and encoded forms, " + sent.length + " not refused");
  assert.deepEqual(sent.slice(0, 20), []);
  // Angle brackets around a name are how mail and forms mark it: read, and the name hidden.
  for (const text of ["To: <Rosemène Saint-Fleur>", "<Delmas>", "Signed: <Edwige Barton>", "cc: <Barton>, <Mullen>"]) {
    assert.equal(refuses(text), false, text);
    assert.doesNotMatch(new Deidentifier(SHEET, { today: TODAY }).deidentify(text).text, /Rosem|Delmas|Barton|Mullen/u, text);
  }
});

test("raw input: each reason has its code, for the screen", () => {
  const samples: Array<[string, RawReason]> = [
    ['Del<span class="x">mas</span>', "html-markup"], ["<w:t>Del</w:t>", "html-markup"], ["Ana&euml;lle", "html-reference"], ["Nad&#232;ge", "html-reference"],
    ['{"html":"<span class=\\"x\\">Del</span>"}', "html-in-json"], ["{\\rtf1\\ansi Delmas}", "rtf"], ["Rosem\\'e8ne", "rtf"], ["Ana=C3=ABlle", "quoted-printable"],
    ["=?UTF-8?B?QW5hw6tsbGUgRGVsbWFz?=", "mime-encoded-word"], ["QW5hw6tsbGUgRGVsbWFzIFNhaW50LUZsZXVyIGJvcm4gMjAyMC0wOS0wNyBpbiBNaWFtaQ==", "base64"],
    ["https://x.example/?n=Ana%EBlle", "percent-encoding"], ["Nad\\xe8ge", "escape-sequence"], ["AnaÃ«lle", "mojibake"], ["Del**mas", "markup-in-word"],
  ];
  for (const [text, reason] of samples) {
    const check = looksRawOrEncoded(text);
    assert.ok(check.reasons.includes(reason), text + " -> " + check.reasons.join(","));
    assert.ok(check.samples[reason], text);
  }
});

test("raw input fails closed: nothing is sent, no placeholder is made, and the next text goes on, in process and in the thread", async () => {
  const engine = new Deidentifier(SHEET, { today: TODAY });
  const before = engine.map.entries.length;
  assert.throws(() => engine.deidentify('Client: Del<span class="x">mas</span> Saint-Fleur, DOB 09/07/2020'), (error: unknown) => error instanceof RawInputError && error.code === "raw-input" && error.reasons.includes("html-markup"));
  assert.equal(engine.map.entries.length, before);
  assert.equal(engine.deidentify("Anaëlle Delmas came.").text.includes("Delmas"), false);
  const thread = new DeidentifyThread(SHEET, { today: TODAY }, new URL("../src/main/deidentify/thread.ts", import.meta.url));
  try {
    await assert.rejects(thread.deidentify("Ana=C3=ABlle Delmas"), (error: unknown) => error instanceof RawInputError && error.reasons.includes("quoted-printable"));
    assert.equal(thread.state, "idle");
    assert.equal((await thread.deidentify("Anaëlle Delmas came.")).text.includes("Delmas"), false);
  } finally {
    await thread.close();
  }
});

test("raw input: 0 false positives on every fixture, rule, eval file, the app's own text and the earlier rounds' realistic inputs", (t) => {
  const flagged: string[] = [];
  let texts = 0;
  const check = (where: string, text: string) => {
    texts++;
    const result = looksRawOrEncoded(text);
    if (result.raw) flagged.push(where + " " + JSON.stringify(result.samples));
  };
  const files = gitFiles("rules", "fixtures", "eval/baselines", "eval/RUBRIC.md").filter((f) => /\.(md|json|txt)$/u.test(f));
  for (const f of files) {
    const text = readFileSync(ROOT + f, "utf8");
    check(f, text);
    for (const line of text.split("\n")) check(f, line);
    if (f.endsWith(".json")) {
      const walk = (value: unknown, at: string) => {
        if (typeof value === "string") check(f + at, value);
        else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, at + "." + k);
      };
      walk(JSON.parse(text), "");
    }
  }
  // The app's text: every string and template literal outside the core; a regular expression's source and the HTML the app writes
  // for a browser or the clipboard (the OAuth callback page, "Copy for ABA Matrix") are not text it sends.
  const regexSource = /\\[pbsdwSDW]|\(\?[:=!<]|\[\^/u;
  const htmlOutput = new Set(["src/main/oauth-callback.ts", "src/shared/section-text.ts"]);
  const sources = gitFiles("src", "e2e/plan-fixture.ts").filter((f) => /\.tsx?$/u.test(f) && !/^src\/main\/(?:deidentify|pdf-text)\//u.test(f) && !htmlOutput.has(f));
  for (const f of sources) {
    const source = ts.createSourceFile(f, readFileSync(ROOT + f, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (!regexSource.test(node.text)) check(f, node.text);
      } else if (ts.isTemplateExpression(node)) check(f, node.head.text + node.templateSpans.map((s) => " x " + s.literal.text).join(""));
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const corpus = JSON.parse(readFileSync(new URL("./raw-input-corpus.json", import.meta.url), "utf8")) as string[];
  for (const text of corpus) check("corpus", text);
  // Her usual text: accents, Markdown, PDF tables, markers, the app's prompt tags, JSON.
  for (const text of [
    "Mère: Rosemène Saint-Fleur. Li fèt 7 septanm 2020; li renmen jwe ak sè l.", "La niña llegó con su abuela; señaló el baño (5/10).", "Élève de maternelle, très à l'aise.",
    "**Background Information**\n\n- Anaëlle lives with her mother.\n- *Note:* see the plan.", "| Domain | Score | Level |\n| --- | --- | --- |\n| Communication | 72 | Low |",
    "Communication | 23 | 62 | Low", "[CHECK: DOB?] [MISSING: Medicaid ID]", '<section id="background" title="Background Information">\nText.\n</section>', '<source id="s1" title="CDE">',
    '{"facts":[{"id":"f1","text":"Mother reports 3 tantrums a day (\\"más o menos\\")","refs":[{"source":"s1","quote":"3 tantrums"}]}]}', "IQ=85, SS=90; T = 32; 50% of trials; 3/14 correct; x^2",
    "C:\\Cases\\2026\\notes.docx", "nadege_pl_2021@example.net, ana_paz_cde.pdf, @ana_paz", "AT&T, R&D, Johnson & Johnson", "Session 1: 10:00–10:45 a.m.",
  ]) check("usual", text);
  t.diagnostic(files.length + " files, " + sources.length + " source files, " + corpus.length + " earlier inputs: " + texts + " texts, " + flagged.length + " flagged");
  assert.deepEqual(flagged.slice(0, 20), []);
});
