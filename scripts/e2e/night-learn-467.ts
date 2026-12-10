import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';

/*
 * #467: each night question names where it comes from and its concept; his answers count on that concept (#409 read
 * model) and live in Learn › « Révisions du soir »; a finished block leaves Today and one line stays.
 * Synthetic data only, French. Two nights: yesterday's block (answered) and tonight's (5 items).
 * Captures, at 1440 and 900, light and dark: Today's block open, Today's block finished, Learn's evening reviews.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/night-learn-467.ts --no-write -- --out <dir> [--before]
 * --before: the « Avant » pictures on main (items without concept and ref; no checks of the new behaviour).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const before = process.argv.includes('--before');
const shots = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/night-learn-467', before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('night-learn-467', 'Tuteur (exemple)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service;
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };

/* The Library tree: four topics he is learning. */
const TOPICS: [id: string, title: string][] = [['kv-cache', 'Cache KV'], ['attention-scores', 'Scores d’attention'], ['rope', 'Position par rotation (RoPE)'], ['softmax', 'Softmax']];
for (const [id] of TOPICS) {
  const bundle = join(home, `home-${id}`); mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthétique.' }] }));
  service.artifacts.register({ schema: 'master-board.artifact/1', id: `home-${id}`, title: `Fiche ${id}`, kind: 'explanation', summary: 'Synthétique.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
}
const tree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'llm', label: { en: 'LLM', fr: 'LLM' }, competences: ['core:llm'] }],
  topics: TOPICS.map(([id, title]) => ({ id, kind: 'topic', title, axis: 'llm', parent: null, homeArtifactId: `home-${id}`, homeKind: 'savoir', aliases: [], learning: { since: '2026-11-10', goals: ['Synthétique.'], prerequisites: [] } })) };
