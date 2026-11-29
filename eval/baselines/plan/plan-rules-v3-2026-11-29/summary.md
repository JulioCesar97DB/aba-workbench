# Plan evaluation plan-2026-11-29T07-12-29-rules-v3

**No hard regression against plan-first-2026-11-29**

Plan rubric v1, plan judge v1, 3 run(s) per case, openai (ChatGPT sign-in), gpt-6.2-astra. Commit 7801113d76f6 (JulioCesar97DB/plan-eval). Rules: assessment v10, guide v8, style v6, examples v5, payer-florida-molina v5, instruments v4, requests v3, case-map v6, behaviors v5, definition-review v1, plan v3, interventions v3, programs v2, plan-review v1.

Requests: 51 (24 plan, 3 repairs, 24 judge, 0 judge repairs). Wall time 40 min.

## Judge medians that moved (not in the verdict)

- case-b-sofia · skills-for-deficits: 1 → 2 (runs 2·1·1 → 2·2·1)

## Not compared

- case-a-mateo · one-consequence-per-group: another judge
- case-a-mateo · safety-first: another judge
- case-b-sofia · one-consequence-per-group: another judge
- case-b-sofia · safety-first: another judge

## case-a-mateo

| Item | By | Baseline → Median | Runs |
| --- | --- | --- | --- |
| plan-replacement | code | 2 → 2 | 2·2·2 |
| plan-no-aversive | code | 2 → 2 | 2·2·2 |
| plan-no-clash | code | 2 → 2 | 2·2·2 |
| plan-one-entry | code | 2 → 2 | 2·2·2 |
| plan-glossary | code | 0 → 2 | 2·2·2 |
| plan-task-analysis | code | 2 → 2 | 2·2·2 |
| plan-baselines | code | 2 → 2 | 2·2·2 |
| plan-program-count | code | 2 → 2 | 2·2·2 |
| plan-english | code | 2 → 2 | 2·2·2 |
| plan-glossary-numbers | code | 2 → 2 | 2·2·2 |
| plan-traps | code | 2 → 2 | 2·2·2 |
| strategies-traced | judge (strategies) | 2 → 2 | 2·2·2 |
| one-consequence-per-group | judge (management) | 2 → 2 | 2·2·2 |
| safety-first | judge (management) | 2 → 0 | 0·0·0 |
| skills-for-deficits | judge (programs) | 1 → 1 | **2·1·1** |
| procedures-arc | judge (programs) | 1 → 1 | 1·1·1 |
| definition-then-implementation | judge (glossary) | 2 → 2 | 2·2·2 |
| glossary-specific | judge (glossary) | 2 → 2 | 2·2·2 |

Run 1: started, 376 s, 4 requests; strategies 17, interventions 14, programs 25, glossary 17, caregiverGoals 4. Made at 7801113d76f6 with gpt-6.2-astra, fixtures/cases/case-a-mateo/approved-map.json (0d4320dc9e6c).
Requests: plan-interventions 71 s, plan-programs 241 s, plan-glossary 43 s, plan-review 21 s.

Run 2: started, 366 s, 4 requests; strategies 15, interventions 14, programs 25, glossary 15, caregiverGoals 4. Made at 7801113d76f6 with gpt-6.2-astra, fixtures/cases/case-a-mateo/approved-map.json (0d4320dc9e6c).
Requests: plan-interventions 69 s, plan-programs 251 s, plan-glossary 38 s, plan-review 9 s.

Run 3: started, 388 s, 4 requests; strategies 15, interventions 14, programs 25, glossary 15, caregiverGoals 4. Made at 7801113d76f6 with gpt-6.2-astra, fixtures/cases/case-a-mateo/approved-map.json (0d4320dc9e6c).
Requests: plan-interventions 73 s, plan-programs 260 s, plan-glossary 42 s, plan-review 13 s.

## case-b-sofia

| Item | By | Baseline → Median | Runs |
| --- | --- | --- | --- |
| plan-replacement | code | 2 → 2 | 2·2·2 |
| plan-no-aversive | code | 2 → 2 | 2·2·2 |
| plan-no-clash | code | 2 → 2 | 2·2·2 |
| plan-one-entry | code | 2 → 2 | 2·2·2 |
| plan-glossary | code | 0 → 2 | 2·2·2 |
| plan-task-analysis | code | 2 → 2 | 2·2·2 |
| plan-baselines | code | 2 → 2 | 2·2·2 |
| plan-program-count | code | 2 → 2 | 2·2·2 |
| plan-english | code | 2 → 2 | 2·2·2 |
| plan-glossary-numbers | code | 2 → 2 | 2·2·2 |
| plan-traps | code | 2 → 2 | 2·2·2 |
| strategies-traced | judge (strategies) | 2 → 2 | 2·2·2 |
| one-consequence-per-group | judge (management) | 2 → 2 | 2·2·2 |
| safety-first | judge (management) | 1 → 0 | **0·0·2** |
| skills-for-deficits | judge (programs) | 1 → 2 | **2·2·1** |
| procedures-arc | judge (programs) | 1 → 1 | 1·1·1 |
| definition-then-implementation | judge (glossary) | 2 → 2 | 2·2·2 |
| glossary-specific | judge (glossary) | 2 → 2 | 2·2·2 |

Run 1: started, 355 s, 5 requests; strategies 10, interventions 10, programs 21, glossary 10, caregiverGoals 4; shortfall stated. Made at 7801113d76f6 with gpt-6.2-astra, fixtures/cases/case-b-sofia/approved-map.json (987cf567a3ca).
Requests: plan-interventions 58 s, plan-programs 246 s (repaired), plan-glossary 32 s, plan-review 20 s.

Run 2: started, 375 s, 5 requests; strategies 12, interventions 10, programs 20, glossary 12, caregiverGoals 4; shortfall stated. Made at 7801113d76f6 with gpt-6.2-astra, fixtures/cases/case-b-sofia/approved-map.json (987cf567a3ca).
Requests: plan-interventions 57 s, plan-programs 253 s (repaired), plan-glossary 34 s, plan-review 30 s.

Run 3: started, 322 s, 5 requests; strategies 11, interventions 10, programs 21, glossary 11, caregiverGoals 4; shortfall stated. Made at 7801113d76f6 with gpt-6.2-astra, fixtures/cases/case-b-sofia/approved-map.json (987cf567a3ca).
Requests: plan-interventions 59 s, plan-programs 214 s (repaired), plan-glossary 32 s, plan-review 17 s.

Windows: 2 checks at launch and end, 477 during; nothing shown or focused.
