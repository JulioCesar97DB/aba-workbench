import assert from "node:assert/strict";
import { test } from "node:test";
import { newCaseData } from "../src/main/case-file.ts";
import { addMapItem, parseItemInput } from "../src/main/case-map.ts";
import { htmlToText } from "../src/main/docx-text/html-text.ts";
import { readPaste, rowIsShort, tableFromLines, tableFromTabs, tablesFromHtml, tablesFromPipes, wasCut } from "../src/shared/table-import.ts";
import { buildItem, functionsIn, guessColumns, IGNORE, IMPORT_PARTS, onlyFunctionNames, rowHasContent, vocabularyOf } from "../src/renderer/src/case-map/table-fields.ts";

/*
 * "Paste or import your table" (item 153, PR 1): the clipboard's shapes read into rows in the app, with no AI, and each row
 * turned into the same input as an item she types. Every table here is invented.
 */

const behaviors = vocabularyOf("behaviors");

test("tables: Word's HTML, with its conditional comments, styles and paragraphs in cells", () => {
  const html = [
    "<html xmlns:o='urn:schemas-microsoft-com:office:office'><head><style>p.MsoNormal{margin:0}</style><!--[if gte mso 9]><xml><o:OfficeDocumentSettings/></xml><![endif]--></head>",
    "<body><!--StartFragment--><table class=MsoTableGrid border=1 cellspacing=0>",
    "<tr><td width=120 valign=top><p class=MsoNormal><b>Behavior<o:p></o:p></b></p></td><td><p class=MsoNormal><b>Operational definition</b></p></td><td><p class=MsoNormal>Function</p></td><td><p class=MsoNormal>Baseline</p></td></tr>",
    "<tr><td><p class=MsoNormal>Physical aggression</p></td><td><p class=MsoNormal>Any instance of the client hitting,\r\nkicking or pushing another person.</p><p class=MsoNormal>Excludes high fives.</p></td><td><p class=MsoNormal>Escape&nbsp;/ Attention</p></td><td><p class=MsoNormal>4 per day</p></td></tr>",
    "<tr><td><p class=MsoNormal>Elopement</p></td><td><p class=MsoNormal>Leaving the assigned area by more than 3&nbsp;feet without permission.</p></td><td><p class=MsoNormal><![if !supportLists]>Tangibles<![endif]></p></td><td><p class=MsoNormal>2 per day</p></td></tr>",
    "</table><!--EndFragment--></body></html>",
  ].join("");
  const reading = readPaste({ html, text: "ignored" }, behaviors);
  assert.equal(reading.shape, "html");
  assert.equal(reading.tables.length, 1);
  assert.equal(reading.tables[0].header, true);
  assert.deepEqual(reading.tables[0].rows, [
    ["Behavior", "Operational definition", "Function", "Baseline"],
    ["Physical aggression", "Any instance of the client hitting, kicking or pushing another person.\nExcludes high fives.", "Escape / Attention", "4 per day"],
    ["Elopement", "Leaving the assigned area by more than 3 feet without permission.", "Tangibles", "2 per day"],
  ]);
});

test("tables: Excel's HTML, a line break in a cell, a merged cell over two rows, and an empty column dropped", () => {
  const html =
    "<google-sheets-html-origin><table><tbody>" +
    "<tr><td>Target</td><td>Function</td><td></td><td>Frequency</td></tr>" +
    "<tr><td>Spitting</td><td rowspan=2>Attention</td><td></td><td>6</td></tr>" +
    "<tr><td>Screaming<br style='mso-data-placement:same-cell'>(above conversational level)</td><td></td><td>10</td></tr>" +
    "<tr><td colspan=2>Notes: invented</td><td></td><td></td></tr>" +
    "</tbody></table>";
  assert.deepEqual(tablesFromHtml(html), [
    [
      ["Target", "Function", "Frequency"],
      ["Spitting", "Attention", "6"],
      ["Screaming\n(above conversational level)", "Attention", "10"],
      ["Notes: invented", "", ""],
    ],
  ]);
});

