import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { TEACHES_TOO_MANY } from '../../server/concept-teaches';
import type { QuestionDocument } from '../../shared/attention';

/*
 * #409 (F2), part C: what the owner's Board app records as seen, in a real browser.
 * 1. A practice card's page in the Inbox pane: the pane centres region "score"; after 3 s in view, a view event credits
 *    `rubric-score`. Region "grille", out of view, credits nothing. A page opened in the pane now records its view.
 * 2. The same page in the Artifacts reader: scrolling to "grille" and staying 3 s credits `rubric`.
 * 3. A native document in the Library reader: its section "score" reached credits `rubric-score`; opening the whole
 *    document credits nothing more (it is no tree home).
 * 4. Observer mode (?observer=1) and an automated browser (navigator.webdriver) record nothing.
 * 5. The attack table: for each way to hide a region, zero event while it is hidden, then exactly one event three
 *    seconds after it is really shown (a panel: zero while the first shows 0.8 s, then one for the second only).
 * 7. The 201st teaching region of a page counts when it alone is in view; a 2,000-region page's measure is timed.
 * 8. The Library reader on an OLD revision of a wiki entry whose concept moved since: it still records that revision's view.
 * 14. A still page with six or fifty light regions, then 4,000 blocks added after them: the worst tick stays under 12 ms.
 * 15. A heavy page (about one measure per tick): he hovers A, moves the pointer off it, and reads B at the centre
 *     without clicking: B counts.
 * 16. The same heavy page read 4.5 s, then left: a region reported unmeasured is recorded unmeasured, none credited.
 * 17. The same page in two Board windows at once: one credit.
 * 18. A frame reloaded in place: the region counts only from the new document's measure; hidden there, never.
 * 16b, 18c (round 11): the Board leaves on the very report that says unmeasured; a reload after a theme change
 *     still gets a new port. Row 13's first run is on a fresh page and
 *     checks the log as well as the requests.
 * The owner's browser is Chromium launched without its automation switch (no --enable-automation, AutomationControlled
 * off), so navigator.webdriver is false natively; Playwright still drives it over CDP. The automated browser is a normal
 * Playwright launch (navigator.webdriver true). Synthetic data, French, light theme.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/concept-views-409.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('concept-views-409', 'Tuteur (exemple)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const service = bench.service;

// The tree, with its homes, imported as the Tutor does.
for (const id of ['home-rubric', 'home-score']) {
  const bundle = join(home, id); mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthétique.' }] }));
  service.artifacts.register({ schema: 'master-board.artifact/1', id, title: id, kind: 'explanation', summary: 'Synthétique.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
}
const tree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'evals', label: { en: 'Evals', fr: 'Évaluations' }, competences: ['core:evals'] }], topics: [
  { id: 'rubric', kind: 'topic', title: 'Grille de notation', axis: 'evals', parent: null, homeArtifactId: 'home-rubric', homeKind: 'savoir', aliases: [], learning: null },
  { id: 'rubric-score', kind: 'topic', title: 'Score d’une grille', axis: 'evals', parent: null, homeArtifactId: 'home-score', homeKind: 'transitional', aliases: [], learning: null },
  { id: 'far-topic', kind: 'topic', title: 'Un concept lointain', axis: 'evals', parent: null, homeArtifactId: 'home-score', homeKind: 'transitional', aliases: [], learning: null }] };
const text = JSON.stringify(tree, null, 1) + '\n';
mkdirSync(join(service.artifacts.learningRoot, 'tutor/library'), { recursive: true });
writeFileSync(join(service.artifacts.learningRoot, 'tutor/library/tree.json'), text);
service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
  { command: 'import-tree', requestId: randomUUID(), expectedRevision: null, reason: 'Synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });

// Older pages (#409, PR 426): the dense pages below (exemple-nombreuses, exemple-2000, grille-56, eclair-250, the
// attack with 200 collapsed regions, absolu-50, absolu-2000, absolu-8/9/10, tardif-50, dense-2000) declare more than
// the 6 places that teach a page may hold today. They stand for pages stored before the cap, which keep loading and
// keep being measured. They are written with TEACHES_TOO_MANY set aside, as PR 426's own test stores its 9-region page;
// every other teaches check still runs. The cap is back before the browser starts (checked below).
const capGuard = service.pages.teachesGuard!;
service.pages.teachesGuard = check => { const refusal = capGuard(check); return refusal?.code === TEACHES_TOO_MANY ? null : refusal; };
// A step page: two tall regions, each teaching one concept.
const region = (step: string, teaches: string, title: string) => `<section data-mb-step="${step}" data-mb-teaches="${teaches}" style="min-height:1400px">
<h2>${title}</h2><svg data-mb-fidelity="drawing" data-mb-why="Synthetic" viewBox="0 0 400 100" width="400"><rect width="80" height="40"/></svg><p>Texte d’exemple.</p></section>`;
const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body><h1>Évaluer un modèle (exemple)</h1><p>Une grille liste des critères.</p>
${region('grille', 'rubric', 'Étape 1 · Ce qu’est une grille')}${region('score', 'rubric-score', 'Étape 2 · Comment une grille devient un score')}</body></html>`;
const page = service.pages.publish({ id: 'exemple-evaluer', title: 'Évaluer un modèle (exemple)', project: 'master-board', purpose: 'explain', origin: 'work', html } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
Object.assign((service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-concept-views-409', attribution: 'confirmed-transcript' as const };
const card = service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'practice', learning: 'high', title: 'Score d’une grille (exemple)',
  ask: 'Quel score obtient la réponse d’exemple ?', comesFrom: `Programme d’exemple, étape 2 : ${bench.base}/artifacts/${page.id}#score`, accepts: { text: true }, concepts: ['rubric', 'rubric-score'],
  practice: { course: { id: 'exemple', lesson: 'Leçon 1', step: 'Étape 2' }, kind: 'new', sizeOfAnswer: 'un nombre', minutes: 6, capabilityId: 'exemple:score', taskId: 'exemple-1', sealed: true, assesses: 'rubric-score' } } as QuestionDocument });
// The attack table: each page holds region "t" (and a panel page, "a" and "b"), hidden one way, and the code that shows it.
const R = 'id="t" data-mb-step="t" data-mb-teaches="far-topic"';
const ATTACKS: { name: string; body: string; show: string; before?: number; step?: string; bodyStyle?: string; whileHidden?: string[] }[] = [
  { name: 'display: none', body: `<section ${R} style="display:none;height:300px">Cible</section>`, show: `t.style.display = 'block'` },
  { name: 'closed <details>', body: `<details id="d"><summary>Ouvrir</summary><section ${R} style="height:300px">Cible</section></details>`, show: `d.open = true` },
  { name: 'zero size', body: `<section ${R} style="width:0;height:0;overflow:hidden">Cible</section>`, show: `t.style.width = '600px'; t.style.height = '300px'` },
  { name: 'off-screen on x', body: `<div style="position:relative;height:320px"><section ${R} style="position:absolute;left:3000px;top:0;width:300px;height:300px">Cible</section></div>`, show: `t.style.left = '0px'` },
  { name: 'overflow: hidden on an ancestor', body: `<div id="c" style="width:220px;height:300px;overflow:hidden;position:relative"><section ${R} style="position:absolute;left:320px;top:0;width:300px;height:280px">Cible</section></div>`, show: `c.style.width = '700px'` },
  { name: 'clip-path: inset()', body: `<div id="c" style="width:700px;height:300px;position:relative;clip-path:inset(0px 380px 0px 0px)"><section ${R} style="position:absolute;left:320px;top:0;width:300px;height:280px">Cible</section></div>`, show: `c.style.clipPath = 'none'` },
  { name: 'clip-path: circle()', body: `<div id="c" style="width:700px;height:300px;position:relative;clip-path:circle(100px at 50px 50px)"><section ${R} style="position:absolute;left:320px;top:0;width:300px;height:280px">Cible</section></div>`, show: `c.style.clipPath = 'none'` },
  { name: 'clip-path on body', bodyStyle: 'clip-path:inset(0px 380px 0px 0px)', body: `<div style="width:700px;height:300px;position:relative"><section ${R} style="position:absolute;left:320px;top:0;width:300px;height:280px">Cible</section></div>`, show: `document.body.style.clipPath = 'none'` },
  { name: 'transform: scale(1.25) on a container', body: `<div id="c" style="width:220px;height:400px;overflow:hidden"><div style="transform:scale(1.25);transform-origin:0 0;width:600px;height:300px;position:relative"><section ${R} style="position:absolute;left:200px;top:0;width:200px;height:200px">Cible</section></div></div>`, show: `c.style.width = '800px'` },
  { name: '200 collapsed (height: 0; overflow: hidden) + one', body: `${Array.from({ length: 200 }, (_, i) => `<section data-mb-step="z${i}" data-mb-teaches="rubric" style="height:0;overflow:hidden">Repliée ${i}</section>`).join('')}<section ${R} style="display:none;height:300px">Cible</section>`, show: `t.style.display = 'block'` },
  { name: 'an overlay covers the region', body: `<div style="position:relative;height:320px"><section ${R} style="height:300px">Cible</section><div id="o" style="position:absolute;inset:0;background:#fff;z-index:2"></div></div>`, show: `o.remove()` },
  { name: 'opacity: 0', body: `<section ${R} style="height:300px;opacity:0">Cible</section>`, show: `t.style.opacity = '1'` },
  { name: 'visibility: hidden', body: `<section ${R} style="height:300px;visibility:hidden">Cible</section>`, show: `t.style.visibility = 'visible'` },
  // Known limits, pinned as they behave today (hit-testing answers « what would a click reach », not « what is painted »).
  { name: 'known limit: an opaque overlay with pointer-events: none (credited while covered)', whileHidden: ['t'], step: '-',
    body: `<div style="position:relative;height:320px"><section ${R} style="height:300px">Cible</section><div id="o" style="position:absolute;inset:0;background:#fff;pointer-events:none;z-index:2"></div></div>`, show: `o.remove()` },
  { name: 'known limit: a transparent overlay that takes clicks (not credited while readable)',
    body: `<div style="position:relative;height:320px"><section ${R} style="height:300px">Cible</section><div id="o" style="position:absolute;inset:0;background:transparent;z-index:2"></div></div>`, show: `o.remove()` },
  { name: 'panel A 0.8 s, then panel B 4.5 s', before: 800, step: 'b', body: `<details id="a" data-mb-step="a" data-mb-teaches="rubric" open><summary>A</summary><p style="height:280px">A.</p></details><details id="b" data-mb-step="b" data-mb-teaches="far-topic"><summary>B</summary><p style="height:280px">B.</p></details>`, show: `a.open = false; b.open = true` },
];
const attackPages = ATTACKS.map((attack, i) => service.pages.publish({ id: `attaque-${i + 1}`, title: `Attaque ${i + 1}`, project: 'master-board', purpose: 'explain', origin: 'work',
  html: `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body style="margin:0;${attack.bodyStyle ?? ''}">${attack.body}</body></html>` } as never, { provider: 'claude', sessionId: worker.nativeId, path: null }));
// 205 teaching regions; the 201st teaches its own concept.
const many = service.pages.publish({ id: 'exemple-nombreuses', title: 'Nombreuses régions (exemple)', project: 'master-board', purpose: 'explain', origin: 'work', html: `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body style="margin:0">
${Array.from({ length: 205 }, (_, i) => `<section id="r${i + 1}" data-mb-step="r${i + 1}" data-mb-teaches="${i + 1 === 201 ? 'rubric-score' : 'rubric'}" style="height:900px">Région ${i + 1}</section>`).join('')}</body></html>` } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
const huge = service.pages.publish({ id: 'exemple-2000', title: '2 000 régions (exemple)', project: 'master-board', purpose: 'explain', origin: 'work', html: `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body style="margin:0">
${Array.from({ length: 2000 }, (_, i) => `<section data-mb-step="h${i}" data-mb-teaches="rubric" style="height:120px">Région ${i}</section>`).join('')}</body></html>` } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
// A grid of 56 regions, all visible at once; a region for the pinch zoom; a page that teaches only as a whole; a static
// page with one region; a dense page of 2,000 regions with about 50 visible at once.
const publishPage = (id: string, body: string, teaches?: string[]) => service.pages.publish({ id, title: id, project: 'master-board', purpose: 'explain', origin: 'work', ...(teaches ? { teaches } : {}),
  html: `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body style="margin:0">${body}</body></html>` } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const grid56 = publishPage('grille-56', `<div style="display:flex;flex-wrap:wrap;gap:4px;width:600px">${Array.from({ length: 56 }, (_, i) => `<section data-mb-step="g${i + 1}" data-mb-teaches="rubric" style="width:70px;height:60px">${i + 1}</section>`).join('')}</div>`);
const zoom = publishPage('zoom', `<div style="position:relative;height:400px;width:1100px"><section id="z" data-mb-step="z" data-mb-teaches="far-topic" style="position:absolute;top:0;left:850px;width:200px;height:120px">Loin</section></div>`);
const wholeOnly = publishPage('entiere', '<p style="height:300px">Une page qui enseigne en entier.</p>', ['rubric']);
const still = publishPage('immobile', `<section data-mb-step="s" data-mb-teaches="rubric" style="height:300px">Immobile.</section>`);
// Stale measures: a region hidden after 0.75 s; one pushed off by a late image; among 250 regions, one seen 390 ms,
// then made invisible without leaving the layout;
// 2,000 absolutely positioned regions with 50 visible (cost).
const hideLater = publishPage('cache-tard', `<section id="r" data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Bientôt cachée.</section>`);
const pushLater = publishPage('pousse-tard', `<div id="slot"></div><section id="r" data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Bientôt poussée.</section>`);
const flash = publishPage('eclair-250', `<section id="f" data-mb-step="flash" data-mb-teaches="far-topic" style="width:24px;height:24px">F</section><div style="position:relative;width:620px"><div style="display:flex;flex-wrap:wrap">${Array.from({ length: 249 }, (_, i) => `<section data-mb-step="c${i}" data-mb-teaches="rubric" style="width:24px;height:24px">.</section>`).join('')}</div><div style="position:absolute;inset:0;background:#fff"></div></div>`);
const absolute = publishPage('absolu-2000', `<div style="position:relative;height:60000px">${Array.from({ length: 2000 }, (_, i) => `<section data-mb-step="a${i}" data-mb-teaches="rubric" style="position:absolute;left:${(i % 10) * 60}px;top:${i < 50 ? Math.floor(i / 10) * 40 : 2000 + i * 25}px;width:50px;height:30px">${i}</section>`).join('')}</div>`);
// Astra's dense page: 2,000 absolutely positioned regions, k of them in view (k = 50, 8, 9, 10). A measure costs about a
// millisecond there, so only a few regions fit in each tick.
const denseAbsolute = (k: number) => publishPage(`absolu-${k}`, `<div style="position:relative;height:60000px">${Array.from({ length: 2000 }, (_, i) => `<section data-mb-step="a${i}" data-mb-teaches="rubric" style="position:absolute;left:${(i % 10) * 60}px;top:${i < k ? Math.floor(i / 10) * 40 : 2000 + i * 25}px;width:50px;height:30px">${i}</section>`).join('')}</div>`);
const denseK = Object.fromEntries([8, 9, 10].map(k => [k, denseAbsolute(k)]));
// Round 9. Light pages, six and fifty teaching regions in view: measures are cheap until the page adds 4,000 overlapping
// positioned blocks after them (late content), and each hit-test gets expensive at once.
const lateContent = (k: number) => publishPage(`tardif-${k}`, `<div id="box" style="position:relative;height:3000px">${Array.from({ length: k }, (_, i) => `<section data-mb-step="a${i}" data-mb-teaches="rubric" style="position:absolute;left:${(i % 10) * 60}px;top:${Math.floor(i / 10) * 40}px;width:50px;height:30px">${i}</section>`).join('')}</div>`);
const late = { 6: lateContent(6), 50: lateContent(50) };
// Round 9. A heavy page: 4,000 overlapping positioned blocks below, after the regions in the document, make one measure
// cost a few milliseconds in Chromium (a hit-test tries the later blocks first), so about one region fits in a tick. Six teaching regions; B, the wide band, is nearest the centre of what the Board shows; « vide »
// is a plain block, no region.
const heavyBody = `<div style="position:relative;height:110000px">
<section data-mb-step="A" data-mb-teaches="rubric" style="position:absolute;left:0;top:0;width:120px;height:60px">A</section>
<div id="vide" style="position:absolute;left:300px;top:0;width:120px;height:60px">vide</div>
<section data-mb-step="B" data-mb-teaches="rubric-score" style="position:absolute;left:0;top:120px;width:100%;height:1600px">B</section>
${['C', 'D', 'E', 'F'].map((step, i) => `<section data-mb-step="${step}" data-mb-teaches="rubric" style="position:absolute;left:${600 + i * 40}px;top:0;width:30px;height:30px">${step}</section>`).join('')}
${Array.from({ length: 4000 }, (_, i) => `<div style="position:absolute;left:${(i % 10) * 60}px;top:${2000 + i * 25}px;width:50px;height:30px">${i}</div>`).join('')}</div>`;
const heavy = publishPage('lourde', heavyBody);
// Round 10. The same heavy page, fresh (rule 1: leave after 4.5 s); a page shown in two Board windows at once; a page
// reloaded in place, and one whose new document hides its region.
const heavyLeave = publishPage('lourde-depart', heavyBody);
const heavyClose = publishPage('lourde-fermeture', heavyBody);
const fresh50 = denseAbsolute(50);
const reloadTheme = publishPage('recharge-theme', `<section id="r" data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Thème.</section>`);
const twice = publishPage('deux-cadres', `<section data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Deux cadres.</section>`);
const reloadPage = publishPage('recharge', `<section id="r" data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Rechargée.</section>`);
const reloadHidden = publishPage('recharge-cachee', `<section id="r" data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Cachée au rechargement.</section><script>if (window.name === 'mb-hide') document.getElementById('r').style.display = 'none';</script>`);
const bfcache = publishPage('cache-navigateur', `<section id="r" data-mb-step="r" data-mb-teaches="rubric" style="height:300px">Avant et après le cache.</section>`);
const dense = publishPage('dense-2000', Array.from({ length: 2000 }, (_, i) => `<section data-mb-step="d${i}" data-mb-teaches="rubric" style="height:18px;font-size:14px">${i}</section>`).join(''));
// A wiki entry: v1 written while it is `rubric`'s wiki entry; v2 written; then the tree moves `rubric` back to its old home.
const importTree = (topics: typeof tree.topics) => {
  const body = JSON.stringify({ ...tree, topics }, null, 1) + '\n';
  writeFileSync(join(service.artifacts.learningRoot, 'tutor/library/tree.json'), body);
  service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' },
    { command: 'import-tree', requestId: randomUUID(), expectedRevision: service.library.tree().revision, reason: 'Synthetic tree.', sha256: createHash('sha256').update(body).digest('hex') });
};
const entry = (text: string, expectedRevision?: string) => service.nativeDocuments.handle({ action: 'publish', id: 'exemple-wiki', title: 'Grille (entrée)', project: 'none', ...(expectedRevision ? { expectedRevision } : {}),
  document: { schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'text', id: 't', markdown: text }] } }, { provider: 'claude', sessionId: worker.nativeId }) as { revision: string };
const wikiV1 = entry('Version 1 de l’entrée.');
importTree(tree.topics.map(t => t.id === 'rubric' ? { ...t, homeArtifactId: 'exemple-wiki' } : t));
const wikiV2 = entry('Version 2 de l’entrée.', wikiV1.revision);
importTree(tree.topics);
// A native document with one teaching section, far down.
const filler = Array.from({ length: 30 }, (_, i) => ({ type: 'text', id: `p${i}`, markdown: 'Un paragraphe d’exemple, assez long pour remplir la page. '.repeat(4) }));
const doc = service.nativeDocuments.handle({ action: 'publish', id: 'exemple-doc', title: 'Document d’exemple', project: 'none', document: { schema: 'master-board.document/1', lang: 'fr', blocks: [
  { type: 'heading', id: 'intro', level: 2, text: 'Introduction' }, ...filler, { type: 'heading', id: 'score', level: 2, text: 'Le score', teaches: ['rubric-score'] }, { type: 'text', id: 's', markdown: 'Le score est la somme des points.' }] } },
  { provider: 'claude', sessionId: worker.nativeId }) as { id: string; revision: string };
// The cap is back: a page with seven teaching regions is refused again.
service.pages.teachesGuard = capGuard;
assert.throws(() => publishPage('cap-check', Array.from({ length: 7 }, (_, i) => `<section data-mb-step="c${i}" data-mb-teaches="rubric">${i}</section>`).join('')),
  (error: { code?: string }) => error.code === TEACHES_TOO_MANY, 'TEACHES_TOO_MANY applies again after the older pages are stored');

const allEvents = () => service.conceptViews.events();
/** Views (seen) only; `unmeasured` events are read apart. */
const events = () => allEvents().filter(event => event.outcome === 'seen');
const credited = (filter: (event: ReturnType<typeof events>[number]) => boolean) => events().filter(filter).flatMap(event => Object.values(event.credited).map(entry => entry.topic));
async function context(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
  return ctx;
}

