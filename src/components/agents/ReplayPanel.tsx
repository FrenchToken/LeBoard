import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import type { AgentsReplay, TeamNode } from '../../../shared/agents-team';
import { nodeName, useTeamWords } from './TeamContext';
import { Dialog } from '../Dialog';
import { AgentWorkspace } from '../../views/AgentWorkspace';
import { useI18n } from '../../i18n';
import { paths } from '../../router';

const mark = { created: '+', card: '▣', answer: '◆', received: '✓', pr: '↗', failure: '!', finish: '✓', message: '→' };

/** The recorded activity of the agents on the Map, as time bars and marks, with play and a read-only watch at a moment. */
export function ReplayPanel({ nodes, data, highlighted, onHighlight }: { nodes: readonly TeamNode[]; data: AgentsReplay; highlighted: string | null; onHighlight: (id: string) => void }) {
  const { fr } = useTeamWords(), { f } = useI18n();
  const start = Date.parse(data.from), end = Date.parse(data.to);
  const [live, setLive] = useState(true), [at, setAt] = useState<number | null>(null), [playing, setPlaying] = useState(false);
  const [sheet, setSheet] = useState<{ id: string; at?: string } | null>(null);
  const moment = live ? end : Math.max(start, Math.min(end, at ?? start));
  const playStart = useRef<number | null>(null);
  useEffect(() => {
    if (!playing) return;
    const initial = at === null || at >= end ? start : at;
    playStart.current = performance.now();
    const timer = window.setInterval(() => {
      const next = Math.min(end, initial + (performance.now() - playStart.current!) / 20_000 * (end - start));
      setAt(next); if (next >= end) setPlaying(false);
    }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 1000 : 100);
    return () => window.clearInterval(timer);
  }, [playing, start, end]);
  const scrub = (value: number) => { setPlaying(false); setLive(false); setAt(value); };
  const open = (node: TeamNode, recordedAt?: string) => setSheet({ id: node.sessionId, at: recordedAt ?? (!live && Number.isFinite(moment) ? new Date(moment).toISOString() : undefined) });
  const pct = (value: string) => Math.max(0, Math.min(100, (Date.parse(value) - start) / Math.max(1, end - start) * 100));
  return <div className="replay-panel">
    <p className="map-time">{live ? (fr ? 'Maintenant' : 'Now') : f.fullDateTime(new Date(moment).toISOString())}</p>
    <div className="replay-controls"><button className="btn btn--secondary" onClick={() => { setLive(false); setPlaying(!playing); }}>{playing ? <Pause size={16} /> : <Play size={16} />}{playing ? 'Pause' : fr ? 'Rejouer' : 'Play'}</button>
      <label><span>{fr ? 'Position' : 'Replay position'} · {f.clockTime(new Date(moment).toISOString())}</span><input type="range" min={start} max={end} value={moment} step={Math.max(1000, Math.floor((end - start) / 1000))} aria-label={fr ? 'Position de relecture' : 'Replay position'} onChange={event => scrub(Number(event.target.value))} /></label>
      <button className="btn btn--ghost" onClick={() => { setLive(true); setPlaying(false); }}>{fr ? 'Maintenant' : 'Latest'}</button>
    </div>
    <div className="replay-frame"><div className="replay-lanes"><div className="replay-axis"><span>{f.clockTime(data.from)}</span><span>{f.clockTime(data.to)}</span></div>
      {nodes.map(node => <div className={`replay-lane${highlighted === node.sessionId ? ' is-highlighted' : ''}`} key={node.sessionId}><button className="replay-name" onClick={() => open(node)}>{nodeName(node)}</button><div className="replay-track">
        {data.spans.filter(s => s.sessionId === node.sessionId).map(span => <button type="button" key={`${span.source}:${span.id}`} className={`replay-span is-${span.kind}`} style={{ left: `${pct(span.startedAt)}%`, width: `${Math.max(.3, pct(span.endedAt) - pct(span.startedAt))}%` }} aria-label={`${span.label} · ${f.clockTime(span.startedAt)}–${f.clockTime(span.endedAt)}`} title={`${span.label} · ${f.clockTime(span.startedAt)}–${f.clockTime(span.endedAt)} · ${span.source}`} onClick={() => { scrub(Math.max(start, Date.parse(span.startedAt))); onHighlight(node.sessionId); open(node, span.startedAt); }} />)}
        {data.events.filter(event => event.sessionId === node.sessionId).map(event => <button type="button" key={`${event.kind}:${event.id}`} className={`replay-mark is-${event.kind}`} style={{ left: `${pct(event.at)}%` }} title={`${event.label} · ${f.clockTime(event.at)}`} aria-label={`${event.label} · ${nodeName(node)} · ${f.clockTime(event.at)}`} onClick={() => { scrub(Date.parse(event.at)); onHighlight(node.sessionId); }}>{mark[event.kind]}</button>)}
        <i className="replay-cursor" style={{ left: `${(moment - start) / Math.max(1, end - start) * 100}%` }} />
      </div></div>)}
    </div></div>
    <p className="replay-legend">{fr ? 'Trait plein : tour enregistré · trait fin : affectation · ▣ carte · ◆ réponse · ↗ PR signalée · ! erreur' : 'Solid bar: recorded turn · thin line: assignment · ▣ card · ◆ answer · ↗ reported PR · ! error'}</p>
    <details className="replay-coverage"><summary>{fr ? 'Ce qui est enregistré, et ce qui manque' : 'Recorded evidence and missing history'}</summary><ul>{data.coverage.map(line => <li key={line}>{line}</li>)}<li>{fr ? 'Les liens montrent les parents vérifiés actuels. Les changements de parent dans le passé ne sont pas enregistrés.' : 'Links show current verified parents. Historical parent changes are not recorded.'}</li></ul>{data.truncated ? <p role="status">{fr ? 'La limite de lecture est atteinte. Une partie de la période manque.' : 'The read limit was reached. Part of this window is missing.'}</p> : null}</details>
    {sheet ? <Dialog open size="lg" className="map-watch-sheet" title={fr ? 'Observer la conversation' : 'Watch conversation'} onClose={() => setSheet(null)}><AgentWorkspace key={sheet.id} id={sheet.id} query="" pathFor={paths.agents} forceWatch at={sheet.at} /></Dialog> : null}
  </div>;
}
