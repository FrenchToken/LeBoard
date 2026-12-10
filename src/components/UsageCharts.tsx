import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Point } from '../lib/usage';
import { useI18n } from '../i18n';

/* Native SVG charts sized to their container in real pixels, so text stays legible at 390 px. */

export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(entries => setWidth(Math.round(entries[0]?.contentRect.width ?? 0)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Upper bound rounded to 1, 2, 2.5 or 5 × 10ⁿ. */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exponent = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exponent;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * exponent;
}

/**
 * `sample(point)` words the sample behind a drawn value ("n = 54 turns");
 * `notes[i]` explains a day without point when there is something to say
 * ("n 3, too few"). Both appear in the tooltip only.
 */
export interface LineSeries {
  key: string; label: string; color: string; dashed?: boolean; points: (Point | null)[];
  sample?: (point: Point) => string | null;
  notes?: (string | null)[];
}

interface LineChartProps {
  title: string;
  labels: string[];
  longLabels: string[];
  series: LineSeries[];
  format: (value: number | null) => string;
  /** Fixed top of the scale (1 for shares). Otherwise rounded from the data. */
  yMax?: number;
  height?: number;
  compact?: boolean;
  selected?: number | null;
  onSelect?: (index: number) => void;
  /** Accessible name of each day button: date and every value. */
  describe?: (index: number) => string;
  /** Day markers, e.g. a counter discontinuity. */
  marks?: boolean[];
  footnote?: (index: number) => ReactNode;
}

/**
 * Days on the x axis. A day without value is a gap: lines are drawn only
 * between consecutive days with values; an isolated day is a dot. Partial
 * values are hollow dots. Each day is a real button (roving focus, arrows).
 */
export function LineChart({ title, labels, longLabels, series, format, yMax, height = 220, compact = false, selected = null, onSelect, describe, marks, footnote }: LineChartProps) {
  const { t } = useI18n();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [focusState, setFocus] = useState<number>(selected ?? labels.length - 1);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const n = labels.length;
  const focus = Math.min(Math.max(0, focusState), n - 1);
  const pad = compact ? { l: 6, r: 6, t: 8, b: 6 } : { l: 54, r: 14, t: 14, b: 28 };
  const innerW = Math.max(10, width - pad.l - pad.r);
  const innerH = Math.max(10, height - pad.t - pad.b);
  const peak = Math.max(0, ...series.flatMap(item => item.points.map(point => point?.value ?? 0)));
  const top = yMax ?? niceMax(peak);
  const step = n > 1 ? innerW / (n - 1) : innerW;
  const x = (index: number) => pad.l + (n > 1 ? index * step : innerW / 2);
  const y = (value: number) => pad.t + innerH - (Math.min(value, top) / top) * innerH;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 56))));
  const shown = hover;
  const interactive = Boolean(onSelect) && !compact;

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = { ArrowLeft: focus - 1, ArrowRight: focus + 1, Home: 0, End: n - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const next = Math.min(n - 1, Math.max(0, moves[event.key]));
    setFocus(next);
    setHover(next);
    buttons.current[next]?.focus();
  }

  return (
    <div ref={ref} className={`chart${compact ? ' chart--compact' : ''}`} style={{ height }} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role={interactive ? undefined : 'img'} aria-label={interactive ? undefined : title} aria-hidden={interactive ? true : undefined}>
          {!compact && [0, 0.5, 1].map(fraction => (
            <g key={fraction}>
              <line className="chart__grid" x1={pad.l} x2={pad.l + innerW} y1={y(top * fraction)} y2={y(top * fraction)} />
              <text className="chart__ylabel" x={pad.l - 8} y={y(top * fraction)} dy="0.32em" textAnchor="end">{format(top * fraction)}</text>
            </g>
          ))}
          {compact && <line className="chart__grid" x1={pad.l} x2={pad.l + innerW} y1={y(0)} y2={y(0)} />}
          {selected !== null && selected >= 0 && (
            <rect className="chart__selected" x={x(selected) - Math.max(4, step / 2)} width={Math.max(8, step)} y={pad.t} height={innerH} rx={4} />
          )}
          {shown !== null && <line className="chart__cursor" x1={x(shown)} x2={x(shown)} y1={pad.t} y2={pad.t + innerH} />}
          {series.map(item => <Line key={item.key} item={item} x={x} y={y} />)}
          {!compact && labels.map((label, index) => ((n - 1 - index) % every === 0 ? (
            <text key={index} className="chart__xlabel" x={x(index)} y={height - 8}
              textAnchor={index === 0 && n > 1 ? 'start' : index === n - 1 && n > 1 ? 'end' : 'middle'}>{label}</text>
          ) : null))}
          {marks?.map((mark, index) => mark ? <path key={index} className="chart__mark" d={`M${x(index)} ${pad.t + innerH + 2} l4 7 h-8 z`} /> : null)}
        </svg>
      )}
      {interactive && width > 0 && (
        <div className="chart__days" role="group" aria-label={title} onKeyDown={onKey}>
          {labels.map((_, index) => (
            <button key={index} ref={element => { buttons.current[index] = element; }} type="button" className="chart__day"
              style={{ left: x(index) - step / 2, width: Math.max(8, step), top: pad.t, height: innerH }}
              tabIndex={index === focus ? 0 : -1} aria-pressed={selected === index} aria-label={describe?.(index) ?? longLabels[index]}
              onMouseEnter={() => setHover(index)} onFocus={() => { setFocus(index); setHover(index); }} onBlur={() => setHover(null)}
              onClick={() => onSelect?.(index)} />
          ))}
        </div>
      )}
      {shown !== null && !compact && width > 0 && (
        <div className={`chart__tip${x(shown) > width * 0.66 ? ' is-left' : x(shown) < width * 0.34 ? ' is-right' : ''}`} style={{ left: x(shown) }} aria-hidden="true">
          <p className="chart__tipdate">{longLabels[shown]}</p>
          <ul>
            {series.map(item => {
              const point = item.points[shown];
              const sample = point && item.sample ? item.sample(point) : null;
              const note = !point ? item.notes?.[shown] ?? null : null;
              return (
                <li key={item.key}>
                  <span className="chart__swatch" style={{ background: item.color }} />
                  <span className="chart__tiplabel">{item.label}</span>
                  <b>{point ? format(point.value) : '—'}</b>
                  {point?.observed !== undefined && <span className="chart__tipnote" title={t.charts.averageTitle}>{t.charts.average(point.observed)}</span>}
                  {sample && <span className="chart__tipnote">{sample}</span>}
                  {note && <span className="chart__tipnote">{note}</span>}
                  {point?.partial && <span className="chart__tipnote">{t.charts.partial}</span>}
                  {point?.sampled && <span className="chart__tipnote" title={t.charts.sampled}>≈</span>}
                </li>
              );
            })}
          </ul>
          {footnote?.(shown)}
        </div>
      )}
    </div>
  );
}

