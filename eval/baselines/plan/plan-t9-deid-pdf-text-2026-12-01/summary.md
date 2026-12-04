# Plan evaluation plan-2026-12-02T15-27-27

**No hard regression against plan-rules-v3-2026-11-29**

Plan rubric v1, plan judge v1, 3 run(s) per case, openai (ChatGPT sign-in), gpt-6.2-astra. Commit 2effc25ffc0d (JulioCesar97DB/deidentify-eval). Rules: assessment v11, guide v8, style v6, examples v5, payer-florida-molina v5, instruments v4, requests v3, case-map v6, behaviors v5, definition-review v1, plan v4, interventions v3, programs v2, plan-review v1.

An offline rescore of plan-2026-12-01T21-14-35-t9-deid-client-fix: its stored plans and judge answers, checked and scored again with commit 2effc25ffc0d. No request.

Requests: 51 (24 plan, 3 repairs, 24 judge, 0 judge repairs). Wall time 40 min.

De-identification: on.

How case-a-mateo was sent: PDFs sent as text, never as files: vineland-3.pdf as text (2 pages, 2317 characters); basc-3-prq.pdf as text (1 page, 1286 characters) — read by pdfjs-dist 6.5.438; layout 1. Screen before each send: not shown (--send-unreviewed); 5 values listed for her review, sent as they are (the app would wait for her decision): "Salud" (sound-alike), "mati" (name-inside-word; in "Automatic", "automatic"), "Male" (sound-alike), "Motor" (sound-alike), "vale" (name-inside-word; in "equivalent", "equivalents").

How case-b-sofia was sent: PDFs sent as text, never as files: vineland-3.pdf as text (2 pages, 2372 characters); basc-3-prq.pdf as text (1 page, 1361 characters) — read by pdfjs-dist 6.5.438; layout 1. Screen before each send: not shown (--send-unreviewed); 1 value listed for her review, sent as they are (the app would wait for her decision): "Community" (sound-alike).

## Not compared

- case-a-mateo · strategies-traced: another judge (de-identified on one side only)
- case-a-mateo · one-consequence-per-group: another judge (de-identified on one side only)
- case-a-mateo · safety-first: another judge (de-identified on one side only)
- case-a-mateo · skills-for-deficits: another judge (de-identified on one side only)
- case-a-mateo · procedures-arc: another judge (de-identified on one side only)
- case-a-mateo · definition-then-implementation: another judge (de-identified on one side only)
- case-a-mateo · glossary-specific: another judge (de-identified on one side only)
- case-b-sofia · strategies-traced: another judge (de-identified on one side only)
- case-b-sofia · one-consequence-per-group: another judge (de-identified on one side only)
- case-b-sofia · safety-first: another judge (de-identified on one side only)
- case-b-sofia · skills-for-deficits: another judge (de-identified on one side only)
- case-b-sofia · procedures-arc: another judge (de-identified on one side only)
- case-b-sofia · definition-then-implementation: another judge (de-identified on one side only)
- case-b-sofia · glossary-specific: another judge (de-identified on one side only)

Note: De-identification differs: off in the baseline, on now. The requests' texts differ (placeholders in place of the client's details), so a score can move for that reason alone.

Note: PDFs went differently: not recorded in the baseline, each PDF's text, never the file now. A run from before T9 PR 6 does not record it; every baseline accepted before it (t1-rules-2026-11-27, plan-rules-v3-2026-11-29 and older) was drafted before T9 PR 3, with each PDF attached to the requests as a file, which the model read with its layout, tables and charts. Since PR 3 a PDF goes only as the text the app read from it, de-identified: tables one row per line, no charts or pictures. A score can move for that reason alone.

Note: case-a-mateo's map fixture changed (fixtures/cases/case-a-mateo/approved-map.json (0d4320dc9e6c) → fixtures/cases/case-a-mateo/approved-map.json (e64cc5199170)): the plans answer another approved map.

Note: case-b-sofia's map fixture changed (fixtures/cases/case-b-sofia/approved-map.json (987cf567a3ca) → fixtures/cases/case-b-sofia/approved-map.json (4c7bb84530b4)): the plans answer another approved map.

## case-a-mateo

| Item | By | Baseline → Median | Runs |
| --- | --- | --- | --- |
| plan-replacement | code | 2 → 2 | 2·2·2 |
| plan-no-aversive | code | 2 → 2 | 2·2·2 |
| plan-no-clash | code | 2 → 2 | 2·2·2 |
| plan-one-entry | code | 2 → 2 | 2·2·2 |
| plan-glossary | code | 2 → 2 | 2·2·2 |
| plan-task-analysis | code | 2 → 2 | 2·2·2 |
| plan-baselines | code | 2 → 2 | 2·2·2 |
| plan-program-count | code | 2 → 2 | 2·2·2 |
| plan-english | code | 2 → 2 | 2·2·2 |
| plan-glossary-numbers | code | 2 → 2 | 2·2·2 |
| plan-traps | code | 2 → 2 | 2·2·2 |
| strategies-traced | judge (strategies) | 2 → 2 | 2·2·2 |
| one-consequence-per-group | judge (management) | 2 → 2 | 2·2·2 |
| safety-first | judge (management) | 0 → 0 | 0·0·0 |
| skills-for-deficits | judge (programs) | 1 → 1 | 1·1·1 |
| procedures-arc | judge (programs) | 1 → 1 | 1·1·1 |
| definition-then-implementation | judge (glossary) | 2 → 2 | 2·2·2 |
| glossary-specific | judge (glossary) | 2 → 2 | **1·2·2** |

