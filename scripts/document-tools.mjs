import topics from '../shared/artifact-topics.json' with { type: 'json' };
// board_document (#314): native Board documents through MCP. One function for the tool; the server validates and registers.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { boardPost } from './board-post.mjs';

const MAX_BYTES = 8 * 1024 * 1024;
const revision = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const asset = { type: 'object', properties: {
  path: { type: 'string', maxLength: 240, description: 'Path inside the document, for example media/loop.png or figures/pass-at-k.html. Blocks name it (image src, interactive entry).' },
  filePath: { type: 'string', description: 'Absolute path of a local file to copy. Give this or text.' },
  text: { type: 'string', description: 'The file content as text (an SVG, a figure HTML, captions). Give this or filePath.' },
}, required: ['path'], additionalProperties: false };

export const documentTool = {
  name: 'board_document',
  description: 'Write a native Board document: wiki entries and course notes. The Board owns the title, the type, the Contents tree, search and reading. Owner writes in the document directly; his edits are revisions by him. Read the document before you publish, and keep his words: the Board shows him any words of his you drop. '
    + 'Use board_publish_artifact only for a one-off interactive figure page or a decision mock-up. '
    + 'action publish: the whole document (schema master-board.document/1, see docs/artifacts.md "Author a native Board document") with title, project and topics. Blocks: heading (level 2 or 3, stable id; at most 6 with teaches), text (safe Markdown, no headings, no raw HTML), aside, image, video, interactive (one isolated figure: its own HTML file in assets, with a text fallback), model3d. JavaScript runs only inside an interactive block\'s HTML file. Never repeat the title in a block. '
    + 'To replace an existing document, read it with get and pass its revision as expectedRevision. '
    + 'action section: replace one section by its heading id (up to the next heading of its level or higher), with the revision you read as expectedRevision. Start blocks with the heading to rename it; otherwise the heading stays. A stale revision is refused (DOCUMENT_STALE): read again, then retry. '
    + 'action patch_block: surgically patch ONE block of an open Board HTML page (/artifacts/<id>) or native document (/bibliotheque/<id>) without rewriting the whole page (100-400 tokens instead of 4000-10000). Commits a new atomic revision/version on the server and pushes a zero-reload live DOM patch via SSE to open Board tabs. Target by domId, selector, heading, originalHtml, or originalText; pass patchHtml (for HTML pages) or block/blocks/markdown (for native documents), mode (replace | insert_after | insert_before | remove), and summary. '
    + 'action get: the current document, its revision and its sections with who changed each. '
    + 'Library organization: every document belongs in a meaningful Space (project or localProject) and Subsection (folderPath) — never dump into No project. Organize by goal/domain at the Space level and by company/sub-topic at the Subsection level; inspect existing Spaces and Subsections first, reuse what fits, and freely create, split (>12 pages), or merge folders as themes evolve. '
    + 'The Board records your session on each changed section ("Edited by <agent> · <date>"); never pass it. Returns {id, revision, changed, url}.',
  inputSchema: { type: 'object', properties: {
    action: { enum: ['publish', 'section', 'patch_block', 'get'] },
    id: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$', description: 'Stable document id. publish derives it from the title when omitted (Wiki · Evals → wiki-evals). Required for section and get.' },
    title: { type: 'string', maxLength: 180, description: 'publish: the document title, for example "Wiki · Evals".' },
    project: { type: 'string', maxLength: 200, description: 'publish: a configured Space/project id (e.g. learning for wiki and course notes) or local project slug/id. Avoid dumping pages into none when a Space fits; organize by goal/domain at the Space level and by sub-topic/company in folderPath Subsections.' },
    localProject: { type: 'string', minLength: 1, maxLength: 200, description: 'publish: optional local Board project id or slug from board_project list; links this document to that project Space automatically (preferred over none whenever a local project owns the goal).' },
    topics: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 160 }, maxItems: 12, description: 'publish: one to three shared topic ids: ' + topics.map(topic => topic.id).join(', ') + '.' },
    purpose: { enum: ['explain', 'teach', 'consolidate'], description: 'publish: teach (default) for wiki entries and course notes; consolidate for one entry that merges several; explain for how something works.' },
    origin: { enum: ['work', 'external'], description: 'publish: work (default) or external when it explains a video, paper or article he gave.' },
    summary: { type: 'string', maxLength: 3000, description: 'publish: one sentence for the Library.' },
    document: { type: 'object', description: 'publish: the whole master-board.document/1 object: {schema, lang, lead?, blocks}.' },
    assumes: { type: 'array', maxItems: 8, items: { type: 'object', properties: { concept: { type: 'string', minLength: 1, maxLength: 200 }, degree: { type: 'integer', minimum: 0, maximum: 4 } }, required: ['concept', 'degree'], additionalProperties: false }, description: 'publish: What this document assumes he already knows: 1 to 8 entries {concept, degree}. concept is a Library tree topic id (an alias or a group is refused with ASSUMES_CONCEPT_UNKNOWN). degree is 0 to 4: 0 Not known, 1 Seen or tried and not passed, 2 Passed with help, 3 Passed, 4 Passed alone. The reader shows « Written for: <concept> · <degree> » under the title, with two buttons for him to say he knows it or not. Omitted: the list of the revision you replace stays. [] clears it. It is your declaration: it never changes his degree.' },
    outputKind: { type: 'string', maxLength: 40, description: 'outputKind: what this page is, for routing his feedback: course-step, blog-post, source-page, video, practice-question, debrief, decision-page, audit, status or other. Declare it when the Board cannot tell from the tags (a debrief is a plain page).' },
    sectionId: { type: 'string', maxLength: 64, description: 'section: the heading id of the section to replace.' },
    blocks: { type: 'array', items: { type: 'object' }, maxItems: 200, description: 'section: the new blocks of that section.' },
    assets: { type: 'array', items: asset, maxItems: 60, description: 'publish or section: images, figure HTML files, captions or video the blocks name. At most 8 MB per call. Existing files stay on a section update.' },
    expectedRevision: { ...revision, description: 'The revision you read (get). Required for section, and for publish over an existing document.' },
    expectedVersion: { type: 'integer', minimum: 1, description: 'patch_block (HTML page): optional optimistic concurrency check against the current page version.' },
    domId: { type: 'string', maxLength: 160, description: 'patch_block: id, data-mb-step, data-mb-block, or native blockId of the target block.' },
    blockId: { type: 'string', maxLength: 160, description: 'patch_block (native document): target block id (alias of domId).' },
    selector: { type: 'string', maxLength: 240, description: 'patch_block (HTML page): CSS selector (#id, [data-mb-step="..."], .class) of the target block.' },
    heading: { type: 'string', maxLength: 200, description: 'patch_block: heading text or heading id to target a section/heading.' },
    originalHtml: { type: 'string', maxLength: 40000, description: 'patch_block (HTML page): optional exact HTML snippet of the block to replace.' },
    originalText: { type: 'string', maxLength: 4000, description: 'patch_block (HTML page): optional text excerpt to locate the target block.' },
    patchHtml: { type: 'string', maxLength: 250000, description: 'patch_block (HTML page): ONLY the modified HTML fragment (100-400 tokens) to replace/insert.' },
    block: { type: 'object', description: 'patch_block (native document): single replacement/inserted master-board.document/1 block.' },
    markdown: { type: 'string', maxLength: 100000, description: 'patch_block (native document): shorthand markdown text for a text block patch.' },
    mode: { enum: ['replace', 'replace_element', 'replace_figure', 'insert_after', 'insert_before', 'remove'], description: 'patch_block: replace (default), insert_after, insert_before, or remove.' },
  }, required: ['action'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** Read local asset files here, so the Board receives bytes and never a path to read. */
export function documentAssets(list) {
  return list?.map(({ path, filePath, text }) => {
    if ((filePath === undefined) === (text === undefined)) throw Error(`Asset ${path}: give exactly one of filePath or text.`);
    if (text !== undefined) return { path, text };
    if (!isAbsolute(filePath)) throw Error(`Asset ${path}: filePath must be absolute.`);
    const real = realpathSync(filePath);
    if (statSync(real).size > MAX_BYTES) throw Error('DOCUMENT_TOO_LARGE: at most 8 MB.');
    return { path, base64: readFileSync(real).toString('base64') };
  });
}

export async function documentCall(base, token, args, source) {
  const { assets, ...rest } = args ?? {};
  return boardPost(base, token, '/artifact-api/document', { source, input: { ...rest, ...(assets ? { assets: documentAssets(assets) } : {}) } });
}
