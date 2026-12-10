import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { hasOwnerQuote } from '../scripts/pr-instruction-check';

/*
 * #511: the instruction files for coding agents. Every CLAUDE.md is only an import of AGENTS.md, so Claude Code and
 * Codex read the same text. A path written in an instruction must exist, so a moved file cannot leave a dead pointer.
 */
const ROOT = resolve(import.meta.dirname, '..');
const DIRECTORIES = ['server', 'src'];
const FILES = ['AGENTS.md', ...DIRECTORIES.map(name => `${name}/AGENTS.md`)];
const CHECKED = [...FILES, 'docs/agent-review.md', 'docs/agent-pr.md', 'docs/agent-checklist.md'];
const words = (path: string) => read(path).split(/\s+/).filter(Boolean).length;
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const lines = (path: string) => read(path).replace(/\n$/, '').split('\n').length;

const SKIPPED = ['node_modules', 'dist', 'templates'];
/** The tracked CLAUDE.md files, outside templates/. Untracked copies (other sessions' worktrees) are not the repository. Without git: walk, skipping dot folders. */
function instructionFiles(name: string): string[] {
  try {
    return execFileSync('git', ['ls-files', `*${name}`], { cwd: ROOT, encoding: 'utf8' }).split('\n')
      .filter(path => path && (path === name || path.endsWith(`/${name}`)) && !path.startsWith('templates/'));
  } catch {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { if (!entry.name.startsWith('.') && !SKIPPED.includes(entry.name)) walk(path); }
        else if (entry.name === name) found.push(path);
      }
    };
    walk('');
    return found;
  }
}

const PATH_LIKE = /^(?:\.\.\/)?[\w.@-]+(?:\/[\w.@<>*-]+)*(?:\/|\.(?:md|ts|tsx|mjs|css|json))$/;

test('every CLAUDE.md in the repository is exactly the import of AGENTS.md', () => {
  const found = instructionFiles('CLAUDE.md');
  assert.deepEqual(found.sort(), ['CLAUDE.md', 'server/CLAUDE.md', 'src/CLAUDE.md']);
  for (const path of found) assert.equal(read(path), '@AGENTS.md\n', `${path} must contain only @AGENTS.md`);
});

test('the three AGENTS.md files exist and respect their line, word and line-length budgets', () => {
  for (const path of FILES) assert.ok(existsSync(join(ROOT, path)), `${path} is missing`);
  assert.ok(lines('AGENTS.md') <= 100, `AGENTS.md has ${lines('AGENTS.md')} lines, the budget is 100`);
  assert.ok(words('AGENTS.md') <= 750, `AGENTS.md has ${words('AGENTS.md')} words, the budget is 750`);
  for (const name of DIRECTORIES) {
    const path = `${name}/AGENTS.md`;
    assert.ok(lines(path) <= 40, `${path} has ${lines(path)} lines, the budget is 40`);
    assert.ok(words(path) <= 400, `${path} has ${words(path)} words, the budget is 400`);
  }
  for (const path of CHECKED) for (const [index, line] of read(path).split('\n').entries()) assert.ok(line.length <= 160, `${path}:${index + 1} is over 160 characters`);
});

test('every repository path written in an instruction file exists', () => {
  const missing: string[] = [];
  for (const file of CHECKED) {
    const base = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
    const text = read(file);
    const spans = [...text.matchAll(/`([^`\s]+)`/g)].map(match => match[1]);
    const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]);
    for (const raw of [...spans, ...links]) {
      const span = raw.replace(/[:,.]+$/, '').replace(/:\d+$/, '');
      if (!PATH_LIKE.test(span) || span.includes('<') || span.includes('*') || span.startsWith('~') || span.startsWith('@')) continue;
      const candidates = [join(ROOT, span), join(ROOT, base, span)];
      if (!candidates.some(path => existsSync(path))) missing.push(`${file}: ${raw}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the root index names every directory AGENTS.md', () => {
  const root = read('AGENTS.md');
  for (const name of DIRECTORIES) assert.ok(root.includes(`\`${name}/AGENTS.md\``), `AGENTS.md does not name ${name}/AGENTS.md`);
  assert.ok(root.includes('`docs/agent-review.md`'), 'AGENTS.md does not name docs/agent-review.md');
});

test('#550: no tracked instruction file quotes the owner\'s raw words (skills/ticket/SKILL.md, Instruction changes)', () => {
  const tracked = execFileSync('git', ['ls-files', 'skills', 'docs', 'server/prompts', '*AGENTS.md'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
    .filter(path => /^skills\/.+\.md$/.test(path) || /^docs\/agent-[^/]+\.md$/.test(path) || /^server\/prompts\/.+\.md$/.test(path) || /(^|\/)AGENTS\.md$/.test(path));
  const files = [...new Set([...CHECKED, ...tracked])].filter(path => !path.startsWith('templates/') && existsSync(join(ROOT, path)));
  const hits: string[] = [];
  for (const path of files) for (const [index, line] of read(path).split('\n').entries()) if (hasOwnerQuote(line)) hits.push(`${path}:${index + 1}`);
  assert.deepEqual(hits, [], 'state the rule in plain words; his exact words belong to records');
});
