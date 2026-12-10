// The Tutor's link per morning-brief entry (issue #266) and the Coach's and the Tutor's triage notes per headline (#276).
// human-input.mjs sends it to /input-api/brief-link with the call's native identity; the Board proves the role from it.
const link = { anyOf: [
  { const: 'none', description: 'No course, concept or skill fits this entry. A real answer: the page then shows no link.' },
  { type: 'object', properties: {
    kind: { enum: ['course', 'concept', 'skill'] },
    id: { type: 'string', minLength: 1, maxLength: 120, description: 'A course or Library topic id, a concept id, or a skill id from competences.md (category:name).' },
    label: { type: 'string', minLength: 1, maxLength: 80, description: 'The short line under the entry, e.g. "CS329H, graders".' },
  }, required: ['kind', 'id', 'label'], additionalProperties: false },
] };
export const briefLinkTool = {
  name: 'board_brief_link',
  description: 'For the Coach and the Tutor, from a morning-brief-items event. '
    + 'action read: date (optional; default the latest published brief) returns its entries with itemId, section, date, url, whatChanged, headlineRank, the Board\'s own guess (learnLinks), the Tutor\'s link and both notes. '
    + 'action note (Coach and Tutor): date and notes, one per headline: {itemId, importance: high|medium|low for Owner, integrate: one line on how it fits his projects (Coach) or his learning (Tutor)}. The /matin page shows your note under the headline. A second note from you for an entry replaces it. '
    + 'action write (Tutor only): date and links, one per entry: {itemId, link: {kind: course|concept|skill, id, label} or "none"}. The page shows your label as one short line under the entry ("→ CS329H, graders"). '
    + 'Your answers never change the brief itself. Tutor: add the item to the matching lineage file in your own notes when it belongs to one.',
  inputSchema: { type: 'object', properties: {
    action: { enum: ['read', 'write', 'note'] },
    date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    links: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { itemId: { type: 'string', minLength: 1, maxLength: 100 }, link }, required: ['itemId', 'link'], additionalProperties: false } },
    notes: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: {
      itemId: { type: 'string', minLength: 1, maxLength: 100 },
      importance: { enum: ['high', 'medium', 'low'] },
      integrate: { type: 'string', minLength: 1, maxLength: 280, description: 'One line: how it fits his projects or learning, e.g. "Try it on the local clinical model eval this week".' },
    }, required: ['itemId', 'importance', 'integrate'], additionalProperties: false } },
  }, required: ['action'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
