import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * A stdio MCP helper keeps its launch environment across /resume and /clear.
 * Claude updates its own PID record when it adopts a session. Read that one record
 * for each call, including when a new native process resumes an older conversation.
 * This selects a transcript; only the server's exact tool-call proof grants access.
 */
export function claudeCallerSession(env = process.env, parentPid = process.ppid) {
  let descriptor;
  try {
    if (!Number.isSafeInteger(parentPid) || parentPid <= 1) throw Error('No native parent');
    descriptor = openSync(join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions', `${parentPid}.json`), constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > 256 * 1024) throw Error('Invalid native process record');
    const record = JSON.parse(readFileSync(descriptor, 'utf8'));
    if (record.pid === parentPid && typeof record.sessionId === 'string' && UUID.test(record.sessionId)) return record.sessionId;
  } catch { /* Older clients and unregistered parents retain the exact-transcript environment path. */ }
  finally { if (descriptor !== undefined) closeSync(descriptor); }
  return env.CLAUDE_CODE_SESSION_ID;
}

/* ───────────── Gemini CLI and Antigravity ───────────── */

const RECENT_MS = 15 * 60_000;
const TAIL_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 200;
/** A Board tool as Gemini CLI or Antigravity names it: `mcp_master_board_<tool>`, `mcp__master_board__<tool>` or the bare tool. */
const GEMINI_TOOL = /^(?:mcp__master_board__|mcp_master_board_)?(board_[a-z_]{1,60})$/;
const unwrap = value => {
  if (typeof value !== 'string' || !/^\s*["{[]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
};
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  : JSON.stringify(value);
/** A call key as the server compares it: only characters a toolUseId may hold. */
export const geminiCallKey = key => String(key).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 160);

/** The Board calls of one Antigravity or Gemini CLI row: `{ tool, input, key }`, newest last. The same rules as the server's. */
export function geminiRowCalls(row) {
  const out = [];
  if (!row || typeof row !== 'object') return out;
  if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && Array.isArray(row.tool_calls) && Number.isInteger(row.step_index)) {
    row.tool_calls.forEach((tc, index) => {
      if (!tc || typeof tc.name !== 'string') return;
      const args = record(unwrap(tc.args)) ?? {};
      let tool, input;
      if (tc.name === 'call_mcp_tool') {
        if (unwrap(args.ServerName) !== 'master_board') return;
        const name = unwrap(args.ToolName);
        tool = typeof name === 'string' ? GEMINI_TOOL.exec(name)?.[1] : undefined;
        input = record(args.Arguments ?? {}) ?? record(unwrap(args.Arguments));
      } else if (/^mcp_/.test(tc.name)) { tool = GEMINI_TOOL.exec(tc.name)?.[1]; input = args; }
      if (tool && input) out.push({ tool, input, key: typeof tc.id === 'string' ? tc.id : `step-${row.step_index}-${index}` });
    });
  } else if (row.type === 'gemini' && Array.isArray(row.toolCalls)) {
    for (const tc of row.toolCalls) {
      const tool = typeof tc?.name === 'string' ? GEMINI_TOOL.exec(tc.name)?.[1] : undefined, input = record(unwrap(tc?.args));
      if (tool && input && typeof tc.id === 'string') out.push({ tool, input, key: tc.id });
    }
  }
  return out;
}

function readBounded(path, from, length) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const buffer = Buffer.alloc(length), read = readSync(descriptor, buffer, 0, length, from);
    return buffer.subarray(0, read).toString('utf8');
  } catch { return ''; } finally { if (descriptor !== undefined) closeSync(descriptor); }
}
const info = path => { try { const s = statSync(path); return s.isFile() ? s : null; } catch { return null; } };
const folders = path => { try { return readdirSync(path, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => join(path, d.name)); } catch { return []; } };
const names = path => { try { return readdirSync(path); } catch { return []; } };
const firstLine = path => { const text = readBounded(path, 0, 64 * 1024), end = text.indexOf('\n'); try { return JSON.parse(end < 0 ? text : text.slice(0, end)); } catch { return null; } };

/** The Board calls in the last bytes of a transcript, newest first. */
function tailCalls(path, size) {
  const text = readBounded(path, Math.max(0, size - TAIL_BYTES), Math.min(size, TAIL_BYTES)), calls = [];
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('board_')) continue;
    let row; try { row = JSON.parse(line); } catch { continue; }
    calls.push(...geminiRowCalls(row).reverse());
  }
  return calls;
}

/** Antigravity conversations written in the last 15 minutes, under every root it uses: `{ id, path, mtime }`. */
function antigravityFiles(env, home, now) {
  const roots = [];
  if (env.GEMINI_HOME) roots.push(env.GEMINI_HOME, join(env.GEMINI_HOME, 'antigravity'), join(env.GEMINI_HOME, 'antigravity-cli'), join(env.GEMINI_HOME, 'antigravity-acp'));
  roots.push(join(home, '.gemini/antigravity-cli'), join(home, '.gemini/antigravity'));
  for (const profile of folders(join(home, '.t3/userdata/providers/antigravity'))) roots.push(join(profile, 'antigravity-acp'));
  const out = [];
  for (const root of [...new Set(roots)]) {
    for (const conversation of folders(join(root, 'brain'))) {
      const id = conversation.slice(conversation.lastIndexOf('/') + 1);
      if (!UUID.test(id)) continue;
      for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
        const path = join(conversation, '.system_generated/logs', name), s = info(path);
        if (s) { if (now - s.mtimeMs <= RECENT_MS) out.push({ id, path, size: s.size, mtime: s.mtimeMs }); break; }
      }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FILES);
}

