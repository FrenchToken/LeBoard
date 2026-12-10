import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import type { CardPreview } from '../../shared/question-preview';

// Synthetic data only. The guard supplies a temporary HOME, data folder and disabled jobs.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/card-previews.ts --no-write --shots output/playwright/card-previews
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const phase = arg('--phase') ?? 'after';
assert.ok(phase === 'before' || phase === 'after');
const out = resolve(arg('--shots') ?? 'output/playwright/card-previews', phase);
mkdirSync(out, { recursive: true });
// Use the installed encoder through a temporary link. Never install into the real browser cache.
const encoder = arg('--ffmpeg') ?? ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync);
if (!encoder) throw Error('Pass --ffmpeg with an installed encoder.');
const revision = JSON.parse(readFileSync(new URL('../../node_modules/playwright-core/browsers.json', import.meta.url), 'utf8')).browsers.find((item: { name: string }) => item.name === 'ffmpeg').revision;
const cache = join(home, 'recording-tools'), encoderDir = join(cache, `ffmpeg-${revision}`);
mkdirSync(encoderDir, { recursive: true });
symlinkSync(encoder, join(encoderDir, process.platform === 'darwin' ? 'ffmpeg-mac' : 'ffmpeg-linux'));
process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
const { chromium } = await import('playwright-core');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('preview-worker', 'Synthetic preview worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_preview_test', attribution: 'confirmed-transcript' as const };
const html = (capacity: number) => `<div class="v-screen"><header>Illustrative queue settings</header><div><table class="v-table"><tr><th>Setting</th><th>Value</th></tr><tr><td>Queue capacity</td><td id="capacity">${capacity} tasks</td></tr><tr><td>Worker count</td><td id="unchanged">1 worker</td></tr></table></div></div><script>window.unwantedScript = true</script>`;
const pictures: CardPreview = {
  today: { caption: 'Illustrative queue: today', html: html(2), rows: [{ name: 'Capacity', value: '2 tasks' }] },
  options: {
    five: { caption: 'Illustrative queue: five tasks', html: html(5), rows: [{ name: 'Capacity', value: '5 tasks' }] },
    eight: { caption: 'Illustrative queue: eight tasks', html: html(8), rows: [{ name: 'Capacity', value: '8 tasks' }] },
  },
};
const drawing: CardPreview = {
  today: { caption: 'Illustrative direct route', draw: { nodes: [
    { id: 'worker', kind: 'agent', label: 'Worker', value: 'Idle' }, { id: 'store', kind: 'database', label: 'Store', value: 'Ready' },
    { id: 'log', kind: 'file', label: 'Run log', value: '1 entry' },
  ], edges: [{ from: 'worker', to: 'store', label: 'writes' }, { from: 'worker', to: 'log', label: 'appends' }] } },
  options: { queue: { caption: 'Illustrative queued route', draw: { nodes: [
    { id: 'queue', kind: 'queue', label: 'Queue', value: '2 tasks' }, { id: 'worker', kind: 'agent', label: 'Active worker', value: 'Running', status: 'blocked' },
    { id: 'log', kind: 'file', label: 'Run log', value: '1 entry' },
  ], edges: [{ from: 'queue', to: 'worker', label: 'feeds' }, { from: 'worker', to: 'log', label: 'appends' }] } } },
};
function ask(title: string, preview: CardPreview, options: { id: string; label: string }[]) {
  return bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title, ask: 'Compare these illustrative settings.',
    comesFrom: 'Check how an option changes its preview.', standsNow: 'All values and labels are synthetic.', accepts: { text: true }, preview, options,
  } });
}
const pictureCard = ask('Synthetic HTML preview', pictures, [{ id: 'five', label: 'Five tasks' }, { id: 'eight', label: 'Eight tasks' }]);
const drawCard = ask('Synthetic drawing preview', drawing, [{ id: 'queue', label: 'Route via queue' }, { id: 'direct', label: 'Keep direct route' }]);
// One part feeds three (then four): a level wider than a phone card.
const part = (id: string, label: string) => ({ id, kind: 'file' as const, label, value: 'Ready' });
const wideCard = ask('Synthetic wide level preview', {
  today: { caption: 'Illustrative fan-out: three reports', draw: { nodes: [{ id: 'worker', kind: 'agent', label: 'Worker', value: 'Running' }, part('a', 'Report A'), part('b', 'Report B'), part('c', 'Report C')],
    edges: [{ from: 'worker', to: 'a', label: 'writes' }, { from: 'worker', to: 'b', label: 'writes' }, { from: 'worker', to: 'c', label: 'writes' }] } },
  options: { four: { caption: 'Illustrative fan-out: four reports', draw: { nodes: [{ id: 'worker', kind: 'agent', label: 'Worker', value: 'Running' }, part('a', 'Report A'), part('b', 'Report B'), part('c', 'Report C'), part('d', 'Report D')],
    edges: [{ from: 'worker', to: 'a', label: 'writes' }, { from: 'worker', to: 'b', label: 'writes' }, { from: 'worker', to: 'c', label: 'writes' }, { from: 'worker', to: 'd', label: 'writes' }] } } },
}, [{ id: 'four', label: 'Four reports' }, { id: 'three', label: 'Keep three' }]);
// A trailing stylesheet stays in body. Only its CSS changes; the visible markup is identical.
const styledHTML = (size: number) => `<div id="styled-content">Synthetic stylesheet change.</div><style>#styled-content{font-size:${size}px}</style>`;
const styleCard = ask('Synthetic body stylesheet preview', {
  today: { html: styledHTML(18) },
  options: { large: { html: styledHTML(32) }, normal: { html: styledHTML(18) } },
}, [{ id: 'large', label: 'Large type' }, { id: 'normal', label: 'Normal type' }]);
const open = async (page: Page, id: string) => {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(id)}`);
  await page.locator('.cdeck').waitFor();
  await page.waitForFunction(() => !document.querySelector('.qform[aria-busy="true"]'));
};
const choose = (page: Page, label: string) => page.locator('.qopts__item').filter({ hasText: label }).click();

/** Sample actual computed frames, including animations in the inert picture document. */
async function sample(page: Page) {
  await page.evaluate(() => {
    const frames: any[] = [];
    (window as any).previewFrames = frames;
    const until = performance.now() + 1500;
    function tick() {
      const root = document.querySelector('.cdeck')!;
      const frame = root.querySelector<HTMLIFrameElement>('iframe.is-current');
      const doc = frame?.contentDocument;
      const current = doc?.querySelector('#capacity')?.getBoundingClientRect();
      const body = doc?.body?.getBoundingClientRect();
      const regions = [...doc?.querySelectorAll('.cscene__change') ?? []].map(node => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, opacity: getComputedStyle(node).opacity }; });
      const animations = [...root.getAnimations({ subtree: true }), ...doc?.getAnimations() ?? []].map(animation => ({
        duration: animation.effect?.getTiming().duration,
        target: (animation.effect as KeyframeEffect)?.target?.getAttribute('class'),
      }));
      frames.push({
        edges: [...root.querySelectorAll<SVGGElement>('.cfig-edge')].map(edge => ({ id: edge.dataset.edge, opacity: Number(getComputedStyle(edge).opacity), d: getComputedStyle(edge.querySelector('path')!).getPropertyValue('d'), mid: getComputedStyle(edge.querySelector('.cfig-edge__mid') ?? edge).transform, label: edge.querySelector('text')?.textContent ?? null })),
        nodes: [...root.querySelectorAll<SVGGElement>('.cfig-node')].map(node => ({ id: node.dataset.node, transform: getComputedStyle(node).transform, opacity: Number(getComputedStyle(node).opacity), ghosts: node.querySelectorAll('foreignObject').length })),
        pictures: [...root.querySelectorAll('iframe')].map(node => ({ previous: node.classList.contains('is-previous'), opacity: Number(getComputedStyle(node).opacity) })),
        regions, capacity: current && { x: current.x, y: current.y, width: current.width, height: current.height },
        body: body && { x: body.x, y: body.y, width: body.width, height: body.height }, animations,
      });
      if (performance.now() < until) requestAnimationFrame(tick); else (window as any).previewSamplingDone = true;
    }
    (window as any).previewSamplingDone = false;
    requestAnimationFrame(tick);
  });
}
async function samples(page: Page): Promise<any[]> {
  await page.waitForFunction(() => (window as any).previewSamplingDone);
  return page.evaluate(() => (window as any).previewFrames);
}
/** The figure fits its box: every shown node and arrow is inside the visible figure, nothing scrolls, no dead band. */
async function figureFit(page: Page) {
  return page.evaluate(() => {
    const scroll = document.querySelector('.cfig-scroll')!, svg = scroll.querySelector('svg')!;
    const box = scroll.getBoundingClientRect(), picture = svg.getBoundingClientRect();
    const shown = [...svg.querySelectorAll<SVGGraphicsElement>('.cfig-node:not(.is-absent), .cfig-edge:not(.is-absent) > path')];
    const parts = shown.map(node => { const b = node.getBoundingClientRect(); return { name: node.closest('[data-node],[data-edge]')?.getAttribute('data-node') ?? node.closest('[data-edge]')?.getAttribute('data-edge'), left: b.left, right: b.right, top: b.top, bottom: b.bottom }; });
    const outside = parts.filter(part => part.left < box.left - 1 || part.right > box.right + 1 || part.top < box.top - 1 || part.bottom > box.bottom + 1);
    const top = Math.min(...parts.map(part => part.top)), bottom = Math.max(...parts.map(part => part.bottom));
    const scale = picture.width / svg.viewBox.baseVal.width;
    return { scale, box: { width: box.width, height: box.height }, picture: { width: picture.width, height: picture.height }, scrolls: scroll.scrollWidth > scroll.clientWidth + 1, outside, deadBelow: box.bottom - bottom, deadAbove: top - box.top };
  });
}
const results: { name: string; checks: string[]; video: string | null }[] = [];
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const name = `${theme}-${width}`;
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, recordVideo: { dir: out, size: { width, height: 1000 } } });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme }) => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); }, { theme });
    const page = await context.newPage(), errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await open(page, pictureCard.id);
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme, 'the saved theme matches the capture');
    await page.waitForFunction(() => document.querySelector<HTMLIFrameElement>('iframe.is-current')?.contentDocument?.querySelector('#capacity'));
    await page.screenshot({ path: join(out, `${name}-html-today.png`), fullPage: true });
    await sample(page);
    await choose(page, 'Five tasks');
    await page.waitForTimeout(280);
    await page.locator('.cscene__frames').evaluate(node => node.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `${name}-html-change.png`), fullPage: true });
    const htmlFrames = await samples(page);
    assert.ok(htmlFrames.some(frame => frame.pictures.length === 2 && frame.pictures.some((picture: any) => picture.opacity > 0 && picture.opacity < 1)), 'both HTML pictures cross-fade');
    assert.ok(htmlFrames.some(frame => frame.animations.some((animation: any) => animation.duration === 200)), 'the cross-fade lasts 200 ms');
    if (phase === 'after') {
      assert.ok(htmlFrames.some(frame => frame.regions.some((region: any) => frame.capacity && Math.abs(region.x - frame.capacity.x) < 1 && Math.abs(region.width - frame.capacity.width) < 1)), 'only the changed table cell is outlined');
      assert.ok(htmlFrames.some(frame => frame.animations.some((animation: any) => animation.duration === 1200 && animation.target === 'cscene__change')), 'the region outline lasts 1.2 s');
      const doc = await page.locator('iframe.is-current').elementHandle();
      assert.equal(await doc!.evaluate(frame => (frame as HTMLIFrameElement).contentDocument?.querySelectorAll('.cscene__change').length), 0, 'the outline is removed after 1.2 s');
    }
    await sample(page);
    await choose(page, 'Eight tasks');
    const second = await samples(page);
    if (phase === 'after') assert.ok(second.some(frame => frame.regions.length === 1), 'switching directly between options repeats the outline');
    await choose(page, 'Five tasks');
    await choose(page, 'Eight tasks');
    await page.waitForTimeout(350);
    assert.equal(await page.locator('iframe').count(), 1, 'rapid switches retire old frames');
    assert.equal(await page.locator('iframe').evaluate(frame => (frame as HTMLIFrameElement).contentDocument?.querySelector('#capacity')?.textContent), '8 tasks');
    assert.equal(await page.locator('iframe').getAttribute('sandbox'), 'allow-same-origin');
    assert.equal(await page.locator('iframe').getAttribute('inert'), '');
    assert.equal(await page.locator('iframe').evaluate(frame => (frame as HTMLIFrameElement).contentDocument?.querySelectorAll('script').length), 0);
    await page.locator('.cdeck__today').click();
    await page.waitForTimeout(350);
    assert.equal(await page.locator('iframe').evaluate(frame => (frame as HTMLIFrameElement).contentDocument?.querySelectorAll('.cscene__change').length), 0, 'today has no changed region');
    await open(page, styleCard.id);
    await page.waitForFunction(() => {
      const doc = document.querySelector<HTMLIFrameElement>('iframe.is-current')?.contentDocument;
      return doc?.querySelector('body > style') && getComputedStyle(doc.querySelector('#styled-content')!).fontSize === '18px';
    });
    await page.screenshot({ path: join(out, `${name}-body-style-today.png`), fullPage: true });
    await sample(page);
    await choose(page, 'Large type');
    await page.waitForTimeout(280);
    await page.locator('.cscene__frames').evaluate(node => node.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `${name}-body-style-change.png`), fullPage: true });
    const styleFrames = await samples(page);
    assert.equal(await page.locator('iframe.is-current').evaluate(frame => getComputedStyle((frame as HTMLIFrameElement).contentDocument!.querySelector('#styled-content')!).fontSize), '32px');
    if (phase === 'after') assert.ok(styleFrames.some(frame => frame.regions.some((region: any) => region.width > 0 && region.height > 0 && Number(region.opacity) > 0
      && frame.body && Math.abs(region.x - frame.body.x) < 1 && Math.abs(region.y - frame.body.y) < 1
      && Math.abs(region.width - frame.body.width) < 1 && Math.abs(region.height - frame.body.height) < 1)), 'a CSS-only change in a trailing body stylesheet outlines the visible body, never a 0 x 0 style element');
    await open(page, drawCard.id);
    await page.screenshot({ path: join(out, `${name}-draw-today.png`), fullPage: true });
    const start = await page.locator('[data-node="worker"]').evaluate(node => getComputedStyle(node).transform);
    await page.locator('[data-node="worker"]').evaluate(node => (window as any).originalWorker = node);
    // Before #150, arrows had no `data-edge` and jumped to their new course.
    const edgeStart = phase === 'after' ? await page.locator('[data-edge="worker>log"] > path').evaluate(node => getComputedStyle(node).getPropertyValue('d')) : null;
    const midStart = phase === 'after' ? await page.locator('[data-edge="worker>log"] .cfig-edge__mid').evaluate(node => getComputedStyle(node).transform) : null;
    // A fixed page clip: an element screenshot would wait until the figure stops resizing, after the morph.
    await page.locator('.cdeck__figure').evaluate(node => node.scrollIntoView({ block: 'start' }));
    const figureBox = (await page.locator('.cdeck__figure').boundingBox())!;
    const clip = { x: figureBox.x, y: figureBox.y, width: figureBox.width, height: Math.max(figureBox.height, 440) };
    await sample(page);
    await choose(page, 'Route via queue');
    // A frame sequence of the morph: 0, 70, 140, 210 and 350 ms after the click.
    for (const [index, wait] of [0, 70, 70, 70, 140].entries()) {
      if (wait) await page.waitForTimeout(wait);
      await page.screenshot({ path: join(out, `${name}-draw-morph-${index}.png`), clip, animations: 'allow' });
    }
    const drawFrames = await samples(page);
    const end = await page.locator('[data-node="worker"]').evaluate(node => getComputedStyle(node).transform);
    assert.notEqual(start, end);
    assert.equal(await page.locator('[data-node="worker"]').evaluate(node => (window as any).originalWorker === node), true, 'the shared SVG group keeps its identity');
    assert.ok(drawFrames.some(frame => frame.nodes.some((node: any) => node.id === 'worker' && node.transform !== start && node.transform !== end)), 'the shared node passes through intermediate positions');
    for (const id of ['queue', 'store']) assert.ok(drawFrames.some(frame => frame.nodes.some((node: any) => node.id === id && node.opacity > 0 && node.opacity < 1)), `${id} fades`);
    assert.ok(drawFrames.some(frame => frame.animations.some((animation: any) => animation.duration === 280)), 'the drawing morph lasts 280 ms');
    if (phase === 'after') assert.ok(drawFrames.some(frame => frame.nodes.some((node: any) => node.id === 'worker' && node.ghosts === 2)), 'the changed text cross-fades in place');
    if (phase === 'after') {
      const edgeEnd = await page.locator('[data-edge="worker>log"] > path').evaluate(node => getComputedStyle(node).getPropertyValue('d'));
      assert.notEqual(edgeStart, edgeEnd, 'the shared arrow changes its course');
      assert.ok(drawFrames.some(frame => frame.edges.some((edge: any) => edge.id === 'worker>log' && edge.d !== edgeStart && edge.d !== edgeEnd)), 'the shared arrow glides with its nodes');
      const midEnd = await page.locator('[data-edge="worker>log"] .cfig-edge__mid').evaluate(node => getComputedStyle(node).transform);
      assert.ok(drawFrames.some(frame => frame.edges.some((edge: any) => edge.id === 'worker>log' && edge.mid !== midStart && edge.mid !== midEnd && edge.label === 'appends')), 'its label moves with it');
      for (const id of ['worker>store', 'queue>worker']) assert.ok(drawFrames.some(frame => frame.edges.some((edge: any) => edge.id === id && edge.opacity > 0 && edge.opacity < 1)), `the arrow ${id} fades`);
      assert.ok(drawFrames.at(-1).edges.some((edge: any) => edge.id === 'worker>store' && edge.opacity === 0 && edge.label === 'writes'), 'a leaving arrow keeps its label until it has faded');
    }
    assert.equal(await page.locator('[data-node="worker"] foreignObject').count(), 1, 'old text is removed');
    await page.screenshot({ path: join(out, `${name}-draw-option.png`), fullPage: true });
    if (phase === 'after') {
      for (const label of ['Route via queue', 'Keep direct route', null]) {
        if (label) await choose(page, label); else await page.locator('.cdeck__today').click();
        await page.waitForTimeout(400);
        const fit = await figureFit(page);
        console.error(`fit ${name} ${label ?? 'today'}: ${JSON.stringify(fit)}`);
        assert.deepEqual(fit.outside, [], `no node or arrow lies outside the visible figure (${label ?? 'today'})`);
        assert.equal(fit.scrolls, false, 'the figure does not scroll sideways');
        assert.ok(fit.deadBelow < 40 && fit.deadAbove < 40, `no dead space around the drawing (${fit.deadAbove} above, ${fit.deadBelow} below)`);
      }
      await choose(page, 'Route via queue');
      await page.waitForTimeout(400);
      // A wide level stacks instead of shrinking: every part fully inside, no sideways scroll, labels at full size.
      await open(page, wideCard.id);
      for (const label of [null, 'Four reports']) {
        if (label) await choose(page, label);
        await page.waitForTimeout(400);
        const fit = await figureFit(page);
        console.error(`fit ${name} wide ${label ?? 'today'}: ${JSON.stringify(fit)}`);
        assert.deepEqual(fit.outside, [], `every part of a wide level lies inside the figure (${label ?? 'today'})`);
        assert.equal(fit.scrolls, false, 'a wide level does not scroll sideways');
        assert.ok(fit.scale > 0.999, `labels keep 14 px (scale ${fit.scale})`);
        assert.ok(fit.deadBelow < 40 && fit.deadAbove < 40, 'no dead space around a wide level');
      }
      await page.locator('.cdeck__figure').evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: join(out, `${name}-draw-wide.png`), fullPage: true });
      await open(page, drawCard.id);
      await choose(page, 'Route via queue');
      await page.waitForTimeout(400);
    }
    // Change the OS preference while the card is open, then check both kinds of preview.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.cdeck__today').click();
    await page.mouse.move(0, 0);
    await sample(page);
    await choose(page, 'Route via queue');
    const stillDraw = await samples(page);
    assert.ok(stillDraw.every(frame => frame.animations.length === 0), 'reduced motion runs no drawing animation');
    await open(page, pictureCard.id);
    await page.locator('.cdeck__today').click();
    await page.mouse.move(0, 0);
    await sample(page);
    await choose(page, 'Five tasks');
    const stillHTML = await samples(page);
    assert.ok(stillHTML.every(frame => frame.animations.length === 0 && frame.pictures.length <= 1 && frame.regions.length === 0), 'reduced motion swaps HTML immediately');
    assert.deepEqual(errors, []);
    assert.equal(bench.service.attention.get(pictureCard.id).answer, null);
    assert.equal(bench.service.attention.get(drawCard.id).answer, null);
    const video = page.video();
    await context.close();
    const path = video ? join(out, `${name}.webm`) : null;
    if (video && path) await video.saveAs(path);
    results.push({ name, checks: ['HTML cross-fade', 'draw morph and node fades', 'reduced motion', 'rapid choices', 'inert sandbox', ...(phase === 'after' ? ['changed region outline', 'body stylesheet outline', 'text cross-fade', 'arrow morph and arrow fades', 'figure fits its box', 'wide level stacks'] : [])], video: path && basename(path) });
    console.error(`pass: ${phase} previews (${name}).`);
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify({ phase, synthetic: true, results }, null, 2));
} finally { await browser?.close(); await bench.stop(); }
