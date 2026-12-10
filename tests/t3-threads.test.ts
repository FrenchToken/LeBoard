import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { observerReadGuard, OBSERVER_GET_ROUTES } from '../server/observer-filter';
import { T3ThreadHub, noT3Token, t3Api } from '../server/t3-threads';
import type { T3SocketHandlers, T3Transport } from '../server/t3-client';
import type { T3ThreadView } from '../shared/t3-chat';
import { THREAD_ID, recordedTurn } from './fixtures/t3-engine-turn';

/* #530 slice 2a: GET /api/t3/threads/:id and its event stream, on a small app with the Board's observer guard.
 * The hub reaches T3 only through a fake transport; no test opens a socket or calls 127.0.0.1:3773. */

const TOKEN = 'synthetic-token-not-real-0000';
const PATH = `/api/t3/threads/${encodeURIComponent(THREAD_ID)}`;

/** A fake T3: every subscribe gets the recorded turn, then stays open. Counts every call. */
function fakeT3(options: { neverSnapshot?: boolean } = {}) {
  const calls: string[] = [];
  const handlers: T3SocketHandlers[] = [];
  const transport: T3Transport = {
    async request(url, init) {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      return { status: 200, json: async () => ({ ticket: 'ws-ticket' }) };
    },
    openSocket(url, next) {
      calls.push(`WS ${new URL(url).pathname}`);
      handlers.push(next);
      queueMicrotask(() => next.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag === 'Request') {
            calls.push(`RPC ${String(frame.tag)}`);
            if (!options.neverSnapshot) {
              queueMicrotask(() => next.onMessage(JSON.stringify({ _tag: 'Chunk', requestId: frame.id, values: recordedTurn() })));
            }
          }
        },
        close() {
          queueMicrotask(() => next.onClose(1000));
        },
      };
    },
  };
  return { transport, calls };
}

function app(hub: T3ThreadHub) {
  const api = new Hono();
  api.use('/api/*', observerReadGuard(() => []));
  t3Api(api, () => hub);
  return api;
}

/** Reads the event stream until the first `thread` event, or gives up after `ms`. */
async function firstEvent(response: Response, ms = 1_000): Promise<T3ThreadView | null> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + ms;
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), Math.max(1, deadline - Date.now()))),
      ]);
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      const match = /event: thread\ndata: (.+)\n\n/u.exec(text);
      if (match) return JSON.parse(match[1]!) as T3ThreadView;
    }
    return null;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

test('both routes are declared for observers: the snapshot filtered, the live feed silent', () => {
  assert.equal(OBSERVER_GET_ROUTES['/api/t3/threads/:id'], 'filtered');
  assert.equal(OBSERVER_GET_ROUTES['/api/t3/threads/:id/events'], 'silent');
});

test('no token today: the snapshot answers a typed « not connected » state with 200, and T3 is never called', async () => {
  const fake = fakeT3();
  const hub = new T3ThreadHub({ token: noT3Token, transport: fake.transport });
  try {
    for (const suffix of ['', '?observer=1']) {
      const response = await app(hub).request(`${PATH}${suffix}`);
      assert.equal(response.status, 200, suffix);
      const view = (await response.json()) as T3ThreadView;
      assert.deepEqual(view, {
        threadId: THREAD_ID,
        engine: { state: 'not-connected', reason: 'no-token', message: 'The Board holds no T3 Code token yet.' },
        timeline: null,
      });
    }
    const stream = await app(hub).request(`${PATH}/events`);
    assert.equal(stream.headers.get('content-type'), 'text/event-stream');
    const event = await firstEvent(stream);
    assert.equal(event?.engine.state, 'not-connected');
    assert.deepEqual(fake.calls, [], 'no HTTP call, no socket');
  } finally {
    hub.close();
  }
});