/** Gemini CLI sessions written in the last 15 minutes, the project of `cwd` first: `{ id, path, mtime }`. */
function geminiCliFiles(home, cwd, now) {
  const tmp = join(home, '.gemini/tmp'), out = [];
  let here = cwd; try { here = realpathSync(cwd); } catch { /* The given folder. */ }
  for (const project of folders(tmp)) {
    let root = readBounded(join(project, '.project_root'), 0, 4096).trim();
    try { root = root && realpathSync(root); } catch { /* The written folder. */ }
    for (const name of names(join(project, 'chats'))) {
      if (!/^session-.*\.jsonl$/.test(name)) continue;
      const path = join(project, 'chats', name), s = info(path);
      if (s && now - s.mtimeMs <= RECENT_MS) out.push({ path, size: s.size, mtime: s.mtimeMs, mine: Boolean(root) && root === here });
    }
  }
  return out.sort((a, b) => Number(b.mine) - Number(a.mine) || b.mtime - a.mtime).slice(0, MAX_FILES)
    .map(file => ({ ...file, id: firstLine(file.path)?.sessionId })).filter(file => typeof file.id === 'string' && UUID.test(file.id));
}

/** Keys this helper already gave to a call: a repeated call with the same arguments never names an older row again. */
const named = new Set();

/**
 * The Gemini CLI or Antigravity conversation that made this tool call, and a toolUseId for it. The conversation comes
 * from the client's `_meta`, else from the environment (`ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_TRAJECTORY_ID`,
 * `GEMINI_SESSION_ID`), else from the recent transcripts on disk: the one holding this exact call first. A found call
 * row is named in the toolUseId (`g<nonce>:<key>`), so the server reads that row first. This only selects a
 * conversation: the server grants attribution only when that conversation's own transcript holds this exact call.
 */
export function geminiCallerSession(env = process.env, options = {}) {
  const meta = options.meta ?? {}, home = options.home ?? homedir(), now = options.now ?? Date.now(), cwd = options.cwd ?? process.cwd();
  const tool = typeof options.tool === 'string' ? GEMINI_TOOL.exec(options.tool)?.[1] : undefined, args = record(options.args) ?? {};
  const pick = (...values) => values.find(value => typeof value === 'string' && UUID.test(value));
  const declared = pick(meta.conversationId, meta.trajectoryId, meta.sessionId);
  const fromEnv = pick(env.ANTIGRAVITY_CONVERSATION_ID, env.ANTIGRAVITY_TRAJECTORY_ID, env.GEMINI_SESSION_ID);
  const cli = env.GEMINI_CLI === '1';
  const antigravity = env.ANTIGRAVITY_AGENT === '1' || Boolean(env.GEMINI_HOME || env.ANTIGRAVITY_CONVERSATION_ID || env.ANTIGRAVITY_TRAJECTORY_ID);
  if (!declared && !fromEnv && !cli && !antigravity && !options.fallback) return undefined;
  let files = [];
  if (!declared && (tool || !fromEnv)) {
    const agy = cli && !antigravity ? [] : antigravityFiles(env, home, now), gem = antigravity && !cli ? [] : geminiCliFiles(home, cwd, now);
    files = (cli ? [...gem, ...agy] : [...agy, ...gem]);
  }
  // This exact call, newest first: same tool and arguments, else the same tool and request or question id.
  const same = input => [input, Object.fromEntries(Object.entries(input).map(([k, v]) => [k, unwrap(v)]))].some(value => canonical(value) === canonical(args));
  const sameId = input => ['requestId', 'questionId'].some(k => typeof args[k] === 'string' && unwrap(input[k]) === args[k]);
  let found;
  if (tool) {
    // A conversation the environment names is read alone while it is recent: another conversation's identical call never stands for it.
    const own = fromEnv ? files.filter(f => f.id.toLowerCase() === fromEnv.toLowerCase()) : [];
    const order = own.length ? own : files;
    for (const test of [same, sameId]) {
      for (const file of order) {
        const call = tailCalls(file.path, file.size).find(c => c.tool === tool && !named.has(`${file.id}:${c.key}`) && test(c.input));
        if (call) { found = { id: file.id, key: call.key }; break; }
      }
      if (found) break;
    }
  }
  const parentSessionId = declared ?? found?.id ?? fromEnv ?? files[0]?.id;
  if (!parentSessionId) return undefined;
  let toolUseId;
  const given = [meta.toolUseId, meta.callId].find(value => typeof value === 'string' && value);
  if (given) toolUseId = geminiCallKey(given);
  else if (found && found.id === parentSessionId) {
    named.add(`${found.id}:${found.key}`);
    if (named.size > 4096) named.delete(named.values().next().value);
    toolUseId = `g${randomBytes(4).toString('hex')}:${geminiCallKey(found.key)}`;
  } else if (meta.progressToken !== undefined && meta.progressToken !== null && String(meta.progressToken)) toolUseId = geminiCallKey(`gemini-${meta.progressToken}`);
  else toolUseId = `gemini-${randomUUID()}`;
  return { parentSessionId: parentSessionId.toLowerCase(), toolUseId };
}
