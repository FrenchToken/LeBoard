import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { findChromium } from '../scripts/chat-bench/cdp';

/*
 * #537 part 4: `npm run card:check` run for real on four synthetic cards, on a bench Board: a screen card whose page
 * changes the screen (passes), one whose page only outlines the chosen answer (warns on check b), a study and a fact.
 * #597: a finding is information (WARN); the run exits 1 only when the Board refuses the card or the page cannot load.
 * Needs a Chromium (CHAT_BENCH_CHROMIUM, or one under ~/Library/Caches/ms-playwright); without one the test is skipped.
 */
const repo = resolve(import.meta.dirname, '..');
const fixture = (name: string) => resolve(repo, 'tests/fixtures/card-check', name);
let chromium = '';
try { chromium = findChromium(); } catch { /* No browser here. */ }
const skip = chromium ? false : 'no Chromium for the bench';
let built = false;

function cardCheck(args: string[]) {
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/card-check.ts', ...args, '--sizes', '1291x1133', ...(built ? ['--no-build'] : [])], {
    cwd: repo, encoding: 'utf8', timeout: 240_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CHAT_BENCH_CHROMIUM: chromium },
  });
  built = true;
  return { status: run.status, out: run.stdout };
}
const lines = (out: string, level: string) => out.split('\n').filter(line => line.startsWith(`${level} `));

test('a screen card whose page changes the screen passes, in both views', { skip, timeout: 300_000 }, () => {
  const { status, out } = cardCheck(['--card', fixture('screen-pass.card.json'), '--page', fixture('screen-pass.page.html')]);
  assert.equal(status, 0, out);
  assert.deepEqual(lines(out, 'FAIL'), []);
  assert.match(out, /PASSED: \d+ passed, 0 warnings, 0 failed/);
  for (const view of ['one-card', 'list']) for (const part of ['order', 'top']) {
    assert.match(out, new RegExp(`PASS 1291x1133 ${view} a ${part}: region in view on arrival`));
    assert.match(out, new RegExp(`PASS 1291x1133 ${view} b ${part}: answers differ`));
    assert.match(out, new RegExp(`PASS 1291x1133 ${view} d ${part}=pinned: nothing else moves`));
  }
});

test('a screen card whose page only outlines the chosen answer warns on b, naming the answers, and exits 0 (#597)', { skip, timeout: 300_000 }, () => {
  const { status, out } = cardCheck(['--card', fixture('screen-outline.card.json'), '--page', fixture('screen-outline.page.html'), '--views', 'one']);
  assert.equal(status, 0, out);
  assert.deepEqual(lines(out, 'FAIL'), []);
  const failed = lines(out, 'WARN');
  assert.equal(failed.length, 6, failed.join('\n'));
  assert.ok(failed.every(line => / b (order|top): answers differ: answers \w+ and \w+ show the same screen/.test(line)), failed.join('\n'));
  assert.match(failed[0], /answers today and recent show the same screen/);
  assert.match(out, /PASS 1291x1133 one-card c order: region height constant/, 'only b fails');
  assert.match(out, /PASSED: \d+ passed, 6 warnings, 0 failed/);
});

test('a page whose banner changes while its screen stays warns on b; a page that changes its screen on a timer warns on its own check', { skip, timeout: 300_000 }, () => {
  const banner = cardCheck(['--card', fixture('screen-banner.card.json'), '--page', fixture('screen-banner.page.html'), '--views', 'one']);
  assert.equal(banner.status, 0, banner.out);
  assert.equal(lines(banner.out, 'WARN').filter(line => / b (order|top): answers differ: answers \w+ and \w+ show the same screen/.test(line)).length, 6, banner.out);
  const timer = cardCheck(['--card', fixture('screen-timer.card.json'), '--page', fixture('screen-timer.page.html'), '--views', 'one']);
  assert.equal(timer.status, 0, timer.out);
  const still = lines(timer.out, 'WARN').filter(line => /screen still without a click/.test(line));
  assert.deepEqual(still.map(line => line.replace(/ \(.*$/, '')), ['WARN 1291x1133 one-card b order: screen still without a click: the screen changes without a click', 'WARN 1291x1133 one-card b top: screen still without a click: the screen changes without a click']);
});

test('a study and a fact pass their own checks', { skip, timeout: 300_000 }, () => {
  const study = cardCheck(['--card', fixture('study.card.json'), '--views', 'one']);
  assert.equal(study.status, 0, study.out);
  assert.match(study.out, /kind study/);
  assert.match(study.out, /PASS 1291x1133 one-card study: every option visible at once: 3 of 3 options in view/);
  assert.equal(lines(study.out, 'PASS').filter(line => /study card=\w+: click marks one, nothing disappears/.test(line)).length, 3);
  const fact = cardCheck(['--card', fixture('fact.card.json'), '--views', 'one']);
  assert.equal(fact.status, 0, fact.out);
  assert.match(fact.out, /kind fact/);
  assert.match(fact.out, /PASS 1291x1133 one-card fact: buttons visible, one line each: 3 buttons, one line each/);
});

test('a card the Board refuses prints the refusal and exits 1; a bad argument exits 2', { skip, timeout: 300_000 }, () => {
  // #597: only a broken card is refused; the picture of refused.card.json names a part the card does not have.
  const refused = cardCheck(['--card', fixture('refused.card.json'), '--views', 'one']);
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, /FAIL the Board refuses the card: /);
  const usage = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/card-check.ts', '--card', fixture('fact.card.json'), '--sizes', '1291'], { cwd: repo, encoding: 'utf8' });
  assert.equal(usage.status, 2); assert.match(usage.stderr, /WIDTHxHEIGHT/);
});

test('a card with no form problem the Board would refuse is posted (#597)', { skip, timeout: 300_000 }, () => {
  const { out } = cardCheck(['--card', fixture('screen-pass.card.json'), '--page', fixture('screen-pass.page.html'), '--views', 'one']);
  assert.doesNotMatch(out, /FAIL the Board refuses the card/);
  assert.match(out, /^card: "/m);
});
