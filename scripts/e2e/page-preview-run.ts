import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Page } from 'playwright-core';
import { assertBench, parseArgs } from '../page-preview/lib';

/*
 * #513: shows one page in the Board's real reader frame, as the owner, on the bench. Synthetic home, no network.
 * Run it through `node --import tsx scripts/page-preview.ts`, never by hand: the launcher gives it the guard.
 */
assertBench(process.env);
const started = Date.now();
// The launcher passes its own flags first (--script <path>, --no-write): they are not ours.
const argv = process.argv.slice(2).filter((value, at, all) => value !== '--script' && value !== '--no-write' && all[at - 1] !== '--script');
const args = parseArgs(argv);
const repo = resolve(import.meta.dirname, '../..');
// The launcher is told not to build (it would empty a folder that every run shares): this script builds into its own folder.
const shared = resolve(repo, '.local/chat-bench-dist');
let dist = args.dist ?? shared;
if (args.noBuild && existsSync(join(shared, 'index.html'))) dist = shared;
else {
  if (args.noBuild) console.error('--no-build: no usable client build in .local/chat-bench-dist, building one.');
  dist = args.dist ?? join(repo, '.local', `page-preview-dist-${process.pid}`);
  execFileSync(join(repo, 'node_modules/.bin/vite'), ['build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: repo, stdio: 'inherit', env: process.env });
}
const own = dist !== shared;
const html = args.file ? readFileSync(args.file, 'utf8') : null;
const payload = args.document ? JSON.parse(readFileSync(args.document, 'utf8')) as Record<string, unknown> : null;
mkdirSync(args.out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const { startArtifactContent } = await import('../../server/artifact-content');
const bench = new Bench(); await bench.start(dist);
const worker = bench.chat('page-preview', 'Preview maker', 2);
await bench.listen(dist);
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const maker = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
let id: string;
if (html !== null) {
  id = bench.service.pages.publish({ id: 'page-preview', title: args.title, project: 'master-board', purpose: 'explain', origin: 'work', reason: 'asked', html }, maker).id;
} else {
  // The same JSON an agent sends to board_document publish. The bench keeps the id, project and title it needs.
  const whole = payload && 'schema' in payload ? { document: payload } : payload;
  const sent = { ...whole, action: 'publish', id: 'page-preview', title: args.title, project: 'master-board', topics: undefined, assumes: undefined };
  id = (bench.service.nativeDocuments.handle(sent, maker) as { id: string }).id;
}

interface Measures {
  frameWidth: number; frameHeight: number;
  wide: { selector: string; width: number }[];
  small: { count: number; first: string[] };
  images: { src: string; reason: string }[];
  math: { katex: number; mathml: number; zero: number };
  foreignObject: { count: number; zero: number };
}

/** Runs inside the framed page. Plain function: it is sent to the browser as text. */
function measure(): Measures {
  const doc = document, root = doc.documentElement, width = root.clientWidth;
  const path = (node: Element) => {
    const parts: string[] = [];
    for (let at: Element | null = node; at && at !== doc.body && parts.length < 4; at = at.parentElement) {
      const tag = at.tagName.toLowerCase();
      parts.unshift(at.id ? `${tag}#${at.id}` : `${tag}${typeof at.className === 'string' && at.className.trim() ? '.' + at.className.trim().split(/\s+/)[0] : ''}`);
      if (at.id) break;
    }
    return parts.join(' > ');
  };
  const clipped = (node: Element) => {
    for (let at = node.parentElement; at && at !== root; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) return true;
    }
    return false;
  };
  const wide: { selector: string; width: number }[] = [];
  const wideNodes = new Set<Element>();
  const small: string[] = [];
  let smallCount = 0;
  for (const node of Array.from(doc.body.querySelectorAll('*'))) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const box = node.getBoundingClientRect();
    if (box.width > 0 && box.right > width + 1 && !clipped(node) && !(node instanceof SVGElement && !(node instanceof SVGSVGElement)) && ![...wideNodes].some(top => top.contains(node))) { wideNodes.add(node); wide.push({ selector: path(node), width: Math.round(box.width) }); }
  }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.nodeValue?.trim()) continue;
    const parent = text.parentElement;
    if (!parent || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(parent.tagName)) continue;
    const style = getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const box = parent.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    if (parseFloat(style.fontSize) < 14) { smallCount += 1; if (small.length < 5) small.push(`${path(parent)} (${parseFloat(style.fontSize)} px)`); }
  }
  const images = Array.from(doc.images).filter(image => image.complete && image.naturalWidth === 0).map(image => ({ src: image.currentSrc || image.src, reason: 'did not load' }));
  const size = (node: Element) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
  const katex = Array.from(doc.querySelectorAll('.katex')), mathml = Array.from(doc.querySelectorAll('math')), foreign = Array.from(doc.querySelectorAll('foreignObject'));
  return {
    frameWidth: width, frameHeight: root.scrollHeight, wide: wide.slice(0, 20), small: { count: smallCount, first: small }, images,
    math: { katex: katex.length, mathml: mathml.length, zero: [...katex, ...mathml].filter(node => !size(node)).length },
    foreignObject: { count: foreign.length, zero: foreign.filter(node => !size(node)).length },
  };
}

