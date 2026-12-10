import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SpendView } from '../shared/usage-spend';
import { I18nProvider } from '../src/i18n';
import { formatUsd, providerShares, shouldReread, spendBars, spendHeadline, spendNotices, spendRowFor } from '../src/lib/spend';
import { SpendBlock, SpendCostCells, SpendCostHeads } from '../src/components/SpendBlock';
import type { Resource } from '../src/lib/hooks';
import { notConnectedSpend, okSpend } from './spend-fixture';

/* #555 slice 3: the Spend block states and the Cost columns. Synthetic answers only; nothing reaches T3. */
const until = '2026-11-20';
const resource = (data: SpendView | null, extra: Partial<Resource<SpendView>> = {}): Resource<SpendView> =>
  ({ data, error: null, loading: false, loadedAt: data ? 1 : null, reload: () => {}, refresh: () => {}, ...extra });
const render = (view: SpendView | null, extra: Partial<Resource<SpendView>> = {}, filtered = false) =>
  renderToStaticMarkup(createElement(I18nProvider, null, createElement(SpendBlock, { days: 14, daySpend: resource(view, extra), filtered })));
const labels = { day: (d: string) => d.slice(5), longDay: (d: string) => d, hour: (a: string) => a.slice(11, 13), longHour: (a: string) => a };

test('dollars: no cents from $10, cents below, never a bare $0 for a tiny amount', () => {
  assert.equal(formatUsd(3961.4, 'en'), '$3,961');
  assert.equal(formatUsd(7.344, 'en'), '$7.34');
  assert.equal(formatUsd(0, 'en'), '$0');
  assert.equal(formatUsd(0.001, 'en'), '< $0.01');
  assert.match(formatUsd(3961.4, 'fr'), /^3\s961\s\$$/u);
});

