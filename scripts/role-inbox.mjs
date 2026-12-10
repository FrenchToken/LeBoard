// The Coach's or the Tutor's own event queue, read from the Desktop conversation that holds the role (board_role_inbox).
import { boardPost } from './board-post.mjs';

export const roleInboxTool = {
  name: 'board_role_inbox',
  description: 'For the Coach, the Tutor or the Skills editor only, while Claude Desktop holds the role: read your queued Board events (page answers as evidence, new sources, reader observations, work answers, the night-block event) and mark the ones you handled as done. Call action waiting at the start of each turn; handle the events in this same conversation; then call action done with their ids. The Board identifies your role from your session; never pass one. When the Board runs the role itself, this tool is refused (ROLE_INBOX_BOARD_RUNS_IT) because the Board processes the queue.',
  inputSchema: { type: 'object', properties: {
    action: { enum: ['waiting', 'done'] },
    limit: { type: 'integer', minimum: 1, maximum: 50, description: 'For waiting: at most this many events, oldest first (default 20).' },
    ids: { type: 'array', items: { type: 'string' }, maxItems: 50, description: 'For done: the ids of the events you handled.' },
  }, required: ['action'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export const roleInbox = (base, token, args, source) => boardPost(base, token, '/artifact-api/role-inbox', { source, input: args });
