// The Board tool list: what the MCP helper (human-input.mjs) serves on tools/list, and the current schemas the server
// reads to repair arguments from a session with a stale tool list (#296, scripts/tool-args.mjs).
import { calendarProposeTool } from './calendar-tools.mjs';
import { ticketTool, ticketFields } from './ticket-question.mjs';
import { CARD_STANDARD, CHECKS_RULE, PARTS_RULE } from './screen-rule.mjs';
import { rankTool } from './attention-rank.mjs';
import { workTool } from './work-tools.mjs';
import { knowledgeWriteTool, knowledgeChangesTool, recallTool, ingestTool, learnerProfileTool, knowledgeHealthTool } from './knowledge-tools.mjs';
import { libraryTool } from './library-tools.mjs';
import { publishArtifactTool } from './page-publish.mjs';
import { documentTool } from './document-tools.mjs';
import { pageNotesTool } from './page-notes.mjs';
import { roleInboxTool } from './role-inbox.mjs';
import { nightBlockTool } from './night-block.mjs';
import { briefLinkTool } from './brief-link.mjs';
import { projectTool, workItemTool } from './project-tools.mjs';
import { practiceTool } from './practice-tools.mjs';
import { roomTools } from './room-tools.mjs';
import { mcpTool } from './mcp-tools.mjs';
import { collectionTool } from './collection-tools.mjs';

const uuid={type:'string',description:'Stable UUID. Reuse for retries of this exact question.'};
const tokenSchema={type:'string',description:'Private question token returned by board_ask_human. Keep it with questionId. Never put it in a URL or share it with another agent.'};
const questionTools=[
  {name:'board_ask_human',description:CARD_STANDARD+' '+CHECKS_RULE+' Ask Owner a question. '+PARTS_RULE+' Use comesFrom/standsNow for context, visualHtml for card SVG/HTML, and option previewHtml/metrics/pros/cons for live option morphing. A card that is not about a screen is read cold first (CARD_NOT_CLEAR_COLD if it guesses). Skip importance "not-important" decision noise. Keep requestId stable; pending is not an answer.',
    inputSchema:{type:'object',properties:{requestId:uuid,answerIn:{type:'string',enum:['chat'],description:'Prefer an answer in your own conversation, recorded with board_link_answer. Applies to plain questions and documents. Card answers stay allowed.'},question:{type:'string'},context:{type:'string'},document:{type:'object',description:'board.question/1. Pass visualHtml (card HTML/SVG) and per-option previewHtml/metrics/pros/cons for live scale-1 previews in the right pane.',properties:{schema:{type:'string',const:'board.question/1'},format:{type:'string',enum:['choose','open','predict']},purpose:{type:'string',enum:['decision','practice']},title:{type:'string',maxLength:80,description:'Short crisp title.'},ask:{type:'string',maxLength:600,description:'The exact question Owner answers.'},comesFrom:ticketFields.comesFrom,standsNow:ticketFields.standsNow,visualHtml:ticketFields.visualHtml,visualCaption:ticketFields.visualCaption,visualHeight:ticketFields.visualHeight,options:ticketFields.options,preview:ticketFields.preview,accepts:{type:'object',properties:{text:{type:'boolean'},code:{type:'boolean'},step:{type:'boolean'}},required:['text']},subject:{type:'string',enum:['ui','system','other'],description:'Optional. What a decision is about: ui (screen), system (architecture), or other.'},kind:{type:'string',enum:['fact','simple','review','decision','practice'],description:'fact/simple: quick factual question. decision: choice with options/visuals. review: verifiable source review. practice: Tutor only.'},blocks:{type:'boolean',enum:[true],description:'Fact card only: it blocks the work.'},liveExempt:{type:'string',maxLength:300,description:'Only for a decision with options that links a page: why the options have no visual effect on that page.'},content:ticketFields.content,decision:ticketFields.decision,parts:ticketFields.parts,importance:ticketFields.importance,learning:ticketFields.learning,practice:ticketFields.practice,concepts:ticketFields.concepts}},follows:{type:'string'},waitSeconds:{type:'integer',minimum:0,maximum:45}},required:['requestId'],additionalProperties:false}},
  {name:'board_await_answer',description:'Retrieve the answer to your own board question. Resume with the same questionId. A pending result means no human answer yet. Do not busy-poll or invent the answer.',
    inputSchema:{type:'object',properties:{questionId:{type:'string'},token:tokenSchema,waitSeconds:{type:'integer',minimum:0,maximum:45}},required:['questionId'],additionalProperties:false}},
  ticketTool,
  workTool,
  knowledgeWriteTool, knowledgeChangesTool, libraryTool,
  {name:'board_revise_question',description:'Revise an unanswered question with its expected revision. Give document for a board_ask_human question, or ticket (the ticket content fields) for a ticket request; the same checks apply. A card that is not about a screen is read cold first. CARD_NOT_CLEAR_COLD: the reader had to guess; guessed lists what, reason says why. Fix those points in the card, then call again. The stored answerIn preference is preserved; do not resupply it. Single-question drafts require review. Parts drafts keep unchanged questions and clear changed questions. Answered questions are immutable.',
    inputSchema:{type:'object',properties:{questionId:{type:'string'},token:tokenSchema,revision:{type:'integer'},document:{type:'object',properties:{parts:ticketFields.parts}},
      ticket:{type:'object',properties:ticketFields,required:ticketTool.inputSchema.required.filter(k=>k!=='requestId'),additionalProperties:false}},required:['questionId','revision'],additionalProperties:false}},
  {name:'board_link_answer',description:'Owner answered your card in your chat, not on the board: in a plain message, or through your own chat question tool (AskUserQuestion, request_user_input). Link that answer to the card so the board keeps it and closes the card. Give the card questionId, its revision, and his exact words in quote: for a chat question, the label he chose or the text he typed, never only the question (or nativeMessageId). The board checks the answer in your own conversation, after the card. One answer answers one card. Never link an answer that does not answer it. When he answers on the card first, the board closes your open chat question with the same text in the Inbox and delivers the card answer to you.',
    inputSchema:{type:'object',properties:{questionId:{type:'string'},token:tokenSchema,revision:{type:'integer'},quote:{type:'string',description:'An exact part of his message, or of the label or text he gave to your chat question, unique in your conversation after the card.'},nativeMessageId:{type:'string'}},required:['questionId','revision'],additionalProperties:false}},
  {name:'board_mark_delivered',description:'You relayed Owner\'s card answer by hand to the agent that asked it (a SendMessage peer message), because the Board could not send it, for example when that chat is open in Claude Desktop. Mark the answer delivered so the card stops showing Not delivered and the Board never sends it again. Give the card questionId, the answer revision, and his exact words in quote (8 characters or more, or his whole answer). Your relay must name the question (its id or its first 8 hex digits) and carry those words. The board checks the relay in the asking chat\'s own conversation. This is not a read receipt: the asker still settles it with board_mailbox.',
    inputSchema:{type:'object',properties:{questionId:{type:'string'},revision:{type:'integer'},quote:{type:'string',description:'His exact words, as in the saved answer and in your relay.'}},required:['questionId','revision','quote'],additionalProperties:false}},
  {name:'board_mailbox',description:'Read the answers Owner gave to your own cards, then say what you did with each. Call it with no arguments to read: this needs no question token, and it works if you already moved past the question. After you act on an answer, call it with settle: applied, not-needed (you passed the question: say why in note) or needs-clarification (then post a new card). Reading is not acting: an answer stays open on the Board until you settle it.',
    inputSchema:{type:'object',properties:{settle:{type:'object',properties:{questionId:{type:'string'},receiptId:{type:'string'},state:{type:'string',enum:['applied','not-needed','needs-clarification']},note:{type:'string'}},required:['questionId','receiptId','state'],additionalProperties:false}},additionalProperties:false}},
  {name:'board_cancel_question',description:'Cancel your own obsolete question. The Board manager can also cancel a stale card when its Desktop conversation has ended; give a short reason. This records an agent cancellation and never a human answer. A card that already holds an answer (sent, linked from chat, or a saved draft) is refused with QUESTION_ALREADY_ANSWERED: read and settle it with board_mailbox instead.',
    inputSchema:{type:'object',properties:{questionId:{type:'string'},token:tokenSchema,reason:{type:'string',minLength:1,maxLength:800}},required:['questionId'],additionalProperties:false}},
].map(t=>({...t,annotations:{readOnlyHint:t.name==='board_knowledge_changes',destructiveHint:false,idempotentHint:true,openWorldHint:false}}));