function Line({ item, x, y }: { item: LineSeries; x: (index: number) => number; y: (value: number) => number }) {
  const segments: { index: number; point: Point }[][] = [];
  let current: { index: number; point: Point }[] = [];
  item.points.forEach((point, index) => {
    if (point) current.push({ index, point });
    else if (current.length) { segments.push(current); current = []; }
  });
  if (current.length) segments.push(current);
  return (
    <g className="chart__series" style={{ color: item.color }}>
      {segments.map((segment, i) => segment.length > 1
        ? <path key={i} className={`chart__line${item.dashed ? ' is-dashed' : ''}`} d={segment.map((entry, j) => `${j ? 'L' : 'M'}${x(entry.index).toFixed(1)} ${y(entry.point.value).toFixed(1)}`).join(' ')} />
        : <circle key={i} className="chart__dot" cx={x(segment[0].index)} cy={y(segment[0].point.value)} r={3} />)}
      {item.points.map((point, index) => point?.partial ? <circle key={`p${index}`} className="chart__dot is-partial" cx={x(index)} cy={y(point.value)} r={3.2} /> : null)}
    </g>
  );
}

/* ───────────── Time axis (presence, account limits) ───────────── */

export interface TimeSeries { key: string; label: string; color: string; dashed?: boolean; points: { at: number; value: number | null }[] }

const HOUR = 3_600_000;
const STEPS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR, 48 * HOUR, 168 * HOUR];

function timeTicks(from: number, to: number, width: number, hourFormat: Intl.DateTimeFormat, dayFormat: Intl.DateTimeFormat): { at: number; label: string }[] {
  const step = STEPS.find(candidate => ((to - from) / candidate) * 64 <= width) ?? STEPS[STEPS.length - 1];
  const cursor = new Date(from);
  cursor.setMinutes(0, 0, 0);
  const ticks: { at: number; label: string }[] = [];
  if (step >= 24 * HOUR) {
    // Local midnights, stepped by calendar days so DST changes do not drift the labels.
    cursor.setHours(0);
    while (cursor.getTime() <= to) {
      if (cursor.getTime() >= from) ticks.push({ at: cursor.getTime(), label: dayFormat.format(cursor) });
      cursor.setDate(cursor.getDate() + step / (24 * HOUR));
    }
  } else {
    while (cursor.getTime() <= to) {
      if (cursor.getTime() >= from && cursor.getHours() % (step / HOUR) === 0) ticks.push({ at: cursor.getTime(), label: hourFormat.format(cursor) });
      cursor.setTime(cursor.getTime() + HOUR);
    }
  }
  return ticks;
}

