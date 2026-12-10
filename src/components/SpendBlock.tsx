// #555 slice 3: the Spend block of /usage. Dollars come from T3 Code (`GET /api/usage/spend`); the Board prices nothing.
import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { Provider } from '../../shared/contracts';
import type { SpendCostSource, SpendResolution, SpendView } from '../../shared/usage-spend';
import { api } from '../api';
import { failureText, useI18n, type Format } from '../i18n';
import { useResource, useStoredChoice, type Resource } from '../lib/hooks';
import { formatUsd, hasDollars, providerShares, shouldReread, spendBars, spendHeadline, spendNotices, spendRowFor, type SpendBar } from '../lib/spend';
import { niceMax, useWidth } from './UsageCharts';

const PROVIDER_COLOR: Record<Provider, string> = { claude: 'var(--claude)', codex: 'var(--codex)', gemini: 'var(--gemini)', other: 'var(--ink-3)' };
const RESOLUTIONS = ['day', 'hour'] as const;
/** Hour bars cover today and yesterday: 14 days of hours would be 336 bars. */
export const SPEND_HOUR_DAYS = 2;
const REREAD_MS = 5_000;

/**
 * Reads the spend of one window. When T3 answered from an old scan while a new one runs (`refreshing`), it reads
 * again once after a few seconds: never a loop.
 */
export function useSpend(days: number | null, resolution: SpendResolution): Resource<SpendView> {
  const key = days === null ? null : `spend:${days}:${resolution}`;
  const resource = useResource(key, (_key, signal) => api.usageSpend(days ?? 14, resolution, signal));
  const rereads = useRef<{ key: string | null; count: number }>({ key, count: 0 });
  if (rereads.current.key !== key) rereads.current = { key, count: 0 };
  const { data, reload } = resource;
  useEffect(() => {
    if (!shouldReread(data, rereads.current.count)) return;
    const timer = window.setTimeout(() => { rereads.current.count += 1; reload(); }, REREAD_MS);
    return () => window.clearTimeout(timer);
  }, [data, reload]);
  return resource;
}

/** `short`: the table cell's label (« From rates »); the full name stays in the title. */
export function SpendSource({ source, short = false }: { source: SpendCostSource; short?: boolean }) {
  const { t } = useI18n();
  return <span className={`spend-pill spend-pill--${source}`} title={`${t.spend.source[source]} · ${t.spend.sourceTitle[source]}`}>{(short ? t.spend.sourceShort : t.spend.source)[source]}</span>;
}

/** The one column #555 adds to « Tokens by model », right after Model. Shown only when T3 sent dollars. */
export function SpendCostHeads({ daySelected }: { daySelected: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <th scope="col" className="utable__spend" title={daySelected ? t.spend.costPeriod : t.spend.listPriceNote}>{t.spend.cost}</th>
    </>
  );
}

export function SpendCostCells({ spend, provider, model, daySelected }: { spend: SpendView | null; provider: Provider; model: string | null; daySelected: boolean }) {
  const { t, locale } = useI18n();
  const sp = t.spend;
  // A picked day: the cost covers the whole period, so the cell shows a dash, never a value of another period.
  if (daySelected) return <td className="utable__cost" title={sp.costPeriod}><span className="muted">—</span></td>;
  const cost = spendRowFor(spend, provider, model);
  if (!cost) return <td className="utable__cost" title={sp.noRow}><span className="muted">—</span></td>;
  return (
    <td className="utable__cost">
      <span className="utable__amount">{cost.costKnown ? formatUsd(cost.costUsd, locale) : <span className="muted">{sp.costUnknown}</span>}</span>
      <span className="utable__source"><SpendSource source={cost.costSource} short /></span>
      {cost.unpricedRecords > 0 && cost.costKnown && <span className="utable__sub utable__source">{sp.unpricedCount(cost.unpricedRecords)}</span>}
    </td>
  );
}

/**
 * `daySpend` is the day read of the page's period, shared with the model table. The Hour switch reads its own
 * window. `filtered` is true when the page's provider or model filter is set: spend does not follow it, and says so.
 */
export function SpendBlock({ days, daySpend, filtered }: { days: number; daySpend: Resource<SpendView>; filtered: boolean }) {
  const { t } = useI18n();
  const [resolution, setResolution] = useStoredChoice<SpendResolution>('master-board.usage.spend-resolution', 'day', RESOLUTIONS);
  const hourSpend = useSpend(resolution === 'hour' ? SPEND_HOUR_DAYS : null, 'hour');
  const shown = resolution === 'hour' ? hourSpend : daySpend;
  const view = shown.data;
  const s = t.spend;
  const title = resolution === 'hour' ? s.titleHours : s.title(days);
  const refreshing = Boolean(view?.refreshing) || (shown.loading && view !== null);

  return (
    <section className="figure spend" aria-labelledby="spend-title" aria-busy={shown.loading}>
      <div className="spend__head">
        <h2 id="spend-title" className="figure__title">{title}</h2>
        {hasDollars(view) && refreshing && <span className="tag tag--hint" role="status">{s.calculating}</span>}
        <span className="toolbar__spacer" />
        {hasDollars(daySpend.data) && <div className="segmented" role="radiogroup" aria-label={s.resolution}>
          {RESOLUTIONS.map(value => (
            <button key={value} type="button" role="radio" aria-checked={resolution === value} className="segmented__item" onClick={() => setResolution(value)}>
              {value === 'day' ? s.day : s.hour}
            </button>
          ))}
        </div>}
      </div>
      <SpendBody resource={shown} />
      {filtered && <p className="figure__note">{s.notFiltered}</p>}
      <p className="figure__note spend__list-price">{s.listPriceNote}</p>
    </section>
  );
}

