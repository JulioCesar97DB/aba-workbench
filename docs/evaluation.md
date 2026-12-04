# The evaluation set: `pnpm eval`

The core of the project is the AI's knowledge: how well it writes an ABA initial assessment with a logical thread and in her style. A rules change must pass this evaluation set before it reaches the BCBA (owner's decision, 2026-11-23). The set is made of invented cases, scored with a rubric (`eval/RUBRIC.md`, version 2).

## What a run does

1. **It starts the app hidden.** It builds the app (`pnpm build`) and starts it with `--hidden`: no window shown, no Dock icon, never the focus.
   - **Profile and home:** the app runs on the eval profile (`--user-data-dir`) and a temporary home folder (`--home-folder`), both outside `~/ABA Workbench` and Documents.
   - **Window checks:** visible windows, the Dock icon and focused windows are checked at launch, every 5 seconds while the app runs, and before it closes.
   - **Fail-closed:** anything shown or focused kills the app and stops the run. A window at the end marks the run invalid: it is never compared or accepted.
   - **No dialog:** the harness replaces the app's message boxes right after launch, as the window tests do. The app itself is unchanged: `--hidden` never changes how it closes or asks. A box the app asks for (the "unsaved changes" question, say) is recorded, answered with its second button ("Close anyway"), and makes the run invalid. The window is closed before the app quits, so a question asked on close is recorded too.
   - **Old checkouts refused:** `--draft-app` refuses a checkout that has no hidden mode.
