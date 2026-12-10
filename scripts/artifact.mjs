#!/usr/bin/env node
// Artifacts CLI: the same function as the board_publish_artifact MCP tool.
//   node scripts/artifact.mjs publish --title "Sandbox Sizes" --project atlas --purpose decide --origin work --reason asked --file /abs/page.html
//     [--id ID] [--topic agent-sandbox]... [--ticket atlas_app#946 --ticket-title T] [--summary S] [--note N] [--card QUESTION_ID] [--new-topic] [--answers "The question it answers"] [--replaces OLD_ID] [--local-project SLUG] [--local-only]
// --reason: asked (he asked for it), resource (a video, paper or post he gave), question (one question in context), course (Tutor consolidation).
// Library organization: every page belongs in a meaningful Space (--local-project or configured --project) and Subsection (folderPath) — never dump into "none".
// Organize by goal/domain at the Space level and by company/sub-topic at the Subsection level; reuse existing folders when they fit and freely create/split (>12 pages)/merge as themes evolve.
// The creator is the calling session (CLAUDE_CODE_SESSION_ID or CODEX_THREAD_ID), never an argument.
// Mirror to Claude Desktop's Artifacts (option B, 29/10), run by one Claude Code session with the Artifact tool:
//   node scripts/artifact.mjs mirror-list                       pages with no copy, or an older copy (JSON); never a local-only page
//   node scripts/artifact.mjs export --id ID --out /abs/dir     writes ID.html with a "Back to La Régie" link
//   node scripts/artifact.mjs desktop --id ID --version N --url https://claude.ai/code/artifact/…
//   node scripts/artifact.mjs list
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { publishArtifact, withBoardEdition } from './page-publish.mjs';
import { boardPost } from './board-post.mjs';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  title: { type: 'string' }, project: { type: 'string' }, purpose: { type: 'string' }, origin: { type: 'string' }, file: { type: 'string' }, id: { type: 'string' },
  topic: { type: 'string', multiple: true }, out: { type: 'string' }, version: { type: 'string' }, url: { type: 'string' }, ticket: { type: 'string' }, 'ticket-title': { type: 'string' }, summary: { type: 'string' }, note: { type: 'string' }, answers: { type: 'string' }, replaces: { type: 'string' },
  reason: { type: 'string' }, card: { type: 'string' }, 'new-topic': { type: 'boolean' }, 'local-only': { type: 'boolean' }, needs: { type: 'string' }, 'local-project': { type: 'string' },
  status: { type: 'string' },
  key: { type: 'string' }, rank: { type: 'string' }, because: { type: 'string' },
  importance: { type: 'string' }, learning: { type: 'string' },
  config: { type: 'string', default: join(homedir(), 'Library/Application Support/Master Board/data/input-tool.json') },
} });
const config = JSON.parse(readFileSync(values.config, 'utf8'));
const base = new URL(config.url);
const source = process.env.CLAUDE_CODE_SESSION_ID ? { provider: 'claude', sessionId: process.env.CLAUDE_CODE_SESSION_ID }
  : process.env.CODEX_THREAD_ID ? { provider: 'codex', sessionId: process.env.CODEX_THREAD_ID } : { provider: 'cli', sessionId: null };
