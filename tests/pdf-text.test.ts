import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIMITS, extractPdfText, NO_TEXT_NOTE, PdfReadError, type PdfReader } from "../src/main/pdf-text/extract.ts";
import { layoutPage, pageText, type TextPiece } from "../src/main/pdf-text/layout.ts";

// Invented values only.

/** A piece of text at x, baseline y, 10.5 points high, about 5.5 points per character. */
function at(str: string, x: number, y: number, height = 10.5): TextPiece {
  return { str, x, y, width: str.length * 5.5, height };
}

test("layout: a table row stays on one line when a cell wraps, cells joined by |", () => {
  const pieces = [
    at("Domain", 58, 530), at("Standard score", 200, 530), at("Percentile rank", 300, 536), at("rank note", 300, 524),
    at("Communication", 58, 505), at("62", 200, 505), at("1", 300, 505),
    // A wrapped first cell with the other cells centred between its lines.
    at("Adaptive Behavior", 58, 486), at("Composite", 58, 474), at("66", 200, 480), at("1", 300, 480),
    // A three-line cell: the other cells sit on its middle line.
    at("Maladaptive", 58, 455), at("Behavior", 58, 443), at("Index", 58, 431), at("20", 200, 443), at("Elevated", 300, 443),
  ];
  assert.equal(
    pageText(pieces),
    ["Domain | Standard score | Percentile rank rank note", "Communication | 62 | 1", "Adaptive Behavior Composite | 66 | 1", "Maladaptive Behavior Index | 20 | Elevated"].join("\n"),
  );
});

test("layout: label and value pairs, paragraphs joined, blocks separated, reading order top to bottom", () => {
  const pieces = [
    at("Examinee", 53, 700), at(" ", 102, 700), at("Pablo Desconocido", 305, 700),
    at("Respondent", 53, 685), at("Marta Inexistente (mother)", 305, 685),
    // Pieces given out of order still read top to bottom, left to right.
    at("line of a note that wraps", 53, 600), at("The first", 53, 612), at("onto a third one.", 53, 588),
    at("Score", 53, 540, 9), at("note", 85, 540, 9),
  ];
  assert.equal(pageText(pieces), "Examinee | Pablo Desconocido\nRespondent | Marta Inexistente (mother)\n\nThe first line of a note that wraps onto a third one.\n\nScore note");
});

test("layout: letter-spaced text is joined back into words and flagged for review", () => {
  // "6 Tc" spacing: each word one piece with a space between letters; words farther apart.
  const words = [["L u c i a", 72, 53], ["F i c t i c i o", 140, 79], ["i s", 235, 15], ["h e r e", 265, 41]] as const;
  const spaced = layoutPage(words.map(([str, x, width]) => ({ str, x, y: 650, width, height: 12 })));
  assert.equal(spaced.text, "Lucia Ficticio is here");
  assert.equal(spaced.needsReview, true);
  // One glyph at a time, 12 points apart: kept letter-spaced (the de-identifier reads it: deidentify-adversarial.ts), and flagged.
  const glyphs = [..."Mateo"].map((ch, i) => ({ str: ch, x: 200 + i * 12, y: 700, width: 6, height: 12 }));
  glyphs.push(...[..."Ficticio"].map((ch, i) => ({ str: ch, x: 272 + i * 12, y: 700, width: 6, height: 12 })));
  assert.deepEqual(layoutPage(glyphs), { text: "M a t e o | F i c t i c i o", needsReview: true });
  assert.equal(layoutPage([at("Ordinary text on a page with nothing odd about it at all.", 53, 700)]).needsReview, false);
});

test("layout: ligatures and odd spacing are normalized", () => {
  assert.equal(pageText([at("ﬁne motor", 53, 700), at("  skills  ", 103, 700)]), "fine motor skills");
});

function fakeReader(pages: TextPiece[][], options: { fail?: PdfReadError | Error; delayMs?: number } = {}): PdfReader & { closed: number } {
  const reader = {
    closed: 0,
    async open() {
      if (options.fail) throw options.fail;
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      return {
        pageCount: pages.length,
        page: async (n: number, maxCharacters: number) => {
          if (pages[n - 1].reduce((sum, p) => sum + p.str.length, 0) > maxCharacters) throw new PdfReadError("too-large");
          return pages[n - 1];
        },
        close: async () => {
          reader.closed++;
        },
      };
    },
  };
  return reader;
}

const PDF = new TextEncoder().encode("%PDF-1.7 invented");
const textPage = [at("Communication standard score 62, percentile 1.", 53, 700)];

