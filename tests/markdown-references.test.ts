import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Ticket } from '../shared/contracts';
import type { CatalogueEntry } from '../shared/catalogue';
import type { WorkAgent, WorkTicket } from '../shared/work';
import { I18nProvider } from '../src/i18n';
import { Markdown } from '../src/components/Markdown';
import { ReferenceRepository, resolveTicket, setReferencePages, setReferenceTickets, shortTitle } from '../src/lib/references';
import { agentGroups, assignmentState } from '../src/lib/workItemAgents';

/* #358: tickets and Board pages named in Markdown show their titles, from data the client already holds; the Agents
 * row lists who works on the ticket now. Generic data only. */

const ticket = (number: number, title: string, repository = 'example/sample', state: Ticket['issueState'] = 'open'): Ticket => ({
  id: `github:${repository}#${number}`, externalId: `I_${number}`, number, title, body: '', status: 'In progress', source: 'github', url: `https://github.com/${repository}/issues/${number}`,
  repository, labels: [], assignees: [], updatedAt: null, threadIds: [], issueState: state,
});
setReferenceTickets([
  ticket(350, 'Sample child ticket: keep each sample question inside its page'),
  ticket(12, 'First sample ticket'),
  ticket(12, 'Same number elsewhere', 'example/other'),
  ticket(7, 'A closed sample', 'example/sample', 'closed'),
]);
setReferencePages([
  { url: '/artifacts/sample-rules', title: 'Sample rules page', store: 'page', private: false, space: 'work' },
  { url: '/bibliotheque/sample-doc', title: 'Sample document', store: 'artifact', private: false, space: 'learning' },
  { url: '/artifacts/private-sample', title: 'Private sample page', store: 'page', private: true, space: 'private' },
] as unknown as CatalogueEntry[]);

const html = (text: string, repository: string | null = null) => renderToStaticMarkup(createElement(I18nProvider, null,
  createElement(ReferenceRepository.Provider, { value: repository }, createElement(Markdown, { text }))));

test('a known ticket number reads as #n and its title, linked to its item page; an unknown one stays text', () => {
  const out = html('Parent of #350 (practice). Not #99999.');
  assert.match(out, /<a class="md-ref" href="\/work\/item\/github%3Aexample%2Fsample%23350" title="Sample child ticket: keep each sample question inside its page" data-ref="ticket"><span class="md-ref__n">#350<\/span><span class="md-ref__t">Sample child ticket: keep each sample question inside its…<\/span><\/a>/);
  assert.match(out, /Not #99999\./);
  assert.equal((out.match(/md-ref"/g) ?? []).length, 1);
});

test('owner/repo#n, an issue address and the page\'s own repository pick the right ticket; an ambiguous number stays text', () => {
  assert.match(html('See example/other#12.'), /<span class="md-ref__t">Same number elsewhere<\/span>/);
  assert.match(html('See https://github.com/example/sample/issues/350 now.'), /<span class="md-ref__n">#350<\/span>/);
  assert.doesNotMatch(html('Two repositories have #12.'), /md-ref/);
  assert.match(html('Here #12 is ours.', 'example/sample'), /<span class="md-ref__t">First sample ticket<\/span>/);
  assert.match(html('Closed: #7.'), /class="md-ref is-closed"/);
  // Not a reference: a heading, a word with a number, an entity, a link label.
  assert.doesNotMatch(html('C#350 and &#350; and page#350'), /md-ref/);
  assert.doesNotMatch(html('[#350](https://example.org/x)'), /md-ref/);
  assert.equal(resolveTicket(350, 'example/other'), null);
});

test('a Board page path reads as the page title, in a code span or in the text; private or unknown pages stay as written', () => {
  assert.match(html('Source (`/artifacts/sample-rules`).'), /<a class="md-ref" href="\/artifacts\/sample-rules" title="Sample rules page" data-ref="page"><span class="md-ref__t md-ref__t--solo">Sample rules page<\/span><\/a>/);
  assert.match(html('Read /bibliotheque/sample-doc first.'), /data-ref="page"><span class="md-ref__t md-ref__t--solo">Sample document<\/span>/);
  assert.match(html('`/artifacts/private-sample`'), /<code class="md-code">\/artifacts\/private-sample<\/code>/);
  assert.match(html('`/artifacts/unknown-page`'), /<code class="md-code">\/artifacts\/unknown-page<\/code>/);
});

test('backslash escapes and the common entities read as their character, as on GitHub', () => {
  assert.match(html('a \\*star\\* and d\\_model and \\<parent>'), /a \*star\* and d_model and &lt;parent&gt;/);
  assert.match(html('5 &lt; 6 &amp; 7 &gt; 2'), /5 &lt; 6 &amp; 7 &gt; 2/);
  assert.match(html('Escaped \\$x\\$ stays.'), /Escaped \$x\$ stays\./);
});

test('a long title is cut at a word with an ellipsis', () => {
  assert.equal(shortTitle('Short title'), 'Short title');
  assert.equal(shortTitle('Work item page: edit the text in place (no raw Markdown), ticket links show their title'), 'Work item page: edit the text in place (no raw Markdown)…');
});

const agent = (sessionId: string, over: Partial<WorkAgent> & { lifecycle?: 'active' | 'ended'; endedAt?: string | null } = {}): WorkAgent => ({
  assignmentId: `a-${sessionId}`, sessionId, name: sessionId, provider: 'claude', role: over.role ?? 'implementer', status: over.status ?? 'idle', since: null, reason: null, waitingOn: null,
  signals: [], retiredDeclaration: null, openRequestIds: [], lastObservationAt: null, lastPresenceAt: null, runtimeObservation: null, navigation: { kind: 'session' } as never,
  assignment: { id: `a-${sessionId}`, ticketId: 't', sessionId, role: over.role ?? 'implementer', revision: 1, lifecycle: over.lifecycle ?? 'active', ticket: {} as never, source: {} as never,
    createdAt: '', updatedAt: '', endedAt: over.endedAt ?? null, endReason: null, nextAssignmentId: null, declaration: null },
  coordinator: null, movedTo: null, parent: over.parent ?? null, root: { sessionId, name: sessionId, provider: 'claude' }, returned: over.returned,
});

test('the Agents row: only active assignments, the ended ones folded; an idle session holding the ticket is "assigned"', () => {
  const work = {
    ticket: {} as never, requests: [], related: [], artifacts: [], courses: [],
    agents: [agent('coordinator', { role: 'coordinator', status: 'working' }), agent('tutor', { status: 'idle' }), agent('helper', { status: 'unknown' })],
    endedAgents: [agent('old', { lifecycle: 'ended', endedAt: '2026-11-16T10:00:00Z' }), agent('newer', { lifecycle: 'ended', endedAt: '2026-11-17T10:00:00Z' }), agent('tutor', { lifecycle: 'ended', endedAt: '2026-11-15T10:00:00Z' })],
  } as WorkTicket;
  const { active, ended } = agentGroups(work);
  assert.deepEqual(active.map(a => a.sessionId), ['tutor', 'helper', 'coordinator']);
  assert.deepEqual(ended.map(a => a.sessionId), ['newer', 'old'], 'newest first; a session at work now is not listed again');
  assert.deepEqual(active.map(assignmentState), ['assigned', 'assigned', 'working']);
  assert.equal(assignmentState(ended[0]), 'ended');
});
