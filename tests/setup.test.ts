import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { ConfigSchema, configuredLearningRoot, configuredMemoryRoot, configuredTimezone } from '../server/config';
import { INPUT_TOOL_NAMES } from '../scripts/install-input-tools.mjs';
import { withinRoot } from '../server/native-sessions';
import { SourceLibrary } from '../server/sources';
import { sharedTeachingMethod } from '../server/learning-method';

const repo = resolve('.');
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'board-setup-')), home = join(base, 'home'), data = join(home, 'data'), bin = join(home, 'tools');
  mkdirSync(bin, { recursive: true }); mkdirSync(data, { recursive: true }); mkdirSync(join(home, 'tmp'));
  // This PATH deliberately has neither Claude nor Codex, and cannot launch a service.
  for (const name of ['node', 'npm', 'git', 'dirname', 'uname', 'sh']) {
    const found = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
    assert.ok(found); symlinkSync(found, join(bin, name));
  }
  const env = { ...process.env, HOME: home, MASTER_BOARD_DATA_DIR: data, TMPDIR: join(home, 'tmp'), PATH: bin,
    npm_config_cache: join(home, '.npm'), npm_config_update_notifier: 'false', npm_config_logs_max: '0', PYTHONDONTWRITEBYTECODE: '1' };
  const run = (args: string[] = [], cwd = repo) => spawnSync(process.execPath, ['--import', 'tsx', join(cwd, 'scripts/setup.mjs'), ...args], { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const clean = () => rmSync(base, { recursive: true, force: true });
  return { base, home, data, bin, env, run, clean };
}
function snapshot(dir: string): unknown {
  if (!existsSync(dir)) return null;
  return readdirSync(dir).sort().map(name => {
    const file = join(dir, name), stat = lstatSync(file);
    return [name, stat.isSymbolicLink() ? readlinkSync(file) : stat.isDirectory() ? snapshot(file) : [readFileSync(file, 'base64'), stat.mtimeMs]];
  });
}

test('setup works without Codex, preserves Claude settings and is idempotent', () => {
  const f = fixture();
  try {
    mkdirSync(join(f.home, '.claude'));
    writeFileSync(join(f.home, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Read'], deny: ['Bash'] }, language: 'en' }));
    writeFileSync(join(f.home, '.claude.json'), JSON.stringify({ keep: true, mcpServers: { another: { command: 'other' } } }));
    const first = f.run(); assert.equal(first.status, 0, first.stderr);
    assert.equal(existsSync(join(f.home, '.codex')), false);
    const settings = JSON.parse(readFileSync(join(f.home, '.claude/settings.json'), 'utf8'));
    assert.deepEqual(settings.permissions.deny, ['Bash']); assert.equal(settings.language, 'en');
    assert.ok(settings.permissions.allow.includes('Read'));
    const config = JSON.parse(readFileSync(join(f.home, '.claude.json'), 'utf8'));
    assert.equal(config.keep, true); assert.equal(config.mcpServers.another.command, 'other');
    for (const directory of ['templates/skills', 'templates/learning/skills', 'skills']) {
      for (const entry of readdirSync(join(repo, directory))) {
        if (existsSync(join(repo, directory, entry, 'SKILL.md'))) assert.ok(lstatSync(join(f.home, '.claude/skills', entry)).isSymbolicLink(), entry);
      }
    }
    const before = snapshot(f.home), second = f.run(); assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(snapshot(f.home), before);
  } finally { f.clean(); }
});

test('skill installation preserves existing files, folders and dangling links while linking all other skills', () => {
  const f = fixture();
  try {
    const skills = join(f.home, '.claude/skills'); mkdirSync(skills, { recursive: true });
    writeFileSync(join(skills, 'board-question'), 'user-owned skill');
    mkdirSync(join(skills, 'teach-while-building'));
    symlinkSync('/synthetic/missing', join(skills, 'claims-and-notes'));
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(skills, 'board-question'), 'utf8'), 'user-owned skill');
    assert.equal(lstatSync(join(skills, 'teach-while-building')).isDirectory(), true);
    assert.equal(readlinkSync(join(skills, 'claims-and-notes')), '/synthetic/missing');
    assert.equal(lstatSync(join(skills, 'review-learning-system')).isSymbolicLink(), true);
    const before = snapshot(f.home); assert.equal(f.run().status, 0); assert.deepEqual(snapshot(f.home), before);
  } finally { f.clean(); }
});

test('generic roles permit only their documented course and artifact operations', () => {
  // The repository's own .local/board.sqlite exists on a machine that runs the Board (the main checkout): the test proves the helpers
  // leave it as it was, not that it is absent.
  const boardDb = join(repo, '.local/board.sqlite'), boardDbBefore = existsSync(boardDb) ? [statSync(boardDb).size, statSync(boardDb).mtimeMs] : null;
  const f = fixture();
  try {
    const setup = f.run(); assert.equal(setup.status, 0, setup.stderr);
    const learning = join(f.home, 'Regie/learning'), tutor = join(learning, 'tutor');
    const allows = (role: string): string[] => JSON.parse(readFileSync(join(learning, role, 'settings.json'), 'utf8')).permissions.allow;
    assert.deepEqual(allows('coach').filter(rule => rule.startsWith('Bash')), [
      'Bash(node ../bin/board-courses *)',
    ]);
    for (const rule of ['Write(../competences.md)', 'Edit(../competences.md)', 'Write(../sessions/**)', 'Edit(../sessions/**)',
      'Bash(node ../bin/board-artifacts register *)']) assert.ok(allows('tutor').includes(rule));
    assert.ok(!allows('tutor').includes('Write(../**)')); assert.ok(!allows('tutor').includes('Bash'));
    const run = (args: string[]) => spawnSync(process.execPath, ['../bin/board-artifacts', ...args], { cwd: tutor, env: f.env, encoding: 'utf8' });
    const topicDir = join(learning, 'knowledge/topics/idempotent-retries');
    assert.equal(existsSync(topicDir), false);
    cpSync(join(repo,'examples/knowledge/topics/idempotent-retries'), topicDir, {recursive:true});
    const manifest = join(learning, 'knowledge/topics/idempotent-retries/artifact.json');
    const content = JSON.parse(readFileSync(manifest, 'utf8'));
    writeFileSync(manifest, JSON.stringify({ ...content, project: 'none', purpose: 'explain', origin: { kind: 'work' } }));
    const registered = run(['register', manifest, '--bundle', dirname(manifest)]);
    assert.equal(registered.status, 0, registered.stderr);
    const listed = run(['list']); assert.equal(listed.status, 0, listed.stderr);
    assert.equal(JSON.parse(listed.stdout).artifacts[0].id, 'idempotent-retries');
    assert.equal(run(['evening']).status, 1);
    assert.deepEqual(existsSync(boardDb) ? [statSync(boardDb).size, statSync(boardDb).mtimeMs] : null, boardDbBefore, 'the helpers never create or change the repository\'s board.sqlite');
  } finally { f.clean(); }
});

test('the Coach helper reads one local course and refuses URLs, paths, methods and extra options', async () => {
  const f = fixture(), calls: string[] = [], document = { id: 'synthetic-course', next: [{ questionId: 'first' }] };
  const server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url}`); response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(document));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    const learning = join(f.home, 'Regie/learning'), runtime = join(learning, 'bin/board-runtime.json');
    writeFileSync(runtime, JSON.stringify({ ...JSON.parse(readFileSync(runtime, 'utf8')), port: (server.address() as AddressInfo).port }));
    const run = (args: string[]) => promisify(execFile)(process.execPath, ['../bin/board-courses', ...args], { cwd: join(learning, 'coach'), env: f.env });
    assert.deepEqual(JSON.parse((await run(['synthetic-course'])).stdout), document);
    for (const args of [[], ['../settings'], ['https://example.com'], ['first', '--request', 'POST'], ['first', 'second']]) {
      await assert.rejects(run(args), /Use board-courses COURSE_ID/);
    }
    assert.deepEqual(calls, ['GET /api/courses/synthetic-course']);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); f.clean(); }
});

test('setup marks a fresh install without reserving values that discovery must fill', () => {
  const f = fixture();
  try {
    assert.equal(f.run(['--prepare']).status, 0);
    const initial = JSON.parse(readFileSync(join(f.data, 'config.json'), 'utf8'));
    assert.deepEqual(initial, {defaultsProfile:'new-user'});
    const inspect = () => {
      const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
        "import {loadRuntime} from './server/config.ts';import {publicBoardSettings} from './server/board-display-settings.ts';process.stdout.write(JSON.stringify(publicBoardSettings(loadRuntime().config)))"],
        {cwd:repo,env:f.env,encoding:'utf8'});
      assert.equal(result.status,0,result.stderr);
      return JSON.parse(result.stdout);
    };
    const display = inspect();
    assert.equal(display.owner,'');assert.deepEqual(display.projects,[]);assert.deepEqual(display.learningAxes.axes,[]);
    const patch = {owner:'Sam',timezone:'Asia/Kolkata',projects:['Sample']};
    const configured = f.run(['config','set',JSON.stringify(patch)]);
    assert.equal(configured.status,0,configured.stderr);
    assert.equal(inspect().owner,'Sam');assert.equal(inspect().timezone,patch.timezone);
    assert.deepEqual(JSON.parse(readFileSync(join(f.data,'config.json'),'utf8')),{...initial,...patch});
  } finally { f.clean(); }
});

test('allow list covers the actual managed and unmanaged MCP tools', () => {
  const f = fixture();
  try {
    assert.equal(f.run().status, 0);
    const credential = join(f.data, 'list-tools.json');
    for (const managed of [undefined, { nativeId: '10000000-0000-4000-8000-000000000001' }]) {
      writeFileSync(credential, JSON.stringify({ url: 'http://127.0.0.1:1', token: '0'.repeat(64), managed }));
      const response = spawnSync(process.execPath, ['scripts/human-input.mjs', '--config', credential], { cwd: repo, env: f.env, encoding: 'utf8', input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' });
      assert.equal(response.status, 0, response.stderr);
      const names = JSON.parse(response.stdout.trim()).result.tools.map((tool: { name: string }) => tool.name);
      const allowed = JSON.parse(readFileSync(join(f.home, '.claude/settings.json'), 'utf8')).permissions.allow;
      for (const name of names) assert.ok(allowed.includes(`mcp__master_board__${name}`), name);
      if (managed) assert.deepEqual([...names].sort(), [...INPUT_TOOL_NAMES].sort());
    }
  } finally { f.clean(); }
});

test('config set validates whole patches and preserves every existing key', () => {
  const f = fixture();
  try {
    const path = join(f.data, 'config.json');
    const initial = { personal: { learningRoot: join(f.home, 'chosen-learning'), memoryRoot: join(f.home, 'chosen-memory') }, sessionRoots: ['/workspace'], owner: 'Existing user' };
    writeFileSync(path, JSON.stringify(initial));
    for (const invalid of [ { owner: 'Another user', language: 'fr' }, { personal: { learningRoot: '/changed' } }, { timezone: 'Invalid/Zone' }, { github: { owner: 'demo', repository: 'bad', project: -1 } }, { personal: { agentsEnabled: 'true' } }, { extra: true }, { personal: { extra: true } }, { bridge: { command: 'bridge', serverUrl: 'https://example.com' } } ]) {
      const before = readFileSync(path, 'utf8'); const result = f.run(['config', 'set', JSON.stringify(invalid)]);
      assert.equal(result.status, 1); assert.equal(readFileSync(path, 'utf8'), before);
    }
    const next = { language: 'en', timezone: 'Pacific/Auckland', github: { owner: 'demo', repository: 'demo/project' }, personal: { agentsEnabled: true } };
    const result = f.run(['config', 'set', JSON.stringify(next)]); assert.equal(result.status, 0, result.stderr);
    const actual = JSON.parse(readFileSync(path, 'utf8'));
    assert.deepEqual(actual.personal, { ...initial.personal, agentsEnabled: true }); assert.equal(actual.owner, initial.owner); assert.deepEqual(actual.sessionRoots, initial.sessionRoots);
    const before = statSync(path).mtimeMs; assert.equal(f.run(['config', 'set', JSON.stringify(next)]).status, 0); assert.equal(statSync(path).mtimeMs, before);
    assert.equal(f.run(['config', 'set', 'projects', '["Sample"]']).status, 0);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).projects, ['Sample']);
  } finally { f.clean(); }
});

test('template seeding uses explicit roots and preserves existing role files', () => {
  const f = fixture();
  try {
    const learning = join(f.home, 'custom-learning'), memory = join(f.home, 'custom-memory');
    mkdirSync(join(learning, 'coach'), { recursive: true });
    writeFileSync(join(learning, 'coach/CLAUDE.md'), 'Keep this existing role.');
    writeFileSync(join(f.data, 'config.json'), JSON.stringify({ personal: { learningRoot: learning, memoryRoot: memory } }));
    assert.equal(f.run().status, 0);
    assert.equal(readFileSync(join(learning, 'coach/CLAUDE.md'), 'utf8'), 'Keep this existing role.');
    assert.ok(existsSync(join(memory, 'MEMORY.md'))); assert.equal(existsSync(join(f.home, 'Regie')), false);
  } finally { f.clean(); }
});

test('config defaults use Regie roots, the system zone and unrestricted native history', async () => {
  const runtime = { home: '/synthetic', config: ConfigSchema.parse({}) };
  assert.equal(configuredLearningRoot(runtime), '/synthetic/Regie/learning'); assert.equal(configuredMemoryRoot(runtime), '/synthetic/Regie/memory');
  assert.equal(configuredTimezone(runtime.config), Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(withinRoot('/other/project', runtime.config.sessionRoots), false);
  assert.equal(withinRoot('/other/project', ['/selected']), false);
  assert.equal(ConfigSchema.parse({ github: { owner: 'demo', repository: 'demo/project' } }).github?.project, undefined);
  const f = fixture();
  try {
    assert.equal(f.run().status, 0);
    const method = await sharedTeachingMethod({ home: f.home, config: ConfigSchema.parse({}) });
    assert.match(method, /actual attempt/);
  } finally { f.clean(); }
});

test('installer no-service/no-agent builds in a temporary HOME and never invokes native services or agents', { timeout: 120_000 }, async () => {
  const f = fixture(), checkout = join(f.home, 'checkout');
  const fakeT3Bin = join(f.home, '.t3', 'bin');
  const fakeT3 = join(fakeT3Bin, 't3');
  const validToken = 'setup-test-t3-token';
  const t3Server = createServer((req, res) => {
    if (req.url === '/api/auth/session') {
      const ok = req.headers.authorization === `Bearer ${validToken}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        authenticated: ok,
        scopes: ok ? ['orchestration:read', 'orchestration:operate', 'diagnostics:read', 'providers:manage'] : [],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>(resolve => t3Server.listen(0, '127.0.0.1', resolve));
  const t3Port = (t3Server.address() as { port: number }).port;
  try {
    mkdirSync(fakeT3Bin, { recursive: true });
    writeFileSync(fakeT3, `#!/bin/sh\necho "${validToken}"\n`, { mode: 0o755 });
    cpSync(repo, checkout, { recursive: true, filter: path => !['.git', '.worktrees', 'node_modules', '.local', 'dist'].includes(path.slice(repo.length + 1).split('/')[0]) });
    // Keep the dependency container inside HOME so Vite's temporary config also stays there.
    // The dependencies are found like any import: a worktree under the main checkout has no node_modules of its own.
    const modules = dirname(dirname(createRequire(import.meta.url).resolve('tsx/package.json')));
    mkdirSync(join(checkout, 'node_modules'));
    for (const name of readdirSync(modules).filter(name => !name.startsWith('.vite'))) symlinkSync(join(modules, name), join(checkout, 'node_modules', name));
    const canary = join(f.base, 'outside-home'); writeFileSync(canary, 'unchanged');
    const outsideBefore = statSync(canary);
    const before = snapshot(join(repo, '.local')), gitBefore = readFileSync(join(repo, 'package.json'), 'utf8');
    const sandbox = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
    const profile = `(version 1)(allow default)(deny file-write* (require-not (subpath ${JSON.stringify(realpathSync(f.home))})))(allow file-write-data (literal "/dev/null"))`;
    const installer = ['/bin/sh', './install.sh', '--non-interactive', '--no-service', '--no-agent', '--no-launch'];
    const env = {
      ...f.env,
      T3_SKIP_SYSTEM_APPS: '1',
      T3_DISABLE_KEYCHAIN: '1',
      T3_CLI_PATH: fakeT3,
      T3_BASE_URL: `http://127.0.0.1:${t3Port}`,
    };
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
      const child = spawn(sandbox ? '/usr/bin/sandbox-exec' : installer[0], sandbox ? ['-p', profile, ...installer] : installer.slice(1), { cwd: checkout, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
      child.on('close', status => resolve({ status, stdout, stderr }));
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(existsSync(join(checkout, 'dist/index.html'))); assert.ok(existsSync(join(f.home, 'Regie/learning/coach/CLAUDE.md')));
    assert.equal(existsSync(join(f.home, 'Library/LaunchAgents')), false);
    assert.equal(existsSync(join(f.home, '.codex')), false);
    assert.equal(readFileSync(canary, 'utf8'), 'unchanged'); assert.equal(statSync(canary).mtimeMs, outsideBefore.mtimeMs);
    assert.deepEqual(snapshot(join(repo, '.local')), before); assert.equal(readFileSync(join(repo, 'package.json'), 'utf8'), gitBefore);
  } finally {
    t3Server.close();
    f.clean();
  }
});

test('generic ingest stores a readable source and deduplicates repeated versions', async () => {
  const f = fixture();
  try {
    assert.equal(f.run().status, 0);
    const root = join(f.home, 'Regie/learning'), script = join(root, 'bin/ingest.py'), input = join(f.home, 'source.md');
    const library = new SourceLibrary(() => root), seeded = library.list().metas.map(meta => meta.id);
    writeFileSync(input, '# Synthetic source\n\nA short source with enough text to exercise the generic source storage contract.\n');
    const args = [script, 'add', '--url', 'https://example.com/source', '--title', 'Synthetic source', '--kind', 'article', '--file', input];
    const run = () => spawnSync('python3', args, { env: { ...f.env, PATH: process.env.PATH }, encoding: 'utf8' });
    const first = run(); assert.equal(first.status, 0, first.stderr); const receipt = JSON.parse(first.stdout);
    assert.deepEqual(receipt.added, ['version']);
    const second = run(); assert.equal(second.status, 0, second.stderr); assert.deepEqual(JSON.parse(second.stdout).added, []);
    assert.equal(library.list().metas.length, seeded.length + 1);
    assert.ok(seeded.every(id => library.list().metas.some(meta => meta.id === id)));
    assert.equal(library.meta(receipt.id).versions.length, 1); assert.ok(library.version(library.meta(receipt.id)).blocks?.length);
  } finally { f.clean(); }
});

test('optional Codex receives every approval once and preserves unrelated TOML', () => {
  const f = fixture();
  try {
    const stub = `#!${process.execPath}
const fs=require('node:fs'),p=require('node:path'),home=process.env.HOME,args=process.argv.slice(2),state=p.join(home,'codex-server.json');
if(args[0]==='--version'){console.log('codex synthetic');process.exit(0);}
if(args[1]==='get'){if(!fs.existsSync(state))process.exit(1);console.log(fs.readFileSync(state,'utf8'));process.exit(0);}
if(args[1]==='add'){const i=args.indexOf('--');fs.mkdirSync(p.join(home,'.codex'),{recursive:true});fs.appendFileSync(p.join(home,'.codex/config.toml'),'\\n[mcp_servers.master_board]\\ncommand = "node"\\n');fs.writeFileSync(state,JSON.stringify({transport:{command:args[i+1],args:args.slice(i+2)}}));process.exit(0);}
process.exit(2);`;
    writeFileSync(join(f.bin, 'codex'), stub, { mode: 0o700 });
    mkdirSync(join(f.home, '.codex')); writeFileSync(join(f.home, '.codex/config.toml'), 'model = "synthetic-model"\n');
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    const toml = readFileSync(join(f.home, '.codex/config.toml'), 'utf8'); assert.match(toml, /model = "synthetic-model"/);
    for (const name of INPUT_TOOL_NAMES) assert.equal(toml.split(`[mcp_servers.master_board.tools.${name}]`).length, 2);
    const backupDirectory = join(f.data, 'setup-backups');
    const backupFiles = readdirSync(backupDirectory, { recursive: true }).map(String).filter(name => name.endsWith('_config.toml'));
    assert.ok(backupFiles.some(name => readFileSync(join(backupDirectory, name), 'utf8') === 'model = \"synthetic-model\"\n'));
    const before = snapshot(f.home); assert.equal(f.run().status, 0); assert.deepEqual(snapshot(f.home), before);
  } finally { f.clean(); }
});

test('conflicting MCP config fails before changing Claude settings', () => {
  const f = fixture();
  try {
    mkdirSync(join(f.home, '.claude')); const settingsPath = join(f.home, '.claude/settings.json');
    writeFileSync(settingsPath, '{"permissions":{"allow":["Read"]}}');
    const original = readFileSync(settingsPath, 'utf8');
    writeFileSync(join(f.home, '.claude.json'), JSON.stringify({ mcpServers: { master_board: { command: 'different', args: [] } } }));
    assert.equal(f.run().status, 1); assert.equal(readFileSync(settingsPath, 'utf8'), original);
    assert.equal(existsSync(join(f.data, 'input-tool.json')), false);
  } finally { f.clean(); }
});

test('Python policy helpers resolve the same explicit roots as the server', () => {
  const f = fixture();
  try {
    const config = { personal: { learningRoot: join(f.home, 'selected-learning'), memoryRoot: join(f.home, 'selected-memory') } };
    writeFileSync(join(f.data, 'config.json'), JSON.stringify(config));
    const result = spawnSync('python3', ['-c', 'import importlib.util,json,os;from pathlib import Path;s=importlib.util.spec_from_file_location("paths","scripts/board-paths.py");m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps([str(p) for p in m.personal_roots(Path(os.environ["HOME"]))]))'], { cwd: repo, env: { ...f.env, PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [config.personal.learningRoot, config.personal.memoryRoot]);
  } finally { f.clean(); }
});

test('empty session roots discover native history outside the default project folders', async () => {
  const f = fixture();
  try {
    const id = '10000000-0000-4000-8000-000000000001', folder = join(f.home, '.claude/projects/example');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, id + '.jsonl'), JSON.stringify({ type: 'user', sessionId: id, cwd: '/outside/projects', timestamp: '2026-11-08T10:00:00Z', message: { role: 'user', content: 'Synthetic work' } }) + '\n');
    const { NativeSessions } = await import('../server/native-sessions');
    const native = new NativeSessions({ home: f.home, dataDir: f.data, port: 0, demo: false, config: ConfigSchema.parse({}) }, { read: async () => ({ records: [], sources: [] }) } as never);
    assert.ok((await native.list()).some(session => session.nativeId === id));
  } finally { f.clean(); }
});
