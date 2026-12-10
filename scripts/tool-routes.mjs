// Which Board API action each tool calls (#515). It lives in the reloaded graph, so a tool that is new in an
// install is routable at once. `plain` tools skip the caller-verification wrapper on their result.
import { roomToolAction } from './room-tools.mjs';
const ROUTES = {
  board_work: ['work', true], board_knowledge_write: ['knowledge/write', true], board_knowledge_changes: ['knowledge/changes', false],
  board_night_block: ['night-block', true], board_brief_link: ['brief-link', true], board_project: ['project', true],
  board_work_item: ['work-item', true], board_practice: ['practice', true], board_cancel_question: ['cancel', true],
  board_link_answer: ['link-answer', true], board_mark_delivered: ['mark-delivered', true], board_mailbox: ['mailbox', true],
  board_delete: ['delete', true], board_examples: ['examples', false],
  board_recall: ['knowledge/recall', false], board_ingest: ['knowledge/ingest', false], board_learner_profile: ['knowledge/learner-profile', false], board_knowledge_health: ['knowledge/health', false],
  board_mcp: ['mcp', true], board_collection: ['collection', true],
};
const PLAIN = new Set(['board_work', 'board_knowledge_write', 'board_knowledge_changes', 'board_library', 'board_mailbox', 'board_mark_delivered', 'board_night_block', 'board_brief_link', 'board_project', 'board_work_item', 'board_practice', 'board_delete', 'board_examples', 'board_recall', 'board_ingest', 'board_learner_profile', 'board_knowledge_health', 'board_mcp', 'board_collection', 'board_room_read', 'board_room_post', 'board_room_needs_you']);
/** @returns {{action: string, confirmed: boolean, plain: boolean} | null} */
export function toolRoute(name, args = {}) {
  let action, confirmed = true;
  if (name === 'board_library') action = args.action === 'evidence' ? 'library/evidence' : ['read', 'export', 'state'].includes(args.action) ? 'library/read' : 'library/write';
  else if (roomToolAction(name)) action = roomToolAction(name);
  else if (ROUTES[name]) [action, confirmed] = ROUTES[name];
  else return null;
  return { action, confirmed, plain: PLAIN.has(name) };
}
