// Run through scripts/chat-bench/run.ts --script scripts/e2e/release-journey.ts --no-write.
// --demo-assets FOLDER captures the five release images. Otherwise test a fresh installation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { loadRuntime } from '../../server/config';
import { Bench } from '../chat-bench/server';

const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && process.env.HOME === home && process.env.MASTER_BOARD_DATA_DIR === home
  && process.env.MASTER_BOARD_NO_JOBS === '1', 'Use the guarded temporary HOME and data folder.');
const option = (flag: string) => { const at = process.argv.indexOf(flag); return at < 0 ? null : process.argv[at + 1]; };
const assets = option('--demo-assets');
const output = resolve(option('--shots') ?? 'output/playwright/release-journey');
mkdirSync(output, { recursive: true });
if (assets) process.env.MASTER_BOARD_DEMO = '1';
const bench = new Bench(home);
bench.demo = loadRuntime().demo;
bench.config = { ...loadRuntime().config, language: 'en', owner: 'Sam' };
if (!assets) {
  cpSync(resolve('templates/learning'), join(home, 'Regie/learning'), { recursive: true });
  cpSync(resolve('templates/memory'), join(home, 'Regie/memory'), { recursive: true });
  // Only the synthetic transcript directories are needed. No native runtime is started.
  mkdirSync(join(home, '.claude/projects/synthetic'), { recursive: true });
}
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
const pages = ['/', '/agents', '/tickets', '/inbox', '/work-board', '/notes', '/calendrier',
  '/artifacts', '/bibliotheque', '/apprentissage', '/apprendre', '/apprendre/sources',
  '/apprendre/savoir', '/apprendre/progres', '/workflows', '/workflows?tab=map',
  '/roles/coach', '/roles/tutor', '/matin', '/matin/sources', '/reprise',
  '/reprise/aujourdhui', '/usage', '/fils', '/echanges'];
const demoPages = [['today', '/'], ['inbox', '/inbox'], ['agents', '/agents'],
  ['tickets', '/tickets'], ['work-board', '/work-board']];
const results: { path: string; width: number; theme: string; errors: string[]; french: string[]; overflow: boolean; nextStep: boolean }[] = [];
const routineWrites: string[] = [];
let firstCard = false;
try {
  for (const width of [1440, 390]) for (const theme of ['dark', 'light'] as const) {
    // The server owns display choices: set the theme there too, or the first theme sticks for every capture.
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, locale: 'en-GB' });
    await context.addInitScript(theme => {
      localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
    }, theme);
    const page = await context.newPage();
    let errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST' && /\/(?:briefing|work-brief)\/run/.test(request.url())) routineWrites.push(request.url());
    });
    for (const [name, path] of assets ? demoPages : pages.map(path => [path.replace(/\W/g, '-') || 'today', path])) {
      errors = [];
      await page.goto(bench.base + path);
      await page.locator('#main').waitFor();
      await page.waitForTimeout(path === '/' ? 1300 : 500);
      const text = await page.locator('body').innerText();
      results.push({ path, width, theme, errors: [...errors],
        french: text.match(/\b(?:Aucun|Aucune|Chargement|Données|Réessayer|Tuteur|Lecteur|Compétences|Mon espace)\b/g) ?? [],
        overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
        nextStep: /\b(?:add|connect|create|start|ask|open|select|choose|register|set up|new|send|run|write|pick)\b/i.test(text) });
      await page.screenshot({ path: join(output, `${name}-${width}-${theme}.png`), fullPage: true });
      if (assets && width === 1440 && theme === 'dark') {
        mkdirSync(join(assets, 'docs/screenshots'), { recursive: true });
        await page.screenshot({ path: join(assets, 'docs/screenshots', `${name}.png`), fullPage: true });
      }
    }
    if (!assets) {
      const author = bench.chat(`setup-${width}-${theme}`, 'Synthetic setup agent', 2);
      const caller = { sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_setup', attribution: 'confirmed-transcript' as const };
      // A saved answer is retrieved by its exact asking identity. Delivery does not call a provider.
      bench.service.questionAnswers.notify = () => {};
      const request = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
        schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Check your setup',
        comesFrom: 'Connect your local agent to the Board.', standsNow: 'This is the first setup check.',
        ask: 'Which synthetic label should this workspace use?', accepts: { text: true },
      } });
      await page.goto(`${bench.base}/inbox/${request.id}`);
      const form = page.locator('.qform');
      await form.getByRole('textbox').first().fill('Synthetic workspace');
      await page.screenshot({ path: join(output, `first-card-before-${width}-${theme}.png`), fullPage: true });
      const saved = page.waitForResponse(response => response.request().method() === 'POST'
        && decodeURIComponent(new URL(response.url()).pathname) === `/api/requests/${request.id}/answer`);
      // The Inbox footer holds the card's Send answer button (form attribute), outside the form element.
      await page.locator('.qform__send:visible').first().click();
      assert.equal((await saved).status(), 200);
      const answer = bench.service.attention.get(request.id).answer!;
      assert.equal(answer.rendered, 'Synthetic workspace');
      assert.equal(bench.service.attention.collect(request.id, caller, answer.requestId).answer?.collected?.evidence, 'tool-client');
      await page.screenshot({ path: join(output, `first-card-after-${width}-${theme}.png`), fullPage: true });
      firstCard = true;
    }
    await context.close();
  }
  const count = (table: string) => Number((bench.store.db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n);
  const jobs = { news: count('news_editions'), recall: count('work_brief_editions'), roles: count('personal_agent_runs'), reader: count('personal_reader_jobs') };
  const report = { screens: results.length, results, routineWrites, jobs, nativeTurns: bench.turns.length, firstCard };
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (assets) writeFileSync(join(assets, 'docs/screenshots/PROVENANCE.json'), JSON.stringify({
    schema: 'regie.demo-screenshots/1', mode: 'demo', synthetic: true, temporaryHome: true,
    temporaryData: true, port: Number(new URL(bench.base).port),
  }, null, 2) + '\n');
  assert.ok(results.every(result => result.errors.length === 0), 'No browser exceptions.');
  assert.equal(routineWrites.length, 0); assert.equal(bench.turns.length, 0);
  if (!assets) {
    assert.deepEqual(jobs, { news: 0, recall: 0, roles: 0, reader: 0 });
    assert.equal(firstCard, true);
  }
  console.log(JSON.stringify({ screens: results.length, errors: results.filter(r => r.errors.length),
    french: results.filter(r => r.french.length), overflow: results.filter(r => r.overflow),
    noStep: results.filter(r => !r.nextStep), routineWrites, jobs, nativeTurns: bench.turns.length, firstCard }));
} finally { await browser.close(); await bench.stop(); }
