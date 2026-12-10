import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { File, FileText, Link2, MoreHorizontal, Plus, Search } from 'lucide-react';
import { useI18n } from '../i18n';
import { useUi } from '../state/ui';
import { useNow } from '../lib/hooks';
import { libraryEntries } from '../lib/artifactLibrary';
import { useCatalogue } from '../lib/catalogue';
import { fileParts, linkCandidates } from '../lib/projectHome';
import { daysBetween, parisDayOf } from '../../shared/work-board';
import { navigate } from '../router';
import { Markdown } from './Markdown';
import { ActionMenu, anchorOf, type Anchor } from './ChatControls';
import '../styles/doc-page.css';

/*
 * One page shape for a Work item and a local project (15/11): a title he can rename in place, a property block,
 * a Markdown body he edits in place, then sections. Every write names what it started from; a stale save keeps
 * his text and shows the saved one. An observer sees no edit control.
 */

/** The serif title. Click (or Enter) to rename in place; Enter or a click away saves; Esc cancels. */
export function DocTitle({ title, editable, onRename, className = '' }: { title: string; editable: boolean; onRename: (title: string) => Promise<boolean>; className?: string }) {
  const w = useI18n().t.workItem;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (draft !== null) { box.current?.focus(); box.current?.select(); } }, [draft !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    if (draft === null || busy) return;
    const next = draft.replace(/\s+/g, ' ').trim();
    if (!next || next === title) { setDraft(null); return; }
    setBusy(true);
    const ok = await onRename(next);
    setBusy(false);
    if (ok) setDraft(null);
  }
  if (draft !== null)
    return (
      <div className="doc-title-edit">
        <textarea ref={box} className={`doc__title doc__title--edit ${className}`} aria-label={w.title} value={draft} maxLength={180} rows={1} disabled={busy}
          onChange={event => setDraft(event.target.value.replace(/\n/g, ' '))}
          onBlur={() => void save()}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); void save(); }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null); }
          }} />
        <span className="doc-hint">{w.renameHint}</span>
      </div>
    );
  return editable
    // Still a heading for a screen reader; a click or Enter renames it in place.
    ? <h1 className={`doc__title is-editable ${className}`} tabIndex={0} title={w.renameHint}
      onClick={() => setDraft(title)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); setDraft(title); } }}>{title}</h1>
    : <h1 className={`doc__title ${className}`}>{title}</h1>;
}