test("tables: Google Docs' HTML, and a table inside a cell read into that cell", () => {
  const html =
    '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><div dir="ltr"><table style="border:none"><colgroup><col width="200"></colgroup><tbody>' +
    '<tr style="height:0pt"><td><p dir="ltr"><span>Skill</span></p></td><td><p dir="ltr"><span>Domain</span></p></td><td><p><span>Score</span></p></td></tr>' +
    "<tr><td><p><span>Requesting with 2-word phrases</span></p></td><td><p><span>Communication</span></p></td><td><table><tr><td>Raw</td><td>12</td></tr><tr><td>Scaled</td><td>7</td></tr></table></td></tr>" +
    "</tbody></table></div></b>";
  const tables = tablesFromHtml(html);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0][0], ["Skill", "Domain", "Score"]);
  assert.equal(tables[0][1][0], "Requesting with 2-word phrases");
  assert.equal(tables[0][1][2], "Raw / 12\nScaled / 7");
});

test("tables: tab-separated text from Excel, with quoted cells that hold line breaks and quotes", () => {
  const text = 'Behavior\tDefinition\tMeasurement\r\nTantrum\t"Crying and falling to the floor.\nLasts 10 s or more."\tDuration\r\n"Self-""injury"""\tHitting own head with an open hand\tFrequency\r\n';
  assert.deepEqual(tableFromTabs(text), [
    ["Behavior", "Definition", "Measurement"],
    ["Tantrum", "Crying and falling to the floor.\nLasts 10 s or more.", "Duration"],
    ['Self-"injury"', "Hitting own head with an open hand", "Frequency"],
  ]);
  const reading = readPaste({ text }, behaviors);
  assert.equal(reading.shape, "tabs");
  assert.equal(reading.tables[0].header, true);
});

test("tables: a table copied from a web page in Chrome (ABA Matrix): tabs, no quotes, an empty cell kept in place", () => {
  const text = "Target Behavior\tTopography\tBaseline\nNon-compliance\tRefusing, ignoring\t5 per session\nProperty destruction\t\t1 per week\n";
  const reading = readPaste({ html: "<div><span>no table here</span></div>", text }, behaviors);
  assert.equal(reading.shape, "tabs");
  assert.deepEqual(reading.tables[0].rows[2], ["Property destruction", "", "1 per week"]);
});

test("tables: a PDF viewer's lines, one column name per line and cells wrapped over several lines", () => {
  const text = [
    "Behavior",
    "Operational Definition",
    "Function",
    "Baseline",
    "Aggression",
    "Hitting, kicking or biting another",
    "person with enough force to leave",
    "a mark.",
    "Escape",
    "5 per day",
    "Elopement",
    "Leaving the assigned area without",
    "permission by more than 3 feet.",
    "Escape, Tangibles",
    "2 per day",
  ].join("\r\n");
  const reading = readPaste({ text }, behaviors);
  assert.equal(reading.shape, "lines");
  assert.deepEqual(reading.columns, { count: 4, fromHeader: true });
  assert.deepEqual(reading.tables[0].rows, [
    ["Behavior", "Operational Definition", "Function", "Baseline"],
    ["Aggression", "Hitting, kicking or biting another person with enough force to leave a mark.", "Escape", "5 per day"],
    ["Elopement", "Leaving the assigned area without permission by more than 3 feet.", "Escape, Tangibles", "2 per day"],
  ]);
});

test("tables: a PDF viewer's lines with the column names on one line, and rows grouped again with another column count", () => {
  const text = ["Behavior Definition Measurement", "Tantrum", "Crying and screaming for 10 s or", "more.", "Duration", "Mouthing", "Putting non-food items past the lips.", "Frequency"].join("\n");
  const reading = readPaste({ text }, behaviors);
  assert.deepEqual(reading.tables[0].rows, [
    ["Behavior", "Definition", "Measurement"],
    ["Tantrum", "Crying and screaming for 10 s or more.", "Duration"],
    ["Mouthing", "Putting non-food items past the lips.", "Frequency"],
  ]);
  // The same lines, read as two columns when she says so: the column names line still leads.
  const two = readPaste({ text }, behaviors, 2);
  assert.equal(two.columns?.count, 2);
  assert.equal(two.columns?.fromHeader, false);
});

