import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureForSend, fitScreenshot, type SendCaptureTab } from '../src/lib/pageSight';
import { CompanionStore as ClientStore, NEW_CHAT } from '../src/state/companion';
import { api, ApiFailure } from '../src/api';
import { CompanionStore } from '../server/companion-store';
import { CompanionService, companionMessage, type CompanionDriver } from '../server/companion';
import { companionCommand, companionNativeMessage } from '../server/companion-native';
import { NativeAttachments } from '../server/native-composer';
import { PageCaptureSchema } from '../server/page-capture';
import { keyBelongsToDialog } from '../src/lib/dockLayout';
import { createApi, bodyCap } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { demoSnapshot } from '../server/demo';
import { PageSight } from '../server/page-sight';
import { SIGHT_IMAGE_SIDE, SIGHT_JPEG_BYTES, untrustedSurface, type PageCapture, type Untrusted } from '../shared/page-sight';
import type { CompanionCreateInput } from '../shared/companion';
import './private-patterns';

// All text and pixels are synthetic. No provider, keychain, live process or live Board is used.
const jpeg = (label = 'A') => Buffer.from([0xff, 0xd8, ...Buffer.from(`synthetic ${label}`)]).toString('base64');
const image = (label = 'A') => ({ data: jpeg(label), width: 900, height: 700 });
const page = (path = '/tickets'): PageCapture => ({ url: `http://127.0.0.1:47994${path}`, title: 'Synthetic tickets', at: '2026-11-06T12:00:00.000Z', notCaptured: 'failed' });
const waitFor = async (condition: () => boolean) => {
  for (let n = 0; n < 200 && !condition(); n++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(condition(), 'The synthetic operation settled');
};

function tab(start = page().url, take = async () => image()) {
  let url = start, moved = () => {}, mark = (_reason: Untrusted) => {}, captures = 0, stopped = 0;
  const source: SendCaptureTab = {
    url: () => url, untrusted: () => untrustedSurface(url),
    watch: (onMove, onMark) => { moved = onMove; mark = onMark; return () => { stopped++; }; },
    capture: () => { captures++; return take(); },
  };
  return { source, move: (path: string) => { url = new URL(path, url).href; moved(); }, mark: (reason: Untrusted) => mark(reason),
    captures: () => captures, stopped: () => stopped };
}

test('the actual send path uses tab A only; a faster tab B cannot supply pixels; retries reuse the frozen request', async t => {
  let finishA!: (value: ReturnType<typeof image>) => void;
  const a = tab(page().url, () => new Promise(resolve => { finishA = resolve; }));
  const b = tab(page('/usage').url, async () => image('B'));
  const broadcast = new PageSight();
  let requestsToB = 0;
  broadcast.subscribe(request => { requestsToB++; broadcast.reply(request.id, { location: '/usage', visible: true, refused: null, image: image('B') }); });
  const sent: CompanionCreateInput[] = [];
  t.mock.method(api, 'companionCreate', async (input: CompanionCreateInput) => {
    sent.push(structuredClone(input));
    throw new ApiFailure('Synthetic lost response', 'NETWORK', 0);
  });
  const store = new ClientStore({ page: () => page(), capture: base => captureForSend(base, a.source) });
  store.updateDraft(NEW_CHAT, { text: 'Explain the synthetic tickets' });
  store.send(NEW_CHAT, { subject: null, subjectRevision: null, page: null, pageRevision: null, provider: 'codex' });
  assert.equal(sent.length, 0, 'The send waits for its own image');
  assert.equal(store.draft(NEW_CHAT).text, '', 'The text is frozen before the asynchronous capture finishes');
  finishA(image('A'));
  await waitFor(() => store.getState().sends[NEW_CHAT]?.phase === 'unconfirmed');
  assert.equal(sent[0].capture?.image?.data, jpeg('A'));
  assert.equal(sent[0].capture?.url, page().url);
  assert.equal(sent[0].capture?.at, page().at);
  assert.equal(requestsToB, 0); assert.equal(b.captures(), 0);
  a.move('/usage');
  store.retry(NEW_CHAT);
  await waitFor(() => sent.length === 2 && store.getState().sends[NEW_CHAT]?.phase === 'unconfirmed');
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(a.captures(), 1);
  broadcast.stop();
});

test('mail and outside pages skip capture; navigation to mail, even a round trip, drops the image', async () => {
  for (const [path, reason] of [['/inbox?tab=mail', 'mail'], ['/matin', 'external']] as const) {
    const blocked = tab(page(path).url);
    const result = await captureForSend(page(path), blocked.source);
    assert.equal(result.notCaptured, reason); assert.equal(result.image, undefined); assert.equal(blocked.captures(), 0);
  }
  for (const roundTrip of [false, true]) {
    let finish!: (value: ReturnType<typeof image>) => void;
    const a = tab(page().url, () => new Promise(resolve => { finish = resolve; }));
    const pending = captureForSend(page(), a.source);
    a.move('/inbox?tab=mail');
    if (roundTrip) a.move('/tickets');
    finish(image());
    const result = await pending;
    assert.equal(result.notCaptured, 'mail'); assert.equal(result.image, undefined);
    assert.equal(result.url, page().url, 'The receipt keeps the sending URL');
    assert.equal(a.stopped(), 1);
  }
});

test('a changed page, a transient outside marker, a failed canvas and a stalled capture yield URL-only receipts', async () => {
  for (const reason of ['changed', 'external', 'failed', 'timeout'] as const) {
    let finish!: (value: ReturnType<typeof image>) => void;
    const a = tab(page().url, () => reason === 'failed' ? Promise.reject(Error('Synthetic canvas failure')) : new Promise(resolve => { finish = resolve; }));
    const pending = captureForSend(page(), a.source, 20);
    if (reason === 'changed') a.move('/usage');
    if (reason === 'external') a.mark('external');
    if (reason === 'changed' || reason === 'external') finish(image());
    const result = await pending;
    assert.equal(result.notCaptured, reason === 'timeout' ? 'failed' : reason);
    assert.equal(result.image, undefined); assert.equal(result.url, page().url); assert.equal(a.stopped(), 1);
  }
});

test('capture failure still delivers the message and its frozen URL through the actual send path', async t => {
  let sent: CompanionCreateInput | undefined;
  t.mock.method(api, 'companionCreate', async (input: CompanionCreateInput) => { sent = input; throw new ApiFailure('Lost', 'NETWORK', 0); });
  const store = new ClientStore({ page: () => page(), capture: async () => { throw Error('Synthetic capture failure'); } });
  store.updateDraft(NEW_CHAT, { text: 'Send despite a failed capture' });
  store.send(NEW_CHAT, { subject: null, subjectRevision: null, page: null, pageRevision: null, provider: 'claude' });
  await waitFor(() => !!sent);
  assert.equal(sent?.text, 'Send despite a failed capture'); assert.equal(sent?.capture?.url, page().url);
  assert.equal(sent?.capture?.notCaptured, 'failed'); assert.equal(sent?.capture?.image, undefined);
});

test('large canvases shrink within the pixel and JPEG limits instead of dropping the screenshot', async () => {
  const encoded: number[] = [];
  const canvas = (width = 0, height = 0): HTMLCanvasElement => ({
    width, height,
    getContext: () => ({ drawImage() {} }),
    toBlob(this: HTMLCanvasElement, done: BlobCallback) {
      encoded.push(this.width);
      const bytes = new Uint8Array(this.width * this.height * 3);
      bytes[0] = 0xff; bytes[1] = 0xd8;
      done(new Blob([bytes], { type: 'image/jpeg' }));
    },
  }) as unknown as HTMLCanvasElement;
  const result = await fitScreenshot(canvas(2400, 2000), () => canvas());
  assert.ok(encoded.length > 1, 'The first JPEG is over the byte limit');
  assert.ok(Math.max(result.width, result.height) <= SIGHT_IMAGE_SIDE);
  assert.ok(Buffer.from(result.data, 'base64').length <= SIGHT_JPEG_BYTES);
  assert.equal(Buffer.from(result.data, 'base64')[0], 0xff);
});

const sources = { snapshot: async () => demoSnapshot(), session: async () => null, question: (): never => { throw Error('No synthetic question'); }, thread: () => null };
const nativeId = '11111111-1111-4111-8111-111111111111';

test('the service sends the exact JPEG through the paste attachment store, persists it and deduplicates retries', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-capture-'));
  const db = new DatabaseSync(':memory:'), store = new CompanionStore(db);
  let calls = 0, path = '', prompt = '';
  const driver: CompanionDriver = async input => {
    calls++; prompt = input.prompt; path = input.attachments![0].path;
    assert.equal(input.attachments![0].mediaType, 'image/jpeg');
    assert.equal((await readFile(path)).toString('base64'), jpeg());
    input.onSession(nativeId); input.onText('Synthetic reply');
    return { nativeId, text: 'Synthetic reply' };
  };
  const service = new CompanionService({ home, dataDir: home, port: 47994, demo: false, config: { sessionRoots: [] } }, store, sources, async () => {}, driver);
  const capture: PageCapture = { ...page(), image: image(), notCaptured: undefined };
  const input: CompanionCreateInput = { requestId: randomUUID(), provider: 'claude', context: null, text: 'Explain these tickets', capture };
  try {
    const first = service.create(input);
    const retry = service.create(structuredClone(input));
    assert.equal(retry.created, false); assert.equal(retry.turn.id, first.turn.id);
    await waitFor(() => store.turn(first.turn.id).status === 'completed');
    assert.equal(calls, 1);
    assert.ok(prompt.includes(`Page: ${capture.title} — ${capture.url} (captured ${capture.at})`));
    assert.doesNotMatch(prompt, /No page was sent with this message/);
    assert.equal(store.turn(first.turn.id).capture?.image?.data, capture.image!.data);
    assert.equal(store.update(first.turn.id, 0).turn.capture?.url, capture.url);
    assert.doesNotMatch(JSON.stringify(store.update(first.turn.id, 0)), new RegExp(jpeg()));
    assert.equal(new CompanionStore(db).detail(first.conversation.id).turns[0].capture?.image?.data, capture.image!.data);
    assert.throws(() => service.create({ ...input, capture: { ...capture, image: image('changed') } }), /COMPANION_REQUEST_CONFLICT/);
    const next = { ...input, requestId: randomUUID(), expectedSegmentId: first.turn.segmentId };
    const second = service.send(first.conversation.id, next);
    assert.equal(service.send(first.conversation.id, structuredClone(next)).created, false);
    await waitFor(() => store.turn(second.turn.id).status === 'completed');
    assert.equal(calls, 2);
    await service.shutdown();
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  } finally { await service.shutdown(); db.close(); await rm(home, { recursive: true, force: true }); }
});

