// board_practice (#445): what trusted sources say about how to work, from their practice.json rows.
const topics = { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 60 }, description: 'Topics of your work, for example review, check, rule. A topic reaches its family: review also finds check, rule and verification.' };
const fields = { query: { type: 'string', maxLength: 300 }, topics, limit: { type: 'integer', minimum: 1, maximum: 100 } };
export const practiceTool = {
  name: 'board_practice',
  description: 'Practice rows from trusted sources, such as how a lab says to verify or review work, each with its quote, publisher, how our practice compares (same, partly, differs, none) and what we do. '
    + 'search: read the matching rows, rows where our way differs or we have no rule first. '
    + 'touch: call it when you start a review, a check or work on a rule, with those topics. It returns the same rows. '
    + 'When a row differs or we have none, the Board shows Owner one line, once, with his choices. A row with decision declined is never raised again; adopted or partly carries his words in `words`: file that work. '
    + 'Quote a row exactly. Never invent a row or change one.',
  inputSchema: { type: 'object', oneOf: [
    { type: 'object', properties: { action: { const: 'search' }, ...fields }, required: ['action'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'touch' }, ...fields }, required: ['action', 'topics'], additionalProperties: false },
  ] },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
