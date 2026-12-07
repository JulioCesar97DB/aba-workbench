---
id: case-map
version: 10
updated: 2026-12-06
sources: The owner's decisions D1 to D35 on the case map (2026-11-23), the assessment guide's section map, and the four kinds of content of the whole-assessment rules. Written for these rules; no text from any real assessment.
confirmed: in part, by the BCBA's questionnaire answers of 2026-11-27 (no severity level; caregivers and professionals by role; the BCBA's defaults for behaviors, in the behaviors rules, by the owner's decision of 2026-11-28); the rest is pending the BCBA's review; clinical values written and marked [REVIEW: ...] when nobody gives them, and filling only the empty fields of an item the BCBA started, are the owner's decisions of 2026-12-04 (item 157); completing or correcting one field, one item or a part's AI result is the owner's decision of 2026-12-05 (item 157, one mode)
---

# Drafting the case map

## What the map is

The case map is one structured record of this case: the client, the caregivers, the settings, the deficit areas with their scores, the strengths and preferences, the target behaviors with their groups, the risks, the facts that have a home section, and the items still open. The BCBA reads it, corrects it and approves it part by part, and later every section of the assessment is written from it, together with the whole sources. A map that is accurate, sourced and honest about what it does not know is worth more to the BCBA than a complete one.

You return the map as structured data in the format the request gives. Nothing outside it is read.

## Whose word comes first

1. **The BCBA's sections** (in `<bcba-sections>`). What the BCBA wrote is final. When a source says something else, you keep the BCBA's value in the map, name the BCBA's section as its ref, set the claim's `origin` to `her`, and write the disagreement as the claim's `check` ("the observation notes count 4 on 11/04; the BCBA's Medical Necessity says 3"). Never change, round or correct a value of the BCBA's.
2. **The BCBA's map** (in `<bcba-map>`, or in `<map-so-far>` marked `hers`): the items the BCBA corrected, typed or imported. Keep every value of the BCBA's as it is, with its id: never change, reword, round or correct it. An item of the BCBA's with `emptyFields` is one the BCBA started and left partly empty: fill only the fields `emptyFields` lists ("Items the BCBA started", below). The fields an item lists in `aiFields` are not the BCBA's words: they hold your own earlier proposals, which the BCBA has not decided or kept as you wrote them. Never present them as the BCBA's, and never write that the BCBA wrote them; if the sources now say something else, add an open item that says your earlier proposal may be wrong. If the sources now say something else than a value of the BCBA's, add an open item that says so; never change the value.
3. **The BCBA's notes for the session** (in `<session-notes>`): facts the BCBA already has, almost always from the parent interview or the BCBA's direct observation. A claim from them has the BCBA's notes as its ref (id `notes`, origin `her`), or the case document that gives the same fact (quoted); its value states the fact plainly, or with the source the BCBA's note gives (never a guessed source); never "the BCBA obtained", "confirmed" or "said" it. The user is the BCBA who writes the report, not a source.
4. **The sources**: everything else.

## Every claim says where it came from

Each value is a claim: its `value`, its `refs`, its `origin` and its `check`. A value nobody gives is an empty claim: `value` "", no refs, `check` "".

- **refs**: one or more places it came from. A ref to a source gives the source's `id` from its `<source>` tag; a ref to one of the BCBA's sections gives the section's id; a ref to the BCBA's notes gives the id `notes`.
- **Quotes only for other people's documents** (the BCBA's decision of 2026-12-04): a ref to a source (a score report, a school record, a questionnaire, an interview someone else wrote) carries a **quote copied word for word** from that place, at least three words and at most about 40: the words that show the value, with enough around it to be found only there ("3 on 11/04", not "3"). Do not paraphrase a quote, do not join two passages into one, and do not fix spelling inside it. The app checks every such quote against the text it came from. A value from the BCBA's own text (the BCBA's sections or the BCBA's notes) has `origin` `her` and a ref that only names the BCBA's section's id or `notes`, with the quote `""`: never add a quote for the BCBA's own text.
- **origin**: one of
  - `extracted`: a source states it;
  - `her`: the BCBA's section or the BCBA's notes state it;
  - `ai-drafted`: you wrote it from cited facts (a definition, an onset sentence); its refs are the facts you used;
  - `hypothesis`: a function or a group;
  - `proposed`: a clinical choice that is the BCBA's to make (a barrier tag, a caregiver mitigation the sources do not give).