test("tables: lines with no column names are grouped in two columns by default, and the same lines always give the same rows", () => {
  const lines = ["Hand flapping", "Moving both hands up and down at the wrist.", "Whining", "a high-pitched voice", "while asking for items."];
  const first = tableFromLines(lines, ["name", "text"]);
  assert.deepEqual(first, [
    ["Hand flapping", "Moving both hands up and down at the wrist."],
    ["Whining", "a high-pitched voice while asking for items."],
  ]);
  assert.deepEqual(tableFromLines(lines, ["name", "text"]), first);
  assert.deepEqual(tableFromLines(["Only one"], ["name", "text", "text"]), [["Only one", "", ""]]);
});

test("tables: spaced columns from a PDF viewer that keeps runs of spaces", () => {
  const text = "Strength      Setting\nPuzzles      Home\nSinging songs      School\n";
  const reading = readPaste({ text }, vocabularyOf("strengths"));
  assert.equal(reading.shape, "tabs");
  assert.deepEqual(reading.tables[0].rows, [
    ["Strength", "Setting"],
    ["Puzzles", "Home"],
    ["Singing songs", "School"],
  ]);
});

test("tables: the tables the Word reader keeps in a document's text (\" | \" rows), found among its paragraphs", () => {
  const html =
    "<h2>Behaviors</h2><p>The table below is invented.</p><table><tr><td><p>Behavior</p></td><td><p>Definition</p></td><td><p>Function</p></td></tr>" +
    "<tr><td><p>Crying</p></td><td><p>Tears with vocalization.</p><p>Lasts 5 s.</p></td><td></td></tr>" +
    "<tr><td><p>Biting</p></td><td><p>Closing teeth on skin.</p></td><td><p>Sensory</p></td></tr></table><p>After the table.</p>" +
    "<table><tr><td>Skill</td><td>Score</td></tr><tr><td>Imitation</td><td>3</td></tr></table>";
  const text = htmlToText(html);
  const tables = tablesFromPipes(text);
  assert.equal(tables.length, 2);
  assert.deepEqual(tables[0], [
    ["Behavior", "Definition", "Function"],
    ["Crying", "Tears with vocalization.\nLasts 5 s.", ""],
    ["Biting", "Closing teeth on skin.", "Sensory"],
  ]);
  assert.deepEqual(tables[1], [
    ["Skill", "Score"],
    ["Imitation", "3"],
  ]);
  // The PDF reader's rows read the same way.
  assert.deepEqual(tablesFromPipes("Results\nCommunication | 23 | 62\nDaily Living | 30 | 70\nEnd"), [
    [
      ["Communication", "23", "62"],
      ["Daily Living", "30", "70"],
    ],
  ]);
});

test("columns: each header goes to its field; an unknown one is left out; without names the first column is the title", () => {
  const rows = [["Behavior", "Operational Definition", "Function", "Notes", "Frequency"], ["Kicking", "Striking with the foot.", "Escape", "x", "3"]];
  assert.deepEqual(guessColumns("behaviors", rows, true), ["name", "definition", "function", IGNORE, "frequency"]);
  assert.deepEqual(guessColumns("behaviors", rows, false), ["name", IGNORE, IGNORE, IGNORE, IGNORE]);
  assert.deepEqual(guessColumns("deficits", [["Domain", "Skill", "Score", "Percentile"]], true), ["area", "area", "score", "percentile"]);
  assert.equal(rowHasContent(["Behavior", "Operational Definition"], ["name", "definition"], ["Behavior", "Operational Definition"]), false);
});

