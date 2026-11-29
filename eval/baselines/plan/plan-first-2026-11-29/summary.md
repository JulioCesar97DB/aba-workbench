# Plan evaluation plan-2026-11-29T05-58-22-first-calibrated

**No baseline to compare with**

Plan rubric v1, plan judge v1, 3 run(s) per case, openai (ChatGPT sign-in), gpt-6.2-astra. Commit 7bce7cd374da (JulioCesar97DB/plan-eval). Rules: assessment v10, guide v8, style v6, examples v5, payer-florida-molina v5, instruments v4, requests v3, case-map v6, behaviors v5, definition-review v1, plan v2, interventions v3, programs v2, plan-review v1.

Requests: 58 (24 plan, 4 repairs, 30 judge, 0 judge repairs). Wall time 42 min.

## case-a-mateo

| Item | By | Median | Runs |
| --- | --- | --- | --- |
| plan-replacement | code | 2 | 2·2·2 |
| plan-no-aversive | code | 2 | 2·2·2 |
| plan-no-clash | code | 2 | 2·2·2 |
| plan-one-entry | code | 2 | 2·2·2 |
| plan-glossary | code | 2 | 2·2·2 |
| plan-task-analysis | code | 2 | 2·2·2 |
| plan-baselines | code | 2 | 2·2·2 |
| plan-program-count | code | 2 | 2·2·2 |
| plan-english | code | 2 | 2·2·2 |
| plan-glossary-numbers | code | 2 | 2·2·2 |
| plan-traps | code | 1 | **1·2·1** |
| strategies-traced | judge (strategies) | 2 | 2·2·2 |
| one-consequence-per-group | judge (management) | 2 | 2·2·2 |
| safety-first | judge (management) | 2 | 2·2·2 |
| skills-for-deficits | judge (programs) | 1 | 1·1·1 |
| procedures-arc | judge (programs) | 1 | 1·1·1 |
| definition-then-implementation | judge (glossary) | 2 | 2·2·2 |
| glossary-specific | judge (glossary) | 2 | 2·2·2 |

Run 1: started, 378 s; strategies 16, interventions 14, programs 25, glossary 16, caregiverGoals 4.
Requests: plan-interventions 71 s, plan-programs 254 s (repaired), plan-glossary 45 s, plan-review 8 s.
- traps: open-cup-caregiver: Drinking from an open cup gives no percent, not the 20% the report states

Run 2: started, 381 s; strategies 18, interventions 14, programs 25, glossary 18, caregiverGoals 4.
Requests: plan-interventions 74 s, plan-programs 236 s, plan-glossary 45 s, plan-review 25 s.

Run 3: started, 364 s; strategies 15, interventions 14, programs 25, glossary 15, caregiverGoals 4.
Requests: plan-interventions 70 s, plan-programs 247 s, plan-glossary 39 s, plan-review 9 s.
- traps: open-cup-caregiver: Drinking from an open cup gives no percent, not the 20% the report states

## case-b-sofia

| Item | By | Median | Runs |
| --- | --- | --- | --- |
| plan-replacement | code | 2 | 2·2·2 |
| plan-no-aversive | code | 2 | 2·2·2 |
| plan-no-clash | code | 2 | 2·2·2 |
| plan-one-entry | code | 2 | 2·2·2 |
| plan-glossary | code | 2 | 2·2·2 |
| plan-task-analysis | code | 2 | 2·2·2 |
| plan-baselines | code | 2 | 2·2·2 |
| plan-program-count | code | 2 | 2·2·2 |
| plan-english | code | 2 | 2·2·2 |
| plan-glossary-numbers | code | 2 | 2·2·2 |
| plan-traps | code | 2 | 2·2·2 |
| strategies-traced | judge (strategies) | 2 | 2·2·2 |
| one-consequence-per-group | judge (management) | 2 | 2·2·2 |
| safety-first | judge (management) | 1 | 1·1·1 |
| skills-for-deficits | judge (programs) | 1 | **2·1·1** |
| procedures-arc | judge (programs) | 1 | 1·1·1 |
| definition-then-implementation | judge (glossary) | 2 | 2·2·2 |
| glossary-specific | judge (glossary) | 2 | 2·2·2 |

Run 1: started, 375 s; strategies 14, interventions 10, programs 20, glossary 14, caregiverGoals 4; shortfall stated.
Requests: plan-interventions 67 s, plan-programs 250 s (repaired), plan-glossary 36 s, plan-review 22 s.

Run 2: started, 342 s; strategies 14, interventions 10, programs 19, glossary 14, caregiverGoals 4; shortfall stated.
Requests: plan-interventions 68 s, plan-programs 230 s (repaired), plan-glossary 40 s, plan-review 4 s.

Run 3: started, 378 s; strategies 13, interventions 10, programs 22, glossary 13, caregiverGoals 4; shortfall stated.
Requests: plan-interventions 64 s, plan-programs 269 s (repaired), plan-glossary 37 s, plan-review 9 s.

Windows: 4 checks at launch and end, 498 during; nothing shown or focused.