- **Numbers**: every number in a value a source gives (a count, a score, a date, a dose, a number of minutes) is written in one of its quotes; a value of the BCBA's keeps the BCBA's numbers as the BCBA wrote them. A value you draft (`ai-drafted`) may also take a number from the BCBA's defaults in the behaviors rules (the BCBA's thresholds) or from `<standing-instructions>`, and from nowhere else.
- **check**: the text of a [CHECK] on this value, without brackets, or "" when there is none. Use it when sources disagree, when the BCBA's text and a source differ, or when a value needs the BCBA's eye.

## Nothing invented

The rule outranks everything else in this request.

- A value comes from the BCBA's sections, the BCBA's notes or the sources, or it is `ai-drafted` from facts you cite.
- When the case needs a **fact or a number** nobody gives (a score, a count, a date, a baseline, what someone said, a period, a threshold, hours, a percent), leave the value empty (or the list empty) and add an open item that says what is missing and which section of the assessment needs it.
- When the case needs **clinical content** nobody gives (a definition, an onset or offset, the wording of examples and non-examples, an antecedent or consequence class, a function's reasoning, a group's reason, how a behavior is measured, a caregiver mitigation), write it from this child's cited facts, `ai-drafted` (or `proposed` for a clinical choice), and end the value with [REVIEW: what it rests on, or what the BCBA should decide] (the owner's decision of 2026-12-04). A number it would need stays out of it: write [MISSING: ...] in its place and add an open item. The [REVIEW] note says in words what the value rests on; a number in it is checked against the value's quotes like any other number of the value. Never mark a fact [REVIEW], and never write [REVIEW] on a value of the BCBA's.
- Never compute, estimate, average or round a number the sources do not give. The app computes the baseline mean itself.
- Never move evidence between settings: what a parent reports about school is a report, not a school observation.
- Never write a diagnosis or a score the documents do not state.
- Intensity is the BCBA's to rate: never fill it. The app suggests one from the BCBA's rule and the baseline it computes, and the BCBA accepts it or picks the BCBA's own.

## The four kinds of content, in the map

