import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { emptyPrivateWords, privateTextMatcher } from '../shared/private-text';
import { PRIVATE_ROUTINE } from '../server/workflow-safe';
import { isPrivateJob } from '../server/workflow-graph';
import { setBoardSettings } from '../shared/board-settings';
import { projectOfPath } from '../src/lib/todayPage';
const read = (path: string) => readFileSync(path, 'utf8');
test('public defaults and source examples use fictional values', () => {
  assert.equal(privateTextMatcher(emptyPrivateWords())('zephyr'), false, 'the shipped default masks nothing');
  const match = privateTextMatcher({ ...emptyPrivateWords(), patterns: [String.raw`\b(?:quokka|zephyr)\b`] });
  assert.ok(match('zephyr') && match('quokka')); assert.equal(match('zorbax'), false);
  assert.ok(PRIVATE_ROUTINE.test('plixmo') && PRIVATE_ROUTINE.test('zorwatch'));
  assert.equal(isPrivateJob('zorwatch'), false); assert.equal(isPrivateJob('plixmo'), true);
  const catalogue = JSON.parse(read('server/catalogue-migration-data.json'));
  assert.deepEqual(Object.keys(catalogue), ['page:zephyr-overview', 'page:quokka-example', 'page:quokka-status']);
  assert.equal((read('docs/samples/figure4-cases.html').match(/class="case"/g) ?? []).length, 4);
  assert.ok(read('server/personal.ts').includes('goal|objectif'));
  setBoardSettings({ owner: 'Owner', timezone: 'UTC', projects: [{ id: 'demo', paths: ['/synthetic/quokka'] }] });
  assert.equal(projectOfPath('/synthetic/quokka'), 'demo');
  assert.ok(read('server/service.ts').includes("configuredMemoryRoot(runtime),'reader'"));
  for (const path of ['tests/reader-session-policy.test.ts', 'tests/agents-v2-inputs.test.ts', 'tests/raw-sources.test.ts', 'tests/workflow-graph.test.ts']) {
    if (existsSync(path)) assert.ok(read(path).includes('REGIE_EXTERNAL_TESTS'), path);
  }
});
test('public screenshots and optional skills carry bounded provenance', () => {
  const proof = JSON.parse(read('docs/screenshots/PROVENANCE.json'));
  assert.equal(proof.mode, 'demo'); assert.equal(proof.synthetic, true);
  assert.equal(proof.temporaryHome, true); assert.equal(proof.temporaryData, true); assert.notEqual(proof.port, 47831);
  const files = (dir: string): string[] => readdirSync(dir, {withFileTypes:true}).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
  assert.ok(files('skills').every(path => !/(?:^|\/)references\/gallery(?:\/|$)/i.test(path)));
  if (existsSync('skills/PINNED-SOURCE.json')) assert.match(JSON.parse(read('skills/PINNED-SOURCE.json')).commit, /^[0-9a-f]{40}$/);
});
