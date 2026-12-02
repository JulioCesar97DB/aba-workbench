import { readFileSync } from "node:fs";
import path from "node:path";
import { REPORT_SECTIONS } from "../src/shared/report-sections.ts";

/*
 * Her confirmed practice, for the section judge (judge prompt version 3; the owner's decision of 2026-12-02, T9 PR 6): the rules
 * she confirmed, read from the judging checkout's rules/. Text a draft takes from them is hers, not invented: the weekly-probe
 * maintenance of rules/sections/generalization-and-maintenance.md, the designated caregiver of rules/sections/crisis-plan.md.
 * - rules/assessment.md's kind 3 ("Her standard practice"), which lists what her questionnaire answers confirmed;
 * - every section's rules whose header says "confirmed: yes", without the frontmatter and without its "Not yet settled with the
 *   BCBA" part (not confirmed).
 * Every section's judge gets all of them, since a section may refer to what another owns. They are sent before the case's
 * sources, the same in every judge request of a run, so they are cached.
 */

export interface PracticeDocument {
  title: string;
  text: string;
}

function body(text: string): { header: string; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(text.replace(/\r\n/gu, "\n"));
  return match ? { header: match[1], body: text.replace(/\r\n/gu, "\n").slice(match[0].length) } : { header: "", body: text };
}

/** Her confirmed practice in `rulesDir`: rules/assessment.md's kind 3, then each confirmed section's rules in report order. */
export function herPractice(rulesDir: string): PracticeDocument[] {
  const out: PracticeDocument[] = [];
  const assessment = body(readFileSync(path.join(rulesDir, "assessment.md"), "utf8")).body;
  const start = assessment.indexOf("3. Her standard practice");
  const end = assessment.indexOf("\n4. Proposals", start);
  if (start < 0 || end < 0) throw new Error("rules/assessment.md has no kind 3 (Her standard practice) to give the judge.");
  out.push({ title: "what her questionnaire answers confirmed (rules/assessment.md)", text: assessment.slice(start, end).trim() });
  for (const { id } of REPORT_SECTIONS) {
    const file = path.join(rulesDir, "sections", id + ".md");
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const { header, body: rules } = body(text);
    if (!/^confirmed: yes\b/mu.test(header)) continue;
    const kept = rules.split(/\n(?=## Not yet settled)/u)[0].trim();
    out.push({ title: "the rules of " + id + " (rules/sections/" + id + ".md)", text: kept });
  }
  return out;
}