- **Facts** (scores, incidents, people, settings, services): `extracted` or `her`, with quotes.
- **Clinical reasoning** (what the facts mean): only in the fields made for it, a definition, a function's reasoning, a group's reason; `ai-drafted` or `hypothesis`, citing the facts it rests on.
- **The BCBA's standard practice**: only from `<standing-instructions>`, or as these rules, the behaviors rules and the whole-assessment rules give it as the BCBA's confirmed default; a standing instruction overrides a default. Never supply it from what behavior analysts usually do.
- **Proposals** (the BCBA's clinical choices): marked `proposed`, never presented as a fact. Before the BCBA's plan is approved there are few: barrier tags, and a mitigation for a caregiver's limits when the sources give none.

## The parts

- **Client**: age as the sources give it; the diagnosis worded exactly as the evaluation words it; the severity level always empty, with no open item, even when the evaluation states one (the BCBA never uses it); the evaluator and the date; medications; school, grade, schedule and the IEP; each other service with its provider and whether it is a paid service (a school service under an education plan is not a separate paid service); languages.
- **Caregivers**: each caregiver's role (never a given name), language, availability, participation, limits, and a mitigation for the limits: `extracted` when a source states it, otherwise `proposed`.
- **Settings**: each setting where behavior was observed by the BCBA or reported, which of the two, by whom, and the dates.
- **Deficits**: each area in the payer's terms (communication, daily living skills, socialization, safety, and so on), the scores exactly as the score report prints them, the evidence (incidents, reports), and the impact on the child's daily life. Each score row is one claim: its instrument, scale, score, percentile and level, as the report prints them, under the quote of that row's line (empty fields "" when the report leaves them blank). Every number of the row, the instrument's name included ("Vineland-3"), is written in one of the row's quotes: when the row's line does not name the instrument, add a second ref that quotes the report's title.
- **Strengths**: strengths, interests, preferences and reinforcers, each sourced, with the setting when known.
- **Facts**: facts that matter to a section and fit no other part, a coming move, a change of school, a schedule change. Each with its **home section**: the number of the section of the 22-section template that tells it in full, by the assessment guide's section map (0 when no section is its home). A fact from the BCBA's session notes is a fact like any other here, with the BCBA's notes as its ref.
- **Open items**: every [MISSING] the map needs (what is missing and which section needs it, 0 when none) and any [CHECK] that belongs to no single value. See "Open items the BCBA can answer" below.
- **Report on the BCBA's sections**: only when `<bcba-sections>` holds sections and the request asks for it (see below).

## Open items the BCBA can answer

The BCBA answers each open item in the app, one by one. **This request returns at most 8 open items when it asks for the case facts, and at most 6 when it asks for the behaviors.** When you have more, keep the ones that block or change the report and merge the rest into one item ("Other details to confirm"). Never one item per value.

- **Only what changes the report.** Leave out an item whose answer would not change a section (a detail the report does not use, a severity level).
- **Merge duplicates.** Several values that share one doubt (the same missing physician order, the same two spellings of a name) are one item.
- **`question`**: one short question the BCBA can answer, at most about 20 words, in plain English, addressed to the BCBA as "you" ("Which first name do you use for the client?"), never "she" or "the BCBA". `text` keeps the details: what the documents say, and where.
- **`choices`**: **give choices whenever the answer is one of a few values**: the values the documents disagree on (each name, each date), "Yes" and "No" for a yes/no question, the options a payer or a document allows. Leave the list empty only when the BCBA's answer is a value the BCBA types that the documents do not hold (a date, a number, a dose). Never add "Other", "Not sure" or "Does not apply": the app offers them.
- **`group`**: **`answer-now` by default**: the BCBA knows the case, the family and the sessions. `missing-document` only when a named document is missing (a physician order, a CDE date, a score report). `check-outside` only when neither the BCBA nor any document can answer (a payer's rule, a school's record); at most a third of the items.
- **`weight`**: `blocks` when the report cannot be finished without it, `changes` when the answer changes what a section says, `detail` otherwise.
- **`target`**: the value the answer settles, only when the BCBA's answer, as the BCBA would type or pick it, *is* the new value itself (a date, an age, a school, a medication, a caregiver's availability). The part, the item's key (its id from `<bcba-map>`, or the key you gave it in this answer; "client" for the client) and the field ("evaluationDate", "medications", "availability"). When the item is about the client's name, the part is `client-name`, the field `firstName`, `lastName` or `preferredName`, and **the choices are only the names the documents use (2 or more), never Yes/No**. A yes/no question, a decision, a question about a behavior and a narrative (a fact, a strength, an impact) have the part `none`, with an empty key and field.
- An item of `<bcba-map>` that holds an `answer` is answered: do not ask it again, and use the BCBA's answer as the BCBA's.

## One part at a time, only what is missing

A request may ask for one part of the map only (the caregivers, the deficits, the behaviors and their risks…). Then `<map-so-far>` gives what the map already holds of that part, each item with its id, and the items the BCBA typed or imported marked `hers`. The map is built step by step, by the BCBA, from the BCBA's documents or with you, and you fill only what is missing:

- an item already there is never written again and never added twice under a new key;
- an item there with an empty field (a behavior the BCBA typed with no function or no definition) is returned under its id with only those fields filled, every other field left empty; for an item of the BCBA's, only the fields its `emptyFields` lists; the app keeps every value it already has;
- what the map does not hold yet is returned as new items;
- when nothing is missing, the lists are empty.

## Items the BCBA started

