import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { toolTitle } from '../server/native-chat-drivers';
import { NativeAttachments, commandDescription, listCommands, matchFiles, resolveChatFile, splitFilePath } from '../server/native-composer';
import { highlight, isFilePath } from '../src/lib/highlight';
import { NativeChat, NativeChatError } from '../server/native-chat';
import { BoardStore } from '../server/store';
import { composerTrigger, sentTexts } from '../src/lib/nativeChat';

test('a tool call reads as one line that says what it does', () => {
  assert.equal(toolTitle('Bash', { command: 'npm test\nnpm run build', description: 'Run the tests' }), 'Bash: Run the tests');
  assert.equal(toolTitle('Bash', { command: 'npm test\nnpm run build' }), 'Bash: npm test');
  assert.equal(toolTitle('Read', { file_path: 'src/app.ts' }), 'Read: src/app.ts');
  assert.equal(toolTitle('TodoWrite', { todos: [] }), 'TodoWrite');
  assert.equal(toolTitle('Bash', { command: 'x'.repeat(400) }).length, 200);
});

test('@ and / open only where they mean something', () => {
  assert.deepEqual(composerTrigger('look at @ben', 12), { kind: 'file', query: 'ben', start: 8 });
  assert.equal(composerTrigger('mail me at a@b', 14), null, 'an address is not a file');
  assert.deepEqual(composerTrigger('/syn', 4), { kind: 'command', query: 'syn', start: 0 });
  assert.equal(composerTrigger('see /syn', 8), null, 'a command starts the message');
  assert.equal(composerTrigger('/syn rest', 9), null, 'a command with words after it is written');
  assert.deepEqual(composerTrigger('look at @ben and more', 12), { kind: 'file', query: 'ben', start: 8 }, 'read from the caret');
});

