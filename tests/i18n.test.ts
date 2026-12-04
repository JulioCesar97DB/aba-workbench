import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "../src/renderer/src/i18n/en.ts";
import { es } from "../src/renderer/src/i18n/es.ts";

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(name, value);
    else for (const [k, v] of flatten(value, name)) out.set(k, v);
  }
  return out;
}

const english = flatten(en);
const spanish = flatten(es);

test("strings: English and Spanish have exactly the same keys", () => {
  assert.deepEqual([...spanish.keys()].sort(), [...english.keys()].sort());
});

test("strings: no string is empty", () => {
  for (const [language, strings] of [["en", english], ["es", spanish]] as const) {
    for (const [key, value] of strings) assert.ok(value.trim().length > 0, `${language}: ${key} is empty`);
  }
});

test("strings: each translation keeps the same placeholders and English terms", () => {
  const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1]).sort();
  const terms = (text: string) => [...text.matchAll(/<term>(.*?)<\/term>/g)].map((match) => match[1]).sort();
  for (const [key, value] of english) {
    const translation = spanish.get(key) ?? "";
    assert.deepEqual(placeholders(translation), placeholders(value), `placeholders of ${key}`);
    // The terms inside <term></term> stay in English, so they must match word for word.
    assert.deepEqual(terms(translation), terms(value), `English terms of ${key}`);
  }
});

test("strings: US English spelling, and macOS's own name for its settings pane", () => {
  for (const [key, value] of english) {
    assert.doesNotMatch(value, /\b(recognis|organis|colour|behaviour)/i, `${key} uses US spelling`);
    assert.doesNotMatch(value, /Files and Folders/, `${key}: macOS calls the pane "Files & Folders"`);
  }
  assert.match(en.casesFolder["not-allowed-mac"], /Files & Folders/);
  // Windows' file manager is "Explorador de archivos" in Spanish.
  assert.equal(es.casesFolder.showWindows, "Mostrar en el Explorador de archivos");
});

test("strings: say only what the app controls about where cases go", () => {
  for (const [language, strings] of [["en", english], ["es", spanish]] as const) {
    for (const [key, value] of strings) {
      assert.doesNotMatch(value, /on this computer|en esta computadora/i, `${language}: ${key} promises where the cases stay`);
    }
  }
  // Where the folder is chosen, one plain sentence says a synced folder sends the cases to that service.
  assert.match(en.settings.casesFolderSyncNote, /OneDrive, iCloud, Dropbox or Google Drive/);
  assert.match(es.settings.casesFolderSyncNote, /OneDrive, iCloud, Dropbox o Google Drive/);
  // The synced-folder warning, in the owner's words (decision 8 of the T9 plan), with tú.
  assert.equal(
    es.casesFolder.synced.replace("{{service}}", "OneDrive"),
    "Esta carpeta se sincroniza con OneDrive: los datos de tus clientes se copian a tu cuenta en la nube. Revisa si tu agencia lo permite.",
  );
  assert.match(en.settings.casesFolderBody, /sends nothing anywhere/);
});

test("strings: the only tag is <term></term>, and it is balanced", () => {
  for (const [language, strings] of [["en", english], ["es", spanish]] as const) {
    for (const [key, value] of strings) {
      const tags = [...value.matchAll(/<\/?([a-z]+)>/g)].map((match) => match[0]);
      assert.ok(tags.every((tag) => tag === "<term>" || tag === "</term>"), `${language}: ${key} has another tag`);
      assert.equal(tags.filter((tag) => tag === "<term>").length, tags.filter((tag) => tag === "</term>").length, `${language}: ${key}`);
    }
  }
});

test("dates: the hint names the date field's order, which follows the computer's region", async () => {
  const { dateFieldOrder } = await import("../src/renderer/src/format.ts");
  assert.deepEqual(dateFieldOrder("en-US"), ["month", "day", "year"]);
  assert.deepEqual(dateFieldOrder("es-MX"), ["day", "month", "year"]);
  assert.deepEqual(dateFieldOrder("en-GB"), ["day", "month", "year"]);
  assert.deepEqual(Object.keys(es.sources.dateParts).sort(), ["day", "month", "year"]);
});

test("strings: the five steps' names in the screen language (owner's decision P1)", () => {
  assert.deepEqual([es.steps.sources, es.steps.caseMap, es.steps.plan, es.steps.report, es.steps.review], ["Documentos", "Mapa del caso", "Plan", "Informe", "Revisión y copia"]);
  assert.deepEqual([en.steps.sources, en.steps.caseMap, en.steps.plan, en.steps.report, en.steps.review], ["Documents", "Case map", "Plan", "Report", "Review and copy"]);
  // "Fuentes" was a researcher's word (audit U16): the screens say "documentos".
  for (const [key, value] of spanish) {
    if (key.startsWith("caseMap.")) continue; // the case map's own strings belong to its pull requests
    assert.doesNotMatch(value, /\bfuentes?\b/i, `es: ${key}`);
  }
});

test("strings: Settings says what the AI does and when anything is sent (audit U12), no longer that drafting comes later", () => {
  assert.equal(es.connections.intro, "La IA redacta el mapa del caso y las secciones. Solo se le envía algo cuando tú lo pides. Conecta una; ChatGPT es la habitual.");
  assert.equal(en.connections.intro, "The AI drafts the case map and the sections. Nothing is sent unless you ask. Connect one; ChatGPT is the usual one.");
  for (const [key, value] of [...english, ...spanish]) assert.doesNotMatch(value, /later version|versión posterior/, key);
});

test("strings: the map's AI time is the parts' estimate, no longer 10 to 20 minutes, in both languages (item 153, PR 2)", () => {
  for (const strings of [en, es]) {
    assert.doesNotMatch(strings.caseMap.ai.time, /10 (to|a) 20/u);
    assert.match(strings.caseMap.ai.time, /3/u);
  }
  assert.match(en.caseMap.ai.time, /up to 3 parts at a time/);
  assert.match(es.caseMap.ai.time, /hasta 3 partes a la vez/);
});

test("strings: each part's state says what it does in both languages: N of M ready, fixing values, waiting out a limit (item 153, PR 2)", () => {
  for (const strings of [en, es]) {
    const ai = strings.caseMap.ai;
    for (const key of ["unitRepairing_one", "unitRepairing_other", "unitArrived_one", "unitArrived_other"] as const) assert.match(ai[key], /\{\{count\}\}/u, key);
    assert.match(ai.readyCount, /\{\{ready\}\}[\s\S]*\{\{total\}\}/u);
    for (const key of ["unitArrived_one", "unitArrived_other"] as const) assert.doesNotMatch(ai[key], /shown|\{\{shown\}\}|pas[óa]/u, key);
  }
  assert.equal(en.caseMap.ai.draft, "Draft the whole map with the AI");
  assert.equal(en.caseMap.ai.part, "Propose this part with the AI");
});

test("strings: a draft that did not save says the items shown while the AI wrote were not saved, in both languages (review round 1 of case map speed, M5)", () => {
  assert.equal(en.caseMap.ai.previewsNotSaved, "The items shown while the AI wrote were not saved.");
  assert.equal(es.caseMap.ai.previewsNotSaved, "Los elementos que se vieron mientras la IA escribía no se guardaron.");
});
