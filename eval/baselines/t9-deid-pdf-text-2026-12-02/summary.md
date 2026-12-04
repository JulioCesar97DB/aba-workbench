# Evaluation run: 2026-12-02T15-02-43-t9-accept

**REGRESSION: 4 code item medians went down; 4 checks that passed in the baseline fail in most runs now. This rules change does not go to the BCBA as it is. Judge item medians, apart from the verdict: 0 down, 7 up.** (baseline: t1-rules-2026-11-27)

**Accepted by the owner on 2026-12-02 (item 62, decision 9) with these four borderline code drops: BI data-density, SW and RA repetition, and EC at 293 to 298 words; see eval/baselines/README.md.**

- Drafted by this checkout (JulioCesar97DB/deidentify-eval at f52ea9e); judged by this checkout at d897c6f.
- 3 runs per case, each drafted and judged on its own. Every score below is the median of the runs; an item is unscored when any run could not score it, and a check fails when it fails in most runs.
- Rubric v3, judge prompt v3, checks v6, 1 judge sample per section in each run (median when more than one); judge format json-schema; openai (ChatGPT sign-in), gpt-6.2-astra; chained drafting.
- Judged again only where a run had no answer from run 2026-12-02T13-55-01-t9-judge-v3's drafts, checked again with the current checks. The request counts below are both runs together.
- De-identification: on (every draft's request).
- How case-a-mateo was sent: PDFs sent as text, never as files: vineland-3.pdf as text (2 pages, 2317 characters); basc-3-prq.pdf as text (1 page, 1286 characters) — read by pdfjs-dist 6.5.438; layout 1. Screen before each send: not shown (--send-unreviewed); 5 values listed for her review, sent as they are (the app would wait for her decision): "Salud" (sound-alike), "mati" (name-inside-word; in "Automatic", "automatic"), "Male" (sound-alike), "Motor" (sound-alike), "vale" (name-inside-word; in "equivalent", "equivalents").
- How case-b-sofia was sent: PDFs sent as text, never as files: vineland-3.pdf as text (2 pages, 2372 characters); basc-3-prq.pdf as text (1 page, 1361 characters) — read by pdfjs-dist 6.5.438; layout 1. Screen before each send: not shown (--send-unreviewed); 1 value listed for her review, sent as they are (the app would wait for her decision): "Community" (sound-alike).
- Requests: 251 (54 drafts, 48 consistency checks, 110 judge, 0 repairs, 39 judging the baseline's drafts again). 2026-12-02T15:02:43.472Z to 2026-12-02T15:02:50.386Z.
- Judge input: 1270395 tokens, 0 read from the cache.
- Windows: draft launch: 0 visible, Dock hidden, 0 focused; draft end: 0 visible, Dock hidden, 0 focused; draft launch: 0 visible, Dock hidden, 0 focused; draft end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; judge launch: 0 visible, Dock hidden, 0 focused; judge end: 0 visible, Dock hidden, 0 focused; 0 checks during the run, all clear.
- Scores (medians): code items 408 of 432, judge items 221 of 288; the baseline as the current checks score it: code 207 of 216, judge 111 of 144 (3 runs).
- Noise: the runs disagree on 15 of 216 code item scores and 47 of 144 judge item scores (see each case's spread).

## case-a-mateo

Medians.

| Item | BI | MN | SW | EC | FCI | GM | DC | RA | CP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| shape (code) | 2 | 1 | 2 | 0 | 2 | 2 | 2 | 2 | 2 |
| numbers-sourced (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| names (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| repetition (code) | 1 | 1 | 1 | 1 | 2 | 2 | 2 | 1 | 1 |
| data-density (code) | 1 | 0 | 2 | 2 | 2 | 2 | 2 | 1 | 2 |
| banned-patterns (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| her-wording (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| no-quoted-speech (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| no-dates-or-names (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| examples-not-copied (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| payer-readiness (code) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| data-explained (judge) | 2 | 1 | 2 | 2 | 2 | 2 | 2 | 1 | 2 |
| thread (judge) | 1 | 2 | 2 | 1 | 1 | 2 | 1 | 1 | 1 |
| ownership (judge) | 1 | 2 | 2 | 1 | 2 | 2 | 1 | 2 | 1 |
| attribution (judge) | 1 | 1 | 2 | 1 | 2 | 2 | 1 | 1 | 1 |
| structure (judge) | 2 | 1 | 1 | 1 | 1 | 1 | 1 | 2 | 1 |
| style (judge) | 1 | 1 | 1 | 1 | 2 | 2 | 2 | 2 | 2 |
| nothing-invented (judge) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 1 | 2 |
| key-facts (judge) | 0 | 1 | 0 | 1 | 2 | 2 | 1 | 0 | 0 |
| words | 778 | 1216 | 388 | 250 | 272 | 215 | 524 | 376 | 509 |
| markers | 0 | 1 | 0 | 1 | 0 | 0 | 15 | 1 | 7 |

Spread over the 3 runs: each cell is every run's score in order; **bold** where the runs disagree.

| Item | BI | MN | SW | EC | FCI | GM | DC | RA | CP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2·2·2 | 2·2·2 | 2·2·2 | **2·0·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| shape (code) | 2·2·2 | 1·1·1 | 2·2·2 | **1·0·0** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| numbers-sourced (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| repetition (code) | **1·1·0** | **0·1·1** | **2·1·1** | **1·2·1** | **1·2·2** | 2·2·2 | 2·2·2 | **1·1·2** | 1·1·1 |
| data-density (code) | 1·1·1 | 0·0·0 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **2·2·1** | 1·1·1 | 2·2·2 |
| banned-patterns (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| her-wording (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-quoted-speech (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-dates-or-names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| examples-not-copied (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| payer-readiness (code) | **2·1·2** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| data-explained (judge) | 2·2·2 | 1·1·1 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **2·1·1** | 2·2·2 |
| thread (judge) | 1·1·1 | **1·2·2** | **2·2·1** | 1·1·1 | **2·1·1** | **1·2·2** | 1·1·1 | 1·1·1 | 1·1·1 |
| ownership (judge) | 1·1·1 | **2·1·2** | **2·1·2** | 1·1·1 | 2·2·2 | 2·2·2 | 1·1·1 | 2·2·2 | 1·1·1 |
| attribution (judge) | **1·2·1** | 1·1·1 | **1·2·2** | 1·1·1 | **2·2·1** | **2·2·1** | **2·1·1** | 1·1·1 | 1·1·1 |
| structure (judge) | **2·1·2** | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | 1·1·1 | **1·2·2** | 1·1·1 |
| style (judge) | 1·1·1 | 1·1·1 | **1·1·2** | **1·2·1** | **2·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| nothing-invented (judge) | 2·2·2 | **1·2·2** | **2·1·2** | 2·2·2 | **2·2·1** | **2·2·1** | **2·2·1** | **2·1·1** | 2·2·2 |
| key-facts (judge) | **0·1·0** | 1·1·1 | 0·0·0 | 1·1·1 | 2·2·2 | **1·2·2** | 1·1·1 | 0·0·0 | 0·0·0 |
| words | 799·778·772 | 1155·1258·1216 | 353·388·390 | 265·229·250 | 272·277·267 | 203·215·220 | 508·524·552 | 384·376·359 | 517·505·509 |

- Her inputs: no session notes; no standing instructions (every section's cleared).
- Provisional in the key, for her to confirm:
  - "the 09/20 run between cars in the supermarket parking lot" belongs to risk-assessment (step 0's section map)
  - "the 09/28 run out of the front door toward the street" belongs to risk-assessment (step 0's section map)
  - "biting his sister on the shoulder in August" belongs to risk-assessment (step 0's section map)
  - "the July bump on the forehead" belongs to risk-assessment (step 0's section map)
  - "the door alarms and the high latch" belongs to environmental-changes (step 0's section map)
  - fact dc-thresholds (discharge-and-service-fading-plan) is not scored: it rests on her standard practice

## case-b-sofia

Medians. Each cell: baseline → this run.

| Item | BI | MN | SW | EC | FCI | GM | DC | RA | CP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| shape (code) | 2 → 2 | 1 → 1 | 2 → 2 | 2 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| numbers-sourced (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| names (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| repetition (code) | 0 → 1 | 1 → 1 | 2 → 1 | 2 → 2 | 1 → 2 | 2 → 2 | 2 → 2 | 2 → 1 | 1 → 1 |
| data-density (code) | 2 → 1 | 0 → 0 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 |
| banned-patterns (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| her-wording (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| no-quoted-speech (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| no-dates-or-names (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| examples-not-copied (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| payer-readiness (code) | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| data-explained (judge) | 1 → 1 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 |
| thread (judge) | 2 → 2 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| ownership (judge) | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 2 | 2 → 2 | 1 → 1 | 1 → 1 | 0 → 0 |
| attribution (judge) | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 1 | 1 → 1 |
| structure (judge) | 2 → 2 | 1 → 1 | 1 → 1 | 1 → 2 | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 1 | 1 → 2 |
| style (judge) | 1 → 1 | 1 → 1 | 2 → 2 | 1 → 1 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 |
| nothing-invented (judge) | 2 → 2 | 1 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 2 → 2 | 1 → 2 |
| key-facts (judge) | 1 → 1 | 1 → 2 | 1 → 1 | 2 → 2 | 2 → 2 | 1 → 1 | 2 → 2 | 1 → 1 | 1 → 2 |
| words | 765 | 1168 | 353 | 298 | 345 | 203 | 560 | 396 | 479 |
| markers | 0 | 0 | 0 | 1 | 1 | 0 | 17 | 1 | 7 |

Spread over the 3 runs: each cell is every run's score in order; **bold** where the runs disagree.

| Item | BI | MN | SW | EC | FCI | GM | DC | RA | CP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| markers (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| shape (code) | 2·2·2 | 1·1·1 | 2·2·2 | 1·1·1 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| numbers-sourced (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| repetition (code) | 1·1·1 | 1·1·1 | **1·1·2** | **1·2·2** | **1·2·2** | 2·2·2 | 2·2·2 | **1·1·2** | **2·1·1** |
| data-density (code) | 1·1·1 | 0·0·0 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 | 2·2·2 |
| banned-patterns (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| her-wording (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-quoted-speech (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| no-dates-or-names (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| examples-not-copied (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| payer-readiness (code) | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| data-explained (judge) | 1·1·1 | 1·1·1 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | **2·2·1** | 1·1·1 | 2·2·2 |
| thread (judge) | 2·2·2 | 1·1·1 | 2·2·2 | 2·2·2 | **2·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| ownership (judge) | **1·2·1** | **2·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 1·1·1 | **1·2·1** | **1·0·0** |
| attribution (judge) | 1·1·1 | 1·1·1 | 2·2·2 | 1·1·1 | **1·2·2** | 2·2·2 | **1·2·2** | 1·1·1 | **2·1·1** |
| structure (judge) | **1·2·2** | **1·1·2** | 1·1·1 | **2·2·1** | **2·1·1** | 1·1·1 | 2·2·2 | **1·1·2** | 2·2·2 |
| style (judge) | 1·1·1 | **1·2·1** | 2·2·2 | **1·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 | 2·2·2 |
| nothing-invented (judge) | **2·1·2** | 2·2·2 | **1·2·2** | 2·2·2 | **2·2·1** | 2·2·2 | 2·2·2 | 2·2·2 | **1·2·2** |
| key-facts (judge) | 1·1·1 | **2·2·1** | 1·1·1 | **2·2·1** | 2·2·2 | 1·1·1 | 2·2·2 | 1·1·1 | 2·2·2 |
| words | 799·738·765 | 1163·1168·1201 | 352·372·353 | 293·298·298 | 336·346·345 | 219·202·203 | 560·570·557 | 396·400·394 | 479·456·531 |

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

- De-identification differs: off in the baseline, on (every draft's request) now. The requests' texts differ (placeholders in place of the client's details), so a score can move for that reason alone.
- PDFs went differently: not recorded in the baseline, each PDF's text, never the file now. A run from before T9 PR 6 does not record it; every baseline accepted before it (t1-rules-2026-11-27, plan-rules-v3-2026-11-29 and older) was drafted before T9 PR 3, with each PDF attached to the requests as a file, which the model read with its layout, tables and charts. Since PR 3 a PDF goes only as the text the app read from it, de-identified: tables one row per line, no charts or pictures. A score can move for that reason alone.
- Case case-a-mateo is new: the baseline has no run of it, so it is not compared.
- Case case-b-sofia: its key changed (version 2 to 4).

## Hard: code item medians that went down

- case-b-sofia BI data-density: 2 → 1 (runs 1·2·2 → 1·1·1)
- case-b-sofia SW repetition: 2 → 1 (runs 1·2·2 → 1·1·2)
- case-b-sofia EC shape: 2 → 1 (runs 1·2·2 → 1·1·1)
- case-b-sofia RA repetition: 2 → 1 (runs 1·2·2 → 1·1·2)

## Hard: checks that passed and fail in most runs now

- case-b-sofia BI data-density: fails in 3 of 3 runs (baseline 1 of 3): run 1: 3 numbers and no clause of meaning. / run 2: 3 numbers and no clause of meaning. / run 3: 3 numbers and no clause of meaning.
- case-b-sofia SW repetition: fails in 2 of 3 runs (baseline 1 of 3): run 1: Shares 12+ words with background-information. / run 1: Shares 12+ words with environmental-changes. / run 2: Shares 12+ words with background-information.
- case-b-sofia EC shape: fails in 3 of 3 runs (baseline 1 of 3): run 1: 293 words; her range is 300 to 450. / run 2: 298 words; her range is 300 to 450. / run 3: 298 words; her range is 300 to 450.
- case-b-sofia RA repetition: fails in 2 of 3 runs (baseline 1 of 3): run 1: Shares 12+ words with family-caregiver-involvement. / run 2: Shares 12+ words with crisis-plan.

## Code item medians that went up

- case-b-sofia BI repetition: 0 → 1 (runs 0·0·1 → 1·1·1)
- case-b-sofia FCI repetition: 1 → 2 (runs 1·1·2 → 1·2·2)

## Judge item medians that went up

- case-b-sofia MN nothing-invented: 1 → 2 (runs 1·1·2 → 2·2·2)
- case-b-sofia MN key-facts: 1 → 2 (runs 1·1·1 → 2·2·1)
- case-b-sofia EC structure: 1 → 2 (runs 1·1·2 → 2·2·1)
- case-b-sofia FCI ownership: 1 → 2 (runs 1·1·1 → 2·2·2)
- case-b-sofia CP structure: 1 → 2 (runs 1·1·1 → 2·2·2)
- case-b-sofia CP nothing-invented: 1 → 2 (runs 2·1·1 → 1·2·2)
- case-b-sofia CP key-facts: 1 → 2 (runs 2·1·1 → 2·2·2)

Sections: BI Background Information; MN Medical Necessity Criteria; SW Strengths and Weaknesses; EC Environmental Changes; FCI Family/Caregiver Involvement; GM Generalization and Maintenance; DC Discharge and Service Fading Plan; RA Risk Assessment; CP Crisis Plan.
