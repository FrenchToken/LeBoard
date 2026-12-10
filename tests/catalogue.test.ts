import { useSyntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { CatalogueFacts } from '../server/catalogue-facts';
import { Catalogue, buildEntries, type CatalogueSources } from '../server/catalogue';
import { pageBodyText, pageHasVideo, rankEntries } from '../server/catalogue-search';
import { PageStore } from '../server/page-store';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { catalogueKey, isTicketRef, normalTicketRef, plainTicketTitle, readNext, shelfOf, type CatalogueEntry, type CatalogueFact, type CatalogueInput, type OpenCard } from '../shared/catalogue';
import { markedParts, tokenize } from '../shared/catalogue-text';
import { cardHeadline, linkedDocumentIds, linkedPageIds, linkedStep } from '../shared/page-questions';
import { SHELVES, homeTiles, isHidden, latestRows, prRows, sortRows, tableRows, resultRows, shelfPageRef, shelfRows, shownEntries, spaceRows, spaceSubjects, subLine, ticketRows, waitsForHim } from '../src/lib/catalogueList';
import { documentPageRef } from '../src/lib/pageContext';
import type { ArtifactSummary } from '../shared/artifacts';
import type { InputRequest } from '../shared/attention';
import type { Ticket } from '../shared/contracts';
import type { PageSummary } from '../shared/pages';

const input = (over: Partial<CatalogueInput> = {}): CatalogueInput => ({
  key: 'page:x', store: 'page', id: 'x', title: 'A page', summary: '', project: 'atlas', purpose: 'explain', legacyKind: null, external: false, topics: [],
  ticketRefs: [], ticketTitles: {}, ticketLabels: {}, isLesson: false, isSynthesis: false, at: '2026-11-01T10:00:00.000Z', read: false, openCards: [], ...over,
});
const fact = (over: Partial<CatalogueFact>): CatalogueFact => ({ source: 'migration', at: '2026-11-02T00:00:00.000Z', ...over });
const card = (over: Partial<OpenCard> = {}): OpenCard => ({ id: 'c1', stakes: 'participation', title: 'What do you think?', step: null, askedAt: '2026-11-01T10:00:00.000Z', ...over });

/* ───────────── normalTicketRef ───────────── */

test('a ticket has one written form', () => {
  assert.equal(normalTicketRef('acme/atlas_app#946'), 'atlas_app#946');
  assert.equal(normalTicketRef('atlas_app#946'), 'atlas_app#946');
  assert.equal(normalTicketRef('https://github.com/acme/atlas_app/issues/946'), 'atlas_app#946');
  assert.equal(normalTicketRef('example/regie#27'), 'regie#27');
  assert.equal(normalTicketRef('not a ticket'), 'not a ticket');
  assert.equal(isTicketRef('atlas_app#946'), true);
  assert.equal(isTicketRef('board-design'), false);
  assert.equal(plainTicketTitle('[System design] [Harness 2.0] Sandbox v2: safe release'), 'Sandbox v2: safe release');
  assert.equal(plainTicketTitle('#600 programme and phase gates'), 'programme and phase gates');
});

/* ───────────── Space ───────────── */

test('legacy space is derived from declared facets and never from words or old filing', () => {
  const space = (over: Partial<CatalogueInput>, f: Partial<CatalogueFact> | null = null) => shelfOf(input(over), f ? fact(f) : null).space;
  assert.equal(space({ project: 'career' }, { space: 'work' }), 'private');
  assert.equal(space({ project: 'career' }, { project: 'atlas', source: 'owner' }), 'private');
  assert.equal(space({ project: 'atlas' }, { space: 'learning' }), 'work', 'legacy filing no longer decides a lens');
  for (const title of ['Harness 2.0', 'Compaction', 'Agent loop', 'Sandbox']) assert.equal(space({ title }), 'work');
  assert.equal(space({ project: null, title: 'Harness' }), 'other');
  assert.equal(space({ project: 'master-board' }), 'work');
  assert.equal(space({ project: 'learning-system' }), 'work');
  assert.equal(space({ project: null, purpose: 'teach' }), 'learning');
  assert.equal(space({ project: null, external: true }), 'learning', 'legacy routing field only; the lens is resources');
});

test('a document with no project takes it from its ticket', () => {
  const space = (ref: string) => shelfOf(input({ project: null, ticketRefs: [ref] }), null).space;
  assert.equal(space('atlas_app#946'), 'work');
  assert.equal(space('acme-os#561'), 'work');
  assert.equal(space('models-service#3'), 'work');
  assert.equal(space('regie#27'), 'work');
});

/* ───────────── Tier and kind ───────────── */

test('tier and kind, first match wins', () => {
  const shelf = (over: Partial<CatalogueInput>, f: Partial<CatalogueFact> | null = null) => { const s = shelfOf(input(over), f ? fact(f) : null); return [s.tier, s.kind, s.reason]; };
  assert.deepEqual(shelf({ purpose: 'status' }), ['quiet', 'record', 'status']);
  assert.deepEqual(shelf({ purpose: null, legacyKind: 'status' }), ['quiet', 'record', 'status']);
  assert.deepEqual(shelf({ external: true }), ['main', 'resource', 'external']);
  assert.deepEqual(shelf({ store: 'course' }), ['main', 'course', 'course']);
  assert.deepEqual(shelf({ isLesson: true }), ['main', 'course', 'course']);
  assert.deepEqual(shelf({ isSynthesis: true }), ['main', 'course', 'course']);
  assert.deepEqual(shelf({ purpose: 'teach' }), ['main', 'course', 'teach']);
  assert.deepEqual(shelf({ purpose: 'decide' }), ['fold', 'decision', 'decide']);
  assert.deepEqual(shelf({ purpose: 'consolidate' }), ['main', 'explanation', 'consolidate']);
  assert.equal(shelfOf(input({ purpose: 'consolidate' }), null).startHere, true);
  assert.deepEqual(shelf({ id: 'pr-video-990' }), ['fold', 'explanation', 'pr-explainer']);
  assert.deepEqual(shelf({ id: 'sandbox-pr-990-explained' }), ['fold', 'explanation', 'pr-explainer']);
  assert.deepEqual(shelf({ id: 'x', title: 'PR 990 explained' }), ['fold', 'explanation', 'pr-explainer']);
  assert.deepEqual(shelf({ id: 'spr-5' }), ['main', 'explanation', 'explanation'], 'a word that holds "pr" is not a PR');
  assert.deepEqual(shelf({ title: 'Work notes · 31 Oct' }), ['fold', 'explanation', 'work-notes']);
  assert.deepEqual(shelf({}), ['main', 'explanation', 'explanation']);
});

test('an open card beats a fact tier, and a replacement beats an open card', () => {
  const asked = input({ openCards: [card()] });
  assert.equal(shelfOf(asked, null).tier, 'thought');
  assert.equal(shelfOf(asked, fact({ tier: 'main' })).tier, 'thought', 'facts on every row must not empty Needs your thought');
  assert.equal(shelfOf(asked, fact({ tier: 'quiet', kind: 'record' })).tier, 'thought');
  const replaced = shelfOf(asked, fact({ replacedBy: 'page:better', tier: 'main' }));
  assert.deepEqual([replaced.tier, replaced.reason], ['quiet', 'replaced']);
  assert.equal(shelfOf(input({ purpose: 'status', openCards: [card()] }), null).tier, 'thought', 'a status with an open card reaches him');
});

test('a fact sets tier and kind apart, and a fact cannot pin a page at the top', () => {
  assert.deepEqual([shelfOf(input(), fact({ tier: 'fold' })).tier, shelfOf(input(), fact({ tier: 'fold' })).kind], ['fold', 'explanation']);
  assert.deepEqual([shelfOf(input(), fact({ kind: 'resource' })).tier, shelfOf(input(), fact({ kind: 'resource' })).kind], ['main', 'resource']);
  assert.equal(shelfOf(input(), fact({ tier: 'thought' })).tier, 'main', 'only an open card makes a thought');
  assert.equal(shelfOf(input({ purpose: 'decide', openCards: [card()] }), fact({ kind: 'record' })).kind, 'record');
});

/* ───────────── Subject and line ───────────── */

test('subject: a fact, else the primary ticket, else a plain group', () => {
  const subject = (over: Partial<CatalogueInput>, f: Partial<CatalogueFact> | null = null) => shelfOf(input(over), f ? fact(f) : null).subject;
  assert.deepEqual(subject({}, { subjectId: 'board-design', subjectTitle: 'Board design' }), { id: 'board-design', title: 'Board design', ticketRef: null });
  assert.deepEqual(subject({ ticketRefs: ['atlas_app#942'] }, { subjectId: 'atlas_app#946', subjectTitle: 'Sandbox v2' }), { id: 'atlas_app#946', title: 'Sandbox v2', ticketRef: 'atlas_app#946' });
  assert.deepEqual(subject({ ticketRefs: ['atlas_app#946'], ticketTitles: { 'atlas_app#946': '[System design] [Harness 2.0] Sandbox v2' } }), { id: 'atlas_app#946', title: 'Sandbox v2', ticketRef: 'atlas_app#946' });
  assert.deepEqual(subject({ ticketRefs: ['atlas_app#7'] }), { id: 'atlas_app#7', title: 'atlas_app#7', ticketRef: 'atlas_app#7' });
  assert.deepEqual(subject({ ticketRefs: ['atlas_app#7'] }, { ticketRef: 'acme/atlas_app#8' }), { id: 'atlas_app#8', title: 'atlas_app#8', ticketRef: 'atlas_app#8' });
  assert.deepEqual(subject({}), { id: 'work:no-ticket', title: 'No ticket', ticketRef: null });
  assert.equal(subject({ project: 'master-board' }).id, 'work:no-ticket');
  assert.deepEqual(subject({ store: 'course', project: 'learning' }), { id: 'courses', title: 'Courses', ticketRef: null });
  assert.deepEqual(subject({ external: true, project: null }), { id: 'resources', title: 'Resources you gave', ticketRef: null });
  assert.deepEqual(subject({ project: 'learning', purpose: 'teach' }), { id: 'concepts', title: 'Concepts', ticketRef: null });
});

test('line: what the page answers, else its title', () => {
  assert.equal(shelfOf(input({ title: 'Image, Template, Pool' }), null).line, 'Image, Template, Pool');
  assert.equal(shelfOf(input({ title: 'Image, Template, Pool' }), fact({ answers: 'Why does the third sandbox wait?' })).line, 'Why does the third sandbox wait?');
});

/* ───────────── Entries ───────────── */

const summary = (over: Partial<PageSummary> & { id: string }): PageSummary => ({
  title: over.id, project: 'atlas', purpose: 'explain', kind: null, topics: [], ticket: null, creator: null, summary: null, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
  latest: { version: 1, sha256: 'a'.repeat(64), bytes: 1, publishedAt: '2026-11-01T10:00:00.000Z', source: { provider: 'cli', sessionId: null, path: null }, note: null }, versionCount: 1, read: false, origin: 'work', desktop: null, reason: null, ...over,
});
const doc = (over: Partial<ArtifactSummary> & { id: string }): ArtifactSummary => ({
  title: over.id, kind: 'explanation', summary: '', revision: 'r'.repeat(64), creator: null, links: [], courseId: null, conceptIds: [], registeredAt: '2026-11-01T10:00:00.000Z', externalUrl: null, stored: true, questionCount: 0,
  readAt: null, pinned: false, position: null, warnings: [], origin: { kind: 'work', url: null, basis: 'declared' }, project: null, purpose: null, ...over,
});
const ticket = (over: Partial<Ticket> & { number: number }): Ticket => ({ id: `github:${over.number}`, externalId: null, title: `Ticket ${over.number}`, body: '', status: 'En cours', source: 'github', url: `https://github.com/acme/atlas_app/issues/${over.number}`, repository: 'acme/atlas_app', labels: [], assignees: [], updatedAt: null, threadIds: [], ...over });
const request = (over: Partial<InputRequest> & { id: string }): InputRequest => ({
  revision: 1, contentHash: 'h', document: null, follows: null, origin: 'board-tool', kind: 'question', asker: { sessionId: 'claude:x', attribution: 'connection' }, text: 'Which one?', context: null, options: [], allowText: true,
  askedAt: '2026-11-01T10:00:00.000Z', evidence: { source: 's', ref: 'r', observedAt: '2026-11-01T10:00:00.000Z' }, closed: null, routes: [], answer: null, ...over,
} as InputRequest);
const build = (sources: Partial<Parameters<typeof buildEntries>[0]>) => buildEntries({ pages: [], artifacts: [], paths: [], requests: [], tickets: [], facts: new Map(), ...sources });

test('a page and a document reach the same ticket, whatever form it is written in', () => {
  const entries = build({
    tickets: [ticket({ number: 946, title: '[System design] Sandbox v2', labels: ['class:system-design'] })],
    pages: [summary({ id: 'sizes', ticket: { ref: 'atlas_app#946', title: 'Sandbox v2' } })],
    artifacts: [doc({ id: 'nodes', links: [{ kind: 'ticket', id: 'acme/atlas_app#946', label: 'Sandbox v2' }, { kind: 'ticket', id: 'acme/acme-os#7', label: '#7 appliance', url: 'https://github.com/acme/acme-os/issues/7' }] })],
  });
  const [page, document] = entries;
  assert.deepEqual(page.ticket, { ref: 'atlas_app#946', title: 'Sandbox v2', ticketId: 'github:946', url: 'https://github.com/acme/atlas_app/issues/946' });
  assert.equal(document.ticket?.ref, 'atlas_app#946', 'the bug of ticketRef null on documents is gone');
  assert.deepEqual(document.otherTicketRefs, ['acme-os#7']);
  assert.equal(document.subject.id, page.subject.id);
  assert.equal(page.url, '/artifacts/sizes');
  assert.equal(document.url, '/bibliotheque/nodes?read=1');
});

test('a document names its pull requests: normal refs, each once, in order, with a GitHub address and a short title', () => {
  const [page, document, none] = build({
    tickets: [ticket({ number: 1116, title: 'Compaction: remove the summary review' })],
    pages: [summary({ id: 'p', ticket: { ref: 'atlas_app#1116', title: 'T' } })],
    artifacts: [
      doc({ id: 'video', creator: { provider: 'claude', nativeId: 'abc' }, links: [
        { kind: 'ticket', id: 'atlas_app#1116', label: 'atlas_app#1116 (remove the review)', url: 'https://github.com/acme/atlas_app/issues/1116' },
        { kind: 'pull-request', id: 'atlas_app#1122', label: 'atlas_app#1122 (one summary call, no judge)', url: 'https://github.com/acme/atlas_app/pull/1122' },
        { kind: 'pull-request', id: 'acme/atlas_app#990', label: 'PR #990 — restore the route' },
        { kind: 'pull-request', id: 'acme/atlas_app#1122', label: 'again', url: 'https://github.com/acme/atlas_app/pull/1122' },
        { kind: 'pull-request', id: 'atlas_app#5', label: 'no address', url: 'javascript:alert(1)' },
        { kind: 'pull-request', id: 'not a ref', label: 'ignored' },
      ] }),
      doc({ id: 'plain' }),
    ],
  });
  assert.deepEqual(page.pullRequests, [], 'a page has no pull-request links');
  assert.deepEqual(none.pullRequests, []);
  assert.deepEqual(document.pullRequests, [
    { ref: 'atlas_app#1122', title: 'one summary call, no judge', ticketId: null, url: 'https://github.com/acme/atlas_app/pull/1122' },
    { ref: 'atlas_app#990', title: 'restore the route', ticketId: null, url: 'https://github.com/acme/atlas_app/pull/990' },
    { ref: 'atlas_app#5', title: 'no address', ticketId: null, url: null },
  ]);
  assert.equal(document.ticket?.url, 'https://github.com/acme/atlas_app/issues/1116');
  assert.deepEqual(document.creator, { provider: 'claude', sessionId: 'claude:abc' });
});

test('a ticket the Board does not hold keeps the title its author gave', () => {
  const [entry] = build({ pages: [summary({ id: 'x', ticket: { ref: 'atlas_app#7', title: 'Declared title' } })] });
  assert.deepEqual(entry.ticket, { ref: 'atlas_app#7', title: 'Declared title', ticketId: null, url: null });
});

test('each row keeps its own ticket; the chip of its subject comes from the subject', () => {
  const entries = build({
    tickets: [ticket({ number: 946, title: 'Sandbox v2' }), ticket({ number: 942, title: 'A smaller ticket' })],
    pages: [summary({ id: 'a', ticket: { ref: 'atlas_app#942', title: 'A smaller ticket' } })],
    facts: new Map([['page:a', fact({ subjectId: 'atlas_app#946', subjectTitle: 'Sandbox v2' })]]),
  });
  assert.equal(entries[0].ticket?.ref, 'atlas_app#942');
  assert.equal(entries[0].subject.ticketRef, 'atlas_app#946');
  assert.equal(entries[0].subjectTicket?.ticketId, 'github:946');
  // The ticket sheet shows a row whose ticket or subject is that ticket.
  for (const ref of ['atlas_app#942', 'atlas_app#946']) assert.deepEqual(ticketRows(entries, ref).main.map(entry => entry.id), ['a'], ref);
  assert.equal(ticketRows(entries, 'atlas_app#1').main.length, 0);
});

test('a fact subject that names no ticket has no chip', () => {
  const entries = build({ pages: [summary({ id: 'a', ticket: { ref: 'atlas_app#942', title: 'T' } })], facts: new Map([['page:a', fact({ subjectId: 'where-state-lives', subjectTitle: 'Where state lives' })]]) });
  assert.equal(entries[0].subjectTicket, null);
  assert.equal(entries[0].ticket?.ref, 'atlas_app#942');
});

test('addresses: a lesson and a path keep their Learn address; a consolidated concept page opens in place', () => {
  const entries = build({
    artifacts: [
      doc({ id: 'lesson-1', kind: 'course', origin: { kind: 'external', url: null, basis: 'declared' }, courseIds: ['cs336'] }),
      doc({ id: 'savoir-kv-cache', conceptIds: ['kv'] }),
      doc({ id: 'source-1', origin: { kind: 'external', url: null, basis: 'declared' } }),
    ],
    paths: [{ id: 'cs336', title: 'CS336', revision: 'r', next: null }],
  });
  const by = new Map(entries.map(entry => [entry.id, entry]));
  assert.equal(by.get('lesson-1')!.url, '/apprendre/sources/cs336/lesson-1');
  assert.equal(by.get('lesson-1')!.isLesson, true);
  assert.equal(by.get('savoir-kv-cache')!.url, '/bibliotheque/savoir-kv-cache?read=1');
  assert.equal(by.get('source-1')!.url, '/bibliotheque/source-1?read=1');
  assert.equal(by.get('cs336')!.url, '/apprendre/savoir?path=cs336');
  assert.equal(by.get('cs336')!.key, 'course:cs336');
  assert.ok(['lesson-1', 'cs336'].every(id => by.get(id)!.opensInLearn));
  assert.ok(['savoir-kv-cache', 'source-1'].every(id => !by.get(id)!.opensInLearn));
  assert.equal(by.get('savoir-kv-cache')!.subject.id, 'concepts', 'a concept page sits under Concepts');
  assert.equal(shelfOf(input({ project: 'learning', purpose: 'teach' }), null).subject.id, 'concepts', 'a teach page with no course too');
});

test('a document with no project reads one from its project link; the career one stays private', () => {
  const link = (id: string, label = id) => ({ kind: 'project' as const, id, label });
  const entries = build({ artifacts: [
    doc({ id: 'a', links: [link('atlas', 'atlas (acme)')] }), doc({ id: 'b', links: [link('acme/atlas_app')] }),
    doc({ id: 'c', links: [link('acme/projects/4', 'Harness 2.0 project')] }), doc({ id: 'd', links: [link('career', "zephyr")] }), doc({ id: 'e' }),
  ] });
  assert.deepEqual(entries.map(entry => entry.space), ['work', 'work', 'work', 'private', 'other']);
});

test('open cards: only cards that still wait, with their stakes and step', () => {
  const entries = build({
    pages: [summary({ id: 'asked' }), summary({ id: 'answered' }), summary({ id: 'closed' }), summary({ id: 'deleted' })],
    artifacts: [doc({ id: 'native' })],
    requests: [
      request({ id: 'c1', text: 'See /artifacts/asked#step-2 please', document: { title: 'A real question', schema: 'board.question/1', format: 'open', purpose: 'practice', ask: 'Why?', accepts: { text: true } } as never }),
      request({ id: 'c2', text: 'Blocked: /artifacts/asked', document: { title: 'A blocker', schema: 'board.question/1', format: 'open', purpose: 'decision', ask: 'Which?', accepts: { text: true } } as never }),
      request({ id: 'c3', text: '/artifacts/answered', answer: { requestId: 'r', text: 'yes', route: 'tool-response' } as never }),
      request({ id: 'c4', text: '/artifacts/closed', closed: { at: 'x', by: 'user' } }),
      request({ id: 'c5', text: '/artifacts/deleted', disposition: { deletedAt: 'x', refusedAt: null, reason: null } }),
      request({ id: 'c6', text: 'Read http://127.0.0.1:47831/bibliotheque/native first' }),
    ],
  });
  const by = new Map(entries.map(entry => [entry.id, entry]));
  assert.deepEqual(by.get('asked')!.openCards.map(item => [item.id, item.stakes, item.step, item.title]), [['c1', 'participation', 'step-2', 'A real question'], ['c2', 'blocker', null, 'A blocker']]);
  assert.equal(by.get('asked')!.tier, 'thought');
  for (const id of ['answered', 'closed', 'deleted']) assert.equal(by.get(id)!.tier, 'main', id);
  assert.equal(by.get('native')!.tier, 'thought');
  assert.equal(by.get('native')!.openCards[0].id, 'c6');
  assert.deepEqual(['asked', 'answered', 'closed', 'deleted'].map(id => by.get(id)!.answered), [0, 1, 0, 0], 'the row says he answered');
});

test('card links are read from the question and its context', () => {
  const card = { text: 'See /artifacts/one#a and /artifacts/two', context: 'Also /bibliotheque/three', document: null };
  assert.deepEqual(linkedPageIds(card), ['one', 'two']);
  assert.equal(linkedStep(card, 'one'), 'a');
  assert.equal(linkedStep(card, 'two'), null);
  assert.deepEqual(linkedDocumentIds(card), ['three']);
  assert.equal(cardHeadline({ text: '# First line\nsecond', context: null, document: null }), 'First line');
});

/* ───────────── readNext ───────────── */

const NOW = Date.parse('2026-11-02T12:00:00.000Z');
const entry = (over: Partial<CatalogueEntry> & { id: string }): CatalogueEntry => ({
  private: over.space === 'private', lenses: over.space === 'learning' ? ['learning'] : over.space === 'other' || over.space === 'private' ? [] : ['work'], topics: [], domains: [], project: 'atlas', purpose: 'explain', origin: 'work', lead: null,
  key: `page:${over.id}`, store: 'page', title: over.id, summary: '', at: '2026-11-01T10:00:00.000Z', read: false, fresh: 'new', createdAt: '2026-11-01T09:00:00.000Z', opens: 0, lastOpenedAt: null, rating: null, url: `/artifacts/${over.id}`, hasVideo: false, ticket: null, subjectTicket: null, otherTicketRefs: [], pullRequests: [], creator: null, openCards: [], replacedBy: null, order: null, answered: 0, isLesson: false, opensInLearn: false,
  space: 'work', subject: { id: `s-${over.id}`, title: `Subject ${over.id}`, ticketRef: null }, tier: 'main', kind: 'explanation', reason: 'explanation', line: over.id, startHere: false, ...over,
});

test('read next: blockers oldest first, questions newest first, then new pages, at most two per subject, and it ends', () => {
  const subject = { id: 'same', title: 'Same', ticketRef: null };
  const rows = readNext([
    entry({ id: 'new-1', at: '2026-11-02T09:00:00.000Z', subject }), entry({ id: 'new-2', at: '2026-11-02T08:00:00.000Z', subject }), entry({ id: 'new-3', at: '2026-11-02T07:00:00.000Z', subject }),
    entry({ id: 'new-other', at: '2026-11-01T07:00:00.000Z' }),
    entry({ id: 'old', at: '2026-10-01T07:00:00.000Z' }), entry({ id: 'read', read: true }),
    entry({ id: 'p-old', tier: 'thought', openCards: [card({ id: 'a', askedAt: '2026-10-30T00:00:00.000Z' })] }),
    entry({ id: 'p-new', tier: 'thought', openCards: [card({ id: 'b', askedAt: '2026-11-01T00:00:00.000Z' })] }),
    entry({ id: 'b-new', tier: 'thought', openCards: [card({ id: 'c', stakes: 'blocker', askedAt: '2026-11-01T00:00:00.000Z' })] }),
    entry({ id: 'b-old', tier: 'thought', openCards: [card({ id: 'd', stakes: 'blocker', askedAt: '2026-10-29T00:00:00.000Z' })] }),
  ], 'all', 20, NOW);
  assert.deepEqual(rows.map(row => [row.entry.id, row.reason]), [
    ['b-old', 'blocker'], ['b-new', 'blocker'], ['p-new', 'participation'], ['p-old', 'participation'], ['new-1', 'new'], ['new-2', 'new'], ['new-other', 'new'],
  ]);
});

test('read next stops at its limit, follows the tab, and never holds private, a record, a lesson or a course', () => {
  const many = Array.from({ length: 9 }, (_, index) => entry({ id: `n${index}` }));
  assert.equal(readNext(many, 'all', 5, NOW).length, 5);
  assert.equal(readNext(many, 'all', undefined, NOW).length, 5);
  assert.deepEqual(readNext([entry({ id: 'w' }), entry({ id: 'h', space: 'learning' })], 'learning', 5, NOW).map(row => row.entry.id), ['h']);
  const never = [
    entry({ id: 'private', space: 'private', tier: 'thought', openCards: [card({ stakes: 'blocker' })] }),
    entry({ id: 'quiet', tier: 'quiet', kind: 'record' }),
    entry({ id: 'lesson', isLesson: true, kind: 'course', tier: 'thought', openCards: [card()] }),
    entry({ id: 'course', kind: 'course' }),
    entry({ id: 'path', store: 'course', kind: 'course' }),
    entry({ id: 'fold', tier: 'fold' }),
  ];
  assert.deepEqual(readNext(never, 'all', 5, NOW), []);
  assert.deepEqual(readNext(never, 'private', 5, NOW), []);
});

/* ───────────── The list ───────────── */

test('a space: grouped by subject, subjects by their newest page, pages newest first; hidden pages only with Hidden on', () => {
  const sub = (id: string) => ({ subject: { id, title: id, ticketRef: null } });
  const all = [
    entry({ id: 'a1', at: '2026-10-01T00:00:00.000Z', ...sub('older') }),
    entry({ id: 'b1', at: '2026-11-01T00:00:00.000Z', ...sub('newer') }), entry({ id: 'b2', at: '2026-10-20T00:00:00.000Z', ...sub('newer') }),
    entry({ id: 'b3', at: '2026-10-26T00:00:00.000Z', ...sub('newer'), tier: 'fold' }), entry({ id: 'b4', at: '2026-10-27T00:00:00.000Z', ...sub('newer'), tier: 'quiet' }),
    entry({ id: 'h1', at: '2026-11-02T00:00:00.000Z', ...sub('only-hidden'), tier: 'quiet' }),
    entry({ id: 'other-space', space: 'learning', at: '2026-11-02T00:00:00.000Z', ...sub('newer') }),
    entry({ id: 'lesson', isLesson: true, ...sub('newer') }),
  ];
  const groups = spaceSubjects(all, 'work', false);
  assert.deepEqual(groups.map(group => [group.subjectId, group.rows.map(item => item.id)]), [['newer', ['b1', 'b3', 'b2']], ['older', ['a1']]], 'a fold page is a row; status and replaced pages are hidden');
  const withHidden = spaceSubjects(all, 'work', true);
  assert.deepEqual(withHidden.map(group => group.subjectId), ['only-hidden', 'newer', 'older']);
  assert.deepEqual(spaceRows(all, 'work', true).map(item => item.id), ['h1', 'b1', 'b4', 'b3', 'b2', 'a1'], 'the arrow keys follow the screen');
});

test('pull requests: every page that names a PR, from every space, newest first; hidden pages only with Hidden on; never private', () => {
  const pr = (ref: string) => ({ ref, title: '', ticketId: null, url: null });
  const entries = [
    entry({ id: 'old', at: '2026-10-27T10:00:00.000Z', space: 'work', pullRequests: [pr('atlas_app#990')] }),
    entry({ id: 'new', at: '2026-11-05T14:00:00.000Z', space: 'learning', pullRequests: [pr('atlas_app#1122')] }),
    entry({ id: 'status', at: '2026-11-04T10:00:00.000Z', tier: 'quiet', pullRequests: [pr('atlas_app#977')] }),
    entry({ id: 'private', space: 'private', pullRequests: [pr('atlas_app#1')] }),
    entry({ id: 'lesson', isLesson: true, pullRequests: [pr('atlas_app#2')] }),
    entry({ id: 'no-pr', at: '2026-11-06T10:00:00.000Z' }),
  ];
  assert.deepEqual(prRows(entries, false).map(row => row.id), ['new', 'old']);
  assert.deepEqual(prRows(entries, true).map(row => row.id), ['new', 'status', 'old']);
  assert.deepEqual(shelfRows(entries, 'prs', false).map(row => row.id), ['new', 'old']);
  assert.deepEqual(shelfRows(entries, 'work', false).map(row => row.id), spaceRows(entries, 'work', false).map(row => row.id));
  assert.deepEqual(SHELVES, ['all', 'work', 'learning', 'resources']);
});

test('the home tiles: what waits first, then new pages, at least three, never hidden, never a course', () => {
  const tiles = homeTiles([
    entry({ id: 'blocker', tier: 'thought', openCards: [card({ stakes: 'blocker' })], at: '2026-10-20T00:00:00.000Z', read: true }),
    entry({ id: 'new', at: '2026-11-01T00:00:00.000Z' }),
    entry({ id: 'read-old', read: true, at: '2026-10-01T00:00:00.000Z' }),
    entry({ id: 'read-older', read: true, at: '2026-09-01T00:00:00.000Z' }),
    entry({ id: 'status', tier: 'quiet', at: '2026-11-02T00:00:00.000Z' }),
    entry({ id: 'path', store: 'course', kind: 'course', at: '2026-11-02T00:00:00.000Z' }),
  ], NOW);
  assert.deepEqual(tiles.map(tile => [tile.entry.id, tile.waits]), [['blocker', true], ['new', false], ['read-old', false]], 'a dot only where a card truly waits');
  assert.equal(homeTiles([], NOW).length, 0);
});

test('a dot only for a card that waits: a past question or a hidden page has none', () => {
  assert.equal(waitsForHim(entry({ id: 'x', openCards: [card({ stakes: null })], tier: 'thought' })), true);
  assert.equal(waitsForHim(entry({ id: 'y', answered: 2 })), false);
  assert.equal(waitsForHim(entry({ id: 'z', openCards: [card({ stakes: 'blocker' })], tier: 'quiet' })), false);
  assert.equal(isHidden(entry({ id: 'r', tier: 'quiet', replacedBy: 'page:n' })), true);
});

test('search rows: the server order, hidden pages only with Hidden on, inside a space when asked', () => {
  const all = [entry({ id: 'a' }), entry({ id: 'old', tier: 'quiet' }), entry({ id: 'h', space: 'learning' }), entry({ id: 'lesson', isLesson: true })];
  const byKey = new Map(all.map(item => [item.key, item]));
  const results = ['page:old', 'page:h', 'page:a', 'page:lesson', 'page:unknown'].map((key, index) => ({ key, score: 10 - index, snippet: '' }));
  assert.deepEqual(resultRows(results, byKey, false).map(row => row.entry.id), ['h', 'a']);
  assert.deepEqual(resultRows(results, byKey, true).map(row => row.entry.id), ['old', 'h', 'a']);
  assert.deepEqual(resultRows(results, byKey, false, 'learning').map(row => row.entry.id), ['h']);
});

test('the row says what the page answers only when that says more than its title', () => {
  assert.equal(subLine({ title: 'Why the third sandbox waits', line: 'Why the third sandbox waits' }), '');
  assert.equal(subLine({ title: 'Why the third sandbox waits', line: 'Why the third sandbox waits, and what a cancel must undo' }), 'and what a cancel must undo');
  assert.equal(subLine({ title: 'Image, Template, Pool', line: 'Why does the third sandbox wait?' }), 'Why does the third sandbox wait?');
});

/* ───────────── Privacy ───────────── */

test('a private entry is never a tile, a row, a result, a sheet row or a count', () => {
  const secret = entry({ id: 'secret', space: 'private', tier: 'thought', openCards: [card({ stakes: 'blocker' })], ticket: { ref: 'atlas_app#1', title: 'T', ticketId: null, url: null }, subject: { id: 'atlas_app#1', title: 'T', ticketRef: 'atlas_app#1' }, at: '2026-11-02T00:00:00.000Z' });
  const record = entry({ id: 'secret-record', space: 'private', tier: 'quiet', at: '2026-11-02T00:00:00.000Z' });
  const open = entry({ id: 'open', subject: { id: 'atlas_app#1', title: 'T', ticketRef: 'atlas_app#1' } });
  const all = [secret, record, open];
  assert.deepEqual(shownEntries(all).map(item => item.id), ['open']);
  assert.deepEqual(homeTiles(all, NOW).map(tile => tile.entry.id), ['open']);
  for (const space of ['work', 'learning', 'resources'] as const) {
    for (const hidden of [false, true]) assert.ok(!spaceRows(all, space, hidden).some(item => item.space === 'private'), `${space} ${hidden}`);
  }
  const byKey = new Map(all.map(item => [item.key, item]));
  assert.deepEqual(resultRows(all.map(item => ({ key: item.key, score: 1, snippet: '' })), byKey, true).map(row => row.entry.id), ['open'], 'a result that says private is dropped all the same');
  assert.equal(readNext(all, 'all', 5, NOW).filter(row => row.entry.space === 'private').length, 0);
  const sheet = ticketRows(all, 'atlas_app#1', new Set(['secret']));
  assert.deepEqual([...sheet.thought, ...sheet.main, ...sheet.more].map(item => item.id), ['open'], 'never in a ticket sheet');
});

test('the assistant reads the rows on screen and the open document, never a private id', () => {
  const secret = { store: 'artifact' as const, key: 'artifact:secret', space: 'private' as const };
  const all = [entry({ id: 'open', store: 'artifact', key: 'artifact:open' }), entry({ id: 'a-page' }), entry({ id: 'secret', ...secret }), entry({ id: 'record', store: 'artifact', key: 'artifact:record', tier: 'quiet' })];
  for (const space of [null, 'work'] as const) assert.doesNotMatch(JSON.stringify(shelfPageRef(all, space, '', '')), /secret/, String(space));
  const shown = shelfPageRef(all, null, '?q=x', 'x');
  assert.deepEqual([shown.kind === 'library' && shown.list?.ids, shown.kind === 'library' && shown.list?.total], [['open'], 1]);
  assert.deepEqual(documentPageRef({ kind: 'library', silent: true }, { id: 'secret', revision: 'r' }, '?read=1', 'q1'), { kind: 'library', query: '', artifactId: null, revision: null, questionId: null });
  assert.deepEqual(documentPageRef({ kind: 'library' }, { id: 'open', revision: 'r' }, '?read=1', 'q1'), { kind: 'library', query: '?read=1', artifactId: 'open', revision: 'r', questionId: 'q1' });
});

/* ───────────── Facts ───────────── */

function factsDb() {
  const db = new DatabaseSync(':memory:');
  return { db, facts: new CatalogueFacts(db) };
}

test('facts: a merge adds values, a value of Owner stays, and Owner can change it', () => {
  const { facts } = factsDb();
  facts.merge('page:a', { answers: 'From a migration', tier: 'fold', space: 'work', source: 'migration' });
  facts.merge('page:a', { answers: 'From a publish', source: 'publish' });
  assert.equal(facts.get('page:a')!.answers, 'From a publish');
  assert.equal(facts.get('page:a')!.tier, 'fold');
  facts.merge('page:a', { tier: 'quiet', source: 'owner' });
  facts.merge('page:a', { tier: 'main', answers: 'Newer', source: 'publish' });
  facts.merge('page:a', { tier: 'main', source: 'migration' });
  assert.equal(facts.get('page:a')!.tier, 'quiet', 'his choice is never overwritten');
  assert.equal(facts.get('page:a')!.answers, 'Newer');
  assert.equal(facts.get('page:a')!.source, 'owner');
  facts.merge('page:a', { tier: 'main', source: 'owner' });
  assert.equal(facts.get('page:a')!.tier, 'main');
});

test('facts: clearing a migration keeps what a publish wrote', () => {
  const { facts } = factsDb();
  facts.merge('page:a', { answers: 'From a publish', source: 'publish' });
  facts.merge('page:a', { tier: 'fold', source: 'migration' });
  facts.merge('page:b', { tier: 'fold', source: 'migration' });
  assert.equal(facts.clear('migration'), 2);
  assert.equal(facts.get('page:b'), null);
  assert.deepEqual([facts.get('page:a')!.answers, facts.get('page:a')!.tier], ['From a publish', undefined]);
  assert.equal(facts.get('page:a')!.source, 'publish');
  assert.equal(facts.clear('migration'), 0);
});

test('facts: an unreadable row counts as no fact, and deleting every row files by the rules', () => {
  const { db, facts } = factsDb();
  db.prepare('INSERT INTO catalogue_facts VALUES (?, ?)').run('page:bad', '{not json');
  db.prepare('INSERT INTO catalogue_facts VALUES (?, ?)').run('page:odd', JSON.stringify({ tier: 'nonsense', source: 'migration', at: 'x' }));
  assert.equal(facts.get('page:bad'), null);
  assert.equal(facts.list().size, 0);
  facts.merge('page:a', { answers: 'A question?', tier: 'quiet', source: 'migration' });
  const page = summary({ id: 'a', title: 'The title' });
  assert.deepEqual(['line', 'tier'].map(field => (build({ pages: [page], facts: facts.list() })[0] as never)[field]), ['A question?', 'quiet']);
  db.exec('DELETE FROM catalogue_facts');
  assert.deepEqual(['line', 'tier'].map(field => (build({ pages: [page], facts: facts.list() })[0] as never)[field]), ['The title', 'main']);
  assert.throws(() => facts.merge('note:a', { answers: 'x', source: 'migration' }), /page:<id>/);
});

/* ───────────── Search text ───────────── */

test('search text: the words of a page, its scripts included, without styles or embedded files', () => {
  const html = `<!doctype html><html><head><style>.secret-style{color:red}</style><title>T</title></head><body>
    <h1>Why the third sandbox waits</h1><p>Caf&eacute; &amp; cr&#232;me &#x2192; done</p>
    <img src="data:image/png;base64,${'QUJD'.repeat(4000)}">
    <!-- a hidden comment -->
    <script>const steps=[{text:"The worker asks Kubernetes for a claim"},{text:'short'},{text:'Il n\\'a plus de place sur le n\\u0153ud'},{text:\`Une troisième étape attend\`},{code:"nospacehere_nospacehere"}];</script>
  </body></html>`;
  const text = pageBodyText(html);
  assert.match(text, /Why the third sandbox waits/);
  assert.match(text, /Café & crème → done/);
  assert.match(text, /The worker asks Kubernetes for a claim/);
  assert.match(text, /Il n'a plus de place sur le nœud/);
  assert.match(text, /Une troisième étape attend/);
  assert.doesNotMatch(text, /secret-style|QUJD|hidden comment|nospacehere|\bshort\b/);
  assert.ok(pageBodyText(`<p>${'word '.repeat(100_000)}</p>`).length <= 200_000);
  assert.equal(pageHasVideo('<video src="x"></video>'), true);
  assert.equal(pageHasVideo('<p>A video about it</p>'), false);
});

test('search words: lower case, no diacritics, a plain trailing s, digits kept', () => {
  assert.deepEqual(tokenize('Why does the Third sandbox WAITS'), ['why', 'doe', 'the', 'third', 'sandbox', 'wait']);
  assert.deepEqual(tokenize('troisième sandbox'), ['troisieme', 'sandbox']);
  assert.deepEqual(tokenize('atlas_app#946 class'), ['atla', 'app', '946', 'class']);
  assert.deepEqual(markedParts('La troisième sandbox attend', 'troisieme attend'), [{ text: 'La ', marked: false }, { text: 'troisième', marked: true }, { text: ' sandbox ', marked: false }, { text: 'attend', marked: true }]);
  assert.deepEqual(markedParts('Nothing here', 'other'), [{ text: 'Nothing here', marked: false }]);
  assert.deepEqual(markedParts('Why the third waits', 'why does the third wait').filter(part => part.marked).map(part => part.text), ['third', 'waits'], 'the words a question is made of stay unmarked');
  assert.deepEqual(markedParts('The one', 'the').filter(part => part.marked).map(part => part.text), ['The'], 'unless nothing else is asked');
});

const fields = (over: Partial<Parameters<typeof rankEntries>[1][number]['fields']>) => ({ line: '', title: '', ticket: '', author: '', summary: '', questions: '', body: '', ...over });

test('ranking: a word in the line beats the same word deep in a body; rarer words count more', () => {
  const ranked = rankEntries('sandbox', [
    { key: 'body', fields: fields({ title: 'Other', body: `${'filler words about pods and nodes '.repeat(40)}sandbox` }) },
    { key: 'line', fields: fields({ line: 'Why the sandbox waits', title: 'Image, Template, Pool' }) },
    { key: 'none', fields: fields({ title: 'Mail in the Board', body: 'mail and sync' }) },
  ]);
  assert.deepEqual(ranked.map(result => result.key), ['line', 'body']);
  assert.ok(ranked[0].score > ranked[1].score);
  const rare = rankEntries('the capacity', [
    { key: 'common', fields: fields({ body: 'the the the the the' }) }, { key: 'rare', fields: fields({ body: 'capacity of a node' }) },
    ...Array.from({ length: 8 }, (_, index) => ({ key: `n${index}`, fields: fields({ body: 'the node' }) })),
  ]);
  assert.equal(rare[0].key, 'rare');
});

test('ranking: more distinct words first, at most 12, weak hits dropped, stop words ignored in both languages', () => {
  const many = Array.from({ length: 20 }, (_, index) => ({ key: `s${index}`, fields: fields({ line: `Sandbox note ${index}`, body: 'sandbox sandbox' }) }));
  const both = { key: 'both', fields: fields({ body: `${'filler words about pods and nodes '.repeat(40)}third sandbox` }) };
  const ranked = rankEntries('third sandbox', [...many, both]);
  assert.equal(ranked[0].key, 'both', 'two words matched beat one word in the line');
  assert.ok(ranked.length <= 12);
  const half = rankEntries('third sandbox capacity node', [
    { key: 'three', fields: fields({ line: 'Third sandbox capacity' }) }, { key: 'one', fields: fields({ line: 'Node' }) },
  ]);
  assert.deepEqual(half.map(result => result.key), ['three'], 'a result with under half the words is dropped');
  const weak = rankEntries('sandbox', [{ key: 'strong', fields: fields({ line: 'Sandbox', title: 'Sandbox', summary: 'sandbox' }) }, { key: 'weak', fields: fields({ body: `${'pods '.repeat(2000)}sandbox` }) },
    ...Array.from({ length: 6 }, (_, index) => ({ key: `mail${index}`, fields: fields({ line: 'Mail', title: 'Mail', summary: 'mail', body: 'mail' }) }))]);
  assert.deepEqual(weak.map(result => result.key), ['strong'], 'a score under 30% of the first is dropped');
  assert.deepEqual(rankEntries('pourquoi le', [{ key: 'x', fields: fields({ line: 'Pourquoi le' }) }]).map(result => result.key), ['x'], 'stop words alone still search');
  const french = rankEntries('pourquoi le troisième sandbox attend', [
    { key: 'noise', fields: fields({ body: 'pourquoi le le le la la' }) }, { key: 'hit', fields: fields({ body: 'la troisième sandbox attend' }) },
  ]);
  assert.deepEqual(french.map(result => result.key), ['hit']);
});

test('ranking: a hit on a replaced page counts for its replacement', () => {
  const ranked = rankEntries('troisième attend', [
    { key: 'english', fields: fields({ line: 'Why the third sandbox waits' }) },
    { key: 'french', fields: fields({ body: 'La troisième sandbox attend.' }), replacedBy: 'english' },
    { key: 'other', fields: fields({ body: 'Une troisième chose attend aussi, plus loin.' }) },
  ]);
  assert.equal(ranked[0].key, 'english');
  assert.ok(ranked.some(result => result.key === 'french'), 'the old page is still found, after it');
});

test('ranking finds a word while you type it, and shows where', () => {
  const docs = [{ key: 'a', fields: fields({ title: 'A', body: `${'Lorem ipsum dolor sit amet. '.repeat(30)}Atlas sandboxes wait for capacity on the node. ${'More text after it. '.repeat(30)}` }) }];
  const [result] = rankEntries('sandb', docs);
  assert.equal(result.key, 'a');
  assert.match(result.snippet, /sandboxes wait for capacity/);
  assert.ok(result.snippet.length < 260);
  assert.ok(result.snippet.startsWith('… ') && result.snippet.endsWith(' …'));
  assert.deepEqual(rankEntries('', docs), []);
  assert.deepEqual(rankEntries('zzzzz', docs), []);
});

/* ───────────── The service: real stores, real routes ───────────── */

const SANDBOX_HTML = (extra = '') => `<!doctype html><html><head><title>T</title></head><body><h1>Capacity</h1><p>Atlas asks Kubernetes for a claim. The third sandbox waits for capacity on the node.</p>${extra}</body></html>`;
const claude = { provider: 'claude' as const, sessionId: '11111111-1111-4111-8111-111111111111', path: null };
const meta = { topics: ['sandbox'], project: 'atlas' as const, purpose: 'explain' as const, origin: 'work' as const, reason: 'asked' as const };

function board() {
  const root = mkdtempSync(join(tmpdir(), 'catalogue-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  (service.github as any).forView = async () => ({ tickets: [ticket({ number: 946, title: '[System design] [Harness 2.0] Sandbox v2', labels: ['class:system-design'] })], project: {}, statuses: [], fetchedAt: '', stale: false });
  (service.catalogue as any).sources.names = async () => new Map([['claude:11111111-1111-4111-8111-111111111111', 'Sandbox writer']]);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const publish = async (input: Record<string, unknown>, source: Record<string, unknown> = claude) => app.request('http://127.0.0.1:47831/artifact-api/publish', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ source, input }),
  });
  const get = async (path: string) => { const response = await app.request(`http://127.0.0.1:47831${path}`); assert.equal(response.status, 200, path); return response.json() as Promise<any>; };
  const close = () => { service.workDelivery.stop(); service.inputDelivery.stop(); service.channel.stop(); store.close(); rmSync(root, { recursive: true, force: true }); };
  return { root, service, app, publish, get, close };
}

test('publish files a page and says where; a new status is refused, an old one stays out of sight', async () => {
  const f = board();
  try {
    const explained = await (await f.publish({ ...meta, title: 'Why it waits', html: SANDBOX_HTML(), ticket: { ref: 'acme/atlas_app#946', title: 'Sandbox v2' }, answers: 'Why does the third sandbox wait?' })).json() as any;
    assert.deepEqual(explained.filed, { space: 'work', tier: 'main', subject: 'Sandbox v2', why: 'A durable explanation gets a row.', url: 'http://127.0.0.1:47831/artifacts/why-it-waits' });
    assert.equal(explained.warnings, undefined);
    const response = await f.publish({ ...meta, purpose: 'status', title: 'Morning checkpoint', html: SANDBOX_HTML('<p>status</p>') });
    assert.equal(response.status, 400, 'a new status page is refused (main, 02/11)');
    // An old status page, from before the rule, still files out of sight.
    f.service.pages.publish({ ...meta, reason: undefined, purpose: 'status', title: 'Morning checkpoint', html: SANDBOX_HTML('<p>status</p>') } as never, claude);
    const { entries, paths } = await f.get('/api/catalogue');
    assert.deepEqual(paths, []);
    const by = new Map<string, any>(entries.map((item: any) => [item.key, item]));
    assert.equal(by.get('page:why-it-waits').line, 'Why does the third sandbox wait?');
    assert.equal(by.get('page:why-it-waits').ticket.ticketId, 'github:946');
    assert.equal(by.get('page:why-it-waits').creator.sessionId, 'claude:11111111-1111-4111-8111-111111111111');
    assert.equal(by.get('page:morning-checkpoint').tier, 'quiet');
    assert.equal(by.get('page:morning-checkpoint').line, 'Morning checkpoint', 'the title falls back to the row');
    // The page itself is untouched by filing.
    assert.equal(f.service.pages.get('morning-checkpoint').versionCount, 1);
    assert.equal(JSON.stringify(f.service.pages.get('why-it-waits')).includes('Why does the third sandbox wait?'), false, 'answers never reach the page version');
  } finally { f.close(); }
});

test('facts add no version and no date, and they survive a new version', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, id: 'one', title: 'One', html: SANDBOX_HTML(), answers: 'What is the first question?' });
    const before = f.service.pages.get('one');
    f.service.catalogueFacts.merge('page:one', { tier: 'fold', subjectId: 'atlas_app#946', subjectTitle: 'Sandbox v2', source: 'migration' });
    const after = f.service.pages.get('one');
    assert.equal(after.versionCount, before.versionCount);
    assert.equal(after.updatedAt, before.updatedAt);
    assert.deepEqual(after.versions, before.versions);
    await f.publish({ ...meta, id: 'one', title: 'One again', html: SANDBOX_HTML('<p>new</p>') });
    assert.equal(f.service.pages.get('one').versionCount, 2);
    const entry = (await f.get('/api/catalogue')).entries.find((item: any) => item.key === 'page:one');
    assert.deepEqual([entry.line, entry.tier, entry.subject.id], ['What is the first question?', 'fold', 'atlas_app#946']);
    await f.publish({ ...meta, id: 'one', title: 'One again', html: SANDBOX_HTML('<p>newer</p>'), answers: 'A better question?' });
    assert.equal(f.service.catalogueFacts.get('page:one')!.answers, 'A better question?');
    assert.equal((await (await f.publish({ ...meta, id: 'one', title: 'One again', html: SANDBOX_HTML('<p>newest</p>') })).json() as any).warnings, undefined, 'answers given earlier still count');
  } finally { f.close(); }
});

