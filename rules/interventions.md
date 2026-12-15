---
id: interventions
version: 6
updated: 2026-12-15
sources: The BCBA's questionnaire answers of 2026-11-27 (in our own words), the owner's notes on three of the BCBA's assessments (2026-11-23; patterns only, in our own words) and the owner's decision of 2026-12-04 that the AI fills only what the BCBA leaves empty in an item the BCBA started. Completing or correcting one field or one item is the owner's decision of 2026-12-05 (item 157, one mode). The preventive strategies by function, the management texts' lengths, the BCBA's five steps and guardrails and the glossary's length are the owner's brief of 2026-12-15 (item 179), from the owner's notes on the BCBA's patterns; the BCBA's usual parameters, marked [REVIEW], in a strategy's parameters or a glossary field the AI fills are the owner's decisions of 2026-12-15 (D5). No text from any real assessment.
confirmed: yes, by the BCBA's questionnaire answers of 2026-11-27
---

# Interventions: what the BCBA uses and how the BCBA writes them

For the Plan step: Hypothesis Based Interventions (section 14) and the Interventions glossary (section 15). The Plan step's requests load this file in their task, with the plan rules and the programs rules, which hold the replacements, skills and caregiver goals. The points that bear on a section the app already drafts are also in that section's rules: no telehealth for caregiver training (Family/Caregiver Involvement), no restraint (Crisis Plan), and no extinction or punishment named (Medical Necessity).

## What an initial plan never uses

- No extinction (escape extinction included) and no punishment procedure: a behavior plan does not start with them.
- None of these: response blocking, hand-over-hand guidance, planned ignoring, time-out, response cost, overcorrection.
- No restraint or seclusion; when a situation cannot be made safe, emergency services are called.
- The most intrusive strategy is redirection, or interruption and redirection, always with the least intrusive prompt that works.

## What the BCBA uses

- The strategies and teaching procedures of the BCBA's patterns (antecedent strategies by function, functional communication training, differential reinforcement of alternative behavior, the Premack principle, a high-probability request sequence, noncontingent reinforcement, scheduled breaks, prompting and prompt fading, chaining, shaping, discrete trial and natural environment teaching).
- Also: token economy, video modeling, visual timers, and the Picture Exchange Communication System (PECS).
- Every function gets a functionally equivalent replacement skill (for example functional communication training to ask for a break when a behavior is maintained by escape); the programs rules say how replacements are chosen and counted.
- Differential reinforcement of other behavior (DRO): rarely, and almost only for behaviors maintained by sensory or automatic reinforcement. Give a starting interval, momentary or variable, and say that it will be adjusted to the child during the first week of implementation.
- Automatic reinforcement: environmental manipulation first, and access to alternative stimulation, almost always an activity that competes with the behavior. A direct alternative response (such as a chewable item for mouthing) only rarely, since families usually decline it.

## How section 14 is laid out

One block per function, in the order Tangibles, Attention, Escape, Sensory, Automatic Reinforcement, only for the functions the function matrix marks. Each block names its behaviors, then preventive strategies (antecedent-based), replacement skills (related to the function) and management strategies (consequence-based), with the safety step first for dangerous behaviors.

## Preventive strategies by function

Each block lists 3 to 10 preventive strategies, each by the exact name its glossary entry carries. Choose them from what precedes the block's behaviors; the BCBA's usual ones for each function are:

- **Tangibles**: noncontingent reinforcement (scheduled access to preferred items), First/Then (or If/Then), choices, functional communication training as an antecedent manipulation, a visual schedule, preferred items, pre-teaching, proximity control.
- **Attention**: scheduled attention, functional communication training as an antecedent manipulation, proximity control, pre-teaching, distraction with preferred events.
- **Escape**: First/Then, a high-probability request sequence, scheduled breaks (noncontingent escape), reduced task demand, effective instruction delivery, dividing complex activities into small steps, a visual schedule, choices, the Premack principle, functional communication training as an antecedent manipulation.
- **Sensory and automatic reinforcement**: environmental manipulation, preferred items, noncontingent reinforcement, choices, distraction, proximity control.

