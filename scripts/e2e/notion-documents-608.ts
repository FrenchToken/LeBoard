import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { Bench } from '../chat-bench/server';

/*
 * #608: he writes in a native document like in a Notion page. Synthetic data on the guarded bench:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/notion-documents-608.ts --no-write
 * Types in a paragraph, waits, reloads (text kept, one revision by him); writes after a figure; finds no Edit button;
 * opens the selection bar on the text; an agent republishes without his paragraph and « Restore » brings it back.
 * `--baseline` (run on main) only takes the « before » captures.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/pr-shots-608', baseline ? 'before' : 'after');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const figure = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:12px 14px;font:15px/1.5 system-ui;color:#1d1b18;background:#fbfaf7}</style></head>
<body><label>Inputs <input id="n" type="range" min="1" max="100" value="40"></label><p>Checked: <output id="o">40</output></p>
<script>const n=document.getElementById('n'),o=document.getElementById('o');n.oninput=()=>{o.textContent=n.value};const send=()=>parent.postMessage({protocol:'master-board.figure/1',type:'size',token:new URLSearchParams(location.search).get('boardFigureToken'),height:document.documentElement.scrollHeight},'*');send();</script></body></html>`;
const SENTENCE = 'À retenir : la règle doit tenir pour toute entrée.';
const blocks = [
  { type: 'heading', id: 'propriete', level: 2, text: '1. Tests de propriété' },
  { type: 'text', id: 'propriete-text', markdown: 'Un test de propriété vérifie une règle sur beaucoup d’entrées tirées au hasard.\n\nLe générateur choisit les entrées ; la règle dit ce qui doit rester vrai.' },
  { type: 'interactive', id: 'inputs-figure', entry: 'figures/inputs.html', title: 'Entrées vérifiées', minHeight: 100, maxHeight: 300, fallback: { text: 'Plus d’entrées, plus de cas vus.' } },
  { type: 'heading', id: 'differentiel', level: 2, text: '2. Tests différentiels' },
  { type: 'text', id: 'differentiel-text', markdown: 'Deux programmes, la même entrée : les sorties doivent être égales. Le test compare le code à ce que l’auteur a pensé.' },
];

const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const tutor = bench.chat('tutor-608', 'Tutor', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const tool = bench.service.nativeDocuments;
const agent = { provider: 'claude' as const, sessionId: tutor.nativeId };
const publish = (list: typeof blocks, expectedRevision?: string, id = 'prop-tests') => tool.handle({ action: 'publish', id, title: 'Tests de propriété et tests différentiels', project: 'learning',
  document: { schema: 'master-board.document/1', lang: 'fr', lead: 'Deux façons de tester une règle plutôt qu’un exemple.', blocks: list },
  assets: [{ path: 'figures/inputs.html', text: figure }], ...(expectedRevision ? { expectedRevision } : {}) }, agent) as { revision: string };
publish(blocks);
// The session pause, shortened for the bench (30 s on the Board).
if (!baseline) (tool as { ownerPauseMs: number }).ownerPauseMs = 3000;

let checks = 0;
const check = (ok: unknown, label: string) => { assert.ok(ok, label); checks++; console.error(`pass ${label}`); };
const api = async (path: string) => (await fetch(`${bench.base}${path}`)).json() as Promise<any>;
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });

/** The caret at the end of a paragraph's text, focus in its editor, without scrolling. */
const caretAtEnd = (page: Page, selector: string) => page.evaluate(`(() => {
  const node = document.querySelector(${JSON.stringify(selector)}); const range = document.createRange(); range.selectNodeContents(node); range.collapse(false);
  const s = getSelection(); s.removeAllRanges(); s.addRange(range); node.closest('[contenteditable]').focus({ preventScroll: true });
})()`);
const saved = (page: Page, id = 'prop-tests') => page.waitForResponse(response => response.url().endsWith(`/api/artifacts/${id}/text`) && response.request().method() === 'POST', { timeout: 15_000 });
const textOf = (blocks: { type: string; markdown?: string; text?: string }[]) => blocks.map(block => block.markdown ?? block.text ?? '').join('\n');
/** What the server holds now: his draft when there is one, else the latest revision. */
const held = async (id: string) => { const detail = await api(`/api/artifacts/${id}`); return textOf(detail.ownerDraft?.blocks ?? detail.document.blocks); };
const STALE = /changed while you were writing/;

