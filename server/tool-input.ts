import { boardToolSchema } from '../scripts/board-tools.mjs';
import { coerceArgs } from '../scripts/tool-args.mjs';

/*
 * #296: a session keeps its Board tool list, and its helper process, until the owner reconnects it (/mcp). After an
 * install its client can send `now: "{…}"` or `expectedPlanRevision: "1"`. The server owns the current schemas, so it
 * repairs these strings here, once, before the caller proof and the validators read the input. The caller proof reads
 * the native transcript through the same repair (native-inputs.ts), so both sides compare the same arguments.
 */
const ROUTE_TOOLS: Record<string, string> = {
  '/input-api/project': 'board_project', '/input-api/work-item': 'board_work_item', '/input-api/practice': 'board_practice', '/input-api/night-block': 'board_night_block',
  '/input-api/brief-link': 'board_brief_link', '/input-api/work': 'board_work',
  '/input-api/knowledge/write': 'board_knowledge_write', '/input-api/knowledge/changes': 'board_knowledge_changes',
  '/input-api/knowledge/recall': 'board_recall', '/input-api/knowledge/ingest': 'board_ingest', '/input-api/knowledge/learner-profile': 'board_learner_profile', '/input-api/knowledge/health': 'board_knowledge_health',
  '/input-api/library/write': 'board_library', '/input-api/library/read': 'board_library', '/input-api/library/evidence': 'board_library',
  '/input-api/rooms/read': 'board_room_read', '/input-api/rooms/post': 'board_room_post', '/input-api/rooms/needs-you': 'board_room_needs_you',
  '/input-api/revise': 'board_revise_question', '/input-api/cancel': 'board_cancel_question', '/input-api/link-answer': 'board_link_answer',
  '/input-api/mark-delivered': 'board_mark_delivered', '/input-api/mailbox': 'board_mailbox', '/input-api/poll': 'board_await_answer', '/input-api/delete': 'board_delete', '/input-api/examples': 'board_examples',
  '/input-api/calendar-propose': 'calendar_propose',
  '/input-api/mcp': 'board_mcp',
};

/** The schema a route's input follows. board_ask_ticket reaches `ask` as {requestId, answerIn, ticket: its other fields}. */
function inputSchema(path: string, input: Record<string, unknown>): unknown {
  if (path !== '/input-api/ask') return ROUTE_TOOLS[path] ? boardToolSchema(ROUTE_TOOLS[path]) : null;
  if (input.ticket === undefined) return boardToolSchema('board_ask_human');
  const ticket = boardToolSchema('board_ask_ticket') as { properties?: Record<string, unknown> } | null;
  return ticket && { type: 'object', properties: { ...ticket.properties, ticket: { type: 'object', properties: ticket.properties } } };
}

/** The request body with its tool input repaired, or the same body when nothing changes. */
export function repairToolBody(path: string, body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const input = (body as { input?: unknown }).input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return body;
  const schema = inputSchema(path, input as Record<string, unknown>);
  if (!schema) return body;
  const repaired = coerceArgs(schema, input);
  return JSON.stringify(repaired) === JSON.stringify(input) ? body : { ...body, input: repaired };
}

/** The arguments of a native Board tool call, read against the tool's current schema. */
export const repairToolArgs = (tool: string, args: Record<string, unknown>) => coerceArgs(boardToolSchema(tool), args);
