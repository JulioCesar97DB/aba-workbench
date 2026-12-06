# Accepted evaluation runs

Each folder here is one accepted run of `pnpm eval` (owner's decision, 2026-11-23: accepted baselines are committed; every run is written to the gitignored `eval-results/`). A folder holds that run's `results.json` and `summary.md`. The drafts in them are of the invented cases only.

- **Accepting a run:** accept it when the owner (or the BCBA's verdict) accepts the rules it was drafted with. `pnpm eval --accept <name>` saves the run as `eval/baselines/<name>/`; commit it with the rules change it measured.
- **What is refused:** an invalid run (a window showed), a rehearsal (`--rehearse`), a run from a checkout with uncommitted changes in `rules/`, `src/` or `eval/`, and a run where any run of any case has a failed draft, a judge error or an unscored item: an incomplete run never becomes the bar.
  - **Since T9 PR 6** (item 62, decision 9): also a run that does not record how its PDFs were sent, a run with a PDF that was not sent whole as text, or one with a request that was not de-identified.
- **The newest:** `--accept` records when (`acceptedAt`); a comparison with no `--baseline` takes the baseline accepted last, then the one that finished last for those from before.
- **De-identification and PDF text:** a run records `deidentified` for each request and, per case run, how each PDF went (`sentAs`; `docs/evaluation.md`, "De-identification, PDF text and the screen before each send"). The baselines before T9 PR 6 record neither: they were drafted with each PDF attached as a file and nothing de-identified, and a comparison with them says so.
- **No local paths:** a baseline names checkouts by a label and a commit, never by a path. `--accept` refuses to write one that still holds a local path, the home folder or the user name.
- **All runs:** a baseline holds every run of each case (3 by default: texts, findings, judge answers and scores) and their medians, so its drafts can be checked and judged again run by run.
- **Comparing:** `pnpm eval` compares medians with the newest accepted run of the same kind, or with `--baseline <name>`.
  - Every stored run of the baseline is checked again with the current checks, and its medians are worked out again.
  - Its runs are judged again when the baseline's judge differs from this one.

  The baseline's files are never changed by a comparison.

## The section baselines

- **`item157-plan-fill-empty-2026-12-05`** (current, the newest; the Plan step's PR B, item 157, accepted by the owner on 2026-12-05 with the down below).
  - **What it is:** case B only, 3 runs, set up like `pr4-plan-only-2026-12-02` (approved map fixture, accepted plan fixture, PDFs as text, every request de-identified), now with the eleven sections of rubric v4 (Assessments Conducted and Summary and Recommendations added). Drafted at b4c1f3d (run 2026-12-05T01-45-07-item157-plan-fill-empty), judged with judge prompt v6 and checks v8 at d6474d4 after two `--from-run` fills that lost the connection (2026-12-05T04-06-43-item157-from-run, 2026-12-05T06-25-45-item157-from-run-2); compared in run 2026-12-05T23-00-28-item157-from-run-3 and accepted offline from it with no request (run 2026-12-06T02-14-51-item157-accept).
  - **Requests:** 160 over the runs (33 drafts, 30 consistency checks, 66 judge, 0 repairs, 31 judging the baseline's drafts again).
  - **Against `pr4-plan-only-2026-12-02`** (case B; its 27 drafts judged again under rubric v4 and judge v6): on the nine sections both have, judge 108 of 144 against 107, code 207 of 216 against 203. On all eleven: code 254 of 264, judge 133 of 176. The owner accepted this down:
    - **MN repetition 1 → 0** (runs 1·1·1 → 0·0·1, hard): section requests carry the same accepted plan fixture, so this PR's plan drafting is barely exercised here; read as run-to-run noise.
    - **Judge items 2 → 1:** BI ownership (1·2·1), MN thread (2·1·1), MN ownership (1·2·1), SW attribution (1·1·2), EC ownership (1·2·1), RA style (2·1·1).
    - **Up:** code BI repetition 0 → 1, SW repetition 1 → 2, EC shape 1 → 2, MN her-wording 1 → 2, EC her-wording 1 → 2; judge MN style, MN nothing-invented, MN key-facts, DC data-explained, CP thread, CP attribution and CP structure, each 1 → 2.
    - **New sections (no baseline):** AC thread and AC nothing-invented are 0 (0·0·0 for nothing-invented); SR is 2 everywhere but attribution and data-density (1).
  - **Noise:** the runs disagree on 8 of 132 code item scores and 32 of 88 judge item scores.
- **`pr4-plan-only-2026-12-02`** (the previous one; the Plan step's PR 4, accepted by the owner on 2026-12-02 with the downs below).
  - **What it is:** case B only, 3 runs, section requests carrying her accepted plan only (no part of the case map): each run's case given the approved map fixture and the accepted plan fixture (`fixtures/cases/case-b-sofia/accepted-plan.json`), PDFs as text, every request de-identified. Drafted and judged at cb97fcd (run 2026-12-02T22-14-33-pr4-plan-only-ship) with judge prompt v5, which reads her accepted plan; accepted offline from it with no request (run 2026-12-02T22-48-51-pr4-accept).
  - **Requests:** 78 (27 drafts, 24 consistency checks, 27 judge). The comparison reuses the T9 baseline's drafts as judged again under v5 in run 2026-12-02T20-17-47-pr4-plan-in-report (27 requests there).
  - **Against `t9-deid-pdf-text-2026-12-02`** (case B, both judged by judge v5): judge 105 of 144 against 107, code 204 of 216 against 205. The owner accepted these downs:
    - **BI repetition 1 → 0** (runs 1·1·1 → 1·0·0, hard): 12-word overlaps with sections drafted after it (the diagnosis's full name, as in T9, and shared incidents); Background Information gets no plan. Borderline.
    - **RA shape 2 → 1** (hard): 401 and 404 words against her 300 to 400 in 2 of 3 runs. Borderline.
    - **Judge items 2 → 1:** MN structure (1·2·1), MN nothing-invented (1·1·1), SW attribution (1·1·1), FCI attribution (1·1·2), DC structure (1·1·1), DC nothing-invented (1·1·2), DC key-facts (1·1·1). Discharge's three come from one criterion for all skill programs (the judge wants the skills each criterion covers); a per-skill-area criterion comes in a later update.
    - Up: BI ownership, MN thread, FCI nothing-invented, GM style, CP ownership (judge), CP repetition (code).
  - **Case A** is not in it; a comparison with it on case A uses `t9-deid-pdf-text-2026-12-02`.
- **`t9-deid-pdf-text-2026-12-02`** (the previous one; owner's decision 9 of item 62, accepted 2026-12-02 after the re-judge he chose).
  - **What it is:** both cases, 3 runs each, with every PDF sent as its text and every request de-identified (T9).
    - Drafted at f52ea9e (run 2026-12-01T20-16-16-t9-deid-client-fix), with the placeholder instructions that tell the model [CLIENT] is the child's first name.
    - Judged again at d897c6f with judge prompt v3, which reads her confirmed practice (run 2026-12-02T13-55-01-t9-judge-v3).
    - Case A is new to the section baselines.
  - **Requests:** 168 to draft and judge, then 83 to judge every draft again with judge v3: its 54, the 27 stored drafts of `t1-rules-2026-11-27`, and 2 retried after a stream error.
  - **Against `t1-rules-2026-11-27`** (case B, both arms judged by judge v3): no judge item median went down, and 7 went up. Four code item medians went down, each borderline, and the owner accepted them:
    - **BI data-density 2 → 1:** the same IEP minutes sentence ("The IEP provides 300 minutes per week of specialized instruction in general education, 60 minutes per week of speech-language therapy …") in every run. t1 had it in 1 of 3.
    - **SW repetition 2 → 1:** 2 of 3 runs share a 12-word stretch with BI or EC ("according to her individualized education program iep sofía reads at grade level"). t1 failed in 1 of 3.
    - **RA repetition 2 → 1:** 2 of 3 runs share a 12-word stretch with FCI or the Crisis Plan. t1 failed in 1 of 3.
    - **EC shape 2 → 1:** 293, 298 and 298 words against her range of 300 to 450. t1 had 286 words in 1 of 3 runs.
  - **What else differs from t1:** t1 was drafted with older rules: assessment 7 → 11, guide 6 → 8, style 5 → 6, examples 4 → 5, payer 4 → 5, and BI, EC, FCI, GM and RA one version each. Its PDFs went as files and nothing was de-identified. The comparison notes say so.
- **`t1-rules-2026-11-27`** (the previous one): case B only. See "Known gaps".

## The plan stage (`plan/`)

`eval/baselines/plan/<name>/` holds the accepted runs of `pnpm eval-plan` (the Plan step, PR 3), apart from the body stage's: `pnpm eval` never reads them. A plan baseline holds every run's plan as saved, the map input it was checked against, its findings, judge answers and scores, and the medians. `--accept` refuses the same runs as above, and also a run whose map fixture does not match the key. A comparison checks every stored plan of the baseline again with the current checks and key; judge items are compared only where both sides had the same plan judge.

### The plan baselines

- **`plan-t9-deid-pdf-text-2026-12-01`** (current, the newest; item 62, decision 9): both cases, 3 runs each, with PDF text and de-identification on. Proposed at f52ea9e with the placeholder instructions ([CLIENT] is the child's first name), plan rules v4, plan rubric v1. Run plan-2026-12-01T21-14-35-t9-deid-client-fix, 51 requests, accepted offline with no request (again on 2026-12-02 against `plan-rules-v3-2026-11-29`, review r1 S3, so its summary compares with it). Against `plan-rules-v3-2026-11-29`, every median of both cases is the same. No code item went down. Its summary lists the judge items as not compared: the plan judge read de-identified requests on this side only, so it is another judge (review r1 S5), although their medians are equal too. `safety-first` is still 0 (see below).
- **`plan-rules-v3-2026-11-29`** (the previous one): both cases, 3 runs each, proposed with rules/plan.md v3 (section 14's entries name their strategies), case A's map fixture with its ABLLS-R deficits, and case A's follow-up visit inviting DRO. Plan rubric v1 with the review's anchors. 51 requests. DRO is exercised (case A, all 3 runs), and every judge item has the current judge. `safety-first` sits at 0 (0·0·0 and 0·0·2) because rules/plan.md's safety step does not yet ask an entry to say what happens when the situation cannot be made safe (the Crisis Plan): a later improvement there is that rule fix. Its proposals were made with plan rules v3; rules/plan.md v4 (review round 2: wording of the names' capitals and of the example) is measured by the next run against it.
- **`plan-first-2026-11-29`** (kept as the review's record): the first baseline, rescored offline after the review.

### What `plan-first-2026-11-29` does not measure

- **DRO:** no run proposed DRO, so the DRO trap only guards (it has never fired on a real plan).
- **Caregiver goal evidence** (PR 2's point 1) is shown in the report, not scored.
- **Judge items on stored plans:** the plan judge reads a live case, so a stored baseline is not judged again under a new judge; its judge items compare only with the same judge.
- **Its case A plans** answer the map fixture before review finding 9 (no ABLLS-R deficit); the summary notes it until they are proposed again.

## Known gaps

- **`t1-rules-2026-11-27`:**
  - **Risk Assessment drafted with v5:** its drafts are those of T1 fix round 1 (cc1864d). Risk Assessment was re-judged under v6's expectations (7da80cb) but not drafted again, so its drafts were written with Risk Assessment rule v5.
  - **What v6 changes:** it only stops that section restating the caregiver training method and naming a procedure.
  - **Every other section** was drafted with the rules as they are at 7da80cb.
  - **Re-scored offline with checks v5** (review round 1 of T1, no request): both arms' code items were checked again with the fixed checks, and `results.json` and `summary.md` were written again. Only the her-wording false positives in Background and Discharge went away: code 205 → 207 of 216, dev 171 → 173. The judge answers are the stored ones.
  - **Its notes, corrected:** the summary names the dev arm once ("dev-step0-2026-11-23 re-judged", not "re-judged re-judged"). It also says that the dev arm's drafts were all judged again in run 2026-11-27T21-31-23-t1-rules, and later only where the judge changed (finding 10).
  - **Its key is version 2;** case B's key is now version 3 (review round 1: `sw-family` and `fci-father` follow who owns the fact). Version 4 (the owner's decision of 2026-11-27 on her practice) gives `fci-bst` the rules as its source and adds `fci-training-language`. Other judge expectations changed after it was judged: Background and Family/Caregiver Involvement (review round 1) and Medical Necessity (the same decision). So the next comparison notes that the key changed and re-judges Background, Medical Necessity, Strengths and Weaknesses and Family/Caregiver Involvement in both arms.

- **`dev-2026-11-23`:**
  - **One run:** it is from before runs, one run of case B. It is read as a single run, whose medians are its own scores, and a comparison with it notes that the run counts differ.
  - **`generation` is `null`** in every section: the model that served each draft, its tokens and the rules versions it was drafted with.
  - **Why:** the drafts were made on 2026-11-23 before the harness read them from the case file, so these were never recorded. This is not a harness bug, and they cannot come back without drafting again.
  - **What is known:** the drafts were written with `dev`'s rules at 363e3d7 (the run's `drafting.rulesVersions` lists them) on GPT-6.2 Astra through the ChatGPT sign-in.
  - **What is recorded:** the drafts themselves, their checks and their judge records. Runs from fa44083 onward record `generation` for every draft.
