import { useId, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n';
import { safeMediaUrl, type CardBlock, type CardMediaBlock, type InputRequest, type QuestionOption } from '../../shared/attention';
import type { CardContentBlock, DecisionReference } from '../../shared/decision-card';
import { useDecisionView, decisionPicked } from '../lib/decisionCard';
import { isObserver } from '../lib/uiTelemetry';
import { api } from '../api';
import { Link, paths, navigate } from '../router';
import { CardScenePanel } from './CardPreview';
import { SourceCiteChip, useSourcePeek } from './SourcePeekDrawer';
import { boardPeekRequest, filePeekRequest, type SourcePeekRequest } from '../../shared/source-peek';
import { Markdown } from './Markdown';

/** A card's content blocks. */
export function CardContent({ blocks }: { blocks: readonly CardBlock[]; request?: InputRequest }) {
  return <div className="card-content">{blocks.map((block, i) => <ContentBlock key={i} block={block} />)}</div>;
}
/** A Board-local video or image (Lot 2C). Any other address draws a short note instead, never the remote file. */
function MediaBlock({ block }: { block: CardMediaBlock }) {
  const { t } = useI18n(), fr = t.locale === 'fr';
  const src = safeMediaUrl(block.src), poster = block.poster === undefined ? undefined : safeMediaUrl(block.poster) ?? undefined;
  if (!src) return <p className="decision-media decision-media--refused" role="note">{fr ? 'Média non affiché : adresse hors du Board.' : 'Media not shown: not a Board address.'}</p>;
  return <figure className="decision-media" data-kind={block.mediaKind}>
    {block.mediaKind === 'video'
      ? <video src={src} poster={poster} controls playsInline preload="metadata" aria-label={block.caption ?? (fr ? 'Vidéo' : 'Video')} />
      : <img src={src} alt={block.caption ?? ''} loading="lazy" decoding="async" />}
    {block.caption && <figcaption>{block.caption}</figcaption>}
  </figure>;
}
function Excerpt({ text, highlight = [] }: { text: string; highlight?: number[] }) {
  return <pre className="decision-excerpt"><code>{text.split('\n').map((line,i) => <span key={i} data-highlight={highlight.includes(i+1)}>{line || ' '}{'\n'}</span>)}</code></pre>;
}
function ContentBlock({ block }: { block: CardBlock }) {
  if (block.type === 'media') return <MediaBlock block={block} />;
  if (block.type === 'text') return <Markdown text={block.text} />;
  if (block.type === 'code' || block.type === 'prompt') return <Excerpt text={block.text} highlight={block.highlight} />;
  if (block.type === 'samples') return <div className="decision-samples">{block.samples.map((sample,i) => <figure key={i}><figcaption>{sample.title}</figcaption><Excerpt {...sample} /></figure>)}</div>;
  if (block.type === 'table') return <table className="decision-data"><thead><tr>{block.columns.map((c,i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{block.rows.map((row,i) => <tr key={i}>{row.map((cell,j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table>;
  if (block.type === 'html') return <CardScenePanel still preview={{ today:{ html:block.html, caption:block.caption, height:block.height }, options:{} }} viewing={null} />;
  if (block.type === 'diagram') return <Diagram block={block} />;
  if (block.type === 'bars') return <figure className="decision-bars"><figcaption>{block.metric}</figcaption>{block.rows.map((row,i) => <div className="decision-bar" key={i}>
    <div><span>{row.label}</span><span>{row.value === null ? 'Not measured' : `${row.value}${row.worst !== undefined ? `–${row.worst}` : ''} ${block.unit}`}</span></div>
    <div className="decision-track" role="img" aria-label={`${row.label}: ${row.value === null ? 'not measured' : `${row.value}${row.worst ? ` to ${row.worst}` : ''} ${block.unit}`}; scale 0–${block.max} ${block.unit}`}>
      {row.worst !== undefined && <i className="decision-worst" style={{ width:`${100*row.worst/block.max}%` }} />}{row.value !== null && <i style={{ width:`${100*row.value/block.max}%` }} />}
    </div>
  </div>)}{block.evidence && <figcaption className="decision-evidence"><code>{block.evidence.command}</code> · {block.evidence.date}</figcaption>}</figure>;
  if (block.type === 'references') return <div className="decision-references">{block.items.map((ref,i) => <Reference key={i} reference={ref} />)}</div>;
  return null;
}
/** Map a decision reference (captured source, Board page, or external web/PDF URL) to a Source Peek overlay request. */
export function referencePeekRequest(r: Pick<DecisionReference, 'sourceId' | 'url' | 'title' | 'quote'>): SourcePeekRequest | null {
  const quote = r.quote?.trim() || undefined;
  if (r.url.startsWith('file:')) return filePeekRequest(r.url, quote);
  if (r.sourceId) return { kind: 'source', sourceId: r.sourceId, quote };
  const local = filePeekRequest(r.url, quote) ?? boardPeekRequest(r.url, quote);
  if (local) return local;
  if (/^https?:\/\//i.test(r.url)) return { kind: 'web', url: r.url, title: r.title, quote };
  return null;
}
function Reference({ reference: r }: { reference: DecisionReference }) {
  const { t } = useI18n(), fr = t.locale === 'fr';
  const [status, setStatus] = useState('');
  const sourcePeek = useSourcePeek();
  const peek = !isObserver() ? referencePeekRequest(r) : null;
  return <div>
    {sourcePeek.drawer}
    <div className="decision-reference__head">
      {r.url.startsWith('file:') ? <button type="button" className="decision-reference" disabled={!peek} onClick={() => { if (peek) sourcePeek.open(peek); }}>{r.title}</button>
        : r.sourceId || r.url.startsWith('/') ? <Link to={r.sourceId ? paths.source(r.sourceId) : r.url} className="decision-reference">{r.title}</Link> : <button type="button" className="decision-reference" disabled={isObserver() || status==='Saving…'} onClick={() => { setStatus('Saving…'); void api.captureSource(r.url).then(receipt=>navigate(paths.source(receipt.id)),()=>setStatus('Could not open this source. Try again.')); }}>{r.title}</button>}
      {peek && peek.kind !== 'file' && <SourceCiteChip request={peek} label={fr ? 'Aperçu sur place' : 'Peek source'} />}
    </div>
    <p>{r.note}</p>{r.quote && <blockquote>{r.quote}</blockquote>}<p className="decision-evidence">{r.author} · {r.checked}</p>
    {/^https?:/.test(r.url) && <button type="button" className="btn btn--ghost" disabled={isObserver() || status === 'Saving…' || status === 'Saved'} onClick={() => { setStatus('Saving…'); void api.captureSource(r.url).then(() => setStatus('Saved'), () => setStatus('Could not save. Try again.')); }}>Keep to learn</button>}{status && <span role="status">{status}</span>}
  </div>;
}
function Diagram({ block }: { block: Extract<CardContentBlock, { type:'diagram' }> }) {
  const arrow = useId().replaceAll(':','');
  const count = block.nodes.length, width = 480, height = count * 76 + 20;
  const pos = (id: string) => block.nodes.findIndex(n => n.id === id)*76+36;
  return <svg className="decision-diagram" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${block.nodes.map(n=>n.label).join(', ')}. ${block.edges.map(e=>`${block.nodes.find(n=>n.id===e.from)?.label} to ${block.nodes.find(n=>n.id===e.to)?.label}${e.maxLoops ? `; up to ${e.maxLoops} repeats` : ''}`).join('. ')}`}>
    <defs><marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="currentColor" /></marker></defs>
    {block.edges.map((edge,i) => { const from=pos(edge.from), to=pos(edge.to), loop=to<=from; return <g key={i}><path d={loop ? `M360 ${from} C440 ${from} 440 ${to} 360 ${to}` : `M240 ${from+24} L240 ${to-24}`} fill="none" stroke="currentColor" strokeWidth="2" markerEnd={`url(#${arrow})`} />{edge.maxLoops && <text x="400" y={(from+to)/2} textAnchor="middle">×{edge.maxLoops} max</text>}</g>; })}
    {block.nodes.map(node => <g key={node.id} data-state={node.state}><rect x="120" y={pos(node.id)-24} width="240" height="48" /><text x="240" y={pos(node.id)+6} textAnchor="middle">{node.label}</text>{node.state==='removed' && <path d={`M120 ${pos(node.id)} L360 ${pos(node.id)}`} stroke="currentColor" />}</g>)}
  </svg>;
}

/**
 * #463: the options side by side, as columns; one row per deciding dimension (a lens), the agent's view as the last row.
 * Lenses open across all options together. Everything never opens a sealed opinion. The agent's view is hidden first on
 * every card (Owner, 20/11); one button shows it, a second hides it.
 */
export function DecisionComparison({ request, options, chosen, onPick, disabled, sealed = false }: { request: InputRequest; options: QuestionOption[]; chosen: string | null; onPick:(id:string)=>void; disabled:boolean;
  /** Today keeps the agent's view hidden until the answer is committed (AnswerForm `hideRecommendations`): no row, no Reveal. */
  sealed?: boolean }) {
  const card = request.document!.decision!, view = useDecisionView(request);
  const { t } = useI18n(), fr = t.locale === 'fr', c = t.attention.card;
  const everything = view.open.length === card.lenses.length;
  const [open, setOpen] = useState(false);
  // The record keeps whether he asked for the view before he chose (`revealed`); the button can also hide it again.
  const toggle = () => { if (!open && !view.revealed) view.reveal(); setOpen(on => !on); };
  const shown = !sealed && open;
  const columns = { '--options': options.length } as CSSProperties;
  return <section className="decision-card" aria-label={fr ? 'Comparer les options' : 'Compare the options'}>
    <p className="decision-scenario">{card.scenario}</p>
    <div className="decision-mode"><button type="button" aria-pressed={!everything} onClick={() => view.all(false)}>Quiet</button><button type="button" aria-pressed={everything} onClick={() => view.all(true)}>Everything</button></div>
    <div className="decision-table-scroll">
      <div className="decision-table" role="table" aria-label={fr ? 'Options côte à côte' : 'Options side by side'} style={columns}>
        <div className="decision-row decision-row--head" role="row">
          <span className="decision-dim" role="columnheader"><span className="sr-only">{fr ? 'Dimension' : 'Dimension'}</span></span>
          <div className="decision-options" role="presentation">{options.map(option => <div key={option.id} role="columnheader">
            <button className="qopts__item" type="button" aria-pressed={chosen === option.id} disabled={disabled} onClick={() => { decisionPicked(request); onPick(option.id); }}>
              <span className="qopts__label">{option.label}</span>{option.consequence && <span className="qopts__line">{option.consequence}</span>}
            </button>
          </div>)}</div>
        </div>
        {card.lenses.map(lens => <div key={lens.id} className="decision-row decision-lens" role="row" data-lens={lens.id} data-kind={lens.kind}>
          <div className="decision-dim" role="rowheader">
            <button type="button" className="decision-lens__toggle" aria-expanded={view.open.includes(lens.id)} onClick={() => view.toggle(lens.id)}>{lens.title}</button>
            {request.clarifications?.at(-1)?.changed?.includes(`lens:${lens.id}`) && <aside className="inbox-added"><strong>Added after your question</strong><span>{request.clarifications.at(-1)?.text}</span></aside>}
          </div>
          <div className="decision-cells" role="presentation">{options.map(option => {
            const cell = lens.cells.find(c => c.optionId === option.id);
            return <div key={option.id} role="cell" data-selected={chosen ? chosen === option.id : option.id === options[0].id} data-chosen={chosen === option.id || undefined}><span className="decision-mobile-option">{option.label}</span>
              {!cell ? <span className="decision-count">{fr ? 'Non renseigné' : 'Not given'}</span> : view.open.includes(lens.id) ? <CardContent blocks={cell.blocks} /> : <span className="decision-count">{cell.summary}</span>}
            </div>;
          })}</div>
          {lens.kind === 'mechanism' && view.open.includes(lens.id) && card.timing && <div className="decision-timing"><CardContent blocks={[card.timing]} /></div>}
        </div>)}
        {!sealed && <div className="decision-row decision-agent" role="row" data-shown={shown}>
          <div className="decision-dim" role="rowheader"><button type="button" className="qopts__reveal" aria-expanded={shown} onClick={toggle}>{shown ? c.hideRecommendation : c.showRecommendation}</button></div>
          <div className="decision-cells" role="presentation">{options.map(option => <div key={option.id} role="cell" data-agent-pick={card.agentView.pick === option.id || undefined} data-chosen={chosen === option.id || undefined}>
            <span className="decision-mobile-option">{option.label}</span>
            {shown ? <p>{card.agentView.pick === option.id && <strong className="decision-agent__pick">{fr ? 'Son choix · ' : 'Its pick · '}</strong>}{card.agentView.options.find(o => o.optionId === option.id)?.text}</p>
              : <span className="decision-count">{fr ? 'Scellé' : 'Sealed'}</span>}
          </div>)}</div>
        </div>}
      </div>
    </div>
    {shown && <p className="decision-agent__line">You: {options.find(o => o.id === chosen)?.label ?? 'No choice yet'} · Agent: {options.find(o => o.id === card.agentView.pick)?.label}. {card.agentView.reason}</p>}
  </section>;
}
