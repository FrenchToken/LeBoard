import type { ReactNode } from 'react';
import { refTarget, type RefBlock, type RefTarget } from '../../shared/card-ref';
import type { HeadingBlock } from '../../shared/native-documents';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { bundleUrl, nativeDocumentOf } from '../lib/nativeDocument';
import { projectHomePath } from '../lib/projectHome';
import { useWork } from '../lib/work';
import { Link, paths } from '../router';
import { Markdown } from './Markdown';
import { PageFrame } from './PageFrame';
import { SourceCiteChip } from './SourcePeekDrawer';
import type { SourcePeekRequest } from '../../shared/source-peek';
import { TicketSide } from './InboxCardSide';

/*
 * #384: a card's context names a real object, and the Board draws the object itself: the page at its step, the
 * document section, the file lines, the CSV record, the project or the ticket. The agent copies nothing. The head is a
 * link: a click opens the object in the Board, and Back returns to the card (the draft is kept). The existing readers
 * draw each kind: the page frame, the native document blocks, the code excerpt, the CSV row, the project header and
 * the ticket summary.
 */
type Words = boolean;
const KIND: Record<RefTarget['kind'], [string, string]> = {
  'page-step': ['Page', 'Page'], document: ['Document', 'Document'], 'file-range': ['Fichier', 'File'],
  'table-row': ['Ligne', 'Row'], project: ['Projet', 'Project'], ticket: ['Ticket', 'Ticket'],
};

export function RefView({ block }: { block: RefBlock }) {
  const { t } = useI18n(), fr: Words = t.locale === 'fr';
  const target = refTarget(block);
  if ('error' in target) return <Frame kind={block.kind} words={fr} title={block.ref} href={null} state="missing" caption={block.caption}>{null}</Frame>;
  const props = { words: fr, caption: block.caption };
  switch (target.kind) {
    case 'page-step': return <PageStepRef target={target} {...props} />;
    case 'document': return <DocumentRef target={target} {...props} />;
    case 'file-range': return <FileRangeRef target={target} {...props} />;
    case 'table-row': return <TableRowRef target={target} {...props} />;
    case 'project': return <ProjectRef target={target} {...props} />;
    case 'ticket': return <TicketRef target={target} {...props} />;
  }
}

/** One frame for every kind: the kind and the object's title as a link, then the object at real size, then a caption. */
function Frame({ kind, words, title, href, state, caption, peek, children }: { kind: RefTarget['kind']; words: Words; title: string; href: string | null;
  state: 'loading' | 'missing' | 'ready'; caption?: string; /** Lot 2: the whole object in Source Peek, at the cited place. */ peek?: SourcePeekRequest | null; children: ReactNode }) {
  const label = KIND[kind][words ? 0 : 1];
  return <figure className="card-ref" data-kind={kind} data-state={state}>
    <header className="card-ref__head"><span className="card-ref__kind">{label}</span>
      {href && state === 'ready' ? <Link className="card-ref__open" to={href}>{title} <span aria-hidden="true">↗</span></Link> : <span className="card-ref__title">{title}</span>}
      {peek && state === 'ready' && <SourceCiteChip className="card-ref__peek" request={peek} label={words ? 'Aperçu complet' : 'Full preview'} />}</header>
    {state === 'loading' ? <p className="card-ref__status" role="status">{words ? 'Chargement…' : 'Loading…'}</p>
      : state === 'missing' ? <p className="card-ref__status" role="status">{words ? 'Introuvable : cet objet n’existe pas ou plus.' : 'Not found: this object does not exist, or no longer does.'}</p>
      : <div className="card-ref__body">{children}</div>}
    {caption && <figcaption className="card-ref__caption">{caption}</figcaption>}
  </figure>;
}

const stateOf = (resource: { data: unknown; error: unknown }) => resource.data ? 'ready' as const : resource.error ? 'missing' as const : 'loading' as const;

