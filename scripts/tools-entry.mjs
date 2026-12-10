// Everything the tool server takes from the Board's tool files, in one module (#515).
// The server loads this file again, with a cache-busting query, after an install (see reload-hooks.mjs).
export { BOARD_TOOLS_VERSION } from './board-tools-version.mjs';
export { boardTools } from './board-tools.mjs';
export { rankAttention } from './attention-rank.mjs';
export { publishArtifact } from './page-publish.mjs';
export { pageNotes } from './page-notes.mjs';
export { documentCall } from './document-tools.mjs';
export { roleInbox } from './role-inbox.mjs';
export { claudeCallerSession, geminiCallerSession } from './native-caller.mjs';
export { roomToolAction } from './room-tools.mjs';
export { toolRoute } from './tool-routes.mjs';
import { rankAttention } from './attention-rank.mjs';
import { publishArtifact } from './page-publish.mjs';
import { pageNotes } from './page-notes.mjs';
import { documentCall } from './document-tools.mjs';
import { roleInbox } from './role-inbox.mjs';
/** Tools that talk to the Board through a helper module: name to handler(base, token, args, who[, source]). */
export const pageHandlers = { board_rank: rankAttention, board_page_notes: pageNotes, board_document: documentCall, board_role_inbox: roleInbox, board_publish_artifact: publishArtifact };
