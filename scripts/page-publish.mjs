import topics from '../shared/artifact-topics.json' with { type: 'json' };
// Artifacts section: one function for the MCP tool (board_publish_artifact) and the CLI (scripts/artifact.mjs).
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, extname } from 'node:path';
import { boardPost } from './board-post.mjs';
import { PICTURE_RULE, EVIDENCE_RULE } from './screen-rule.mjs';

const MAX_BYTES = 8 * 1024 * 1024;
const slug = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' };
const ref = { type: 'string', maxLength: 300 };
const sha = { type: 'string', pattern: '^[a-fA-F0-9]{40}$' };
const code = { type: 'object', properties: {
  repository: { type: 'string', pattern: '^[\\w.-]+/[\\w.-]+$' }, sha,
  branch: { type: 'string', maxLength: 200 }, paths: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'string', maxLength: 300 } },
}, required: ['repository', 'sha', 'paths'], additionalProperties: false };
export const statusInputSchema = { type: 'object', properties: {
  tickets: { type: 'array', maxItems: 20, items: ref }, prs: { type: 'array', maxItems: 20, items: ref },
  features: { type: 'array', maxItems: 20, items: { type: 'object', properties: {
    id: slug, title: { type: 'string', maxLength: 160 }, anchor: { type: 'string', maxLength: 200 },
    state: { enum: ['started', 'owed', 'not-started'] }, ticket: ref, pr: ref, code,
    deployment: { type: 'object', properties: { url: { type: 'string' }, sha, at: { type: 'string', format: 'date-time' } }, required: ['url', 'sha', 'at'], additionalProperties: false },
  }, required: ['id', 'title', 'anchor'], additionalProperties: false } },
  code: { type: 'array', maxItems: 4, items: code },
}, additionalProperties: false, description: 'Declare linked tickets, PRs, feature rows and cited code. The Board reads GitHub states. Use stable feature IDs and explanation anchors. Never type a GitHub state. Live requires a deployment receipt with its URL, full SHA and time; a linked PR must have that exact merge commit.' };

