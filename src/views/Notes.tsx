import { displayPreferences } from '../lib/displayPreferences';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CalendarDays, ListChecks, MessageSquarePlus, MessagesSquare, Search, SlidersHorizontal, SquarePen, Trash2 } from 'lucide-react';
import { NOTE_CONTEXT } from '../../shared/page-notes';
import { noteChanged, type Note, type NoteConsolidation, type NotesSnapshot } from '../../shared/notes';
import { api, ApiFailure } from '../api';
import { failureText, useI18n, type Messages } from '../i18n';
import { ASSISTANT_PANEL } from '../lib/features';
import { useNow, useResource } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import { registerPendingWrites, trackPendingWrite } from '../lib/pendingWrites';
import { Link, navigate, paths } from '../router';
import { companionStore } from '../state/companion';
import { useUi } from '../state/ui';
import '../styles/notes.css';
import { ColumnLayout, NarrowFoldButton } from '../components/ColumnLayout';
import { columnStore, useFolded } from '../lib/columns';
import { useViewportWidth } from '../lib/dockLayout';
import { WorkNoteLines } from '../components/WorkNoteLines';
import { WikilinkPlainText, WikilinkTextareaMenu } from '../components/WikilinkTextareaMenu';
import { LocalKnowledgeGraph } from '../components/KnowledgeGraphView';
import { NotesMargin, SelectionBar, useNotes } from '../components/PageNotes';
import { textareaSelection } from '../lib/textareaSelection';
import { noteReadingSelection } from '../lib/noteReadingSelection';
import { Floating, anchorOf, type Anchor } from '../components/ChatControls';
import { Segmented, Toolbar, morph } from '../components/System';
import { useShape } from '../lib/display';

/** Owner asked for an Opus agent to consolidate his notes. */
const CONSOLIDATOR = { provider: 'claude', model: 'claude-opus-5-5' } as const;
const SAVE_DELAY_MS = 600;
const WIDE = '(min-width: 761px)';

const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean);

/** With the assistant panel hidden, the chat opens on its native page, known once its turn has started: read the list first. */
async function openConversation(id: string) {
  if (!ASSISTANT_PANEL) await companionStore.refreshSnapshot();
  companionStore.openChat(id);
}

type Flush = () => Promise<Note | null>;
type PageWidth = 'narrow' | 'medium' | 'wide';
type ListStyle = 'previews' | 'titles';
const DISPLAY_KEY = 'master-board:notes-display';
function readDisplay(): { width: PageWidth; list: ListStyle } {
  try {
    const saved = JSON.parse(displayPreferences.getItem(DISPLAY_KEY) ?? '{}');
    return { width: ['narrow', 'medium', 'wide'].includes(saved?.width) ? saved.width : 'wide', list: saved?.list === 'titles' ? 'titles' : 'previews' };
  } catch { return { width: 'wide', list: 'previews' }; }
}

function NotesDisplay({ width, list, onChange }: { width: PageWidth; list: ListStyle; onChange: (value: ReturnType<typeof readDisplay>) => void }) {
  const { t } = useI18n();
  const N = t.notes;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [shape, setShape] = useShape();
  const folded = useFolded('notes');
  const close = useCallback((focus: boolean) => { setAnchor(null); if (focus) button.current?.focus(); }, []);
  return <>
    <button ref={button} type="button" className="icon-btn" aria-label={N.display} title={N.display} aria-haspopup="dialog" aria-expanded={anchor !== null}
      onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}><SlidersHorizontal size={17} aria-hidden="true" /></button>
    {anchor && createPortal(<Floating anchor={anchor} label={N.display} role="dialog" className="system-menu notes-display" onClose={close}>
      <div><h2>{N.pageWidth}</h2><Segmented label={N.pageWidth} value={width} onChange={width => onChange({ width, list })}
        options={(['narrow', 'medium', 'wide'] as const).map(value => ({ value, label: N[value] }))} /></div>
      <div><h2>{N.list}</h2><Segmented label={N.list} value={folded ? 'hidden' : list} onChange={value => {
        if (value === 'hidden') morph(() => columnStore.setFolded('notes', true));
        else { columnStore.setFolded('notes', false); onChange({ width, list: value }); }
      }} options={[{ value: 'previews', label: N.previews }, { value: 'titles', label: N.titles }, { value: 'hidden', label: N.hidden }]} /></div>
      <div><h2>{t.display.style}</h2><Segmented label={t.display.style} value={shape} onChange={setShape}
        options={[{ value: 'square', label: t.display.gentle }, { value: 'sharp', label: t.display.sharp }, { value: 'soft', label: t.display.soft }]} /></div>
    </Floating>, document.body)}
  </>;
}

