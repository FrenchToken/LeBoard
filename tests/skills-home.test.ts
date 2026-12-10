import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { checkSkills, findOversizedSkills, MAX_SKILL_CHARS, skillsLine, skillsTable } from '../scripts/skills-home.mjs';
import { findChromium } from '../scripts/chat-bench/cdp';
import { SkillsGuard, skillsGuard } from '../server/skills-guard';
import { runPersonalAgent } from '../server/personal-agent-native';
import { runLivePersonalAgent, type LiveRoleHost } from '../server/personal-agent-live';
import { PersonalAgentError, type PersonalTurnInput } from '../server/personal-agent-runtime';

// Synthetic homes only: a temp HOME, a temp skills home and temp agent folders. Nothing real is read or written.
const repo = resolve('.');
function skill(dir: string, name: string) { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`); }
function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'skills-home-'))), home = join(base, 'home'), store = join(home, 'skills-home');
  const app = join(base, 'app'), templates = join(app, 'templates/learning/skills');
  for (const name of ['alpha', 'shared']) skill(join(store, 'skills'), name);
  for (const name of ['beta', 'shared']) skill(join(store, 'private'), name);
  skill(join(app, 'skills'), 'board-one'); skill(templates, 'generic-one');
  symlinkSync(join(app, 'skills'), join(store, 'board'));
  const claude = join(home, '.claude/skills'), codex = join(home, '.agents/skills');
  for (const dir of [claude, codex]) {
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(store, 'skills/alpha'), join(dir, 'alpha'));
    symlinkSync(join(store, 'private/beta'), join(dir, 'beta'));
    symlinkSync(join(store, 'private/shared'), join(dir, 'shared'));
    symlinkSync(join(store, 'board/board-one'), join(dir, 'board-one'));
    mkdirSync(join(dir, '.trash'));
  }
  mkdirSync(join(claude, 'synced'));
  skill(codex, 'external-pack');
  writeFileSync(join(home, '.agents/.skill-lock.json'), JSON.stringify({ version: 3, skills: { 'external-pack': {} } }));
  const check = () => checkSkills({ home, skillsHome: store, allow: ['synced'] });
  return { base, home, store, app, templates, claude, codex, check, clean: () => rmSync(base, { recursive: true, force: true }) };
}

test('a home where every entry resolves through it passes, lists public twins and allows app-managed entries', async () => {
  const f = fixture();
  try {
    const report = await f.check();
    assert.equal(report.ok, true, skillsTable(report));
    assert.deepEqual(report.counts, { Claude: 4, Codex: 4 });
    assert.deepEqual(report.twins, ['shared']);
    assert.equal(report.rows.find(r => r.name === 'board-one')!.resolves, '<home>/board/board-one');
    assert.equal(report.rows.find(r => r.name === 'synced')!.status, 'allowed');
    assert.equal(report.rows.find(r => r.name === 'external-pack')!.status, 'allowed');
    assert.ok(!report.rows.some(r => r.name === '.trash'));
    assert.equal(skillsLine(report), 'Skills: 4 for Claude, 4 for Codex, all from the home.');
    assert.match(skillsTable(report), /\| shared +\| Claude +\| <home>\/private\/shared +\| public twin +\|/);
  } finally { f.clean(); }
});

test('a template link fails SKILL_GENERIC, a dangling link SKILL_MISSING, a real folder SKILL_OUTSIDE_HOME', async () => {
  const f = fixture();
  try {
    symlinkSync(join(f.templates, 'generic-one'), join(f.claude, 'generic-one'));
    symlinkSync(join(f.store, 'private/gone'), join(f.codex, 'gone'));
    skill(f.claude, 'loose');
    const outside = join(f.base, 'elsewhere'); skill(outside, 'far'); symlinkSync(join(outside, 'far'), join(f.codex, 'far'));
    const report = await f.check();
    assert.equal(report.ok, false);
    const codes = Object.fromEntries(report.failures.map(r => [`${r.agent}:${r.name}`, r.code]));
    assert.deepEqual(codes, { 'Claude:generic-one': 'SKILL_GENERIC', 'Claude:loose': 'SKILL_OUTSIDE_HOME', 'Codex:far': 'SKILL_OUTSIDE_HOME', 'Codex:gone': 'SKILL_MISSING' });
    assert.match(skillsLine(report), /^Skills: 4 failing: generic-one \(Claude, SKILL_GENERIC\)/);
  } finally { f.clean(); }
});

test('no skills home: the check is off, not failing', async () => {
  const f = fixture();
  try {
    const report = await checkSkills({ home: f.home, skillsHome: join(f.base, 'absent'), allow: [] });
    assert.equal(report.homeExists, false); assert.equal(report.ok, false);
    assert.equal(skillsLine(report), 'Optional skills check off: no skills folder configured.');
    const guard = new SkillsGuard(); guard.configure({ home: f.home, skillsHome: join(f.base, 'absent'), allow: [] });
    await guard.assertReady();
    assert.equal((await guard.status()).state, 'off');
  } finally { f.clean(); }
});

test('npm run skills:check prints the table and exits 1 on a failing skill', () => {
  const f = fixture();
  try {
    const data = join(f.base, 'data'); mkdirSync(data);
    writeFileSync(join(data, 'config.json'), JSON.stringify({ skillsHome: f.store }));
    const env = { ...process.env, HOME: f.home, MASTER_BOARD_DATA_DIR: data };
    const run = () => spawnSync(process.execPath, [join(repo, 'scripts/skills-check.mjs')], { cwd: f.base, env, encoding: 'utf8' });
    const good = run();
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /\| Name +\| Agent +\| Resolves to +\| Status +\|/);
    assert.match(good.stdout, /Skills: 4 for Claude, 4 for Codex, all from the home\./);
    assert.match(good.stdout, /Public twins \(listed, not failed\): shared\./);
    symlinkSync(join(f.templates, 'generic-one'), join(f.codex, 'generic-one'));
    const bad = run();
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /generic-one +\| Codex .*SKILL_GENERIC/);
  } finally { f.clean(); }
});

test('the guard keeps one result for 60 s and stops a turn with the first code and a hint', async () => {
  const f = fixture();
  try {
    let now = 1_000_000;
    const guard = new SkillsGuard(); guard.configure({ home: f.home, skillsHome: f.store, allow: ['synced'], now: () => now });
    await guard.assertReady();
    symlinkSync(join(f.templates, 'generic-one'), join(f.claude, 'generic-one'));
    now += 59_000; await guard.assertReady();
    now += 2_000;
    await assert.rejects(guard.assertReady(), (error: unknown) => {
      assert.ok(error instanceof PersonalAgentError); assert.equal(error.code, 'SKILL_GENERIC');
      assert.match(error.diagnostic!.lastErrorLine!, /generic-one \(Claude\) points to a generic Board template.*npm run skills:check/);
      return true;
    });
    const status = await guard.status();
    assert.deepEqual(status.failures, [{ name: 'generic-one', agent: 'Claude', code: 'SKILL_GENERIC' }]);
    assert.ok(!JSON.stringify(status).includes(f.base), 'the status carries no path');
  } finally { f.clean(); }
});

test('a Board-run role turn with a failing skill stops before the CLI starts (one-shot and live)', async () => {
  const f = fixture(), bin = join(f.base, 'bin'), marker = join(f.base, 'cli-started'), role = join(f.base, 'role');
  const path = process.env.PATH;
  try {
    mkdirSync(bin); mkdirSync(role);
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho started > "${marker}"\nexit 1\n`); chmodSync(join(bin, 'claude'), 0o755);
    writeFileSync(join(role, 'CLAUDE.md'), 'Synthetic role.'); writeFileSync(join(role, 'settings.json'), JSON.stringify({ permissions: { allow: [] } }));
    symlinkSync(join(f.templates, 'generic-one'), join(f.codex, 'generic-one'));
    process.env.PATH = `${bin}:${path}`;
    skillsGuard.configure({ home: f.home, skillsHome: f.store, allow: ['synced'] });
    const input = { role: 'coach', directory: role, nativeId: '00000000-0000-4000-8000-000000000001', resume: false, events: [], signal: new AbortController().signal,
      model: 'opus', effort: null, maxTimeMs: 5000, maxBudgetUsd: 1, maxTurns: 1, runId: 'run-1', onProcess: () => {}, onSession: () => {} } as unknown as PersonalTurnInput;
    await assert.rejects(runPersonalAgent(input), (error: unknown) => (error as PersonalAgentError).code === 'SKILL_GENERIC');
    let turns = 0;
    const host = { turn: async () => { turns++; throw Error('must not run'); } } as unknown as LiveRoleHost;
    await assert.rejects(runLivePersonalAgent(host, input), (error: unknown) => (error as PersonalAgentError).code === 'SKILL_GENERIC');
    assert.equal(turns, 0); assert.equal(existsSync(marker), false);
  } finally { process.env.PATH = path; skillsGuard.configure(null); f.clean(); }
});

function setupFixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'skills-setup-'))), home = join(base, 'home'), data = join(home, 'data'), bin = join(home, 'tools');
  mkdirSync(bin, { recursive: true }); mkdirSync(data, { recursive: true }); mkdirSync(join(home, 'tmp'));
  // No Claude and no Codex on this PATH: the installer only links the Claude folder.
  for (const name of ['node', 'git', 'sh']) symlinkSync(spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim(), join(bin, name));
  const env = { ...process.env, HOME: home, MASTER_BOARD_DATA_DIR: data, TMPDIR: join(home, 'tmp'), PATH: bin };
  const run = () => spawnSync(process.execPath, ['--import', 'tsx', join(repo, 'scripts/setup.mjs')], { cwd: repo, env, encoding: 'utf8', timeout: 30_000 });
  return { base, home, data, run, clean: () => rmSync(base, { recursive: true, force: true }) };
}
const links = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map(name => [name, lstatSync(join(dir, name)).isSymbolicLink() ? readlinkSync(join(dir, name)) : 'folder']));

test('installer with a skills home: no template link, Board skills through <home>/board, existing home links kept', () => {
  const f = setupFixture();
  try {
    const store = join(f.home, 'skills-home'), claude = join(f.home, '.claude/skills');
    skill(join(store, 'private'), 'teach-while-building');
    symlinkSync(join(repo, 'skills'), join(store, 'board'));
    writeFileSync(join(f.data, 'config.json'), JSON.stringify({ skillsHome: store }));
    mkdirSync(claude, { recursive: true });
    // Already in the home, under a name a generic template also uses: it must not change.
    symlinkSync(join(store, 'private/teach-while-building'), join(claude, 'teach-while-building'));
    const first = f.run(); assert.equal(first.status, 0, first.stderr);
    const after = links(claude);
    assert.equal(after['teach-while-building'], join(store, 'private/teach-while-building'));
    for (const name of readdirSync(join(repo, 'skills'))) if (existsSync(join(repo, 'skills', name, 'SKILL.md'))) assert.equal(after[name], join(store, 'board', name), name);
    for (const directory of ['templates/skills', 'templates/learning/skills']) {
      for (const name of readdirSync(join(repo, directory))) {
        if (name === 'teach-while-building' || existsSync(join(repo, 'skills', name))) continue;
        assert.equal(after[name], undefined, `template ${name} was linked`);
      }
    }
    assert.ok(!Object.values(after).some(target => /templates/.test(target)));
    const second = f.run(); assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(links(claude), after, 'a second install changed no link');
  } finally { f.clean(); }
});