test('replaces: the old page leaves the lists, keeps its address and its cards; a missing page is a warning', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, id: 'old-page', title: 'Old', html: SANDBOX_HTML() });
    const card = f.service.attention.ask({ sessionId: 'claude:x', parent: randomUUID(), toolUseId: 'toolu_1', attribution: 'confirmed-transcript' } as never, { requestId: randomUUID(), question: 'What do you see? /artifacts/old-page#step-1' } as never);
    assert.equal((await f.get('/api/catalogue')).entries.find((item: any) => item.key === 'page:old-page').tier, 'thought');
    const redo = await (await f.publish({ ...meta, id: 'new-page', title: 'New', html: SANDBOX_HTML('<p>better</p>'), replaces: 'old-page', answers: 'A question?' })).json() as any;
    assert.equal(redo.warnings, undefined);
    const entries = (await f.get('/api/catalogue')).entries as CatalogueEntry[];
    const old = entries.find(item => item.key === 'page:old-page')!;
    assert.deepEqual([old.tier, old.reason, old.replacedBy], ['quiet', 'replaced', 'page:new-page'], 'replaced wins over the open card');
    assert.equal(readNext(entries, 'all', 5, Date.now()).some(row => row.entry.key === old.key), false);
    assert.deepEqual(old.openCards.map(item => item.id), [card.id], 'its card still links it');
    assert.equal(f.service.attention.get(card.id).closed, null, 'its card stays answerable');
    assert.equal((await f.app.request('http://127.0.0.1:47831/api/pages/old-page')).status, 200, 'the page keeps its address');
    const missing = await (await f.publish({ ...meta, id: 'other', title: 'Other', html: SANDBOX_HTML(), replaces: 'no-such-page', answers: 'Q?' })).json() as any;
    assert.deepEqual(missing.warnings, ['replaces: no page has the id no-such-page. It was ignored.']);
    const self = await (await f.publish({ ...meta, id: 'other', title: 'Other', html: SANDBOX_HTML(), replaces: 'other' })).json() as any;
    assert.deepEqual(self.warnings, ['replaces: a page cannot replace itself. It was ignored.']);
    assert.equal((await f.get('/api/catalogue')).entries.find((item: any) => item.key === 'page:other').tier, 'main');
  } finally { f.close(); }
});

