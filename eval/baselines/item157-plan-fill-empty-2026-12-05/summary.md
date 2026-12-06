# Evaluation run: 2026-12-06T02-14-51-item157-accept

**REGRESSION: 1 code item median went down. This rules change does not go to the BCBA as it is. Judge item medians, apart from the verdict: 6 down, 7 up.** (baseline: pr4-plan-only-2026-12-02)

- Drafted by this checkout (JulioCesar97DB/plan-fill-empty at b4c1f3d), each run's case given the approved case map fixtures/cases/case-b-sofia/approved-map.json (4c7bb84530b4) and the accepted plan fixtures/cases/case-b-sofia/accepted-plan.json (54e9fda34b2c); judged by this checkout at d6474d4.
- 3 runs per case, each drafted and judged on its own. Every score below is the median of the runs; an item is unscored when any run could not score it, and a check fails when it fails in most runs.
- Rubric v4, judge prompt v6, checks v8, 1 judge sample per section in each run (median when more than one); judge format json-schema; openai (ChatGPT sign-in), gpt-6.2-astra; chained drafting.
- Judged again only where a run had no answer from run 2026-12-05T23-00-28-item157-from-run-3's drafts, checked again with the current checks. The request counts below are both runs together.
- De-identification: on (every draft's request).
- How case-b-sofia was sent: PDFs sent as text, never as files: vineland-3.pdf as text (2 pages, 2372 characters); basc-3-prq.pdf as text (1 page, 1361 characters) — read by pdfjs-dist 6.5.438; layout 1. Screen before each send: not shown (--send-unreviewed); 1 value listed for her review, sent as they are (the app would wait for her decision): "Community" (sound-alike).
- Requests: 160 (33 drafts, 30 consistency checks, 66 judge, 0 repairs, 31 judging the baseline's drafts again). 2026-12-06T02:14:51.723Z to 2026-12-06T02:14:57.020Z.
- Judge input: 985947 tokens, 0 read from the cache.
- Windows: draft launch: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; 0 checks during the run, all clear.
- Scores (medians): code items 254 of 264, judge items 133 of 176; the baseline as the current checks score it: code 203 of 216, judge 107 of 144 (3 runs).
- Noise: the runs disagree on 8 of 132 code item scores and 32 of 88 judge item scores (see each case's spread).

## case-b-sofia

Medians. Each cell: baseline → this run.

| Item | BI | MN | SW | EC | AC | FCI | GM | DC | RA | CP | SR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| shape (code) | 2 → 2 | 1 → 1 | 2 → 2 | 1 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 | – → 2 |
| numbers-sourced (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| names (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| repetition (code) | 0 → 1 | 1 → 0 | 1 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 | – → 2 |
| data-density (code) | 1 → 1 | 0 → 0 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 1 |
| banned-patterns (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| her-wording (code) | 2 → 2 | 1 → 2 | 2 → 2 | 1 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| no-quoted-speech (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| no-dates-or-names (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| examples-not-copied (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| payer-readiness (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| data-explained (judge) | 1 → 1 | 1 → 1 | 2 → 2 | 2 → 2 | – → 2 | 2 → 2 | 2 → 2 | 1 → 2 | 1 → 1 | 2 → 2 | – → 2 |
| thread (judge) | 2 → 2 | 2 → 1 | 2 → 2 | 1 → 1 | – → 0 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 | 1 → 2 | – → 2 |
| ownership (judge) | 2 → 1 | 2 → 1 | 2 → 2 | 2 → 1 | – → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 | 1 → 1 | – → 2 |
| attribution (judge) | 1 → 1 | 1 → 1 | 2 → 1 | 1 → 1 | – → 2 | 1 → 1 | 2 → 2 | 2 → 2 | 1 → 1 | 1 → 2 | – → 1 |
| structure (judge) | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | – → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 2 | – → 2 |
| style (judge) | 1 → 1 | 1 → 2 | 2 → 2 | 1 → 1 | – → 2 | 1 → 1 | 2 → 2 | 1 → 1 | 2 → 1 | 2 → 2 | – → 2 |
| nothing-invented (judge) | 2 → 2 | 1 → 2 | 2 → 2 | 2 → 2 | – → 0 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | – → 2 |
| key-facts (judge) | 1 → 1 | 1 → 2 | 1 → 1 | 1 → 1 | – → 1 | 2 → 2 | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | – → 2 |
| words | 809 | 1166 | 371 | 396 | 702 | 387 | 225 | 607 | 401 | 887 | 70 |
| markers | 0 | 0 | 0 | 1 | 5 | 0 | 0 | 13 | 1 | 7 | 0 |

Spread over the 3 runs: each cell is every run's score in order; **bold** where the runs disagree.

| Item | BI | MN | SW | EC | AC | FCI | GM | DC | RA | CP | SR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| shape (code) | 2·2·2 | 1·1·1 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 | 2·2·2 | 2·2·2 |
| numbers-sourced (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **1·2·2** | 2·2·2 |
| names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| repetition (code) | **0·1·1** | **0·0·1** | **1·2·2** | **1·2·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 | **2·2·1** | 2·2·2 |
| data-density (code) | 1·1·1 | **1·0·0** | 2·2·2 | 2·2·2 | **2·1·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 |
| banned-patterns (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| her-wording (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-quoted-speech (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-dates-or-names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| examples-not-copied (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| payer-readiness (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| data-explained (judge) | 1·1·1 | **2·1·1** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **1·2·2** | **1·2·1** | 2·2·2 | 2·2·2 |
| thread (judge) | 2·2·2 | **2·1·1** | 2·2·2 | **1·2·1** | **1·0·0** | **2·1·2** | **1·2·2** | 1·1·1 | 2·2·2 | 2·2·2 | 2·2·2 |
| ownership (judge) | **1·2·1** | **1·2·1** | 2·2·2 | **1·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | **2·1·1** | **2·2·1** | 1·1·1 | 2·2·2 |
| attribution (judge) | 1·1·1 | 1·1·1 | **1·1·2** | 1·1·1 | 2·2·2 | 1·1·1 | 2·2·2 | 2·2·2 | 1·1·1 | 2·2·2 | **2·1·1** |
| structure (judge) | **1·1·2** | **1·2·1** | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | **2·1·2** | **2·2·1** | 2·2·2 |
| style (judge) | **2·1·1** | **2·1·2** | 2·2·2 | 1·1·1 | **2·1·2** | 1·1·1 | **1·2·2** | 1·1·1 | **2·1·1** | **1·2·2** | 2·2·2 |
| nothing-invented (judge) | **1·2·2** | **2·2·1** | **1·2·2** | 2·2·2 | 0·0·0 | 2·2·2 | **1·2·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| key-facts (judge) | 1·1·1 | **1·2·2** | 1·1·1 | **2·1·1** | 1·1·1 | 2·2·2 | 1·1·1 | 1·1·1 | 1·1·1 | **2·1·1** | 2·2·2 |
| words | 847·764·809 | 1167·1131·1166 | 371·376·365 | 409·369·396 | 692·702·708 | 387·380·395 | 222·225·240 | 607·626·601 | 401·417·401 | 887·987·803 | 70·71·66 |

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

- The baseline was accepted under rubric version 3. Every one of its stored drafts was checked and judged again in this run, so it is compared under rubric version 4: the baseline arm is its stored drafts, re-judged, not drafted again.

## Hard: code item medians that went down

- case-b-sofia MN repetition: 1 → 0 (runs 1·1·1 → 0·0·1)

## Code item medians that went up

- case-b-sofia BI repetition: 0 → 1 (runs 1·0·0 → 0·1·1)
- case-b-sofia MN her-wording: 1 → 2 (runs 0·1·1 → 2·2·2)
- case-b-sofia SW repetition: 1 → 2 (runs 2·1·1 → 1·2·2)
- case-b-sofia EC shape: 1 → 2 (runs 2·1·1 → 2·2·2)
- case-b-sofia EC her-wording: 1 → 2 (runs 1·1·1 → 2·2·2)

## Judge item medians that went down (apart from the verdict; 3 runs × 1 sample)

- case-b-sofia BI ownership: 2 → 1 (runs 2·1·2 → 1·2·1)
- case-b-sofia MN thread: 2 → 1 (runs 2·1·2 → 2·1·1)
- case-b-sofia MN ownership: 2 → 1 (runs 2·2·1 → 1·2·1)
- case-b-sofia SW attribution: 2 → 1 (runs 2·1·2 → 1·1·2)
- case-b-sofia EC ownership: 2 → 1 (runs 2·2·2 → 1·2·1)
- case-b-sofia RA style: 2 → 1 (runs 1·2·2 → 2·1·1)

## Judge item medians that went up

- case-b-sofia MN style: 1 → 2 (runs 1·1·1 → 2·1·2)
- case-b-sofia MN nothing-invented: 1 → 2 (runs 2·1·1 → 2·2·1)
- case-b-sofia MN key-facts: 1 → 2 (runs 1·1·1 → 1·2·2)
- case-b-sofia DC data-explained: 1 → 2 (runs 1·1·1 → 1·2·2)
- case-b-sofia CP thread: 1 → 2 (runs 1·1·1 → 2·2·2)
- case-b-sofia CP attribution: 1 → 2 (runs 1·2·1 → 2·2·2)
- case-b-sofia CP structure: 1 → 2 (runs 1·1·1 → 2·2·1)

Sections: BI Background Information; MN Medical Necessity Criteria; SW Strengths and Weaknesses; EC Environmental Changes; AC Assessments Conducted; FCI Family/Caregiver Involvement; GM Generalization and Maintenance; DC Discharge and Service Fading Plan; RA Risk Assessment; CP Crisis Plan; SR Summary and Recommendations.