/** Property rows: a muted name, then the value. */
export function DocProps({ rows }: { rows: { key: string; label: string; value: ReactNode }[] }) {
  return (
    <dl className="doc-props">
      {rows.map(row => (
        <div key={row.key} className="doc-props__row" data-prop={row.key}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type BodySave = { kind: 'saved' } | { kind: 'stale'; theirs: string; revision: string | number } | { kind: 'sync-failed' } | { kind: 'failed' };

/*
 * #358: the rich editor is its own chunk. It starts loading when an editable body shows, so a click opens it at once;
 * until it is there, the rendered body stays and the click waits for it.
 */
type RichModule = typeof import('./RichBody');
let richModule: RichModule | null = null;
let richLoading: Promise<RichModule | null> | null = null;
function loadRichModule(): Promise<RichModule | null> {
  richLoading ??= import('./RichBody').then(module => (richModule = module), () => { richLoading = null; return null; });
  return richLoading;
}

type BodyMode =
  | { kind: 'read' }
  | { kind: 'rich'; load: { doc: import('@tiptap/core').JSONContent; plan: import('../lib/richMarkdown').RichPlan }; at: { x: number; y: number } | null; reserve: number | null }
  | { kind: 'markdown'; why: string | null };

/**
 * The Markdown body. Read: rendered (headings, lists, tables, links). A click on the text (not on a link) edits it in
 * place as rich text, the caret where he clicked; the text saves as the Markdown it started from, changed only where he
 * typed. A body the editor cannot keep exactly opens in the Markdown box, with one line saying why. ⌘↵ or a click away
 * saves; Esc cancels. A save always sends the revision editing started from: a refresh in the background never moves it.
 */
export function DocBody<R extends string | number>({ body, revision, editable, max, onSave, onReload, repository = null }: {
  body: string; revision: R; editable: boolean; max: number;
  onSave: (text: string, revision: R) => Promise<BodySave>;
  onReload: () => void;
  /** The ticket's repository, for `#n` chips in the editor. */
  repository?: string | null;
}) {
  const { t } = useI18n(), w = t.workItem;
  const { notify } = useUi();
  const [mode, setMode] = useState<BodyMode>({ kind: 'read' });
  const [text, setText] = useState('');
  const [origin, setOrigin] = useState<{ revision: R; body: string } | null>(null);
  const [problem, setProblem] = useState<BodySave | null>(null);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const readBody = useRef<HTMLDivElement>(null);
  const rich = useRef<import('./RichBody').RichHandle | null>(null);
  const waiting = useRef(false);
  useEffect(() => { if (editable && !richModule) void loadRichModule(); }, [editable]);

  function open(at: { x: number; y: number } | null, module: RichModule | null) {
    setOrigin({ revision, body });
    setProblem(null);
    const load = module?.loadRich(body) ?? null;
    const reserve = readBody.current?.getBoundingClientRect().height ?? null;
    if (load?.ok) { setMode({ kind: 'rich', load: { doc: load.doc, plan: load.plan }, at, reserve }); return; }
    setText(body);
    setMode({ kind: 'markdown', why: w.markdownWhy[load ? load.reason : 'unavailable'] ?? null });
  }
  function start(at: { x: number; y: number } | null) {
    if (richModule) { open(at, richModule); return; }
    if (waiting.current) return;
    waiting.current = true;
    void loadRichModule().then(module => { waiting.current = false; open(at, module); });
  }
  function close() {
    setMode({ kind: 'read' });
    setText('');
    setOrigin(null);
    setProblem(null);
  }
  /** His text now: the editor's Markdown, or the Markdown box. */
  const current = () => (mode.kind === 'rich' ? rich.current?.markdown() ?? origin?.body ?? '' : text);
  async function save() {
    if (mode.kind === 'read' || saving || !origin) return;
    const stale = problem?.kind === 'stale' ? problem : null;
    const mine = current();
    if (!stale && mine === origin.body) { close(); return; }
    if (mine.length > max) { setProblem({ kind: 'failed' }); return; }
    setSaving(true);
    try {
      const result = await onSave(mine, (stale?.revision ?? origin.revision) as R);
      if (result.kind === 'saved') close();
      else setProblem(result);
    } finally {
      setSaving(false);
    }
  }
  function leave(related: EventTarget | null) {
    // A click on "reload", "Retry" or "Copy my text" is not a click away; a stale or failed text saves only on ⌘↵.
    if (problem || (related instanceof Node && box.current?.contains(related))) return;
    void save();
  }
  // The editor's callbacks read the latest state through this ref.
  const events = useRef({ save: () => {}, cancel: () => {}, blur: (_: EventTarget | null) => {}, refuse: () => {} });
  events.current = {
    save: () => void save(),
    cancel: close,
    blur: leave,
    refuse: () => { setText(origin?.body ?? body); setMode({ kind: 'markdown', why: w.markdownWhy.unsupported }); },
  };

  if (mode.kind === 'read') {
    const empty = !body.trim();
    if (!editable) return <div className="doc-body doc-body--read">{empty ? <p className="doc-body__empty">{w.bodyEmptyRead}</p> : <Markdown text={body} className="md--reading doc-body__md" />}</div>;
    return (
      // Not a button: the headings, lists and tables stay readable as they are. A click or Enter edits.
      <div ref={readBody} className={`doc-body${empty ? ' is-empty' : ''}`} tabIndex={0} data-editable="true" title={w.editBody} data-body-revision={String(revision)}
        onClick={event => {
          // A link, a copy button or a selection inside the body never starts editing.
          if ((event.target as HTMLElement).closest('a,button,input,summary') || window.getSelection()?.toString()) return;
          start(empty ? null : { x: event.clientX, y: event.clientY });
        }}
        onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget) { event.preventDefault(); start(null); } }}>
        {empty ? <p className="doc-body__empty">{w.bodyEmpty}</p> : <Markdown text={body} className="md--reading doc-body__md" />}
      </div>
    );
  }
  const stale = problem?.kind === 'stale' ? problem : null;
  const Rich = richModule?.default;
  return (
    <div className={`doc-edit doc-edit--${mode.kind}`} ref={box} data-stale={stale ? 'true' : undefined} data-body-revision={String(origin?.revision ?? revision)}>
      {mode.kind === 'rich' && Rich ? (
        <div className="doc-body doc-body--rich" data-saving={saving ? 'true' : undefined}>
          <Rich load={mode.load} body={origin?.body ?? body} at={mode.at} reserve={mode.reserve} label={w.bodyRichLabel} placeholder={w.bodyEmpty} disabled={saving}
            repository={repository} handle={rich} events={events} />
        </div>
      ) : (
        <>
          {mode.kind === 'markdown' && mode.why && <p className="doc-edit__why">{w.markdownBecause(mode.why)}</p>}
          <textarea className="doc-edit__box" aria-label={w.bodyLabel} autoFocus value={text} maxLength={max} disabled={saving} spellCheck
            onFocus={event => { const end = event.currentTarget.value.length; if (event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0) event.currentTarget.setSelectionRange(end, end); }}
            onChange={event => setText(event.target.value)}
            onBlur={event => leave(event.relatedTarget)}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); }
              else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
            }} />
        </>
      )}
      {stale ? (
        <div className="doc-stale" role="status">
          <div className="doc-stale__line"><span className="dot" aria-hidden="true" />{w.stale}{' '}
            <button type="button" onClick={() => { close(); onReload(); }}>{w.reload}</button></div>
          <div className="doc-stale__other"><small>{w.savedNow}</small>
            {stale.theirs.trim() ? <Markdown text={stale.theirs} className="md--reading doc-body__md" /> : <p className="doc-body__empty">{w.bodyEmptyRead}</p>}</div>
          <div className="doc-stale__acts">
            <button type="button" className="doc-btn" onClick={() => void navigator.clipboard?.writeText(current()).then(() => notify({ tone: 'success', title: t.common.copied }), () => {})}>{w.copyMine}</button>
          </div>
        </div>
      ) : problem ? (
        <div className="doc-sync" role="alert">
          {problem.kind === 'sync-failed' ? w.syncFailed : w.saveFailed}{' '}
          <button type="button" onClick={() => void save()}>{w.retry}</button>
        </div>
      ) : (
        <div className="doc-hint doc-edit__hint">
          <span><kbd>⌘↵</kbd> {w.bodyHintSave}</span>
          <span><kbd>Esc</kbd> {w.bodyHintCancel}</span>
          <span className="doc-edit__format">{mode.kind === 'rich' ? w.bodyHintRich : w.bodyHintFormat}</span>
        </div>
      )}
    </div>
  );
}

