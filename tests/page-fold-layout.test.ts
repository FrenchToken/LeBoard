import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { PAGE_NOTES } from '../server/page-notes-script';

const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

test('#727 [data-mb-fold] CSS keeps zero-specificity child rules so legacy pages and figure@4 pages both align', () => {
  assert.doesNotMatch(PAGE_NOTES, /\[data-mb-fold\]\{[^}]*margin:0!important/, 'must not wipe margin-inline with margin:0!important');
  assert.match(PAGE_NOTES, /\[data-mb-fold\]\{[^}]*margin-block:0!important/, 'zeroes vertical margins only');
  assert.match(PAGE_NOTES, /\[data-mb-fold\]:has\(>section\)[^}]*max-width:none/, 'allows wrapped sections with wide figures to expand');
  assert.match(PAGE_NOTES, /:where\(\[data-mb-fold\]>summary,\[data-mb-fold\]>section\)\{max-width:var\(--measure\);margin-inline:auto\}/, 'keeps child alignment rules inside :where() so legacy page rules win');

  const readingCss = readFileSync(new URL('../shared/kits/figure@4/reading.css', import.meta.url), 'utf8');
  assert.match(readingCss, /body > \[data-mb-fold\]:has\(> section\)/);
  assert.match(readingCss, /body > \[data-mb-fold\] > summary/);
});

test('#727 real browser geometry: legacy folded section stays 600px centered AND figure@4/inline folded sections align prose + .wide', async t => {
  const executablePath = CHROME_PATHS.find(p => existsSync(p));
  if (!executablePath) {
    t.skip('local Chrome binary not found');
    return;
  }

  const styleMatch = /<style>([\s\S]*?)<\/style>\s*$/.exec(PAGE_NOTES);
  assert.ok(styleMatch, 'PAGE_NOTES includes injected <style>');
  const injectedStyle = styleMatch[1];
  const readingCss = readFileSync(new URL('../shared/kits/figure@4/reading.css', import.meta.url), 'utf8');

  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });

    // 1. Legacy page (no --measure, author sets section { max-width: 600px; margin: 0 auto })
    await page.setContent(`<!doctype html><html><head>
      <style>${injectedStyle}</style>
      <style>body{margin:0;padding:0} section{max-width:600px;margin:0 auto}</style>
    </head><body>
      <section id="plain"><p>Plain legacy section</p></section>
      <details data-mb-fold open><summary>New</summary><section id="folded"><p>Folded legacy section</p></section></details>
    </body></html>`);
    const legacy = await page.evaluate(() => ({
      plain: document.getElementById('plain')!.getBoundingClientRect(),
      folded: document.getElementById('folded')!.getBoundingClientRect(),
    }));
    assert.equal(Math.round(legacy.plain.width), 600);
    assert.equal(Math.round(legacy.plain.x), 300);
    assert.equal(Math.round(legacy.folded.width), 600, 'folded legacy section keeps its 600px author width');
    assert.equal(Math.round(legacy.folded.x), 300, 'folded legacy section stays centered at x=300');

    // 2. Inline figure@4-style page (like v0-audit-traces-holo4.html with :where(body > *) and --measure: 680px)
    await page.setContent(`<!doctype html><html><head>
      <style>${injectedStyle}</style>
      <style>
        :root { --measure: 680px; }
        :where(body) { margin: 0; padding: 24px; }
        :where(body > *) { max-width: var(--measure); margin-inline: auto; }
        :where(body > section:has(.wide), body > header:has(.wide)) { max-width: none; }
        :where(body > section:has(.wide) > :not(.wide):not(:has(.wide)), body > header:has(.wide) > :not(.wide):not(:has(.wide))) { max-width: var(--measure); margin-inline: auto; }
        :where(.wide) { max-width: min(1080px, 100%); margin-inline: auto; }
      </style>
    </head><body>
      <header><h1 id="h1">Title</h1><div class="wide" id="kpi">KPI</div></header>
      <details data-mb-fold open data-mb-state="new">
        <summary id="sum">New since you read it on 5 Dec</summary>
        <section id="sec"><h2 id="h2">1. Corpus</h2><p id="p1">Prose</p><figure class="wide" id="fig">Chart</figure></section>
      </details>
    </body></html>`);
    const holo = await page.evaluate(() => ({
      h1: document.getElementById('h1')!.getBoundingClientRect(),
      kpi: document.getElementById('kpi')!.getBoundingClientRect(),
      sum: document.getElementById('sum')!.getBoundingClientRect(),
      h2: document.getElementById('h2')!.getBoundingClientRect(),
      fig: document.getElementById('fig')!.getBoundingClientRect(),
    }));
    assert.equal(Math.round(holo.h1.width), 680);
    assert.equal(Math.round(holo.sum.x), Math.round(holo.h1.x), 'New-since summary aligns with centered header');
    assert.equal(Math.round(holo.h2.x), Math.round(holo.h1.x), 'Folded section heading aligns with centered header');
    assert.equal(Math.round(holo.h2.width), 680);
    assert.equal(Math.round(holo.fig.width), 1080, 'Wide figure inside folded section keeps full 1080px width');
    assert.equal(Math.round(holo.fig.x), Math.round(holo.kpi.x), 'Wide figure aligns with header KPI strip');

    // 3. Linked reading.css page
    await page.setContent(`<!doctype html><html><head>
      <style>${injectedStyle}</style>
      <style>:root { --measure: 680px; } ${readingCss}</style>
    </head><body>
      <header><h1 id="h1">Title</h1></header>
      <details data-mb-fold open data-mb-state="new">
        <summary id="sum">New</summary>
        <section id="sec"><h2 id="h2">1. Corpus</h2><figure class="wide" id="fig">Chart</figure></section>
      </details>
    </body></html>`);
    const kit = await page.evaluate(() => ({
      h1: document.getElementById('h1')!.getBoundingClientRect(),
      h2: document.getElementById('h2')!.getBoundingClientRect(),
      fig: document.getElementById('fig')!.getBoundingClientRect(),
    }));
    assert.equal(Math.round(kit.h2.x), Math.round(kit.h1.x));
    assert.equal(Math.round(kit.h2.width), 680);
    assert.equal(Math.round(kit.fig.width), 1080);
  } finally {
    await browser.close();
  }
});
