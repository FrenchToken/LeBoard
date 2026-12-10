---
name: board-question
description: Ask a contextual question through the Board and retrieve the answer in the same conversation.
---

# Board questions

Use board_ask_human for a setup question or decision. Use board_ask_ticket during ticket work.
Give a fresh UUID as requestId. Reuse it when retrying the same request.
Keep one clear question. Add the goal and work context when the user needs them.
Use short choices for a decision and allow a free-text answer.
To let a card's options switch a linked page live: tag each part's region `data-mb-step=<part>`, implement `window.masterBoard.apply`, and give every option `preview: {choice: 'part=option'}`. The Board refuses only a broken card (an invalid shape, a page, ref or part that does not exist); it checks no form.
A decision offers two or three genuinely different alternatives plus keeping today, each with a one-line trade-off and a preview. Never only before/after (New / Keep today, Yes / No). Build its page responsive from 700 to 900 px; the Inbox shows it at real size and centres each part's region.
Use board_await_answer with the returned questionId and private token in this conversation.
Pending means no answer yet. Never answer for the user.
Keep questionId and token private. Use the saved revision when revising or linking an answer.
If the user answers in chat, use board_link_answer with the exact quote and revision.

## Work is a ticket

Any request that leads to code, a PR, a build or more than a few minutes of work is a ticket, also when it starts from chat.
File the issue (spec format) or reuse one. Call `board_work start` before you delegate or code.
Keep its lane current with `declare`. Call `end` with a result; add `delivered: true` when it is installed.
A coordinator declares each worker it starts by `sessionId` and may hold one `coordinator` assignment per ticket.
