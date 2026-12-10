// The Tutor's nightly review block (issue #158): write it, or read it back with his answers (board_night_block).
// human-input.mjs sends it to /input-api/night-block with the call's native identity; the Board proves the Tutor from it.
const item = { type: 'object', properties: {
  id: { type: 'string', description: 'Lowercase letters, digits and hyphens; unique in the block.' },
  ask: { type: 'string', maxLength: 1000 },
  format: { enum: ['choice', 'number', 'short'], description: 'choice: the key is one option id. number: the key is a number, with an optional tolerance. short: a model answer you grade from the evidence.' },
  key: { type: 'string', maxLength: 1000, description: 'The answer key, written first. Required. Never shown to Owner before he answers.' },
  notion: { type: 'string', maxLength: 200, description: 'The notion this item checks.' },
  source: { type: 'string', maxLength: 300, description: 'Where the notion comes from, in a few words. Shown only when its page has no title.' },
  concept: { type: 'string', maxLength: 200, description: 'The Library tree topic this item checks: a topic id or an alias (board_library read tree). Required when the Board has a tree. An unknown id or a group is refused with the close topics. His answer counts as an attempt on this concept (kind night), never as a level by itself.' },
  ref: { type: 'string', maxLength: 300, description: 'Required. The Board path of what the item comes from, opened at its step: /artifacts/<page>#<step>, /sources/<id>, /bibliotheque/<id>, /apprendre/savoir/<topic> (a wiki entry), /apprendre/sources/<collection>/<document>, /cours/<course>/<lesson>. It must name something on the Board. Today shows « Vient de : <its title> » under the question.' },
  options: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string', maxLength: 300 } }, required: ['id', 'text'], additionalProperties: false } },
  tolerance: { type: 'number', minimum: 0, description: 'number only: the largest accepted distance from the key.' },
  minutes: { type: 'integer', minimum: 1, maximum: 15, description: 'Your estimate; default 2.' },
  explanation: { type: 'string', maxLength: 1500, description: 'Shown with the key after he answers.' },
}, required: ['id', 'ask', 'format', 'key', 'notion', 'source', 'ref'], additionalProperties: false };

export const nightBlockTool = {
  name: 'board_night_block',
  description: 'For the Tutor only. Write tonight\'s review block from a night-block event, or read a block back with his answers. '
    + 'action write: requestId (a fresh UUID; reuse it only to retry the same call), day (the event\'s day), items. At most 6 items and 15 minutes in all; at most 5 items in the first week of use. '
    + 'Every item needs its key: an item without one is refused. Every item names its concept (a Library tree topic, checked at write; an unknown one is refused with the close topics) and its ref (the Board path it comes from, opened at its step). '
    + 'One block per day: a second write replaces it with a new revision, until he answers an item. '
    + 'The Board shows the block on Today, grades choice and number items against your keys, records short answers, and sends you his answers as one evidence event when he finishes or the block expires (24 h). '
    + 'Each answer is also an attempt on its concept in his state (Learn › Progress), and Learn › « Révisions du soir » files every block by concept. When every item is answered, the block leaves Today for one line. '
    + 'action read: day (optional; default the latest block) returns the block with your keys and his answers, and the night\'s run outcome. '
    + 'action grade: blockId, itemId, result (correct or incorrect) grades a short answer the Board recorded; the answer and its attempt on the concept take your grade. A choice or number answer is graded by the Board and refused here.',
  inputSchema: { type: 'object', properties: {
    action: { enum: ['write', 'read', 'grade'] },
    blockId: { type: 'string', format: 'uuid', description: 'grade only: the block (from read).' },
    itemId: { type: 'string', description: 'grade only: the item whose short answer you grade.' },
    result: { enum: ['correct', 'incorrect'], description: 'grade only: your grade of his short answer.' },
    requestId: { type: 'string', format: 'uuid' },
    day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    items: { type: 'array', minItems: 1, maxItems: 6, items: item },
  }, required: ['action'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