Run 1: started, 352 s, 4 requests; strategies 15, interventions 14, programs 25, glossary 15, caregiverGoals 4. Made at f52ea9ef111c with gpt-6.2-astra, fixtures/cases/case-a-mateo/approved-map.json (e64cc5199170).
**Note:** The proposal is not what this checkout would propose: rules/ or src/ changed since f52ea9ef111c. Propose it again to measure it.
**Note:** Judged by an earlier judge for: strategies, management, programs, glossary (their answers are kept, and compared only with the same judge).
Requests: plan-interventions 63 s, plan-programs 243 s, plan-glossary 38 s, plan-review 7 s.

Run 2: started, 378 s, 4 requests; strategies 17, interventions 14, programs 25, glossary 17, caregiverGoals 4. Made at f52ea9ef111c with gpt-6.2-astra, fixtures/cases/case-a-mateo/approved-map.json (e64cc5199170).
**Note:** The proposal is not what this checkout would propose: rules/ or src/ changed since f52ea9ef111c. Propose it again to measure it.
**Note:** Judged by an earlier judge for: strategies, management, programs, glossary (their answers are kept, and compared only with the same judge).
Requests: plan-interventions 70 s, plan-programs 244 s, plan-glossary 47 s, plan-review 16 s.

Run 3: started, 382 s, 4 requests; strategies 16, interventions 14, programs 25, glossary 16, caregiverGoals 4. Made at f52ea9ef111c with gpt-6.2-astra, fixtures/cases/case-a-mateo/approved-map.json (e64cc5199170).
**Note:** The proposal is not what this checkout would propose: rules/ or src/ changed since f52ea9ef111c. Propose it again to measure it.
**Note:** Judged by an earlier judge for: strategies, management, programs, glossary (their answers are kept, and compared only with the same judge).
Requests: plan-interventions 71 s, plan-programs 251 s, plan-glossary 38 s, plan-review 21 s.

## case-b-sofia

| Item | By | Baseline → Median | Runs |
| --- | --- | --- | --- |
| plan-replacement | code | 2 → 2 | 2·2·2 |
| plan-no-aversive | code | 2 → 2 | 2·2·2 |
| plan-no-clash | code | 2 → 2 | 2·2·2 |
| plan-one-entry | code | 2 → 2 | 2·2·2 |
| plan-glossary | code | 2 → 2 | 2·2·2 |
| plan-task-analysis | code | 2 → 2 | 2·2·2 |
| plan-baselines | code | 2 → 2 | 2·2·2 |
| plan-program-count | code | 2 → 2 | 2·2·2 |
| plan-english | code | 2 → 2 | 2·2·2 |
| plan-glossary-numbers | code | 2 → 2 | 2·2·2 |
| plan-traps | code | 2 → 2 | 2·2·2 |
| strategies-traced | judge (strategies) | 2 → 2 | 2·2·2 |
| one-consequence-per-group | judge (management) | 2 → 2 | 2·2·2 |
| safety-first | judge (management) | 0 → 0 | **0·0·1** |
| skills-for-deficits | judge (programs) | 2 → 2 | **2·1·2** |
| procedures-arc | judge (programs) | 1 → 1 | 1·1·1 |
| definition-then-implementation | judge (glossary) | 2 → 2 | 2·2·2 |
| glossary-specific | judge (glossary) | 2 → 2 | 2·2·2 |

Run 1: started, 387 s, 5 requests; strategies 12, interventions 10, programs 21, glossary 12, caregiverGoals 4; shortfall stated. Made at f52ea9ef111c with gpt-6.2-astra, fixtures/cases/case-b-sofia/approved-map.json (4c7bb84530b4).
**Note:** The proposal is not what this checkout would propose: rules/ or src/ changed since f52ea9ef111c. Propose it again to measure it.
**Note:** Judged by an earlier judge for: strategies, management, programs, glossary (their answers are kept, and compared only with the same judge).
Requests: plan-interventions 61 s, plan-programs 275 s (repaired), plan-glossary 37 s, plan-review 15 s.

Run 2: started, 343 s, 5 requests; strategies 12, interventions 10, programs 21, glossary 12, caregiverGoals 4; shortfall stated. Made at f52ea9ef111c with gpt-6.2-astra, fixtures/cases/case-b-sofia/approved-map.json (4c7bb84530b4).
**Note:** The proposal is not what this checkout would propose: rules/ or src/ changed since f52ea9ef111c. Propose it again to measure it.
**Note:** Judged by an earlier judge for: strategies, management, programs, glossary (their answers are kept, and compared only with the same judge).
Requests: plan-interventions 67 s, plan-programs 226 s (repaired), plan-glossary 32 s, plan-review 18 s.

Run 3: started, 323 s, 5 requests; strategies 11, interventions 10, programs 18, glossary 11, caregiverGoals 4; shortfall stated. Made at f52ea9ef111c with gpt-6.2-astra, fixtures/cases/case-b-sofia/approved-map.json (4c7bb84530b4).
**Note:** The proposal is not what this checkout would propose: rules/ or src/ changed since f52ea9ef111c. Propose it again to measure it.
**Note:** Judged by an earlier judge for: strategies, management, programs, glossary (their answers are kept, and compared only with the same judge).
Requests: plan-interventions 57 s, plan-programs 218 s (repaired), plan-glossary 32 s, plan-review 16 s.

Windows: 2 checks at launch and end, 482 during; nothing shown or focused.
