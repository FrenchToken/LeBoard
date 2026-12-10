import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { LiveRoleHost, selectRoleDriver, liveCommand } from '../server/personal-agent-live';
import { claudeTaskCommand, roleBuiltinTools, runClaudeTask, runPersonalAgent, type ClaudeTaskInput } from '../server/personal-agent-native';
import { compactCommand } from '../server/role-compaction';
import { companionCommand } from '../server/companion-native';
import type { PersonalRole } from '../shared/personal-agents';

// #357: Board-run Coach and Tutor turns load skills. Other runs keep skills and slash commands off.
const FAKE = resolve('tests/fixtures/fake-claude-stream.cjs');
const FLAG = '--disable-slash-commands';
type Row = { pid: number; kind: string; args?: string[]; content?: string };

function setup(live: boolean, allow: string[] = ['Read', 'Skill']) {
  const root = mkdtempSync(join(tmpdir(), 'role-skills-')), bin = join(root, 'bin'), coach = join(root, 'coach'), log = join(root, 'calls.jsonl');
  mkdirSync(bin); mkdirSync(coach);
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}\nrequire(${JSON.stringify(FAKE)});\n`); chmodSync(join(bin, 'claude'), 0o755);
  writeFileSync(join(coach, 'CLAUDE.md'), 'Synthetic coach');
  writeFileSync(join(coach, 'settings.json'), JSON.stringify({ permissions: { allow, defaultMode: 'dontAsk' } }));
  const old = { path: process.env.PATH, log: process.env.FAKE_CLAUDE_LOG };
  process.env.PATH = bin + ':' + old.path; process.env.FAKE_CLAUDE_LOG = log;
  const store = new BoardStore(':memory:'); let roles!: PersonalAgentRuntime;
  const host = new LiveRoleHost({ stateDir: join(root, 'data'), onPeerTurn: (role, turn) => roles.recordPeerTurn(role, turn) });
  const liveRoles = new Set<PersonalRole>(live ? ['coach'] : []);
  roles = new PersonalAgentRuntime(store.db, [{ role: 'coach', directory: coach }], selectRoleDriver(liveRoles, host, runPersonalAgent), {
    enabled: true, autoPump: false, retryDelaysMs: [0, 0],
    live: { enabled: role => liveRoles.has(role), active: id => host.active(id), started: id => host.started(id), preempt: role => host.preempt(role), release: role => host.release(role), pids: id => host.pids(id), shutdown: () => host.shutdown() } });
  const rows = (): Row[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const cleanup = async () => {
    await roles.shutdown(); store.close();
    for (const [key, value] of [['PATH', old.path], ['FAKE_CLAUDE_LOG', old.log]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(root, { recursive: true, force: true });
  };
  return { root, coach, roles, rows, cleanup };
}
const tools = (args: string[]) => args[args.indexOf('--tools') + 1].split(',');

test('a role wake runs with skills on and the Skill tool; a /clear wake reaches stdin as plain text', async () => {
  const t = setup(false);
  try {
    t.roles.enqueue('coach', { type: 'evidence', source: 'test', key: 'clear', payload: { note: '/clear the conversation, then /compact' } });
    await t.roles.pump('coach');
    const [spawn] = t.rows().filter(r => r.kind === 'spawn'), [user] = t.rows().filter(r => r.kind === 'user');
    assert.ok(!spawn.args!.includes('--input-format'), 'a one-shot wake');
    assert.equal(spawn.args!.includes(FLAG), false);
    assert.deepEqual(tools(spawn.args!), ['Read', 'Skill']);
    assert.ok(user.content!.startsWith('<task-notification>\n'), 'the CLI never sees a leading slash');
    assert.match(user.content!, /\/clear the conversation/);
    assert.deepEqual(t.roles.snapshot('coach').runs.map(r => r.status), ['completed']);
  } finally { await t.cleanup(); }
});

test('a prompt that is itself /clear is still wrapped before it reaches the CLI', async () => {
  const t = setup(false);
  try {
    const input: ClaudeTaskInput = { directory: t.coach, nativeId: randomUUID(), model: 'claude-opus-5-5', prompt: '/clear everything', signal: new AbortController().signal,
      maxTimeMs: 30_000, maxBudgetUsd: 1, maxTurns: 3, noTools: false, settingsPath: join(t.coach, 'settings.json'), roleSkills: true };
    await runClaudeTask(input);
    const [spawn] = t.rows().filter(r => r.kind === 'spawn'), [user] = t.rows().filter(r => r.kind === 'user');
    assert.equal(spawn.args!.includes(FLAG), false);
    assert.equal(user.content, '<task-notification>\n/clear everything\n</task-notification>');
  } finally { await t.cleanup(); }
});

test('a live role turn runs with skills on and the Skill tool; typed /clear text stays inside the envelope', async () => {
  const t = setup(true);
  try {
    t.roles.humanMessage('coach', { requestId: randomUUID(), text: '/clear' });
    await t.roles.pump('coach');
    const [spawn] = t.rows().filter(r => r.kind === 'spawn'), [user] = t.rows().filter(r => r.kind === 'user');
    assert.ok(spawn.args!.includes('--input-format'), 'a live process');
    assert.equal(spawn.args!.includes(FLAG), false);
    assert.deepEqual(tools(spawn.args!), ['Read', 'Skill', 'SendMessage', 'ListAgents']);
    assert.ok(user.content!.startsWith('<task-notification>\n'));
    assert.deepEqual(t.roles.snapshot('coach').runs.map(r => r.status), ['completed']);
  } finally { await t.cleanup(); }
});

test('the Skill tool is exposed only when the role file names it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'role-skill-tools-')), path = join(root, 'settings.json');
  try {
    for (const [allow, expected] of [[['Read', 'Skill'], ['Read', 'Skill']], [['Read', 'Skill(synthetic-skill)'], ['Read', 'Skill']], [['Read'], ['Read']]] as const) {
      writeFileSync(path, JSON.stringify({ permissions: { allow } }));
      assert.deepEqual(await roleBuiltinTools(path), expected);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const base = { directory: '/synthetic/role', nativeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', model: 'claude-opus-5-5' as const, prompt: 'Synthetic', signal: new AbortController().signal,
  maxTimeMs: 1000, maxBudgetUsd: 2, maxTurns: 40, settingsPath: '/synthetic/role/settings.json' };

test('isolated, no-tools and companion-channel launches keep skills and slash commands off, unchanged', () => {
  // Pinned from main before #357.
  const isolated = ['-p', '--model', 'claude-opus-5-5', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--name', 'Repair · Synthetic', '--effort', 'medium',
    '--max-budget-usd', '2', '--max-turns', '40', '--permission-mode', 'dontAsk', '--settings', '/synthetic/role/settings.json', FLAG, '--system-prompt-snapshot', 'off',
    '--tools', 'Read,Grep,Glob', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--session-id', base.nativeId];
  const repair = { ...base, noTools: false, isolatedTools: true, effort: 'medium' as const, displayName: 'Repair · Synthetic', builtinTools: ['Read', 'Grep', 'Glob'] };
  assert.deepEqual(claudeTaskCommand(repair), isolated);
  assert.deepEqual(claudeTaskCommand({ ...repair, roleSkills: true }), isolated, 'an isolated run never gets skills');
  const noTools = ['-p', '--model', 'claude-opus-5-5', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--max-budget-usd', '2', '--max-turns', '40',
    '--permission-mode', 'dontAsk', '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', '', '--allowedTools', '', '--setting-sources', '',
    '--settings', '{"disableAllHooks":true,"autoMemoryEnabled":false,"permissions":{"defaultMode":"dontAsk"}}', '--resume', base.nativeId];
  assert.deepEqual(claudeTaskCommand({ ...base, noTools: true, resume: true }), noTools);
  assert.ok(claudeTaskCommand({ ...base, noTools: false, builtinTools: ['Read'] }).includes(FLAG), 'a caller that does not ask for skills keeps them off');
  const channel = companionCommand('claude', null, {}, 'Synthetic', '/synthetic/channel.json', true);
  assert.deepEqual(channel.slice(0, 3), ['-p', '--restricted', FLAG]);
});

test('compaction keeps the flags of a wake, Skill included, so the cache stays valid', () => {
  const wake: ClaudeTaskInput = { ...base, noTools: false, resume: true, limitPolicy: 'native', builtinTools: ['Read', 'Skill'], roleSkills: true };
  const compact = compactCommand({ ...wake, roleSkills: undefined, prompt: '' });
  assert.deepEqual(compact.slice(0, 3), ['-p', '--input-format', 'stream-json']);
  assert.deepEqual([compact[0], ...compact.slice(3)], claudeTaskCommand(wake));
  assert.equal(compact.includes(FLAG), false);
  assert.deepEqual(tools(compact), ['Read', 'Skill']);
  const live = liveCommand({ ...wake, roleSkills: undefined }, null);
  assert.equal(live.includes(FLAG), false, 'a live process is a role: skills on without asking');
});