test('an attachment storage failure never blocks delivery and the persisted bubble receipt reports no image', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-capture-failure-'));
  const notDirectory = join(home, 'file'); await writeFile(notDirectory, 'synthetic');
  const db = new DatabaseSync(':memory:'), store = new CompanionStore(db);
  let calls = 0;
  const service = new CompanionService({ home, dataDir: notDirectory, port: 47994, demo: false, config: { sessionRoots: [] } }, store, sources, async () => {}, async input => {
    calls++; assert.deepEqual(input.attachments, []); assert.match(input.prompt, /Page not captured/);
    assert.ok(input.prompt.includes(page().url)); input.onSession(nativeId); return { nativeId, text: 'Synthetic reply' };
  });
  try {
    const first = service.create({ requestId: randomUUID(), provider: 'codex', text: 'Synthetic send', context: null, capture: { ...page(), notCaptured: undefined, image: image() } });
    await waitFor(() => store.turn(first.turn.id).status === 'completed');
    assert.equal(calls, 1); assert.equal(store.turn(first.turn.id).capture?.image, undefined);
    assert.equal(store.turn(first.turn.id).capture?.notCaptured, 'failed');
  } finally { await service.shutdown(); db.close(); await rm(home, { recursive: true, force: true }); }
});

test('Claude receives image blocks; new and resumed Codex commands attach the same JPEG file', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-capture-transport-'));
  const attachments = new NativeAttachments(home);
  try {
    const saved = await attachments.save('image/jpeg', jpeg()); assert.ok('id' in saved);
    const files = (await attachments.resolve([saved.id]))!;
    const body = JSON.parse(await companionNativeMessage({ provider: 'claude', prompt: 'Synthetic page line', sessionId: nativeId, attachments: files }));
    assert.deepEqual(body.message.content, [{ type: 'text', text: 'Synthetic page line' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg() } }]);
    const claude = companionCommand('claude', nativeId, {}, 'Synthetic', undefined, false, { attachments: files });
    assert.equal(claude[claude.indexOf('--input-format') + 1], 'stream-json');
    for (const id of [null, nativeId]) {
      const args = companionCommand('codex', id, {}, 'Synthetic', undefined, false, { attachments: files });
      assert.equal(args[args.indexOf('--image') + 1], files[0].path);
      if (id) assert.ok(args.indexOf('--image') > args.indexOf('resume'));
    }
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the HTTP send accepts bounded images, rejects oversized images and independently strips mail or refused pixels', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-capture-api-'));
  const db = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47994, demo: true, config: { sessionRoots: [] } }, db);
  const app = createApi(service);
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47994', 'X-Master-Board-Action': 'local' };
  const bytes = Buffer.alloc(90_000, 1); bytes[0] = 0xff; bytes[1] = 0xd8;
  const capture = { ...page(), notCaptured: undefined, image: { ...image(), data: bytes.toString('base64') } };
  const input = () => ({ requestId: randomUUID(), provider: 'codex', text: 'Synthetic message', context: null, capture });
  const post = (body: unknown) => app.request('/api/companion/conversations', { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    assert.ok(bodyCap('/api/companion/conversations') > 65_536);
    assert.ok(bodyCap('/api/companion/conversations/synthetic/messages') > 65_536);
    assert.equal(bodyCap('/api/companion/page-preview'), 65_536);
    const response = await post(input()); assert.equal(response.status, 202);
    const result = await response.json() as any;
    assert.equal(result.turn.capture.image.data, capture.image.data);
    await waitFor(() => service.companionStore.turn(result.turn.id).status === 'completed');
    for (const path of ['/inbox?tab=mail', '/matin']) {
      const response = await post({ ...input(), capture: { ...capture, url: page(path).url } });
      const result = await response.json() as any;
      assert.equal(response.status, 202); assert.equal(result.turn.capture.image, undefined);
      assert.equal(result.turn.capture.notCaptured, path === '/matin' ? 'external' : 'mail');
    }
    // Sol review, PR 121: a refused page never sends its title (a mail subject) or its query.
    const subject = 'Synthetic subject Q4 offer';
    const mail = await post({ ...input(), capture: { ...capture, title: subject, url: page('/inbox?tab=mail&message=m-42').url } });
    const mailTurn = (await mail.json() as any).turn;
    assert.equal(mailTurn.capture.title, 'Mail'); assert.ok(!mailTurn.capture.url.includes('?'));
    assert.ok(!JSON.stringify(mailTurn).includes(subject));
    const prompt = companionMessage({ turn: mailTurn, page: null, context: null, seed: null, port: 47994, internalReview: false } as any);
    assert.ok(!prompt.includes(subject) && !prompt.includes('m-42'), prompt);
    const career = await post({ ...input(), capture: { ...capture, title: "zephyr call notes" } });
    const careerTurn = (await career.json() as any).turn;
    assert.equal(careerTurn.capture.image, undefined); assert.equal(careerTurn.capture.title, 'Private page');
    const refused = await post({ ...input(), capture: { ...capture, notCaptured: 'private' } });
    assert.equal((await refused.json() as any).turn.capture.image, undefined);
    assert.equal(PageCaptureSchema.safeParse({ ...capture, image: { ...image(), width: 1281 } }).success, false);
    assert.equal(PageCaptureSchema.safeParse({ ...capture, image: { ...image(), data: Buffer.alloc(SIGHT_JPEG_BYTES + 1).toString('base64') } }).success, false);
    assert.equal(PageCaptureSchema.safeParse({ ...capture, url: 'https://outside.example/page' }).success, false);
  } finally { await service.companion.shutdown(); await service.continuations.shutdown(); db.close(); await rm(home, { recursive: true, force: true }); }
});

test('Escape in the capture preview is left to the dialog, so the composer is usable again', () => {
  // A stand-in for Element.closest: the preview <dialog> sits inside the assistant panel.
  const node = (inDialog: boolean) => ({ closest: (selector: string) => (selector === 'dialog' && inDialog ? {} : null) });
  assert.equal(keyBelongsToDialog(node(true) as unknown as EventTarget), true, 'The panel must not cancel the native Escape of its dialog');
  assert.equal(keyBelongsToDialog(node(false) as unknown as EventTarget), false, 'Escape in the composer is still the panel\'s');
  assert.equal(keyBelongsToDialog(null), false);
});
