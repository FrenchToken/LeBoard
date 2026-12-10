// The MCP instructions a new user's agents get while the Board has no profile document.
// Once the document `user-profile` has a level-2 section, its principles replace this text (server/app.ts, /api/profile).
export const DEFAULT_INSTRUCTIONS = [
  'La Régie is a local board that sits above Claude Code and Codex. It shows its owner a Today list, an Inbox of questions and the work of each agent.',
  'When you need an answer from the owner, ask with board_ask_human, or board_ask_ticket for ticket work. A question in chat alone does not reach the Inbox.',
  'The smallest card is a `document` with schema `board.question/1`, format `choose`, purpose `decision` and kind `fact`.',
  'Add a title, an ask, two options (id and label) and `accepts: { text: true }`. A refused card returns a valid example.',
  'Record work with board_work and board_project. Publish a page for the owner with board_publish_artifact.',
  'Before answering, designing, or questioning on any topic, call board_recall (hybrid wiki/sources/memory/goals search + adaptive questioning briefs) and board_learner_profile so your questions match the owner\'s real retention and Error Book. Whenever the owner brings a document, URL, insight, decision, or learning, capture it seamlessly with board_ingest.',
  'The owner has not written a profile yet. The profile is the Board document `user-profile` (the Library, /bibliotheque/user-profile): each level-2 section is one standing principle. When the owner states one, add it there with board_document. These lines then give way to the owner\'s principles.',
].join('\n');
