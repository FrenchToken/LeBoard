import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { findChromium } from '../scripts/chat-bench/cdp';
import { svgOverflows, svgLine } from '../scripts/card-check/svg';

// #595 B2: an SVG label inside its rect passes; one that sticks out of its rect is reported with the overflow in px.
let executablePath = '';
try { executablePath = findChromium(); } catch { /* No browser here. */ }
const skip = executablePath ? false : 'no Chromium for the bench';

test('SVG text that stays in its rect passes, text that overflows is a FAIL line with px', { skip, timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.setContent(readFileSync(resolve(import.meta.dirname, 'fixtures/card-check/svg-text.page.html'), 'utf8'));
    const found = await svgOverflows(page);
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.match(found[0].text, /^this label is far too long/);
    assert.equal(found[0].inside, 'rect');
    assert.equal(found[0].side, 'right');
    assert.ok(found[0].px > 100, `overflow ${found[0].px}`);
    const line = svgLine(found[0], '1291x1133-one-light-card');
    assert.equal(line.level, 'fail');
    assert.match(line.detail, /overflows the rect by [\d.]+ px on the right/);
  } finally { await browser.close(); }
});