2. **It runs each case 3 times** (`--runs`, owner's decision of 2026-11-23: the AI drafts differently each time, and so does the judge, so one run per case is too noisy to gate on). It takes every case in `fixtures/cases/` that has a `key.json`, or the ones named with `--cases`. Each run is a case of its own in the app:
   - it creates the case and adds its sources (PDFs as dropped bytes), her session notes and her standing instructions for **every** section (the key's text, or cleared, since the eval profile is kept between runs), through `window.aba` as she would;
   - it drafts the eleven narrative sections in report order, fully (Assessments Conducted and Summary and Recommendations since T6). In the default **chained** mode (owner's decision) each draft is approved before the next one, so the app's own consistency check runs after drafts 2 to 11.
3. **It runs the automatic checks** on every section of every run (`eval/checks/checks.ts`).
4. **It asks the judge** to score each section of each run on its own, with the other eight drafts of that run as context (owner's decision), through `window.aba.judgeSection`. One judge request per section and run by default: the 3 runs are the judge's 3 samples. With `--judge-samples n` it asks n times in each run and takes that run's median.
5. **It takes the medians.** For each section and item, the score is the median of the runs, and the spread (every run's score) is kept next to it. An item that any run could not score is unscored. A check fails when it finds something in most runs (2 of 3).
6. **It writes `eval-results/<run>/`** (gitignored):
   - `results.json`: every run (texts, findings, judge answers, scores) and the medians, with labels and commits instead of paths;
   - `summary.md`: the verdict, a median table per case (baseline → this run), the spread of every item over the runs, requests, windows;
   - `comparison.json` and `baseline-as-compared.json`;
   - `drafts/<case>/run-<n>/<section>.txt`.
7. **It compares** the medians with those of the newest accepted run in `eval/baselines/` (committed; owner's decision):
   - every stored run of the baseline is checked again with the current checks;
   - where the baseline was judged by another judge, its drafts are judged again in the same run by this judge, run by run (see "The verdict").

Every request takes the path her requests take:

1. `window.aba` (the preload);
2. the main process's section service;
3. `prepareOutgoingRequest` / `prepareJudgeRequest` in `src/main/outgoing.ts`;
4. the provider.

The harness never talks to a provider and never reads the app's credentials file. It reads the case's data file in its own temporary home, to record each draft's model, tokens and rules versions.

## The verdict

Both sides are compared on their medians (owner's decision, 2026-11-23).

- **REGRESSION** (exit code 2), the hard verdict, on any of these:
  - a code item's median went down;
  - a check that passed in the baseline (it found something in at most half of its runs) fails in most runs now;
  - an item scored in the baseline is not scored now: some run could not score it (a failed draft, or no valid judge answer). `--from-run` fills a missing judge answer in the run that lacks it.

  The rules change does not go to her.
- **No hard regression** (exit code 0). Judge item medians that went up or down are listed **apart from the verdict**, for the sections both runs had the same judge in every run.
- **Noise stays visible, not in the verdict.** A drop in one run of three leaves the median and the majority as they were. The summary shows every run's score for every item (**bold** where the runs disagree), and each change in the lists comes with its runs, as in `2 → 1 (runs 2·2·2 → 1·1·2)`.
- **Not compared, and said so:** an item the baseline could not score is listed under "Not compared: the baseline could not score these", never skipped in silence. The checks of a section that some baseline run has no draft of are not compared either (the failing count would be read against runs that never had a text) and are listed under "Checks not compared". The verdict line names both.
- **Run counts:** `--runs` takes 1, 3 or 5, an odd count, so a median and a majority never tie (owner's choice). A baseline with another run count is still compared, each side on its own medians, with a note; results from before runs (such as `dev-2026-11-23`) are read as a single run.
  - **Fewer runs than the baseline:** a 1-run comparison with a 3-run baseline carries one run's drafting and judging noise, which the medians were brought in to absorb. Its hard verdict is not reliable, and the note says so: each single run of `dev-step0-2026-11-23`, compared with that baseline's own medians, reads REGRESSION. Run as many runs as the baseline to decide.
- **NOT COMPARED** (exit code 3): another rubric version, another provider (a rehearsal against a real run) or another drafting mode. A baseline of another rubric version is compared after all when this run checked and judged every one of its stored drafts again (below).
- **INVALID** (exit code 1): a window, the Dock icon or the focus showed, or the app asked for a dialog.

**The same judge.** A judge record carries a fingerprint: the judge's prompt version and code, its inputs for the section (rubric, expectations, payer facts, key facts and notes, her notes and instructions), the model and the number of samples. The drafts it judges are not part of it.
- Judge items are compared only between sections whose runs all carry the same fingerprint, on both sides.
- When the baseline's fingerprint differs, the run first judges the baseline's drafts again with this judge, which costs 9 requests per case for each of the baseline's runs.

**A baseline of another rubric version** (owner's approval, 2026-11-27). When the rubric version goes up, a baseline accepted under the old one counts as scored by the new one only when every stored draft of every case this run compares was checked again and judged again in this same run, with a valid answer for every sample (`adoptRubricWhenRescored` in `eval/results.ts`). Then its arm is its stored drafts, re-judged, not drafted again, and the summary's notes say so. A baseline judged again only in part (a case, a run or a section left out, or a judge error) is still not compared. The rubric's fingerprint is part of the judge's, so a new rubric always judges the baseline's drafts again: 9 requests per case and baseline run.

**Findings under a rule pending her answer** are listed as provisional and never scored (a caregiver called by her given name was one until her answers of 2026-11-27; it is scored now). Key facts that rest on her unconfirmed standard practice are left out of the judge's list. A key fact that rests on her confirmed practice as the rules state it (owner's decision, 2026-11-27: Behavioral Skills Training in person, in the family's language) names `rules` as its source, a reserved source that is always loaded (`RULES_SOURCE` in `eval/key.ts`).

## De-identification, PDF text and the screen before each send (T9)

Every run measures the app as she uses it since T9: PDFs go as text and every request is de-identified (item 62, decision 9: the two are measured together, in one baseline).

- **The client sheet:** each fixture case's `case.json` holds an invented client sheet, saved into the case through `window.aba` as she fills in the form (`eval/client-sheet.ts`). Every request of the run is de-identified with it, and each draft and plan request records `deidentified`.
- **PDF text:** a PDF is added as dropped bytes, read once by the app's PDF reading process, and only its text goes. Each case run records how each PDF went (`sentAs` in `results.json`, `eval/sent-as.ts`): its status, pages, pages without text, flagged pages, characters and the reader's version. The summary has one line per case, "How <case> was sent".
- **The screen before each send:** the harnesses (`pnpm eval`, `eval-plan`, `map-verify`, `plan-verify`) start the app with `--send-unreviewed`, so nothing waits for an answer no one can give. A packaged app ignores the switch. This sends what the app sends:
  - the screen decides only whether a prepared (de-identified) request goes, never what it holds (`runSectionGeneration` sends the prompt `prepareOutgoingRequest` built, after `clearToSend`);
  - every choice she makes on it edits the client sheet, which the fixture sheet already is.
  - **The one difference:** a value listed for her review makes the app wait for her decision; a scripted run sends it as it is, which is her "Puede ir tal cual". Each case run records those values with why they were listed and the words they were found in, and the summary names them. On the fixture cases they are words she would let go: "Male", "Motor", "Salud" and "Community" (sound-alike), "mati" in "Automatic" and "vale" in "equivalent" (a name inside a word).
- **What keeps a run from being accepted** (besides the rules in `eval/baselines/README.md`): a run that does not record how its PDFs were sent, a PDF not sent (a scan, an unreadable file, a PDF still being read), a PDF with pages without text, or a draft or plan request that was not de-identified.
- **Resuming a partial run** (`--from-run` on a run that stopped): every run records the cases it was given (`selectedCases`), and a resume drafts only those it had not reached, never others; one that does not record them needs `--cases`. The missing cases are drafted by this checkout, so a resume is refused when the run was drafted by another checkout or when `rules/` or `src/` changed since its commit.
- **The newest baseline** (when no `--baseline` is given) is the one accepted last (`acceptedAt`, written by `--accept`), then, for baselines from before, the one that finished last.
- **Comparing with a baseline from before:** the comparison says so in its notes when the two sides differ. "De-identification differs" says the requests carry placeholders in place of the client's details. "PDFs went differently" says that the accepted baselines before T9 PR 6 (`t1-rules-2026-11-27`, `plan-rules-v3-2026-11-29` and older) were drafted with each PDF attached as a file, read by the model with its layout, tables and charts, and that now only the text goes. A score can move for either reason alone.
- **The payload sweep** of every mock run (`--rehearse`) reads each request body for the sheet's five fields; a value found fails the run.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm eval --sign-in` | The first time only: opens OpenAI's sign-in page in the browser for the eval profile, then runs |
| `pnpm eval` | A real run on the ChatGPT sign-in of the eval profile |
| `pnpm eval --rehearse` | The whole run with a fake provider inside the app's main process: no request leaves the computer, nothing is spent. It uses a profile of its own, deleted afterwards |
| `pnpm eval --draft-app <checkout>` | Drafts with another checkout's app (its rules and its code, built there with `pnpm build`), and judges with this one. Use it to compare a rules branch with `dev` |
| `pnpm eval --runs <n>` | Runs each case n times, each drafted and judged on its own, and compares the medians: 1, 3 or 5 (default 3) |
| `pnpm eval --from-run <run folder>` | Takes every run's drafts from that run (no drafting), checks them again, and asks the judge only for the sections of each run with no answer from this same judge. Keeps that run's run count |
| `pnpm eval --rejudge <run folder>` | Takes every run's drafts from that run, checks them again, and judges every section of every run again. Also takes a baseline's folder |
| `pnpm eval --judge-samples <n>` | Judges each section n times (1 to 5) in each run and takes that run's median (default 1: the runs are the samples) |
| `pnpm eval --cases case-b-sofia` | Only these cases |
| `pnpm eval --mode independent` | Drafts without approving, so no consistency checks |
| `pnpm eval --baseline <name>` | Compares with `eval/baselines/<name>/` instead of the newest |
| `pnpm eval --baseline-run <run folder>` | Compares with the baseline as that earlier run compared it (its `baseline-as-compared.json`): every draft is checked again, and only the sections whose judge changed are judged again. Use it to measure a rules fix against the same dev arm without paying for every baseline judgement again. Its note says in which run the baseline's drafts were all judged again, and that this run judged them again only where the judge changed |
| `pnpm eval --accept <name>` | Also saves the run as `eval/baselines/<name>/`, with every path stripped (commit it). Refused for an invalid run, a rehearsal, a checkout with uncommitted changes in `rules/`, `src/` or `eval/`, and a run with a failed draft, a judge error or an unscored item in any run (fill it with `--from-run`, or run again for a failed draft) |
| `pnpm eval --map <fixture>` | Gives each run's case an invented case map, approved part by part, before its sections are drafted (the Plan step's PR 0; since PR 4 section requests carry only the accepted plan, whose function blocks name the approved behaviors). See "The approved map" below |
| `pnpm eval --label <text>`, `--no-build` | Names the run folder; uses the apps as already built |

**The eval profile** is `~/.aba-workbench-eval/profile`. It is owner-only and kept signed in between runs (owner's decision), so the owner signs in once. A fresh temporary home folder is used for every run and deleted at the end, even when the run fails.

**Requests per comparison** (chained mode, 3 runs, one judge sample per run):

- **per case and run:** 9 drafts + 8 consistency checks + 9 judge = 26;
- **per case:** 3 × 26 = **78**, plus up to 9 repair requests per run and one retry for each request that fails on the provider's side;
- **plus 9 per case for each of the baseline's runs** whose drafts need judging again (another judge);
- **plus** one free model-list call to check the sign-in before anything is spent.

`--rejudge` costs 9 judge requests per case and run (27 with 3 runs) and drafts nothing. `--from-run` costs only the missing judge answers. The writing and the judge both spend the owner's ChatGPT Pro plan (no money).

**Saved as it goes:**
- The run writes `results.json` once every run of a case is drafted, and again after each of its runs is judged. Until the run ends, that file carries `partial: true`: a partial run is never compared or accepted.
- Each answer on the baseline's drafts is written to `baseline-judged.json` as it comes.
- So a run that fails while judging, its own drafts or the baseline's, keeps every judge answer already paid for. Resume it with `pnpm eval --from-run <that run folder>` and the same baseline option: it drafts nothing, judges only what has no answer from this judge yet, and reuses a saved baseline answer when it is for the same baseline, draft (by its text) and judge.
- **What is not kept:** a case's drafts are saved only once all its runs are drafted, because `--from-run` cannot draft the missing runs. A failure while drafting loses that case's drafts so far, and the run is started again. A multi-case run that fails in a later case resumes only the cases its partial `results.json` holds.
- A partial `results.json` has no `summary.md` next to it.

**Reproducible from the stored drafts:** `results.json` keeps every run's texts, so `--from-run` and `--rejudge` check and judge them again run by run without drafting, and the compare checks every stored run of the baseline again.

**Comparing a rules branch with `dev` on case B:**

```sh
pnpm eval --cases case-b-sofia --draft-app <a checkout of the branch> --label branch --baseline <name>
```

The judge is always this branch's app, so both runs are measured by the same judge.

## The approved map (`--map`)

Section requests carry her accepted plan, whose function blocks name the behaviors of the map she approved (docs/case-map.md, "In section requests"); the plan's requests read the whole approved map. So a body run can be given one: `pnpm eval --cases case-b-sofia --map fixtures/cases/case-b-sofia/approved-map.json`.

- **The fixture** holds invented data only: the two answers of the map's requests (`map-facts`, `map-behaviors`), each ref naming its source by its id in `case.json` or `key.json`. Case B's is built from the real draft of `pnpm map-verify` on 2026-11-28 and corrected as she would approve it: the five behaviors, definitions and functions of her target behavior list, the follow-up call's facts, and no open [CHECK]. `tests/eval-map-fixture.test.ts` runs the app's own checks on it and compares its behaviors with the key's.
- **How it reaches the case** (`eval/map-fixture.ts`): through "Draft the map", as in the app. Its requests are answered inside the app's main process (its fetch wrapped, as the rehearsal does) from the fixture, on a fake Claude key saved for the draft and removed after it; each ref's source id becomes the case's own. The app's code checks every quote against the case's sources and saves the parts; the run stops if a problem is left. The [CHECK]s the app adds where it cannot check a value (numbers quoted from a PDF) are cleared item by item, as she would after checking them, and each part is approved through `window.aba`. Nothing of it leaves the computer, and none of it is in the app: it is installed only into the development build the harness starts hidden. A Claude key already in the eval profile is never written over: the run refuses.
- **Recorded:** `drafting.map` names the fixture and a hash of it; `map-blocks/<case>-run-<n>.txt` keeps the accepted plan blocks each run's sections were sent (no part of the map since PR 4), one per section in the report's order, rendered by the app's code before de-identification. Each draft's own record in the case's data file has `mapUsed`.
- **Requests:** none more on the real route.

### PR 0's evaluations

PR 0 (paused on 2026-11-28, resumed in PR 4) sent the approved map in section requests. Case B, 3 runs, chained, `--map`, ChatGPT sign-in, gpt-6.2-astra, against `t1-rules-2026-11-27`; both rounds came out as REGRESSION:

| | Baseline | Round 1: whole map to every section | Round 2: owned items in full, the rest by name |
| --- | --- | --- | --- |
| Code items (of 216) | 207 | 200 | 204 |
| Judge items (of 144) | 99 | 96 | 87 |
| ChatGPT drafts that read the cache | 19 of 27 | 9 of 27 | 12 of 27 |
| Requests | – | 90 | 91 |

- **Round 1:** sections retold the map's incidents outside their home, in the map's words (repetition failed in four sections); Discharge and Background Information listed raw counts without their meaning; the block was about 50,000 characters, 11,000 to 12,000 tokens more per request.
- **Round 2:** retelling fell (hard repetition regressions from 4 sections to 1), but Discharge wrote the app's computed observation minutes as a run of numbers and dropped the sources' other baselines; Environmental Changes put full dates in the narrative; Risk Assessment ran over its range with every risk's evidence; and with bare names the judge's "thread" fell in five sections.
- **Round 3** (PR 4, against T9) sent each section's own items in full and a thread line for the rest; it regressed too, and the plan-only fallback became the shipped design (baseline `pr4-plan-only-2026-12-02`, eval/baselines/README.md).
- **The ChatGPT layout** that came out of it is kept: the block goes in `instructions` after the fixed first line, so the input (rules and sources) is the same bytes for every section of a case (docs/case-map.md, "In section requests").

Full results: `eval-results/2026-11-28T09-26-19-pr0-map` and `eval-results/2026-11-28T15-52-51-pr0-map-d11` (not in the repository).

## The judge

`src/lib/judge.ts` holds the judge's prompt (versioned, `JUDGE_PROMPT_VERSION`), its JSON schema and the Zod check of its answer.

**The prompt:**

- the judge's fixed instructions (not `rules/`, so a rules change cannot move the bar);
- her confirmed practice (prompt version 3; the owner's decision of 2026-12-02; `eval/practice.ts`): `rules/assessment.md`'s kind 3 and every section's rules marked "confirmed: yes", without their "Not yet settled" part. Text that follows it is her practice, not invented: for example the weekly-probe maintenance in `rules/sections/generalization-and-maintenance.md`, or the designated caregiver in `rules/sections/crisis-plan.md`. Then (version 4) what is not settled with her yet, those parts, as not her practice: a draft that supplies one unmarked invents it. All of it comes first among the documents, the same in every judge request (a provider's prompt cache could reuse it; the runs of 2026-12-01 and 2026-12-02 read nothing from the cache for judge requests). A change to it is another judge (the fingerprint holds the judge's input), so a comparison judges the baseline's drafts again. A test pins kind 3 and refuses a confirmed section file updated after her confirmation;
- the outgoing preparation every judge request gets (review r1 of T9 PR 6, S5): it is de-identified and its system text ends with the placeholder instructions. Both judges' fingerprints hold them (`JUDGE_OUTGOING`), and a plan comparison whose two sides differ in de-identification does not compare judge items;
- the case's sources;
- the rubric items with their anchors, her structure and habits for the section, the payer facts of the section;
- the case key's notes (behaviors and functions, planted gaps, where incidents belong) and the section's facts;
- her session notes and her standing instructions for the section;
- the other eight drafts, and the section under review.

Every input is quoted, so nothing in it can open or close a tag. **The answer:** one score per item with a reason and quotes, and present, partial or absent for each fact.

**Structured output, both ways:**

- The harness first sends the JSON schema. The providers take an optional `outputFormat`; OpenAI sends it as a strict `json_schema` text format. The ChatGPT sign-in route accepted it on every judge request of the first real run.
- If the route refuses it, the rest of the run asks for plain JSON. A transient error is retried before that decision.
- Every answer is validated with Zod (each item and each fact exactly once). An invalid answer gets **one** repair request that quotes it and lists what was wrong.

**Where the judge can be reached:** `window.aba.judgeSection` is answered only by a development build started with `--hidden` (`resolveJudgeEnabled` in `src/main/paths.ts`). A packaged app never registers its channel. Nothing the judge does is saved to the case.

## The parts

| File | What |
| --- | --- |
| `eval/RUBRIC.md`, `eval/rubric.ts` | The rubric: items, anchors, who scores each, her shapes, structure, habits and the payer facts |
| `eval/checks/` | The automatic checks, pure functions (`tests/eval-checks.test.ts`) |
| `eval/key.ts`, `fixtures/cases/*/key.json` | The case key schema and the keys of cases A and B |
| `eval/results.ts` | The results' shape (every run and the medians), scores, medians over samples and over runs, rescoring, the comparison, the summary and the baseline path guard (`tests/eval-rubric.test.ts`) |
| `eval/run.mts` | The run |
| `eval/rehearsal.ts` | The fake provider of `--rehearse` |
| `eval/baselines/` | Accepted runs, committed |
| `src/lib/judge.ts`, `prepareJudgeRequest`, `SectionService.prepareJudge` | The app side of the judge (`tests/eval-app.test.ts`) |

## The plan stage: `pnpm eval-plan`

The plan she gets from "Proponer el plan con la IA" is measured the same way (the Plan step, PR 3; proposal §7, D29), so a change to the plan's rules or requests is measured before it reaches her. The runner is `eval/plan-run.mts`. The rubric is `eval/plan/rubric.ts`, plan rubric version 1, versioned apart from the sections' (`eval/RUBRIC.md`, "The plan stage"). Baselines are kept in `eval/baselines/plan/`.

**The cases.** Every case whose key has a `plan` block:
- **Case A** (Mateo, 4 years 2 months): about 25 programs, with the ABLLS-R.
- **Case B** (Sofía, 9 years 4 months): about 30 programs, with an open item for the hours.

The plan stage does not depend on a map the evaluation drafted. Each case has a committed, invented **approved map fixture** (`fixtures/cases/<case>/approved-map.json`), written from the case key. Every quote in it is word for word in the sources (`tests/eval-plan.test.ts` runs the app's own map checks on it). The fixture is loaded through `window.aba`:
- the map's draft is answered inside the app by a fake on a key only it accepts (`eval/map-fixture.ts`), so no request leaves the computer for the map;
- each part is approved as she would.

**Plan-only sources** (coordinator's answer of 2026-11-29). The key's plan block can list invented sources that only the plan stage loads. The body stage's sources, key and baselines stay as they are. Case A has two:
- an ABLLS-R summary;
- a follow-up home visit, where the family's time-out on the stair appears and the BCBA adds non-compliance (not beginning a direction within 5 seconds) as a sixth target behavior.

**The key's plan block** (`eval/key.ts`):
- the age and program target;
- each function block with the behaviors it must list (the run refuses to accept a fixture whose blocks differ) and the outcomes its replacement may get the child;
- the procedures that must not appear (her never-list, and what this case invites);
- the planted traps.

**What a run does.** For each case, each run (3 by default), through `window.aba` as she would:
1. creates the case with its sources, plan-only sources and session notes;
2. gives it its approved map;
3. proposes the plan: interventions, programs, glossary and the review, with up to one values-only repair each;
4. scores the 11 code items for free (`eval/plan/checks.ts`);
5. asks the plan judge for the 7 judge items, one request per part (strategies, management, programs, glossary).

The app is started hidden and checked as for `pnpm eval`.

**The plan judge** (`src/lib/plan-judge.ts`, `PLAN_JUDGE_PROMPT_VERSION`):
- **What it reads:** the approved map as the plan requests send it, the whole plan as saved, the rubric items of the part, her practice for the part (`PLAN_EXPECTATIONS`, fixed with the rubric) and the key's notes. No sources.
- **Where it runs:** `window.aba.judgePlan` is answered only by a development build started with `--hidden`, like `judgeSection`. Nothing it does is saved to the case.
- **Its answer:** structured, checked with Zod (each item exactly once) and repaired once.

**Saved as it goes.** `eval-results/plan-<time>/` holds:
- `results.json`, written after each proposal and each judge answer (`partial: true` until the end);
- each run's plan (`plan-<case>-run-<n>.json`) and its whole case folder (`cases/<case>/run-<n>/`);
- `summary.md` and `comparison.json` at the end.

`pnpm eval-plan --from-run <that folder>` resumes a run:
- it keeps every finished proposal (its case folder goes back into the temporary home and is opened again) and every answer of the same judge;
- it refuses a kept proposal that was made with other `rules/`, other `src/` that builds the requests (the screen and `src/shared/plan-checks.ts` aside), another model or another map fixture, unless `--repropose-stale` proposes it again. Each run records its `madeAt` (commit, model, fixture, and a hash of the case's sources as loaded and her notes, so a source-only change makes it stale too); older runs are traced to the first run of their `--from-run` chain, and their sources are checked by the commit. An offline rescore labels each case with the map its plans were made from, and the comparison notes a case whose map changed;
- it proposes again only the runs whose proposal failed;
- it judges only what is missing.

**The comparison** follows the owner's rules for the sections:
- the medians of 3 runs on both sides;
- **REGRESSION** (exit code 2) when a code item's median went down, or an item the baseline scored is unscored now;
- judge medians that moved are listed apart, only where every run on both sides had the same judge (its fingerprint: prompt version and code, its input for the part, the model);
- another plan rubric version, or a rehearsal against a real run, is **NOT COMPARED** (exit code 3);
- the baseline's stored plans are checked again with the current checks and key first.

| Command | What it does |
| --- | --- |
| `pnpm eval-plan` | A real run on the ChatGPT sign-in of the eval profile |
| `pnpm eval-plan --rehearse` | The same with fakes only (the map fixture, `eval/plan-rehearsal.ts` for the plan requests and the judge); nothing leaves the computer |
| `pnpm eval-plan --cases case-a-mateo` | Only these cases |
| `pnpm eval-plan --runs <n>` | 1, 3 or 5 runs per case (default 3) |
| `pnpm eval-plan --from-run <run folder>` | Resume, as above |
| `pnpm eval-plan --baseline <name>` | Compare with `eval/baselines/plan/<name>/` (default: the newest of the same kind) |
| `pnpm eval-plan --accept <name>` | Also save the run as `eval/baselines/plan/<name>/`. Refused for an invalid run, a rehearsal, a dirty checkout (`rules/`, `src/`, `eval/`, `fixtures/`), a run with a failed proposal, a judge error, an unscored item, or a map fixture that does not match its key |
| `pnpm eval-plan --max-requests <n>` | A hard cap on this invocation's requests, repairs, fallbacks and retries included. Every request is counted where it leaves the app's main process, and one past the cap is refused there. A proposal starts only if its worst case, 12 requests, still fits. Anything but a whole number from 1 is refused. Resume with `--from-run` and the requests left |
| `pnpm eval-plan --from-run <run> --offline` | Rescores that run's stored plans with the current checks and key: no app, no request. Judge answers are kept, and those of another judge are named in the run's notes (they compare only with the same judge). So is a proposal made with other rules, src, model or map fixture |
| `pnpm eval-plan --from-run <run> --repropose-stale` | Resumes, proposing again every kept run that this checkout would not propose (see below) |
| `pnpm eval-plan --label <text>`, `--no-build` | Names the run folder; uses the app as built |

**Requests per comparison** (3 runs per case):
- **per case and run:** 4 plan requests (interventions, programs, glossary, review), up to 3 repairs, 4 judge requests and up to 4 judge repairs. That is about 9 typical, 15 at most;
- **2 cases:** about 54 typical and 90 at most, on the owner's ChatGPT plan (no money);
- **plus** one retry for each request that fails on the provider's side.

## Growing it

- **More cases:** add a folder to `fixtures/cases/` with its `case.json`, its sources and a `key.json`. The run picks it up. Where the next cases come from is the owner's decision.
- **The later stages** (the case formulation, the plan, the whole-assessment review): their rubric items are already defined in `eval/rubric.ts` with `stage` set and are not scored yet. Each new stage adds:
  - its request kind to the run;
  - its sections to `SECTION_EXPECTATIONS`;
  - its code checks (coverage: every behavior in 8, 10, 13, 14, 19; every procedure in 14 also in 15 and the reverse).
- **Examples in the rules:** the copied-example check reads invented examples by convention:
  - text under a heading that names an example ("## Invented example: ...");
  - blockquotes;
  - a quotation right after "Example:".

  Template phrases with "..." or [brackets] are not examples.

### The accepted plan (`--plan`, judge v5)

`pnpm eval --map fixtures/cases/case-b-sofia/approved-map.json --plan fixtures/cases/case-b-sofia/accepted-plan.json` gives each run's case, after its approved map, the invented accepted plan of case B (the Plan step's PR 4). The plan is typed in through `window.aba` as she would add items by hand, then the fixture's three undecided skill programs are brought back to undecided and one is rejected, so the block's leaving-out and its count ("3 plan items not decided yet") are exercised (`eval/plan-fixture.ts`). The fixture was built from the AI's proposal in run 1 of the plan baseline `plan-t9-deid-pdf-text-2026-12-01` on the same invented map. The run records the fixture by file and hash (`drafting.plan`), and `--from-run` reads it again from there.

Judge prompt v5 (the owner's decision of 2026-12-02) gives the section judge "Her accepted plan for this case" as a document after the case's sources: a strategy, procedure, parameter, program title or caregiver goal named from it by its exact name is hers, not invented and not an unmarked proposal. It is the same for the run's drafts and the baseline's, which are judged again under v5 (their judge fingerprint changes).