test('with a token: the snapshot is the Board timeline; the token never appears in the answer', async () => {
  const fake = fakeT3();
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport, idleCloseMs: 10 });
  try {
    const response = await app(hub).request(PATH);
    const text = await response.text();
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes('ws-ticket'));
    const view = JSON.parse(text) as T3ThreadView;
    assert.deepEqual(view.engine, { state: 'connected' });
    assert.deepEqual(view.timeline!.rows.map((row) => row.kind), ['message', 'turn-fold', 'work-group', 'reasoning', 'message']);
    assert.deepEqual(fake.calls, ['POST /api/auth/websocket-ticket/rpc', 'WS /ws', 'RPC orchestration.subscribeThread'], 'read only');

    // The observer reads the same snapshot through the filter (synthetic text has no private word).
    const observed = (await (await app(hub).request(`${PATH}?observer=1`)).json()) as T3ThreadView;
    assert.deepEqual(observed.timeline!.rows.map((row) => row.kind), view.timeline!.rows.map((row) => row.kind));
  } finally {
    hub.close();
  }
});

test('the event stream sends the view to the owner; an observer gets a silent feed', async () => {
  const fake = fakeT3();
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport });
  try {
    const event = await firstEvent(await app(hub).request(`${PATH}/events`));
    assert.equal(event?.engine.state, 'connected');
    assert.equal(event?.timeline?.threadId, THREAD_ID);
    assert.equal(await firstEvent(await app(hub).request(`${PATH}/events?observer=1`), 200), null);
  } finally {
    hub.close();
  }
});

test('T3 sends no snapshot in time: « timeout », not a hang and not a 500', async () => {
  const fake = fakeT3({ neverSnapshot: true });
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport, snapshotTimeoutMs: 30 });
  try {
    const response = await app(hub).request(PATH);
    assert.equal(response.status, 200);
    const view = (await response.json()) as T3ThreadView;
    assert.deepEqual(view.engine, { state: 'not-connected', reason: 'timeout', message: 'T3 Code did not answer in time.' });
  } finally {
    hub.close();
  }
});

test('an invalid thread id answers 400 T3_THREAD_ID_INVALID', async () => {
  const hub = new T3ThreadHub({ token: noT3Token });
  const response = await app(hub).request('/api/t3/threads/%20bad%2Fid');
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { code: string }).code, 'T3_THREAD_ID_INVALID');
});

test('recording script: importing it starts nothing; its redactor replaces the token, the ticket and the paths', async () => {
  const { redactor, RECORD_PROMPT } = await import('../scripts/t3-record.mjs');
  const redact = redactor([
    [TOKEN, '<redacted:token>'],
    ['ws-ticket-fake-1', '<redacted:ws-ticket>'],
    ['/private/var/folders/zz/t3-record-x', '<scratch>'],
    ['/var/folders/zz/t3-record-x', '<scratch>'],
    ['/tmp/regie-home/someone', '<home>'],
    ['someones-laptop.local', '<host>', 'word'],
    ['someones-laptop', '<host>', 'word'],
    ['someone', '<user>', 'word'],
  ]);
  const raw = JSON.stringify({
    url: 'ws://h/ws?wsTicket=ws-ticket-fake-1',
    auth: `Bearer ${TOKEN}`,
    cwd: '/private/var/folders/zz/t3-record-x/a',
    short: '/var/folders/zz/t3-record-x/b',
    home: '/tmp/regie-home/someone/.t3',
    ls: 'drwxr-xr-x  2 someone  staff  64 .\nhost someones-laptop.local and someones-laptop',
    keep: 'someonelse and nosomeone stay',
  });
  const out = redact(raw);
  for (const secret of [TOKEN, 'ws-ticket-fake-1', '/private/var', '/var/folders', '/tmp/regie-home/someone', 'someones-laptop', ' someone ']) {
    assert.ok(!out.includes(secret), secret);
  }
  assert.match(out, /"cwd":"<scratch>\/a"/u);
  assert.match(out, /"short":"<scratch>\/b"/u);
  assert.match(out, /2 <user>  staff/u, 'the user name that ls -la prints');
  assert.match(out, /host <host> and <host>/u);
  assert.match(out, /someonelse and nosomeone stay/u, 'a name is replaced as a whole word only');
  assert.match(RECORD_PROMPT, /ls -la[\s\S]*sys\.exit\(3\)/u, 'two shell commands, text between, the second fails');
});