test('a cancelled card does not come back onto a replaced page', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, id: 'old-page', title: 'Old', html: SANDBOX_HTML() });
    const card = f.service.attention.ask({ sessionId: 'claude:x', parent: randomUUID(), toolUseId: 'toolu_1', attribution: 'confirmed-transcript' } as never, { requestId: randomUUID(), question: 'See /artifacts/old-page' } as never);
    await f.publish({ ...meta, id: 'new-page', title: 'New', html: SANDBOX_HTML('<p>better</p>'), replaces: 'old-page', answers: 'Q?' });
    f.service.attention.close(card.id, card.revision, card.contentHash, 'source-cancelled');
    const old = (await f.get('/api/catalogue')).entries.find((item: any) => item.key === 'page:old-page');
    assert.deepEqual(old.openCards, []);
    assert.equal(old.tier, 'quiet');
  } finally { f.close(); }
});

test('publish refuses only what it always refused, and an over-long answers says how long', async () => {
  const f = board();
  try {
    const long = await f.publish({ ...meta, title: 'X', html: SANDBOX_HTML(), answers: 'x'.repeat(141) });
    assert.equal(long.status, 400);
    assert.match(((await long.json()) as any).error, /answers: at most 140/);
    assert.equal((await f.publish({ ...meta, title: 'X', html: SANDBOX_HTML(), replaces: 'Not A Slug' })).status, 400);
    assert.equal(new PageStore(f.root).list().length, 0, 'nothing written');
  } finally { f.close(); }
});