/** A section heading with its count and an optional quiet + button. */
export function DocSection({ id, title, count, addLabel, onAdd, children }: { id: string; title: string; count?: ReactNode; addLabel?: string; onAdd?: () => void; children: ReactNode }) {
  return (
    <section className="doc-sec" aria-label={title} data-section={id}>
      <h2 className="doc-sec__h">
        {title}
        {count !== undefined && <span className="doc-sec__n">{count}</span>}
        {onAdd && addLabel && <button type="button" className="doc-icon" aria-label={addLabel} title={addLabel} onClick={onAdd}><Plus size={17} aria-hidden="true" /></button>}
      </h2>
      {children}
    </section>
  );
}

/** One quiet row: an icon, a title, metadata at the end, and an optional ⋯ menu. */
export function DocRow({ icon, title, href, meta, menu, data }: { icon: ReactNode; title: ReactNode; href?: string; meta?: ReactNode; menu?: { label: string; remove: string; onRemove: () => void }; data?: Record<string, string> }) {
  return (
    <div className="doc-row" {...Object.fromEntries(Object.entries(data ?? {}).map(([key, value]) => [`data-${key}`, value]))}>
      <span className="doc-row__icon" aria-hidden="true">{icon}</span>
      {href ? <a className="doc-row__t" href={href} onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || /^https?:/.test(href)) return;
        event.preventDefault(); navigate(href);
      }} {...(/^https?:/.test(href) ? { target: '_blank', rel: 'noreferrer' } : {})}>{title}</a> : <span className="doc-row__t">{title}</span>}
      {meta !== undefined && <span className="doc-row__m">{meta}</span>}
      {menu && <RowMenu {...menu} />}
    </div>
  );
}

function RowMenu({ label, remove, onRemove }: { label: string; remove: string; onRemove: () => void }) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" className="doc-icon doc-row__more" aria-label={label} aria-haspopup="menu" aria-expanded={!!anchor}
        onClick={event => { event.preventDefault(); event.stopPropagation(); setAnchor(anchorOf(event.currentTarget)); }}>
        <MoreHorizontal size={16} />
      </button>
      {anchor && <ActionMenu anchor={anchor} label={label} entries={[{ kind: 'item', key: 'remove', label: remove, onSelect: onRemove }]}
        onClose={returnFocus => { setAnchor(null); if (returnFocus) button.current?.focus(); }} />}
    </>
  );
}

export const FileIcon = () => <File size={17} />;
export const PageIcon = () => <FileText size={17} />;
export const UrlIcon = () => <Link2 size={17} />;

