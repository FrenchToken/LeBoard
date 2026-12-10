import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyBoardCanvasTheme,
  boardThemeStyle,
  boardCanvasThemeHead,
  DEFAULT_CANVAS_TOKENS,
  injectAfterHead,
  rewritePrefersColorScheme,
  type BoardTheme,
} from '../shared/board-canvas';
import { startArtifactContent, withBoardTheme, withPageLinks } from '../server/artifact-content';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';

/*
 * Chantier 1 / Lot 2: every framed page, figure and artifact served by the content server uses the same cross-theme
 * engine as <BoardCanvas> (shared/board-canvas.ts). The fixture is synthetic: a gardening chart.
 */

const THEMES: BoardTheme[] = ['light', 'dark'];
const other = (theme: BoardTheme): BoardTheme => (theme === 'dark' ? 'light' : 'dark');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Garden</title>
<style>
@media (prefers-color-scheme: dark){#probe{--scheme:dark}}
@media (prefers-color-scheme: light){#probe{--scheme:light}}
#ink{color:var(--ink)}
#own{color:var(--own-bg)}
</style>
<style>:root{--own-bg:#123456}#mine{--bg:#654321;background:var(--bg)}</style>
</head><body>
<div id="probe">probe</div><p id="ink">tomatoes</p><div id="mine">own token</div>
<script>
var mq=window.matchMedia('(prefers-color-scheme: dark)');
document.body.dataset.jsScheme=mq.matches?'dark':'light';
document.body.dataset.jsLight=String(window.matchMedia('(prefers-color-scheme: light)').matches);
</script>
</body></html>`;

// ---------------------------------------------------------------- unit

test('withBoardTheme delegates to the shared engine, in both Board themes', () => {
  for (const theme of THEMES) {
    const themed = withBoardTheme(PAGE, theme);
    assert.deepEqual(themed, applyBoardCanvasTheme(PAGE, theme), `${theme}: same output as the shared engine`);
    assert.ok(!/prefers-color-scheme/i.test(themed.html), `${theme}: no OS query left in the CSS`);
    assert.ok(themed.html.includes(`@media (min-width: 0px){#probe{--scheme:${theme}}}`), `${theme}: Board query always matches`);
    assert.ok(themed.html.includes(`@media (max-width: -1px){#probe{--scheme:${other(theme)}}}`), `${theme}: other query never matches`);
    assert.equal(themed.head, boardCanvasThemeHead(theme));
    // data-theme, in the exact form pages.test.ts reads.
    assert.match(themed.head, new RegExp(`dataset\\.theme='${theme}'`));
    // matchMedia shim, rewriting both queries the same way as the CSS.
    assert.match(themed.head, /window\.matchMedia=function/);
    assert.ok(themed.head.includes(`prefers-color-scheme\\s*:\\s*${theme}/gi,'min-width: 0px'`), `${theme}: shim maps the Board theme to always`);
    assert.ok(themed.head.includes(`prefers-color-scheme\\s*:\\s*${other(theme)}/gi,'max-width: -1px'`), `${theme}: shim maps the other theme to never`);
    // color-scheme stays strong (#589); tokens sit at zero specificity.
    assert.ok(themed.head.includes(`:root{color-scheme:${theme}}`));
    const tokens = DEFAULT_CANVAS_TOKENS[theme];
    const where = /:where\(:root\)\{([^}]*)\}/.exec(themed.head);
    assert.ok(where, `${theme}: tokens in :where(:root)`);
    for (const [name, value] of [['--bg', tokens.bg], ['--surface', tokens.surface], ['--ink', tokens.text], ['--ink-2', tokens.text2],
      ['--muted', tokens.text3], ['--line', tokens.line], ['--accent', tokens.accent], ['--good', tokens.live], ['--warn', tokens.caution],
      ['--danger', tokens.danger], ['--font-sans', tokens.font], ['--font-mono', tokens.mono]] as const) {
      assert.ok(where![1].includes(`${name}:${value}`), `${theme}: ${name}`);
    }
    assert.ok(!/allow-same-origin/.test(themed.head + themed.html));
  }
  assert.equal(rewritePrefersColorScheme('@media (Prefers-Color-Scheme :DARK){}', 'dark'), '@media (min-width: 0px){}');
});

test('withPageLinks puts the shared theme head after <head>, never before the doctype', () => {
  for (const theme of THEMES) {
    const html = withPageLinks(PAGE, theme);
    assert.ok(html.startsWith('<!doctype html><html><head><script>'), `${theme}: doctype first`);
    const at = html.indexOf(boardCanvasThemeHead(theme));
    assert.ok(at > 0 && at < html.indexOf('<meta charset'), `${theme}: theme head before the page's own head`);
    assert.ok(at < html.indexOf('var mq='), `${theme}: shim before the page's scripts`);
    assert.ok(!/prefers-color-scheme:\s*(dark|light)\)\{/.test(html.slice(html.indexOf('<title>'))), `${theme}: page CSS rewritten`);
    assert.ok(!/allow-same-origin/.test(html));
  }
  assert.equal(withPageLinks(PAGE), withPageLinks(PAGE, null), 'no theme: no theme head');
  assert.ok(!withPageLinks(PAGE).includes('data-board-theme'));
  assert.equal(injectAfterHead('<p>no head</p>', '<i></i>'), '<i></i><p>no head</p>');
  assert.equal(injectAfterHead('<!doctype html><p>x</p>', '<i></i>'), '<!doctype html><i></i><p>x</p>');
});