test('search reads bodies across both stores, in French and English, and keeps private out', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, id: 'why-it-waits', title: 'Image, Template, Pool', html: SANDBOX_HTML(), ticket: { ref: 'atlas_app#946', title: 'Sandbox v2' } });
    await f.publish({ ...meta, id: 'en-francais', title: 'Une note', html: '<html><body><p>La troisième sandbox attend de la place sur le nœud.</p></body></html>' });
    await f.publish({ ...meta, id: 'scripted', title: 'A figure', html: '<html><body><script>const label = "only said inside a script tag";</script></body></html>' });
    await f.publish({ ...meta, id: 'other-page', title: 'Mail in the Board', html: '<html><body><p>How mail reaches the Board.</p></body></html>' });
    await f.publish({ ...meta, project: 'career', id: 'a-private-page', title: 'A private page', html: "<html><body><p>The third sandbox, and a zephyr word: xylophone.</p></body></html>" });
    f.service.pages.publish({ ...meta, purpose: 'status', id: 'status-page', title: 'Status', html: '<html><body><p>The sandbox rollout is at step three.</p></body></html>' } as never, claude);
    const bundle = join(f.root, 'bundle');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'heading', id: 'h', level: 2, text: 'A native page' }, { type: 'text', id: 't', markdown: 'Native documents hold a pelican in their text.' }, { type: 'text', id: 'g', markdown: 'A locked walrus.', requiresFeedbackFor: 'q1' }] }));
    f.service.artifacts.register({
      schema: 'master-board.artifact/1', id: 'native-doc', title: 'Native doc', kind: 'explanation', summary: 'A summary.', document: 'document.json', creator: null, links: [{ kind: 'ticket', id: 'acme/atlas_app#946', label: 'Sandbox v2' }], conceptIds: [],
      questions: [{ id: 'q1', title: 'A question', prompt: 'What does the flamingo do?', purpose: 'practice', intent: 'understanding', taskId: 't1', revealPolicy: 'review-only' }],
    } as never, bundle);
    const search = async (query: string, scope = '') => (await f.get(`/api/catalogue/search?q=${encodeURIComponent(query)}${scope}`)).results as { key: string; snippet: string; score: number }[];
    const keys = async (query: string, scope = '') => (await search(query, scope)).map(result => result.key);

    assert.equal((await keys('third sandbox'))[0], 'page:why-it-waits');
    assert.equal((await keys('why does the third sandbox wait'))[0], 'page:why-it-waits');
    assert.equal((await keys('troisieme sandbox attend'))[0], 'page:en-francais', 'no diacritics needed');
    assert.ok((await keys('946')).includes('page:why-it-waits'), 'a ticket number');
    assert.ok((await keys('946')).includes('artifact:native-doc'), 'a document through its ticket link');
    assert.ok((await keys('writer')).includes('page:why-it-waits'), 'an agent name');
    assert.equal((await keys('inside a script'))[0], 'page:scripted', 'strings kept in a script');
    assert.deepEqual(await keys('pelican'), ['artifact:native-doc'], 'a document body');
    assert.deepEqual(await keys('flamingo'), ['artifact:native-doc'], 'a question of a document');
    assert.deepEqual(await keys('walrus'), [], 'locked material stays out');
    assert.deepEqual(await keys('xylophone'), [], 'private stays out of the default search');
    assert.deepEqual(await keys('xylophone', '&scope=private'), ['page:a-private-page']);
    assert.ok(!(await keys('sandbox')).includes('page:a-private-page'));
    assert.ok((await keys('rollout')).includes('page:status-page'), 'an old status is found: the client shows it with Hidden on');
    const [hit] = await search('capacity');
    assert.match(hit.snippet, /waits for capacity on the node/);
    assert.deepEqual(await keys('   '), []);
    // A new version updates that one entry.
    assert.ok(!(await keys('ocelot')).length);
    await f.publish({ ...meta, id: 'other-page', title: 'Mail in the Board', html: '<html><body><p>An ocelot crossed the mail.</p></body></html>' });
    assert.deepEqual(await keys('ocelot'), ['page:other-page']);
    assert.ok(!(await keys('reaches')).includes('page:other-page'));
    // His answer on a linked card is searched too.
    const asked = f.service.attention.ask({ sessionId: 'claude:x', parent: randomUUID(), toolUseId: 'toolu_1', attribution: 'confirmed-transcript' } as never, { requestId: randomUUID(), question: 'How does the okapi behave? /artifacts/scripted' } as never);
    assert.deepEqual(await keys('okapi'), ['page:scripted']);
    assert.equal(f.service.attention.get(asked.id).answer, null);
  } finally { f.close(); }
});

