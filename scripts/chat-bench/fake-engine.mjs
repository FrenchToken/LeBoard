#!/usr/bin/env node
/*
 * #335: a fake native engine for the Board's real Claude driver (`runClaudeChat`, through the Agent SDK). It speaks the
 * SDK's stream-json protocol on stdin and stdout, as `claude --resume <id>` does: it answers each control request, and
 * for each user message it appends the user row to the conversation file, streams a reply token by token, runs one
 * tool step, appends the reply row, then ends the turn. No model, no network, no real home.
 *
 * FAKE_ENGINE_LOG: one JSON line per event (spawn with the writers it saw alive, the user text, the end).
 * FAKE_ENGINE_TOKEN_MS: the gap between two tokens (default 120). FAKE_ENGINE_TOKENS: how many (default 12).
 * Its file name never names an engine: the bench guard fails a round on any process that does.
 */
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
/** `--name value` or `--name=value`, as the SDK writes it. */
const arg = name => { const at = args.indexOf(name); if (at >= 0) return args[at + 1]; const joined = args.find(item => item.startsWith(`${name}=`)); return joined ? joined.slice(name.length + 1) : null; };
const id = arg('--resume') ?? arg('--session-id') ?? randomUUID();
const model = arg('--model') ?? 'synthetic-model';
const home = process.env.HOME;
const log = process.env.FAKE_ENGINE_LOG;
const tokenMs = Number(process.env.FAKE_ENGINE_TOKEN_MS ?? 120), tokens = Number(process.env.FAKE_ENGINE_TOKENS ?? 12);
const record = value => { if (log) appendFileSync(log, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...value })}\n`); };
const write = value => process.stdout.write(`${JSON.stringify(value)}\n`);

/** The conversation file, under the bench's own home. */
function transcript() {
  const root = join(home, '.claude/projects');
  for (const folder of readdirSync(root)) {
    const path = join(root, folder, `${id}.jsonl`);
    try { readFileSync(path, { flag: 'r' }); return path; } catch { /* Another folder. */ }
  }
  return null;
}
/** Every other live process that its presence file names as a holder of this conversation: there must be none. */
function otherWriters() {
  const folder = join(home, '.claude/sessions');
  let names = [];
  try { names = readdirSync(folder); } catch { return []; }
  return names.flatMap(name => {
    try {
      const file = JSON.parse(readFileSync(join(folder, name), 'utf8'));
      if (file.sessionId !== id || file.pid === process.pid) return [];
      process.kill(file.pid, 0);
      return [file.pid];
    } catch { return []; }
  });
}
const path = transcript();
const cwd = process.cwd();
record({ kind: 'spawn', id, model, effort: arg('--effort'), args, writers: otherWriters(), transcript: path });
const row = value => { if (path) appendFileSync(path, `${JSON.stringify({ uuid: randomUUID(), sessionId: id, timestamp: new Date().toISOString(), cwd, ...value })}\n`); };
const sleep = ms => new Promise(done => setTimeout(done, ms));

let busy = Promise.resolve();
async function turn(message) {
  const content = message.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '';
  // What Claude Code writes for a message typed in its own composer: a plain user row with the text, nothing around it.
  row({ type: 'user', message: { role: 'user', content: text } });
  record({ kind: 'user', text, writers: otherWriters() });
  write({ type: 'system', subtype: 'init', session_id: id, model, permissionMode: 'default', cwd, tools: [], mcp_servers: [], uuid: randomUUID() });
  const messageId = `msg_${randomUUID()}`;
  let reply = '';
  const delta = piece => { reply += piece; write({ type: 'stream_event', session_id: id, uuid: randomUUID(), parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } }); };
  write({ type: 'stream_event', session_id: id, uuid: randomUUID(), parent_tool_use_id: null, event: { type: 'message_start', message: { id: messageId, model } } });
  for (let index = 0; index < tokens; index += 1) {
    delta(`token${index} `);
    if (index === Math.floor(tokens / 2)) {
      const use = `toolu_${randomUUID()}`;
      write({ type: 'assistant', session_id: id, uuid: randomUUID(), parent_tool_use_id: null, message: { id: `${messageId}-tool`, role: 'assistant', model, content: [{ type: 'tool_use', id: use, name: 'Read', input: { file_path: 'src/widgets/ledger.ts' } }] } });
      write({ type: 'user', session_id: id, uuid: randomUUID(), parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'export const ledger = 1;' }] } });
    }
    await sleep(tokenMs);
  }
  reply = `${reply}done.`;
  write({ type: 'assistant', session_id: id, uuid: randomUUID(), parent_tool_use_id: null, message: { id: messageId, role: 'assistant', model, stop_reason: 'end_turn', content: [{ type: 'text', text: reply }] } });
  row({ type: 'assistant', message: { id: messageId, role: 'assistant', model, stop_reason: 'end_turn', content: [{ type: 'text', text: reply }] } });
  write({ type: 'result', subtype: 'success', is_error: false, session_id: id, result: reply, total_cost_usd: 0, duration_ms: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, uuid: randomUUID() });
  record({ kind: 'end', reply });
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'control_request') {
    record({ kind: 'control', subtype: message.request?.subtype });
    const response = message.request?.subtype === 'initialize' ? { commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], models: [], account: {} } : {};
    write({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    if (message.request?.subtype === 'interrupt') { record({ kind: 'interrupt' }); process.exit(0); }
    return;
  }
  if (message.type === 'user') busy = busy.then(() => turn(message));
}).on('close', () => { void busy.then(() => process.exit(0)); });
