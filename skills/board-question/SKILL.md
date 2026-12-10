---
name: board-question
description: Ask a contextual question through the local Board tools.
---

# Board question

**The Board refuses only a broken card: an invalid shape, or a page, ref or part that does not exist. It checks no form; judge yourself whether he can answer the card.**

Give the goal and the current step, then ask one clear question.
Use board_ask_human or board_ask_ticket with choices and a free-text answer.
Keep the request ID stable. Retrieve the saved answer in the same native session.
Never infer approval from a pending request.

## The standard of a card: a brief to your manager

Four card shapes. Pass visualHtml (card SVG/HTML) and per-option previewHtml + metrics/pros/cons to morph the right pane live at scale 1. Fact: one line and short buttons, kind "fact": {"kind":"fact","ask":"Did the mail connect?","options":[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]}. Read to decide: text beside buttons: {"ask":"Keep this intro?","content":[{"type":"text","text":"<paragraph>"}],"options":[…]}. Screen: subject "ui" or "system", inline visualHtml + per-option previewHtml (morphs on click at scale 1): {"subject":"ui","visualHtml":"<svg>…</svg>","options":[{"id":"a","label":"Compact","previewHtml":"<div>…</div>","metrics":[{"label":"Latency","value":"11 ms","tone":"good"}],"pros":["Fast"],"cons":["Migration"]},{"id":"today","label":"Keep today","previewHtml":"<div>…</div>"}]}. Study, values to compare: document.decision, 2 to 4 columns side by side, « Keep today » included: {"subject":"system","decision":{"scenario":"…","lenses":[{"id":"how","title":"How it works","kind":"mechanism","cells":[{"optionId":"a","summary":"…","blocks":[{"type":"text","text":"…"}]}]}],"agentView":{"pick":"a","reason":"…","options":[…]}}}. A project framing, a state of the art or a "why this project" is not a card: write it as a native document (board_document, audit), then ask one short verdict card.
Give real values with units and sources, or Not measured. Give your view and its reason, marked as an opinion.