function SpendBody({ resource }: { resource: Resource<SpendView> }) {
  const { t, f, locale } = useI18n();
  const s = t.spend;
  const view = resource.data;
  if (!view) {
    if (resource.error) return <p className="figure__note figure__note--warn" role="alert">{s.failed(failureText(resource.error, t))}</p>;
    return <p className="figure__note" role="status">{s.loading}</p>;
  }
  if (view.state === 'not-connected') {
    const reason = view.engine.state === 'not-connected' ? view.engine.reason : 'failed';
    return (
      <div className="spend__empty" role="status">
        <p><strong>{s.notConnected}</strong> {s.reason[reason]}</p>
        <p className="figure__note">{s.tokensStay}</p>
      </div>
    );
  }
  if (view.state === 'contract-unsupported' || !hasDollars(view)) {
    return (
      <div className="spend__empty" role="status">
        <p><strong>{s.contract(view.contract.version, view.contract.expected)}</strong></p>
        <p className="figure__note">{s.tokensStay}</p>
      </div>
    );
  }
  const notices = spendNotices(view);
  const headline = spendHeadline(view);
  const shares = providerShares(view);
  const money = (value: number) => formatUsd(value, locale);
  const sources = view.costSources;
  return (
    <>
      <p className="figure__value spend__total" title={headline === 'amount' ? f.exact(Math.round(view.totals.costUsd * 100) / 100) : undefined}>
        {headline === 'amount' ? money(view.totals.costUsd) : headline === 'unknown' ? s.costUnknown : s.calculating}
        {' '}<span className="figure__unit">{headline === 'unknown' ? s.allUnpriced : headline === 'amount' ? s.atListPrice : ''}</span>
      </p>
      {notices.filter(notice => notice.kind !== 'unpriced').map(notice => (
        <p key={notice.kind} className={`figure__note ${notice.kind === 'calculating' ? '' : 'figure__note--warn'} spend__notice`} role={notice.kind === 'skipped' ? 'alert' : 'status'}>
          {notice.kind !== 'calculating' && <TriangleAlert size={14} aria-hidden="true" />}
          {notice.kind === 'stale' ? s.stale(f.fullDateTime(notice.readAt))
            : notice.kind === 'calculating' ? s.calculatingText
              : notice.kind === 'skipped' ? s.skipped(notice.count) : null}
        </p>
      ))}
      {!sources && view.totals.unpricedRecords > 0 && (
        <p className="figure__note figure__note--warn spend__notice" role="status"><TriangleAlert size={14} aria-hidden="true" />{s.unpricedNotice(view.totals.unpricedRecords)}</p>
      )}
      {view.totals.records === 0 ? (headline === 'calculating' ? null : <p className="figure__note">{s.none}</p>) : (
        <>
          <div className="spend__share">
            <div className="proportion spend__bar" role="img" aria-label={`${s.share}: ${shares.map(row => `${t.usage.providerLabel[row.provider]} ${money(row.costUsd)}`).join(', ')}`}>
              {shares.map(row => <span key={row.provider} style={{ flexGrow: row.costUsd, background: PROVIDER_COLOR[row.provider] }} />)}
            </div>
            <ul className="chart-legend">
              {shares.map(row => (
                <li key={row.provider}><span className="chart__swatch" style={{ background: PROVIDER_COLOR[row.provider] }} />{t.usage.providerLabel[row.provider]} <b>{money(row.costUsd)}</b></li>
              ))}
            </ul>
          </div>
          <SpendChart view={view} f={f} money={money} />
        </>
      )}
      {sources && (
        <p className="spend__sources">
          <span className="muted">{s.sourceLabel}</span>
          <span><SpendSource source="providerReported" /> <b>{f.share(sources.providerReportedShare)}</b></span>
          <span><SpendSource source="modelPriced" /> <b>{f.share(sources.modelPricedShare)}</b></span>
          <span className={sources.unpricedRecords > 0 ? 'spend__unpriced is-warn' : 'spend__unpriced'}>
            <SpendSource source="unpriced" /> <b>{s.records(sources.unpricedRecords)}</b>
            {sources.unpricedRecords > 0 && <span className="figure__note--warn"> · {s.unpricedWarn(sources.unpricedRecords)}</span>}
          </span>
          <span className="muted">{!view.rates || view.rates.status === 'unavailable' ? s.ratesUnavailable : (
            <>
              {s.ratesLabel}{' '}
              {/^https?:\/\//.test(view.rates.source)
                ? <a href={view.rates.source} target="_blank" rel="noreferrer">{s.ratesTable}</a>
                : view.rates.source}
              {view.rates.fetchedAt ? s.ratesFetched(f.fullDateTime(view.rates.fetchedAt)) : ''}
            </>
          )}</span>
        </p>
      )}
    </>
  );
}

