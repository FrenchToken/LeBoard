import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { personalAgentPrompt } from '../server/personal-agent-native';
import { DEFAULT_INSTRUCTIONS } from '../scripts/default-instructions.mjs';
import { firstSentence, profileAgentText, profilePrinciples, PROFILE_DOCUMENT_ID } from '../shared/profile';
import { emptyPrivateWords, setPrivateWords, setPrivateWordsReader } from '../shared/private-text';
import type { NativeDocument } from '../shared/native-documents';

// #460: synthetic principles only. The owner's real profile text never enters git.
const synthetic = (): NativeDocument => ({
  schema: 'master-board.document/1', lang: 'en', lead: 'A synthetic profile for tests.',
  blocks: [
    { type: 'heading', id: 'tide', level: 2, text: 'Rule of the **tide**' },
    { type: 'text', id: 'tide-rule', markdown: 'Sail with the tide, not against it. Then rest.\n\n| a | b |\n|---|---|\n| 1 | 2 |' },
    { type: 'heading', id: 'tide-agents', level: 3, text: 'What agents do' },
    { type: 'text', id: 'tide-agents-rules', markdown: '- A level-3 section is not a principle.' },
    { type: 'heading', id: 'lantern', level: 2, text: 'Rule of the lantern' },
    { type: 'text', id: 'lantern-quote', markdown: '> A quote is not a summary.\n\n- Keep [one lantern](https://example.org/lantern) lit at night' },
    { type: 'heading', id: 'empty', level: 2, text: 'Rule without words' },
  ],
});

test('a principle is a level-2 section: its heading and the first sentence of its first text block, clipped to 120 characters', () => {
  assert.deepEqual(profilePrinciples(synthetic()), [
    { id: 'tide', title: 'Rule of the tide', summary: 'Sail with the tide, not against it.' },
    { id: 'lantern', title: 'Rule of the lantern', summary: 'Keep one lantern lit at night' },
    { id: 'empty', title: 'Rule without words', summary: null },
  ]);
  assert.equal(firstSentence('```\nNot this.\n```\n\nThis one! And not that.'), 'This one!');
  assert.equal(firstSentence('| only | a table |'), null);
  const long = firstSentence(`${'word '.repeat(80)}end.`)!;
  assert.ok(long.length <= 120 && long.endsWith(' …'), long);
  const [title] = profilePrinciples({ schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'heading', id: 'long', level: 2, text: 'title '.repeat(40) }] });
  assert.ok(title.title.length <= 120 && title.title.endsWith(' …'), title.title);
  assert.equal(profileAgentText(null), null);
});

