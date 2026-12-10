import test from 'node:test';
import assert from 'node:assert/strict';
import { hasOwnerQuote, instructionFindings, isInstructionFile, ownerQuoteWarnings } from '../scripts/pr-instruction-check';

const block = (path: string) => `### ${path}\n\`\`\`diff\n- old sentence.\n+ new sentence.\n\`\`\`\n`;

test('instruction files are recognised, code files are not', () => {
  for (const path of ['AGENTS.md', 'src/AGENTS.md', 'skills/ticket/SKILL.md', 'docs/agent-review.md', 'server/prompts/a.md', 'scripts/board-tools.mjs', 'scripts/ticket-question.mjs'])
    assert.ok(isInstructionFile(path), path);
  for (const path of ['server/app.ts', 'docs/api.md', 'scripts/service.mjs', 'scripts/install-input-tools.mjs']) assert.ok(!isInstructionFile(path), path);
});

test('a PR without instruction files has no finding', () => {
  assert.deepEqual(instructionFindings({ files: ['server/app.ts'], body: 'text' }), []);
});

test('a changed instruction file and no section is a finding', () => {
  assert.equal(instructionFindings({ files: ['AGENTS.md'], body: '## Problem\nx' }).length, 1);
});

test('a -/+ block per file passes; a file not named fails', () => {
  const body = `## Instruction changes\n${block('AGENTS.md')}\n## Tests\nok`;
  assert.deepEqual(instructionFindings({ files: [{ path: 'AGENTS.md' }], body }), []);
  const findings = instructionFindings({ files: ['AGENTS.md', 'docs/agent-review.md'], body });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /docs\/agent-review\.md: changed, but not named/);
});

test('root AGENTS.md is not satisfied by src/AGENTS.md', () => {
  const body = `## Instruction changes\n${block('src/AGENTS.md')}`;
  assert.match(instructionFindings({ files: ['AGENTS.md', 'src/AGENTS.md'], body }).join('\n'), /AGENTS\.md: changed, but not named/);
});

test('a name without words fails; "did not exist" and "no instruction text changed" pass', () => {
  assert.equal(instructionFindings({ files: ['AGENTS.md'], body: '## Instruction changes\nAGENTS.md was updated.' }).length, 1);
  assert.deepEqual(instructionFindings({ files: ['skills/x/SKILL.md'], body: '## Instruction changes\nskills/x/SKILL.md did not exist.' }), []);
  assert.deepEqual(instructionFindings({ files: ['scripts/board-tools.mjs'], body: '## Instruction changes\nscripts/board-tools.mjs: no instruction text changed' }), []);
});

const diffOf = (path: string, lines: string[]) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n${lines.join('\n')}\n`;

test('exact words: a -/+ line must be a removed/added line of that file in the diff', () => {
  const body = `## Instruction changes\n${block('AGENTS.md')}`;
  const good = diffOf('AGENTS.md', ['-old sentence.', '+new sentence.', ' context']);
  assert.deepEqual(instructionFindings({ files: ['AGENTS.md'], body, diff: good }), []);
  const bad = instructionFindings({ files: ['AGENTS.md'], body, diff: diffOf('AGENTS.md', ['-old sentence.', '+another sentence.']) });
  assert.equal(bad.length, 1);
  assert.match(bad[0], /not the exact words of the diff: "new sentence\."/);
});

test('exact words: a sign cannot swap sides, and an elided line fails', () => {
  const body = `## Instruction changes\n${block('AGENTS.md')}`;
  assert.equal(instructionFindings({ files: ['AGENTS.md'], body, diff: diffOf('AGENTS.md', ['+old sentence.', '-new sentence.']) }).length, 2);
  const elided = `## Instruction changes\n### AGENTS.md\n\`\`\`diff\n- Never touch the data dir …\n+ Never touch it.\n\`\`\`\n`;
  assert.equal(instructionFindings({ files: ['AGENTS.md'], body: elided, diff: diffOf('AGENTS.md', ['-Never touch the data dir and more.', '+Never touch it.']) }).length, 1);
});

test('exact words: a real "..." quoted from the diff passes; a new file passes with "did not exist" and matching + lines', () => {
  const body = `## Instruction changes\n### AGENTS.md\n\`\`\`diff\n- ALTER TABLE ... ADD COLUMN\n\`\`\`\n### skills/x/SKILL.md (did not exist)\n\`\`\`diff\n+ # New skill\n\`\`\`\n`;
  const diff = diffOf('AGENTS.md', ['-ALTER TABLE ... ADD COLUMN']) + diffOf('skills/x/SKILL.md', ['+# New skill']);
  assert.deepEqual(instructionFindings({ files: ['AGENTS.md', 'skills/x/SKILL.md'], body, diff }), []);
});

test('the section ends at the next heading of its level', () => {
  const body = `## Instruction changes\nnothing here\n## Tests\n${block('AGENTS.md')}`;
  assert.equal(instructionFindings({ files: ['AGENTS.md'], body }).length, 1);
});

test('#550: a quoted passage attributed to the owner is found, a label or an error message is not', () => {
  for (const line of [
    '(owner, 18 Nov: « Un arbre à gauche pour la bibliothèque »)',
    'The owner: "it was better last week".',
    '**(Owner, 2/11: "Don\'t do some rigid rules")**',
    '- His words (18/11): « comme si moi j\'étais le CEO ou le manager ».',
    'He asked for "minimalist, Apple vibes".',
    'with his note (« voir le fichier directement bien formaté »)',
  ]) assert.ok(hasOwnerQuote(line), line);
  for (const line of [
    'Click « Send answer » to post the card.',
    'owner "me" starts at once; owner "owner" needs origin.',
    'The Board refuses it: « This delivery is no longer the ticket\'s current state. »',
    '{ "by": "Owner", "at": "<date>", "quote": "<his exact words>" }',
    'Owner marks an implementer “waiting on the staging train” at 18:40.',
    '(owner\'s rule, 19/11)',
  ]) assert.ok(!hasOwnerQuote(line), line);
});

test('#550: the warning covers added lines of instruction files only', () => {
  const diff = (path: string, sign: string) => `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n${sign}The owner: "it was better last week".\n`;
  assert.equal(ownerQuoteWarnings(diff('skills/x/SKILL.md', '+')).length, 1);
  assert.equal(ownerQuoteWarnings(diff('skills/x/SKILL.md', '-')).length, 0);
  assert.equal(ownerQuoteWarnings(diff('server/app.ts', '+')).length, 0);
});
