import { boardTimezone } from '../../shared/board-settings';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { CatalogueEntry } from '../../shared/catalogue';
import { useI18n } from '../i18n';
import { SPACES, isHidden, spaceSubjects, waitsForHim, type ListSpace, type SubjectRows } from '../lib/catalogueList';
import { useDayName } from '../components/CatalogueRow';
import { dateFormat } from '../i18n/locale';
import '../styles/artifacts-views.css';

/*
 * Two other ways to look at the same pages (Owner, 2 Nov 2026): Map (spaces as
 * regions, subjects as clusters, unread dots bright) and River (time lanes,
 * ticket strands, pan and zoom). Same data, same privacy, same Hidden toggle as
 * Line: the shell gives them `entries` already without private pages. A click
 * opens the same split reader, with the page's space beside it. A ring (Map) or
 * a notch (River) marks only a page where a card truly waits for him.
 */

export type Dir = 'up' | 'down' | 'left' | 'right';
/** What the shell's keys call while a view is on screen. */
export interface ViewNav { move: (dir: Dir) => void; activate: () => void; clear: () => boolean }

interface ViewProps {
  /** Without private pages and lessons. */
  entries: CatalogueEntry[];
  showHidden: boolean;
  now: number;
  /** The page to start on, when he comes back from it. */
  startKey: string | null;
  nav: MutableRefObject<ViewNav | null>;
  onOpen: (entry: CatalogueEntry) => void;
}