if (positionals[0] === 'list') {
  const response = await fetch(new URL('/api/pages', base));
  for (const page of (await response.json()).pages) console.log(`${page.updatedAt.slice(0, 10)}  ${page.project.padEnd(13)} ${(page.purpose ?? 'untagged').padEnd(11)} v${page.latest.version}  ${page.id}  ${page.title}`);
} else if (positionals[0] === 'mirror-list') {
  // The Board filters: a page of the private space, of a private local project, or published with localOnly is never listed.
  const response = await fetch(new URL('/api/pages/mirror', base));
  const payload = await response.json();
  if (!response.ok) throw Error(payload.error ?? payload.code ?? 'The mirror list is unavailable.');
  console.log(JSON.stringify(payload.pages, null, 1));
} else if (positionals[0] === 'export') {
  if (!values.id || !values.out) throw Error('export needs --id and --out.');
  const page = await (await fetch(new URL(`/api/pages/${encodeURIComponent(values.id)}`, base))).json();
  // A local-only page stays on this Mac; a page without the field comes from an older Board and is refused too.
  if (page.localOnly !== false) throw Error(page.localOnly ? 'PAGE_LOCAL_ONLY: this page stays on this Mac. The mirror never copies it.' : (page.error ?? 'PAGE_LOCAL_ONLY: the Board did not say whether this page may leave this Mac.'));
  const latest = page.versions?.[0];
  if (!latest?.contentUrl) throw Error(page.error ?? 'The page has no readable content yet.');
  const back = new URL(`/artifacts/${encodeURIComponent(page.id)}`, base).href;
  // The content origin adds the Board frame's own script (links, height); the copy is the page alone.
  let html = (await (await fetch(latest.contentUrl)).text()).replace(/<script>addEventListener\('click'[\s\S]*?<\/script>/, '');
  html = withBoardEdition(html, back);
  mkdirSync(values.out, { recursive: true });
  const file = join(values.out, `${page.id}.html`);
  writeFileSync(file, html);
  console.log(JSON.stringify({ id: page.id, version: latest.version, title: page.title, file, desktopUrl: page.desktop?.url ?? null }));
} else if (positionals[0] === 'desktop') {
  if (!values.id || !values.version || !values.url) throw Error('desktop needs --id, --version and --url.');
  const response = await fetch(new URL('/artifact-api/desktop', base), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
    body: JSON.stringify({ id: values.id, version: Number(values.version), url: values.url }) });
  const payload = await response.json();
  if (!response.ok) throw Error(payload.error ?? payload.code);
  console.log(JSON.stringify({ id: payload.id, desktop: payload.desktop }));
} else if (positionals[0] === 'rank') {
  if (!values.key || !values.rank || !values.because) throw Error('rank needs --key, --rank and --because. Only a running Coach turn can rank; the shared credential is refused.');
  console.log(JSON.stringify(await boardPost(base, config.token, '/artifact-api/catalogue/rank', { source,
    input: { key: values.key, rank: Number(values.rank), reason: values.because,
      ...(values.importance ? { importance: values.importance } : {}), ...(values.learning ? { learning: values.learning } : {}) } })));
} else if (positionals[0] === 'publish') {
  if (!values.title || !values.project || !values.purpose || !values.origin || !values.file) throw Error('publish needs --title, --project, --purpose, --origin and --file. A new page also needs --reason.');
  if (Boolean(values.ticket) !== Boolean(values['ticket-title'])) throw Error('Give --ticket and --ticket-title together.');
  const args = { title: values.title, project: values.project, purpose: values.purpose, origin: values.origin, filePath: values.file, ...(values.id ? { id: values.id } : {}),
    ...(values.importance ? { importance: values.importance } : {}), ...(values.learning ? { learning: values.learning } : {}),
    ...(values.status ? { status: JSON.parse(readFileSync(values.status, 'utf8')) } : {}),
    ...(values.topic ? { topics: values.topic } : {}), ...(values.ticket ? { ticket: { ref: values.ticket, title: values['ticket-title'] } } : {}),
    ...(values.summary ? { summary: values.summary } : {}), ...(values.note ? { note: values.note } : {}),
    ...(values.answers ? { answers: values.answers } : {}), ...(values.replaces ? { replaces: values.replaces } : {}),
    ...(values.needs ? { needs: values.needs } : {}),
    ...(values.reason ? { reason: values.reason } : {}), ...(values.card ? { card: values.card } : {}), ...(values['new-topic'] ? { newTopic: true } : {}), ...(values['local-only'] ? { localOnly: true } : {}),
    ...(values['local-project'] ? { localProject: values['local-project'] } : {}) };
  console.log(JSON.stringify(await publishArtifact(base, config.token, args, source)));
} else {
  console.error('Usage: artifact.mjs publish --title T --project P --purpose U --origin O --reason asked|resource|question|course --file /abs/page.html [--id ID] [--needs nothing|read|answer|decide] [--topic T]... [--ticket R --ticket-title T] [--card Q] [--new-topic] [--answers A] [--replaces ID] [--local-project SLUG] | rank --key page:ID --rank 1 --because REASON | list\nNote: file every page into a meaningful Space (--local-project or configured --project) and Subsection rather than leaving it in No project.');
  process.exit(2);
}
