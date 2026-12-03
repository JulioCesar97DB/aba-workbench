# Evaluation run: 2026-12-02T22-48-51-pr4-accept

**REGRESSION: 2 code item medians went down; 1 check that passed in the baseline fails in most runs now. This rules change does not go to the BCBA as it is. Judge item medians, apart from the verdict: 7 down, 5 up.** (baseline: t9-deid-pdf-text-2026-12-02 re-judged)

> **Accepted by the owner on 2026-12-02** with these downs against `t9-deid-pdf-text-2026-12-02` (re-judged under judge v5), all case B: hard code items BI repetition 1 → 0 (runs 1·0·0) and RA shape 2 → 1 (401 and 404 words against 300 to 400), both borderline; judge items MN structure, MN nothing-invented, SW attribution, FCI attribution, DC structure, DC nothing-invented and DC key-facts, each 2 → 1. Judge 105 of 144 and code 204 of 216, against T9's 107 and 205. The per-skill-area criterion for Discharge comes in a later update.

- Drafted by this checkout (JulioCesar97DB/map-in-sections at cb97fcd), each run's case given the approved case map fixtures/cases/case-b-sofia/approved-map.json (4c7bb84530b4) and the accepted plan fixtures/cases/case-b-sofia/accepted-plan.json (af0aa3dd26ec); judged by this checkout at cb97fcd.
- 3 runs per case, each drafted and judged on its own. Every score below is the median of the runs; an item is unscored when any run could not score it, and a check fails when it fails in most runs.
- Rubric v3, judge prompt v5, checks v6, 1 judge sample per section in each run (median when more than one); judge format json-schema; openai (ChatGPT sign-in), gpt-6.2-astra; chained drafting.
- Judged again only where a run had no answer from run 2026-12-02T22-14-33-pr4-plan-only-ship's drafts, checked again with the current checks. The request counts below are both runs together.
- De-identification: on (every draft's request).
- How case-b-sofia was sent: PDFs sent as text, never as files: vineland-3.pdf as text (2 pages, 2372 characters); basc-3-prq.pdf as text (1 page, 1361 characters) — read by pdfjs-dist 6.5.438; layout 1. Screen before each send: not shown (--send-unreviewed); 1 value listed for her review, sent as they are (the app would wait for her decision): "Community" (sound-alike).
- Requests: 78 (27 drafts, 24 consistency checks, 27 judge, 0 repairs, 0 judging the baseline's drafts again). 2026-12-02T22:48:51.919Z to 2026-12-02T22:48:55.828Z.
- Judge input: 686778 tokens, 0 read from the cache.
- Windows: draft launch: 0 visible, Dock hidden, 0 focused; draft end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; 0 checks during the run, all clear.
- Scores (medians): code items 204 of 216, judge items 105 of 144; the baseline as the current checks score it: code 408 of 432, judge 210 of 288 (3 runs).
- Noise: the runs disagree on 13 of 108 code item scores and 23 of 72 judge item scores (see each case's spread).

## case-b-sofia

Medians. Each cell: baseline → this run.

| Item | BI | MN | SW | EC | FCI | GM | DC | RA | CP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| shape (code) | 2 → 2 | 1 → 1 | 2 → 2 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 1 | 2 → 2 |
| numbers-sourced (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| names (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| repetition (code) | 1 → 0 | 1 → 1 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 1 → 2 |
| data-density (code) | 1 → 1 | 0 → 0 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 |
| banned-patterns (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| her-wording (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| no-quoted-speech (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| no-dates-or-names (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| examples-not-copied (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| payer-readiness (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| data-explained (judge) | 1 → 1 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 |
| thread (judge) | 2 → 2 | 1 → 2 | 2 → 2 | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 1 | 2 → 2 | 1 → 1 |
| ownership (judge) | 1 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 | 0 → 1 |
| attribution (judge) | 1 → 1 | 1 → 1 | 2 → 1 | 1 → 1 | 2 → 1 | 2 → 2 | 2 → 2 | 1 → 1 | 1 → 1 |
| structure (judge) | 2 → 2 | 2 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 2 → 1 | 1 → 1 | 1 → 1 |
| style (judge) | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 1 | 1 → 1 | 1 → 2 | 1 → 1 | 2 → 2 | 2 → 2 |
| nothing-invented (judge) | 2 → 2 | 2 → 1 | 2 → 2 | 2 → 2 | 1 → 2 | 2 → 2 | 2 → 1 | 2 → 2 | 2 → 2 |
| key-facts (judge) | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 1 | 2 → 1 | 1 → 1 | 1 → 1 |
| words | 749 | 1188 | 370 | 299 | 391 | 212 | 535 | 401 | 553 |
| markers | 0 | 0 | 0 | 1 | 0 | 0 | 12 | 1 | 5 |

Spread over the 3 runs: each cell is every run's score in order; **bold** where the runs disagree.

| Item | BI | MN | SW | EC | FCI | GM | DC | RA | CP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| shape (code) | 2·2·2 | **1·1·2** | 2·2·2 | **2·1·1** | 2·2·2 | 2·2·2 | 2·2·2 | **1·1·2** | 2·2·2 |
| numbers-sourced (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| repetition (code) | **1·0·0** | 1·1·1 | **2·1·1** | 2·2·2 | **2·2·1** | 2·2·2 | 2·2·2 | **1·2·1** | **2·2·1** |
| data-density (code) | 1·1·1 | 0·0·0 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **2·2·1** | **1·2·1** | 2·2·2 |
| banned-patterns (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| her-wording (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-quoted-speech (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-dates-or-names (code) | 2·2·2 | 2·2·2 | 2·2·2 | **2·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| examples-not-copied (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| payer-readiness (code) | **1·2·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **2·1·2** | 2·2·2 | 2·2·2 | 2·2·2 |
| data-explained (judge) | 1·1·1 | 1·1·1 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **2·2·1** | **1·1·2** | 2·2·2 |
| thread (judge) | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 | **1·2·1** | 2·2·2 | 1·1·1 | **1·2·2** | 1·1·1 |
| ownership (judge) | **2·1·2** | **2·1·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 | **2·1·2** | 1·1·1 |
| attribution (judge) | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | **1·1·2** | 2·2·2 | 2·2·2 | **2·1·1** | **1·2·1** |
| structure (judge) | **2·1·2** | **1·2·1** | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | **2·1·1** | 1·1·1 |
| style (judge) | 1·1·1 | 1·1·1 | **2·1·2** | **1·2·1** | 1·1·1 | 2·2·2 | 1·1·1 | **1·2·2** | 2·2·2 |
| nothing-invented (judge) | **1·2·2** | 1·1·1 | 2·2·2 | **2·2·1** | 2·2·2 | **1·2·2** | **1·1·2** | 2·2·2 | 2·2·2 |
| key-facts (judge) | 1·1·1 | **1·1·2** | 1·1·1 | **1·2·1** | 2·2·2 | **1·2·1** | 1·1·1 | 1·1·1 | 1·1·1 |
| words | 769·746·749 | 1188·1189·1134 | 366·370·385 | 302·299·299 | 391·376·397 | 212·209·212 | 515·552·535 | 401·404·397 | 526·596·553 |

- Her inputs: session notes given; no standing instructions (every section's cleared).
- Provisional in the key, for her to confirm:
  - "the 11/20 session note: the YMCA program accepted Sofía" belongs to environmental-changes (step 0's section map)
  - "the grandmother's trip to Colombia" belongs to environmental-changes (step 0's section map)
  - "the planned move and change of school" belongs to environmental-changes (step 0's section map)
  - "the September bus route change" belongs to environmental-changes (step 0's section map)
  - "running across the street on 10/10" belongs to risk-assessment (step 0's section map)
  - "the 09/14 head-banging episode and urgent care" belongs to risk-assessment (step 0's section map)
  - "the chair thrown at school on 03/12" belongs to risk-assessment (step 0's section map)
  - "the butter knife and the threat to Diego" belongs to risk-assessment (step 0's section map)
  - fact dc-thresholds (discharge-and-service-fading-plan) is not scored: it rests on her standard practice

## Notes

- Case case-a-mateo is in the baseline but was not run.

## Hard: code item medians that went down

- case-b-sofia BI repetition: 1 → 0 (runs 1·1·1 → 1·0·0)
- case-b-sofia RA shape: 2 → 1 (runs 2·2·2 → 1·1·2)

## Hard: checks that passed and fail in most runs now

- case-b-sofia RA shape: fails in 2 of 3 runs (baseline 0 of 3): run 1: 401 words; her range is 300 to 400. / run 2: 404 words; her range is 300 to 400.

## Code item medians that went up

- case-b-sofia CP repetition: 1 → 2 (runs 2·1·1 → 2·2·1)

## Judge item medians that went down (apart from the verdict; 3 runs × 1 sample)

- case-b-sofia MN structure: 2 → 1 (runs 1·2·2 → 1·2·1)
- case-b-sofia MN nothing-invented: 2 → 1 (runs 1·2·2 → 1·1·1)
- case-b-sofia SW attribution: 2 → 1 (runs 2·2·2 → 1·1·1)
- case-b-sofia FCI attribution: 2 → 1 (runs 1·2·2 → 1·1·2)
- case-b-sofia DC structure: 2 → 1 (runs 2·2·2 → 1·1·1)
- case-b-sofia DC nothing-invented: 2 → 1 (runs 2·2·1 → 1·1·2)
- case-b-sofia DC key-facts: 2 → 1 (runs 2·2·2 → 1·1·1)

## Judge item medians that went up

- case-b-sofia BI ownership: 1 → 2 (runs 1·2·1 → 2·1·2)
- case-b-sofia MN thread: 1 → 2 (runs 1·1·1 → 2·2·2)
- case-b-sofia FCI nothing-invented: 1 → 2 (runs 2·1·1 → 2·2·2)
- case-b-sofia GM style: 1 → 2 (runs 1·1·1 → 2·2·2)
- case-b-sofia CP ownership: 0 → 1 (runs 0·1·0 → 1·1·1)

Sections: BI Background Information; MN Medical Necessity Criteria; SW Strengths and Weaknesses; EC Environmental Changes; FCI Family/Caregiver Involvement; GM Generalization and Maintenance; DC Discharge and Service Fading Plan; RA Risk Assessment; CP Crisis Plan.