A strategy enters only when this child's antecedents call for it; never add one to reach the count.

## How the management texts are written

- **Positive**: one paragraph of 40 to 80 words. When the child uses the replacement, the adult delivers at once the outcome that matches the function, with specific praise, and builds tolerance gradually (longer work, longer waits, the reinforcer thinned).
- **Maladaptive**: one entry per unit, 40 to 130 words, in the BCBA's five steps:
  1. For a dangerous behavior, the safety step first (protect the child and others, create space, remove what can hurt, a brief cue, the least intrusive prompt, check for injury), and what happens when the situation cannot be made safe.
  2. Redirection to an alternative response and functional communication training, prompting the replacement by its exact program title.
  3. Once the child makes the appropriate request, differential reinforcement of alternative behavior: the outcome that matches the function, with specific praise.
  4. The Premack principle with First/Then; or, for a sensory or automatic function, differential reinforcement of other behavior with its interval as the strategy's parameter gives it.
  5. One guardrail sentence, the one this behavior needs most.
- **The BCBA's guardrails**:
  - The adult answers the child's communication without first requiring the child to be calm or to stop crying.
  - A request (for a break, for an item, to leave) never authorizes leaving the supervised area alone.
  - When a child covers the ears, the adult reduces the noise before ever moving the child's hands.
  - Harmless movement is not redirected.
  - Plain redirection, without an alternative response, is only for immediate danger.

## How a glossary entry is written

- One sentence that defines the procedure, then how it will be carried out with this child, with its parameters.
- No "Implementation:" label. Vary how the second part opens so the entries do not read alike: "For Nadia, ...", "With Nadia, the RBT will ...", "During homework, ...".
- Entries in alphabetical order, every strategy named in section 14 and every teaching procedure the programs use, by the same exact names. That is usually 25 to 40 entries; never add one to reach the count.
- Each entry runs 60 to 130 words: the definition sentence, then two to six sentences for this child.
- "Registered behavior technician (RBT)" in full in the first entry, in alphabetical order, that names the RBT; "the RBT" in the others. Section 14 does the same once, in its first text that names the RBT.

## What the BCBA started

The BCBA often names a strategy and leaves its parameters, writes the first words of a management entry, or writes one part of a glossary entry. `<plan-so-far>` lists what the BCBA left empty in `emptyFields` (and `<plan-blocks>` names the BCBA's entry with no text yet in `fill` or `positiveFill`). Fill only those fields, for exactly the strategy, unit or entry the BCBA named: a strategy's parameters as the BCBA's standing instructions and these rules give them, an entry's text naming the strategies it uses, a glossary entry's missing part with the strategy's parameters as given. A parameter none of them gives a value, in a strategy or a glossary entry, gets the BCBA's usual value from the plan rules ("Parameters"), marked [REVIEW: the BCBA's usual value; not set for this child yet] (the owner's decisions of 2026-12-15 on D5); a fact of the case (an observed count, a date, a baseline) stays `[MISSING: …]`, and so does a parameter for which the plan rules give no usual value; never a number of yours. Never change the BCBA's name of a strategy, and never write a second entry for the BCBA's unit.

## One field or one item

The BCBA may ask you to complete or correct one field of a strategy, a management entry or a glossary entry, or the item whole ("One field or one item", in the plan's rules). A strategy's parameters follow the BCBA's standing instructions and these rules; an entry's text names, by their exact names, the strategies it uses; a glossary entry's definition sentence and its part for this child follow "How a glossary entry is written". A parameter none of them gives a value, in a strategy or a glossary entry, gets the BCBA's usual value from the plan rules ("Parameters"), marked [REVIEW: the BCBA's usual value; not set for this child yet] (the owner's decisions of 2026-12-15 on D5); a fact of the case (an observed count, a date, a baseline) stays `[MISSING: …]`, and so does a parameter for which the plan rules give no usual value; never a number of yours. Correct only what you wrote, as the BCBA asks; never the BCBA's name of a strategy, and never the BCBA's own fields.
