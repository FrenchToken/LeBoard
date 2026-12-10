#!/usr/bin/env node
// Records one live T3 Code turn as raw websocket frames, for the #530 adapter fixtures.
// The OWNER runs it himself, with a token he issues (see `--help`). Agents never run it.
//
//   T3_TOKEN=... node scripts/t3-record.mjs --out <new file.json> [--project-dir <new empty dir>] [--full-access]
//
// What it does, and nothing else:
//   1. GET  /.well-known/t3/environment     server version (no credential)
//   2. GET  /api/auth/session               checks the token (prints only yes/no and scopes)
//   3. POST /api/auth/websocket-ticket/rpc  bearer -> short-lived websocket ticket
//   4. WS   /ws?orchestrationProtocol=2     `projects.mutate` project.create on a NEW EMPTY scratch folder,
//                                           `orchestration.launchThread` with one short prompt (two shell
//                                           commands, text between them, the second one fails), then
//                                           `orchestration.subscribeThread` on that new thread only.
//   5. Writes every websocket frame, in and out, to `--out`, until the run settles (max 10 min).
//      On any failure it still writes the frames recorded so far, with the reason.
// It never lists, reads, sends to or changes any other thread or project. It never deletes anything:
// the scratch project and thread stay in T3 until the owner removes them.
//
// Runtime mode: `approval-required` by default: T3 asks the owner to approve each command in the T3
// app. `--full-access` skips the approvals. Why the default asks: the agent T3 starts may load the
// owner's own Claude settings and instructions, so it may do more than the prompt says.
//
// Redaction: the token, the websocket ticket, the scratch folder path (and its /private realpath),
// the home folder path, the user name and the host name are replaced in the file by placeholders
// (`ls -la` prints the user name). Nothing secret is printed. The file is written with mode 0600.
//
// Zero dependencies: Node >= 22 global fetch and WebSocket. Protocol notes: server/t3-client.ts.

import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { boardOrigin } from './board-port.mjs';

const BASE = process.env.T3_BASE_URL ?? 'http://127.0.0.1:3773';
const ORIGIN = boardOrigin();
const PROTOCOL = 2;
/** The owner may approve each command by hand: the run gets 10 minutes. */
const MAX_WAIT_MS = 600_000;
/** Each single call (project, launch) and the socket open. */
const CALL_TIMEOUT_MS = 30_000;
const SETTLE_TAIL_MS = 2_000;
const SETTLED = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back']);

export const RECORD_PROMPT = [
  'In this empty folder, do exactly these steps and nothing else.',
  '1. Run the shell command `ls -la`.',
  '2. Write one short sentence about what you saw.',
  '3. Run the shell command `python3 -c "import sys; sys.exit(3)"`.',
  '4. Write one short sentence that says the command failed and gives its exit code.',
].join('\n');

const HELP = `Usage: T3_TOKEN=... node scripts/t3-record.mjs --out <new file.json> [--project-dir <new empty dir>] [--full-access]

Issue a 30-minute token yourself, run, then forget it:
  export T3_TOKEN="$(~/.t3/bin/t3 auth session issue --scope orchestration:read --scope orchestration:operate --ttl 30m --label board-record --token-only)"
  node scripts/t3-record.mjs --out "$HOME/t3-record-$(date +%Y%m%d-%H%M).json"
  unset T3_TOKEN

By default T3 asks you to approve each of the two commands in the T3 app (runtime mode approval-required).
--full-access   run the commands without approval. Use it with care: the agent T3 starts may load your own
                Claude settings and instructions, so it may do more than the prompt says.

Environment: T3_BASE_URL (default ${BASE}), T3_INSTANCE (claudeAgent), T3_MODEL (claude-haiku-5-5).`;

const arg = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const say = (...parts) => console.log('[t3-record]', ...parts);

/** The runtime mode from the command line: approval unless `--full-access` is given. */
export function runtimeModeFrom(argv) {
  return argv.includes('--full-access') ? 'full-access' : 'approval-required';
}

/**
 * Why `--out` cannot be written, or null. Checked before the live run, so a bad path never costs a turn.
 */