const agent = { provider: 'claude' as const, sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' };
const coach = { provider: 'claude' as const, sessionId: 'cccccccc-3333-4333-8333-333333333333' };

test('/api/profile: authors, caps, observer masking, MCP instructions and the wake carry only his and the Coach\'s principles', { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-profile-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  service.personalAgents.historicalRoleOf = (id: string) => (id === coach.sessionId ? 'coach' : null);
  const server = serve({ fetch: createApi(service).fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  service.runtime.port = address.port;
  await writeFile(service.inputCredential.file, JSON.stringify({ url: base, token: randomBytes(32).toString('hex') }));
  const initialize = async () => {
    const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', service.inputCredential.file], { stdio: ['pipe', 'pipe', 'pipe'] });
    try {
      const line = once(createInterface({ input: helper.stdout }), 'line');
      helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
      return JSON.parse(String((await line)[0])).result;
    } finally { helper.kill(); }
  };
  const wake = (principles: string | null) => personalAgentPrompt({ role: 'coach', directory: home, nativeId: 'n', resume: false, events: [], principles } as never);
  const get = async (query = '', headers: Record<string, string> = {}) => (await fetch(`${base}/api/profile${query}`, { headers })).json();
  const hidden = 'zorblatvex';
  try {
    // Missing document: Learn says « Profil absent », agents get the generic default instructions and no principles line.
    assert.deepEqual(await get(), { profile: null, agentText: null });
    assert.equal((await initialize()).instructions, DEFAULT_INSTRUCTIONS);
    assert.equal(service.principlesForWake('conv-a'), null);
    assert.doesNotMatch(wake(null), /STANDING PRINCIPLES/);

    // Written by another agent: shown as its proposal, sent to no agent.
    const document = synthetic();
    document.blocks.push({ type: 'text', id: 'empty-text', markdown: `A ${hidden} sentence stays home.` });
    const first = service.nativeDocuments.handle({ action: 'publish', id: PROFILE_DOCUMENT_ID, title: 'Synthetic profile', project: 'none', document }, agent) as { revision: string };
    let read = await get();
    assert.deepEqual(read.profile.principles.map((p: any) => [p.title, p.author, p.proposedBy?.sessionId ?? null]),
      [['Rule of the tide', 'agent', `claude:${agent.sessionId}`], ['Rule of the lantern', 'agent', `claude:${agent.sessionId}`], ['Rule without words', 'agent', `claude:${agent.sessionId}`]]);
    assert.equal(read.agentText, null);
    assert.equal('instructions' in await initialize(), false);
    assert.equal(service.principlesForWake('conv-a'), null);

    // He edits one section on the Board; the Coach rewrites another: only those two reach agents.
    service.nativeDocuments.ownerSection(PROFILE_DOCUMENT_ID, 'tide', { markdown: 'Sail with the tide, not against it. Then rest.', expectedRevision: first.revision });
    const afterOwner = service.nativeDocuments.get(PROFILE_DOCUMENT_ID).revision;
    service.nativeDocuments.handle({ action: 'section', id: PROFILE_DOCUMENT_ID, sectionId: 'empty', expectedRevision: afterOwner,
      blocks: [{ type: 'heading', id: 'empty', level: 2, text: `Rule of the ${hidden}` }, { type: 'text', id: 'empty-text', markdown: `Check the ${hidden} first.` }] }, coach);
    // A section whose id alone names the private word (its title does not).
    const withSlug = service.nativeDocuments.get(PROFILE_DOCUMENT_ID);
    service.nativeDocuments.handle({ action: 'publish', id: PROFILE_DOCUMENT_ID, title: 'Synthetic profile', project: 'none', expectedRevision: withSlug.revision,
      document: { ...withSlug.document, blocks: [...withSlug.document.blocks, { type: 'heading', id: `${hidden}-plan`, level: 2, text: 'Rule of the plan' }, { type: 'text', id: 'plan-text', markdown: 'Plan the day.' }] } }, coach);
    read = await get();
    assert.deepEqual(read.profile.principles.map((p: any) => [p.author, p.proposedBy]), [['owner', null], ['agent', { provider: 'claude', sessionId: `claude:${agent.sessionId}` }], ['coach', null], ['coach', null]]);
    assert.match(read.agentText, /\n1\. Rule of the tide — Sail with the tide, not against it\.\n2\. Rule of the zorblatvex — Check the zorblatvex first\.\n3\. Rule of the plan — Plan the day\.$/);
    assert.doesNotMatch(read.agentText, /lantern/);
    assert.equal((await initialize()).instructions, read.agentText);

    // The wake: only when the document changed since this conversation last got them; a failed turn sends them again.
    const sent = service.principlesForWake('conv-a')!;
    assert.equal(sent.text, read.agentText);
    assert.match(wake(sent.text), /STANDING PRINCIPLES \(from the user, on the Board; they take effect this turn\):\nThe user's standing principles/);
    assert.equal(service.principlesForWake('conv-a'), null, 'same revision: not sent again');
    assert.ok(service.principlesForWake('conv-b'), 'another conversation gets them');
    service.forgetProfileWake('conv-a', sent.revision);
    assert.ok(service.principlesForWake('conv-a'), 'after a failed turn: sent again');

    // An observer (either form): the private title and sentence never appear, and no agent text.
    const rules = { words: [hidden], phrases: [], allow: [] };
    setPrivateWordsReader(() => rules);
    for (const [query, headers] of [['?observer=1', {}], ['', { cookie: 'mb_observer=1' }]] as const) {
      const raw = await (await fetch(`${base}/api/profile${query}`, { headers })).text();
      assert.doesNotMatch(raw, new RegExp(hidden), `observer ${query || 'cookie'}`);
      const masked = JSON.parse(raw);
      assert.equal(masked.agentText, null);
      assert.deepEqual(masked.profile.principles[2], { id: 'private-3', title: 'Private', summary: null, author: 'coach', validatedBy: null, proposedBy: null });
      assert.deepEqual(masked.profile.principles[3], { id: 'private-4', title: 'Private', summary: null, author: 'coach', validatedBy: null, proposedBy: null }, 'an id alone that names it is masked');
      assert.equal(masked.profile.principles[0].title, 'Rule of the tide');
    }
    assert.match((await get()).agentText, new RegExp(hidden), 'his own read keeps his words');

    // At most 12 principles; `more` counts the rest.
    const many = { schema: 'master-board.document/1', lang: 'en', blocks: Array.from({ length: 14 }, (_, i) => ({ type: 'heading', id: `p${i}`, level: 2, text: `Rule ${i + 1}` })) };
    service.nativeDocuments.handle({ action: 'publish', id: PROFILE_DOCUMENT_ID, title: 'Synthetic profile', project: 'none', document: many, expectedRevision: service.nativeDocuments.get(PROFILE_DOCUMENT_ID).revision }, coach);
    read = await get();
    assert.equal(read.profile.principles.length, 12); assert.equal(read.profile.more, 2);
    assert.equal(read.agentText.split('\n').length, 13);
  } finally {
    const none = emptyPrivateWords();
    setPrivateWordsReader(() => none); setPrivateWords(none);
    server.close(); store.close(); await rm(home, { recursive: true, force: true });
  }
});

test('allowed authors are him and the main-agent roles Coach and Tutor, by the Board\'s role binding: any session of those roles', { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-profile-roles-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  // A Tutor conversation the Board binds to the Tutor role (an older one, retired: still the role's session). No stub.
  const tutor = { provider: 'claude' as const, sessionId: 'dddddddd-4444-4444-8444-444444444444' };
  store.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,?,NULL,NULL)').run(tutor.sessionId, 'tutor', new Date().toISOString(), new Date().toISOString());
  assert.equal(service.personalAgents.historicalRoleOf(tutor.sessionId), 'tutor');
  try {
    const first = service.nativeDocuments.handle({ action: 'publish', id: PROFILE_DOCUMENT_ID, title: 'Synthetic profile', project: 'none', document: synthetic() }, agent) as { revision: string };
    // The Tutor writes one section; an ordinary agent session wrote the others.
    service.nativeDocuments.handle({ action: 'section', id: PROFILE_DOCUMENT_ID, sectionId: 'lantern', expectedRevision: first.revision,
      blocks: [{ type: 'heading', id: 'lantern', level: 2, text: 'Rule of the lantern' }, { type: 'text', id: 'lantern-quote', markdown: 'Keep one lantern lit.' }] }, tutor);
    const profile = service.profile()!;
    assert.deepEqual(profile.principles.map(p => [p.id, p.author, p.proposedBy?.sessionId ?? null]),
      [['tide', 'agent', `claude:${agent.sessionId}`], ['lantern', 'tutor', null], ['empty', 'agent', `claude:${agent.sessionId}`]]);
    const text = profileAgentText(profile)!;
    assert.match(text, /\n1\. Rule of the lantern — Keep one lantern lit\.$/, 'the Tutor\'s section goes to agents');
    assert.doesNotMatch(text, /tide|without words/, 'an ordinary agent\'s sections show « proposé par » and go to no agent');
  } finally { store.close(); await rm(home, { recursive: true, force: true }); }
});

for (const aliased of [false, true]) test(`#566: sections by the owner, Coach, Tutor, Skills editor and Board manager reach agents; another agent's waits for the user's Keep; an observer cannot keep${aliased ? ' (profile kept under an alias id)' : ''}`, { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-profile-keep-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const docId = aliased ? 'old-profile' : PROFILE_DOCUMENT_ID;
  if (aliased) { const support = join(home, 'Library/Application Support/Master Board'); await mkdir(support, { recursive: true }); await writeFile(join(support, 'profile-aliases.json'), JSON.stringify([docId])); }
  const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
  const who = { coach: id(1), tutor: id(2), editor: id(3), manager: id(4), other: id(5) };
  const now = new Date().toISOString();
  for (const role of ['coach', 'tutor', 'editor'] as const) store.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,?,NULL,NULL)').run(who[role], role, now, now);
  // The Board manager is a registered main agent, found by its label.
  store.db.prepare('INSERT INTO main_agents(id,session_id,label,provider,position) VALUES(?,?,?,?,0)').run('m1', `claude:${who.manager}`, 'Board manager', 'claude');
  const session = (key: keyof typeof who) => ({ provider: 'claude' as const, sessionId: who[key] });
  const doc = (titles: string[]): NativeDocument => ({ schema: 'master-board.document/1', lang: 'en',
    blocks: titles.flatMap(t => [{ type: 'heading' as const, id: t, level: 2 as const, text: `Rule ${t}` }, { type: 'text' as const, id: `${t}-t`, markdown: `Say ${t}.` }]) });
  const names = ['owner', 'coach', 'tutor', 'editor', 'manager', 'other'];
  try {
    const first = service.nativeDocuments.handle({ action: 'publish', id: docId, title: 'Synthetic profile', project: 'none', document: doc(names) }, session('other')) as { revision: string };
    let revision = service.nativeDocuments.get(docId).revision; void first;
    const rewrite = (name: string, source: ReturnType<typeof session>) => {
      service.nativeDocuments.handle({ action: 'section', id: docId, sectionId: name, expectedRevision: service.nativeDocuments.get(docId).revision,
        blocks: [{ type: 'heading', id: name, level: 2, text: `Rule ${name}` }, { type: 'text', id: `${name}-t`, markdown: `Say ${name} again.` }] }, source);
      revision = service.nativeDocuments.get(docId).revision;
    };
    for (const name of ['coach', 'tutor', 'editor', 'manager']) rewrite(name, session(name as keyof typeof who));
    service.nativeDocuments.ownerSection(docId, 'owner', { markdown: 'Say owner again.', expectedRevision: revision });
    const authors = () => Object.fromEntries(service.profile()!.principles.map(p => [p.id, p.author]));
    assert.deepEqual(authors(), { owner: 'owner', coach: 'coach', tutor: 'tutor', editor: 'editor', manager: 'manager', other: 'agent' });
    const reached = () => (profileAgentText(service.profile()) ?? '').split('\n').slice(1).map(line => line.replace(/^\d+\. Rule (\w+).*/, '$1'));
    assert.deepEqual(reached(), ['owner', 'coach', 'tutor', 'editor', 'manager']);

    // Keep: the text does not change, the section reaches agents; a second click takes it back; an agent's later edit clears it.
    const before = service.nativeDocuments.get(docId).revision;
    service.keepPrinciple('other', true);
    assert.equal(service.nativeDocuments.get(docId).revision, before, 'text unchanged');
    assert.deepEqual(reached(), ['owner', 'coach', 'tutor', 'editor', 'manager', 'other']);
    assert.deepEqual(service.profile()!.principles.find(p => p.id === 'other'), { id: 'other', title: 'Rule other', summary: 'Say other.', author: 'agent', validatedBy: 'owner', proposedBy: { provider: 'claude', sessionId: `claude:${who.other}` } });
    service.keepPrinciple('other', false);
    assert.equal(reached().includes('other'), false);
    service.keepPrinciple('other', true);
    rewrite('other', session('other'));
    assert.equal(reached().includes('other'), false, 'a later edit by the agent is not what he kept');

    // The route: the owner keeps; an observer (either form) is refused with no effect.
    const api = createApi(service), post = (query: string, headers: Record<string, string>) => api.request(`/api/profile/keep${query}`, { method: 'POST', body: JSON.stringify({ sectionId: 'other', keep: true }),
      headers: { host: '127.0.0.1', origin: `http://127.0.0.1:${service.runtime.port}`, 'x-master-board-action': 'local', 'content-type': 'application/json', ...headers } });
    for (const [query, headers] of [['?observer=1', {}], ['', { cookie: 'mb_observer=1' }]] as const) {
      const refused = await post(query, headers);
      assert.equal(refused.status, 403); assert.equal(((await refused.json()) as { code: string }).code, 'OBSERVER_READ_ONLY');
    }
    assert.equal(reached().includes('other'), false);
    const kept = await post('', {}); assert.equal(kept.status, 200, await kept.clone().text());
    assert.equal(reached().includes('other'), true);
  } finally { store.close(); await rm(home, { recursive: true, force: true }); }
});

test('the neutral id is user-profile, and a profile kept under an alias id still works (migration on a temp folder)', { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-profile-alias-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const alias = 'old-profile';
  assert.equal(PROFILE_DOCUMENT_ID, 'user-profile');
  try {
    assert.equal(service.profile(), null, 'a new Board has no profile');
    const owner = { provider: 'claude' as const, sessionId: 'eeeeeeee-5555-4555-8555-555555555555' };
    const first = service.nativeDocuments.handle({ action: 'publish', id: alias, title: 'Synthetic profile', project: 'none', document: synthetic() }, owner) as { revision: string };
    service.nativeDocuments.ownerSection(alias, 'tide', { markdown: 'Sail with the tide.', expectedRevision: first.revision });
    // The code names no alias: without the local file the document is not a profile.
    assert.equal(service.profile(), null, 'no alias file, no profile');
    // The install migration writes the alias file from the owner data file (scripts/service-install.mjs, tested in local-seed-install.test.ts).
    const support = join(home, 'Library/Application Support/Master Board');
    await mkdir(support, { recursive: true });
    await writeFile(join(support, 'profile-aliases.json'), JSON.stringify([alias, 'Not An Id!', 42]));
    const old = service.profile()!;
    assert.equal(old.id, alias);
    assert.equal(old.path, `/bibliotheque/${alias}`, 'the existing document keeps its own address, so old links open');
    assert.equal(old.principles.find(p => p.id === 'tide')?.author, 'owner');
    const text = profileAgentText(old)!;
    assert.match(text, /^[Tt]he user's standing principles, read now from the Board document « Synthetic profile » \(\/bibliotheque\/old-profile\)\./);
    assert.match(text, /id old-profile\)/);
    assert.doesNotMatch(text, /Owner/);
    // A document under the neutral id wins from then on.
    service.nativeDocuments.handle({ action: 'publish', id: PROFILE_DOCUMENT_ID, title: 'Neutral profile', project: 'none', document: synthetic() }, owner);
    const next = service.profile()!;
    assert.equal(next.id, PROFILE_DOCUMENT_ID);
    assert.equal(next.path, '/bibliotheque/user-profile');
  } finally { store.close(); await rm(home, { recursive: true, force: true }); }
});