test("functions: her five, named as she writes them, in her order", () => {
  assert.deepEqual(functionsIn("Escape / Attention"), ["escape", "attention"]);
  assert.deepEqual(functionsIn("Access to tangibles; avoidance of demands"), ["tangibles", "escape"]);
  assert.deepEqual(functionsIn("Automatic (sensory)"), ["automatic"]);
  assert.deepEqual(functionsIn("unclear"), []);
});

test("items: a row becomes the input of an item she types, which the main process accepts and saves as hers", () => {
  const header = ["Behavior", "Definition", "Function", "Measurement", "Frequency", "Examples"];
  const columns = guessColumns("behaviors", [header], true);
  const built = buildItem("behaviors", ["Aggression", "Hitting another person.", "Escape, Attention", "Frequency", "4 per day", "- hits a peer\n- pushes a sibling"], columns, header);
  assert.deepEqual(built.problems, []);
  assert.equal(built.title, "Aggression");
  assert.deepEqual(built.input, {
    name: { value: "Aggression", check: null },
    definition: { value: "Hitting another person.", check: null },
    examples: [
      { value: "hits a peer", check: null },
      { value: "pushes a sibling", check: null },
    ],
    measure: { value: "frequency", check: null },
    baseline: { observations: [], other: [{ value: "Frequency: 4 per day", check: null }] },
    function: { primary: ["escape", "attention"], secondary: [], evidence: [], reasoning: null, check: null },
  });
  parseItemInput("behaviors", "items", built.input);
  const data = newCaseData({ id: "3f0c1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b", label: "Invented import case", clientAge: null, now: new Date("2026-12-04T10:00:00.000Z") });
  const added = addMapItem(data, "behaviors", "items", built.input, null, "2026-12-04T10:01:00.000Z");
  const item = added.data.caseMap!.parts.behaviors!.versions[0].content.items[0] as unknown as { name: { origin: string; refs: unknown[] }; function: { origin: string; primary: string[] } };
  assert.equal(item.name.origin, "her");
  assert.deepEqual(item.name.refs, [{ kind: "her" }]);
  assert.equal(item.function.origin, "her");
  assert.deepEqual(item.function.primary, ["escape", "attention"]);
});

test("items: a value past its field's limit is cut and flagged; a measure the app does not know is left empty and flagged", () => {
  const long = "x".repeat(200);
  const built = buildItem("behaviors", [long, "Weekly"], ["name", "measure"], null);
  assert.equal((built.input.name as { value: string }).value.length, 120);
  assert.deepEqual(built.problems, [
    { column: 1, kind: "unknown-choice" },
    { column: 0, kind: "cut" },
  ]);
  assert.equal(built.input.measure, undefined);
  const fn = buildItem("behaviors", ["Pica", "To be determined by the FAST"], ["name", "function"], null);
  assert.deepEqual(fn.input.function, { primary: [], secondary: [], evidence: [], reasoning: "To be determined by the FAST", check: null });
});

test("items: every importable part's rows pass the main process's check of an item's input", () => {
  const samples: Record<(typeof IMPORT_PARTS)[number], { header: string[]; row: string[] }> = {
    behaviors: { header: ["Target", "Topography", "Duration", "Intensity", "Antecedents"], row: ["Tantrum", "crying\nfalling", "5 min", "2", "Denied access"] },
    deficits: { header: ["Domain", "Instrument", "Standard score", "Percentile", "Level", "Notes"], row: ["Communication", "Vineland-3", "62", "1", "Low", "Uses single words"] },
    strengths: { header: ["Reinforcer", "Type", "Setting"], row: ["Bubbles", "Reinforcer", "Home"] },
    caregivers: { header: ["Caregiver", "Language", "Availability"], row: ["Mother", "Spanish", "Afternoons"] },
    settings: { header: ["Setting", "Type", "Observed/Reported", "Dates"], row: ["Grandmother's house", "Home", "Reported", "Weekends"] },
    risks: { header: ["Risk", "Evidence", "Level"], row: ["Runs toward the street", "Two times last month", "High"] },
  };
  for (const part of IMPORT_PARTS) {
    const { header, row } = samples[part];
    const columns = guessColumns(part, [header], true);
    assert.ok(!columns.includes(IGNORE), part + ": every column is known: " + columns.join(", "));
    const built = buildItem(part, row, columns, header);
    assert.deepEqual(built.problems, [], part);
    parseItemInput(part, "items", built.input);
  }
});