const treeText = JSON.stringify(tree, null, 1) + '\n';
mkdirSync(join(service.artifacts.learningRoot, 'tutor/library'), { recursive: true });
writeFileSync(join(service.artifacts.learningRoot, 'tutor/library/tree.json'), treeText);
service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
  { command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Synthetic tree.', sha256: createHash('sha256').update(treeText).digest('hex') });

/* The origins: two step pages. */
const publish = (id: string, title: string, html: string) => service.pages.publish({ id, title, project: 'master-board', purpose: 'explain', origin: 'work',
  html: `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body>${html}</body></html>`} as never, source);
publish('billet-kv-cache', 'Le cache KV, pas à pas', '<section data-mb-step="reutilisation"><h2>Ce que le cache garde</h2><p>Les clés et les valeurs.</p></section><section data-mb-step="memoire"><h2>Sa taille</h2><p>Elle croît avec le contexte.</p></section>');
publish('billet-rope', 'RoPE en une figure', '<section data-mb-step="rotation"><h2>Une rotation par paire</h2><p>Synthétique.</p></section>');

/* Two nights. */
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const yesterday = new Date(Date.parse(`${day}T12:00:00Z`) - 86400_000).toISOString().slice(0, 10);
type Item = Record<string, unknown>;
const choice = (id: string, ask: string, concept: string, ref: string, key: string, options: [string, string][], explanation: string): Item =>
  ({ id, ask, format: 'choice', options: options.map(([oid, text]) => ({ id: oid, text })), key, notion: concept, source: ref, concept, ref, minutes: 2, explanation });
const strip = (items: Item[]) => before ? items.map(({ concept: _c, ref: _r, ...rest }) => rest) : items;
const writer = { provider: 'claude' as const, sessionId: worker.nativeId };
const last = strip([
  choice('garde', 'Que garde le cache KV pour chaque jeton passé ?', 'kv-cache', '/artifacts/billet-kv-cache#reutilisation', 'b', [['a', 'Les requêtes'], ['b', 'Les clés et les valeurs']], 'Chaque nouveau jeton relit les clés et les valeurs des jetons passés.'),
  choice('somme', 'Une ligne de softmax somme à…', 'softmax', '/apprendre/savoir/softmax', 'a', [['a', '1'], ['b', 'Le nombre de jetons']], 'Ce sont des probabilités.'),
  choice('angle', 'RoPE tourne chaque paire d’un angle qui dépend…', 'rope', '/artifacts/billet-rope#rotation', 'a', [['a', 'De la position'], ['b', 'Du jeton']], 'L’angle croît avec la position.'),
]);
const tonight = strip([
  choice('reutilise', 'Pourquoi le cache KV accélère-t-il la génération ?', 'kv-cache', '/artifacts/billet-kv-cache#reutilisation', 'a', [['a', 'Il évite de recalculer les clés et valeurs passées'], ['b', 'Il compresse les poids']], 'Le calcul des jetons passés est fait une fois.'),
  choice('taille', 'La mémoire du cache KV croît…', 'kv-cache', '/artifacts/billet-kv-cache#memoire', 'b', [['a', 'Avec le nombre de couches seulement'], ['b', 'Avec la longueur du contexte']], 'Une entrée par jeton et par couche.'),
  choice('echelle', 'On divise les scores par √d pour…', 'attention-scores', '/apprendre/savoir/attention-scores', 'a', [['a', 'Garder une softmax non saturée'], ['b', 'Normaliser les valeurs']], 'Sans cela, la softmax sature quand d grandit.'),
  choice('relatif', 'Le produit de deux vecteurs tournés par RoPE dépend…', 'rope', '/artifacts/billet-rope#rotation', 'b', [['a', 'De leurs positions absolues'], ['b', 'De leur écart de position']], 'La rotation relative ne garde que l’écart.'),
  choice('temperature', 'Une température basse rend la softmax…', 'softmax', '/apprendre/savoir/softmax', 'a', [['a', 'Plus pointue'], ['b', 'Plus plate']], 'Diviser par une petite température écarte les scores.'),
]);
const old = service.nightBlocks.write({ requestId: randomUUID(), day: yesterday, items: last }, writer).block;
for (const [index, item] of last.entries()) service.nightBlocks.answer(old.id, { requestId: randomUUID(), itemId: item.id as string, answer: index === 1 ? { choice: 'b' } : { choice: item.key as string } });
const block = service.nightBlocks.write({ requestId: randomUUID(), day, items: tonight }, writer).block;

const SIZES = [[1440, 1700], [900, 2000]] as const, THEMES = ['light', 'dark'] as const;
const browser: Browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
async function open(path: string, width: number, height: number, theme: string, observer: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme as 'light' | 'dark' });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript((value: string) => { try { localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('master-board.theme', value); } catch { /* none */ } }, theme);
  const tab = await ctx.newPage(); tab.on('pageerror', error => errors.push(`${path}: ${error.message}`));
  const [route, hash = ''] = path.split('#');
  await tab.goto(`${bench.base}${route}${observer ? `${route.includes('?') ? '&' : '?'}observer=1` : ''}${hash ? `#${hash}` : ''}`);
  return tab;
}
async function settle(tab: Page) {
  await tab.evaluate(async () => { await document.fonts.ready; });
  await tab.mouse.move(0, 0); await tab.waitForTimeout(250);
}
async function todayShots(tag: string) {
  for (const [width, height] of SIZES) for (const theme of THEMES) {
    const tab = await open('/', width, height, theme, true);
    const card = tab.locator('#night-block'); await card.waitFor({ timeout: 15000 });
    await card.scrollIntoViewIfNeeded(); await settle(tab);
    await card.screenshot({ path: join(shots, `today-${tag}-${width}-${theme}.png`) });
    await tab.context().close();
  }
}
async function learnShots() {
  for (const [width, height] of SIZES) for (const theme of THEMES) {
    const tab = await open(before ? '/apprendre/progres' : '/apprendre/progres#soir', width, height, theme, true);
    if (before) { await tab.locator('.lov-more__summary').click(); }
    const anchor = tab.locator('.atopic-progress'); await anchor.waitFor({ timeout: 15000 });
    await tab.waitForFunction(() => [...document.querySelectorAll('.atopic-status')].every(chip => !/chargement|loading/i.test(chip.textContent ?? '')), undefined, { timeout: 15000 });
    await tab.setViewportSize({ width, height: 3000 }); await anchor.scrollIntoViewIfNeeded(); await settle(tab);
    const box = (await anchor.boundingBox())!, main = (await tab.locator('.ap__main').boundingBox())!;
    // One crop on both sides: the main column from the topics' top (the evening reviews come right under them), 1500 px tall.
    await tab.screenshot({ path: join(shots, `learn-${width}-${theme}.png`), clip: { x: main.x, y: Math.max(0, box.y - 24), width: main.width, height: 1500 } });
    await tab.context().close();
  }
}