const time = (entry: CatalogueEntry) => Date.parse(entry.at) || 0;
import { repositoryLabel } from '../../shared/project-settings';
/** "atlas_app#946" reads "atlas#946". */
const chipRef = (ref: string) => ref.replace(/^([\w.-]+)#/, (_, repo: string) => `${repositoryLabel(repo)}#`);
const dotSize = (entry: CatalogueEntry) => (isHidden(entry) ? 7 : entry.tier === 'fold' ? 10 : 15);

/** The page under the pointer, said in one line: its title and its day. */
function Tip({ tip, now }: { tip: { entry: CatalogueEntry; x: number; y: number } | null; now: number }) {
  const day = useDayName(now);
  if (!tip) return null;
  return (
    <div className="aview-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">
      <span className="aview-tip__t">{tip.entry.title}</span>
      <span className="aview-tip__d">{day(tip.entry.at)}</span>
    </div>
  );
}

/** The cursor: a key, kept while the list under it changes. */
function useCursor(list: CatalogueEntry[], startKey: string | null) {
  const [key, setKey] = useState<string | null>(startKey);
  const index = key ? list.findIndex(item => item.key === key) : -1;
  return { key: index >= 0 ? key : null, index, setKey };
}

/* ───────────── Map ───────────── */

interface Cluster { group: SubjectRows; points: { entry: CatalogueEntry; x: number; y: number }[]; size: number }

/** A sunflower: the newest page in the middle, older pages around it. Deterministic, so a page keeps its place. */
function sunflower(rows: CatalogueEntry[]): Cluster['points'] {
  // Far enough apart that no two buttons overlap: a click on a dot opens that dot's page (Sol, 2 Nov).
  const step = 21;
  return rows.map((entry, i) => {
    const r = step * Math.sqrt(i), a = i * 2.39996;
    return { entry, x: r * Math.cos(a), y: r * Math.sin(a) };
  });
}

export function ArtifactsMap({ entries, showHidden, now, startKey, nav, onOpen }: ViewProps) {
  const { t } = useI18n();
  const C = t.catalogue;
  const regions = useMemo(() => SPACES.map(space => {
    const clusters: Cluster[] = spaceSubjects(entries, space, showHidden).map(group => {
      const points = sunflower(group.rows);
      const reach = Math.max(0, ...points.map(point => Math.hypot(point.x, point.y)));
      return { group, points, size: Math.ceil(2 * reach + 34) };
    });
    return { space, clusters, count: clusters.reduce((sum, cluster) => sum + cluster.points.length, 0) };
  }), [entries, showHidden]);
  const flat = useMemo(() => regions.flatMap(region => region.clusters.flatMap(cluster => cluster.points.map(point => point.entry))), [regions]);
  const firstOfCluster = useMemo(() => regions.flatMap(region => region.clusters.map(cluster => cluster.points[0]?.entry.key)), [regions]);
  const cursor = useCursor(flat, startKey);
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ entry: CatalogueEntry; x: number; y: number } | null>(null);
  const show = (entry: CatalogueEntry, element: Element | null) => {
    const area = box.current?.getBoundingClientRect(), at = element?.getBoundingClientRect();
    if (!area || !at) return;
    setTip({ entry, x: at.left - area.left + at.width / 2, y: at.top - area.top + box.current!.scrollTop });
  };

  nav.current = {
    move: dir => {
      if (!flat.length) return;
      const at = cursor.index;
      if (at < 0) { cursor.setKey(flat[0].key); return; }
      if (dir === 'left' || dir === 'right') { cursor.setKey(flat[Math.min(flat.length - 1, Math.max(0, at + (dir === 'right' ? 1 : -1)))].key); return; }
      // Up and down jump to the cluster before or after.
      const starts = firstOfCluster.map(key => flat.findIndex(item => item.key === key));
      const mine = starts.filter(start => start <= at).length - 1;
      const target = starts[Math.min(starts.length - 1, Math.max(0, mine + (dir === 'down' ? 1 : -1)))];
      if (target !== undefined && target >= 0) cursor.setKey(flat[target].key);
    },
    activate: () => { const entry = flat[cursor.index]; if (entry) onOpen(entry); },
    clear: () => { if (!cursor.key) return false; cursor.setKey(null); return true; },
  };

  // The cursor's dot comes into view and says what it is.
  useEffect(() => {
    if (!cursor.key) { setTip(null); return; }
    const element = box.current?.querySelector(`[data-key="${CSS.escape(cursor.key)}"]`) ?? null;
    element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const entry = flat[cursor.index];
    if (entry) show(entry, element);
  }, [cursor.key]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={box} className="avmap" onMouseLeave={() => setTip(null)}>
      <div className="avmap__regions" style={{ gridTemplateColumns: regions.map(region => `${Math.max(1, Math.sqrt(region.count || 1)).toFixed(2)}fr`).join(' ') }}>
        {regions.map(region => (
          <section key={region.space} className={`avmap__region avmap__region--${region.space}`} aria-label={C.spaces[region.space]}>
            <h2 className="avmap__rl">{C.spaces[region.space]}</h2>
            <div className="avmap__clusters">
              {region.clusters.map(cluster => (
                <div key={cluster.group.key} className="avmap__cl">
                  <p className="avmap__cll"><span className="avmap__cls">{cluster.group.title}</span>{cluster.group.rows[0]?.subject.ticketRef && <span className="avmap__clk">{chipRef(cluster.group.rows[0].subject.ticketRef)}</span>}</p>
                  <div className="avmap__field" style={{ width: cluster.size, height: cluster.size }}>
                    {cluster.points.map(({ entry, x, y }) => (
                      <button key={entry.key} type="button" data-key={entry.key} aria-label={entry.title}
                        className={`avmap__n avmap__n--${region.space}${entry.read ? ' is-read' : ''}${isHidden(entry) ? ' is-hidden' : ''}${entry.replacedBy ? ' is-old' : ''}${entry.tier === 'fold' ? ' is-fold' : ''}${cursor.key === entry.key ? ' is-cur' : ''}`}
                        style={{ left: cluster.size / 2 + x, top: cluster.size / 2 + y, ['--d' as string]: `${dotSize(entry)}px` }}
                        onMouseEnter={event => show(entry, event.currentTarget)} onFocus={event => show(entry, event.currentTarget)}
                        onClick={() => { cursor.setKey(entry.key); onOpen(entry); }}>
                        {waitsForHim(entry) && <span className="avmap__ring" aria-label={C.waits} />}
                        <span className="avmap__c" />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {!region.clusters.length && <p className="avmap__empty">{C.empty}</p>}
            </div>
          </section>
        ))}
      </div>
      <Tip tip={tip} now={now} />
    </div>
  );
}

/* ───────────── River ───────────── */

const DAY_MS = 86_400_000;
const PARIS = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' });
const dayIndex = (at: number) => Math.floor(Date.parse(PARIS().format(at)) / DAY_MS);
const ROW = 35;
const LANE_PAD = 16;
const ZOOMS = [0.7, 0.85, 1, 1.25, 1.6] as const;

interface Pill { entry: CatalogueEntry; lane: ListSpace; day: number; row: number }

export function ArtifactsRiver({ entries, showHidden, now, startKey, nav, onOpen }: ViewProps) {
  const { t } = useI18n();
  const C = t.catalogue;
  const weekday = useMemo(() => dateFormat(t.locale, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }), [t.locale]);
  const [zoom, setZoom] = useState(3);
  const width = Math.round(150 * ZOOMS[zoom]);
  const today = dayIndex(now);

  const model = useMemo(() => {
    const shown = entries.filter(entry => (showHidden || !isHidden(entry)) && time(entry) > 0);
    const first = Math.min(today - 6, ...shown.map(entry => dayIndex(time(entry))));
    const days = Array.from({ length: today - first + 1 }, (_, i) => first + i);
    const lanes = SPACES.map(space => {
      const mine = shown.filter(entry => entry.space === space).sort((a, b) => time(a) - time(b));
      const byDay = new Map<number, number>();
      const pills: Pill[] = mine.map(entry => {
        const day = dayIndex(time(entry));
        const row = byDay.get(day) ?? 0;
        byDay.set(day, row + 1);
        return { entry, lane: space, day, row };
      });
      return { space, pills, rows: Math.max(1, ...byDay.values()) };
    });
    let top = 0;
    const tops = lanes.map(lane => { const at = top; top += lane.rows * ROW + LANE_PAD * 2; return at; });
    return { first, days, lanes, tops, height: top };
  }, [entries, showHidden, today]);

  const pos = (pill: Pill) => {
    const lane = SPACES.indexOf(pill.lane);
    return { x: (pill.day - model.first) * width + 6, y: model.tops[lane] + LANE_PAD + pill.row * ROW };
  };
  const pills = useMemo(() => model.lanes.flatMap(lane => lane.pills), [model]);
  // A strand ties the pages of one ticket, in time.
  const strands = useMemo(() => {
    const byTicket = new Map<string, Pill[]>();
    for (const pill of pills) { const ref = pill.entry.ticket?.ref; if (ref) byTicket.set(ref, [...(byTicket.get(ref) ?? []), pill]); }
    return [...byTicket.values()].filter(list => list.length > 1).flatMap(list => {
      const sorted = [...list].sort((a, b) => a.day - b.day || a.row - b.row);
      // Pages of one day already stand together: a strand crosses days only.
      return sorted.slice(1).map((pill, i) => ({ from: sorted[i], to: pill })).filter(({ from, to }) => from.day !== to.day);
    });
  }, [pills]);

  const order = useMemo(() => [...pills].sort((a, b) => SPACES.indexOf(a.lane) - SPACES.indexOf(b.lane) || a.day - b.day || a.row - b.row), [pills]);
  const cursor = useCursor(order.map(pill => pill.entry), startKey);
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ entry: CatalogueEntry; x: number; y: number } | null>(null);

  nav.current = {
    move: dir => {
      if (!order.length) return;
      const at = cursor.index;
      if (at < 0) { const last = [...order].sort((a, b) => b.day - a.day)[0]; cursor.setKey(last.entry.key); return; }
      const here = order[at];
      if (dir === 'left' || dir === 'right') {
        const lane = order.filter(pill => pill.lane === here.lane);
        const i = lane.indexOf(here) + (dir === 'right' ? 1 : -1);
        if (lane[i]) cursor.setKey(lane[i].entry.key);
        return;
      }
      // Up and down: the nearest page in time, in the lane above or below.
      const step = dir === 'down' ? 1 : -1;
      for (let lane = SPACES.indexOf(here.lane) + step; lane >= 0 && lane < SPACES.length; lane += step) {
        const candidates = order.filter(pill => pill.lane === SPACES[lane]);
        if (!candidates.length) continue;
        const best = candidates.reduce((a, b) => (Math.abs(b.day - here.day) < Math.abs(a.day - here.day) ? b : a));
        cursor.setKey(best.entry.key);
        return;
      }
    },
    activate: () => { const pill = order[cursor.index]; if (pill) onOpen(pill.entry); },
    clear: () => { if (!cursor.key) return false; cursor.setKey(null); return true; },
  };

  // It opens on today, at the right end; the cursor's pill comes into view.
  useLayoutEffect(() => { const node = box.current; if (node) node.scrollLeft = node.scrollWidth; }, []);
  useEffect(() => { if (cursor.key) box.current?.querySelector(`[data-key="${CSS.escape(cursor.key)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [cursor.key]);

  // Drag the background to pan.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    const node = box.current!;
    drag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop };
    node.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current, node = box.current;
    if (!start || !node) return;
    node.scrollLeft = start.left - (event.clientX - start.x);
    node.scrollTop = start.top - (event.clientY - start.y);
  };
  const zoomTo = (next: number) => {
    const node = box.current;
    const clamped = Math.min(ZOOMS.length - 1, Math.max(0, next));
    if (!node || clamped === zoom) return;
    const centre = (node.scrollLeft + node.clientWidth / 2) / (width * model.days.length);
    setZoom(clamped);
    requestAnimationFrame(() => { node.scrollLeft = centre * Math.round(150 * ZOOMS[clamped]) * model.days.length - node.clientWidth / 2; });
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')) return;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); event.stopPropagation(); zoomTo(zoom + 1); }
      if (event.key === '-' || event.key === '_') { event.preventDefault(); event.stopPropagation(); zoomTo(zoom - 1); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const total = model.days.length * width;
  const pillWidth = width - 12;
  return (
    <div className="ariver">
      <div className="ariver__zoom" role="group" aria-label="Zoom">
        <button type="button" className="ariver__zb" aria-label="Zoom out" title="Zoom out (−)" disabled={zoom === 0} onClick={() => zoomTo(zoom - 1)}><Minus size={15} aria-hidden="true" /></button>
        <button type="button" className="ariver__zb" aria-label="Zoom in" title="Zoom in (+)" disabled={zoom === ZOOMS.length - 1} onClick={() => zoomTo(zoom + 1)}><Plus size={15} aria-hidden="true" /></button>
      </div>
      <div ref={box} className="ariver__scroll" onPointerDown={down} onPointerMove={moveDrag} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        onMouseLeave={() => setTip(null)}>
        <div className="ariver__canvas" style={{ width: total + 40, height: model.height + 44 }}>
          {model.lanes.map((lane, i) => (
            <div key={lane.space} className={`ariver__lane ariver__lane--${lane.space}`} style={{ top: model.tops[i], height: lane.rows * ROW + LANE_PAD * 2 }}>
              <span className="ariver__ll">{C.spaces[lane.space]}</span>
            </div>
          ))}
          {model.days.map((day, i) => <span key={day} className={`ariver__col${day === today ? ' is-today' : ''}`} style={{ left: i * width, width }} />)}
          <svg className="ariver__strands" width={total} height={model.height} aria-hidden="true">
            {strands.map(({ from, to }) => {
              const a = pos(from), b = pos(to);
              const x1 = a.x + pillWidth, y1 = a.y + 14, x2 = b.x, y2 = b.y + 14;
              const bend = Math.max(24, (x2 - x1) / 2);
              return <path key={`${from.entry.key}>${to.entry.key}`} className={`ariver__strand ariver__strand--${from.lane}`} d={`M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`} />;
            })}
          </svg>
          {pills.map(pill => {
            const { x, y } = pos(pill);
            const entry = pill.entry;
            return (
              <button key={entry.key} type="button" data-key={entry.key} aria-label={entry.title}
                className={`ariver__pill ariver__pill--${pill.lane}${entry.read ? ' is-read' : ''}${isHidden(entry) ? ' is-hidden' : ''}${entry.tier === 'fold' ? ' is-fold' : ''}${cursor.key === entry.key ? ' is-cur' : ''}`}
                style={{ left: x, top: y, width: pillWidth }}
                onMouseEnter={event => { const area = box.current!.getBoundingClientRect(), at = event.currentTarget.getBoundingClientRect(); setTip({ entry, x: at.left - area.left + at.width / 2, y: at.top - area.top }); }}
                onClick={() => { cursor.setKey(entry.key); onOpen(entry); }}>
                <span className="ariver__pt">{entry.title}</span>
                {waitsForHim(entry) && <span className="ariver__notch" aria-label={C.waits} />}
              </button>
            );
          })}

        </div>
        <div className="ariver__axis" style={{ width: total }}>
            {model.days.map((day, i) => <span key={day} className={`ariver__day${day === today ? ' is-today' : ''}`} style={{ left: i * width, width }}>{day === today ? C.today : weekday.format(day * DAY_MS)}</span>)}
          </div>
      </div>
      <Tip tip={tip} now={now} />
    </div>
  );
}