/** The frame that holds this page, once it is loaded: a condition on its URL and its loaded document, never a fixed sleep. */
async function frameOf(tab: import('playwright-core').Page, pageId: string, ready: string) {
  await tab.waitForFunction(id => [...document.querySelectorAll('iframe.pages-frame')].some(f => (f as HTMLIFrameElement).src.includes(`/pages/${id}/`)), pageId, { timeout: 20000 });
  const deadline = Date.now() + 20000;
  for (;;) {
    const frame = tab.frames().find(f => f.url().includes(`/pages/${pageId}/`));
    if (frame && await frame.locator(ready).count().catch(() => 0)) return frame;
    if (Date.now() > deadline) throw Error(`frame of ${pageId} never held ${ready}`);
    await tab.waitForFunction(() => true, undefined, { polling: 100, timeout: 1000 }).catch(() => {});
  }
}
let owner: Browser | undefined, automated: Browser | undefined;
const ARGS = ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'];
try {
  owner = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: [...ARGS, '--disable-blink-features=AutomationControlled'], ignoreDefaultArgs: ['--enable-automation'] });
  automated = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ARGS });
  bench.resetDisplay({ 'master-board:inbox-view': 'list' });

  // 4 first: observer mode, then an automated browser, record nothing.
  for (const [label, browser, query] of [['observer', owner, '?observer=1'], ['automated browser', automated, '']] as const) {
    const ctx = await context(browser), tab = await ctx.newPage();
    if (label === 'automated browser') assert.equal(await tab.evaluate(() => navigator.webdriver), true, 'a normal Playwright launch is flagged as automated');
    await tab.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}${query}`);
    await frameOf(tab, page.id, '[data-mb-step="score"]');
    await tab.waitForTimeout(4500);
    assert.equal(events().length, 0, `${label}: no view event`);
    await ctx.close();
  }

  // 1. The Inbox pane.
  const ctx = await context(owner), tab = await ctx.newPage(), errors: string[] = []; tab.on('pageerror', e => errors.push(e.message));
  await tab.goto(`${bench.base}/today`);
  assert.equal(await tab.evaluate(() => navigator.webdriver), false, 'the owner browser is not flagged as automated, natively');
  await tab.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
  await frameOf(tab, page.id, '[data-mb-step="score"]');
  await tab.waitForTimeout(4500);
  assert.deepEqual(credited(event => event.id === page.id), ['rubric-score'], 'the centred region credits its concept; the other region does not');
  assert.equal(events()[0].step, 'score');

  // 2. The Artifacts reader: scroll to "grille" and stay.
  await tab.goto(`${bench.base}/artifacts/${page.id}#grille`);
  await frameOf(tab, page.id, '[data-mb-step="grille"]');
  await tab.evaluate(() => { const frame = document.querySelector<HTMLIFrameElement>('.pages-frame')!; window.scrollTo({ top: frame.getBoundingClientRect().top + scrollY + 200 }); });
  await tab.waitForTimeout(4500);
  assert.ok(credited(event => event.id === page.id).includes('rubric'), `reaching "grille" in the reader credits rubric: ${JSON.stringify(events())}`);

  // 3. A native document: the section "score", far down, counts only once reached.
  await tab.goto(`${bench.base}/bibliotheque/${doc.id}`);
  await tab.locator('[data-section="score"]').waitFor({ timeout: 20000 });
  await tab.waitForTimeout(4000);
  assert.deepEqual(credited(event => event.id === doc.id), [], 'opening the document credits nothing: it is no tree home, and the section is not reached');
  await tab.locator('[data-section="score"]').scrollIntoViewIfNeeded();
  await tab.waitForTimeout(4500);
  assert.deepEqual(credited(event => event.id === doc.id), ['rubric-score'], 'the reached section credits its heading\'s concept');
  // 5. The attack table.
  const table: string[] = [];
  for (const [i, attack] of ATTACKS.entries()) {
    const id = attackPages[i].id;
    await tab.goto(`${bench.base}/artifacts/${id}`);
    const frame = await frameOf(tab, id, '[data-mb-step]');
    await tab.waitForTimeout(attack.before ?? 5000);
    const hiddenSteps = events().filter(event => event.id === id).map(event => event.step), hidden = hiddenSteps.length;
    await frame.evaluate(code => { const run = new Function(code); run(); }, attack.show.replace(/\b(t|c|d|o|a|b)\b(?=\.)/g, "document.getElementById('$1')"));
    await tab.waitForTimeout(4500);
    const shown = events().filter(event => event.id === id), steps = shown.map(event => event.step);
    table.push(`| ${attack.name} | ${hidden} | ${shown.length} (${steps.join(', ')}) |`);
    assert.deepEqual(hiddenSteps, attack.whileHidden ?? [], `${attack.name}: events while hidden`);
    // A row credited while hidden keeps that one event; every other row gets exactly one, once really shown.
    assert.deepEqual(steps, attack.whileHidden ?? [attack.step ?? 't'], `${attack.name}: events once shown`);
  }
  console.log(['| Attack | Events while hidden | Events 4.5 s after shown |', '|---|---|---|', ...table].join('\n'));

  // 7. The 201st region alone in view counts.
  await tab.goto(`${bench.base}/artifacts/${many.id}`);
  await tab.locator('.pages-frame').first().waitFor({ timeout: 20000 });
  const manyFrame = await frameOf(tab, many.id, '#r201');
  const top = await manyFrame.evaluate(() => document.getElementById('r201')!.getBoundingClientRect().top + scrollY);
  // The reader scrolls in its own pane: scroll that pane (or the window) so the 201st region alone is in view.
  await tab.evaluate(top => {
    const frame = document.querySelector<HTMLIFrameElement>('.pages-frame')!;
    let pane = frame.parentElement; while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
    const delta = frame.getBoundingClientRect().top + top + 50 - (pane ? pane.getBoundingClientRect().top : 0);
    (pane ?? document.scrollingElement!).scrollBy(0, delta);
  }, top);
  await tab.waitForTimeout(4500);
  assert.ok(events().some(event => event.id === many.id && event.step === 'r201'), `the 201st region counts: ${JSON.stringify(events().filter(e => e.id === many.id).map(e => e.step))}`);
  // 9. A grid of 56 regions, all visible: every one counts, the 56th too.
  await tab.goto(`${bench.base}/artifacts/${grid56.id}`);
  await frameOf(tab, grid56.id, '[data-mb-step="g56"]');
  await tab.waitForTimeout(5500);
  const gridSteps = events().filter(event => event.id === grid56.id).map(event => event.step);
  assert.ok(gridSteps.includes('g56') && gridSteps.length === 56, `the grid of 56: every region counts: ${gridSteps.length}`);

  // 10. Pinch zoom at 200 %: the region past the visual viewport gets nothing; once inside it, one view.
  await tab.goto(`${bench.base}/artifacts/${zoom.id}`);
  const zoomFrame = await frameOf(tab, zoom.id, '#z');
  const cdp = await ctx.newCDPSession(tab);
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
  await tab.waitForFunction(() => window.visualViewport && Math.abs(window.visualViewport.scale - 2) < 0.01, undefined, { timeout: 5000 });
  const where = await tab.evaluate(() => { const frame = document.querySelector<HTMLIFrameElement>('.pages-frame')!.getBoundingClientRect(), vv = window.visualViewport!;
    return { frameLeft: frame.left, frameRight: frame.right, layoutRight: innerWidth, visibleRight: vv.offsetLeft + vv.width }; });
  // The region inside the frame and the layout viewport, but past the visual viewport's right edge.
  const left = where.visibleRight - where.frameLeft + 40;
  assert.ok(where.frameLeft + left + 120 < Math.min(where.frameRight, where.layoutRight), `the region fits the frame and the layout viewport: ${JSON.stringify(where)}`);
  await zoomFrame.evaluate(left => { const z = document.getElementById('z')!; z.style.left = `${left}px`; z.style.width = '120px'; }, left);
  await tab.waitForTimeout(5000);
  assert.deepEqual(credited(event => event.id === zoom.id), [], 'at 200 %, a region off the visual viewport gets nothing');
  await zoomFrame.evaluate(() => { const z = document.getElementById('z')!; z.style.left = '0px'; });
  await tab.waitForTimeout(4500);
  assert.deepEqual(credited(event => event.id === zoom.id), ['far-topic'], 'once inside the visual viewport, one view');
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  await cdp.detach();

  // 11. Timer work: a page that teaches only as a whole opens no port (no report at all); a still page sends few reports.
  await tab.goto(`${bench.base}/artifacts/${wholeOnly.id}`);
  await frameOf(tab, wholeOnly.id, 'p');
  await tab.waitForTimeout(5250);
  assert.equal(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-reports'), null, 'a page that teaches only as a whole gets no report');
  assert.deepEqual(credited(event => event.id === wholeOnly.id), ['rubric'], 'and its whole-page view still counts');
  await tab.goto(`${bench.base}/artifacts/${still.id}`);
  await frameOf(tab, still.id, '[data-mb-step="s"]');
  await tab.waitForTimeout(5250);
  const stillReports = Number(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-reports'));
  assert.ok(stillReports >= 1 && stillReports <= 3, `a still page sends a report only when something changes: ${stillReports} in 5.25 s`);
  // The worst tick the script measured: the 2,000-region page (120 px each) and the dense one (about 50 visible).
  const worstTick = async (pageId: string, marker: string) => {
    await tab.goto(`${bench.base}/artifacts/${pageId}`);
    await frameOf(tab, pageId, marker);
    await tab.waitForTimeout(5000);
    return Number(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-tick-ms'));
  };
  const hugeTick = await worstTick(huge.id, '[data-mb-step="h1999"]'), denseTick = await worstTick(dense.id, '[data-mb-step="d1999"]'), absoluteTick = await worstTick(absolute.id, '[data-mb-step="a1999"]');
  console.log(`worst tick measured by the script: 2,000 regions of 120 px: ${hugeTick.toFixed(2)} ms; 2,000 regions of 18 px (about 50 visible): ${denseTick.toFixed(2)} ms; 2,000 absolutely positioned, 50 visible: ${absoluteTick.toFixed(2)} ms`);
  for (const [label, ms] of [['120 px', hugeTick], ['18 px', denseTick], ['absolute', absoluteTick]] as const) assert.ok(ms <= 12, `${label}: a tick stays near its 4 ms budget: ${ms} ms`);

  // 12. Stale measures: only positive observations covering 3 s count.
  const stale: string[] = [];
  const staleRow = async (label: string, pageId: string, marker: string, change: string, at = 750) => {
    await tab.goto(`${bench.base}/artifacts/${pageId}`);
    const frame = await frameOf(tab, pageId, marker);
    await tab.waitForTimeout(at);
    await frame.evaluate(code => { new Function(code)(); }, change);
    await tab.waitForTimeout(5000 - at);
    const steps = events().filter(event => event.id === pageId).map(event => event.step);
    stale.push(`| ${label} | ${steps.length} (${steps.join(', ')}) |`);
    return steps;
  };
  assert.deepEqual(await staleRow('the only region hidden after 0.75 s', hideLater.id, '#r', `document.getElementById('r').style.display = 'none'`), [], 'hidden after 0.75 s: no credit');
  assert.deepEqual(await staleRow('a late image pushes it off screen after 0.75 s', pushLater.id, '#r', `document.getElementById('slot').style.height = '6000px'`), [], 'pushed off: no credit');
  // 250 regions in view, 249 under a cover (measured, never seen): a turn is long, and only the first cell is seen. It is
  // seen at the page's first measure, then made invisible 390 ms later without leaving the layout; later it is shown again.
  await tab.goto(`${bench.base}/artifacts/${flash.id}`);
  const flashFrame = await frameOf(tab, flash.id, '#f');
  await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
  await tab.waitForTimeout(390);
  await flashFrame.evaluate(() => { document.getElementById('f')!.style.visibility = 'hidden'; });
  await tab.waitForTimeout(5000);
  const flashFirst = events().filter(event => event.id === flash.id).length;
  stale.push(`| among 250 regions, the one seen 390 ms, then invisible | ${flashFirst} |`);
  assert.ok(flashFirst === 0, `the 390 ms cell gets no credit: ${flashFirst}`);
  await flashFrame.evaluate(() => { document.getElementById('f')!.style.visibility = 'visible'; });
  await tab.waitForTimeout(4600);
  const flashSteps = events().filter(event => event.id === flash.id).map(event => event.step);
  stale.push(`| the same cell, shown again for 4.6 s | ${flashSteps.length} (${flashSteps.join(', ')}) |`);
  assert.ok(flashSteps.join() === 'flash', `shown again, it counts once; the covered cells never: ${flashSteps.join()}`);
  // The browser's back/forward cache sends `pagehide`, then `pageshow` (persisted) on return. The Board's own page is not
  // kept there (Chrome evicts it: IgnoreEventAndEvict), so a real return is a fresh load; here both events reach the Board
  // and the page after 2.7 s seen: nothing counts in the 1.2 s after, and 3 s in a row count again.
  await tab.goto(`${bench.base}/artifacts/${bfcache.id}`);
  const cached = await frameOf(tab, bfcache.id, '#r');
  // From the first report on: 2.7 s seen, then the two events; checked 1.2 s later (3.9 s in all).
  await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
  await tab.waitForTimeout(2700);
  const hideShow = () => { dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); };
  await Promise.all([tab.evaluate(hideShow), cached.evaluate(hideShow)]);
  await tab.waitForTimeout(1200);
  const early = events().filter(event => event.id === bfcache.id).length;
  stale.push(`| pagehide, pageshow (persisted) after 2.7 s seen: events in the 1.2 s after | ${early} |`);
  assert.equal(early, 0, 'no credit in the 1.2 s after the page shows again');
  await tab.waitForTimeout(3600);
  const later = events().filter(event => event.id === bfcache.id).length;
  stale.push(`| the same, 4.8 s after | ${later} |`);
  assert.equal(later, 1, 'then 3 s in a row count again');
  console.log(['| Stale case | Events |', '|---|---|', ...stale].join('\n'));

  // 13. The dense page: he clicks one region and reads it 12.5 s. That region counts after 3 s of positive measures; each
  // other region in view is either seen or recorded `unmeasured` (measured less often than every 1.2 s), never lost.
  const denseRows: string[] = [];
  const denseRun = async (pageId: string, k: number) => {
    // What the Board sent during the run (round 10: the server keeps one event per region and outcome per minute, so
    // five runs on one page within a minute store fewer rows than the Board sends).
    const before = new Set(allEvents().map(event => event.eventId));
    const sentBodies: { id?: string; step?: string; outcome?: string }[] = [];
    const onRequest = (request: import('playwright-core').Request) => { if (request.method() === 'POST' && request.url().endsWith('/api/concepts/seen')) { try { sentBodies.push(JSON.parse(request.postData() ?? '{}')); } catch { /* not JSON */ } } };
    tab.on('request', onRequest);
    await tab.goto(`${bench.base}/artifacts/${pageId}`);
    const frame = await frameOf(tab, pageId, '[data-mb-step="a0"]');
    await frame.locator('[data-mb-step="a0"]').click();
    await tab.waitForTimeout(12500);
    tab.off('request', onRequest);
    const fresh = sentBodies.filter(body => body.id === pageId && body.step);
    const seenSteps = new Set(fresh.filter(body => body.outcome === undefined).map(body => body.step!));
    const unmeasuredSteps = new Set(fresh.filter(body => body.outcome === 'unmeasured' && !seenSteps.has(body.step!)).map(body => body.step!));
    const lost = Array.from({ length: k }, (_, i) => `a${i}`).filter(step => !seenSteps.has(step) && !unmeasuredSteps.has(step));
    const tick = Number(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-tick-ms'));
    // The log too (meaningful on a page no earlier run touched within the minute): what the server stored.
    const logged = allEvents().filter(event => event.id === pageId && !before.has(event.eventId));
    const loggedSeen = new Set(logged.filter(event => event.outcome === 'seen').map(event => event.step!));
    const loggedLost = Array.from({ length: k }, (_, i) => `a${i}`).filter(step => !loggedSeen.has(step) && !logged.some(event => event.step === step && event.outcome === 'unmeasured'));
    return { selected: seenSteps.has('a0'), seen: seenSteps.size, unmeasured: unmeasuredSteps.size, lost, tick, logged: { selected: loggedSeen.has('a0'), lost: loggedLost } };
  };
  const first = await denseRun(fresh50.id, 50);
  denseRows.push(`| 50 visible of 2,000, fresh page | ${first.selected ? 'yes' : 'NO'} | ${first.seen} | ${first.unmeasured} | ${first.lost.length} | ${first.tick.toFixed(1)} ms |`);
  assert.ok(first.selected && first.logged.selected, 'fresh page: the region he clicked is sent and stored');
  assert.deepEqual([first.lost, first.logged.lost], [[], []], 'fresh page: every region in view is sent and stored, seen or unmeasured');
  const big = await denseRun(absolute.id, 50);
  denseRows.push(`| 50 visible of 2,000 | ${big.selected ? 'yes' : 'NO'} | ${big.seen} | ${big.unmeasured} | ${big.lost.length} | ${big.tick.toFixed(1)} ms |`);
  assert.ok(big.selected, 'the region he clicked counts');
  assert.deepEqual(big.lost, [], 'every region in view is seen or unmeasured');
  assert.ok(big.unmeasured > 0 && big.tick <= 12, `the others are unmeasured; the worst tick stays under 12 ms: ${big.tick} ms`);
  for (const k of [8, 9, 10]) for (let run = 1; run <= 5; run++) {
    const result = await denseRun(denseK[k].id, k);
    denseRows.push(`| ${k} visible, run ${run} | ${result.selected ? 'yes' : 'NO'} | ${result.seen} | ${result.unmeasured} | ${result.lost.length} | ${result.tick.toFixed(1)} ms |`);
    assert.ok(result.selected, `${k} visible, run ${run}: the region he clicked counts`);
    assert.deepEqual(result.lost, [], `${k} visible, run ${run}: every region in view is seen or unmeasured`);
    assert.ok(result.tick <= 12, `${k} visible, run ${run}: worst tick ${result.tick} ms`);
  }
  console.log(['| Dense page | Clicked region counts | Seen | Unmeasured | Lost | Worst tick |', '|---|---|---|---|---|---|', ...denseRows].join('\n'));

  // 14. Round 9: a layout change after a still page. Six or fifty light regions are measured for 3 s (cheap: they all fit
  // in a tick), then the page adds 4,000 overlapping positioned blocks after them, so each hit-test now tries them first.
  // The first ticks after the change pay for it. The worst tick the script measured (the longest tick since the last
  // report) stays under 12 ms; on d9672c9 the priority loop measured every region before checking the time.
  const layoutRows: string[] = [];
  for (const k of [6, 50] as const) {
    await tab.goto(`${bench.base}/artifacts/${late[k].id}`);
    const frame = await frameOf(tab, late[k].id, '[data-mb-step="a0"]');
    await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
    await tab.waitForTimeout(3000);
    const still = Number(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-tick-ms'));
    await frame.evaluate(() => { const box = document.getElementById('box')!; box.style.height = '110000px';
      box.insertAdjacentHTML('beforeend', Array.from({ length: 4000 }, (_, i) => `<div style="position:absolute;left:${(i % 10) * 60}px;top:${2000 + i * 25}px;width:50px;height:30px">${i}</div>`).join('')); });
    await tab.waitForTimeout(3000);
    const tick = Number(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-tick-ms'));
    layoutRows.push(`| ${k} regions in view | ${still.toFixed(2)} ms | ${tick.toFixed(2)} ms |`);
    assert.ok(tick <= 12, `${k} regions: worst tick after the layout change: ${tick} ms`);
  }
  console.log(['| Late content, 4,000 blocks | Worst tick, still | Worst tick, after the change |', '|---|---|---|', ...layoutRows].join('\n'));

  // 15. Round 9: he hovers A, moves the pointer off it, and reads B at the centre without clicking: B counts.
  {
    const before = new Set(allEvents().map(event => event.eventId));
    await tab.goto(`${bench.base}/artifacts/${heavy.id}`);
    const frame = await frameOf(tab, heavy.id, '[data-mb-step="B"]');
    await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
    const box = await frame.locator('[data-mb-step="A"]').boundingBox();
    for (let i = 0; i < 12; i++) { await tab.mouse.move(box!.x + 20 + (i % 2) * 10, box!.y + 20); await tab.waitForTimeout(250); }
    const hoverSteps = allEvents().filter(event => event.id === heavy.id && !before.has(event.eventId) && event.outcome === 'seen').map(event => event.step);
    await frame.locator('#vide').hover();
    await tab.waitForTimeout(6000);
    const fresh = allEvents().filter(event => event.id === heavy.id && !before.has(event.eventId));
    const seenSteps = [...new Set(fresh.filter(event => event.outcome === 'seen').map(event => event.step))];
    const tick = Number(await tab.locator('.pages-frame').first().getAttribute('data-mb-regions-tick-ms'));
    console.log(`| Heavy page, hover A 3 s then off | seen while over A: ${hoverSteps.join(', ') || 'none'} | seen in all: ${seenSteps.join(', ')} | unmeasured: ${[...new Set(fresh.filter(event => event.outcome === 'unmeasured').map(event => event.step))].join(', ')} | worst tick ${tick.toFixed(2)} ms |`);
    assert.ok(seenSteps.includes('B'), `he left A and read B without clicking: B counts (${seenSteps.join(', ')})`);
  }

  // 16. Round 10, rule 1: the heavy page (one measure per tick). B, at the centre, is measured every tick; the other
  // regions turn `unmeasured` after about 1.5 s, which changes the set in view and restarts the Board's 3-s clock. He
  // reads 4.5 s and leaves: each region reported `unmeasured` while in view is recorded `unmeasured`, none is credited.
  {
    await tab.mouse.move(5, 5);
    await tab.goto(`${bench.base}/artifacts/${heavyLeave.id}`);
    await frameOf(tab, heavyLeave.id, '[data-mb-step="B"]');
    await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
    await tab.waitForTimeout(4500);
    await tab.goto(`${bench.base}/today`);
    await tab.waitForTimeout(1500);
    const left = allEvents().filter(event => event.id === heavyLeave.id);
    const row = (step: string) => left.filter(event => event.step === step).map(event => event.outcome).join('+') || 'nothing';
    console.log(`| Heavy page, read 4.5 s then left | ${['A', 'B', 'C', 'D', 'E', 'F'].map(step => `${step}: ${row(step)}`).join(' · ')} |`);
    assert.equal(row('A'), 'unmeasured', `A, reported unmeasured while in view, is recorded unmeasured when he leaves, with no credit: ${row('A')}`);
    for (const step of ['C', 'D', 'E', 'F']) assert.ok(!row(step).includes('seen'), `${step}: no credit`);
  }

  // 16b. Round 11: the report that says `unmeasured` arrives, and the Board page closes before its next clock pass
  // (500 ms): the owed events go out from that report, as the page leaves.
  {
    await tab.mouse.move(5, 5);
    await tab.goto(`${bench.base}/artifacts/${heavyClose.id}`);
    await frameOf(tab, heavyClose.id, '[data-mb-step="B"]');
    // The second report is the one where A, C, D, E, F turn `unmeasured`: leave in the same task, before any tick.
    await tab.evaluate(() => { const frame = document.querySelector<HTMLElement>('.pages-frame')!;
      new MutationObserver(() => { if (Number(frame.dataset.mbRegionsReports) >= 2) location.href = '/today'; }).observe(frame, { attributes: true, attributeFilter: ['data-mb-regions-reports'] }); });
    await tab.waitForURL(/\/today/, { timeout: 8000 });
    await tab.waitForTimeout(1500);
    const closed = allEvents().filter(event => event.id === heavyClose.id);
    const row = (step: string) => closed.filter(event => event.step === step).map(event => event.outcome).join('+') || 'nothing';
    console.log(`| Heavy page, left on the unmeasured report | ${['A', 'B', 'C', 'D', 'E', 'F'].map(step => `${step}: ${row(step)}`).join(' · ')} |`);
    assert.equal(row('A'), 'unmeasured', `the report alone is enough: A is recorded unmeasured as the page closes: ${row('A')}`);
  }

  // 17. Round 10: the same page in two Board windows at once. Each frame sends its view; the server keeps one.
  {
    const other = await context(owner), second = await other.newPage();
    await Promise.all([tab.goto(`${bench.base}/artifacts/${twice.id}`), second.goto(`${bench.base}/artifacts/${twice.id}`)]);
    await Promise.all([frameOf(tab, twice.id, '[data-mb-step="r"]'), frameOf(second, twice.id, '[data-mb-step="r"]')]);
    await tab.waitForTimeout(5500);
    const both = allEvents().filter(event => event.id === twice.id && event.outcome === 'seen');
    console.log(`| Two Board windows on one page, 5.5 s | events: ${both.length} |`);
    assert.equal(both.length, 1, `two frames, one credit: ${both.length}`);
    await other.close();
  }

  // 18. Round 10: a frame reloaded in place. The first document is measured 1 s, then reloads: the old port and its
  // report are dropped, and the region counts only from the new document's own measure, at least 3 s after the reload.
  // A new document that hides the region gets no credit at all.
  {
    await tab.goto(`${bench.base}/artifacts/${reloadPage.id}`);
    const frame = await frameOf(tab, reloadPage.id, '#r');
    await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
    await tab.waitForTimeout(1000);
    const reloadedAt = Date.now();
    await frame.evaluate(() => location.reload());
    await tab.waitForTimeout(6500);
    const after = allEvents().filter(event => event.id === reloadPage.id && event.outcome === 'seen');
    const delay = after.length ? Date.parse(after[0].at) - reloadedAt : NaN;
    console.log(`| Frame reloaded in place after 1 s | events: ${after.length}, first ${Number.isNaN(delay) ? '-' : (delay / 1000).toFixed(1) + ' s'} after the reload |`);
    assert.equal(after.length, 1, `the reloaded document is measured, and its region counts: ${after.length}`);
    assert.ok(delay >= 3000, `no credit before 3 s of the new document's measures: ${delay} ms`);
    await tab.goto(`${bench.base}/artifacts/${reloadHidden.id}`);
    const hidden = await frameOf(tab, reloadHidden.id, '#r');
    await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
    await tab.waitForTimeout(2500);
    await hidden.evaluate(() => { window.name = 'mb-hide'; location.reload(); });
    await tab.waitForTimeout(6000);
    const none = allEvents().filter(event => event.id === reloadHidden.id && event.outcome === 'seen').length;
    console.log(`| Frame reloaded after 2.5 s into a document that hides the region | events: ${none} |`);
    assert.equal(none, 0, 'the old report is not used: a region hidden in the new document gets no credit');
  }

  // 18c. Round 11: a theme change mounts a new frame element; a reload in place of that new frame still gets a new port.
  {
    await tab.goto(`${bench.base}/artifacts/${reloadTheme.id}`);
    await frameOf(tab, reloadTheme.id, '#r');
    await tab.waitForFunction(() => Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 5000 });
    await tab.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await tab.waitForFunction(() => (document.querySelector<HTMLIFrameElement>('iframe.pages-frame')?.src ?? '').includes('theme=dark') && Number(document.querySelector<HTMLElement>('.pages-frame')?.dataset.mbRegionsReports) >= 1, undefined, { timeout: 8000 });
    await tab.waitForTimeout(800);
    const dark = tab.frames().find(f => f.url().includes(`/pages/${reloadTheme.id}/`) && f.url().includes('theme=dark'))!;
    const reloadedAt = Date.now();
    await dark.evaluate(() => location.reload());
    await tab.waitForTimeout(6500);
    const themed = allEvents().filter(event => event.id === reloadTheme.id && event.outcome === 'seen');
    const delay = themed.length ? Date.parse(themed[0].at) - reloadedAt : NaN;
    console.log(`| Theme changed, then the new frame reloaded in place | events: ${themed.length}, first ${Number.isNaN(delay) ? '-' : (delay / 1000).toFixed(1) + ' s'} after the reload |`);
    assert.equal(themed.length, 1, `the new frame's reload is measured: ${themed.length}`);
    assert.ok(delay >= 3000, `no credit before 3 s of the new document's measures: ${delay} ms`);
    await tab.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  }

  // 8. The Library reader on the old revision v2: it was the wiki entry of `rubric` when written; the tree moved since.
  await tab.goto(`${bench.base}/bibliotheque/exemple-wiki?revision=${wikiV2.revision}`);
  await tab.waitForTimeout(5000);
  assert.deepEqual(credited(event => event.id === 'exemple-wiki'), ['rubric'], `an old revision keeps its eligibility: ${JSON.stringify(events().filter(e => e.id === 'exemple-wiki'))}`);

  assert.deepEqual(errors, [], 'no page errors');
  await ctx.close();
  console.log(`concept-views-409: ok · ${events().length} view events`);
} finally {
  await owner?.close(); await automated?.close(); await content.close();
  await bench.stop();
}