export function NotesView({ id }: { id: string | null }) {
  const { t } = useI18n();
  const N = t.notes;
  const { notify } = useUi();
  const data = useResource('notes', (_, signal) => api.notes(signal));
  const [snapshot, setSnapshot] = useState<NotesSnapshot | null>(null);
  const latest = useRef<NotesSnapshot | null>(null);
  const [query, setQuery] = useState('');
  const [display, setDisplay] = useState(readDisplay);
  const changeDisplay = useCallback((value: ReturnType<typeof readDisplay>) => {
    try { displayPreferences.setItem(DISPLAY_KEY, JSON.stringify(value)); } catch { /* This window still works without storage. */ }
    morph(() => setDisplay(value));
  }, []);
  const folded = useFolded('notes');
  const narrow = useViewportWidth() <= 860;
  // A failed consolidation reloads the notes: a new epoch remounts the editor on the server's version. A save conflict
  // never does: the editor keeps the typed text until Keep mine / Use theirs.
  const [epoch, setEpoch] = useState(0);
  const flush = useRef<Flush | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);

  const replace = useCallback((update: (current: NotesSnapshot) => NotesSnapshot) => {
    setSnapshot(current => { const next = current ? update(current) : current; latest.current = next; return next; });
  }, []);
  useEffect(() => { if (data.data) { latest.current = data.data; setSnapshot(data.data); } }, [data.data]);
  const reload = useCallback(() => { setEpoch(value => value + 1); data.reload(); }, [data.reload]);

  const notes = snapshot?.notes ?? [];
  const selected = notes.find(note => note.id === id) ?? null;
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle ? notes.filter(note => note.text.toLocaleLowerCase().includes(needle)) : notes;
  }, [notes, query]);
  const waiting = notes.filter(noteChanged);

  // On a wide screen the most recent note opens, as in a notes app; on a phone the list comes first.
  useEffect(() => {
    if (!snapshot || selected || !window.matchMedia(WIDE).matches) return;
    if (snapshot.notes[0]) navigate(paths.notes(snapshot.notes[0].id), { replace: true });
    else if (id) navigate(paths.notes(), { replace: true });
  }, [snapshot, selected, id]);

  const saved = useCallback((note: Note) => replace(current => ({ ...current, notes: [note, ...current.notes.filter(n => n.id !== note.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) })), [replace]);
  const deleted = useCallback((noteId: string) => replace(current => ({ ...current, notes: current.notes.filter(n => n.id !== noteId) })), [replace]);

  const create = async () => {
    await flush.current?.();
    try {
      const note = await api.noteCreate({ requestId: requestId(), text: '' });
      saved(note);
      setQuery('');
      navigate(paths.notes(note.id));
    } catch (failure) {
      notify({ tone: 'danger', title: m => m.notes.saveFailed, detail: failure instanceof ApiFailure ? failureText(failure, t) : String(failure) });
    }
  };

  const consolidate = async () => {
    if (sending) return;
    setSending(true); setSendError(null);
    try {
      await flush.current?.();
      const ready = (latest.current?.notes ?? []).filter(noteChanged).map(note => ({ id: note.id, revision: note.revision }));
      if (!ready.length) return;
      // The same notes retried keep their request ID, so a lost response never starts a second conversation.
      const key = JSON.stringify(ready);
      if (attempt.current?.key !== key) attempt.current = { key, id: requestId() };
      const receipt = await api.notesConsolidate({ requestId: attempt.current.id, notes: ready, ...CONSOLIDATOR });
      attempt.current = null;
      const sent = new Map(receipt.consolidation.notes.map(note => [note.id, note.revision]));
      replace(current => ({
        notes: current.notes.map(note => sent.has(note.id) ? { ...note, consolidatedRevision: sent.get(note.id)!, consolidationId: receipt.consolidation.id } : note),
        consolidations: [receipt.consolidation, ...current.consolidations.filter(c => c.id !== receipt.consolidation.id)],
      }));
      const conversationId = receipt.consolidation.conversationId;
      notify({ tone: 'success', title: m => m.notes.sentTitle, detail: m => m.notes.sentText,
        ...(conversationId ? { action: { label: (m: Messages) => m.notes.openChat, run: () => void openConversation(conversationId) } } : {}) });
      if (conversationId && ASSISTANT_PANEL) companionStore.openChat(conversationId);
    } catch (failure) {
      const apiFailure = failure instanceof ApiFailure ? failure : null;
      if (apiFailure?.code === 'NOTES_TOO_LONG') setSendError(N.tooLong);
      else if (apiFailure?.code?.startsWith('NOTE_')) { setSendError(N.conflict); reload(); }
      else setSendError(apiFailure ? failureText(apiFailure, t) : String(failure));
    } finally { setSending(false); }
  };

  const displayButton = <NotesDisplay {...display} onChange={changeDisplay} />;
  const tools = <>
    <button type="button" className="icon-btn notes-editor__new" aria-label={N.newNote} title={N.newNote} onClick={() => void create()}><SquarePen size={17} aria-hidden="true" /></button>
    <button type="button" className="btn btn--ghost notes-consolidate" disabled={!waiting.length || sending} title={N.consolidateCount(waiting.length)} onClick={() => void consolidate()}>
      {sending ? N.consolidating : N.consolidate}{waiting.length > 0 && <span>{waiting.length}</span>}
    </button>
    {displayButton}
  </>;

  if (!snapshot) {
    return (
      <ColumnLayout column="notes" className="view notes-app" side={<aside className="notes-list" aria-label={N.list}><h1 className="notes-list__head">{N.title}</h1></aside>}>
        {data.error && (
          <div className="calm notes-app__failure" role="alert">
            <span>{N.loadFailed} {failureText(data.error, t)}</span>
            <button type="button" className="btn btn--sm" onClick={data.reload}>{N.retry}</button>
          </div>
        )}
      </ColumnLayout>
    );
  }

  return (
    <ColumnLayout column="notes" className={`view notes-app notes-width--${display.width} notes-list--${display.list}${selected ? ' has-note' : ''}${narrow && folded ? ' is-folded' : ''}`} side={
      <aside id="notes-list" className="notes-list" aria-label={N.list}>
        <div className="notes-list__head" data-guide-id="notes-header">
          <NarrowFoldButton column="notes" controls="notes-list" className="notes-list__fold" />
          <h1 className="notes-list__title">{N.title}</h1>
          <span className="notes-list__display">{displayButton}</span>
          {notes.length > 0 && <button type="button" data-guide-id="new-note" className="icon-btn" title={N.newNote} aria-label={N.newNote} onClick={() => void create()}><SquarePen size={17} aria-hidden="true" /></button>}
        </div>
        <label className="notes-list__search">
          <Search size={14} aria-hidden="true" />
          <input type="search" data-view-search data-guide-id="notes-search" value={query} placeholder={N.search} aria-label={N.search} onChange={event => setQuery(event.target.value)} />
          <kbd aria-hidden="true">/</kbd>
        </label>
        <ul className="notes-list__items" onKeyDown={event => {
          if (!['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
          const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a')];
          const at = links.indexOf(document.activeElement as HTMLAnchorElement);
          const next = links[Math.max(0, Math.min(links.length - 1, at + (event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1)))];
          if (next) { event.preventDefault(); event.stopPropagation(); next.focus(); next.scrollIntoView({ block: 'nearest' }); }
        }}>
          {shown.map(note => <NoteRow key={note.id} note={note} current={note.id === selected?.id} />)}
        </ul>
        {notes.length === 0 && (
          <div className="notes-list__empty">
            <p className="notes-list__empty-title">{N.empty}</p>
            <button type="button" data-guide-id="new-note" className="btn btn--primary btn--sm" onClick={() => void create()}>{N.newNote}</button>
          </div>
        )}
        {notes.length > 0 && shown.length === 0 && <p className="notes-list__none">{N.noMatch}</p>}
      </aside>}>
      <section className="notes-editor" aria-label={N.editor}>
        {sendError && <p className="notes-list__error" role="alert">{sendError}</p>}
        {selected
          ? <Editor key={`${selected.id}:${epoch}`} note={selected} consolidations={snapshot.consolidations} flushRef={flush} onSaved={saved} onDeleted={deleted} tools={tools} />
          : <div className="notes-editor__blank"><div className="notes-editor__bar"><Toolbar>{tools}</Toolbar></div></div>}
      </section>
    </ColumnLayout>
  );
}

function NoteRow({ note, current }: { note: Note; current: boolean }) {
  const { t, f } = useI18n();
  const N = t.notes;
  const now = useNow();
  const [title, preview] = lines(note.text);
  return (
    <li>
      <Link to={paths.notes(note.id)} className={`notes-row${current ? ' is-current' : ''}`} aria-current={current ? 'page' : undefined}>
        <span className="notes-row__title">{title ?? N.untitled}</span>
        <span className="notes-row__line">
          <span className="notes-row__when">{f.shortTime(note.updatedAt, now)}</span>
          <span className="notes-row__preview">{preview ?? N.noText}</span>
        </span>
        {noteChanged(note) && <span className="sr-only">{N.changed}</span>}
      </Link>
    </li>
  );
}

type SaveState = 'saved' | 'saving' | 'failed' | 'conflict';

function Editor({ note, consolidations, flushRef, onSaved, onDeleted, tools }: {
  note: Note; consolidations: NoteConsolidation[]; flushRef: MutableRefObject<Flush | null>;
  onSaved: (note: Note) => void; onDeleted: (id: string) => void;
  tools: ReactNode;
}) {
  const { t, f } = useI18n();
  const N = t.notes;
  const now = useNow();
  const comments = useNotes({ store: 'note', id: note.id, pageVersion: note.revision });
  const [text, setText] = useState(note.text);
  const [state, setState] = useState<SaveState>('saved');
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  // `conflict`: the server refused a save (changed or deleted elsewhere). The typed text stays here, unsaved, until
  // he chooses Keep mine or Use theirs; nothing is sent meanwhile and leaving is held (src/lib/pendingWrites.ts).
  const current = useRef({ text: note.text, saved: note, inflight: null as Promise<void> | null, timer: undefined as number | undefined, stopped: false,
    conflict: null as null | 'changed' | 'deleted' });
  const area = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  const reading = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  // Callbacks from the parent change identity on every render; the editor's lifetime effects must not.
  const parent = useRef({ onSaved, onDeleted });
  parent.current = { onSaved, onDeleted };

  // One save at a time, always from the revision the last save returned.
  const save = useCallback(async (): Promise<void> => {
    const c = current.current;
    if (c.inflight) { await c.inflight; return save(); }
    if (c.stopped || c.conflict || c.text === c.saved.text) return;
    const sending = c.text;
    setState('saving');
    c.inflight = api.noteUpdate(note.id, { expectedRevision: c.saved.revision, text: sending }).then(next => {
      c.saved = next;
      parent.current.onSaved(next);
      setState(c.text === sending ? 'saved' : 'saving');
    }).catch(failure => {
      if (failure instanceof ApiFailure && (failure.code === 'NOTE_REVISION_CONFLICT' || failure.code === 'NOTE_NOT_FOUND')) {
        c.conflict = failure.code === 'NOTE_NOT_FOUND' ? 'deleted' : 'changed'; setState('conflict');
      } else setState('failed');
    }).finally(() => { c.inflight = null; });
    await c.inflight;
  }, [note.id]);

  const flush = useCallback<Flush>(async () => {
    const c = current.current;
    window.clearTimeout(c.timer); c.timer = undefined;
    await save();
    return c.saved;
  }, [save]);

  /** Keep mine: the typed text goes over the newer revision (or into a new note if this one was deleted). */
  const keepMine = useCallback(async (): Promise<boolean> => {
    const c = current.current;
    if (!c.conflict) return true;
    try {
      const latest = (await api.notes()).notes.find(n => n.id === note.id);
      if (c.conflict === 'deleted' || !latest) {
        const copy = await api.noteCreate({ requestId: requestId(), text: c.text });
        c.conflict = null; c.stopped = true; c.saved = { ...c.saved, text: c.text };
        parent.current.onDeleted(note.id); parent.current.onSaved(copy); setState('saved');
        return true;
      }
      c.conflict = null; c.saved = latest; parent.current.onSaved(latest);
      await save();
      return !c.conflict && c.text === c.saved.text;
    } catch { setState(c.conflict ? 'conflict' : 'failed'); return false; }
  }, [note.id, save]);

  /** Use theirs: the typed text is dropped and the server's version is shown. */
  const useTheirs = useCallback(async (): Promise<boolean> => {
    const c = current.current;
    if (!c.conflict) return true;
    try {
      const latest = (await api.notes()).notes.find(n => n.id === note.id);
      window.clearTimeout(c.timer); c.timer = undefined;
      if (c.conflict === 'deleted' || !latest) { c.conflict = null; c.stopped = true; parent.current.onDeleted(note.id); return true; }
      c.conflict = null; c.saved = latest; c.text = latest.text; setText(latest.text); parent.current.onSaved(latest); setState('saved');
      return true;
    } catch { return false; }
  }, [note.id]);
  const resolve = useRef({ keepMine, useTheirs });
  resolve.current = { keepMine, useTheirs };

  useEffect(() => {
    flushRef.current = flush;
    if (!current.current.text) title.current?.focus();
    // A reload the Board starts itself (new build, stale chunk) waits for this: saved means the typed text is on the server.
    // Dirty: typed text the server does not have (a save waiting, on its way, or failed). Leaving waits for it.
    // A conflict is unsaved too: the server has another text.
    const unsaved = () => { const c = current.current; return !c.stopped && (c.conflict !== null || c.text !== c.saved.text); };
    const unregister = registerPendingWrites({
      dirty: unsaved, flush: async () => { await flush(); return !unsaved(); },
      conflict: () => current.current.conflict ? { keepMine: () => resolve.current.keepMine(), useTheirs: () => resolve.current.useTheirs() } : null,
    });
    return () => {
      unregister();
      if (flushRef.current === flush) flushRef.current = null;
      // Leaving the note saves it; a note left empty is not kept. A reload started meanwhile waits for this save.
      void trackPendingWrite(flush().then(last => {
        const c = current.current;
        if (last && !c.stopped && !c.text.trim()) {
          void api.noteDelete(last.id, { expectedRevision: last.revision }).then(() => parent.current.onDeleted(last.id), () => undefined);
        }
        return c.stopped || (!c.conflict && c.text === c.saved.text);
      }));
    };
  }, [flush, flushRef]);

  useEffect(() => {
    if (!confirm) return;
    const timer = window.setTimeout(() => setConfirm(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirm]);

  const change = (value: string) => {
    const c = current.current;
    c.text = value;
    setText(value);
    if (c.conflict) return; // Kept here; nothing is sent until he chooses.
    setState('saving');
    window.clearTimeout(c.timer);
    c.timer = window.setTimeout(() => { c.timer = undefined; void save(); }, SAVE_DELAY_MS);
  };

  const remove = async () => {
    if (!confirm) { setConfirm(true); return; }
    const c = current.current;
    window.clearTimeout(c.timer); c.timer = undefined;
    if (c.inflight) await c.inflight;
    c.stopped = true;
    try {
      await api.noteDelete(note.id, { expectedRevision: c.saved.revision });
      parent.current.onDeleted(note.id);
      navigate(paths.notes(), { replace: true });
    } catch { c.stopped = false; setConfirm(false); setState('failed'); }
  };

  const sentWith = note.consolidationId ? consolidations.find(c => c.id === note.consolidationId) ?? null : null;
  const changedSince = note.consolidatedRevision !== null && note.consolidatedRevision !== note.revision;
  const status = state === 'saving' ? N.saving : state === 'failed' ? N.saveFailed : state === 'conflict' ? N.changedElsewhere : N.saved;
  // Two writing fields, one unchanged plain-text value on the server. Preserve the existing newline exactly.
  const breakAt = text.indexOf('\n');
  const titleText = breakAt < 0 ? text : text.slice(0, breakAt);
  const bodyText = breakAt < 0 ? '' : text.slice(breakAt + 1);
  const bodyPrefix = `${titleText}\n`;
  const bodyLines = useMemo(() => {
    let offset = 0;
    return bodyText.split('\n').map(line => { const row = { line, offset }; offset += line.length + 1; return row; });
  }, [bodyText]);
  const changeTitle = (value: string) => change(value + (breakAt < 0 ? '' : text.slice(breakAt)));
  const checklist = () => {
    const field = area.current;
    if (!field) return;
    const start = field.selectionStart === 0 ? 0 : bodyText.lastIndexOf('\n', field.selectionStart - 1) + 1;
    const endAt = bodyText.indexOf('\n', Math.max(field.selectionStart, field.selectionEnd - 1));
    const end = endAt < 0 ? bodyText.length : endAt;
    const selectedLines = bodyText.slice(start, end).split('\n');
    const remove = selectedLines.every(line => /^- \[[ xX]\] /.test(line));
    const next = selectedLines.map(line => remove ? line.replace(/^- \[[ xX]\] /, '') : /^- \[[ xX]\] /.test(line) ? line : `- [ ] ${line.replace(/^- /, '')}`).join('\n');
    change(bodyPrefix + bodyText.slice(0, start) + next + bodyText.slice(end));
    comments.setSelection(null);
    setEditing(true);
    requestAnimationFrame(() => field.focus());
  };
  // Both reading and editing select the same plain-text source. Neither path changes the note.
  const currentSelection = useCallback(() => {
    if (!inner.current) return null;
    if (!editing) {
      const selected = window.getSelection();
      return reading.current && selected?.rangeCount ? noteReadingSelection(reading.current, inner.current, text, selected.getRangeAt(0)) : null;
    }
    if (!area.current) return null;
    const selected = textareaSelection(area.current, inner.current);
    if (selected) {
      const prefix = bodyPrefix + bodyText.slice(0, area.current.selectionStart);
      selected.selector.prefix = prefix.replace(/\s+/g, ' ').slice(-NOTE_CONTEXT);
    }
    return selected;
  }, [editing, text, bodyPrefix, bodyText]);
  const select = useCallback(() => comments.setSelection(currentSelection()), [comments.setSelection, currentSelection]);
  useEffect(() => {
    if (editing) return;
    document.addEventListener('selectionchange', select);
    return () => document.removeEventListener('selectionchange', select);
  }, [editing, select]);
  // Comments take room only when the note has some, one is written or open, or they failed to load (Owner, 7 Nov: no empty
  // bar). Otherwise one quiet Comment button starts the first one.
  const hasComments = comments.roots.length > 0 || comments.resolvedCount > 0 || comments.draft !== null || comments.panelOpen || comments.error !== null;

  return (
    <div ref={inner} className="notes-editor__inner">
      <div className="notes-editor__bar">
        <Link to={paths.notes()} className="icon-btn notes-editor__back" aria-label={N.back} title={N.back}><ArrowLeft size={16} aria-hidden="true" /></Link>
        <span className={`notes-editor__state notes-editor__state--${state}`} role="status">{status}</span>
        {state === 'conflict' && (
          <span className="notes-editor__resolve">
            <button type="button" className="btn btn--sm" onClick={() => void keepMine()}>{N.keepMine}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void useTheirs()}>{N.useTheirs}</button>
          </span>
        )}
        <Toolbar onPointerDownCapture={() => comments.setPanelOpen(false)}>
          <button type="button" className="icon-btn" title={N.checklist} aria-label={N.checklist} onClick={checklist}><ListChecks size={17} aria-hidden="true" /></button>
          <button type="button" className="icon-btn" title={t.pageNotes.comment} aria-label={t.pageNotes.comment}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const selected = currentSelection();
              comments.setSelection(null); comments.setDraft({ selector: selected?.selector ?? null, top: selected ? selected.rect.bottom + 8 : 0 });
            }}><MessageSquarePlus size={17} aria-hidden="true" /></button>
          {tools}
          <button type="button" className={confirm ? 'btn btn--sm notes-editor__confirm' : 'icon-btn'} title={N.remove} aria-label={confirm ? N.confirmRemove : N.remove} onClick={() => void remove()}>
          <Trash2 size={15} aria-hidden="true" />{confirm && N.confirmRemove}
          </button>
        </Toolbar>
      </div>
      <div className="notes-editor__scroll" onScroll={select}>
      <div className={`notes-editor__page${hasComments ? ' has-comments' : ''}`}>
      <div className="notes-editor__doc">
      <p className="notes-editor__date">{f.fullDateTime(note.updatedAt)}</p>
      {sentWith && (
        <div className="notes-editor__sent">
          <span title={f.fullDateTime(sentWith.createdAt)}>{N.sentOn(f.relativeTime(sentWith.createdAt, now))}{changedSince && ` · ${N.changedSince}`}</span>
          {sentWith.conversationId && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void openConversation(sentWith.conversationId!)}><MessagesSquare size={14} aria-hidden="true" />{N.openChat}</button>
          )}
          <Link to={paths.calendar()} className="btn btn--ghost btn--sm"><CalendarDays size={14} aria-hidden="true" />{N.openCalendar}</Link>
        </div>
      )}
      <textarea ref={title} rows={1} className="notes-editor__title" value={titleText} placeholder={N.untitled} aria-label={N.noteTitle}
        spellCheck onChange={event => {
          const value = event.target.value;
          if (value.includes('\n')) {
            change(value + (breakAt < 0 ? '' : text.slice(breakAt)));
            setEditing(true); requestAnimationFrame(() => area.current?.focus());
          } else changeTitle(value);
        }} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            const { selectionStart: start, selectionEnd: end } = event.currentTarget;
            change(titleText.slice(0, start) + '\n' + titleText.slice(end) + (breakAt < 0 ? '' : text.slice(breakAt)));
            setEditing(true); requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(0, 0); });
          }
        }} />
      {!editing && <div ref={reading} className="notes-editor__reading" role="group" aria-label={N.noteBody} tabIndex={0} onMouseUp={select} onKeyUp={select}
        onKeyDown={event => { if (event.target === event.currentTarget && event.key === 'Enter') { event.preventDefault(); comments.setSelection(null); setEditing(true); requestAnimationFrame(() => area.current?.focus()); } }}>
        {bodyLines.map(({ line, offset }, index) => {
          const task = /^(\s*)- \[([ xX])\] (.*)$/.exec(line);
          const bullet = !task && /^(\s*)- (.*)$/.exec(line);
          const marker = task ? task[1].length + 6 : bullet ? bullet[1].length + 2 : 0;
          return <div className={`notes-line${task ? ' notes-line--task' : bullet ? ' notes-line--bullet' : ''}${!line ? ' notes-line--gap' : ''}${task && task[2] !== ' ' ? ' is-done' : ''}`} key={index}>
            {task && <input type="checkbox" checked={task[2] !== ' '} aria-label={task[3] || N.checklist} onChange={event => {
              const at = offset + task[1].length + 3;
              change(bodyPrefix + bodyText.slice(0, at) + (event.target.checked ? 'x' : ' ') + bodyText.slice(at + 1));
            }} />}
            <span className="notes-line__text" data-note-offset={bodyPrefix.length + offset + marker} onClick={event => {
              if ((event.target as Element | null)?.closest?.('.md-wikilink')) return;
              if (window.getSelection()?.toString()) return;
              const range = document.caretRangeFromPoint(event.clientX, event.clientY);
              let position = offset + marker;
              if (range && event.currentTarget.contains(range.startContainer)) {
                const prefix = document.createRange(); prefix.selectNodeContents(event.currentTarget); prefix.setEnd(range.startContainer, range.startOffset); position += prefix.toString().length;
              }
              setEditing(true);
              requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(position, position); });
            }}>{(task ? task[3] : bullet ? bullet[2] : line) ? <WikilinkPlainText text={task ? task[3] : bullet ? bullet[2] : line} /> : <br />}</span>
          </div>;
        })}
        {!bodyText && <button className="notes-editor__start" type="button" onClick={() => { setEditing(true); requestAnimationFrame(() => area.current?.focus()); }}>{N.placeholder}</button>}
      </div>}
      <textarea ref={area} hidden={!editing} className="notes-editor__text" value={bodyText} placeholder={N.placeholder} aria-label={N.noteBody}
        spellCheck onChange={event => change(bodyPrefix + event.target.value)} onSelect={select} onScroll={select}
        onKeyDown={event => {
          if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'l') { event.preventDefault(); checklist(); }
          if (event.key === 'Backspace' && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0 && !event.nativeEvent.isComposing) {
            event.preventDefault(); change(titleText + bodyText); setEditing(false);
            requestAnimationFrame(() => { title.current?.focus(); title.current?.setSelectionRange(titleText.length, titleText.length); });
          }
        }}
        onBlur={event => { if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.note-bar, .slash-page-menu'))) { comments.setSelection(null); setEditing(false); } }} />
      <WikilinkTextareaMenu
        textarea={area}
        value={bodyText}
        excludeKey={`note:${note.id}`}
        enabled={editing}
        onChange={(nextBody, nextCursor) => {
          change(bodyPrefix + nextBody);
          requestAnimationFrame(() => {
            area.current?.focus();
            area.current?.setSelectionRange(nextCursor, nextCursor);
          });
        }}
      />
      {/* A click on the bar keeps the note focused, so its selection stays until Comment reads it. */}
      <div className="notes-editor__selection" onMouseDown={event => event.preventDefault()}><SelectionBar state={comments} canHighlight={false} /></div>
      <WorkNoteLines note={note} flush={flush} collapsed />
      <LocalKnowledgeGraph nodeKey={`note:${note.id}`} />
      </div>
      {hasComments
        ? <NotesMargin state={comments} stacked hint={false} />
        : null}
      </div>
      </div>
    </div>
  );
}