function PageStepRef({ target, words, caption }: { target: Extract<RefTarget, { kind: 'page-step' }>; words: Words; caption?: string }) {
  const page = useResource(`page:${target.page}`, (_, signal) => api.page(target.page, signal));
  // #395: a ref pinned to a version shows that version (the one the card asks about); without a pin, the newest.
  const pinned = target.version ?? null;
  const current = pinned === null ? page.data?.versions[0] : page.data?.versions.find(version => version.version === pinned);
  const newer = pinned !== null && !!page.data && page.data.latest.version > pinned;
  const fragment = target.step ? `#${target.step}` : '';
  const action = target.step ? { partId: target.step, step: target.step, serial: 1, scroll: false, center: true, outline: true } : null;
  // Lot 2D: the whole page in Source Peek, its cited step lit; « Ouvrir la page complète » stays inside the drawer.
  const peek: SourcePeekRequest = { kind: 'page', pageId: target.page, ...(pinned !== null ? { version: pinned } : {}), ...(target.step ? { section: target.step } : {}) };
  return <Frame kind="page-step" words={words} caption={caption} title={page.data?.title ?? target.page} state={page.data && !current?.contentUrl ? 'missing' : stateOf(page)}
    peek={peek} href={`${paths.artifacts(target.page, newer ? pinned : null)}${fragment}`}>
    {newer && <p className="card-ref__meta card-ref__version">{words ? `v${pinned} · une version plus récente existe` : `v${pinned} · a newer version exists`}
      {' · '}<Link to={`${paths.artifacts(target.page)}${fragment}`}>{words ? 'Ouvrir la dernière' : 'Open the newest'}</Link></p>}
    {current?.contentUrl && <div className="card-ref__page"><PageFrame src={current.contentUrl} title={page.data!.title} minHeight="240px" fitWidth
      live={{ parts: [], action, onTop: () => {} }} /></div>}
  </Frame>;
}

const PRIVATE_PLACEHOLDER = /^\[(?:Private content|Contenu priv[eé])\]$/i;