test('the facts script imports a file, drops its notes, keeps his choices, and clears what it wrote', () => {
  const root = mkdtempSync(join(tmpdir(), 'catalogue-script-'));
  const env = { ...process.env, MASTER_BOARD_DATA_DIR: root };
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/catalogue-facts.ts', ...args], { encoding: 'utf8', env });
  try {
    const store = new BoardStore(join(root, 'board.sqlite'));
    const facts = new CatalogueFacts(store.db);
    new PageStore(root).publish({ ...meta, id: 'one', title: 'One', html: SANDBOX_HTML() }, claude);
    facts.merge('page:one', { tier: 'fold', source: 'owner' });
    const file = join(root, 'facts.json');
    writeFileSync(file, JSON.stringify([
      { key: 'page:one', answers: 'What is the first question?', tier: 'quiet', why: 'a note for its author' },
      { key: 'page:gone', answers: 'What about a page that left?', replacedBy: null, startHere: false },
    ]));
    const imported = run('import', file);
    assert.equal(imported.status, 0, imported.stderr);
    assert.deepEqual(JSON.parse(imported.stdout), { written: 2, withoutEntry: 1 });
    assert.doesNotMatch(imported.stdout, /first question/, 'counts only');
    const one = facts.get('page:one')!;
    assert.deepEqual([one.answers, one.tier, one.source], ['What is the first question?', 'fold', 'owner']);
    assert.equal('why' in one, false);
    assert.equal(run('clear').status, 2, 'clearing names its source');
    assert.equal(run('import', join(root, 'missing.json')).status, 1);
    writeFileSync(file, JSON.stringify([{ key: 'nonsense', answers: 'x' }]));
    assert.equal(run('import', file).status, 1, 'a bad key is refused');
    assert.deepEqual(JSON.parse(run('clear', '--source', 'migration').stdout), { changed: 2 });
    assert.equal(facts.get('page:gone'), null);
    assert.deepEqual([facts.get('page:one')!.answers, facts.get('page:one')!.tier], [undefined, 'fold']);
    store.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a page that quotes a private name does not surface it in search', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, project: 'career', id: 'a-private-page', title: 'Tangerine harbour plan', html: '<html><body><p>Its own words.</p></body></html>' });
    await f.publish({ ...meta, project: 'master-board', id: 'a-mock-up', title: 'A mock-up of the list', html: '<html><body><p>The rows: Tangerine harbour plan, and a row about a lighthouse.</p></body></html>' });
    const search = async (query: string, scope = '') => (await f.get(`/api/catalogue/search?q=${encodeURIComponent(query)}${scope}`)).results as { key: string; snippet: string }[];
    assert.deepEqual(await search('tangerine'), []);
    const [hit] = await search('lighthouse');
    assert.equal(hit.key, 'page:a-mock-up');
    assert.doesNotMatch(hit.snippet, /Tangerine/);
    assert.deepEqual((await search('tangerine', '&scope=private')).map(result => result.key), ['page:a-private-page']);
    // A zephyr page never leaves private, not even by a choice of his.
    f.service.catalogueFacts.merge('page:a-private-page', { space: 'work', source: 'owner' });
    assert.deepEqual(await search('tangerine'), []);
    // A page he made private by hand gets its name back in the other page's text when he moves it out.
    await f.publish({ ...meta, id: 'a-hidden-page', title: 'Saffron lantern notes', html: '<html><body><p>Its own words.</p></body></html>' });
    await f.publish({ ...meta, project: 'master-board', id: 'a-mock-up', title: 'A mock-up of the list', html: '<html><body><p>The rows: Saffron lantern notes, and a row about a lighthouse.</p></body></html>' });
    f.service.catalogueFacts.merge('page:a-hidden-page', { space: 'private', source: 'owner' });
    assert.deepEqual(await search('saffron'), []);
    f.service.catalogueFacts.merge('page:a-hidden-page', { space: 'work', source: 'owner' });
    assert.ok((await search('saffron')).some(result => result.key === 'page:a-mock-up'));
  } finally { f.close(); }
});