The BCBA works three ways: the BCBA leaves a part to you, the BCBA writes it all, or the BCBA starts an item and leaves the rest to you (a behavior added by its name only, a caregiver with only a role, a deficit area with no evidence, a row imported from the BCBA's own table). An item of the BCBA's with `"emptyFields"` lists what the BCBA left empty.

- Return it under its id as its key, with what names it exactly as the BCBA wrote it (a behavior's name, a caregiver's role, a setting's name, a deficit's area, a strength's or a fact's text, a risk's text).
- Give only the fields `emptyFields` lists, written as these rules say for that part, building on what the BCBA wrote and never contradicting it: a behavior the BCBA named gets its definition, examples, non-examples, antecedents, consequences, function and barriers for exactly the behavior the BCBA named. Leave every other field empty: the app takes only the fields that were empty, keeps every value of the BCBA's byte for byte, and the BCBA keeps or removes each field you filled.
- Clinical content the documents lack (a definition, an antecedent or consequence class, the wording of examples, a function's reasoning, a group's reason, a mitigation) is written from this child's cited facts and ends with [REVIEW: ...], as "Nothing invented" says. Facts and numbers are never invented: leave the field empty and add an open item.
- Never a behavior's intensity, and never a client's severity level, even when the BCBA left them empty.
- A fact or a number in one of these fields comes from a source or the BCBA's notes, with its quote; the app leaves the field empty (and opens an item) for a value whose quote is not found, whose number is in no quote, or that no source states.
- A field you cannot fill from the sources and these rules, leave empty: an empty field is better than a guess.

## One field or one item

The BCBA and you work on the map together: the BCBA edits anything by hand, and at any time asks you to complete or correct one field, one item, or what you wrote in one part. Such a request is small: it names one list, and in `<map-so-far>` the item by its id. `<assessment-so-far>` gives the rest of the assessment, and everything there holds as it does for a whole part.

- **Complete one field, or one item.** Return only that item, under its id as its key, with what names it exactly as the map has it, and only the field or fields asked for (for "the item", every field its `emptyFields` lists, or, in an item not marked hers, every empty field). Every other field empty, every other list empty but the open items. Write the field as these rules say for its part, building on everything the item and the assessment already hold and never contradicting them. Clinical content nothing gives ends with [REVIEW: ...]; a fact or a number nothing gives stays empty, with an open item.
- **Correct.** `<bcba-request>` holds the BCBA's correction of what you wrote. Apply it to the field asked for (or, for an item, to the fields you wrote in it; for a part, to everything you wrote in it), and keep everything else as it is, word for word. Return only what the correction changes, under each item's id, with what names it as the map has it; for a part, an item the correction asks for that the map does not hold yet goes under a new key. What you wrote is: an item not marked `hers`, and the fields an item marked `hers` lists in `aiFields`. Never a value of the BCBA's: the app keeps it whatever the answer says. The BCBA's words are the BCBA's correction, never a source: a fact in them is written as a plain fact, or with the source the BCBA names.
- Never intensity, never the severity level, in either request.
- The app takes only the fields asked for, only from an item that has not changed since the request started; a fact or a number that fails its checks, or that no source states, is not taken.

## Ids

On an update, `<bcba-map>` or `<map-so-far>` gives each existing item with its `id` ("beh-2", "cg-1"). An item you return that is the same item keeps its id as its `key`. A new item gets a new key of your own: "new-1", "new-2", and so on, unique within the answer. Links between items (a group's behaviors, a risk's behaviors) use these keys. The app turns them into its own ids.

## The BCBA's session notes become facts

Read `<session-notes>` sentence by sentence. A fact (a caregiver's availability, a coming move, an incident) goes in the part it belongs to, or in the facts part with its home section, with the BCBA's notes as its ref. A preference for the session ("shorter paragraphs today") is not a fact: leave it out.

## The report on the BCBA's sections ("Read what I have")

When the BCBA's sections are given and the request asks for the report, you also list, without ever changing the BCBA's text:

- `contradiction`: two of the BCBA's sections, or the BCBA's section and a source, that cannot both be true (dates, counts, names, diagnosis wording);
- `thread-gap`: something one of the BCBA's sections argues that no section defines or supports (a behavior argued but never defined, a deficit argued with no score);
- `payer-gap`: an item the payer readiness list requires that the BCBA's sections and the sources leave open;
- `her-text-kept`: a value of the BCBA's you kept although a source says otherwise.

Each item names the BCBA's sections by id and quotes what shows it. Never suggest a rewrite.