export const publishArtifactTool = {
  name: 'board_publish_artifact',
  description: 'Publish an HTML page for Owner to La Régie → Artifacts. Follow the page skill. '
    + "To let a decision card's options switch a linked page live: tag each part's region `data-mb-step=<part>`, implement `window.masterBoard.apply` (or tag a control `data-mb-choice=<part>=<option>`), and give every option `preview: {choice: 'part=option'}`. "
    + PICTURE_RULE + ' ' + EVIDENCE_RULE + ' '
    + 'A page is only one of four things. Give it as reason: asked (he asked for this explanation), resource (it explains a video, paper or post he gave; origin external), '
    + 'question (it puts one question in context: a real system trace or several steps), course (the Tutor consolidates a topic; purpose consolidate). '
    + 'A small question is a card, not a page: use board_ask_ticket or board_ask_human with the context in the card. A status, a checkpoint or progress goes in the ticket (board_work) or a card, never here: purpose status is refused for new pages. '
    + 'One topic, one page: a new page on the same ticket as a page with a close title or topic is refused with the id to update. Update that page with its id. Pass newTopic true only for another topic. '
    + 'Give filePath (an absolute .html path) or html, the tags project, purpose and origin, and reason. Republish with the same id, or the same filePath, to add a new version; identical HTML adds no version. '
    + 'Give answers (the question the page answers, under 15 words: it becomes the row) and ticket. '
    + 'The frame relays card previews. See docs/agent-pages.md, Live parts. '
    + 'Declare needs: nothing (reference), read, answer or decide. Across all agents, three new pages a day can need Owner. Further pages are published as reference with attention.status deferred; the page stays available. '
    + 'For a non-code project, give localProject: the page appears in that project home. Never put the project status in the page; tasks go in board_project. '
    + 'Returns {id, version, changed, url, filed, localProject?, attention?, warnings?}. Keep the id. The board records your session as the creator; never pass it.',
  inputSchema: { type: 'object', properties: {
    needs: { enum: ['nothing', 'read', 'answer', 'decide'], description: 'What this page needs from Owner. nothing means reference. Omit when updating to preserve its action.' },
    id: { ...slug, description: 'Stable page id. Omit on the first publish: the board derives it from the title or matches the same filePath.' },
    importance: { type: 'string', enum: ['important', 'not-important'], description: 'Proposed importance. Default: decide → important; otherwise not-important. Omission on republish keeps its value. The Coach can override it.' },
    learning: { type: 'string', enum: ['high', 'low'], description: 'Learning value. Default: teach → high; otherwise low. Omission on republish keeps its value. The Coach can override it.' },
    title: { type: 'string', maxLength: 180, description: 'The question it answers or the claim it makes, at most 10 words, no project prefix.' },
    status: statusInputSchema,
    answers: { type: 'string', maxLength: 140, description: 'The question this page answers, in under 15 words. It becomes the row in Artifacts. Missing: a warning, and the title is the row.' },
    replaces: { ...slug, description: 'The id of the page this one replaces. That page leaves the lists, keeps its address and its cards, and links here.' },
    filePath: { type: 'string', description: 'Absolute path of a .html file. Give this or html.' },
    html: { type: 'string', description: 'The complete HTML document. Give this or filePath.' },
    project: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$', description: 'A project ID from the Board configuration, or none. A topic goes in topics.' },
    localProject: { type: 'string', minLength: 1, maxLength: 200, description: 'Optional. A local Board project (its slug or board:<uuid> id, from board_project list). The page is linked to that project home and stays a standalone page in Library. An unknown project publishes nothing.' },
    purpose: { enum: ['explain', 'teach', 'decide', 'consolidate', 'status'], description: 'explain: how something works. teach: course material. decide: a real decision for Owner. consolidate: one page that merges several pages on a topic. status: refused for a new page; it goes in the ticket (board_work) or a card.' },
    origin: { enum: ['work', 'external'], description: "work: about Owner's own work (a ticket, his code, his system). external: explains a video, paper or article he gave." },
    topics: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 160 }, maxItems: 12, description: 'Choose one to three shared topic ids: ' + topics.map(topic => topic.id).join(', ') + '. Missing and unknown topics are accepted with warnings; the page stays under No topic yet until it has a known topic.' },
    teaches: { type: 'array', items: { type: 'string' }, maxItems: 12, description: 'Library tree topics the whole page teaches; a step region uses data-mb-teaches; at most 6 places teach.' },
    assumes: { type: 'array', maxItems: 8, items: { type: 'object', properties: { concept: { type: 'string', minLength: 1, maxLength: 200 }, degree: { type: 'integer', minimum: 0, maximum: 4 } }, required: ['concept', 'degree'], additionalProperties: false }, description: "What this page assumes he already knows: 1 to 8 entries {concept, degree}. concept is a Library tree topic id (an alias or a group is refused with ASSUMES_CONCEPT_UNKNOWN). degree is 0 to 4: 0 Not known, 1 Seen or tried and not passed, 2 Passed with help, 3 Passed, 4 Passed alone. The reader shows « Written for: <concept> · <degree> » under the title, with two buttons for him to say he knows it or not. Omitted: the last version's list stays. [] clears it. It is your declaration: it never changes his degree." },
    outputKind: { type: 'string', maxLength: 40, description: 'outputKind: what this page is, for routing his feedback: course-step, blog-post, source-page, video, practice-question, debrief, decision-page, audit, status or other. Declare it when the Board cannot tell from the tags (a debrief is a plain page).' },
    ticket: { type: 'object', properties: { ref: { type: 'string', description: 'repo#number, for example atlas_app#946.' }, title: { type: 'string', maxLength: 180 } }, required: ['ref', 'title'], additionalProperties: false },
    summary: { type: 'string', maxLength: 500, description: 'One sentence for the list.' },
    note: { type: 'string', maxLength: 300, description: 'What changed in this version.' },
    initiative: { enum: ['asked', 'pushed'], description: 'Who started it: the owner asked, or the agent pushed it.' },
    reason: { enum: ['asked', 'resource', 'question', 'course'], description: 'Why the page exists. asked: he asked for this explanation. resource: it explains a video, paper or post he gave (origin external). question: it puts one question in context; link it from a card in this run, or name the card. course: the Tutor consolidates a topic (purpose consolidate). Required for a new page. Keep the same reason when you update a page.' },
    card: { type: 'string', maxLength: 160, description: 'reason question: the questionId of the card that asks it, when the card exists already.' },
    newTopic: { type: 'boolean', description: 'Only when the ticket has a page on a close title or topic and this page is about another topic.' },
    localOnly: { type: 'boolean', description: 'true: the page stays on this Mac; the mirror never copies it to claude.ai. Pages of the private space or of a private local project stay local without it. Once set, only the same session can unset it (false).' },
  }, required: ['title', 'project', 'purpose', 'origin', 'reason'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** Read the HTML and its real path. Only an absolute .html or .htm file, at most 8 MB. */
export function readPage(args) {
  if (!args.filePath === !args.html) throw Error('Give exactly one of filePath or html.');
  if (args.html !== undefined) return { html: args.html, path: null };
  if (!isAbsolute(args.filePath)) throw Error('filePath must be absolute.');
  const path = realpathSync(args.filePath);
  if (!['.html', '.htm'].includes(extname(path).toLowerCase())) throw Error('filePath must be an .html file.');
  if (statSync(path).size > MAX_BYTES) throw Error('PAGE_TOO_LARGE: at most 8 MB.');
  return { html: readFileSync(path, 'utf8'), path };
}

export async function publishArtifact(base, token, args, source) {
  const { filePath, html: _html, ...rest } = args;
  const page = readPage(args);
  return boardPost(base, token, '/artifact-api/publish', { source: { ...source, path: page.path }, input: { ...rest, html: page.html } });
}

/** The mirror copy starts with the dynamic Board edition, even when its own HTML is old. */
export function withBoardEdition(html, url) {
  const back = new URL(url);
  if (!['http:', 'https:'].includes(back.protocol)) throw Error('The Board edition needs a web URL.');
  const href = back.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const bar = `<div style="font:14px/1.4 -apple-system,system-ui,sans-serif;padding:6px 12px;border-bottom:1px solid rgba(128,128,128,.35)"><a href="${href}" style="color:inherit">Open the Board edition for current status</a></div>`;
  const body = /<body[^>]*>/i.exec(html);
  return body ? html.slice(0, body.index + body[0].length) + bar + html.slice(body.index + body[0].length) : bar + html;
}
