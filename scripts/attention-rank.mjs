import { boardPost } from './board-post.mjs';

export const rankTool = {
  name: 'board_rank',
  description: 'Coach only: set the final rank inside a matrix group, and optionally override importance or learning. Lower rank comes first. Author revisions preserve these overrides. Requires the running Coach turn credential.',
  inputSchema: { type: 'object', properties: {
    key: { type: 'string', description: 'input:<question UUID>, page:<id>, or artifact:<id>.' },
    rank: { type: 'integer', minimum: 1, maximum: 999 },
    reason: { type: 'string', minLength: 1, maxLength: 240 },
    importance: { type: 'string', enum: ['important', 'not-important'] },
    learning: { type: 'string', enum: ['high', 'low'] },
  }, required: ['key', 'rank', 'reason'], additionalProperties: false },
};
export const rankAttention = (base, token, input, source) => boardPost(base, token, '/artifact-api/catalogue/rank', { source, input });