test('refile: his choice moves a page and brings an old page back; never a private page; the /api guard applies', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, id: 'a-page', title: 'A page', html: SANDBOX_HTML(), answers: 'Q?' });
    f.service.pages.publish({ ...meta, purpose: 'status', id: 'a-status', title: 'A status', html: SANDBOX_HTML() } as never, claude);
    await f.publish({ ...meta, project: 'career', id: 'kept-private', title: 'Kept private', html: SANDBOX_HTML() });
    const post = (body: unknown, headers: Record<string, string> = {}) => f.app.request('http://127.0.0.1:47831/api/catalogue/facts', {
      method: 'POST', headers: { origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    const moved = await (await post({ key: 'page:a-page', place: 'harness' })).json() as any;
    assert.deepEqual(moved.entry.topics, ['loop']);
    assert.deepEqual(moved.entry.lenses, ['work']);
    assert.equal(f.service.catalogueFacts.get('page:a-page')!.source, 'owner');
    await f.publish({ ...meta, id: 'a-page', title: 'A page', html: SANDBOX_HTML('<p>v2</p>') });
    f.service.catalogueFacts.merge('page:a-page', { space: 'work', source: 'migration' });
    assert.equal((await f.get('/api/catalogue')).entries.find((item: any) => item.key === 'page:a-page').topics[0], 'loop', 'a publish or a migration never overwrites his choice');
    assert.equal(((await (await post({ key: 'page:a-page', place: 'old' })).json()) as any).entry.tier, 'quiet');
    const back = await (await post({ key: 'page:a-status', place: 'work' })).json() as any;
    assert.deepEqual([back.entry.space, back.entry.tier], ['work', 'main'], 'a status he brings out comes back as a row');
    assert.equal((await post({ key: 'page:kept-private', place: 'work' })).status, 403, 'never on a private page');
    assert.equal(f.service.catalogueFacts.get('page:kept-private')?.space, undefined, 'the refused refile adds no location fact');
    assert.equal((await post({ key: 'page:nothing', place: 'work' })).status, 404);
    assert.equal((await post({ key: 'page:a-page', place: 'private' })).status, 400, 'nobody makes a page private from here');
    assert.equal((await post({ key: 'page:a-page', place: 'work' }, { origin: 'http://evil.example' })).status, 403, 'local origin only');
    assert.equal((await post({ key: 'page:a-page', place: 'work' }, { cookie: 'mb_observer=1' })).status, 403, 'an observer changes nothing');
  } finally { f.close(); }
});

