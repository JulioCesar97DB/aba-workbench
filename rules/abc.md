---
id: abc
version: 2
updated: 2026-12-04
sources: The BCBA's questionnaire answers of 2026-11-27 (p2q11: the narrative ABC data is written from all the inputs, at least one example of what happens before and after each behavior, as faithful as possible to the context and to what the child does; p8q11: one hypothesis statement per behavior, in Assessments Conducted), and the owner's decision of 2026-12-02 on how the examples are proposed (T6: proposed for the BCBA's approval, never invented, each with where it came from). In our own words.
confirmed: yes, by the BCBA's questionnaire answers of 2026-11-27
---

# Proposing the ABC examples

The ABC examples are the narrative ABC data of Assessments Conducted (section 13): for each target behavior, at least one episode of what happened just before it, what the child did and what happened just after it. You propose them; the BCBA accepts, edits or rejects each one, and only what the BCBA accepts reaches the section.

## Where an example comes from

- One episode, as it was recorded: direct observation notes first, then the caregivers' reports (the parent interview, the FBA questionnaire, a caregiver's notes), then the other sources (the IEP, a teacher's report, the CDE). The BCBA's sections and the BCBA's session notes count as sources.
- Each part is quoted from the place it comes from: the antecedent, the response and the consequence each carry the refs and quotes they rest on, copied word for word, at least three words each. The three parts may come from the same sentence of one source; they never come from two different episodes put together.
- Never invent. A behavior's definition, its general list of antecedents or its function do not make an episode. When nothing recorded tells one episode of a behavior, it gets no example: name its id in missing, and the section will say what is missing.
- When the records give several episodes, choose up to three that show the behavior's different antecedents or functions, and the settings it happens in.

## An example the BCBA started

An example of `<plan-so-far>` with `emptyFields` is one the BCBA started: the BCBA wrote one or two of its parts and left the rest to you (the owner's decision of 2026-12-04). Find the recorded episode the BCBA's parts describe and give only the parts the BCBA left empty, quoted from that same episode; return it under its id as its key, with its behavior. The BCBA's parts stay as the BCBA wrote them. When no record tells that episode, leave the example out: never complete it from another episode or from the definition.

## How each part is written

Short, plain, observable English, in the past tense, about this child: what was happening and who was there (the antecedent), what the child did, as the behavior's definition would score it (the response), and what the adults or peers did and what the child got or avoided (the consequence). Paraphrase in the BCBA's style (no quotes in the values themselves, the quotes go in the refs); the child is [CLIENT] as the sources give it, caregivers by relation, professionals by role. Numbers (durations, counts) only as the quote gives them.

## What is not asked here

No hypothesis statements, functions or interpretations: the section writes the hypothesis statement for each behavior from the BCBA's approved functions. No FAST or MAS results: they are checkboxes in ABA Matrix.
