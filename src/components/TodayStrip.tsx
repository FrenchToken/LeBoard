import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { CalendarConnection } from '../../shared/calendar';
import type { TodaySnapshot } from '../../shared/today';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { agentLane, type AgentSegment } from '../lib/todayStrip';
import { timelineMinute } from '../lib/todayTimeline';
import type { DayRow } from '../lib/todayDay';
import { inNextFrame, setStyle } from '../lib/frameResize';
import { compactScale } from '../lib/todayScale';
import { CalendarOffline, calendarBlocked } from './CalendarOffline';
import { Link, paths } from '../router';

/*
 * The 24-hour line at the top of Today: a compact line, 56 px high (64 px with the agents' lane). It draws the same
 * timed rows as the list under it, one bar each at its hour, with the hour numbers under the line (the empty
 * morning folded into one « 00–06 » span), the time of now in bold, and a quiet lane for the agents' work, each
 * segment opening its ticket. One line of text sits above the bars: the next row to come. Every other bar shows its
 * time and title in a small tooltip on hover and on keyboard focus. A click on a bar opens the row, as in the list.
 * A row the page hides has no bar. The whole day always fits the width: there is no sideways scroll.
 */

const titleOf = (row: DayRow) => row.item ? (row.item.kind === 'todo' ? row.item.row.title : row.item.now.text) : row.event!.title;

export function TodayStrip({ day, rows, access, onReconnected, agentWork, available, onOpen }: {
  day: string; rows: readonly DayRow[]; access?: CalendarConnection; onReconnected: () => void;
  agentWork?: TodaySnapshot['agentWork']; available: boolean; onOpen: (row: DayRow) => void;
}) {
  const { t, f } = useI18n(), s = t.todayPage.strip;
  const now = useNow();
  const frame = useRef<HTMLDivElement>(null), next = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const lane = agentLane(agentWork, day);
  const nowMinute = timelineMinute(now, day);
  const spans = rows.map(row => {
    const start = timelineMinute(row.at!, day);
    return { start, end: row.end ? Math.max(start, timelineMinute(row.end, day)) : start };
  });
  const scale = compactScale({ available: width, now: nowMinute, first: spans.length ? Math.min(...spans.map(span => span.start)) : null });
  const nextRow = rows.reduce((best, row, i) => !row.done && spans[i].start >= nowMinute && (best < 0 || spans[i].start < spans[best].start) ? i : best, -1);

  // The container's width sets the scale. A new width is read on the next frame, never in the observer callback.
  useLayoutEffect(() => {
    const root = frame.current;
    if (!root) return;
    let value = root.clientWidth;
    setWidth(value);
    const next = inNextFrame(() => { if (Math.abs(root.clientWidth - value) < 1) return; value = root.clientWidth; setWidth(value); });
    const observer = new ResizeObserver(next.schedule); observer.observe(root);
    return () => { observer.disconnect(); next.cancel(); };
  }, []);
  // The one title sits at its bar, kept inside the line. Measured after each render, written before paint.
  useLayoutEffect(() => {
    const text = next.current;
    if (!text || nextRow < 0 || !width) return;
    setStyle(text, 'left', '0px');
    setStyle(text, 'left', `${Math.max(0, Math.min(scale.x(spans[nextRow].start), width - text.offsetWidth - 4))}px`);
  });
  const tipMax = Math.max(0, Math.min(320, width - 8));
  const nextTitle = nextRow >= 0 ? titleOf(rows[nextRow]) : '';
  return <section className="today-clock" aria-label={t.todayPage.day.strip} data-today-strip="">
    <div ref={frame} className={`today-clock__line${lane.segments.length ? ' has-agents' : ''}`}>
      <span className="today-clock__axis" />
      {scale.fold && <span className="today-clock__fold" style={{ left: scale.fold.x, width: scale.fold.width }} data-fold={scale.fold.label}><span>{scale.fold.label}</span></span>}
      {scale.hours.map(tick => <span key={tick.hour} className={`today-clock__hour${tick.label ? '' : ' is-quiet'}`} style={{ left: tick.x }} data-hour={tick.hour}>
        {tick.label ? String(tick.hour).padStart(2, '0') : ''}
      </span>)}
      {nextRow >= 0 && <span ref={next} className="today-clock__next" data-next-row={rows[nextRow].key}><time dateTime={rows[nextRow].at!}>{f.clockTime(rows[nextRow].at!)}</time>{nextTitle}</span>}
      {rows.map((row, i) => {
        const left = scale.x(spans[i].start), right = Math.max(left, scale.x(spans[i].end));
        const past = (row.end ? spans[i].end : spans[i].start) <= nowMinute;
        const time = f.clockTime(row.at!), when = row.end ? `${time}–${f.clockTime(row.end)}` : time;
        const state = row.done ? s.done : row.late ? s.late : null;
        const text = `${when} · ${titleOf(row)}${state ? ` · ${state}` : ''}`;
        return <button key={row.key} type="button" data-strip-row={row.key} aria-label={text} onClick={() => onOpen(row)}
          className={`today-clock__bar${past ? ' is-past' : ''}${row.done ? ' is-done' : ''}`}
          style={{ left, width: Math.max(6, right - left), '--tip-max': `${tipMax}px`, '--tip-shift': `${-Math.min(left, Math.max(0, left + tipMax - width))}px` } as CSSProperties}><span className="today-clock__tip" role="tooltip">{text}</span></button>;
      })}
      <span className="today-clock__now" style={{ left: scale.x(nowMinute) }} />
      <b className="today-clock__now-time" style={{ left: scale.nowLabel }}>{f.clockTime(new Date(now).toISOString())}</b>
      {lane.segments.length > 0 && <div className="today-clock__agents" role="group" aria-label={`${s.agents} · ${s.agentTotal(f.duration(lane.totalMs))}`}>
        {lane.segments.map(segment => <AgentMark key={`${segment.ticketId}:${segment.from}`} segment={segment} left={scale.x(segment.start)} width={Math.max(2, scale.x(segment.end) - scale.x(segment.start))} />)}
      </div>}
    </div>
    {calendarBlocked(access) && <CalendarOffline access={access} onReconnected={onReconnected} className="today-clock__offline" />}
    {!available && !calendarBlocked(access) && <p className="today-day__quiet" role="status">{t.today.zones.calendarUnavailable}</p>}
  </section>;
}

function AgentMark({ segment, left, width }: { segment: AgentSegment; left: number; width: number }) {
  const { t, f } = useI18n(), s = t.todayPage.strip;
  const { reveal } = usePrivacy();
  const masked = segment.private || (!reveal && privateRow([segment.title]));
  const when = s.span(f.clockTime(segment.from), f.clockTime(segment.to));
  const label = masked ? `${s.private} · ${when}` : `${segment.number !== null ? `#${segment.number} ` : ''}${segment.title} · ${when}`;
  const style = { left, width };
  return masked ? <span className="today-clock__work is-private" style={style} title={label} aria-label={label} />
    : <Link to={paths.tickets(segment.ticketId)} className="today-clock__work" style={style} title={label} aria-label={label} data-ticket-id={segment.ticketId} />;
}
