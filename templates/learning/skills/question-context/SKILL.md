---
name: question-context
description: How to put a question to the user in context before the user sees it - what to draw first, the real trace, the state before and after, and where the question sits. Use before a participation question on a Board card or page. A small question stays a card.
---

# Question context

If the user must take part, the user needs a picture and a case, not only prose.

This skill owns the picture and the case around a question. The `ask-the-user` skill chooses the question and its wording. The `board-question` skill delivers it.

## Route first

Route the question with `ask-the-user`, Step 0. Then write **Blocker** or **Participation** as the first line of the card.

- **Blocker:** a card with 2 to 4 clickable options when a right answer exists. The recommendation stays hidden and the options are shuffled.
- **Participation:** a card with a short real example inline. Use a page only when the question needs drawn context: several steps of a real system, or a state before and after. Then the card gives one line and links the page.

## What earns a page

A page is one of three things here. Publish it with `board_publish_artifact`.

1. An explanation the user asked for: `reason: asked`.
2. An explanation of a resource the user gave: `reason: resource`.
3. A question that truly needs context: `reason: question`. Link it from the card.

Never make a page for a status, a progress report or a small question. Put a status in the ticket with `board_work`, or in one card.

**Reuse first.** If the subject already has a page, add a step, publish again with the same `id`, and link the card to the new step.

## The page: four parts, in this order

1. **The system, drawn.** Before any text, draw the real parts the question touches, and only those. Use real names. Use thin lines, small boxes and a label on each arrow. A part the user has not seen gets a box and a one-line caption, never a paragraph.
2. **One real case, step by step.** Take one real trace: a real id, time, size or file name. Use one step per arrow that matters. Mark each value "observed" (from logs, rows or code at a commit) or "illustrative".
3. **The state before and after.** At each step, show what changes in each store. The question is almost always about one change. Make that change visible before you ask about it.
4. **The question, at its step.** Put the question inside the page, at the step it is about. Link the card to `/artifacts/<id>#<step>`. State the size of the answer. The answer stays on the Board, never in the page.

Text budget: about 80 words between two visuals. If you need more, add a figure or a step.

## What to draw first

Ask: "What would the user have to imagine to answer?" Draw that.

| The question is about | Draw first |
|---|---|
| Which fields enter a key | The record as real JSON with the key fields highlighted, then the same record with one field changed |
| The order of assembly | The final result as a stack of real blocks with their sizes, then the step that adds each block |
| Who writes what, and when | A timeline with one lane per actor and real times |
| A failure or a race | The normal path, then the same path with the crash at its real step |
| Capacity or cost | The machine as a box filled with its real reservations, in real units |

## Worked example

This example is synthetic. A card asks in 250 words of prose which fields a note app should put in its cache key. The user cannot tell if it blocks work, and there is no picture.

Rebuilt:

- **Card.** First line: "Participation: work continues without you." Then one line and a link to the page, at the question's step.
- **Page.**
  1. Drawn: the app, the cache and the database, with a label on each arrow.
  2. Case: one note request as real JSON, marked illustrative.
  3. Before and after: the same request with its language changed. The stale entry is served.
  4. Question at that step: "Which fields must enter the key, so a stale entry is never served? A short list and one sentence."

Take values from a real trace and the code at a named commit. Never invent a run and present it as real.

## Check before you post

- [ ] The first line says Blocker or Participation, and only one.
- [ ] With a page: the page exists on the Board and the card links the question's step.
- [ ] The first screen of the page is a figure, not text.
- [ ] A question about a screen shows real screenshots, before and after.
- [ ] One real case, with each value marked observed or illustrative.
- [ ] The change is visible before the question.
- [ ] The answer does not appear in the context.
- [ ] A second agent read it as the user: what is the one idea, and can it be answered with what is shown?