const framed = (page: Page): Frame => page.frames().find(frame => frame !== page.mainFrame() && /pages-frame|artifact/.test(frame.name() + frame.url()) || frame !== page.mainFrame())!;
const consoleErrors = new Set<string>(), failed = new Set<string>();
let browser: Browser | undefined;
const shots: string[] = [];
const byWidth: Record<string, Measures> = {};
let timedOut = false;
/** A step that is not done after `ms`: the capture goes on with what is there. */
const within = async <T>(work: Promise<T>, ms = 30_000): Promise<T | null> => { let timer: ReturnType<typeof setTimeout>; const late = new Promise<null>(done => { timer = setTimeout(() => { timedOut = true; done(null); }, ms); }); work.catch(() => undefined); try { return await Promise.race([work, late]); } finally { clearTimeout(timer!); } };
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  // #589: the Board theme is set by the owner, the Mac's own theme is not: both crossed settings are captured too.
  for (const theme of args.themes) for (const mac of args.matchOnly ? [theme] : [theme, theme === 'dark' ? 'light' : 'dark'] as const) for (const width of args.widths) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const tag = mac === theme ? theme : `${theme}-mac-${mac}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: mac });
    // No network: only the bench itself (127.0.0.1) answers. Anything else the page asks for fails and is reported.
    await context.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol.startsWith('http'), route => route.abort());
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, theme);
    const page = await context.newPage();
    const own = (url: string) => !url.startsWith(bench.base);
    page.on('console', message => { if (message.type() === 'error' && own(message.location().url)) consoleErrors.add(`${message.text()} (${message.location().url})`.slice(0, 300)); });
    page.on('pageerror', error => consoleErrors.add(error.message.slice(0, 300)));
    page.on('requestfailed', request => { if (own(request.frame()?.url() ?? '')) failed.add(`${request.url().slice(0, 200)}: ${request.failure()?.errorText ?? 'failed'}`); });
    page.on('response', response => { if (response.status() >= 400 && own(response.frame()?.url() ?? '')) failed.add(`${response.url().slice(0, 200)}: HTTP ${response.status()}`); });
    const settled = await within((async () => {
      await page.goto(`${bench.base}/artifacts/${id}`);
      await page.locator('iframe.pages-frame, .ndoc-view').first().waitFor({ timeout: 25000 });
      const inner = args.document ? page.mainFrame() : framed(page);
      await inner.waitForLoadState('load');
      await inner.evaluate(() => document.fonts.ready.then(() => true));
      await page.waitForTimeout(800);
      return inner;
    })());
    const frame = settled ?? (args.document ? page.mainFrame() : framed(page) ?? page.mainFrame());
    // The crossed runs capture only: the layout findings come from the matching runs, so report.json does not repeat them.
    const found = mac !== theme ? null : await within(frame.evaluate(`var __name = f => f; (${measure.toString()})()`) as Promise<Measures>, 10_000);
    if (found) byWidth[`${width}-${tag}`] = found;
    // The reader scrolls inside itself: grow the window to the whole content so that the capture holds it all.
    const extra = await page.evaluate(() => Math.max(0, ...Array.from(document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')).map(node => node.scrollHeight - node.clientHeight)));
    if (extra > 0) { await page.setViewportSize({ width, height: Math.min(900 + extra, 12000) }); await page.waitForTimeout(600); }
    const file = join(args.out, `${width}-${tag}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
    await context.close();
  }
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: resolve(import.meta.dirname, '../..'), encoding: 'utf8' }).trim();
  const first = Object.values(byWidth)[0];
  const report = {
    commit, source: args.file ?? args.document, captures: shots.map(file => file.slice(args.out.length + 1)),
    consoleErrors: [...consoleErrors], failedRequests: [...failed],
    widerThanFrame: Object.fromEntries(Object.entries(byWidth).filter(([, value]) => value.wide.length).map(([key, value]) => [key, { frameWidth: value.frameWidth, elements: value.wide }])),
    textUnder14px: Object.fromEntries(Object.entries(byWidth).map(([key, value]) => [key, value.small]).filter(([, value]) => (value as Measures['small']).count)),
    imagesFailed: [...new Map(Object.values(byWidth).flatMap(value => value.images).map(image => [image.src, image])).values()],
    math: first?.math ?? null, foreignObject: first?.foreignObject ?? null,
    timedOut,
    durationMs: Date.now() - started,
  };
  writeFileSync(join(args.out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Captured ${shots.length} files into ${args.out}`);
} finally { await browser?.close(); await content.close?.(); await bench.stop(); if (own) rmSync(dist, { recursive: true, force: true }); }