test('ok: total at list price, share by tool, one bar per day of the window, price sources and the list-price line', () => {
  const view = okSpend(until);
  const html = render(view);
  assert.match(html, /Spend · last 14 days/);
  assert.match(html, /at list price/);
  assert.match(html, /Claude Code/);
  assert.match(html, /Codex/);
  assert.match(html, /Provider-reported/);
  assert.match(html, /Priced from rates/);
  assert.match(html, /Unpriced/);
  assert.match(html, /4 records<\/b><span class="figure__note--warn"> · not in this total/);
  assert.match(html, /Rates: <a href="https:\/\/raw\.githubusercontent\.com\/BerriAI\/litellm\/main\/model_prices_and_context_window\.json" target="_blank" rel="noreferrer">LiteLLM price table<\/a>, fetched/);
  assert.doesNotMatch(html.replace(/href="[^"]*"/g, ''), /raw\.githubusercontent/, 'the raw URL is never shown as text');
  assert.match(html, /not a subscription bill/);
  assert.doesNotMatch(html, /Calculating/);
  const bars = spendBars(view, labels);
  assert.equal(bars.length, 14);
  assert.equal(bars[0].key, '2026-11-07');
  assert.equal(bars.at(-1)!.key, until);
  const shares = providerShares(view);
  assert.deepEqual(shares.map(row => row.provider), ['claude', 'codex']);
  assert.ok(Math.abs(shares[0].share + shares[1].share - 1) < 1e-9);
});

test('a day without usage is a $0 bar, not a missing day', () => {
  const view = okSpend(until);
  const gap = { ...view, series: view.series.filter(point => point.day !== '2026-11-10') };
  const bars = spendBars(gap, labels);
  assert.equal(bars.length, 14);
  assert.equal(bars.find(bar => bar.key === '2026-11-10')!.costUsd, 0);
});

test('hour bars fill the hours between the first and the last at $0', () => {
  const base = okSpend(until);
  const point = (hourStart: string, costUsd: number) => ({ day: until, hourStart, costUsd, tokens: 1, byProvider: { claude: { costUsd, tokens: 1 }, codex: { costUsd: 0, tokens: 0 }, gemini: { costUsd: 0, tokens: 0 }, other: { costUsd: 0, tokens: 0 } } });
  const view: SpendView = { ...base, window: { ...base.window, resolution: 'hour', days: 2 }, series: [point('2026-11-20T08:00:00.000Z', 4), point('2026-11-20T11:00:00.000Z', 2)] };
  const bars = spendBars(view, labels);
  assert.deepEqual(bars.map(bar => bar.costUsd), [4, 0, 0, 2]);
});

test('not-connected: no dollar value, one plain line and the reason; the token view stays', () => {
  const html = render(notConnectedSpend(until));
  assert.match(html, /Dollars appear once the Board is connected to T3 Code\./);
  assert.match(html, /No T3 Code token is stored yet\./);
  assert.match(html, /token counts below come from the Board/);
  assert.doesNotMatch(html, /\$/);
  const unreachable = notConnectedSpend(until);
  unreachable.engine = { state: 'not-connected', reason: 'unreachable', message: 'closed' };
  assert.match(render(unreachable), /T3 Code is not running\./);
});

test('contract-unsupported: says which contract T3 sent and shows no dollar', () => {
  const view: SpendView = { ...notConnectedSpend(until), state: 'contract-unsupported', engine: { state: 'connected' }, contract: { version: 3, expected: 6, status: 'too-old' } };
  const html = render(view);
  assert.match(html, /T3 Code sent usage contract 3\. This Board reads versions 4 to 6\./);
  assert.doesNotMatch(html, /\$/);
});

test('stale: the numbers stay, with the time they were read', () => {
  const view = okSpend(until, 14, { state: 'stale', engine: { state: 'not-connected', reason: 'unreachable', message: 'closed' } });
  const html = render(view);
  assert.match(html, /T3 Code did not answer now\. These numbers were read at/);
  assert.match(html, /at list price/);
  assert.equal(spendNotices(view)[0].kind, 'stale');
});

test('skipped buckets: a warning, never a silent total', () => {
  const view = okSpend(until, 14, { skippedBuckets: 3 });
  const html = render(view);
  assert.match(html, /3 usage rows from T3 Code could not be read and are not in this total\. The real spend is higher\./);
  assert.match(html, /role="alert"/);
  assert.deepEqual(spendNotices(okSpend(until)).map(notice => notice.kind), ['unpriced']);
});

test('provisional or refreshing: « Calculating » and one re-read only', () => {
  const view = okSpend(until, 14, { refreshing: true });
  const html = render(view);
  assert.match(html, /Calculating/);
  assert.match(html, /T3 Code is still scanning the logs/);
  assert.equal(shouldReread(view, 0), true);
  assert.equal(shouldReread(view, 1), false, 'one re-read, never a loop');
  assert.equal(shouldReread(okSpend(until), 0), false);
  assert.match(render(okSpend(until), { loading: true }), /Calculating/, 'a re-read in flight is also marked');
});

test('loading and failed reads say so in words', () => {
  assert.match(render(null, { loading: true }), /Reading spend from T3 Code…/);
  assert.match(render(null, { error: { kind: 'network', message: 'offline' } as never }), /Spend could not be read/);
});

test('filters set on the page: the block says spend covers every model', () => {
  assert.match(render(okSpend(until), {}, true), /filters do not apply here/);
});

test('model rows match T3 rows by provider and exact name only; an unpriced model has no dollar value', () => {
  const view = okSpend(until);
  assert.equal(spendRowFor(view, 'claude', 'claude-demo')?.costSource, 'modelPriced');
  assert.equal(spendRowFor(view, 'codex', 'claude-demo'), null, 'never across providers');
  assert.equal(spendRowFor(view, 'claude', 'claude-dem'), null, 'never a near name');
  assert.equal(spendRowFor(view, 'claude', null), null);
  const unknown = spendRowFor(view, 'codex', 'gpt-demo-new')!;
  assert.equal(unknown.costKnown, false);
  assert.equal(spendRowFor(notConnectedSpend(until), 'claude', 'claude-demo'), null);
});

test('one Cost cell: the amount with its price-source pill inside, Unknown for an unpriced model, a dash for a missing row or a picked day', () => {
  const view = okSpend(until);
  const row = (provider: 'claude' | 'codex', model: string | null, daySelected = false) => renderToStaticMarkup(createElement(I18nProvider, null,
    createElement('table', null, createElement('tbody', null, createElement('tr', null,
      createElement(SpendCostHeads, { daySelected }), createElement(SpendCostCells, { spend: view, provider, model, daySelected }))))));
  const priced = row('claude', 'claude-demo');
  assert.match(priced, />Cost</);
  assert.doesNotMatch(priced, /Price source/, 'no separate Price source column');
  assert.equal((priced.match(/<th/g) ?? []).length, 1, 'one new column');
  assert.equal((priced.match(/<td/g) ?? []).length, 1, 'one cell, so columns never shift');
  assert.match(priced, /<td class="utable__cost"><span class="utable__amount">\$\d[^<]*<\/span><span class="utable__source"><span class="spend-pill spend-pill--modelPriced" title="Priced from rates/);
  const unknown = row('codex', 'gpt-demo-new');
  assert.match(unknown, /Unknown/);
  assert.match(unknown, /Unpriced/);
  assert.doesNotMatch(unknown.replace(/<th[^]*?<\/th>/g, ''), /\$/, 'never $0 for an unpriced model');
  const missing = row('codex', 'not-in-t3');
  assert.match(missing, /T3 Code has no row for this model name/);
  assert.equal((missing.match(/<td/g) ?? []).length, 1);
  const picked = row('claude', 'claude-demo', true);
  assert.match(picked, /<td class="utable__cost" title="Cost covers the whole period, not the selected day\."><span class="muted">—<\/span><\/td>/);
  assert.doesNotMatch(picked.replace(/<th[^]*?<\/th>/g, ''), /\$|Priced from rates/, 'a picked day never shows a period value');
});

test('headline: never a false $0', () => {
  const base = okSpend(until);
  const allUnpriced: SpendView = { ...base, totals: { ...base.totals!, costUsd: 0, records: 9, unpricedRecords: 9 } };
  assert.equal(spendHeadline(allUnpriced), 'unknown');
  const unknown = render(allUnpriced);
  assert.match(unknown, /<p class="figure__value spend__total">Unknown <span class="figure__unit">no record has a price yet<\/span>/);
  assert.doesNotMatch(unknown, /\$0/);
  const provisional: SpendView = { ...base, refreshing: true, series: [], models: [], providers: [],
    totals: { ...base.totals!, costUsd: 0, records: 0, unpricedRecords: 0 } };
  assert.equal(spendHeadline(provisional), 'calculating');
  const calculating = render(provisional);
  assert.match(calculating, /<p class="figure__value spend__total">Calculating /);
  assert.doesNotMatch(calculating, /\$0|No usage in T3 Code/);
  assert.match(render(provisional, {}, false).replace(/<[^>]+>/g, ' '), /T3 Code is still scanning the logs/);
  assert.equal(spendHeadline(base), 'amount');
});

test('the unpriced notice stays when the price-source counts are missing', () => {
  const view = okSpend(until, 14, { costSources: null });
  const html = render(view);
  assert.match(html, /4 records had no price and are not in this total\./);
  assert.match(html, /at list price/);
});