export function outPathProblem(outPath) {
  if (existsSync(outPath)) return `${outPath} exists; give a new file name`;
  const parent = path.dirname(outPath);
  try {
    if (!statSync(parent).isDirectory()) return `${parent} is not a folder`;
    accessSync(parent, constants.W_OK);
  } catch {
    return `the folder ${parent} does not exist or cannot be written`;
  }
  return null;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces every secret or personal string in a serialized text. Each entry is
 * `[value, placeholder]` (replaced anywhere, values of 4 characters or more) or
 * `[value, placeholder, 'word']` (replaced as a whole word, 2 characters or more: a user name or
 * a host name, so a short name never cuts another word). Longest values first.
 */
export function redactor(secrets) {
  const pairs = secrets
    .filter(([value, , mode]) => typeof value === 'string' && value.length >= (mode === 'word' ? 2 : 4))
    .sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let out = text;
    for (const [value, placeholder, mode] of pairs) {
      out =
        mode === 'word'
          ? out.replace(new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(value)}(?![A-Za-z0-9_-])`, 'gu'), placeholder)
          : out.split(value).join(placeholder);
    }
    return out;
  };
}

/** The personal strings of this machine and run: paths (with their /private realpath form), user and host. */
export function personalSecrets(root) {
  const realpath = (value) => {
    try {
      return realpathSync(value);
    } catch {
      return value;
    }
  };
  let user;
  try {
    user = userInfo().username;
  } catch {
    user = undefined;
  }
  const host = hostname();
  return [
    [realpath(root), '<scratch>'],
    [root, '<scratch>'],
    [realpath(homedir()), '<home>'],
    [homedir(), '<home>'],
    [host, '<host>', 'word'],
    [host.split('.')[0], '<host>', 'word'],
    [user, '<user>', 'word'],
  ];
}

async function http(method, route, token) {
  const headers = { origin: ORIGIN, accept: 'application/json', 'x-t3-orchestration-protocol': String(PROTOCOL) };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(new URL(route, BASE), { method, headers, signal: AbortSignal.timeout(10_000) });
  let json;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  return { status: response.status, json };
}

const withTimeout = (promise, ms, what) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} got no answer within ${ms / 1000} s`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(HELP);
    return;
  }
  const token = process.env.T3_TOKEN;
  if (!token) {
    console.error('T3_TOKEN is not set.\n\n' + HELP);
    process.exitCode = 2;
    return;
  }
  const out = arg('--out');
  if (!out) {
    console.error('--out <new file.json> is required.\n\n' + HELP);
    process.exitCode = 2;
    return;
  }
  const outPath = path.resolve(out);
  // Checked before anything reaches T3.
  const problem = outPathProblem(outPath);
  if (problem) throw new Error(problem);
  const given = arg('--project-dir');
  const root = given ? path.resolve(given) : mkdtempSync(path.join(tmpdir(), 't3-record-'));
  mkdirSync(root, { recursive: true });
  if (readdirSync(root).length > 0) throw new Error('the project folder is not empty; use a new folder');
  const instanceId = process.env.T3_INSTANCE ?? 'claudeAgent';
  const model = process.env.T3_MODEL ?? 'claude-haiku-5-5';
  const runtimeMode = runtimeModeFrom(process.argv);
  say(
    runtimeMode === 'full-access'
      ? 'runtime mode full-access: the commands run without approval'
      : 'runtime mode approval-required: approve each command in the T3 app',
  );

  const meta = await http('GET', '/.well-known/t3/environment');
  const session = await http('GET', '/api/auth/session', token);
  say('token accepted:', session.json?.authenticated === true, 'scopes:', session.json?.scopes ?? []);
  if (session.json?.authenticated !== true) throw new Error(`T3 refused the token (${session.status})`);
  const ticket = await http('POST', '/api/auth/websocket-ticket/rpc', token);
  if (ticket.status !== 200 || typeof ticket.json?.ticket !== 'string') throw new Error(`no websocket ticket (${ticket.status})`);

  const redact = redactor([
    [token, '<redacted:token>'],
    [ticket.json.ticket, '<redacted:ws-ticket>'],
    ...personalSecrets(root),
  ]);
  const started = Date.now();
  const frames = [];
  let outcome = 'not started';
  const record = (dir, text) => {
    let frame;
    try {
      frame = JSON.parse(redact(text));
    } catch {
      frame = { unparsed: redact(text).slice(0, 2_000) };
    }
    frames.push({ t: Date.now() - started, dir, frame });
  };
  const writeFile = () => {
    const file = {
      recordedAt: new Date().toISOString(),
      purpose: 'Board ticket 530: raw T3 Code websocket frames of one scratch turn, for adapter fixtures.',
      t3: {
        baseUrl: BASE,
        serverVersion: meta.json?.serverVersion ?? null,
        orchestrationProtocolVersion: meta.json?.orchestrationProtocolVersion ?? null,
      },
      model: { instanceId, model },
      runtimeMode,
      prompt: RECORD_PROMPT,
      outcome: redact(outcome),
      redacted: ['<redacted:token>', '<redacted:ws-ticket>', '<scratch>', '<home>', '<user>', '<host>'],
      frames,
    };
    // A last pass over the whole file: no secret may survive in any field.
    const text = redact(JSON.stringify(file, null, 2));
    if (text.includes(token) || text.includes(ticket.json.ticket)) throw new Error('redaction failed; nothing written');
    writeFileSync(outPath, text + '\n', { mode: 0o600, flag: 'wx' });
    say(`run ${outcome}; ${frames.length} frames written to ${outPath}`);
  };

  const url = new URL('/ws', BASE.replace(/^http/u, 'ws'));
  url.searchParams.set('orchestrationProtocol', String(PROTOCOL));
  url.searchParams.set('wsTicket', ticket.json.ticket);
  const socket = new WebSocket(url.href);
  const pending = new Map();
  let nextId = 1;
  const send = (frame) => {
    const text = JSON.stringify(frame);
    record('out', text);
    socket.send(text);
  };
  const call = (tag, payload, onChunk) => {
    const id = String(nextId++);
    const done = new Promise((resolve, reject) => pending.set(id, { resolve, reject, onChunk }));
    send({ _tag: 'Request', id, tag, payload, headers: [] });
    return { id, done };
  };
  try {
    await withTimeout(
      new Promise((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error('the websocket was refused'));
      }),
      CALL_TIMEOUT_MS,
      'the websocket',
    );
    socket.onclose = (event) => {
      for (const entry of pending.values()) entry.reject(new Error(`socket closed (${event.code})`));
      pending.clear();
    };
    socket.onmessage = (event) => {
      const text = String(event.data);
      record('in', text);
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      for (const frame of Array.isArray(parsed) ? parsed : [parsed]) {
        if (frame?._tag === 'Ping') {
          send({ _tag: 'Pong' });
          continue;
        }
        const entry = pending.get(String(frame?.requestId));
        if (!entry) continue;
        if (frame._tag === 'Chunk') {
          try {
            for (const value of frame.values ?? []) entry.onChunk?.(value);
          } catch {
            // A value this script cannot read is still in the file; the stream goes on.
          } finally {
            send({ _tag: 'Ack', requestId: frame.requestId });
          }
        } else if (frame._tag === 'Exit' || frame._tag === 'Defect') {
          pending.delete(String(frame.requestId));
          if (frame._tag === 'Exit' && frame.exit?._tag === 'Success') entry.resolve(frame.exit.value);
          else entry.reject(new Error(`T3 answered ${frame._tag} to a call`));
        }
      }
    };

    const projectId = randomUUID();
    outcome = 'stopped at project.create';
    const project = await withTimeout(
      call('projects.mutate', { type: 'project.create', commandId: randomUUID(), projectId, title: 'board-record', workspaceRoot: root }).done,
      CALL_TIMEOUT_MS,
      'project.create',
    );
    outcome = 'stopped at launchThread';
    const launch = await withTimeout(
      call('orchestration.launchThread', {
        commandId: randomUUID(),
        projectId: project?.id ?? projectId,
        title: 'board record',
        modelSelection: { instanceId, model },
        runtimeMode,
        interactionMode: 'default',
        workspaceStrategy: { type: 'root' },
        initialMessage: { text: RECORD_PROMPT, attachments: [] },
      }).done,
      CALL_TIMEOUT_MS,
      'launchThread',
    );
    const threadId = launch?.threadId;
    if (typeof threadId !== 'string') throw new Error('T3 gave no thread id');
    say('new scratch thread started; recording its stream');

    outcome = 'timeout';
    let subscriptionId;
    await new Promise((resolve) => {
      const limit = setTimeout(resolve, MAX_WAIT_MS);
      const subscription = call('orchestration.subscribeThread', { threadId }, (item) => {
        const event = item?.kind === 'event' ? item.event : undefined;
        if (event?.type === 'run.updated' && SETTLED.has(event.payload?.status)) {
          outcome = event.payload.status;
          clearTimeout(limit);
          // Keep the trailing events (checkpoint, node) of the settled run.
          setTimeout(resolve, SETTLE_TAIL_MS);
        }
      });
      subscriptionId = subscription.id;
      subscription.done.then(resolve, (error) => {
        outcome = `stream ended: ${error.message}`;
        clearTimeout(limit);
        resolve();
      });
    });
    if (subscriptionId && socket.readyState === WebSocket.OPEN) send({ _tag: 'Interrupt', requestId: subscriptionId });
  } catch (error) {
    outcome = `${outcome}: ${error instanceof Error ? error.message : 'unknown error'}`;
    process.exitCode = 1;
  } finally {
    try {
      socket.close();
    } catch {
      // Never opened.
    }
    // The frames recorded so far are written whatever happened.
    writeFile();
  }
  say('the scratch project and thread stay in T3; remove them in the T3 app when you want.');
}

// Runs only as a command; a test may import the helpers without starting anything.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Fixed words plus the error's own message; no message here holds the token or the ticket.
    console.error('[t3-record] stopped:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  });
}