test("extract: pages marked, a page without text marked and listed", async () => {
  const reader = fakeReader([textPage, [], [at("12", 300, 40)]]);
  const result = await extractPdfText(PDF, reader);
  assert.deepEqual(result, {
    status: "text",
    pageCount: 3,
    pagesWithoutText: [2, 3],
    pagesNeedingReview: [],
    text: `--- Page 1 of 3 ---\nCommunication standard score 62, percentile 1.\n\n--- Page 2 of 3 ---\n${NO_TEXT_NOTE}\n\n--- Page 3 of 3 ---\n${NO_TEXT_NOTE}`,
  });
  assert.equal(reader.closed, 1);
});

test("extract: a scan (no page with text) and a page of unreadable glyphs", async () => {
  assert.deepEqual(await extractPdfText(PDF, fakeReader([[], [at("Page 2", 300, 40)]])), { status: "no-text", pageCount: 2 });
  const garbled = [at("\u{E001}\u{E002}\u{E003}\u{E004} \u{E005}\u{E006}\u{E007}\u{E008}\u{E009} \u{E00A}\u{E00B}\u{E00C}\u{E00D}\u{E00E}\u{E00F}\u{E010}\u{E011}\u{E012}\u{E013}\u{E014}\u{E015} ab12", 53, 700)];
  assert.deepEqual(await extractPdfText(PDF, fakeReader([garbled])), { status: "no-text", pageCount: 1 });
});

test("extract: unreadable files say why", async () => {
  assert.deepEqual(await extractPdfText(new TextEncoder().encode("PK zip file"), fakeReader([textPage])), { status: "unreadable", reason: "not-a-pdf" });
  assert.deepEqual(await extractPdfText(PDF, fakeReader([], { fail: new PdfReadError("password") })), { status: "unreadable", reason: "password" });
  assert.deepEqual(await extractPdfText(PDF, fakeReader([], { fail: new Error("bad xref") })), { status: "unreadable", reason: "damaged" });
  const many = fakeReader([textPage, textPage, textPage]);
  assert.deepEqual(await extractPdfText(PDF, many, { ...DEFAULT_LIMITS, maxPages: 2 }), { status: "unreadable", reason: "too-many-pages" });
  assert.equal(many.closed, 1);
  assert.deepEqual(await extractPdfText(PDF, fakeReader([textPage], { delayMs: 200 }), { ...DEFAULT_LIMITS, timeoutMs: 20 }), { status: "unreadable", reason: "timed-out" });
  // Too many bytes, too much text on a page, too much text in all.
  assert.deepEqual(await extractPdfText(PDF, fakeReader([textPage]), { ...DEFAULT_LIMITS, maxBytes: 5 }), { status: "unreadable", reason: "too-large" });
  assert.deepEqual(await extractPdfText(PDF, fakeReader([textPage]), { ...DEFAULT_LIMITS, maxPageCharacters: 10 }), { status: "unreadable", reason: "too-large" });
  const long = [at("x".repeat(60), 53, 700)];
  assert.deepEqual(await extractPdfText(PDF, fakeReader([long, long, long]), { ...DEFAULT_LIMITS, maxCharacters: 150 }), { status: "unreadable", reason: "too-large" });
});

test("layout: a page in two columns of prose is read column by column; a label and its value, and a table, are not (review e of the fixed set)", () => {
  // Two columns of prose, 12 points apart, the right one at x = 320: each column's lines are read in order, not across.
  const left = ["The family lives in an invented apartment,", "on the second floor near the park, Apt", "3C, where the child sleeps in his own room", "and plays with his sister after school."];
  const right = ["Right column text about something else", "that a reader should read on its own,", "after the left column is done, in the", "order its lines were written in."];
  const pieces: TextPiece[] = [];
  left.forEach((line, i) => pieces.push(at(line, 50, 700 - 12 * i)));
  right.forEach((line, i) => pieces.push(at(line, 320, 700 - 12 * i)));
  assert.equal(pageText(pieces), left.join(" ") + "\n\n" + right.join(" "));
  // Labels and their values on a form: still one line each.
  const form = [at("Examinee", 53, 700), at("Pablo Desconocido", 305, 700), at("Respondent", 53, 685), at("Marta Inexistente (mother)", 305, 685), at("Interview date", 53, 670), at("10/02/2026", 305, 670)];
  assert.equal(pageText(form), "Examinee | Pablo Desconocido\nRespondent | Marta Inexistente (mother)\nInterview date | 10/02/2026");
  // A table of three columns: still one row per line.
  const table = [at("Communication", 58, 505), at("62", 200, 505), at("1", 300, 505), at("Socialization", 58, 490), at("64", 200, 490), at("2", 300, 490), at("Motor Skills", 58, 475), at("82", 200, 475), at("12", 300, 475)];
  assert.equal(pageText(table), "Communication | 62 | 1\nSocialization | 64 | 2\nMotor Skills | 82 | 12");
});

