import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check } from 'lucide-react';
import { parisDayOf } from '../../shared/work-board';
import { useI18n } from '../i18n';
import { dateFormat } from '../i18n/locale';
import { useNow } from '../lib/hooks';
import { observeInFrame } from '../lib/frameResize';
import { labelRoom, placeLabels, timeline, type TimelineItem } from '../lib/planPage';
import '../styles/timeline.css';

/*
 * #450: the one timeline of the Board. Today is always on the rail (a dark tick, its date in bold); each step sits on its
 * date, done (filled) or planned (a ring); the stretch already behind today is darker. A project page draws its plan
 * milestones with it; a ticket page draws its stages (its to-dos, by due day or by the day they were done). Under 640 px
 * the same points read as a list. #349's placement keeps every date and label apart.
 */

/** "Wed 18 Nov" in his language, for a Paris day. */
export const useDayWords = () => {
  const { locale } = useI18n();
  return useMemo(() => {
    const format = dateFormat(locale, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
    return (day: string) => format.format(new Date(`${day}T12:00:00Z`)).replace(',', '');
  }, [locale]);
};
export const useToday = () => parisDayOf(new Date(useNow()));

interface TimelineLayout {
  width: number;
  rail: number;
  height: number;
  points: { x: number; date: { left: number; top: number; align: string } | null; label: { left: number; top: number; align: string; maxWidth: number } | null; dateLead: [number, number] | null; labelLead: [number, number] | null }[];
}
const DATE_ROW = 22, LANE_GAP = 10, LABEL_MAX = 170;
const sameLayout = (a: TimelineLayout | null, b: TimelineLayout) => !!a && JSON.stringify(a) === JSON.stringify(b);

/**
 * #349: the rail, its dates above and its labels below, laid out in pixels from the real widths of the texts. Close
 * points stack their dates or labels in a second row with a leader line (`placeLabels`), so no text covers another,
 * and the block is as tall as its labels: nothing hangs out of it.
 */
export function Timeline({ items, label: name }: { items: TimelineItem[]; label?: string }) {
  const T = useI18n().t.planPage.timeline, P = useI18n().t.planPage;
  const today = useToday();
  const day = useDayWords();
  const { points, dashedFrom } = timeline(items, today);
  const label = (date: string | null) => (date ? (date === today ? T.todayOn(day(date)) : day(date)) : P.then);
  const text = (point: (typeof points)[number]) => point.text;
  const now = points.find(point => point.today);
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<TimelineLayout | null>(null);
  const shape = points.map(point => `${point.id}:${point.left}:${label(point.date)}:${text(point)}`).join('|');
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    return observeInFrame([element], () => {
      const width = element.clientWidth;
      if (!width) return;
      const xs = points.map(point => (point.left / 100) * width);
      // Each label first gets the room between its neighbours (one row when it fits), then wraps inside it.
      const nodes = [...element.querySelectorAll<HTMLElement>('.pl-tl__l')];
      const room = labelRoom(nodes.map(node => xs[Number(node.dataset.at)]), width);
      nodes.forEach((node, i) => { node.style.maxWidth = `${room[i]}px`; });
      const box = (selector: string) => [...element.querySelectorAll<HTMLElement>(selector)].map(node => ({ index: Number(node.dataset.at), w: node.offsetWidth, h: node.offsetHeight }));
      const dates = box('.pl-tl__d');
      let labels = box('.pl-tl__l');
      const datePlaces = placeLabels(dates.map(item => ({ x: xs[item.index], w: item.w })), width, 10);
      let labelPlaces = placeLabels(labels.map(item => ({ x: xs[item.index], w: item.w })), width);
      // A label sent to a second row has no neighbour there: it takes the full width and is placed again.
      if (labelPlaces.some((place, i) => place.lane > 0 && room[i] < LABEL_MAX)) {
        labelPlaces.forEach((place, i) => { if (place.lane > 0) room[i] = LABEL_MAX; });
        nodes.forEach((node, i) => { node.style.maxWidth = `${room[i]}px`; });
        labels = box('.pl-tl__l');
        labelPlaces = placeLabels(labels.map(item => ({ x: xs[item.index], w: item.w })), width);
      }
      const dateLanes = Math.max(1, ...datePlaces.map(place => place.lane + 1));
      const rail = dateLanes * DATE_ROW + 9;
      const laneHeights: number[] = [];
      labelPlaces.forEach((place, i) => { laneHeights[place.lane] = Math.max(laneHeights[place.lane] ?? 0, labels[i].h); });
      const laneTops: number[] = [];
      let top = rail + 15;
      for (let lane = 0; lane < laneHeights.length; lane++) { laneTops[lane] = top; top += (laneHeights[lane] ?? 0) + LANE_GAP; }
      const next: TimelineLayout = {
        width, rail, height: Math.max(rail + 15, top - LANE_GAP),
        points: xs.map((x, index) => {
          const d = dates.findIndex(item => item.index === index), l = labels.findIndex(item => item.index === index);
          const dateTop = d < 0 ? 0 : (dateLanes - 1 - datePlaces[d].lane) * DATE_ROW;
          const labelTop = l < 0 ? 0 : laneTops[labelPlaces[l].lane];
          return {
            x: Math.round(x),
            date: d < 0 ? null : { left: Math.round(datePlaces[d].left), top: dateTop, align: datePlaces[d].align },
            label: l < 0 ? null : { left: Math.round(labelPlaces[l].left), top: labelTop, align: labelPlaces[l].align, maxWidth: room[l] },
            dateLead: d >= 0 && datePlaces[d].lane > 0 ? [dateTop + 20, rail - 8] : null,
            labelLead: l >= 0 && labelPlaces[l].lane > 0 ? [rail + 8, labelTop - 3] : null,
          };
        }),
      };
      setLayout(old => (sameLayout(old, next) ? old : next));
    });
    // `shape` names everything the layout reads from `points`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);
  const fresh = layout && layout.points.length === points.length ? layout : null;
  const at = (place: { left: number; top: number; align: string; maxWidth?: number } | null | undefined): CSSProperties =>
    place ? { left: place.left, top: place.top, maxWidth: place.maxWidth, textAlign: place.align === 'start' ? 'left' : place.align === 'end' ? 'right' : 'center' } : { left: 0, top: 0, visibility: 'hidden' };
  const lead = (x: number, span: [number, number] | null) => (span && span[1] > span[0] ? <span className="pl-tl__lead" aria-hidden="true" style={{ left: x, top: span[0], height: span[1] - span[0] }} /> : null);
  const state = (point: (typeof points)[number]) => (point.done ? T.done : point.date && point.date < today ? T.late : T.planned);
  const nowAt = now ? fresh?.points[points.indexOf(now)]?.x : undefined;
  return (
    <div className="pl-timeline" data-timeline="" aria-label={name}>
      <div ref={root} className={`pl-tl${fresh ? ' is-laid' : ''}`} role="list" style={fresh ? { height: fresh.height, ['--pl-rail' as string]: `${fresh.rail}px` } : undefined}>
        <div className="pl-tl__rail" style={{ right: dashedFrom !== null ? `${100 - dashedFrom}%` : 0 }} />
        {dashedFrom !== null && <div className="pl-tl__rail pl-tl__rail--later" style={{ left: `${dashedFrom}%` }} />}
        {nowAt !== undefined && <div className="pl-tl__rail pl-tl__rail--past" aria-hidden="true" style={{ width: nowAt }} />}
        {points.map((point, i) => {
          const place = fresh?.points[i];
          return (
            <div key={point.id} role="listitem" data-milestone={point.id} data-state={point.today && !point.text ? 'today' : point.done ? 'done' : 'planned'}
              aria-label={point.text ? `${label(point.date)} · ${point.text} · ${state(point)}` : label(point.date)}
              className={`pl-tl__pt${point.today ? ' is-today' : ''}${point.today && !point.text ? ' is-now' : ''}${point.goal ? ' is-goal' : ''}${point.done ? ' is-done' : ''}${point.past ? ' is-past' : ''}`}>
              <span className="pl-tl__d" data-at={i} style={at(place?.date)} aria-hidden="true">{label(point.date)}</span>
              {point.today && <span className="pl-tl__tick" aria-hidden="true" style={place ? { left: place.x, top: fresh!.rail } : { visibility: 'hidden' }} />}
              {!(point.today && !point.text) && <span className="pl-tl__m" aria-hidden="true" style={place ? { left: place.x, top: fresh!.rail } : { visibility: 'hidden' }}>
                {point.done && <Check size={9} strokeWidth={3.5} />}</span>}
              {place && lead(place.x, place.dateLead)}
              {place && lead(place.x, place.labelLead)}
              {text(point) && <span className="pl-tl__l" data-at={i} style={at(place?.label)} aria-hidden="true">{text(point)}{point.goal && <span className="pl-sr"> ({P.proves})</span>}</span>}
            </div>
          );
        })}
      </div>
      <ol className="pl-plist">
        {points.map(point => (
          <li key={point.id} className={`${point.goal ? 'is-goal' : ''}${point.done ? ' is-done' : ''}${point.today ? ' is-today' : ''}`}>
            <span className="pl-plist__d">{label(point.date)}</span>
            <span>{point.text || T.youAreHere}</span>
            {point.text && <span className="pl-plist__s">{state(point)}</span>}
          </li>
        ))}
      </ol>
      <p className="pl-tl__key" aria-hidden="true">
        <span><i className="pl-key pl-key--done"><Check size={9} strokeWidth={3.5} /></i>{T.done}</span>
        <span><i className="pl-key" />{T.planned}</span>
        <span><i className="pl-key pl-key--now" />{P.today}</span>
      </p>
    </div>
  );
}