/** "Updated today" or "Updated 12 Nov". */
export function useUpdatedWord() {
  const { t, f } = useI18n();
  const now = new Date(useNow()).toISOString();
  return (at: string) => {
    const distance = daysBetween(parisDayOf(at), parisDayOf(now));
    return t.workPage.projectHome.updated(distance === 0 ? t.workPage.today.toLowerCase() : f.shortDay(parisDayOf(at)));
  };
}

/** A file row's name and short folder; Copy path keeps the exact absolute path. */
export function fileRowParts(path: string) {
  return fileParts(path);
}

/** "Link a page": a search over Library pages by title. A page already linked says "Linked". */
export function LinkPagePicker({ linked, onLink, onClose }: { linked: ReadonlySet<string>; onLink: (id: string) => Promise<void>; onClose: () => void }) {
  const { t } = useI18n(), h = t.workPage.projectHome;
  const catalogue = useCatalogue();
  const updated = useUpdatedWord();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pages = useMemo(() => libraryEntries(catalogue.data?.entries ?? []).filter(entry => entry.store === 'page').map(entry => ({ id: entry.id, title: entry.title, at: entry.at })), [catalogue.data]);
  const results = linkCandidates(pages, query, new Set(linked));
  useEffect(() => setCursor(0), [query]);
  function link(id: string) {
    if (linked.has(id) || busy) return;
    setBusy(true); setFailed(false);
    onLink(id).then(onClose, () => { setBusy(false); setFailed(true); });
  }
  return (
    <div className="doc-pop" aria-busy={busy}>
      <label className="doc-pop__search">
        <Search size={17} aria-hidden="true" />
        <input autoFocus aria-label={h.searchPages} placeholder={h.searchPages} value={query} role="combobox" aria-expanded="true" aria-controls="doc-link-results"
          aria-activedescendant={results[cursor] ? `doc-link-${results[cursor].id}` : undefined}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setCursor(at => Math.max(0, Math.min(results.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))); }
            else if (event.key === 'Enter') { event.preventDefault(); if (results[cursor]) link(results[cursor].id); }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
          }} />
      </label>
      <div className="doc-pop__label">{h.libraryPages}</div>
      <div id="doc-link-results" role="listbox" aria-label={h.libraryPages}>
        {catalogue.failure ? <p role="alert">{h.failed} <button type="button" className="doc-btn" onClick={catalogue.reload}>{t.workPage.retry}</button></p>
          : !catalogue.data && <div className="doc-pop__label">{t.common.loading}</div>}
        {catalogue.data && !results.length && <div className="doc-pop__label">{h.noMatch}</div>}
        {results.map((page, at) => (
          <div key={page.id} id={`doc-link-${page.id}`} role="option" aria-selected={at === cursor} aria-disabled={page.linked}
            className={`doc-pop__row${at === cursor ? ' is-on' : ''}`} onPointerEnter={() => setCursor(at)} onClick={() => link(page.id)}>
            <FileText size={17} aria-hidden="true" />
            <span>{page.parts.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}</span>
            <small>{page.linked ? `${updated(page.at)} · ${h.linked}` : updated(page.at)}</small>
          </div>
        ))}
      </div>
      {failed && <p role="alert">{t.workPage.writeFailed}</p>}
    </div>
  );
}

/** "Add a file path": an absolute path only. The Board never reads the file. */
export function AddFilePath({ onAdd }: { onAdd: (path: string) => Promise<'ok' | 'relative' | 'failed'> }) {
  const { t } = useI18n(), h = t.workPage.projectHome;
  const [path, setPath] = useState('');
  const [error, setError] = useState<'relative' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  async function add() {
    const value = path.trim();
    if (!value || busy) return;
    if (!value.startsWith('/')) { setError('relative'); return; }
    setBusy(true); setError(null);
    const result = await onAdd(value);
    setBusy(false);
    if (result !== 'ok') setError(result);
  }
  return (
    <form className="doc-form" onSubmit={event => { event.preventDefault(); void add(); }}>
      <label>{h.addFile}
        <input autoFocus value={path} placeholder={h.filePlaceholder} spellCheck={false} disabled={busy} onChange={event => { setPath(event.target.value); setError(null); }} />
      </label>
      {error && <p role="alert">{error === 'relative' ? h.pathRelative : t.workPage.writeFailed}</p>}
      <button className="doc-btn doc-btn--primary" type="submit" disabled={busy || !path.trim()}>{h.save}</button>
    </form>
  );
}
