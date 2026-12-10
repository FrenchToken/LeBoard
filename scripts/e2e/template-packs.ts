// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/template-packs.ts --no-write
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { ConfigSchema } from '../../server/config';
import { startArtifactContent } from '../../server/artifact-content';
import { sourcePath } from '../../shared/sources';

const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && process.env.HOME === home && process.env.MASTER_BOARD_NO_JOBS === '1', 'Use the guarded chat bench');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(), learning = join(home, 'workspace/learning'), memory = join(home, 'workspace/memory');
bench.config = ConfigSchema.parse({ defaultsProfile: 'new-user', language: 'en', sessionRoots: [], personal: { learningRoot: learning, memoryRoot: memory, agentsEnabled: false } });
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const shots = resolve('.local/e2e/template-packs'); mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
const primary = 'synthetic-retry-request', other = 'synthetic-retry-result', concept = 'idempotent-retries';
const example = JSON.parse(readFileSync(resolve('examples/knowledge/sources', primary, 'annotations.json'), 'utf8')).annotations[0];
let screenshots = 0;
try {
  for (const phase of ['before', 'after']) {
    if (phase === 'after') {
      cpSync(resolve('templates/learning'), learning, { recursive: true });
      cpSync(resolve('examples/knowledge'), join(learning,'knowledge'), { recursive: true });
      cpSync(resolve('templates/memory'), memory, { recursive: true });
      for (const relative of ['sources/synthetic-retry-request/page', 'topics/idempotent-retries']) {
        const bundle = join(learning, 'knowledge', relative);
        bench.service.artifacts.register(JSON.parse(readFileSync(join(bundle, 'artifact.json'), 'utf8')), bundle);
      }
      const tree = readFileSync(join(learning, 'knowledge/tree.json'), 'utf8');
      mkdirSync(join(learning, 'tutor/library'), { recursive: true }); writeFileSync(join(learning, 'tutor/library/tree.json'), tree);
      bench.service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
        { command: 'import-tree', requestId: randomUUID(), expectedRevision: null, sha256: createHash('sha256').update(tree).digest('hex'), reason: 'Import the starter tree in the synthetic bench.' });
      const detail = await bench.service.sources.detail(primary, false);
      assert.equal(detail.versions.length, 2); assert.equal(detail.claims[0].found, true);
      assert.equal(detail.remarks[0].kind, 'evolution'); assert.equal(detail.connections[0].sourceId, other);
      assert.equal(detail.tutorPage?.id, 'synthetic-retry-source-page');
      await bench.service.workflowGraph.get(true);
    }
    for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 950 }, colorScheme: theme });
      await context.addInitScript(theme => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); }, theme);
      const page = await context.newPage(); page.on('pageerror', error => errors.push(String(error)));
      const screens = [['sources', '/apprendre/sources'], ['library', '/bibliotheque'], ['workflows', '/workflows']];
      if (phase === 'after') screens.push(['topic', `/bibliotheque/${concept}?read=1`],
        ['source-page', '/bibliotheque/synthetic-retry-source-page?read=1'],
        ['raw-source', sourcePath(primary, { claim: 'duplicate-effect' })], ['connection', sourcePath(other, { claim: 'keep-key' })]);
      for (const [name, path] of screens) {
        await page.goto(bench.base + path);
        await page.locator('#main').waitFor();
        if (name === 'library') await page.locator(phase === 'before' ? '.alibrary__empty, .ltree-folder__empty' : '.alibrary__list, .ltree').first().waitFor({ state: 'attached' });
        // #292: the old Sources tab opens the Library.
        if (name === 'sources') await page.waitForURL(url => url.pathname === '/bibliotheque');
        if (name === 'workflows') await page.locator('.wg-page').waitFor();
        if (name === 'raw-source') {
          await page.locator('.srcr__article').getByText(example.target.selector.exact, { exact: false }).waitFor();
          await page.waitForFunction(() => Boolean(CSS.highlights.get('mb-source-target')?.size));
          assert.ok((await page.locator('.srcr__rels').innerText()).includes('Changed since'));
          await page.locator('[data-thread-card]').filter({ hasText: example.comment.text }).first().waitFor();
        }
        if (name === 'connection') {
          await page.waitForFunction(() => Boolean(CSS.highlights.get('mb-source-target')?.size));
          assert.match(await page.locator('.srcr__article').innerText(), /Store a stable request key with the result/);
        }
        if (name === 'source-page') {
          for (const title of ['1. Raw source and claims', '2. Highlights and comments', '3. Connections', '4. What the conversation added', '5. Home topic'])
            await page.getByRole('heading', { name: title, exact: true }).waitFor();
          assert.ok((await page.locator('#main').innerText()).includes(example.comment.original));
        }
        if (name === 'topic') await page.getByText('An idempotent retry returns', { exact: false }).first().waitFor();
        if (name === 'workflows' && phase === 'after') await page.getByText('Night block', { exact: true }).first().waitFor();
        await page.screenshot({ path: join(shots, `${phase}-${name}-${theme}-${width}.png`), fullPage: true }); screenshots++;
        if (name === 'raw-source') {
          const card = page.locator('[data-thread-card]').filter({ hasText: example.comment.text }).first();
          await card.scrollIntoViewIfNeeded(); await card.click();
          await page.locator('.thread-panel').getByText('Your words, as you said them').click();
          assert.ok((await page.locator('.thread-panel').innerText()).includes(example.comment.original));
          await page.screenshot({ path: join(shots, `after-original-comment-${theme}-${width}.png`), fullPage: true }); screenshots++;
        }
      }
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  for (const id of ['reader', 'coach', 'tutor'] as const) assert.equal(bench.service.workflowSettings.get(id).settings.enabled, false);
  assert.equal(bench.turns.length, 0);
  console.error(`pass: template packs, ${screenshots} screenshots, 0 browser errors, 0 native turns`);
} finally {
  await browser.close(); await content.close(); await bench.stop();
}