test("layout: a two-cell table with prose in both cells (behavior and definition, goal and status, domain and descriptor, antecedent and behavior) keeps its rows (review round 2 of PR 3, R2-M1)", () => {
  // Each row: the left cell, and the right cell's lines (a definition may wrap). Lines 12 points apart, rows too: the hardest case.
  const table = (rows: Array<[string, string[]]>, rightX = 330, leftX = 58) => {
    const pieces: TextPiece[] = [];
    let y = 700;
    for (const [label, right] of rows) {
      pieces.push(at(label, leftX, y));
      right.forEach((line, i) => pieces.push(at(line, rightX, y - 12 * i)));
      y -= 12 * right.length;
    }
    return pieces;
  };
  const cases: Array<Array<[string, string[]]>> = [
    [
      ["Physical aggression toward peers", ["Hitting, kicking or pushing another person", "with any part of the body"]],
      ["Elopement from the classroom", ["Leaving the assigned area without permission", "for more than five seconds"]],
      ["Property destruction during work", ["Throwing, tearing or breaking materials", "that belong to the school or to others"]],
      ["Verbal protest when asked to work", ["Screaming or saying no more than twice", "within one minute of an instruction"]],
    ],
    // Definitions that end with a full stop and wrap: a capital after a full stop, as in prose, but no row goes on in lowercase.
    [
      ["Physical aggression toward peers", ["Hitting, kicking or pushing another person", "with any part of the body."]],
      ["Elopement from the classroom", ["Leaving the assigned area without permission", "for more than five seconds."]],
      ["Property destruction during work", ["Throwing, tearing or breaking materials", "that belong to the school or to others."]],
    ],
    [
      ["Requests items with two-word phrases", ["Mastered in three consecutive sessions"]],
      ["Follows two-step instructions at home", ["Emerging with partial physical prompts"]],
      ["Waits for a preferred item for one minute", ["Not yet introduced in the current plan"]],
      ["Greets peers when entering the classroom", ["Maintained at follow-up after two weeks"]],
    ],
    [
      ["Pide objetos con frases de dos palabras", ["Dominado en tres sesiones consecutivas"]],
      ["Sigue instrucciones de dos pasos en casa", ["En progreso con ayuda física parcial"]],
      ["Espera un objeto preferido durante un minuto", ["Todavía no se introduce en el plan actual"]],
    ],
    [
      ["Communication domain of the scale", ["Moderately low adaptive level for age"]],
      ["Daily Living Skills domain of the scale", ["Low adaptive level for his age group"]],
      ["Socialization domain of the scale", ["Moderately low adaptive level for age"]],
    ],
    [
      ["Antecedent", ["Behavior"]],
      ["Asked to put the tablet away for dinner", ["Cries and drops to the floor for minutes"]],
      ["Told to wait while the parent is on the phone", ["Pulls the parent's arm and screams loudly"]],
      ["Given a math worksheet with ten problems", ["Tears the worksheet and pushes the desk"]],
    ],
  ];
  for (const rows of cases) {
    const text = pageText(table(rows));
    assert.doesNotMatch(text, /\n\n/u, rows[0][0]);
    for (const [label, right] of rows) assert.ok(text.includes(label + " | " + right[0]), rows[0][0] + ": " + label + " in " + JSON.stringify(text));
  }
});

test("layout: a two-cell score table (scale and T-score, item and score, domain and standard score) is never read as two columns (review round 1 of PR 3, M1)", () => {
  const table = (rows: Array<[string, string]>, scoreX = 340) => rows.flatMap(([label, score], i) => [at(label, 58, 700 - 14 * i), at(score, scoreX, 700 - 14 * i)]);
  const cases: Array<Array<[string, string]>> = [
    [["Scale", "T-Score"], ["Hyperactivity (Externalizing Problems)", "72"], ["Aggression (Externalizing Problems)", "58"], ["Anxiety (Internalizing Problems)", "49"], ["Depression (Internalizing Problems)", "51"], ["Atypicality (Behavioral Symptoms Index)", "81"]],
    [["1. Listens to a story for at least 5 minutes", "0"], ["2. Says the names of at least three friends", "1"], ["3. Follows a rule in a simple game with others", "2"], ["4. Uses words to ask for help from an adult", "0"], ["5. Points to a body part when it is named", "1"]],
    [["Communication Domain Standard Score", "62"], ["Daily Living Skills Domain Standard Score", "70"], ["Socialization Domain Standard Score", "64"], ["Adaptive Behavior Composite Standard Score", "66"]],
    [["Item", "Rating"], ["Bangs head or other body parts against objects", "Often"], ["Runs away or wanders off from caregivers", "Often"], ["Eats or drinks things that are not food", "Sometimes"]],
  ];
  for (const rows of cases) assert.equal(pageText(table(rows)), rows.map(([label, score]) => label + " | " + score).join("\n"), rows[0][0]);
});
