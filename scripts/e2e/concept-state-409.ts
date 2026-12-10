import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

/*
 * #409 (F2), part D: Learn › Progress shows each learning topic's state from the server's read model
 * (GET /api/concepts/state), with « lecture non mesurée » apart from « jamais vu ». Synthetic data only, French.
 * Six learning topics, each in one state: seen (a page that teaches it, viewed), unmeasured (a dense page's region the
 * Board could not measure), never, earlier (an old read mark on a page that names it), pending (an unreviewed answer),
 * passed alone (an answer without help, reviewed as a pass), passed (an answer with a hint, reviewed as a pass), and an
 * answer given only in the Inbox (round 2: its date shows; never « aucune réponse »). The unmeasured row shows its page
 * and region in words as a visible link, with a 44 px hit box at 390 that keeps the line height (rounds 2 and 3). Captures the topics section at
 * 1440 and at 390, light theme.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/concept-state-409.ts --no-write -- --out <dir> [--capture-only]
 * --capture-only takes the pictures without the checks (for the « before » pictures on main).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const shots = outAt > 0 ? resolve(process.argv[outAt + 1]) : resolve(import.meta.dirname, '../../.local/e2e/concept-state-409');
const captureOnly = process.argv.includes('--capture-only');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('concept-state-409', 'Tuteur (exemple)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service;
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };

const TOPICS: [id: string, title: string][] = [['grille', 'Grille de notation'], ['score', 'Score d’une grille'], ['lointain', 'Un concept lointain'],
  ['ancien', 'Une lecture ancienne'], ['attente', 'Une réponse en attente'], ['reussi', 'Un exercice réussi seul'], ['aide', 'Un exercice réussi avec un indice'],
  ['inbox', 'Une réponse dans l’Inbox']];
for (const [id] of TOPICS) {
  const bundle = join(home, `home-${id}`); mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthétique.' }] }));
  service.artifacts.register({ schema: 'master-board.artifact/1', id: `home-${id}`, title: `Maison ${id}`, kind: 'explanation', summary: 'Synthétique.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
}
const tree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'evals', label: { en: 'Evals', fr: 'Évaluations' }, competences: ['core:evals'] }],
  topics: TOPICS.map(([id, title]) => ({ id, kind: 'topic', title, axis: 'evals', parent: null, homeArtifactId: `home-${id}`, homeKind: 'savoir', aliases: [], learning: { since: '2026-11-10', goals: ['Synthétique.'], prerequisites: [] } })) };
const text = JSON.stringify(tree, null, 1) + '\n';
mkdirSync(join(service.artifacts.learningRoot, 'tutor/library'), { recursive: true });
writeFileSync(join(service.artifacts.learningRoot, 'tutor/library/tree.json'), text);
service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
  { command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });
const publish = (id: string, html: string, extra: Record<string, unknown> = {}) => service.pages.publish({ id, title: id, project: 'master-board', purpose: 'explain', origin: 'work',
  html: `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body>${html}</body></html>`, ...extra } as never, source);
// Seen: a page that teaches « grille », viewed. Unmeasured: a region of a dense page that teaches « score ».
publish('billet-grille', '<p>Ce qu’est une grille.</p>', { teaches: ['grille'] });
service.conceptViews.record({ eventId: randomUUID(), store: 'page', id: 'billet-grille', version: 1 });
publish('page-dense', '<section data-mb-step="a" data-mb-teaches="score"><h2>Le mécanisme</h2><p>Le score.</p></section>', { title: 'Grille de notation · pas à pas' });
service.conceptViews.record({ eventId: randomUUID(), store: 'page', id: 'page-dense', version: 1, step: 'a', outcome: 'unmeasured' });
// Earlier: an old read mark on a page that names « ancien » (it does not teach it).
publish('source-ancienne', '<p>Une source.</p>', { topics: ['ancien'] });
service.pages.markRead('source-ancienne', 1);
// Answers on the homes: one unreviewed, one reviewed as a pass.
const attempt = (artifactId: string, reviews: { result: string }[], assistance = 'none') => {
  const id = randomUUID(), at = '2026-11-17T09:00:00.000Z';
  service.store.db.prepare('INSERT INTO artifact_attempts VALUES(?,?,?)').run(id, artifactId, JSON.stringify({ id, artifactId, revision: 'r1', questionId: 'q1', taskId: 't1', questionRevision: 'q1',
    text: 'Réponse.', assistance, createdAt: at, recorded: null, reviews: [] }));
  for (const review of reviews) {
    const reviewId = randomUUID();
    service.store.db.prepare('INSERT INTO artifact_reviews VALUES(?,?,?)').run(reviewId, artifactId, JSON.stringify({ id: reviewId, attemptId: id, provider: 'claude', nativeId: null,
      conversationId: `c-${reviewId}`, turnId: 't', status: 'completed', feedback: '', result: review.result, basis: '', createdAt: at, finishedAt: at, error: null }));
  }
};
attempt('home-attente', []);
attempt('home-reussi', [{ result: 'pass' }]);
attempt('home-aide', [{ result: 'pass' }], 'hint');
// An Inbox practice card that assesses « inbox », asked and answered through the real store (part A pins its topic).
Object.assign((service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const asked = service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-concept-state-409', attribution: 'confirmed-transcript' }, { requestId: randomUUID(),
  document: { schema: 'board.question/1', format: 'open', purpose: 'practice', learning: 'high', title: 'Une réponse dans l’Inbox (exemple)', ask: 'Combien de critères ?',
    comesFrom: 'Programme d’exemple, étape 1', accepts: { text: true }, concepts: ['inbox'],
    practice: { course: { id: 'exemple', lesson: 'Leçon 1', step: 'Étape 1' }, kind: 'new', sizeOfAnswer: 'un nombre', minutes: 4, capabilityId: 'exemple:inbox', taskId: 'exemple-inbox', sealed: true, assesses: 'inbox' } } as never });
service.attention.answer(asked.id, { requestId: randomUUID(), revision: asked.revision, contentHash: asked.contentHash, route: 'tool-response', text: 'Trois.' });

const expected: Record<string, string> = { grille: 'vu', score: 'lecture non mesurée', lointain: 'jamais vu', ancien: 'lecture antérieure', attente: 'réponse en attente', reussi: 'réussi seul', aide: 'réussi', inbox: 'réponse en attente' };
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  for (const [width, height, tag] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
    const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    await ctx.addInitScript('globalThis.__name = value => value;');
    await ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const tab = await ctx.newPage(), errors: string[] = []; tab.on('pageerror', error => errors.push(error.message));
    await tab.goto(`${bench.base}/apprendre/progres`);
    // The topics sit in the page's « More » fold (#292): open it as he would.
    await tab.locator('.lov-more__summary').click();
    const section = tab.locator('.atopic-progress');
    await section.waitFor({ timeout: 15000 });
    await tab.waitForFunction(() => [...document.querySelectorAll('.atopic-status')].every(chip => !/chargement|loading/i.test(chip.textContent ?? '')), undefined, { timeout: 15000 });
    // The capture shows the whole section: a taller window at the same width (the layout depends on the width only).
    await tab.setViewportSize({ width, height: 2400 }); await section.scrollIntoViewIfNeeded(); await tab.mouse.move(0, 0);
    await section.screenshot({ path: join(shots, `topics-${tag}.png`) });
    await tab.setViewportSize({ width, height });
    const rows = await tab.locator('.atopic-progress__row').evaluateAll(items => items.map(item => ({ title: item.querySelector('.alist__title')?.textContent ?? '', chip: item.querySelector('.atopic-status')?.textContent ?? '',
      meta: item.querySelector('.atopic-progress__meta')?.textContent ?? '' })));
    console.log(`${tag}: ${rows.map(row => `${row.title} → ${row.meta}`).join(' | ')}`);
    if (!captureOnly) {
      for (const [id, title] of TOPICS) assert.equal(rows.find(row => row.title === title)?.chip, expected[id], `${tag}: ${title}`);
      // Round 2: the page and the region are a visible link, reachable by touch (not a tooltip). Round 3: named in words
      // (the page title, the region's heading), never by id.
      const where = tab.locator('.atopic-progress__row', { hasText: 'Score d’une grille' }).locator('a.atopic-progress__where');
      assert.equal(await where.textContent(), 'Grille de notation · pas à pas, partie «\u202fLe mécanisme\u202f»', 'the unmeasured row names its page and region in words');
      assert.equal(await where.getAttribute('href'), '/artifacts/page-dense');
      // Round 3: the hit box is ≥ 44 px on phone, but the text keeps its line height (no stretched line).
      for (const link of await tab.locator('.atopic-progress__meta a.atopic-progress__link').all()) {
        const measured = await link.evaluate(element => {
          element.scrollIntoView({ block: 'center' });
          const first = element.getBoundingClientRect(), hit = getComputedStyle(element, '::after');
          const x = first.left + Math.min(8, first.width / 2), y = first.top + first.height / 2;
          // The points 20 px above and below the link's centre still reach the link (the invisible target), unless
          // another link's own text sits there (the row title just above): that link keeps its own tap.
          const misses = [y - 20, y + 20].flatMap(at => { const found = document.elementFromPoint(x, at), other = found?.closest('a');
            return found && (found === element || element.contains(found) || (other && other !== element && [...other.getClientRects()].some(rect => at >= rect.top && at <= rect.bottom))) ? [] : [`${element.textContent} @${Math.round(at)}: ${found?.className}`]; });
          const reaches = misses.length === 0;
          // A link may wrap: its box is a whole number of text lines (no padding, no minimum height stretching it).
          const line = parseFloat(getComputedStyle(element).lineHeight), lines = first.height / line;
          return { text: first.height, lines, whole: Math.abs(lines - Math.round(lines)) < 0.1, hit: hit.content === 'none' ? 0 : parseFloat(hit.height), reaches, misses };
        });
        if (tag === 'phone') assert.ok(measured.whole && Math.round(measured.lines) <= 2, `${tag}: the link keeps the text's line height (${measured.text} px, ${measured.lines.toFixed(2)} lines)`);
        if (tag === 'phone') assert.ok(measured.hit >= 44 && measured.reaches, `${tag}: the link's hit box is ${measured.hit} px and reaches ±20 px (${measured.misses.join('; ') || 'yes'})`);
      }
      // Round 2: one source for the last answer. An Inbox answer alone shows its date.
      const inbox = rows.find(row => row.title === 'Une réponse dans l’Inbox')!;
      assert.match(inbox.meta, /dernière réponse .*Inbox/, 'the Inbox answer shows its date');
      assert.doesNotMatch(inbox.meta, /aucune réponse/);
      assert.match(rows.find(row => row.title === 'Une réponse en attente')!.meta, /dernière réponse/);
      assert.match(rows.find(row => row.title === 'Un concept lointain')!.meta, /aucune réponse/);
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `${tag}: no sideways scroll`);
      assert.deepEqual(errors, [], `${tag}: no page errors`);
    }
    await ctx.close();
  }
  console.log(`concept-state-409: ${captureOnly ? 'captured' : 'ok'} · ${shots}`);
} finally { await browser.close(); await bench.stop(); }
