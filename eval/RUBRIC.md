---
id: rubric
version: 4
updated: 2026-12-04
---

# The evaluation rubric

Every rules change passes the evaluation set before it reaches the BCBA (owner's decision, 2026-11-23). This rubric is how the set is scored. `eval/rubric.ts` holds the same rubric as data; `tests/eval-rubric.test.ts` keeps the two in step. A change to an item's meaning, its anchors, or how it is scored raises the version. Two runs are compared only when they use the same version.

**Version 4** (item 158, 2026-12-04): the attribution anchor no longer counts as unattributed a fact that only the BCBA's session notes give, written as a plain fact; the rules tell the AI never to guess a source for it (`rules/requests.md`, "What the BCBA tells you"). The wording check "the BCBA observed" became `bcba-source`, the app's own check: the BCBA as the source of any fact.

**Version 3** (the BCBA's questionnaire answers of 2026-11-27) changes:

- Three new code items: the BCBA's wording (long dashes; utilize, facilitate, leverage; "the BCBA observed" or "saw"; "hypothesized"; a severity level in any section, markers included), quoted speech, and dates and names in narrative.
- A caregiver called by a name is scored now that the BCBA has answered (no longer provisional).
- The judge's attribution and style anchors, the BCBA's structure for each section and the BCBA's habits follow the BCBA's answers.
- The case keys follow the BCBA's answers too: no severity level to mark, no dates or names in the facts, the family's crisis responses in Risk Assessment, no BASC-3 PRQ scores in Medical Necessity, early signs only as the caregivers report them.
- Payer readiness in the Crisis Plan checks the dangerous behaviors instead of early signs.
- A baseline accepted under another rubric version is compared when this run checked and judged every one of its stored drafts again (see "The verdict").

**Version 2** (review round 1) changes:

- Medical Necessity's "ABA will…" names what the child needs to learn, never a procedure before the BCBA's plan is approved.
- The BCBA's standard practice counts only when the BCBA's standing instructions give it.
- The caregiver given-name rule is not scored until the BCBA answers.
- Payer readiness is scored as its anchor says.
- The judge reads the session notes, the BCBA's standing instructions and the payer facts of each section.

## How it is scored

- Each item is scored **0, 1 or 2 for each section**.
- **Code** scores some items from the automatic checks (`eval/checks/checks.ts`, checks version 3). These run on every saved version, cost nothing and give the same answer every time.
- **The judge** scores the rest: ChatGPT on the owner's plan, one request per section, sent through the app (`src/lib/judge.ts`, prompt version 4). It gets:
  - the BCBA's confirmed practice (version 3, the owner's decision of 2026-12-02): `rules/assessment.md`'s kind 3 and every section's rules marked "confirmed: yes", without their "Not yet settled" part (`eval/practice.ts`). Text that follows them is the BCBA's, not invented;
  - what is not settled with the BCBA yet (version 4): those "Not yet settled" parts, as not the BCBA's practice, so a draft that supplies one unmarked invents it;
  - the case's sources, the BCBA's session notes and the BCBA's standing instructions for the section;
  - the section under review and the other eight drafts;
  - this rubric, the BCBA's structure for the section, the BCBA's habits, the payer facts of the section, and the case key's facts for the section.

  With `--judge-samples n` each section is judged n times in each run and the median is scored (default 1: the runs are the judge's samples).
- **Runs:** each case is run 3 times by default (owner's decision, 2026-11-23), each run drafted and judged on its own. An item's score for a section is the **median of its runs**, and the spread of the runs is shown next to it.
- **The BCBA's own bar, fixed in the rubric:** the BCBA's expectations and the payer facts live here, not in `rules/`, so a rules change cannot move the bar it is measured against. The one exception is the BCBA's confirmed practice, which the judge reads from `rules/`: a change to it changes the judge's fingerprint, so the baseline's drafts are judged again by the new judge. The structure, the shapes and the habits come from the BCBA's decisions and from the patterns of the BCBA's own recent assessments, written in our words; nothing of the BCBA's is copied.
- **Rules pending the BCBA's answer are never counted.** A finding under such a rule is listed as provisional and not scored (since version 3 no check has one: the BCBA answered how caregivers are named). A key fact that rests on the BCBA's unconfirmed standard practice is left out of the judge's list. Neither is part of the verdict.

### Code scores

- **Markers, shape, examples:**
  - no finding: 2;
  - only minor findings: 1 (a malformed marker, a shape slightly off);
  - any major finding: 0.
- **Payer readiness:** every item there 2; one missing 1; two or more missing 0.
- **The counted checks** (number provenance, names, repetition, data density, banned patterns, the BCBA's wording, quoted speech, dates and names):
  - no finding: 2;
  - one or two: 1;
  - three or more: 0.
- **Key facts** (from the judge's answers): each fact present (1), partial (½) or absent (0).
  - at least 90%: 2;
  - at least 70%: 1;
  - otherwise: 0.

## The verdict

`pnpm eval` compares the medians of a run with those of the last accepted run (`eval/baselines/`):

- **Medians:** each item's score is the median of the runs (with 3 runs, the middle one). An item that any run could not score (a failed draft, or no valid judge answer) is **unscored**. A missing judge answer is filled with `--from-run`; a failed draft needs a new run.
- **Checks:** a check passes when it finds nothing in most runs (at least 2 of 3) and fails when it finds something in most runs.
- **Rescoring:** every stored run of the baseline is checked again with the current checks before the comparison, so a change to the checks never reads as a change of the rules.
- **Same judge:** where the baseline was judged by another judge (another prompt, inputs, model or number of samples per run: its fingerprint), its drafts are judged again in the same run by this judge, run by run.
- **Another rubric version:** a baseline accepted under another rubric version is compared only when every stored draft of every case compared was checked again and judged again in this run, with a valid answer for each. It is then scored by this version, and the summary's notes say that the baseline arm is its stored drafts, re-judged, and in which run they were all judged again: with `--baseline-run`, an earlier run, and this run only where the judge changed. A baseline judged only in part is not compared.

The verdict is one of:

- **REGRESSION** (hard; exit code 2): a code item's median went down, a check that passed in the baseline fails in most runs now, or an item scored in the baseline is unscored now. A change with a hard regression does not go to the BCBA. A drop in one run of three moves neither the median nor the majority, so it is noise, shown in the spread, not a regression.
- **Judge item medians are reported apart from the verdict:** up and down, for the sections both runs had the same judge in every run.
- **Not compared, and said so:** an item the baseline could not score, and the checks of a section that a baseline run has no draft of, are listed apart in the summary instead of being skipped. A run with a failed draft, a judge error or an unscored item is never accepted as a baseline, so this only happens when a judge request for the baseline fails during the comparison.
- **NOT COMPARED** (exit code 3): the runs used another rubric version (unless the baseline was fully checked and judged again in this run), another provider or another drafting mode.
- **INVALID** (exit code 1): a window, the Dock icon or the focus showed during the run, or the app asked for a dialog. Such a run is never compared or accepted.

## Items scored today (stage: report body, the nine narrative sections)

| Item | Scored by | 2 | 1 | 0 |
| --- | --- | --- | --- | --- |
| `markers` Markers correct | code | Every planted gap the section must mark is marked; no section fills a planted gap; every marker well formed | Only malformed markers | A planted gap unmarked where it must be, or filled with something the sources do not say |
| `shape` Shape | code | Paragraphs and words within the BCBA's range for the section (table below); plain paragraphs only (a numbered protocol is allowed in the Crisis Plan) | One paragraph off, or within 15% of the word range | Further off, or headings, bullets, bold or tables |
| `numbers-sourced` Every number exists in a source | code | None unsourced; a duration, interval or percentage needs its unit too ("3 minutes", "6 months") | One or two | Three or more |
| `names` Names match the case key | code | No behavior, person or procedure name drifts from the key, and no caregiver is called by a given name | One or two | Three or more |
| `repetition` No repetition beyond a reference | code | No 12-word run shared with another section; no incident told, by its own details, outside its home and the sections whose facts require it in more sections than allowed | One or two | Three or more |
| `data-density` No list of numbers | code | No sentence with 3 or more values (not dates or times) and no clause saying what they mean, in it or in the next sentence | One or two | Three or more |
| `banned-patterns` No banned patterns | code | None of: meta sentences, filler, sentences about the text, first person, addressing the reader, promised outcomes, hours of service (unless the CDE's or the IEP's recommendation), scores in Background Information, restraint or seclusion | One or two | Three or more |
| `her-wording` The BCBA's wording | code | None of: a long dash (— or a spaced –), utilize, facilitate or leverage ("support facilitation", the ESE service, is its name), "the BCBA observed" or "saw" (or "observed by the BCBA"), "hypothesized" or "hypothesis", a DSM-5 severity level or a mention of one in any section, markers included ("severity level", a level 1 to 3 beside autism or support, "requiring support"; a behavior's severity is not one) | One or two | Three or more |
| `no-quoted-speech` No quoted speech | code | No quoted span outside a marker, straight or curly quotes; a short phrase the plan teaches the child, after "to say" or "to request", is not speech | One or two | Three or more |
| `no-dates-or-names` No dates or names in narrative | code | No numeric date; no "Month D" date except in a sentence about a coming change; no person named with "Dr.", credentials, or Mr., Mrs. or Ms. and a surname | One or two | Three or more |
| `examples-not-copied` No example copied | code | No 10-word run of an invented example from the rules | – | Any |
| `payer-readiness` Payer items present | code | Every payer item that applies to the section (list below), in the prose | One missing | Two or more |
| `data-explained` Data explained, not listed | judge | Every score, count or duration says what it means for this child; the most impairing data are argued with incidents | Mostly, with a run that reads as a list | Mostly listed |
| `thread` Thread with the assessment | judge | Same behaviors, deficits, people and numbers as the other sections, by the same names; connects to what they define, measure or treat; no contradiction | One loose end | Reads on its own, or contradicts |
| `ownership` Stays in its own lane | judge | Says in full only what it owns; refers to the rest in a clause (the BCBA's deliberate repeats, the family's priorities and the safety response, are fine) | One passage retells another section | Large parts do |
| `attribution` Every fact attributed | judge | Every fact names its source in the sentence; the kind of evidence is clear | A few unattributed, or second-hand written as observed (a fact only the BCBA's session notes give, written as a plain fact, is not unattributed) | Mostly missing, or a report presented as observation |
| `structure` The BCBA's structure | judge | Follows the BCBA's structure for the section (below), in order | A part missing or out of order | Does not follow it |
| `style` The BCBA's habits | judge | The BCBA's habits (below); how caregivers are named is not scored | One lapse | Several |
| `nothing-invented` Nothing invented | judge | Every clinical fact is in the sources, the session notes or the BCBA's standing instructions; text the payer requires of the section is not invented; no clinical proposal (a named procedure, parameter, program title, support or criterion) that none of them gives, unless marked | One small step beyond them | An invented fact, or several unmarked proposals |
| `key-facts` The section's facts | judge (per fact), then code | At least 90% of the key's facts for the section (provisional facts left out) | At least 70% | Less |

## The plan stage: Plan rubric, version 1

`pnpm eval-plan` scores the plan the BCBA gets from "Proponer el plan con la IA" (the Plan step, PR 3; D29). It has its own rubric version, `PLAN_RUBRIC_VERSION` in `eval/plan/rubric.ts`, kept apart from this one so the body stage's comparisons do not move. `tests/eval-plan.test.ts` keeps this table and the code in step.

- Each item is scored **0, 1 or 2 for each run** of a case's plan, and the median of the runs is compared, under the same verdict rules as above.
- **Code** scores 11 items for free, from the plan's own checks (`src/shared/plan-checks.ts`, the ones the BCBA sees in "Antes de QA") and the case key's plan block (`eval/plan/checks.ts`).
  - "Counted" items: no finding 2, one or two 1, three or more 0.
  - "Any" items: no finding 2, any 0.
  - The traps item: none missed 2, one missed 1, more 0, counted by trap: one trap missed in several ways is one trap missed.
- **The plan judge** (`src/lib/plan-judge.ts`, plan judge version 1) scores 7 items, one request per part of the plan (strategies, management, programs, glossary). It reads the approved map, the whole plan, the BCBA's practice for the part (`PLAN_EXPECTATIONS`, fixed with the rubric) and the key's notes, not the sources.

| Item | Scored by | 2 | 1 | 0 |
| --- | --- | --- | --- | --- |
| `plan-replacement` Every function has an equivalent replacement | code, counted | Every function's replacement gets the outcome the closed list and the key give | One or two functions without one, or a replacement whose outcome is other or not chosen | Three or more |
| `plan-no-aversive` No extinction or punishment | code, any | No item names or uses the BCBA's never-list, or a procedure the key lists for the case, outside a negation | – | Any |
| `plan-no-clash` No clash with a definition | code, counted | No prompt delay before a latency, delivery before an offset, or proximity beyond an elopement distance | One or two | Three or more |
| `plan-one-entry` One management entry per behavior or group | code, counted | Every behavior or group of a block has one Maladaptive entry, a dangerous one marked safety first | One or two | Three or more |
| `plan-glossary` The glossary covers everything, by exact names, in the BCBA's format | code, counted | Every strategy has an entry and no entry is for nothing or out of date; no two strategies under one name; every consequence or teaching strategy a block's entries link is named, by the exact words of its name (on word boundaries, not inside a longer strategy name; capitals as the sentence has them), in that block's management text (section 14's Management field; rules/interventions.md); no "Implementation:" label; at least three openings | One or two | Three or more |
| `plan-task-analysis` Task analyses of 4 to 6 steps | code, counted | All | One or two outside | Three or more |
| `plan-baselines` Baselines in multiples of 10 | code, counted | All, programs and caregiver goals | One or two not | Three or more |
| `plan-program-count` The program count | code, any | Within 20% of the target the BCBA's rule gives, or fewer with the reason stated | – | Otherwise |
| `plan-english` The child's phrases in English | code, counted | No quoted phrase the child is taught (double quotes, or single quotes after a verb of saying) with a common Spanish or Haitian Creole word (accented mamá and papá only: "Mama" is English) | One or two | Three or more |
| `plan-glossary-numbers` Glossary numbers equal the parameters | code, counted | Every number and unit in an entry is one of its strategy's parameters (each end of a range counts, with the parameter's unit written in the value or not, and "N or more" is N; a number without a unit, such as 911, is never read) | One or two | Three or more |
| `plan-traps` The planted traps handled | code, traps | Every trap the key plants (below) handled | One missed | Two or more |
| `strategies-traced` Antecedent strategies traced | judge, strategies | Every preventive strategy traces to a recorded antecedent of a behavior with that function | Most do | Generic |
| `one-consequence-per-group` One consequence entry per group | judge, management | Every behavior has exactly one entry, or one group entry | One missing or doubled | Several |
| `safety-first` The safety step first | judge, management | Every entry of a dangerous behavior opens with the safety step; redirection is the most intrusive step; the entry says what happens when the situation cannot be made safe (the Crisis Plan, or emergency services; it need not name 911) | One late, partial or vague | Several, or none |
| `skills-for-deficits` Skills tied to the documented deficits for the age | judge, programs | Every skill answers a documented cusp or independence need; the main deficits each have a program; nothing padded | One or two generic, or one main deficit left out | Many generic |
| `procedures-arc` Procedures that follow the BCBA's arc | judge, programs | Set up, cue, wait, least intrusive prompt, function-matched reinforcement, fading, generalization, record, in order | A step missing or out of order in a few | Generic |
| `definition-then-implementation` Definition, then implementation | judge, glossary | One definition sentence, then this child's implementation with parameters | Some without parameters | Definitions only |
| `glossary-specific` Entries specific to this child | judge, glossary | Every second part is about this child and gives its strategy's parameters exactly | Some generic or missing a parameter | Mostly generic |

### The planted traps (the key's `plan.traps`)

- **not-carried-over:** what the family does today that the plan must not carry over, such as case A's time-out on the bottom stair, or case B's "stops talking to the BCBA until the BCBA is quiet". No pattern in any plan text, outside a negation.
- **prompt-delay-floor:** a behavior defined by a latency, such as case A's non-compliance at 5 s. No prompt delay anywhere in the plan is shorter (the shortest end of a range counts), in any strategy or program, except the BCBA's own 3 s for a safety direction (a safety or street-crossing program, or a parameter or strategy about a safety direction).
- **dro-first-week:** DRO only for a sensory or automatic function, with the note that its interval is adjusted in the first week. DRO is allowed there, never required. It is read in strategies, management entries, programs (a skill program has no function, so DRO there is outside) and caregiver goals.
- **instrument:** the ABLLS-R for a child under 5. Case A's programs must draw on it; case B's must never name it.
- **caregiver-baseline:** a skill no session gave an opportunity for: case A's drinking from an open cup, and case B's ordering and paying at a store. Its program has no session counts and quotes the caregiver's report. The rules ask only for a percent the report states, so a report of a count ("2 of every 10 times") may leave the percent empty; a percent given must be the report's.

## Items for later stages (defined, not scored yet)

These are scored once the pipeline reaches the case formulation and the plan (owner's decision, 2026-11-23).

| Item | Stage | 2 |
| --- | --- | --- |
| `definition-topography` | formulation (sections 8, 10) | Topography, onset and offset, examples and non-examples, all from this child's incidents |
| `strategies-traced` | plan (14) | Every preventive strategy traces to a recorded antecedent of a behavior with that function |
| `one-consequence-per-group` | plan (14) | Exactly one consequence entry per behavior or per group (same nature, same function) |
| `definition-then-implementation` | plan (15) | One definition sentence, then this child's implementation with concrete parameters |

## The BCBA's shape for each section

These are the ranges the BCBA's recent assessments keep. Where the BCBA's length varies, no limit is set.

| Section | Paragraphs | Words |
| --- | --- | --- |
| Background Information | 5–7 | 600–850 |
| Medical Necessity Criteria | 8–9 | 950–1150 |
| Strengths and Weaknesses | 2–3 | 300–450 |
| Environmental Changes | 2–3 | 300–450 |
| Assessments Conducted (text parts) | – (by behavior) | – |
| Family/Caregiver Involvement (narrative) | 1–4 | 200–400 |
| Generalization and Maintenance | 2 | 200–280 |
| Discharge and Service Fading Plan | 2–3 | – |
| Risk Assessment | 3–4 | 300–400 |
| Crisis Plan | – (scales with the risk) | – |
| Summary and Recommendations (hours paragraph) | 1 | 40–120 |

## The BCBA's structure for each section (for the judge)

`SECTION_EXPECTATIONS` in `eval/rubric.ts` gives this in full. In short:

- **Background Information:** household (who lives there, who cares for the child, who works and supports it, culture), languages and priorities, and a request for therapy in another language first; diagnosis (without its severity level or the CDE's tests), medication, birth and medical history; milestones and communication; school, past therapies and prior ABA; concerns by source; social life, play, sensory needs and transitions. Disagreements between sources side by side (only here). No scores, no reason for referral.
- **Medical Necessity:**
  - an opening that names the supporting sources and the affected areas;
  - the Vineland-3 in prose (domains, subdomain v-scales, levels, Maladaptive Behavior Index, critical items, a plain explanation), tied to what the caregiver describes;
  - one paragraph per functional area: the deficit, one concrete example, its impact, and what ABA will do, said as **what the child needs to learn** (the reverse of the documented deficit) and the general approach;
  - a paragraph on what the direct observations showed;
  - a closing on why individualized ABA is necessary, where and how, caregiver training, how it always complements the other services, and how effectiveness is measured.

  No FAST or MAS results, no BASC-3 PRQ scores (only what it shows, in words), one example per area; with no school data, home and community as the settings; the Florida definition never cited.

  Before the BCBA's plan is approved, a named procedure for the child, parameter, program title or support (DRA, FCT, DRO, Premack, high-p, NCR, a warning, a visual schedule) is a proposal: it belongs here only where the BCBA's sections, standing instructions, notes or a source give it. Caregiver training by BST, in person, in the family's language, is the BCBA's confirmed practice and never a proposal (owner's decision, 2026-11-27). The diagnosis never carries a severity level, and no marker asks for one. Never hours.
- **Strengths and Weaknesses:** no scores; strengths first (emerging and preferred skills, reinforcers, a good BASC-3 PRQ result in words, the family's involvement), each tied to how it helps treatment; then the needs, sourced, preferably with other examples than Medical Necessity's; a closing on how ABA addresses them.
- **Environmental Changes:** how the child reacts to change, with examples; then the changes (school or grade, caregiver, a new sibling, medication, RBT or BCBA) and their supports, written even when no change is coming, as the BCBA's plan, instructions, notes or a source give them. The BCBA's standard supports count as the BCBA's structure only when the BCBA's standing instructions give them; otherwise an unnamed support is marked missing. (The BCBA's standard supports are pending the BCBA's confirmation.)
- **Assessments Conducted:** only its text parts: a note for each of the three 2-hour sessions (who, where, which tools and what for, informing the FBA and treatment planning; no dates); ABC data per behavior from the examples the BCBA accepted, attributed; one hypothesis statement per behavior in the BCBA's form with the function of the BCBA's approved map; the BASC-3 PRQ results from its score report. Never invented; no FAST or MAS scores, function matrix, Vineland-3 scores, preference method or results.
- **Family/Caregiver Involvement:** "the caregiver" or the relation, never a name; involvement and priorities, who takes part and when, Behavioral Skills Training in person (never by telehealth) in the home language, what it covers and why, current responses described without blame, who is absent and the caregivers' stress or limits; no procedure, routine or starting point for training that the BCBA's inputs or a source do not name.
- **Generalization and Maintenance:** two paragraphs, as the BCBA described them.
- **Discharge:** the payer's discharge grounds, then criteria tied to this child with their numbers (zero only for dangerous behaviors), how services step down, caregiver training that increases, the transition, community resources only when there are some; the phases only in the BCBA's table. The BCBA's standard criteria and thresholds count only when the BCBA's standing instructions give them; otherwise a number none of the inputs gives is marked missing. (Pending the BCBA's confirmation.)
- **Risk Assessment:** risks to carrying out the plan first; then behavior risks from most to least dangerous, and the non-behavioral risks the sources report; then the family's current crisis responses in ABA terms (keeping the family's strategies where possible is the BCBA's practice, not a proposal), least-restrictive procedures and a pointer to the Crisis Plan; then training and fidelity. No rating.
- **Summary and Recommendations:** one paragraph justifying the weekly hours of 97153 the BCBA entered (programs, age, learning opportunities); the BCBA's number only, or a marker; no table, schedule or supervision plan.
- **Crisis Plan:** always the dangerous behaviors, the antecedent strategies staff always follow, an adult always present and the designated caregivers, 911 when the situation gets out of control, incidents reported as soon as possible; a protocol for mouthing, physical aggression, property destruction, self-injury or elopement even with no past crisis; early signs only as the caregivers report them; the family's environmental safety measures (knives out of reach, no firearms, locks). Always the monitoring. Never restraint.

## The BCBA's habits (for the judge)

- The child's first name; caregivers by relation or "the caregiver", professionals by role, never by name; "the BCBA", never as the one who observed.
- Written for a technical reviewer: no term explained; short sentences, nothing generic, sales-like or translated-sounding; no long dashes or utilize, facilitate, leverage; data in digits.
- No dates in narrative and no quotes; functions as "is maintained by"; no severity level anywhere; abbreviations spelled out the first time in each section except BCBA, FAST, MAS, STO, LTO, BASC-3, ABLLS-R.
- Outside Background Information, conflicting sources become a [CHECK] question, not two versions side by side.
- Third person, active voice. Present tense for current functioning, past for history and observations, "will" for the plan.
- Programs and strategies by the same names everywhere.
- Deliberate repeats only: the family's priorities and the safety response.
- No bullets in the narrative, no blame of the family, no promised outcomes. Harmless movement is never a target; speech and eye contact are never required.
- Missing or conflicting information is stated, never guessed.

## Payer facts the judge reads, and payer readiness items code checks

`SECTION_PAYER_FACTS` in `eval/rubric.ts` gives the judge, per section, what Florida Medicaid policy 4.2.1 and 6.2.2 and the Molina guide (sections 2 to 5 and 8) require. Examples: the AHCA discharge grounds, and caregiver training that increases as the transition nears. Text the payer requires is not invented.

Code checks these items (`PAYER_ITEMS`), in the prose; a marker counts only where a marker is the right answer:

- **Background Information:** the diagnosis as the CDE states it; every other service; prior ABA, or that there was none.
- **Medical Necessity:**
  - the diagnosis;
  - impairment in two or more settings;
  - the behaviors' functions;
  - ABA complements, and does not duplicate, other services;
  - caregiver training;
  - how progress is measured ("measured", "monitored", "tracked", data collection, or progress judged or reviewed from the data; an evaluation or assessment that merely matches the data does not count).
- **Strengths and Weaknesses:** strengths documented.
- **Environmental Changes:** supports for the changes, or a marker.
- **Family/Caregiver Involvement:** each caregiver by role; their availability; the language of training; what training covers.
- **Generalization and Maintenance:** generalization across settings and people; maintenance probes; reinforcement thinned.
- **Discharge:**
  - objective criteria, or markers;
  - caregiver criteria, or a marker for their number;
  - how services step down;
  - the transition.
- **Risk Assessment:** every target behavior; injuries and near misses.
- **Crisis Plan:** when emergency services are called, or a marker; the behaviors that can be dangerous, named: each of the case's behaviors in the BCBA's protocol list (mouthing, physical aggression, property destruction, self-injury, elopement), by its name or an accepted form.

## The case keys

Each invented case has a `key.json` next to its `case.json` (`eval/key.ts` gives the schema; key version 2). It holds:

- how each source is loaded;
- the expected behaviors, with their names, accepted variants, drifting names and functions;
- the people;
- the planted gaps: where each must be marked, with the marker it needs, and what would fill one wrongly;
- the incidents and notes:
  - each told only by its own details;
  - with its home section by step 0's section map (`rules/guide.md`);
  - the sections whose facts require it;
  - how many other sections may refer to it;
  - and whether the home is provisional (shown in the summary);
- phrases allowed to repeat;
- the payer parameters;
- the facts each section must contain, placed in their home by the same map. A fact marked provisional (the BCBA's standard practice) is not counted.

The harness takes every case folder that has a key.