function DocumentRef({ target, words, caption }: { target: Extract<RefTarget, { kind: 'document' }>; words: Words; caption?: string }) {
  const detail = useResource(`artifact:${target.document}`, (_, signal) => api.artifact(target.document, null, signal));
  const doc = detail.data ? nativeDocumentOf(detail.data) : null;
  const rawBlocks = doc ? section(doc.blocks, target.section) : null;
  const missingSection = !!doc && target.section !== null && rawBlocks === null;
  const peek: SourcePeekRequest = { kind: 'artifact', id: target.document, ...(target.section ? { sectionId: target.section } : {}) };
  // Filter out bare `[Private content]` noise lines when real headings/excerpts exist, so the preview stays clean & scannable.
  const visibleBlocks = rawBlocks?.filter(block => {
    if ((block.type === 'text' || block.type === 'aside') && PRIVATE_PLACEHOLDER.test(block.markdown.trim())) return false;
    return true;
  }) ?? null;
  const allMasked = Boolean(rawBlocks && rawBlocks.length > 0 && visibleBlocks && visibleBlocks.length === 0);
  return <Frame kind="document" words={words} caption={caption} title={detail.data?.artifact.title ?? target.document} state={missingSection ? 'missing' : stateOf(detail)} peek={peek}
    href={`${paths.library(target.document)}${target.section ? `#s-${target.section}` : ''}`}>
    {detail.data && (visibleBlocks ? (allMasked
      ? <p className="card-ref__private-note">{words ? 'Document privé — ouvrez dans Library pour lire le contenu complet.' : 'Private document — open in Library to inspect full content.'}</p>
      : <div className="card-ref__doc">{visibleBlocks.map(block => block.type === 'heading' ? <p key={block.id} className="card-ref__heading">{block.text}</p>
        : block.type === 'text' || block.type === 'aside' ? <Markdown key={block.id} text={block.markdown} />
        : block.type === 'image' ? <img key={block.id} src={bundleUrl(detail.data!.contentBase, block.src) ?? undefined} alt={block.alt} />
        : <p key={block.id} className="card-ref__more">{words ? 'Section interactive dans le document complet' : 'Interactive section in full document'}</p>)}</div>)
      : <p>{detail.data.artifact.summary && !PRIVATE_PLACEHOLDER.test(detail.data.artifact.summary.trim()) ? detail.data.artifact.summary : (words ? 'Document lié disponible dans Library.' : 'Linked document available in Library.')}</p>)}
  </Frame>;
}

/** The blocks of one section: its heading, then every block until the next heading of the same or a higher level. */
function section<T extends { type: string; id: string }>(blocks: T[], id: string | null): T[] | null {
  if (!id) return blocks.slice(0, 6);
  const at = blocks.findIndex(block => block.id === id);
  if (at < 0) return null;
  const head = blocks[at] as unknown as HeadingBlock;
  const out = [blocks[at]];
  for (const block of blocks.slice(at + 1)) {
    if (head.type === 'heading' && block.type === 'heading' && (block as unknown as HeadingBlock).level <= head.level) break;
    if (head.type !== 'heading') break;
    out.push(block);
  }
  return out;
}

 
function FileRangeRef({ target, words, caption }: { target: Extract<RefTarget, { kind: 'file-range' }>; words: Words; caption?: string }) {
  const file = useResource(`file:${target.project}/${target.link}`, (_, signal) => api.projectFilePreview(target.project, target.link, signal));
  const all = file.data?.text?.split('\n') ?? null;
  const last = all ? Math.min(target.to, all.length) : 0;
  const empty = !!file.data && (!all || target.from > all.length);
  const start = Math.max(1, target.from - CONTEXT_LINES), end = all ? Math.min(all.length, last + CONTEXT_LINES) : 0;
  const peek: SourcePeekRequest | null = file.data?.path ? { kind: 'file', path: file.data.path, line: target.from, endLine: Math.max(target.from, last) } : null;
  return <Frame kind="file-range" words={words} caption={caption} title={file.data ? `${file.data.name} · ${target.from}–${last}` : target.link}
    state={empty ? 'missing' : stateOf(file)} peek={peek} href={projectHomePath({ id: target.project, slug: '' })}>
    {all && !empty && <pre className="card-ref__lines">{all.slice(start - 1, end).map((line, i) => {
      const n = start + i, inside = n >= target.from && n <= last;
      return <span key={n} className={inside ? 'is-in' : 'is-around'} data-line={n}><b aria-hidden="true">{n}</b>{line || ' '}{'\n'}</span>;
    })}</pre>}
  </Frame>;
}
const CONTEXT_LINES = 2;

/** The record where it lives: the table's real header, the row lit, the row before and after dimmed when they exist. */
function TableRowRef({ target, words, caption }: { target: Extract<RefTarget, { kind: 'table-row' }>; words: Words; caption?: string }) {
  const table = useResource(`csv:${target.project}/${target.link}`, (_, signal) => api.projectCsvTable(target.project, target.link, signal));
  const rows = table.data?.rows ?? [];
  const at = target.row - 1, row = rows[at] ?? null;
  const shown = row ? rows.slice(Math.max(0, at - 1), at + 2) : [];
  // Lot 2D: the whole table in Source Peek at this record (record `index` + 1 is its file line when no cell spans lines).
  const peek: SourcePeekRequest | null = table.data?.path && row ? { kind: 'file', path: table.data.path, line: row.index + 1 } : null;
  return <Frame kind="table-row" words={words} caption={caption} title={table.data ? `${table.data.name} · ${words ? 'ligne' : 'row'} ${target.row}` : target.link}
    state={table.data && !row ? 'missing' : stateOf(table)} peek={peek} href={projectHomePath({ id: target.project, slug: '' })}>
    {row && table.data && <div className="card-ref__table"><table>
      <thead><tr><th scope="col" aria-label={words ? 'Ligne' : 'Row'}>#</th>{table.data.columns.map((column, i) => <th key={i} scope="col">{column}</th>)}</tr></thead>
      <tbody>{shown.map(item => <tr key={item.index} className={item === row ? 'is-in' : 'is-around'} aria-current={item === row ? 'true' : undefined}>
        <th scope="row">{rows.indexOf(item) + 1}</th>{table.data!.columns.map((_, i) => <td key={i}>{item.cells[i] ?? ''}</td>)}</tr>)}</tbody>
    </table></div>}
  </Frame>;
}

function ProjectRef({ target, words, caption }: { target: Extract<RefTarget, { kind: 'project' }>; words: Words; caption?: string }) {
  const home = useResource(`project-home:${target.project}`, (_, signal) => api.workProjectHome(target.project, signal));
  const project = home.data?.project;
  const open = home.data?.tasks.filter(task => task.state !== 'done').length ?? 0;
  return <Frame kind="project" words={words} caption={caption} title={project?.title ?? target.project} state={stateOf(home)} href={project ? projectHomePath(project) : null}>
    {project && <>{project.description && <p>{project.description}</p>}
      <p className="card-ref__meta">{words ? `${open} tâche${open === 1 ? '' : 's'} ouverte${open === 1 ? '' : 's'} · ${home.data!.files.length} fichier${home.data!.files.length === 1 ? '' : 's'}`
        : `${open} open task${open === 1 ? '' : 's'} · ${home.data!.files.length} file${home.data!.files.length === 1 ? '' : 's'}`}</p></>}
  </Frame>;
}

function TicketRef({ target, words, caption }: { target: Extract<RefTarget, { kind: 'ticket' }>; words: Words; caption?: string }) {
  const { snapshot } = useWork();
  const tickets = snapshot?.tickets;
  const found = tickets?.find(item => item.ticket.id === target.ticket || (target.number !== null && item.ticket.number === target.number
    && (!target.repository || item.ticket.repository?.toLowerCase() === target.repository.toLowerCase()))) ?? null;
  return <Frame kind="ticket" words={words} caption={caption} title={found ? found.ticket.title : target.ticket} state={found ? 'ready' : tickets ? 'missing' : 'loading'}
    href={found ? paths.tickets(found.ticket.id) : null}>
    {found && <div className="inbox-side card-ref__ticket"><TicketSide ticket={found} words={words} /></div>}
  </Frame>;
}