test("must-fix M1: a document's row with an empty first cell keeps its cells in their columns, and a row that lost a cell is flagged", () => {
  const html =
    "<table><tr><td><p>Behavior</p></td><td><p>Definition</p></td><td><p>Function</p></td></tr>" +
    "<tr><td></td><td><p>Kicks</p></td><td><p>Attention</p></td></tr>" +
    "<tr><td><p>Biting</p></td><td><p>Teeth on skin.</p></td><td></td></tr></table>";
  const [rows] = tablesFromPipes(htmlToText(html));
  assert.deepEqual(rows, [
    ["Behavior", "Definition", "Function"],
    ["", "Kicks", "Attention"],
    ["Biting", "Teeth on skin.", ""],
  ]);
  // A PDF row that lost an empty middle cell is shorter than the others: the preview asks her to check it.
  const [pdf] = tablesFromPipes("Behavior | Definition | Function | Measure\nAggression | Hits | Frequency\nElopement | Runs off | Escape | Frequency");
  assert.equal(rowIsShort(pdf[1], pdf), true);
  assert.equal(rowIsShort(pdf[2], pdf), false);
});

test("must-fix M2: a function cell with more than names is kept whole as the reasoning and flagged; names alone are primary", () => {
  const cell = "Escape from demands (primary); attention secondary, per ABC data in math class";
  const built = buildItem("behaviors", ["Aggression", cell], ["name", "function"], null);
  assert.deepEqual(built.input.function, { primary: [], secondary: [], evidence: [], reasoning: cell, check: null });
  assert.deepEqual(built.problems, [{ column: 1, kind: "function-text" }]);
  for (const names of ["Escape / Attention", "Access to tangibles", "Automatic (sensory)", "Escape, Tangibles", "Attention-maintained"]) assert.equal(onlyFunctionNames(names), true, names);
  assert.equal(onlyFunctionNames(cell), false);
  assert.deepEqual(buildItem("behaviors", ["Pica", "Escape / Attention"], ["name", "function"], null).input.function, { primary: ["escape", "attention"], secondary: [], evidence: [], reasoning: null, check: null });
});

test("a plain list with no column names is one column; bullets leave the names; a title cell's lines are joined by ' / '", () => {
  const reading = readPaste({ text: "• Aggression\n• Elopement\n• SIB\n• Spitting" }, behaviors);
  assert.deepEqual(reading.columns, { count: 1, fromHeader: false });
  assert.equal(reading.tables[0].rows.length, 4);
  const columns = guessColumns("behaviors", reading.tables[0].rows, false);
  assert.deepEqual(columns, ["name"]);
  assert.equal(buildItem("behaviors", reading.tables[0].rows[0], columns, null).title, "Aggression");
  assert.equal(buildItem("behaviors", ["Hitting\nKicking"], ["name"], null).title, "Hitting / Kicking");
});

test("caregivers: a Name column is left out by default, so names come in only where she chooses", () => {
  assert.deepEqual(guessColumns("caregivers", [["Name", "Relationship", "Language"]], true), [IGNORE, "role", "language"]);
});

test("limits: values past a list's 30 are flagged; a table past the readers' limits says it was not read whole", () => {
  const many = Array.from({ length: 35 }, (_, index) => "example " + (index + 1)).join("\n");
  const built = buildItem("behaviors", ["Tantrum", many], ["name", "examples"], null);
  assert.equal((built.input.examples as unknown[]).length, 30);
  assert.deepEqual(built.problems, [{ column: 1, kind: "cut" }]);
  const long = Array.from({ length: 505 }, (_, index) => "Row " + index + "\tvalue").join("\n");
  assert.equal(wasCut(tableFromTabs(long)), true);
  assert.equal(wasCut(tableFromTabs("a\tb\nc\td")), false);
});