test('installer with a home that lacks the board part links nothing for the Board and says so', () => {
  const f = setupFixture();
  try {
    const store = join(f.home, 'skills-home'); mkdirSync(store);
    writeFileSync(join(f.data, 'config.json'), JSON.stringify({ skillsHome: store }));
    const result = f.run(); assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Skills home found, but .*board lacks: /);
    const claude = join(f.home, '.claude/skills');
    assert.deepEqual(existsSync(claude) ? readdirSync(claude) : [], []);
  } finally { f.clean(); }
});

test('skills:check flags a home SKILL.md that exceeds MAX_SKILL_CHARS', async () => {
  const f = fixture();
  try {
    const data = join(f.base, 'data'); mkdirSync(data);
    writeFileSync(join(data, 'config.json'), JSON.stringify({ skillsHome: f.store }));
    writeFileSync(join(f.store, 'skills/alpha/SKILL.md'), 'a'.repeat(MAX_SKILL_CHARS + 1));
    const report = await f.check();
    const oversized = await findOversizedSkills({ skillsHome: f.store, rows: report.rows });
    assert.equal(oversized.length, 1);
    assert.equal(oversized[0].name, 'alpha');
    const env = { ...process.env, HOME: f.home, MASTER_BOARD_DATA_DIR: data };
    const run = spawnSync(process.execPath, [join(repo, 'scripts/skills-check.mjs')], { cwd: f.base, env, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /Oversized SKILL\.md \(SKILL_TOO_LONG\): alpha/);
  } finally { f.clean(); }
});

test('findChromium falls back to system Chrome when ms-playwright has no chromium-* build', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cdp-fallback-')));
  try {
    const fakeRoot = join(base, 'ms-playwright');
    mkdirSync(join(fakeRoot, 'chromium_headless_shell-1243'), { recursive: true });
    const fakeChrome = join(base, 'Google Chrome');
    writeFileSync(fakeChrome, '');
    assert.equal(findChromium({ root: fakeRoot, systemCandidates: [fakeChrome] }), fakeChrome);
    assert.throws(() => findChromium({ root: join(base, 'missing'), systemCandidates: [join(base, 'nope')] }), /No Chromium/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