test('up-arrow walks your own words, not the engine wrappers', () => {
  const messages = [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' }, { role: 'user', text: '<command-name>x</command-name>' }, { role: 'user', text: 'second' }];
  assert.deepEqual(sentTexts(messages, null), ['first', 'second']);
  assert.deepEqual(sentTexts(messages, 'running'), ['first', 'second', 'running']);
  assert.deepEqual(sentTexts(messages, 'second'), ['first', 'second'], 'a turn already in the history is not listed twice');
});

test('the file menu ranks the file name first', () => {
  const files = ['docs/ledger-notes.md', 'src/widgets/ledger.ts', 'src/ledger/index.ts', 'src/total.ts', 'ledger.ts'];
  const ranked = matchFiles(files, 'ledger');
  assert.equal(ranked[0], 'ledger.ts');
  assert.ok(ranked.indexOf('src/widgets/ledger.ts') < ranked.indexOf('src/ledger/index.ts'), 'its own name beats a folder of that name');
  assert.ok(!ranked.includes('src/total.ts'));
  assert.ok(matchFiles(files, 'swl').includes('src/widgets/ledger.ts'), 'letters in order match across the path');
  assert.deepEqual(matchFiles(files, 'nothing-like-this'), []);
  assert.equal(matchFiles(files, '')[0], 'ledger.ts', 'with no query: the shallowest first');
});

test('commands come from the project first, with their own description', async () => {
  assert.equal(commandDescription('---\nname: x\ndescription: "Review the diff"\n---\nBody'), 'Review the diff');
  assert.equal(commandDescription('\n\nThe first line.\nThe second.'), 'The first line.');
  const root = mkdtempSync(join(tmpdir(), 'mb-commands-'));
  try {
    const home = join(root, 'home'), project = join(root, 'project');
    mkdirSync(join(home, '.claude/commands'), { recursive: true });
    mkdirSync(join(project, '.claude/commands/git'), { recursive: true });
    mkdirSync(join(home, '.claude/skills/video'), { recursive: true });
    writeFileSync(join(home, '.claude/commands/review.md'), 'From home\n');
    writeFileSync(join(project, '.claude/commands/review.md'), 'From the project\n');
    writeFileSync(join(project, '.claude/commands/git/ship.md'), 'Ship it\n');
    writeFileSync(join(home, '.claude/skills/video/SKILL.md'), '---\ndescription: Make a video\n---\n');
    const commands = await listCommands(home, project);
    assert.equal(commands.find(command => command.name === 'review')?.description, 'From the project');
    assert.equal(commands.find(command => command.name === 'git:ship')?.description, 'Ship it');
    assert.equal(commands.find(command => command.name === 'video')?.description, 'Make a video');
    assert.equal(commands.filter(command => command.name === 'review').length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an image is stored only if its bytes are what it claims, and is found again by its ID', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mb-images-'));
  try {
    const store = new NativeAttachments(join(root, 'images'));
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    assert.deepEqual(await store.save('text/html', png), { refused: 'NATIVE_ATTACHMENT_TYPE' });
    assert.deepEqual(await store.save('image/png', Buffer.from('<script>').toString('base64')), { refused: 'NATIVE_ATTACHMENT_INVALID' });
    assert.deepEqual(await store.save('image/jpeg', png), { refused: 'NATIVE_ATTACHMENT_INVALID' });
    const saved = await store.save('image/png', png);
    assert.ok('id' in saved);
    const files = await store.resolve([saved.id]);
    assert.equal(files?.[0].mediaType, 'image/png');
    assert.equal(readFileSync(files![0].path).toString('base64'), png);
    assert.equal(await store.resolve([randomUUID()]), null, 'a message never goes without its image');
    assert.equal(await store.resolve(['../../etc/passwd']), null, 'an ID is never a path');
    await store.remove(files!);
    assert.equal(await store.resolve([saved.id]), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** A real NativeChat on a temporary store, with a fake engine a test ends by hand. */
function queueFixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-queue-'));
  const store = new BoardStore(join(root, 'board.sqlite'));
  const nativeId = randomUUID(), id = `claude:${nativeId}`, path = join(root, `${nativeId}.jsonl`);
  writeFileSync(path, '{"type":"user"}\n');
  const runs: { text: string; requestId: string; end: (status?: 'completed' | 'interrupted') => void; fail: (error: Error) => void; signal: AbortSignal }[] = [];
  const waiters: (() => void)[] = [];
  let owner: 'none' | 'desktop' = 'none';
  const session = { id, nativeId, provider: 'claude', directory: root, session: null };
  const chat = new NativeChat(store.db, { home: root, dataDir: root, demo: false, port: 0, config: {} } as never, { desktop: async () => null } as never, {
    reference: async () => ({ session, path }) as never,
    settings: async () => ({ sandbox: 'read-only', claudePermission: 'default' }),
    owner: async (_provider: string, _id: string, pids: Set<number>) => (owner === 'desktop' ? { owner, reason: 'NATIVE_OWNED_ELSEWHERE', pids: [] } : { owner: pids.size ? 'board' as const : 'none' as const, reason: null, pids: [...pids] }),
    openTerminal: async () => ({ outcome: 'opened', code: 'x' }),
    retained: () => undefined,
    blocked: () => false,
  } as never, input => new Promise((resolve, reject) => {
    runs.push({ text: input.text, requestId: input.requestId, end: (status = 'completed') => { writeFileSync(path, `{"type":"assistant","n":${runs.length}}\n`, { flag: 'a' }); resolve({ status }); }, fail: reject, signal: input.signal });
    waiters.splice(0).forEach(wake => wake());
  }));
  const nextRun = async (count: number) => { while (runs.length < count) await new Promise<void>(wake => waiters.push(wake)); return runs[count - 1]; };
  const send = async (text: string) => { await chat.activate(id, randomUUID()); const state = await chat.snapshot(id); return chat.send(id, { requestId: randomUUID(), text, expectedHistoryRevision: state.historyRevision }); };
  const settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise(done => setTimeout(done, 5)); };
  return { chat, id, runs, nextRun, send, settle, setOwner: (next: 'none' | 'desktop') => { owner = next; }, close: async () => { await chat.shutdown(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('a queued message starts after a reply that completed, in order, under its own request', async () => {
  const f = queueFixture();
  try {
    await f.send('first');
    const first = await f.nextRun(1);
    const a = randomUUID(), b = randomUUID();
    await f.chat.enqueue(f.id, { requestId: a, text: 'second' });
    await f.chat.enqueue(f.id, { requestId: a, text: 'second' });
    await f.chat.enqueue(f.id, { requestId: b, text: 'third' });
    assert.deepEqual((await f.chat.snapshot(f.id)).queue.map(item => item.text), ['second', 'third'], 'the same request twice is one message');
    first.end();
    const second = await f.nextRun(2);
    assert.equal(second.text, 'second');
    assert.equal(second.requestId, a);
    assert.deepEqual((await f.chat.snapshot(f.id)).queue.map(item => item.text), ['third']);
    second.end();
    assert.equal((await f.nextRun(3)).text, 'third');
    (f.runs[2]).end();
    await f.settle();
    assert.equal(f.runs.length, 3, 'nothing starts twice');
    assert.deepEqual((await f.chat.snapshot(f.id)).queue, []);
  } finally { await f.close(); }
});

test('after a stop, a failure or another holder, the queue waits for you', async () => {
  const f = queueFixture();
  try {
    await f.send('first');
    const first = await f.nextRun(1);
    const item = randomUUID();
    await f.chat.enqueue(f.id, { requestId: item, text: 'next' });
    await f.chat.stop(f.id, (await f.chat.snapshot(f.id)).turn!.id, randomUUID());
    first.end('interrupted');
    await f.settle();
    assert.equal(f.runs.length, 1, 'a stop never starts the next message');
    assert.equal((await f.chat.snapshot(f.id)).queue.length, 1);

    // Your click starts it like any message: an idle Desktop process is freed. One that cannot be freed keeps the message waiting.
    f.setOwner('desktop');
    await f.chat.sendQueued(f.id, item);
    await f.settle();
    assert.equal(f.runs.length, 1);
    assert.equal((await f.chat.snapshot(f.id)).queueHold, 'NATIVE_RELEASE_UNVERIFIED');
    f.setOwner('none');
    await f.chat.sendQueued(f.id, item);
    assert.equal((await f.nextRun(2)).text, 'next');
    assert.equal((await f.chat.snapshot(f.id)).queueHold, null);
    f.runs[1].fail(new Error('engine failed'));
    await f.settle();
  } finally { await f.close(); }
});

test('a queued message can be taken back, and a full queue says so', async () => {
  const f = queueFixture();
  try {
    await f.send('first');
    const first = await f.nextRun(1);
    const item = randomUUID();
    await f.chat.enqueue(f.id, { requestId: item, text: 'changed my mind' });
    await f.chat.dequeue(f.id, item);
    for (let i = 0; i < 20; i += 1) await f.chat.enqueue(f.id, { requestId: randomUUID(), text: `m${i}` });
    await assert.rejects(f.chat.enqueue(f.id, { requestId: randomUUID(), text: 'one more' }), (error: NativeChatError) => error.code === 'NATIVE_QUEUE_FULL');
    assert.equal((await f.chat.snapshot(f.id)).queue.length, 20);
    for (const queued of (await f.chat.snapshot(f.id)).queue) await f.chat.dequeue(f.id, queued.id);
    first.end();
    await f.settle();
    assert.equal(f.runs.length, 1, 'a message taken back never runs');
  } finally { await f.close(); }
});

test('code colours keep the text exactly, and a language it does not know stays plain', () => {
  const samples: [string, string][] = [
    ['ts', 'export function total(rows: Row[]): number {\n  // a comment\n  return rows.reduce((sum, row) => sum + row.amount, 0); // "not a string"\n}\nconst s = `a ${b}`;'],
    ['python', 'def f(x):\n    # note\n    return "text" if x else None\n'],
    ['bash', 'echo "$HOME" # comment\nexport A=1\necho $#\n'],
    ['json', '{"a": 1, "b": [true, null]}'],
    ['diff', '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same\n'],
    ['sql', 'SELECT a FROM t -- why\nWHERE b = 1'],
    ['unknown', 'nothing here // is coloured'],
    ['ts', 'an "unclosed string and /* an unclosed comment'],
    ['ts', ''],
  ];
  for (const [language, code] of samples) assert.equal(highlight(code, language).map(token => token.text).join(''), code, `${language}: ${code}`);
  const kinds = (code: string, language: string) => Object.fromEntries(highlight(code, language).filter(token => token.kind).map(token => [token.text, token.kind]));
  assert.deepEqual(kinds('const n = total(1); // x', 'ts'), { const: 'keyword', total: 'function', 1: 'number', '// x': 'comment' });
  assert.deepEqual(highlight('plain words', 'unknown'), [{ text: 'plain words', kind: null }]);
  assert.equal(kinds('+new', 'diff')['+new'], 'added');
});

test('only what looks like a file becomes a link', () => {
  for (const path of ['src/widgets/ledger.ts:12', 'src/app.ts:12:3', './x/y.py', '../up/z.go', '/tmp/regie-home/me/project/a.tsx', '~/notes/a.md', 'package.json', 'README.md', 'docs/guide.adoc']) assert.equal(isFilePath(path), true, path);
  for (const text of ['row.amount', 'v1.2.3', 'https://example.com/a.ts', 'a b.ts', 'www.example.com', 'foo', 'src/widgets', 'npm run build', 'x'.repeat(500) + '.ts']) assert.equal(isFilePath(text), false, text);
  assert.deepEqual(splitFilePath('src/app.ts:12:3'), { file: 'src/app.ts', line: 12, column: 3 });
  assert.deepEqual(splitFilePath('src/app.ts'), { file: 'src/app.ts', line: null, column: null });
});

test('a path in a chat opens only a real file inside its folder', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mb-paths-')));
  try {
    const project = join(root, 'project'), home = join(root, 'home');
    mkdirSync(join(project, 'src'), { recursive: true });
    mkdirSync(join(home, '.ssh'), { recursive: true });
    writeFileSync(join(project, 'src/app.ts'), 'x');
    writeFileSync(join(home, '.ssh/id_rsa'), 'secret');
    writeFileSync(join(root, 'project-other.txt'), 'next door');
    symlinkSync(join(home, '.ssh/id_rsa'), join(project, 'link-out'));
    assert.equal(await resolveChatFile(project, home, 'src/app.ts:12'), join(project, 'src/app.ts'));
    assert.equal(await resolveChatFile(project, home, join(project, 'src/app.ts')), join(project, 'src/app.ts'));
    for (const outside of ['../tmp/regie-home/.ssh/id_rsa', join(home, '.ssh/id_rsa'), '~/.ssh/id_rsa', 'link-out', '../project-other.txt', 'src', 'missing.ts']) {
      assert.equal(await resolveChatFile(project, home, outside), null, outside);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a real screenshot fits: only the attachment route takes a large body',async()=>{
  const {bodyCap}=await import('../server/app');
  const {ATTACHMENT_BODY_MAX,ATTACHMENT_BYTES_MAX}=await import('../server/native-composer');
  assert.equal(bodyCap('/api/sessions/claude%3Aabc/native/attachments'),ATTACHMENT_BODY_MAX);
  assert.ok(ATTACHMENT_BODY_MAX>ATTACHMENT_BYTES_MAX*4/3,'a 10 MB image as base64 passes');
  for(const path of ['/api/sessions/x/native/messages','/api/requests/x/answer','/api/sessions/x/native/attachments/more'])assert.equal(bodyCap(path),65_536,path);
});

// Found by Sol's review on 1/11: two messages with images read the same queue, and one was lost.
test('two messages queued at the same moment are both kept', async () => {
  const f = queueFixture();
  try {
    await f.send('first');
    const first = await f.nextRun(1);
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const [a, b] = await Promise.all([f.chat.attach(f.id, { mediaType: 'image/png', data }), f.chat.attach(f.id, { mediaType: 'image/png', data })]) as { id: string }[];
    await Promise.all([f.chat.enqueue(f.id, { requestId: randomUUID(), text: 'Message A', attachments: [a.id] }), f.chat.enqueue(f.id, { requestId: randomUUID(), text: 'Message B', attachments: [b.id] })]);
    assert.deepEqual((await f.chat.snapshot(f.id)).queue.map(item => item.text).sort(), ['Message A', 'Message B']);
    first.end();
    (await f.nextRun(2)).end();
    (await f.nextRun(3)).end();
    await f.settle();
  } finally { await f.close(); }
});

// Found by Sol's review on 1/11: a lost HTTP answer became a false refusal, because the image of an accepted message is removed after its turn.
test('repeating an accepted message is accepted, even when its image is gone', async () => {
  const f = queueFixture();
  try {
    await f.send('first');
    const first = await f.nextRun(1);
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const image = await f.chat.attach(f.id, { mediaType: 'image/png', data }) as { id: string };
    const message = { requestId: randomUUID(), text: 'With an image', attachments: [image.id] };
    await f.chat.enqueue(f.id, message);
    first.end();
    (await f.nextRun(2)).end();
    await f.settle();
    assert.equal((await f.chat.enqueue(f.id, message)).queue.length, 0);
    await f.settle();
    assert.equal(f.runs.length, 2, 'it does not run again');
  } finally { await f.close(); }
});

