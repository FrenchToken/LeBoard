---
name: ask-the-user
description: How to route and write a question to the user - in chat or on a Board card, for a decision, a design, understanding the user's own system, or a course. Use before any question to the user. Routes by importance and agent certainty, then learning.
---

# Ask the user

The question decides the shape. Ask yourself what you would say if the user sat beside you. Write that, and add only what the user needs to answer. A heavy card for a small question is a fault. So is a vague card for a hard decision.

This skill chooses and writes the question. The `teach-while-building` skill says when to ask during work. The `board-question` skill delivers it.

## Step 0: find the box

Answer three questions.

1. **Important?** Yes if any is true:
   - It needs the user's taste: UX, product, a name the user will see.
   - It faces outward: publishing, contacts, money, privacy.
   - It is hard to undo: data, production, deletions.
   - It changes the user's plan, time or priorities.
   - An unknown you found changes what the ticket is for.

   Test: "If I pick wrong, can an agent undo it within an hour, with no harm the user would notice?" If yes, it is not important, even when you are unsure.
2. **Learning?** High or none. It is high when the step trains a skill in the user's goals (`PLAN.md`). Otherwise it is none.
3. **Certainty?** Verified (a run, code at a named ref, a sourced calculation), not verified, or unknowns found (the question itself is unclear). Sure but not checked counts as not verified.

Importance and learning give the box. Certainty changes how you ask inside the box, never which box.

| | **High learning** | **No learning** |
|---|---|---|
| **Important** | **Blocker that teaches.** A card, and the chat when the user is there, with the same `requestId`. Not verified or unknowns found: state your assumptions and unknowns, attack them together, grade nothing. Verified: give facts and constraints, with your view behind a reveal. | **Blocker, decision only.** A card, and the chat when the user is there, with the same `requestId`. Clickable options, shuffled. Unknowns found: the card names them first so the user can reframe the question. |
| **Not important** | **Participation, non-blocking.** Decide, log the choice and continue. Then ask. Verified: a practice question with your answer behind a reveal. Not verified: think it through together in chat. Ask in chat when the user is there, and post one plain card so it is not lost. | **Decide alone.** No card and no question. If unsure, ask a peer agent first. Write one line in the ticket: "Decided alone: <choice>, because <reason>; undo: <how>." |

- Never put a question in chat text only: it gets lost. Never publish a page without a card.
- The first line of a card says **Blocker** or **Participation**, never both. An important question is a Blocker, even when other work continues.
- Never ask another agent's question or draw its screen.

## Two hard rules

**Never put the answer in the context.** No context line, example, option order, title or test name may reveal the answer. Check this before you send.

**The recommendation stays hidden until the user asks.** Mark it `recommended` with its reason on the option, and the Board keeps it behind a button. Shuffle the options. In the open text, use no ranked list and no leading question. If the user asks for it first, give it. A practice question marks no option at all.

## Every card

- Two lines of context: the goal, then the part of the work it belongs to.
- One clear question, the choices as buttons and a free-text box. Never put the options inside a sentence.
- A question about a screen shows real screenshots, before and after.
- A yes or no, or a fact only the user knows, needs nothing else: no drawing, no recap, no how-to.

## For a larger question

Skip these for a small question.

1. **One idea.** Name it in one sentence: a mechanism, a cause, a trade-off or a decision. Do not ask a fact you can find, or a computation with no mechanism behind it.
2. **Context, example, question.** A few sentences on what the system does here. One real case with real values, the normal path before a failure. Then one question, or a short numbered sequence on the same case. State the size of the answer you expect.
3. **Words.** Explain a new word inside its sentence. Use no glossary block. Internal labels and ids are metadata, not text the user reads.
4. **Show unseen parts.** If the user has not seen a part, show it on one real case, step by step. Do not define it in prose. Use the `question-context` skill when it needs a drawing.
5. **Lightest form.** Use plain sentences by default. Add a sketch, table or diagram only when it helps.
6. **One batch.** Collect every question on a topic first. Send them together: one card with `parts`, or one page with the questions at their steps. Never send one card after another on the same topic.
7. **Cold read.** The user may read the card hours later, with many agents running. Use no name born in this chat. If you, reading only the card, would ask "what is this?", add what is missing.
8. **Second reader.** For a page or a hard decision, a second agent reads it as the user: what is the one idea, and can it be answered in 2 minutes? The author never reviews its own question.

## Pick the format by the mental action

| The user must | Format | Synthetic example |
|---|---|---|
| Tell plausible answers apart | Multiple choice | A saved note and an unsaved note: which survives a restart? |
| Choose and show why | Multiple choice with "why" | Two 8 GB machines, each job reserves 5 GB: how many fit, and why? |
| Rebuild a mechanism | Free text | Why does the retry wait double each time? |
| Compute a value | One number | 3 retries, starting at 2 s: total wait? |
| Order a dependency | Reorder the steps | Write, commit, acknowledge: in which order? |
| Find a fault | Real code | A copy of a function with one wrong line |

Multiple choice needs 3 or 4 plausible options. Each wrong option matches a likely wrong model. Passing it does not prove recall: the proof is a variant with no choices, at least 24 hours later. An open design decision stays free text.

## By situation

**Design.** The answer is input to the product, not a test. Facts are your work, decisions are the user's.

- Read the code, the logs and two or more references. Never ask a fact you can find.
- Frame first if needed: what is it worth, what happens today, what is out of scope?
- Ask the one decision that most changes what gets built. Anchor on a real past case, not a hypothetical.
- After the answer, follow the Design mode in `teach-while-building`. Write the final choice and reasons in the ticket or spec.

**Understand.** The goal is orientation, so guidance comes first.

- Ask only an idea an engineer needs to explain or debug the system.
- List two or three wrong models for yourself. Choose a case where they predict different results.
- Ask for the reasoning. Show the real result when it exists. Give less help over time.

**Course.** The answer is how the user learns, so the question should make the user work a little.

- The page order is: a short ungraded pretest, the lesson, then checks at the end, then later recall with a new variant.
- Answer the user's own questions inside the lesson. Never ask them back.
- Keep hint 1, hint 2 and a solution for each question. A hint adds a step and never contains the result.
- A right result with a wrong reason is a misunderstanding: ask the reason.
- Course questions stay on the course page.