const deleteTool = {
  name: 'board_delete',
  description: 'Soft-delete or restore any Board object (HTML page, native document, Inbox card, or task). Any agent may delete any object, including another agent\'s card; nothing is erased from disk and the log records who, when, and why.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['delete', 'restore'] },
      kind: { type: 'string', enum: ['page', 'document', 'card', 'task'] },
      id: { type: 'string', minLength: 1, maxLength: 300, description: 'Object id (page id, document id, card questionId, or task id).' },
      reason: { type: 'string', maxLength: 800, description: 'Short plain reason recorded in the deletion log.' },
    },
    required: ['action', 'kind', 'id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const examplesTool = {
  name: 'board_examples',
  description: 'Read Owner\'s rated outputs of one kind: each with his vote (👍 or 👎), his one word and the version he rated. Read it before you make an output of that kind. Copy what his 👍 outputs share; avoid what his 👎 outputs share.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['course-step', 'blog-post', 'source-page', 'video', 'practice-question', 'debrief', 'decision-page', 'audit', 'status', 'other', 'card', 'morning-brief', 'work-brief'], description: 'Kind of output to read rated examples for.' },
      vote: { type: 'string', enum: ['up', 'down'], description: 'Optional filter: only 👍 (up) or only 👎 (down) examples.' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum number of examples to return (default 20).' },
    },
    required: ['kind'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** The tools a helper serves. A Board run (managed) also gets calendar_propose and board_rank. */
export function boardTools({ managed = false } = {}) {
  return [...questionTools, publishArtifactTool, documentTool, pageNotesTool, roleInboxTool, nightBlockTool, briefLinkTool, projectTool, workItemTool, practiceTool, deleteTool, examplesTool, recallTool, ingestTool, learnerProfileTool, knowledgeHealthTool, mcpTool, collectionTool, ...roomTools,
    ...(managed ? [calendarProposeTool, rankTool] : [])];
}

const byName = new Map(boardTools({ managed: true }).map(tool => [tool.name, tool]));
/** The current input schema of one Board tool, or null for an unknown name. */
export const boardToolSchema = name => byName.get(name)?.inputSchema ?? null;