/**
 * Points joined only when closer than `maxGap` and both non-null: a missing
 * reading is a hole, never a zero. `step` draws counts as a staircase.
 */
export function TimeChart({ title, from, to, series, maxGap, format, yMax, height = 180, step = false, minTop = 1 }: {
  title: string; from: number; to: number; series: TimeSeries[]; maxGap: number; format: (value: number) => string;
  yMax?: number; height?: number; step?: boolean; minTop?: number;
}) {
  const { t, f } = useI18n();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 44, r: 14, t: 14, b: 28 };
  const innerW = Math.max(10, width - pad.l - pad.r);
  const innerH = Math.max(10, height - pad.t - pad.b);
  const peak = Math.max(0, ...series.flatMap(item => item.points.map(point => point.value ?? 0)));
  const top = yMax ?? Math.max(minTop, niceMax(peak));
  const span = Math.max(1, to - from);
  const x = (at: number) => pad.l + ((at - from) / span) * innerW;
  const y = (value: number) => pad.t + innerH - (Math.min(value, top) / top) * innerH;

  function valueAt(item: TimeSeries, at: number): number | null {
    let found: { at: number; value: number | null } | null = null;
    for (const point of item.points) { if (point.at <= at) found = point; else break; }
    return found && at - found.at <= maxGap ? found.value : null;
  }

  return (
    <div ref={ref} className="chart" style={{ height }}
      onMouseMove={event => {
        const box = event.currentTarget.getBoundingClientRect();
        const at = from + ((event.clientX - box.left - pad.l) / innerW) * span;
        setHover(at >= from && at <= to ? at : null);
      }}
      onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={title}>
          {[0, 0.5, 1].map(fraction => (
            <g key={fraction}>
              <line className="chart__grid" x1={pad.l} x2={pad.l + innerW} y1={y(top * fraction)} y2={y(top * fraction)} />
              <text className="chart__ylabel" x={pad.l - 8} y={y(top * fraction)} dy="0.32em" textAnchor="end">{format(top * fraction)}</text>
            </g>
          ))}
          {timeTicks(from, to, innerW, f.axisHour, f.axisDay).map(tick => (
            <text key={tick.at} className="chart__xlabel" x={x(tick.at)} y={height - 8} textAnchor="middle">{tick.label}</text>
          ))}
          {hover !== null && <line className="chart__cursor" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + innerH} />}
          {series.map(item => {
            const segments: { at: number; value: number }[][] = [];
            let current: { at: number; value: number }[] = [];
            let last: number | null = null;
            for (const point of item.points) {
              const broken = point.value === null || (last !== null && point.at - last > maxGap);
              if (broken && current.length) { segments.push(current); current = []; }
              if (point.value !== null) current.push({ at: point.at, value: point.value });
              last = point.at;
            }
            if (current.length) segments.push(current);
            return (
              <g key={item.key} className="chart__series" style={{ color: item.color }}>
                {segments.map((segment, i) => segment.length > 1 ? (
                  <path key={i} className={`chart__line${item.dashed ? ' is-dashed' : ''}`} d={segment.map((point, j) => {
                    if (!j) return `M${x(point.at).toFixed(1)} ${y(point.value).toFixed(1)}`;
                    return step ? `H${x(point.at).toFixed(1)} V${y(point.value).toFixed(1)}` : `L${x(point.at).toFixed(1)} ${y(point.value).toFixed(1)}`;
                  }).join(' ')} />
                ) : <circle key={i} className="chart__dot" cx={x(segment[0].at)} cy={y(segment[0].value)} r={2.5} />)}
              </g>
            );
          })}
        </svg>
      )}
      {hover !== null && width > 0 && (
        <div className={`chart__tip${x(hover) > width * 0.66 ? ' is-left' : x(hover) < width * 0.34 ? ' is-right' : ''}`} style={{ left: x(hover) }} aria-hidden="true">
          <p className="chart__tipdate">{f.axisTip.format(new Date(hover))}</p>
          <ul>
            {series.map(item => {
              const value = valueAt(item, hover);
              return <li key={item.key}><span className="chart__swatch" style={{ background: item.color }} /><span className="chart__tiplabel">{item.label}</span><b>{value === null ? t.charts.noReading : format(value)}</b></li>;
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: { key: string; label: string; color: string; dashed?: boolean; note?: string }[] }) {
  const { t } = useI18n();
  return (
    <ul className="chart-legend" aria-label={t.charts.legend}>
      {items.map(item => (
        <li key={item.key}>
          <span className={`chart-legend__line${item.dashed ? ' is-dashed' : ''}`} style={{ color: item.color }} aria-hidden="true" />
          {item.label}{item.note && <span className="chart-legend__note"> · {item.note}</span>}
        </li>
      ))}
    </ul>
  );
}