test('a page that moves into career goes private, whatever was filed before (Sol, 2 Nov)', async () => {
  const f = board();
  try {
    await f.publish({ ...meta, id: 'moving-page', title: 'Juniper ledger', html: '<html><body><p>A quince orchard plan.</p></body></html>', ticket: { ref: 'atlas_app#946', title: 'Sandbox v2' }, answers: 'Where does the quince orchard go?' });
    f.service.catalogueFacts.merge('page:moving-page', { space: 'work', subjectId: 'atlas_app#946', source: 'migration' });
    const filed = await (await f.publish({ ...meta, project: 'career', id: 'moving-page', title: 'Juniper ledger', html: '<html><body><p>A quince orchard plan, again.</p></body></html>', ticket: { ref: 'atlas_app#946', title: 'Sandbox v2' } })).json() as any;
    assert.equal(filed.filed.space, 'private');
    const entries = (await f.get('/api/catalogue')).entries as CatalogueEntry[];
    const moved = entries.find(item => item.key === 'page:moving-page')!;
    assert.equal(moved.space, 'private');
    assert.equal(shownEntries(entries).some(row => row.key === moved.key), false, 'not on the screen');
    assert.equal(spaceRows(entries, 'work', true).some(row => row.key === moved.key), false, 'not in its old space');
    assert.equal(homeTiles(entries, Date.now()).some(tile => tile.entry.key === moved.key), false, 'not a tile');
    const sheet = ticketRows(entries, 'atlas_app#946');
    assert.equal([...sheet.thought, ...sheet.main, ...sheet.more].some(row => row.key === moved.key), false, 'not on the ticket sheet');
    assert.equal(JSON.stringify(shelfPageRef(entries, null, '', '')).includes('moving-page'), false, 'not in what the assistant reads');
    const search = async (query: string, scope = '') => ((await f.get(`/api/catalogue/search?q=${encodeURIComponent(query)}${scope}`)).results as { key: string }[]).map(result => result.key);
    assert.deepEqual(await search('quince'), [], 'not in search');
    assert.deepEqual(await search('juniper'), []);
    assert.deepEqual(await search('quince', '&scope=private'), ['page:moving-page']);
  } finally { f.close(); }
});