test('recording script: approval by default, full access only with the flag; personal strings of this machine are listed', async () => {
  const { runtimeModeFrom, personalSecrets } = await import('../scripts/t3-record.mjs');
  assert.equal(runtimeModeFrom(['node', 't3-record.mjs', '--out', 'x.json']), 'approval-required');
  assert.equal(runtimeModeFrom(['node', 't3-record.mjs', '--out', 'x.json', '--full-access']), 'full-access');
  const { userInfo, hostname } = await import('node:os');
  const { mkdtempSync, realpathSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const scratch = mkdtempSync(join((await import('node:os')).tmpdir(), 't3-record-test-'));
  try {
    const values = personalSecrets(scratch).map(([value]) => value);
    assert.ok(values.includes(scratch) && values.includes(realpathSync(scratch)), 'the scratch path and its realpath');
    assert.ok(values.includes(userInfo().username));
    assert.ok(values.includes(hostname()));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('recording script: --out is checked before the live run (exists, missing folder, read-only folder)', async () => {
  const { outPathProblem } = await import('../scripts/t3-record.mjs');
  const { mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 't3-record-out-'));
  try {
    assert.equal(outPathProblem(join(dir, 'new.json')), null);
    writeFileSync(join(dir, 'taken.json'), '{}');
    assert.match(outPathProblem(join(dir, 'taken.json'))!, /exists/u);
    assert.match(outPathProblem(join(dir, 'missing', 'x.json'))!, /does not exist or cannot be written/u);
    mkdirSync(join(dir, 'locked'));
    chmodSync(join(dir, 'locked'), 0o500);
    assert.match(outPathProblem(join(dir, 'locked', 'x.json'))!, /cannot be written/u);
    chmodSync(join(dir, 'locked'), 0o700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fake T3 whose subscribe answer is chosen per socket: the recorded turn, a drop after part of it, or an Exit Failure. */
function scriptedT3(answer: (index: number) => 'turn' | 'drop' | 'refuse') {
  let sockets = 0;
  const transport: T3Transport = {
    async request() {
      return { status: 200, json: async () => ({ ticket: 'ws-ticket' }) };
    },
    openSocket(_url, next) {
      const index = sockets++;
      let closed = false;
      const end = (code: number) => queueMicrotask(() => {
        if (closed) return;
        closed = true;
        next.onClose(code);
      });
      queueMicrotask(() => next.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag !== 'Request') return;
          const reply = (value: unknown) => queueMicrotask(() => !closed && next.onMessage(JSON.stringify(value)));
          const mode = answer(index);
          if (mode === 'refuse') reply({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Failure', cause: { _tag: 'Fail' } } });
          else if (mode === 'drop') {
            reply({ _tag: 'Chunk', requestId: frame.id, values: recordedTurn().slice(0, 10) });
            end(1006);
          } else {
            const after = (frame.payload as { afterSequence?: number }).afterSequence;
            const turn = recordedTurn().filter((item) => after === undefined || (item.kind === 'event' && item.sequence > after));
            reply({ _tag: 'Chunk', requestId: frame.id, values: turn });
          }
        },
        close() {
          end(1000);
        },
      };
    },
  };
  return { transport, sockets: () => sockets };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('after a drop the hub reconnects: readers see « unreachable », then « connected » again with the full timeline', async () => {
  const fake = scriptedT3((index) => (index === 0 ? 'drop' : 'turn'));
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport, watch: { sleep: async () => undefined } });
  const states: string[] = [];
  let last: T3ThreadView | null = null;
  const off = hub.subscribe(THREAD_ID, (view) => {
    last = view;
    const state = view.engine.state === 'connected' ? 'connected' : view.engine.reason;
    if (states.at(-1) !== state) states.push(state);
  });
  try {
    await settle();
    assert.deepEqual(states, ['connected', 'unreachable', 'connected']);
    assert.equal(fake.sockets(), 2);
    assert.deepEqual(last!.timeline!.rows.map((row) => row.kind), ['message', 'turn-fold', 'work-group', 'reasoning', 'message']);
  } finally {
    off();
    hub.close();
  }
});

test('when the engine goes down, an open event stream gets the down view and closes; the next stream recovers', async () => {
  let healthy = false;
  const fake = scriptedT3(() => (healthy ? 'turn' : 'drop'));
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport, watch: { reconnectDelaysMs: [] } });
  try {
    const response = await app(hub).request(`${PATH}/events`);
    const text = await response.text(); // ends only because the server closed the stream
    assert.match(text, /^retry: 15000\n\n/u, 'the browser waits 15 s before it reopens');
    const views = [...text.matchAll(/event: thread\ndata: (.+)\n\n/gu)].map((match) => JSON.parse(match[1]!) as T3ThreadView);
    assert.deepEqual(views.at(-1)!.engine, { state: 'not-connected', reason: 'unreachable', message: 'T3 Code is not reachable.' });

    healthy = true; // T3 is back: a new stream (the browser's reconnect) opens a fresh subscription.
    const again = await firstEvent(await app(hub).request(`${PATH}/events`));
    assert.deepEqual(again?.engine, { state: 'connected' });
  } finally {
    hub.close();
  }
});

test('T3 refuses the subscribe (Exit Failure: unknown thread, missing scope): no retry, the snapshot says « failed », not « timeout »', async () => {
  const fake = scriptedT3(() => 'refuse');
  const hub = new T3ThreadHub({ token: () => TOKEN, transport: fake.transport, snapshotTimeoutMs: 5_000, watch: { sleep: async () => undefined } });
  try {
    const started = Date.now();
    const view = (await (await app(hub).request(PATH)).json()) as T3ThreadView;
    assert.deepEqual(view.engine, { state: 'not-connected', reason: 'failed', message: 'The T3 Code stream failed.' });
    assert.ok(Date.now() - started < 1_000, 'answered at once, not after the snapshot timeout');
    assert.equal(fake.sockets(), 1, 'no reconnect');
  } finally {
    hub.close();
  }
});

test('T3 refuses the chat token (401): the provider cache is dropped, then 60 s pass with no token read and no T3 call', async () => {
  let clock = 1_000_000;
  let reads = 0;
  let invalidated = 0;
  const calls: string[] = [];
  const transport: T3Transport = {
    async request(url, init) {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      return { status: 401, json: async () => ({}) };
    },
    openSocket() {
      throw new Error('no socket after a refused ticket');
    },
  };
  const hub = new T3ThreadHub({
    token: () => { reads += 1; return TOKEN; },
    onAuthRefused: () => { invalidated += 1; },
    transport,
    now: () => clock,
  });
  try {
    const first = (await (await app(hub).request(PATH)).json()) as T3ThreadView;
    assert.equal(first.engine.state === 'not-connected' && first.engine.reason, 'auth-refused');
    assert.deepEqual([reads, calls.length, invalidated], [1, 1, 1]);
    clock += 59_000;
    const second = (await (await app(hub).request(PATH)).json()) as T3ThreadView;
    assert.equal(second.engine.state === 'not-connected' && second.engine.reason, 'auth-refused');
    const stream = await firstEvent(await app(hub).request(`${PATH}/events`));
    assert.equal(stream?.engine.state === 'not-connected' && stream.engine.reason, 'auth-refused', 'an event stream gets the down view inside the backoff');
    assert.deepEqual([reads, calls.length, invalidated], [1, 1, 1], 'inside 60 s: no token read, no T3 call, the backoff not extended');
    clock += 2_000;
    await (await app(hub).request(PATH)).json();
    assert.deepEqual([reads, calls.length, invalidated], [2, 2, 2], 'after 60 s the hub reads the token and asks T3 again');
  } finally {
    hub.close();
  }
});