try {
  await todayShots('open');
  if (!before) {
    /* Every item shows its origin line and its concept, both working links. Observer: no answer text, nothing written. */
    const tab = await open('/', 1440, 1000, 'light', true);
    await tab.locator('#night-block').waitFor({ timeout: 15000 });
    const lines = await tab.locator('.night-review__item').evaluateAll(items => items.map(item => ({
      from: item.querySelector('.night-review__from')?.textContent ?? '', href: item.querySelector('.night-review__from a')?.getAttribute('href') ?? '',
      chip: item.querySelector('.night-review__concept')?.textContent ?? '', chipHref: item.querySelector('a.night-review__concept')?.getAttribute('href') ?? '',
      legendTop: item.querySelector('legend')!.getBoundingClientRect().top, fromTop: item.querySelector('.night-review__from')?.getBoundingClientRect().top ?? 0,
      askSize: parseFloat(getComputedStyle(item.querySelector('legend')!).fontSize), fromSize: parseFloat(getComputedStyle(item.querySelector('.night-review__from')!).fontSize) })));
    assert.equal(lines.length, 5);
    assert.match(lines[0].from, /^Vient de : Le cache KV, pas à pas/);
    assert.equal(lines[0].href, '/artifacts/billet-kv-cache#reutilisation');
    assert.equal(lines[2].href, '/apprendre/savoir/attention-scores');
    assert.match(lines[2].from, /Scores d’attention/);
    for (const line of lines) {
      assert.ok(line.href.startsWith('/'), 'every origin is a Board link');
      // The concept chip opens the concept in Learn; a wiki entry origin is that page already (one link says both).
      assert.ok(line.chipHref.startsWith('/apprendre/savoir/') || line.href.startsWith('/apprendre/savoir/'), 'the concept opens in Learn');
      assert.ok(line.fromTop > line.legendTop, 'the origin line sits under the question');
      assert.ok(line.askSize > line.fromSize && line.fromSize >= 14, 'the question stays the loudest thing; the line is at least 14 px');
    }
    // A click on the origin opens it at its step.
    await tab.locator('.night-review__from a').first().click();
    await tab.waitForURL(/\/artifacts\/billet-kv-cache#reutilisation$/, { timeout: 10000 });
    await tab.context().close();
    const observed = await (await fetch(`${bench.base}/api/night-block/history?observer=1`)).json() as { blocks: { items: { answer: { given: unknown } | null }[] }[] };
    assert.ok(observed.blocks.length >= 2 && observed.blocks.flatMap(b => b.items).every(item => !item.answer || item.answer.given === null), 'observer: no answer text');
    const refused = await fetch(`${bench.base}/api/night-block/${block.id}/answer?observer=1`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), itemId: 'reutilise', answer: { choice: 'a' } }) });
    assert.equal(refused.status, 403, 'observer: nothing written');

    /* Item 1 answered: one attempt on its concept, in Learn › Progress within 5 s. */
    const started = Date.now();
    service.nightBlocks.answer(block.id, { requestId: randomUUID(), itemId: 'reutilise', answer: { choice: 'a' } });
    const progress = await open('/apprendre/progres', 1440, 1000, 'light', true);
    await progress.locator('.lov-more__summary').click();
    const row = progress.locator('.atopic-progress__row', { hasText: 'Cache KV' });
    await row.locator('.atopic-progress__meta', { hasText: /dernière réponse : nuit du \d+\/\d+, juste/ }).waitFor({ timeout: 5000 });
    assert.equal((await row.locator('.atopic-status').textContent())?.trim(), 'rappel', 'a right night answer reads « rappel », never « réussi »');
    console.log(`Progress row after item 1: ${await row.locator('.atopic-progress__meta').textContent()} (${Date.now() - started} ms)`);
    await progress.context().close();

    /* The last item answered on Today: the block becomes one line within 5 s. */
    const owner = await open('/', 1440, 1000, 'light', false);
    const form = owner.locator('#night-block'); await form.waitFor({ timeout: 15000 });
    for (const [id, option] of [['taille', 'b'], ['echelle', 'a'], ['relatif', 'a'], ['temperature', 'a']] as const) {
      const text = (tonight.find(item => item.id === id)!.options as { id: string; text: string }[]).find(o => o.id === option)!.text;
      await owner.locator(`[data-review-item="${id}"] button`, { hasText: text }).click();
    }
    const sent = Date.now();
    await owner.getByRole('button', { name: 'Envoyer' }).click();
    const done = owner.locator('#night-block.night-review--done');
    await done.waitFor({ timeout: 5000 });
    assert.match(await done.innerText(), /Révision du soir faite · 5\/5 · Voir dans Learn/);
    console.log(`done line after ${Date.now() - sent} ms: ${JSON.stringify(await done.innerText())}`);
    await owner.locator('#night-block a', { hasText: 'Voir dans Learn' }).click();
    await owner.waitForURL(/\/apprendre\/progres#soir/, { timeout: 10000 });
    await owner.locator('#soir').waitFor({ timeout: 10000 });
    await owner.context().close();
  } else {
    for (const item of tonight) service.nightBlocks.answer(block.id, { requestId: randomUUID(), itemId: item.id as string, answer: { choice: item.key as string } });
  }
  await todayShots('done');
  await learnShots();
  if (!before) {
    /* Learn › Révisions du soir: tonight's block and yesterday's, filed by concept; a concept lists its night answers. */
    const tab = await open('/apprendre/progres#soir', 1440, 1000, 'light', true);
    const section = tab.locator('#soir'); await section.waitFor({ timeout: 15000 });
    const nights = await section.locator('.night-learn__night').evaluateAll(items => items.map(item => ({
      head: item.querySelector('.night-learn__day')?.textContent ?? '', concepts: [...item.querySelectorAll('.night-learn__concept-name')].map(el => el.textContent) })));
    console.log(`Révisions du soir: ${JSON.stringify(nights)}`);
    assert.equal(nights.length, 2);
    assert.deepEqual(nights[0].concepts, ['Cache KV', 'Scores d’attention', 'Position par rotation (RoPE)', 'Softmax']);
    assert.match(nights[1].head, /4|3/);
    await section.locator('button.night-learn__filter', { hasText: 'Cache KV' }).first().click();
    const filtered = await section.locator('.night-learn__answer').count();
    assert.equal(filtered, 3, 'Cache KV: two answers tonight, one yesterday');
    assert.equal(await tab.locator('.night-learn__given').count(), 0, 'observer: no answer text');
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'no sideways scroll');
    await tab.context().close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log(`night-learn-467: ${before ? 'captured (before)' : 'ok'} · ${shots}`);
} finally { await browser.close(); await bench.stop(); }