test('hasVideo comes from the index and the catalogue never reads a body itself', async () => {
  const pages = [summary({ id: 'video-page' }), summary({ id: 'plain' })];
  let htmlReads = 0;
  const sources: CatalogueSources = {
    pages: () => pages, artifacts: () => [], paths: () => [], requests: () => [], tickets: async () => [], names: async () => new Map(), origin: () => 'http://127.0.0.1:1',
    pageHtml: id => { htmlReads += 1; return id === 'video-page' ? '<video src="a.mp4"></video>' : '<p>plain</p>'; },
    documentText: () => ({ fields: [], hasVideo: false, html: null }),
  };
  const catalogue = new Catalogue(sources, new CatalogueFacts(new DatabaseSync(':memory:')));
  const first = await catalogue.read();
  assert.equal(first.entries.find(item => item.id === 'video-page')!.hasVideo, false, 'false until it is built');
  assert.equal(htmlReads, 0, 'the answer never waits for a body');
  await catalogue.warm();
  assert.equal(htmlReads, 2);
  assert.equal((await catalogue.read()).entries.find(item => item.id === 'video-page')!.hasVideo, true);
  await catalogue.warm();
  assert.equal(htmlReads, 2, 'an unchanged page is not read again');
  assert.equal(catalogueKey('page', 'x'), 'page:x');
});

/* ───────────── Latest (Owner, 5 Nov 2026) ───────────── */

test('Latest: every space by last update, newest first; never private, never a lesson or a Learn path; hidden only with Hidden on', () => {
  const entries = [
    entry({ id: 'work-old', at: '2026-11-03T10:00:00.000Z', space: 'work' }),
    entry({ id: 'harness-new', at: '2026-11-05T16:00:00.000Z', space: 'learning' }),
    entry({ id: 'learning-mid', at: '2026-11-04T10:00:00.000Z', space: 'learning' }),
    entry({ id: 'status', at: '2026-11-05T17:00:00.000Z', tier: 'quiet' }),
    entry({ id: 'private', at: '2026-11-05T18:00:00.000Z', space: 'private' }),
    entry({ id: 'lesson', at: '2026-11-05T18:00:00.000Z', isLesson: true }),
    entry({ id: 'path', at: '', store: 'course' }),
  ];
  assert.deepEqual(latestRows(entries, false).map(row => row.id), ['harness-new', 'learning-mid', 'work-old']);
  assert.deepEqual(latestRows(entries, true).map(row => row.id), ['status', 'harness-new', 'learning-mid', 'work-old']);
  assert.deepEqual(shelfRows(entries, 'latest', false).map(row => row.id), ['harness-new', 'learning-mid', 'work-old']);
});

test('fresh: a page or document is New until read, Updated when a newer version came after he read it, else read', () => {
  const entries = build({
    pages: [
      summary({ id: 'never', read: false }),
      summary({ id: 'updated', read: false, seenBefore: true, versionCount: 2 }),
      summary({ id: 'read', read: true, seenBefore: true }),
    ],
    artifacts: [
      doc({ id: 'doc-new', readAt: null }),
      doc({ id: 'doc-updated', readAt: '2026-11-01T09:00:00.000Z', registeredAt: '2026-11-01T10:00:00.000Z' }),
      doc({ id: 'doc-read', readAt: '2026-11-01T11:00:00.000Z', registeredAt: '2026-11-01T10:00:00.000Z' }),
    ],
  });
  const fresh = Object.fromEntries(entries.map(item => [item.id, [item.fresh, item.read]]));
  assert.deepEqual(fresh, {
    never: ['new', false], updated: ['updated', false], read: [null, true],
    'doc-new': ['new', false], 'doc-updated': ['updated', false], 'doc-read': [null, true],
  });
});

/* ───────────── The table (Owner, 5 Nov 2026) ───────────── */

test('the table: All or one group, sorted by any column both ways, ties by last update', () => {
  const entries = [
    entry({ id: 'b', title: 'Beta', at: '2026-11-05T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z', space: 'work', opens: 2, creator: { provider: 'claude', sessionId: 'claude:z' } }),
    entry({ id: 'a', title: 'alpha', at: '2026-11-04T10:00:00.000Z', createdAt: '2026-11-03T10:00:00.000Z', space: 'learning', opens: 0, creator: { provider: 'claude', sessionId: 'claude:y' } }),
    entry({ id: 'c', title: 'Gamma', at: '2026-11-03T10:00:00.000Z', createdAt: '2026-11-02T10:00:00.000Z', space: 'work', opens: 5, creator: null }),
  ];
  const names: Record<string, string> = { 'claude:z': 'Zed', 'claude:y': 'Yan' };
  const nameOf = (item: CatalogueEntry) => (item.creator ? names[item.creator.sessionId] : '');
  const ids = (key: Parameters<typeof sortRows>[1]['key'], dir: 'asc' | 'desc', shelf: Parameters<typeof tableRows>[1] = 'latest') => sortRows(tableRows(entries, shelf, false), { key, dir }, nameOf).map(row => row.id);
  assert.deepEqual(ids('updated', 'desc'), ['b', 'a', 'c']);
  assert.deepEqual(ids('updated', 'asc'), ['c', 'a', 'b']);
  assert.deepEqual(ids('title', 'asc'), ['a', 'b', 'c'], 'case does not change the order');
  assert.deepEqual(ids('created', 'desc'), ['a', 'c', 'b']);
  assert.deepEqual(ids('opens', 'desc'), ['c', 'b', 'a']);
  assert.deepEqual(ids('from', 'asc'), ['c', 'a', 'b'], 'no agent sorts first');
  assert.deepEqual(ids('group', 'asc'), ['a', 'b', 'c'], 'harness before work; ties by last update');
  assert.deepEqual(ids('updated', 'desc', 'work'), ['b', 'c']);
});

test('opens: each opening counts once more, with its time', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { CatalogueOpens } = await import('../server/catalogue-opens');
  let at = 0;
  const opens = new CatalogueOpens(new DatabaseSync(':memory:'), () => `2026-11-05T1${at++}:00:00.000Z`);
  opens.open('page:a'); opens.open('page:a'); opens.open('artifact:b');
  assert.deepEqual(Object.fromEntries(opens.all()), { 'page:a': { count: 2, lastAt: '2026-11-05T11:00:00.000Z' }, 'artifact:b': { count: 1, lastAt: '2026-11-05T12:00:00.000Z' } });
  const entries = build({ pages: [summary({ id: 'a' })], opens: opens.all() });
  assert.equal(entries[0].opens, 2);
  assert.equal(entries[0].lastOpenedAt, '2026-11-05T11:00:00.000Z');
});

test('Today can read catalogue metadata without warming its search index', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    let bodyReads = 0;
    const catalogue = new Catalogue({
      pages: () => [summary({ id: 'synthetic-today-page' })], artifacts: () => [], paths: () => [], requests: () => [],
      tickets: async () => [], names: async () => new Map(), origin: () => 'http://127.0.0.1:1',
      pageHtml: () => { bodyReads++; return '<p>Synthetic text.</p>'; },
      documentText: () => ({ fields: [], hasVideo: false, html: null }),
    }, new CatalogueFacts(db));
    const before = db.prepare('SELECT total_changes() n').get()!.n;
    assert.equal((await catalogue.read(undefined, { warm: false })).entries.length, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bodyReads, 0);
    assert.equal(db.prepare('SELECT total_changes() n').get()!.n, before);
  } finally { db.close(); }
});