try {
  for (const [width, theme] of [[1291, 'light'], [390, 'light'], [1291, 'dark']] as const) {
    const tag = `${width}-${theme}`;
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); } catch { /* sandbox */ } }, theme);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
    await page.goto(`${bench.base}/bibliotheque/prop-tests`);
    await page.locator('#b-differentiel-text').waitFor();
    if (baseline) {
      await page.locator('#s-differentiel').hover();
      await page.screenshot({ path: join(out, `document-${tag}.png`) });
      await context.close();
      continue;
    }
    await page.locator('.ndoc-flow__text').first().waitFor();
    check(await page.locator('.ndoc__article').getByRole('button', { name: /^(Edit|Modifier)\b/ }).count() === 0, `${tag}: no Edit button in the document`);
    check(await page.locator('.ndoc__article textarea').count() === 0, `${tag}: no Markdown box`);

    if (width === 1291 && theme === 'light') {
      // 1. After « l'auteur a pensé. »: Enter, his sentence, a quiet « Saved » about 2 s later.
      await caretAtEnd(page, '#b-differentiel-text .md-p');
      await page.keyboard.press('Enter');
      const typedAt = Date.now();
      const [first] = await Promise.all([saved(page), page.keyboard.type(SENTENCE)]);
      check(first.status() === 200 && Date.now() - typedAt >= 1500, `${tag}: his text saves by itself after he stops typing (${Date.now() - typedAt} ms)`);
      await page.locator('.ndoc__saved', { hasText: /^(Saved|Enregistré)$/ }).waitFor();
      await page.screenshot({ path: join(out, `typed-${tag}.png`) });
      // 2. The pause ends the session: one revision by him. Reload: the text is there.
      await page.waitForTimeout(4000);
      await page.reload();
      await page.locator('#b-differentiel-text').waitFor();
      check((await page.locator('#b-differentiel-text').innerText()).includes(SENTENCE), `${tag}: after a reload his sentence is there`);
      const detail = await api('/api/artifacts/prop-tests');
      check(detail.revisions.length === 2 && detail.sectionEdits.differentiel.owner === true, `${tag}: one revision for the session, recorded as his (${detail.revisions.length} revisions)`);
      check(detail.document.blocks[4].markdown.endsWith(`\n\n${SENTENCE}`) && detail.document.blocks[1].markdown === blocks[1].markdown, `${tag}: a new paragraph in his block; other text byte for byte`);
      // 3. Between the figure and the next heading.
      const gap = page.locator('.ndoc-flow.is-gap').first();
      await gap.click();
      const [second] = await Promise.all([saved(page), page.keyboard.type('Après la figure : la courbe monte puis se tasse.')]);
      check(second.status() === 200, `${tag}: text after a figure saves`);
      await page.waitForTimeout(4000);
      await page.reload();
      await page.locator('#b-differentiel-text').waitFor();
      const ids = (await api('/api/artifacts/prop-tests')).document.blocks.map((block: { type: string; id: string; markdown?: string }) => `${block.type}:${block.markdown ?? block.id}`);
      check(ids[2] === 'interactive:inputs-figure' && ids[3] === 'text:Après la figure : la courbe monte puis se tasse.' && ids[4] === 'heading:differentiel', `${tag}: the paragraph is saved after the figure (${ids.join(' | ')})`);
      await page.locator('#s-differentiel').evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: join(out, `after-figure-${tag}.png`) });
      // 4. The passage bar on the editable text.
      await page.locator('#b-propriete-text .md-p').first().dblclick({ position: { x: 30, y: 10 } });
      await page.locator('.note-bar').waitFor({ timeout: 5000 });
      check(await page.locator('.note-bar').getByRole('button', { name: /Highlight|Surligner/ }).count() === 1, `${tag}: the selection bar opens on the text`);
      await page.screenshot({ path: join(out, `selection-${tag}.png`) });
      await page.keyboard.press('Escape');
      // 5. The Tutor republishes without his sentence: the reader shows it, Restore brings it back.
      const read = tool.handle({ action: 'get', id: 'prop-tests' }, agent) as { revision: string; document: { blocks: typeof blocks } };
      publish(read.document.blocks.map(block => (block.id === 'differentiel-text' ? { ...block, markdown: blocks[4].markdown } : block)), read.revision);
      await page.reload();
      const line = page.locator('[data-removed-words]');
      await line.waitFor();
      check((await line.innerText()).includes(SENTENCE) && /Tutor/.test(await line.innerText()), `${tag}: « What changed since you read » shows his removed words and who removed them`);
      await page.screenshot({ path: join(out, `removed-${tag}.png`) });
      await line.getByRole('button', { name: /^(Restore|Remettre)$/ }).click();
      await line.waitFor({ state: 'detached' });
      await page.locator('#b-differentiel-text', { hasText: SENTENCE }).waitFor();
      const back = await api('/api/artifacts/prop-tests');
      check(back.document.blocks.find((block: { id: string }) => block.id === 'differentiel-text').markdown.endsWith(SENTENCE) && back.sectionEdits.differentiel.owner === true, `${tag}: Restore puts his sentence back, as his`);
      await page.locator('#b-differentiel-text').evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: join(out, `restored-${tag}.png`) });
    } else {
      // The phone and the dark theme: he types in a paragraph, it saves, the bar opens on a selection.
      await caretAtEnd(page, '#b-propriete-text .md-p');
      const [done] = await Promise.all([saved(page), page.keyboard.type(` Note ${tag}.`)]);
      check(done.status() === 200, `${tag}: typing saves`);
      await page.locator('.ndoc__saved').waitFor();
      await page.screenshot({ path: join(out, `typed-${tag}.png`) });
      await page.locator('#b-differentiel-text .md-p').first().dblclick({ position: { x: 30, y: 10 } });
      await page.locator('.note-bar').waitFor({ timeout: 5000 });
      check(true, `${tag}: the selection bar opens on the text`);
      await page.waitForTimeout(3500);
    }
    check(errors.length === 0, `${tag}: no client errors (${errors.join(' | ')})`);
    await context.close();
  }
  // #615: no lost words — two tabs, a reload after the notice, a long paste. At 1291 and 390 px, a fresh document each.
  if (!baseline) for (const width of [1291, 390]) {
    const tag = `${width}-615`;
    const id = `no-lost-words-${width}`;
    publish(blocks, undefined, id);
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const errors: string[] = [];
    const open = async () => {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${bench.base}/bibliotheque/${id}`);
      await page.locator('.ndoc-flow__text').first().waitFor();
      return page;
    };
    // 1. Two tabs: A writes, then B writes. B cannot overwrite A; after « Read the new version » both sentences are kept.
    const a = await open(), b = await open();
    await caretAtEnd(a, '#b-differentiel-text .md-p');
    const [aSaved] = await Promise.all([saved(a, id), a.keyboard.type(' Phrase de l’onglet A.')]);
    check(aSaved.status() === 200, `${tag}: tab A saves`);
    await caretAtEnd(b, '#b-propriete-text .md-p');
    const [bRefused] = await Promise.all([saved(b, id), b.keyboard.type(' Phrase de l’onglet B.')]);
    check(bRefused.status() === 409, `${tag}: tab B cannot write over tab A (${bRefused.status()})`);
    await b.locator('[data-writing="stale"]', { hasText: STALE }).waitFor();
    await b.screenshot({ path: join(out, `two-tabs-notice-${tag}.png`) });
    const [bSaved] = await Promise.all([saved(b, id), b.getByRole('button', { name: 'Read the new version' }).click()]);
    check(bSaved.status() === 200, `${tag}: B's words go back into the new version and save`);
    let text = await held(id);
    check(text.includes('Phrase de l’onglet A.') && text.includes('Phrase de l’onglet B.'), `${tag}: both sentences are kept`);
    await a.reload();
    await a.locator('#b-propriete-text', { hasText: 'Phrase de l’onglet B.' }).waitFor();
    check((await a.locator('.ndoc__article').innerText()).includes('Phrase de l’onglet A.'), `${tag}: after a reload, tab A shows both sentences`);
    await a.screenshot({ path: join(out, `two-tabs-both-${tag}.png`) });
    await b.close();
    // 2. Reload right after the notice: an agent publishes while he types; he reloads instead of « Read the new version ».
    await a.waitForTimeout(3500);
    await a.reload();
    await a.locator('.ndoc-flow__text').first().waitFor();
    await caretAtEnd(a, '#b-differentiel-text .md-p');
    await a.keyboard.type(' Mots tapés pendant la publication.');
    const read = tool.handle({ action: 'get', id }, agent) as { revision: string };
    tool.handle({ action: 'section', id, sectionId: 'propriete', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'propriete-text', markdown: 'Texte réécrit par l’agent.' }] }, agent);
    const refused = await saved(a, id);
    check(refused.status() === 409, `${tag}: his save after the agent's publish is refused`);
    await a.locator('[data-writing="stale"]', { hasText: STALE }).waitFor();
    // The document moved on (the agent's revision): after a reload his kept words are offered, never put back alone.
    await a.reload();
    const offer = a.locator('[data-kept-words]');
    await offer.waitFor();
    check((await offer.innerText()).includes('Mots tapés pendant la publication.'), `${tag}: after a reload, his kept words are offered with Restore`);
    await offer.scrollIntoViewIfNeeded();
    await a.screenshot({ path: join(out, `kept-offer-${tag}.png`) });
    const [again] = await Promise.all([saved(a, id), offer.getByRole('button', { name: 'Restore' }).click()]);
    check(again.status() === 200, `${tag}: Restore saves them over the new version`);
    await a.locator('#b-differentiel-text', { hasText: 'Mots tapés pendant la publication.' }).waitFor();
    text = await held(id);
    check(text.includes('Mots tapés pendant la publication.') && text.includes('Texte réécrit par l’agent.'), `${tag}: his words and the agent's change are both there`);
    await a.screenshot({ path: join(out, `reload-after-notice-${tag}.png`) });
    // 3. A 69 KB paste saves; 210,000 characters in one section is refused in plain words, and the text stays.
    const paste = 'Notes collées depuis un long document de travail. '.repeat(1400);
    await caretAtEnd(a, '#b-differentiel-text .md-p');
    await a.keyboard.press('Enter');
    const [long] = await Promise.all([saved(a, id), a.keyboard.insertText(paste)]);
    check(long.status() === 200 && Number(long.request().postDataBuffer()?.length ?? 0) > 69_000, `${tag}: a ${Math.round(Number(long.request().postDataBuffer()?.length ?? 0) / 1024)} KB paste saves`);
    check((await held(id)).includes(paste.trim()), `${tag}: the server holds the whole paste`);
    let sent = 0;
    a.on('request', request => { if (request.url().endsWith(`/api/artifacts/${id}/text`)) sent++; });
    await a.keyboard.press('Enter');
    await a.keyboard.insertText('y'.repeat(210_000));
    const note = a.locator('[data-writing="too-large"]');
    await note.waitFor({ timeout: 15_000 });
    check(sent === 0 && /Too long to save/.test(await note.innerText()), `${tag}: above the limit nothing is sent and he is told why`);
    await note.scrollIntoViewIfNeeded();
    await a.screenshot({ path: join(out, `too-long-${tag}.png`) });
    await a.reload();
    // 280,000 characters take a while to load into the editor after a reload.
    await note.waitFor({ timeout: 45_000 });
    check((await a.locator('.ndoc__article').innerText()).includes('y'.repeat(1000)), `${tag}: after a reload the too-long text is still on screen`);
    check(errors.length === 0, `${tag}: no client errors (${errors.join(' | ')})`);
    await context.close();
  }
  // #615 follow-ups (Sol re-test): duplicate tab, delayed conflict, closed tab at 1291 px; a deep-section lock at 390 px.
  if (!baseline) {
    const tag = '1291-followups';
    const id = 'followups-1291';
    publish(blocks, undefined, id);
    const context = await browser.newContext({ viewport: { width: 1291, height: 900 } });
    const errors: string[] = [];
    const open = async (sessionTab?: string) => {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      // Chrome « Duplicate tab » copies the sessionStorage, tab id included.
      if (sessionTab) await page.addInitScript(value => { try { sessionStorage.setItem('master-board:tab-id', value); } catch { /* sandbox */ } }, sessionTab);
      await page.goto(`${bench.base}/bibliotheque/${id}`);
      await page.locator('.ndoc-flow__text').first().waitFor();
      return page;
    };
    const keys = (page: Page) => page.evaluate(`Object.keys(localStorage).filter(k => k.startsWith('master-board:owner-words:${id}:'))`) as Promise<string[]>;
    const publishAgent = (markdown: string) => {
      const read = tool.handle({ action: 'get', id }, agent) as { revision: string };
      tool.handle({ action: 'section', id, sectionId: 'propriete', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'propriete-text', markdown }] }, agent);
    };

    // 1. Delayed conflict: the agent publishes while his save is on its way; he keeps typing until the refusal comes back.
    const a = await open();
    let held1 = true;
    await a.route(`**/api/artifacts/${id}/text`, async route => {
      if (held1) { held1 = false; publishAgent('Version de l’agent, publiée pendant l’envoi.'); await new Promise(done => setTimeout(done, 1500)); }
      await route.continue();
    });
    await caretAtEnd(a, '#b-differentiel-text .md-p');
    await a.keyboard.type(' Premiers mots.');
    await a.waitForRequest(request => request.url().endsWith(`/api/artifacts/${id}/text`));
    await a.keyboard.type(' Mots tapés pendant l’envoi.');
    await a.locator('[data-writing="stale"]').waitFor();
    const [afterConflict] = await Promise.all([saved(a, id), a.getByRole('button', { name: 'Read the new version' }).click()]);
    check(afterConflict.status() === 200, `${tag}: after a delayed conflict his words go back and save`);
    let text = await held(id);
    check(text.includes('Premiers mots.') && text.includes('Mots tapés pendant l’envoi.') && text.includes('publiée pendant l’envoi'), `${tag}: the words typed while the save ran are kept, with the agent's version`);
    await a.unroute(`**/api/artifacts/${id}/text`);

    // 2. Duplicate tab: B is locked with words kept; a duplicate of B (same sessionStorage) writes too; B's words stay.
    await a.waitForTimeout(3500);
    const b = await open();
    const bTab = await b.evaluate(`sessionStorage.getItem('master-board:tab-id')`) as string;
    await caretAtEnd(b, '#b-differentiel-text .md-p');
    await b.keyboard.type(' Mots de l’onglet B.');
    publishAgent('L’agent publie encore.');
    await b.locator('[data-writing="stale"]').waitFor({ timeout: 15_000 });
    const duplicate = await open(bTab);
    const dTab = await duplicate.evaluate(`sessionStorage.getItem('master-board:tab-id')`) as string;
    check(dTab !== bTab, `${tag}: a duplicated tab takes its own id (${bTab} → ${dTab})`);
    await caretAtEnd(duplicate, '#b-propriete-text .md-p');
    const [dupSaved] = await Promise.all([saved(duplicate, id), duplicate.keyboard.type(' Mots du double.')]);
    check(dupSaved.status() === 200, `${tag}: the duplicate saves`);
    const left = await b.evaluate(`localStorage.getItem('master-board:owner-words:${id}:${bTab}') || ''`) as string;
    check(left.includes('Mots de l’onglet B.'), `${tag}: tab B's kept words are untouched by the duplicate`);
    const [bSaved] = await Promise.all([saved(b, id), b.getByRole('button', { name: 'Read the new version' }).click()]);
    check(bSaved.status() === 200 && (await held(id)).includes('Mots de l’onglet B.') && (await held(id)).includes('Mots du double.'), `${tag}: B's and the duplicate's words are both saved`);
    await duplicate.close(); await b.close();

    // 3. Closed tab: words typed, the save cannot leave, the tab closes; the next tab offers them at once.
    await a.waitForTimeout(3500);
    await a.reload();
    await a.locator('.ndoc-flow__text').first().waitFor();
    // The server cannot take the save (its keepalive on close included): only the browser keeps his words.
    const ownerText = tool.ownerText.bind(tool);
    tool.ownerText = (() => { throw new Error('Bench: the server is down.'); }) as typeof tool.ownerText;
    await caretAtEnd(a, '#b-differentiel-text .md-p');
    await a.keyboard.type(' Écrit juste avant de fermer.');
    await a.close({ runBeforeUnload: true });
    await new Promise(done => setTimeout(done, 300));
    tool.ownerText = ownerText;
    check(!(await held(id)).includes('Écrit juste avant de fermer.'), `${tag}: the closed tab's words never reached the server`);
    const c = await open();
    const offer = c.locator('[data-kept-words]', { hasText: 'Écrit juste avant de fermer.' });
    await offer.waitFor({ timeout: 5000 });
    check(true, `${tag}: a closed tab's words are offered at once in the next tab`);
    await c.screenshot({ path: join(out, `closed-tab-offer-${tag}.png`) });
    const [restored] = await Promise.all([saved(c, id), offer.getByRole('button', { name: 'Restore' }).click()]);
    check(restored.status() === 200 && (await held(id)).includes('Écrit juste avant de fermer.'), `${tag}: Restore saves them`);
    check((await keys(c)).length <= 1, `${tag}: the closed tab's entry is taken once`);
    check(errors.length === 0, `${tag}: no client errors (${errors.join(' | ')})`);
    await context.close();

    // 4. 390 px: he writes deep in a long document; an agent publishes; the warning is in view where he is.
    const deepId = 'deep-390';
    const deep = [...blocks.slice(0, 3), ...Array.from({ length: 10 }, (_, i) => [
      { type: 'heading', id: `partie-${i + 1}`, level: 2, text: `${i + 3}. Partie ${i + 1}` },
      { type: 'text', id: `partie-${i + 1}-text`, markdown: Array.from({ length: 4 }, () => 'Un paragraphe assez long pour remplir l’écran d’un téléphone, avec une règle et un exemple.').join('\n\n') },
    ]).flat()] as typeof blocks;
    publish(deep, undefined, deepId);
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p = await phone.newPage();
    await p.goto(`${bench.base}/bibliotheque/${deepId}`);
    await p.locator('.ndoc-flow__text').first().waitFor();
    await p.locator('#b-partie-9-text .md-p').last().scrollIntoViewIfNeeded();
    await caretAtEnd(p, '#b-partie-9-text .md-p:last-child');
    await p.keyboard.type(' Écrit au fond du document.');
    const read = tool.handle({ action: 'get', id: deepId }, agent) as { revision: string };
    tool.handle({ action: 'section', id: deepId, sectionId: 'propriete', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'propriete-text', markdown: 'L’agent change le début.' }] }, agent);
    const warning = p.locator('[data-writing="stale"]');
    await warning.waitFor({ timeout: 15_000 });
    await p.waitForTimeout(300);
    const box = await warning.boundingBox(), bar = await p.locator('.ndoc-cbar').boundingBox();
    const below = bar ? bar.y + bar.height : 0;
    check(box !== null && box.y >= below && box.y + box.height <= 844, `390-followups: the warning is in view deep in the document, below the Contents bar (top ${Math.round(box?.y ?? -1)}, bar ends ${Math.round(below)})`);
    check(await p.locator('#b-partie-9-text').isVisible(), '390-followups: the paragraph he wrote in is still in view');
    await p.screenshot({ path: join(out, `deep-lock-390-followups.png`) });
    await phone.close();
  }
  console.error(`notion-documents-608: ${checks} checks passed${baseline ? ' (baseline captures only)' : ''}. Captures in ${out}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await content.close?.();
  process.exit(process.exitCode ?? 0);
}