function SpendChart({ view, f, money }: { view: SpendView; f: Format; money: (value: number) => string }) {
  const { t } = useI18n();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const hourly = view.window.resolution === 'hour';
  const bars = spendBars(view, {
    day: f.shortDay, longDay: f.longDay,
    hour: at => f.axisHour.format(new Date(at)), longHour: at => f.axisTip.format(new Date(at)),
  });
  const height = 220;
  const pad = { l: 58, r: 8, t: 12, b: 28 };
  const innerW = Math.max(10, width - pad.l - pad.r);
  const innerH = height - pad.t - pad.b;
  const top = niceMax(Math.max(0, ...bars.map(bar => bar.costUsd)));
  // Quarter lines only when they land on round amounts (1 or 2 × 10ⁿ); halves otherwise.
  const lead = top / 10 ** Math.floor(Math.log10(top));
  const ticks = lead === 1 || lead === 2 ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1];
  const slot = bars.length ? innerW / bars.length : innerW;
  const barW = Math.max(2, Math.min(56, slot * 0.72));
  const y = (value: number) => pad.t + innerH - (Math.min(value, top) / top) * innerH;
  const every = Math.max(1, Math.ceil(bars.length / Math.max(2, Math.floor(innerW / 56))));
  const title = hourly ? t.spend.chartTitleHours : t.spend.chartTitle(view.window.days);
  if (!bars.length || bars.every(bar => bar.costUsd === 0)) return <p className="figure__note">{t.spend.noBars}</p>;
  const order: Provider[] = ['claude', 'codex', 'other'];
  const describe = (bar: SpendBar) => `${bar.longLabel}: ${money(bar.costUsd)}${order.filter(p => bar.byProvider[p] > 0).map(p => `, ${t.usage.providerLabel[p]} ${money(bar.byProvider[p])}`).join('')}`;
  const shown = hover !== null ? bars[hover] : null;
  return (
    <div ref={ref} className="chart spend__chart" style={{ height }} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={title}>
          {ticks.map(fraction => (
            <g key={fraction}>
              <line className="chart__grid" x1={pad.l} x2={pad.l + innerW} y1={y(top * fraction)} y2={y(top * fraction)} />
              <text className="chart__ylabel" x={pad.l - 8} y={y(top * fraction)} dy="0.32em" textAnchor="end">{money(top * fraction)}</text>
            </g>
          ))}
          {bars.map((bar, index) => {
            const x = pad.l + index * slot + (slot - barW) / 2;
            let base = 0;
            return (
              <g key={bar.key} onMouseEnter={() => setHover(index)}>
                <rect x={pad.l + index * slot} y={pad.t} width={slot} height={innerH} fill="transparent" />
                {order.map(provider => {
                  const value = bar.byProvider[provider];
                  if (value <= 0) return null;
                  const y0 = y(base), y1 = y(base + value);
                  base += value;
                  return <rect key={provider} x={x} y={y1} width={barW} height={Math.max(0.5, y0 - y1)} fill={PROVIDER_COLOR[provider]} />;
                })}
                <title>{describe(bar)}</title>
              </g>
            );
          })}
          {bars.map((bar, index) => ((bars.length - 1 - index) % every === 0 ? (
            <text key={bar.key} className="chart__xlabel" x={pad.l + index * slot + slot / 2} y={height - 8} textAnchor="middle">{bar.label}</text>
          ) : null))}
        </svg>
      )}
      {shown && hover !== null && (
        <div className={`chart__tip${hover > bars.length * 0.66 ? ' is-left' : hover < bars.length * 0.34 ? ' is-right' : ''}`}
          style={{ left: pad.l + hover * slot + slot / 2 }} aria-hidden="true">
          <p className="chart__tipdate">{shown.longLabel}</p>
          <ul>
            {order.filter(p => shown.byProvider[p] > 0).map(p => (
              <li key={p}><span className="chart__swatch" style={{ background: PROVIDER_COLOR[p] }} /><span className="chart__tiplabel">{t.usage.providerLabel[p]}</span><b>{money(shown.byProvider[p])}</b></li>
            ))}
            <li><span className="chart__tiplabel">{t.spend.total}</span><b>{money(shown.costUsd)}</b></li>
          </ul>
        </div>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <tbody>{bars.map(bar => <tr key={bar.key}><th scope="row">{bar.longLabel}</th><td>{money(bar.costUsd)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
