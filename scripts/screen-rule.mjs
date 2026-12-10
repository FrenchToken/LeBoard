// #595: the four shapes of a card, one tiny example each. The first line of board_ask_human and board_ask_ticket.
// The examples are document fields; board_ask_ticket takes them at its top level (decisionSubject for subject).
export const CARD_STANDARD='Four card shapes. Pass visualHtml (card SVG/HTML) and per-option previewHtml + metrics/pros/cons to morph the right pane live at scale 1. '
  +'Fact: one line and short buttons, kind "fact": {"kind":"fact","ask":"Did the mail connect?","options":[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]}. '
  +'Read to decide: text beside buttons: {"ask":"Keep this intro?","content":[{"type":"text","text":"<paragraph>"}],"options":[…]}. '
  +'Screen: subject "ui" or "system", inline visualHtml + per-option previewHtml (morphs on click at scale 1): {"subject":"ui","visualHtml":"<svg>…</svg>","options":[{"id":"a","label":"Compact","previewHtml":"<div>…</div>","metrics":[{"label":"Latency","value":"11 ms","tone":"good"}],"pros":["Fast"],"cons":["Migration"]},{"id":"today","label":"Keep today","previewHtml":"<div>…</div>"}]}. '
  +'Study, values to compare: document.decision, 2 to 4 columns side by side, « Keep today » included: {"subject":"system","decision":{"scenario":"…","lenses":[{"id":"how","title":"How it works","kind":"mechanism","cells":[{"optionId":"a","summary":"…","blocks":[{"type":"text","text":"…"}]}]}],"agentView":{"pick":"a","reason":"…","options":[…]}}}. '
  +'A project framing, a state of the art or a "why this project" is not a card: write it as a native document (board_document, audit), then ask one short verdict card.';
// #597: the Board checks no form on a card; it refuses only a broken one. The ask tools say so in one line.
export const CHECKS_RULE='The Board refuses only a broken card: an invalid shape, or a page, ref or part that does not exist. It checks no form; judge yourself whether he can answer the card.';
// #595: how parts switch a linked page, said once for both ask tools. A description of the mechanism, not a check (#597).
export const PARTS_RULE='Use parts for 2 to 8 related questions in one card with one Send. To let a part switch a linked page: its region data-mb-step=<part>, window.masterBoard.apply on the page, each option preview: {choice: "<part>=<option>"}.';
// #395, cut by #597: what board_publish_artifact says about pictures. No check enforces it.
export const PICTURE_RULE='On a page, show our software as a real capture. Never invent a name or screen that exists. Publish real captures localOnly.';
// The evidence a decision gives per option (docs/design-direction.md section 5), said once for the same tools.
export const EVIDENCE_RULE='For a choice with values to compare, per option: trade-off, risk, undo; numbers with command and date, or Not measured.';