test('the content server themes an HTML artifact through the shared engine, sandboxed without allow-same-origin', async () => {
  const f = fixture();
  let server: Awaited<ReturnType<typeof startArtifactContent>> | undefined;
  try {
    server = await startArtifactContent(f.store);
    const url = f.store.detail('garden').contentUrl!;
    const plain = await fetch(url);
    assert.doesNotMatch(plain.headers.get('Content-Security-Policy')!, /allow-same-origin/);
    assert.equal(await plain.text(), PAGE, 'no theme asked: the bytes as stored');
    for (const theme of THEMES) {
      const response = await fetch(`${url}?theme=${theme}`);
      const policy = response.headers.get('Content-Security-Policy')!;
      assert.match(policy, /sandbox allow-scripts/);
      assert.doesNotMatch(policy, /allow-same-origin/);
      const themed = withBoardTheme(PAGE, theme);
      assert.equal(await response.text(), injectAfterHead(themed.html, themed.head));
    }
  } finally { await server?.close(); f.close(); }
});

// ---------------------------------------------------------------- Chromium

test('Chromium: an artifact keeps the Board theme in both cross-theme pairs, in CSS and in matchMedia', async t => {
  let browser: Awaited<ReturnType<typeof launchChromium>>;
  try { browser = await launchChromium(); }
  catch (error) { t.skip(`Chromium is not available: ${(error as Error).message.split('\n')[0]}`); return; }
  const f = fixture();
  let server: Awaited<ReturnType<typeof startArtifactContent>> | undefined;
  const shots = process.env.LOT2_SCREENSHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  try {
    server = await startArtifactContent(f.store);
    const url = f.store.detail('garden').contentUrl!;
    const pairs: { os: 'light' | 'dark'; board: BoardTheme }[] = [{ os: 'dark', board: 'light' }, { os: 'light', board: 'dark' }];
    for (const pair of pairs) {
      await t.test(`OS ${pair.os} + Board ${pair.board}`, async () => {
        const context = await browser.newContext({ viewport: { width: 640, height: 480 }, colorScheme: pair.os });
        try {
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.emulateMedia({ colorScheme: pair.os });
          await page.goto(`${url}?theme=${pair.board}`);
          const read = await page.evaluate(() => {
            const probe = document.getElementById('probe')!;
            const css = getComputedStyle(document.documentElement);
            return {
              origin: self.origin,
              dataTheme: document.documentElement.dataset.theme,
              colorScheme: css.colorScheme,
              scheme: getComputedStyle(probe).getPropertyValue('--scheme').trim(),
              jsScheme: document.body.dataset.jsScheme,
              jsLight: document.body.dataset.jsLight,
              darkNow: matchMedia('(prefers-color-scheme: dark)').matches,
              ink: getComputedStyle(document.getElementById('ink')!).color,
              bg: css.getPropertyValue('--bg').trim(),
              ownRoot: css.getPropertyValue('--own-bg').trim(),
              mine: getComputedStyle(document.getElementById('mine')!).backgroundColor,
            };
          });
          const tokens = DEFAULT_CANVAS_TOKENS[pair.board];
          assert.equal(read.origin, 'null', 'opaque origin: sandbox without allow-same-origin');
          assert.equal(read.dataTheme, pair.board);
          assert.equal(read.colorScheme, pair.board);
          assert.equal(read.scheme, pair.board, 'CSS media query follows the Board');
          assert.equal(read.jsScheme, pair.board, 'the page script sees the Board theme through matchMedia');
          assert.equal(read.jsLight, String(pair.board === 'light'));
          assert.equal(read.darkNow, pair.board === 'dark', "matchMedia('(prefers-color-scheme: dark)').matches is the Board's");
          assert.equal(read.ink, rgb(tokens.text), 'a page that only uses --ink gets the Board ink');
          assert.equal(read.bg, tokens.bg);
          assert.equal(read.ownRoot, '#123456', "the page's own token is kept");
          assert.equal(read.mine, 'rgb(101, 67, 33)', "the page's own --bg wins over the Board's");
          assert.deepEqual(errors, []);
          if (shots) await page.screenshot({ path: join(shots, `lot2-os-${pair.os}-board-${pair.board}.png`) });
        } finally { await context.close(); }
      });
    }
  } finally { await browser.close(); await server?.close(); f.close(); }
});

// ---------------------------------------------------------------- helpers

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'board-canvas-unified-'));
  const bundle = join(dir, 'bundle');
  mkdirSync(bundle);
  writeFileSync(join(bundle, 'index.html'), PAGE);
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: dir, dataDir: dir, port: 47831, demo: true, config: { sessionRoots: [] } });
  store.register({ schema: 'master-board.artifact/1', id: 'garden', title: 'Garden', kind: 'demo', summary: '', entry: 'index.html', creator: null, links: [], conceptIds: [], questions: [] }, bundle);
  return { store, close() { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** Headless shells already in the Playwright cache, newest first: the pinned build may not be the one installed. */
function cachedHeadlessShells(): string[] {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(cache)) return [];
  return readdirSync(cache)
    .filter(name => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .flatMap(name => ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64']
      .map(sub => join(cache, name, sub, 'chrome-headless-shell')))
    .filter(path => existsSync(path));
}

async function launchChromium() {
  const { chromium } = await import('playwright-core');
  const tries = [process.env.CHAT_BENCH_CHROMIUM, undefined, ...cachedHeadlessShells()];
  let last: unknown;
  for (const executablePath of tries) {
    try { return await chromium.launch({ executablePath, args: ['--no-first-run', '--no-default-browser-check'] }); }
    catch (error) { last = error; }
  }
  throw last;
}

test('a framed page sits on the Board paper even when its own CSS paints white', () => {
  const style = boardThemeStyle('light');
  assert.match(style, /html,body\{background:#f5f4f0!important\}/);
  assert.match(style, /--paper:#f5f4f0!important/);
  assert.match(boardThemeStyle('dark'), /background:#1c1b19!important/);
});
