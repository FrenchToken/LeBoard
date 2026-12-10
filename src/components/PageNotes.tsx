import { isObserver } from '../lib/uiTelemetry';
import { useAttention, tabOf } from '../lib/attention';
import { linkedReaders } from '../lib/pageQuestions';
import { boardTimezone } from '../../shared/board-settings';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, Highlighter, Loader2, MessageCircleQuestion, MessageSquare, MessageSquarePlus, Mic, Minus, PanelRightClose, RotateCcw, MessageSquareWarning, Sparkles, Trash2, X } from 'lucide-react';
import type { ClickyElementContext, LeClickyAskSuggestedInsert } from '../../shared/leclicky';
import { askInRealtimeVoice, getSelectedElementContext } from '../lib/leclickyBridge';
import { FEEDBACK_REASONS, isOpenFeedback, NOTE_TEXT_MAX, type FeedbackReason, type FigureAnchor, type NoteChange, type NoteSelector, type PageAgentMode, type PageAgentRouting, type VideoNoteAnchor, type PageNote } from '../../shared/page-notes';
import { api } from '../api';
import { useI18n } from '../i18n';
import { isTypingTarget, useResource, useVisibleInterval } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import type { FrameChip, FrameMark, FrameNotes, FrameRect } from './PageFrame';
import { NoteOutboxControl } from './NoteOutbox';
import { noteOutboxChanged } from '../lib/useNoteOutbox';
import { clock as formatTime } from '../../shared/video-timing';
import { onReaderChange, readerChanged } from '../lib/readerChanges';
import { ColumnResize } from './ColumnLayout';
import { columnStore, useColumnWidth } from '../lib/columns';
import { overSixLines, referenceParts, THREAD_CARD_HEIGHT, threadKey } from '../lib/commentThreads';
import { threadDraftKey, threadDrafts, useThreadDraft } from '../lib/threadDrafts';
import { openThreadChat } from './ThreadChat';
import { navigate, paths } from '../router';
import { usePrivacy } from '../lib/privacy';
import { observeInFrame, setPixels } from '../lib/frameResize';
import { Markdown } from './Markdown';
import { NoteDictation } from './NoteDictation';
import { passageEditRequest, pendingAskTurn, selectionShortcut } from '../lib/noteInteractions';
import { BoardCanvas } from './BoardCanvas';
import { useT3Overview } from '../lib/t3Timeline';

/*
 * Notes on an Artifacts page, like comments in Notion (Owner via the Tutor,
 * 30/10). Select prose on the page: highlight it, or comment and ask the
 * page's agent. Threads sit in the margin next to their passage; a note whose
 * passage this version does not have stays listed at the top. Nothing is
 * deleted: a thread is resolved, an edit keeps the earlier text.
 */

const GAP = 10;
const NOTE_MODEL_STORAGE_KEY = 'mb.pageNotes.model';

/** Human-friendly label for a model slug or display name: "gemini-4-neon" -> "Gemini 4 Neon", "claude-opus-5-5" -> "Claude Opus 5.5". */
export function formatNoteModelLabel(model: string | null | undefined, provider?: string | null): string | null {
  const raw = model?.trim();
  if (!raw) return null;
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)(?:-[a-z0-9]+)?$/i.exec(raw);
  if (claude) return `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  const gemini = /^gemini-(\d+(?:\.\d+)?)(?:-([a-z0-9-]+))?$/i.exec(raw);
  if (gemini) {
    const suffix = gemini[2]
      ? ` ${gemini[2].split('-').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ')}`
      : '';
    return `Gemini ${gemini[1]}${suffix}`;
  }
  const gpt = /^gpt-(\d+(?:\.\d+)?)(?:-([a-z0-9-]+))?$/i.exec(raw);
  if (gpt) {
    const suffix = gpt[2]
      ? ` ${gpt[2].split('-').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ')}`
      : '';
    return `GPT-${gpt[1]}${suffix}`;
  }
  if (provider && !raw.toLowerCase().includes(provider.toLowerCase())) {
    const p = provider === 'claude' ? 'Claude' : provider === 'gemini' ? 'Gemini' : provider === 'codex' ? 'GPT' : provider;
    return `${p} ${raw}`;
  }
  return raw;
}

interface NoteModelOption { key: string; provider: string; model: string; label: string; isDefault?: boolean }
interface NoteModelGroup { id: string; label: string; options: NoteModelOption[] }

const FALLBACK_MODEL_GROUPS: NoteModelGroup[] = [
  { id: 'claude', label: 'Claude', options: [{ key: 'claude::claude-opus-5-5', provider: 'claude', model: 'claude-opus-5-5', label: 'Claude Opus 5.5', isDefault: true }] },
  { id: 'gemini', label: 'Gemini', options: [{ key: 'gemini::gemini-4-neon', provider: 'gemini', model: 'gemini-4-neon', label: 'Gemini 4 Neon' }] },
  { id: 'codex', label: 'Codex', options: [{ key: 'codex::gpt-6.2-sol', provider: 'codex', model: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
];

function readSavedNoteModel(): string {
  try { return localStorage.getItem(NOTE_MODEL_STORAGE_KEY) ?? ''; } catch { return ''; }
}

function useNoteModelSelection() {
  const { read } = useT3Overview();
  const [stored, setStored] = useState<string>(readSavedNoteModel);
  const groups = useMemo<NoteModelGroup[]>(() => {
    const providers = read.status === 'ready'
      ? read.view.providers.filter(p => p.enabled && p.models.length > 0)
      : [];
    if (!providers.length) return FALLBACK_MODEL_GROUPS;
    return providers.map(p => ({
      id: p.id,
      label: p.label,
      options: p.models.map(m => ({
        key: `${p.provider}::${m.slug}`,
        provider: p.provider,
        model: m.slug,
        label: m.name && m.name !== m.slug ? m.name : (formatNoteModelLabel(m.slug, p.provider) ?? m.slug),
        isDefault: m.isDefault,
      })),
    }));
  }, [read]);
  const allOptions = useMemo(() => groups.flatMap(g => g.options), [groups]);
  const activeOption = useMemo(() => {
    if (stored) {
      const hit = allOptions.find(o => o.key === stored);
      if (hit) return hit;
    }
    return allOptions.find(o => o.isDefault) ?? allOptions[0] ?? null;
  }, [allOptions, stored]);
  const setValue = useCallback((next: string) => {
    setStored(next);
    try { localStorage.setItem(NOTE_MODEL_STORAGE_KEY, next); } catch { /* storage blocked */ }
  }, []);
  return {
    groups,
    value: activeOption?.key ?? '',
    selected: activeOption ? { provider: activeOption.provider, model: activeOption.model } : null,
    setValue,
  };
}

function NoteModelSelect({ selection, disabled = false }: { selection: ReturnType<typeof useNoteModelSelection>; disabled?: boolean }) {
  const { t } = useI18n();
  if (isObserver() || !selection.groups.length) return null;
  return (
    <select
      className="note-model-select"
      data-note-model-select=""
      aria-label={t.pageNotes.modelSelect}
      title={t.pageNotes.modelSelect}
      value={selection.value}
      disabled={disabled}
      onChange={event => selection.setValue(event.target.value)}
      onClick={event => event.stopPropagation()}
    >
      {selection.groups.map(group => (
        <optgroup key={group.id} label={group.label}>
          {group.options.map(option => (
            <option key={option.key} value={option.key}>{option.label}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

function hiddenCommentsKey(store: NotesPlace['store'], id: string): string {
  return `mb.pageNotes.hidden:${store}:${id}`;
}
function readHiddenPref(store: NotesPlace['store'], id: string): boolean {
  try { return localStorage.getItem(hiddenCommentsKey(store, id)) === '1'; } catch { return false; }
}
const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: boardTimezone(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** `ask`: whether the comment goes to the agent by default (Comment and Ask the Tutor differ on a source). */
/** `restored`: read back from the retained draft after a reload. It is never written, and a restored draft does not take focus. */
/** #483: `figure` when the draft sits on a figure; `intent` feedback makes it a feedback draft (reasons and a note). */
/** #483 PR 2: `float` is the anchor's box when the margin is stacked under the page: the draft then opens beside the anchor, not in the margin. */
type Draft = { selector: NoteSelector | null; figure?: FigureAnchor | null; intent?: 'ask' | 'comment' | 'feedback'; top: number; ask?: boolean; restored?: boolean; float?: FrameRect };
type Selection = { selector: NoteSelector | null; figure?: FigureAnchor | null; element?: ClickyElementContext | null; rect: FrameRect };

type NotesPlace = { store: 'page'; id: string; pageVersion: number } | { store: 'note'; id: string; pageVersion: number } | { store: 'artifact' | 'source'; id: string; revision: string };
const changeKind = (store: NotesPlace['store']) => store === 'page' ? 'page-notes' : store === 'note' ? 'note-comments' : store === 'source' ? 'source-notes' : 'artifact-notes';

export function usePageNotes(pageId: string, pageVersion: number, retainDraft = false, onShowVersion?: (note: PageNote) => void) {
  return useNotes({ store: 'page', id: pageId, pageVersion }, retainDraft, onShowVersion);
}

/**
 * #491: which version of a changed passage this reader shows. A page shows the new one from `toVersion` on; a document when it
 * is on `toRevision`. Before that, the thread still sits on the old passage and says the page was updated.
 */
export function changeShows(change: NoteChange, place: NotesPlace): 'old' | 'new' {
  if (change.state !== 'changed') return 'old';
  if (place.store === 'page') return place.pageVersion >= (change.toVersion ?? Infinity) ? 'new' : 'old';
  if (place.store === 'artifact') return change.toRevision && place.revision === change.toRevision ? 'new' : 'old';
  return 'old';
}

/** #491: the chip text and click of a change thread at its passage; null for any other note. An observer's chip has no click. */
export function changeChip(note: PageNote, place: NotesPlace, C: ReturnType<typeof useI18n>['t']['pageNotes']['change'], observer: boolean): FrameChip | null {
  const change = note.change;
  if (!change || note.replyTo) return null;
  if (change.state === 'requested') return { state: 'requested', text: C.waiting, action: null };
  if (change.state === 'working') return { state: 'working', text: C.workingShort(change.workingAt ? clockOf(change.workingAt) : ''), action: null };
  if (change.state === 'declined') return { state: 'declined', text: C.notChanged(change.reason ?? null), action: null };
  if (changeShows(change, place) === 'new') return { state: 'changed', text: C.changedOn(dayOf(change.settledAt ?? change.requestedAt)), action: 'open' };
  return { state: 'updated', text: `${C.updated} · ${C.showNew}`, action: observer ? null : 'show' };
}

/**
 * #483: every open feedback has its one-line slot from the moment he sends it: « Sent to the page's agent », then « <maker> is on it ·
 * since HH:MM · line », then the settle line. The slot is the same height each time, so the text below does not move between them.
 */
export function feedbackChip(note: PageNote, F: ReturnType<typeof useI18n>['t']['pageNotes']['feedback'], observer: boolean): FrameChip | null {
  const feedback = note.feedback;
  if (observer || note.kind !== 'feedback' || note.replyTo || !feedback) return null;
  if (feedback.settle) return { state: 'settled', text: F.settledChip(feedback.settle.outcome === 'changed' ? F.changed : F.noChange, feedback.settle.text), action: null };
  const w = feedback.working;
  if (!w) return { state: 'sent', text: F.sent, action: null };
  return { state: 'working', text: F.onIt(w.by?.kind === 'agent' ? w.by.name : F.maker, clockOf(w.at), w.text), action: null };
}

/** #606: after 2 minutes with no answer, an inline Ask says « No answer yet » and drops from 1 s to 5 s polling. */
export const ASK_SLOW_MS = 2 * 60 * 1000;
function askDeadline(note: Pick<PageNote, 'askedAt' | 'createdAt'>): number | null {
  const started = Date.parse(note.askedAt ?? note.createdAt);
  return Number.isFinite(started) ? started + ASK_SLOW_MS : null;
}
export function isAskSlow(note: Pick<PageNote, 'askedAt' | 'createdAt'>, now = Date.now()): boolean {
  const deadline = askDeadline(note);
  return deadline !== null && now >= deadline;
}

export function useNotes(place: NotesPlace, retainDraft = false, onShowVersion?: (note: PageNote) => void) {
  // A Notes note's comments do not depend on its revision, which each autosave moves: keyed by it, they would reload and
  // drop an open draft at every save. A new comment still sends the current revision.
  const identity = `${place.store}:${place.id}:${place.store === 'note' ? 'any' : 'revision' in place ? place.revision : place.pageVersion}`;
  // A page's notes do not depend on its version: switching version (#491) keeps them, so the margin does not blink out and in.
  const resource = useResource(`page-notes:${place.store === 'page' ? `page:${place.id}` : identity}`, (_, signal) => place.store === 'page' ? api.pageNotes(place.id, signal) : place.store === 'note' ? api.noteComments(place.id, signal)
    : place.store === 'source' ? api.sourceNotes(place.id, signal) : api.documentNotes(place.id, signal));
  const fetchedPreview = resource.data?.notes ?? [];
  const [askClock, setAskClock] = useState(() => Date.now());
  const lastReplies = new Map(fetchedPreview.filter(note => note.replyTo).map(note => [note.replyTo, note]));
  const pendingAsks = fetchedPreview.filter(note => !note.replyTo && note.kind === 'ask' && note.status === 'open')
    .map(note => lastReplies.get(note.id) ?? note)
    .filter(note => note.author.kind === 'owner' && note.delivery?.state !== 'blocked');
  const fastWaitingAsk = pendingAsks.some(note => !isAskSlow(note, askClock));
  const nextSlowAt = pendingAsks.reduce<number | null>((soonest, note) => {
    const deadline = askDeadline(note);
    if (deadline === null || deadline <= askClock) return soonest;
    return soonest === null ? deadline : Math.min(soonest, deadline);
  }, null);
  useEffect(() => {
    if (nextSlowAt === null) return;
    const wait = Math.max(0, nextSlowAt - Date.now());
    const timer = window.setTimeout(() => setAskClock(Date.now()), wait + 20);
    return () => window.clearTimeout(timer);
  }, [nextSlowAt]);
  // An agent's answer arrives while the page is open; poll every 1 s for 2 minutes on an inline Ask, then every 5 s.
  useVisibleInterval(resource.refresh, fastWaitingAsk ? 1000 : 5000);
  useEffect(() => onReaderChange(changeKind(place.store), place.id, resource.refresh), [place.store, place.id, resource.refresh]);
  const fetched = resource.data?.notes;
  const shownKey = place.store === 'page' ? place.pageVersion : place.store === 'artifact' ? place.revision : 0;
  // #491: once the changed page is shown, its thread sits on the changed passage (the old text lives in the fold).
  const notes = useMemo(() => (fetched ?? []).map(note => note.change && changeShows(note.change, place) === 'new' ? { ...note, anchor: note.change.newAnchor ?? null } : note),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fetched, place.store, shownKey]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const draftKey = retainDraft ? `inbox-new-comment:${identity}` : undefined;
  const readRetained = (): Draft | null => {
    if (!draftKey || isObserver()) return null;
    try { const value=JSON.parse(threadDrafts.read(`${draftKey}:anchor`) || 'null'); return value && typeof value.top==='number' && ('selector' in value) ? { ...value, float: undefined, restored: true } : null; } catch { return null; }
  };
  const [draft, writeDraft] = useState<Draft | null>(readRetained);
  const [commentsHidden, writeCommentsHidden] = useState<boolean>(() => readHiddenPref(place.store, place.id));
  const setCommentsHidden = useCallback((hidden: boolean) => {
    writeCommentsHidden(hidden);
    try { localStorage.setItem(hiddenCommentsKey(place.store, place.id), hidden ? '1' : '0'); } catch { /* storage blocked */ }
  }, [place.store, place.id]);
  useEffect(() => {
    writeCommentsHidden(readHiddenPref(place.store, place.id));
  }, [place.store, place.id]);
  const [agentRoutingOverride, setAgentRoutingOverride] = useState<PageAgentRouting | null>(null);
  const draftRef=useRef(draft); draftRef.current=draft;
  const setDraft = useCallback((value: SetStateAction<Draft | null>) => {
    if (isObserver()) return;
    const next=typeof value==='function'?value(draftRef.current):value;draftRef.current=next;writeDraft(next);
    if (next && !next.float) setCommentsHidden(false);
    if(draftKey)threadDrafts.write(`${draftKey}:anchor`,next?JSON.stringify({ ...next, restored: undefined }):'');
  }, [draftKey, setCommentsHidden]);
  const [tops, setTops] = useState<Record<string, number>>({});
  const [ends, setEnds] = useState<Record<string, number>>({});
  const [lefts, setLefts] = useState<Record<string, number>>({});
  const [askRects, setAskRects] = useState<Record<string, FrameRect>>({});
  // #606: Escape closes a pending Ask card locally without deleting it; maps ask id -> reply count when hidden.
  const [hiddenAsks, setHiddenAsks] = useState<Record<string, number>>({});
  const [missing, setMissing] = useState<string[]>([]);
  // #538: notes on a part of a figure that shows another state: id → the state they were made at.
  const [hidden, setHidden] = useState<Record<string, string>>({});
  // Until the page reports where its highlights are, every thread is listed at the top of the margin.
  const [reported, setReported] = useState(false);
  const [active, selectThread] = useState<string | null>(() => /^#note-([0-9a-f-]{36})$/.exec(location.hash)?.[1] ?? null);
  const [panelOpen, setPanelOpen] = useState(Boolean(active));
  const setActive = useCallback((id: string | null) => { selectThread(id); setPanelOpen(Boolean(id)); }, []);
  const [showResolved, setShowResolved] = useState(false);
  // A lost HTTP response can follow a successful save. Retrying the same words keeps the same request identity.
  const pending = useRef(new Map<string, string>());
  useEffect(() => {
    setSelection(null); writeDraft(readRetained()); setAgentRoutingOverride(null); setTops({}); setEnds({}); setLefts({}); setAskRects({}); setHiddenAsks({}); setMissing([]); setHidden({}); setReported(false);
    setActive(/^#note-([0-9a-f-]{36})$/.exec(location.hash)?.[1] ?? null);
  }, [identity]);
  useEffect(() => {
    const linked = () => { const id = /^#note-([0-9a-f-]{36})$/.exec(location.hash)?.[1]; if (id) setActive(id); };
    window.addEventListener('hashchange', linked);
    return () => window.removeEventListener('hashchange', linked);
  }, [setActive]);
  // #483: an observer sees a count of his feedback, never a feedback card.
  const observer = isObserver();
  const tChange = useI18n().t.pageNotes.change, tFeedback = useI18n().t.pageNotes.feedback;
  const showVersionRef = useRef<(note: PageNote) => void>(() => undefined);
  // #606: quick Ask stays inline under its passage (never a margin thread); closing it removes it.
  const asks = observer ? [] : notes.filter(note => !note.replyTo && note.kind === 'ask' && note.status === 'open');
  const roots = notes.filter(note => !note.replyTo && note.kind !== 'ask' && (showResolved || note.status === 'open') && !(observer && note.kind === 'feedback'));
  const marked = [...roots, ...asks];
  const frame: FrameNotes = {
    marks: marked.flatMap((note): FrameMark[] => {
      const tone = note.author.kind === 'owner' ? 'owner' as const : 'agent' as const, isActive = note.kind === 'ask' || note.id === active;
      const chip = changeChip(note, place, tChange, observer) ?? feedbackChip(note, tFeedback, observer);
      return note.anchor?.selector ? [{ id: note.id, selector: note.anchor.selector, tone, active: isActive, ...(chip ? { chip } : {}) }]
        : note.anchor?.figure ? [{ id: note.id, figure: note.anchor.figure, tone, active: isActive, ...(chip ? { chip } : {}) }] : [];
    }),
    onSelection: (selector, rect, figure, element) => setSelection(rect && (selector || figure) ? figure ? { selector: null, figure, element: element ?? null, rect } : { selector, element: element ?? null, rect } : null),
    onTops: (next, gone, away, nextEnds, nextLefts) => {
      setTops(next); setMissing(gone); setHidden(away ?? {}); setReported(true);
      if (nextEnds) setEnds(nextEnds);
      if (nextLefts) setLefts(nextLefts);
    },
    onClick: id => {
      const hit = notes.find(item => item.id === id);
      if (hit?.kind === 'ask') {
        setHiddenAsks(current => { if (!(id in current)) return current; const next = { ...current }; delete next[id]; return next; });
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-inline-ask="${id}"]`)?.focus({ preventScroll: true }));
        return;
      }
      setCommentsHidden(false);
      setActive(id);
    },
    onChip: (id, action) => { const note = notes.find(item => item.id === id); if (!note) return; if (action === 'show') showVersionRef.current(note); else { setCommentsHidden(false); setActive(id); } },
  };
  const rememberAskRect = useCallback((id: string, rect?: FrameRect) => {
    if (!rect) return;
    setAskRects(current => ({ ...current, [id]: rect }));
  }, []);
  const hideAsk = useCallback((id: string, replyCount: number) => {
    setHiddenAsks(current => current[id] === replyCount ? current : { ...current, [id]: replyCount });
  }, []);
  const promoteAsk = async (id: string) => {
    const saved = await api.promotePageNote(id);
    resource.refresh(); noteOutboxChanged();
    readerChanged(changeKind(place.store), place.id);
    setActive(saved.id);
  };
  const dismissAsk = useCallback(async (id: string) => {
    await api.dismissPageNote(id);
    setAskRects(current => { if (!(id in current)) return current; const next = { ...current }; delete next[id]; return next; });
    // Keep `id` in hiddenAsks until the refreshed notes list actually removes it, preventing a brief remount flash.
    resource.refresh(); noteOutboxChanged();
    readerChanged(changeKind(place.store), place.id);
  }, [place.store, place.id, resource.refresh]);
  useEffect(() => {
    const openAskIds = new Set(asks.map(a => a.id));
    setHiddenAsks(current => {
      const keys = Object.keys(current);
      if (keys.every(id => openAskIds.has(id))) return current;
      const next: Record<string, number> = {};
      for (const id of keys) if (openAskIds.has(id)) next[id] = current[id];
      return next;
    });
  }, [asks]);
  const agentRouting: PageAgentRouting | null = agentRoutingOverride ?? resource.data?.agentRouting ?? null;
  const setAgentMode = useCallback(async (mode: PageAgentMode) => {
    if (isObserver() || (place.store !== 'page' && place.store !== 'artifact')) return;
    const optimistic: PageAgentRouting = {
      mode,
      pageAgentSessionId: agentRouting?.pageAgentSessionId ?? null,
      creatorAvailable: agentRouting?.creatorAvailable ?? false,
    };
    setAgentRoutingOverride(optimistic);
    try {
      const updated = await api.setPageNotesAgent(place.store, place.id, mode);
      setAgentRoutingOverride(updated.agentRouting);
      resource.refresh();
    } catch {
      setAgentRoutingOverride(null);
    }
  }, [place.store, place.id, agentRouting?.pageAgentSessionId, agentRouting?.creatorAvailable, resource.refresh]);
  const removeNote = useCallback(async (id: string, isRoot: boolean) => {
    if (isObserver()) return;
    await api.deletePageNote(id);
    if (isRoot && active === id) setActive(null);
    resource.refresh(); noteOutboxChanged();
    readerChanged(changeKind(place.store), place.id);
  }, [active, setActive, place.store, place.id, resource.refresh]);
  const add = async (input: { kind: 'highlight' | 'comment' | 'ask' | 'reply' | 'feedback'; text: string; selector?: NoteSelector | null; figure?: FigureAnchor | null; video?: VideoNoteAnchor; replyTo?: string; askAgent?: boolean; reasons?: FeedbackReason[]; change?: boolean; provider?: string; model?: string }, original?: PageNote) => {
    const key = JSON.stringify([identity, input, original?.id]);
    const id = pending.current.get(key) ?? requestId(); pending.current.set(key, id);
    // Only send an explicit agentTarget when the user asks the agent after toggling the switch; highlights/kept notes never flip page defaults.
    const agentTarget = input.askAgent && (place.store === 'page' || place.store === 'artifact') && agentRoutingOverride ? agentRoutingOverride.mode : undefined;
    const willAsk = Boolean(input.askAgent || input.change || input.kind === 'ask');
    const common = { requestId: id, kind: input.kind, text: input.text,
      anchor: !input.replyTo && original ? original.anchor : input.video ? { video: input.video } : input.selector ? { selector: input.selector } : input.figure ? { figure: input.figure } : null, replyTo: input.replyTo ?? null, askAgent: input.askAgent ?? false,
      ...(agentTarget ? { agentTarget } : {}),
      ...(willAsk && input.provider ? { provider: input.provider } : {}),
      ...(willAsk && input.model ? { model: input.model } : {}),
      ...(input.reasons ? { reasons: input.reasons } : {}), ...(input.change ? { change: { requested: true as const } } : {}) };
    const note = await (place.store === 'page' ? api.addPageNote(place.id, { ...common, pageVersion: original?.pageVersion ?? place.pageVersion })
      : place.store === 'note' ? api.addNoteComment(place.id, { ...common, pageVersion: place.pageVersion })
      : place.store === 'source' ? api.addSourceNote(place.id, { ...common, revision: place.revision })
      : api.addDocumentNote(place.id, { ...common, revision: original?.revision ?? place.revision }));
    pending.current.delete(key);
    setAgentRoutingOverride(null);
    resource.refresh(); noteOutboxChanged();
    readerChanged(changeKind(place.store), place.id);
    return note;
  };
  /** #491: show the version a change was made in: the reader's own switch when it has one, else the page or document at that version. */
  showVersionRef.current = note => showVersion(note);
  const showVersion = (note: PageNote) => {
    const change = note.change;
    if (!change?.toVersion) return;
    if (onShowVersion) { onShowVersion(note); return; }
    navigate(place.store === 'page' ? `${paths.artifacts(place.id, change.toVersion)}#note-${note.id}` : `/bibliotheque/${encodeURIComponent(place.id)}?revision=${change.toRevision ?? ''}#note-${note.id}`);
  };
  return { place, notes, roots, asks, askRects, hiddenAsks, hideAsk, rememberAskRect, dismissAsk, promoteAsk, removeNote, frame, showVersion, reported, selection, setSelection, draftKey, draft, setDraft, commentsHidden, setCommentsHidden, agentRouting, setAgentMode, tops, ends, setEnds, lefts, setLefts, missing, hidden, active, setActive, selectThread, panelOpen, setPanelOpen, showResolved, setShowResolved, add, reload: resource.refresh,
    error: resource.error,
    resolvedCount: notes.filter(note => !note.replyTo && note.kind !== 'ask' && note.status === 'resolved' && !(observer && note.kind === 'feedback')).length,
    /** #483: an observer's count of feedback on this page. */
    observerFeedback: observer ? notes.filter(note => note.kind === 'feedback' && isOpenFeedback(note)).length : 0 };
}
export type PageNotesState = ReturnType<typeof usePageNotes>;

/** The small bar over a selection: highlight it, or comment on it. A reader that cannot paint highlights (a textarea) offers Comment alone. */
export function SelectionBar({ state, canHighlight = true, stacked }: { state: PageNotesState; canHighlight?: boolean;
  /** #483 PR 2: the reader's margin is under the page, not beside it. Unset: read from the page container's width (an Artifacts page). */
  stacked?: boolean }) {
  const { t } = useI18n();
  const [error, setError] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const [barPos, setBarPos] = useState<{ top: number; left: number } | null>(null);
  const { selection } = state;
  // #538 / #606: measure against the scroll pane / viewport, stay inside bounds, and place above or below without covering the selection.
  useLayoutEffect(() => {
    if (!selection || state.draft) { setBarPos(null); return; }
    const el = bar.current, host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return;
    const place = () => {
      const bounds = visibleBounds(host);
      const next = placeAnchoredBar(selection.rect, el.offsetWidth, el.offsetHeight, bounds, 6);
      setBarPos(prev => prev && prev.top === next.top && prev.left === next.left ? prev : next);
    };
    return observeInFrame([host, el], place);
  }, [selection, state.draft]);
  const toolbarVisible = Boolean(selection && !state.draft && barPos);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (toolbarVisible && focused instanceof HTMLIFrameElement &&
      focused.matches('iframe.pages-frame, iframe.nfigure__frame') && bar.current?.parentElement?.contains(focused))
      bar.current.focus({ preventScroll: true });
  }, [toolbarVisible, selection]);
  useEffect(() => {
    if (!toolbarVisible) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], [role="dialog"]')) return;
      const action = selectionShortcut(event.key, isTypingTarget(event.target),
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey, event.repeat);
      if (!action) return;
      const button = bar.current?.querySelector<HTMLButtonElement>(`[data-note-action="${action}"]`);
      if (!button && action !== 'dismiss') return;
      event.preventDefault(); event.stopPropagation();
      if (button) button.click();
      else state.setSelection(null);
    };
    document.addEventListener('keydown', keydown, true);
    return () => document.removeEventListener('keydown', keydown, true);
  }, [toolbarVisible, state.setSelection]);
  const inlineAsks = state.asks.length > 0 ? <InlineAsks state={state} /> : null;
  if (state.draft?.float) return <>{inlineAsks}<DraftPopover state={state} draft={state.draft} anchor={state.draft.float} /></>;
  const source = state.place.store === 'source';
  // #606: on an agent's page or document, the bar offers four actions: Highlight, Ask (quick inline answer), Comment (Keep or Send) and Feedback (evening review).
  const agentOutput = state.place.store === 'page' || state.place.store === 'artifact';
  if (!selection || state.draft) return inlineAsks;
  const selector = selection.selector, figure = selection.figure ?? null;
  // #538: a label or a number inside a figure can be highlighted like text.
  const part = Boolean(figure?.part);
  const highlight = async () => {
    if (!selector && !part) return;
    setError(false);
    try { const note = await state.add({ kind: 'highlight', text: '', ...(selector ? { selector } : { figure }) }); state.setSelection(null); state.setActive(note.id); }
    catch { setError(true); }
  };
  const start = (intent: 'ask' | 'comment' | 'feedback', ask?: boolean) => {
    state.setPanelOpen(false);
    // Quick Ask always opens inline under the passage without opening the side margin.
    const float = intent === 'ask' || (stacked ?? marginStacked(bar.current));
    state.setDraft({ selector, figure, intent, top: selection.rect.bottom + 8, ask, ...(float ? { float: selection.rect } : {}) });
    state.setSelection(null);
  };
  const H = t.pageNotes.barHint;
  return (
    <>
      {inlineAsks}
      <div ref={bar} className="note-bar" role="toolbar" tabIndex={-1} aria-keyshortcuts="Escape" aria-label={figure ? figureLine(t, figure) : t.pageNotes.selection}
        style={barPos ? { top: barPos.top, left: barPos.left } : { top: selection.rect.bottom + 6, left: Math.max(8, selection.rect.left), visibility: 'hidden' }}>
        {canHighlight && (selector || part) && <button type="button" aria-label={t.pageNotes.highlight} title={H.highlight} data-note-action="highlight" aria-keyshortcuts="H" onClick={() => void highlight()}>
          <span className="note-bar__label"><Highlighter size={14} aria-hidden="true" />{t.pageNotes.highlight}<kbd aria-hidden="true">H</kbd></span>
        </button>}
        {agentOutput && <button type="button" aria-label={t.pageNotes.ask} title={H.ask} data-note-action="ask" aria-keyshortcuts="A" onClick={() => start('ask')}>
          <span className="note-bar__label"><MessageCircleQuestion size={14} aria-hidden="true" />{t.pageNotes.ask}<kbd aria-hidden="true">A</kbd></span>
        </button>}
        {/* A new comment closes an open thread: the thread panel would cover the comment being written. */}
        <button type="button" aria-label={t.pageNotes.comment} title={H.comment} data-note-action="comment" aria-keyshortcuts="C" onClick={() => start('comment', source ? false : undefined)}>
          <span className="note-bar__label"><MessageSquarePlus size={14} aria-hidden="true" />{t.pageNotes.comment}<kbd aria-hidden="true">C</kbd></span>
        </button>
        {agentOutput && <button type="button" aria-label={t.pageNotes.feedbackAction} title={H.feedback} data-note-action="feedback" aria-keyshortcuts="F" onClick={() => start('feedback')}>
          <span className="note-bar__label"><MessageSquareWarning size={14} aria-hidden="true" />{t.pageNotes.feedbackAction}<kbd aria-hidden="true">F</kbd></span>
        </button>}
        {/* On a raw source a comment stays his; asking sends the passage to the Tutor, who keeps the sources (#157). */}
        {source && <button type="button" aria-label={t.pageNotes.askTutor} data-note-action="ask" aria-keyshortcuts="A" onClick={() => start('comment', true)}>
          <span className="note-bar__label"><MessageCircleQuestion size={14} aria-hidden="true" />{t.pageNotes.askTutor}<kbd aria-hidden="true">A</kbd></span>
        </button>}
        {error && <span role="alert">{t.pageNotes.saveFailed}</span>}
      </div>
    </>
  );
}

/** #483 PR 2: an Artifacts page stacks its margin under the page when its container is 900 px or narrower (page-notes.css). */
function marginStacked(from: Element | null): boolean {
  const host = from?.closest<HTMLElement>('.pages');
  if (!host) return false;
  const style = getComputedStyle(host);
  return host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) <= 660;
}

const POPOVER_WIDTH = 360, POPOVER_GAP = 12, POPOVER_EDGE = 8;

export interface VisibleBox { top: number; bottom: number; left: number; right: number }

/**
 * Visible box for position:absolute children of `host`, in `host` content coordinates.
 * Accounts for `host` itself scrolling (e.g. .inbox-page-pane__scroll) and clipping ancestors up to the viewport.
 */
function visibleBounds(host: HTMLElement): VisibleBox {
  const hostRect = host.getBoundingClientRect();
  let clipTop = 0, clipBottom = window.innerHeight, clipLeft = 0, clipRight = window.innerWidth;
  const clips = (value: string) => /(auto|scroll|clip|hidden)/.test(value);
  let hostClipsX = false;
  for (let node: HTMLElement | null = host; node && node !== document.documentElement && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    const r = node.getBoundingClientRect();
    if (clips(style.overflowY)) {
      clipTop = Math.max(clipTop, r.top + node.clientTop);
      clipBottom = Math.min(clipBottom, r.top + node.clientTop + node.clientHeight);
    }
    if (clips(style.overflowX)) {
      if (node === host) hostClipsX = true;
      clipLeft = Math.max(clipLeft, r.left + node.clientLeft);
      clipRight = Math.min(clipRight, r.left + node.clientLeft + node.clientWidth);
    }
  }
  const originY = hostRect.top + host.clientTop - host.scrollTop;
  const originX = hostRect.left + host.clientLeft - host.scrollLeft;
  const hostLeft = hostClipsX ? host.scrollLeft : 0;
  const hostRight = hostClipsX ? host.scrollLeft + host.clientWidth : host.clientWidth;
  return {
    top: clipTop - originY,
    bottom: clipBottom - originY,
    left: Math.max(hostLeft, clipLeft - originX),
    right: Math.min(hostRight, clipRight - originX),
  };
}

/** Places a bar or card above or below `anchor` within `bounds` without covering `anchor`. */
export function placeAnchoredBar(anchor: FrameRect, width: number, height: number, bounds: VisibleBox, gap: number): { top: number; left: number } {
  const minLeft = bounds.left + POPOVER_EDGE;
  const maxLeft = Math.max(minLeft, bounds.right - width - POPOVER_EDGE);
  const left = Math.round(Math.max(minLeft, Math.min(anchor.left, maxLeft)));
  const under = anchor.bottom + gap;
  const over = anchor.top - gap - height;
  const fitsUnder = under + height <= bounds.bottom;
  const fitsOver = over >= bounds.top;
  const flip = !fitsUnder && (fitsOver || (anchor.top - bounds.top) > (bounds.bottom - anchor.bottom));
  return { top: Math.round(flip ? over : under), left };
}

/** Places a draft popover beside (when allowed and wide enough), else below or above, always keeping its bottom inside `bounds`. */
export function placeDraftPopover(anchor: FrameRect, height: number, bounds: VisibleBox, allowBeside: boolean, maxWidth: number, gap: number): { top: number; left: number; width: number } {
  const room = Math.max(0, bounds.right - bounds.left);
  const width = Math.max(220, Math.min(maxWidth, room - 2 * POPOVER_EDGE));
  const minTop = bounds.top + POPOVER_EDGE;
  const maxTop = Math.max(minTop, bounds.bottom - height - POPOVER_EDGE);
  const beside = allowBeside && bounds.right - anchor.right - POPOVER_GAP - POPOVER_EDGE >= width;
  if (beside) {
    const top = Math.round(Math.max(minTop, Math.min(anchor.top, maxTop)));
    return { top, left: Math.round(anchor.right + POPOVER_GAP), width };
  }
  const minLeft = bounds.left + POPOVER_EDGE;
  const maxLeft = Math.max(minLeft, bounds.right - width - POPOVER_EDGE);
  const left = Math.round(Math.max(minLeft, Math.min(anchor.left, maxLeft)));
  const under = anchor.bottom + gap;
  const over = anchor.top - gap - height;
  let top: number;
  if (under + height <= bounds.bottom - POPOVER_EDGE) top = under;
  else if (over >= minTop) top = over;
  else top = Math.max(minTop, Math.min((anchor.top - bounds.top) > (bounds.bottom - anchor.bottom) ? over : under, maxTop));
  return { top: Math.round(top), left, width };
}

/**
 * #483 PR 2: when the margin is under the page, Ask or Feedback opens as a small panel beside its passage or figure:
 * right of it when the reader has room, else under it (above it when only that fits the window). Nothing scrolls. Esc closes it; a click outside closes it while it is empty.
 * The saved thread goes to the margin, as before.
 */
function DraftPopover({ state, draft, anchor }: { state: PageNotesState; draft: Draft; anchor: FrameRect }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const element = box.current, host = element?.offsetParent as HTMLElement | null;
    if (!element || !host) return;
    const maxW = draft.intent === 'ask' ? 420 : POPOVER_WIDTH;
    const gap = draft.intent === 'ask' ? 8 : POPOVER_GAP;
    const position = () => {
      const bounds = visibleBounds(host);
      const room = Math.max(0, bounds.right - bounds.left);
      const width = Math.max(220, Math.min(maxW, room - 2 * POPOVER_EDGE));
      setPixels(element, 'width', width);
      const height = element.offsetHeight;
      const next = placeDraftPopover(anchor, height, bounds, draft.intent !== 'ask', maxW, gap);
      setPlace(prev => prev && prev.top === next.top && prev.left === next.left && prev.width === next.width ? prev : next);
    };
    return observeInFrame([host, element], position);
  }, [anchor.top, anchor.bottom, anchor.left, anchor.right, draft.intent]);
  // Focus without scrolling: the reader stays where he clicked.
  useLayoutEffect(() => {
    if (!place || draft.restored) return;
    box.current?.querySelector<HTMLElement>('textarea, .feedback-chip')?.focus({ preventScroll: true });
  }, [Boolean(place)]);
  const latest = useRef(state); latest.current = state;
  const empty = () => { const element = box.current; return ![...element?.querySelectorAll('textarea') ?? []].some(area => area.value.trim()) && !element?.querySelector('.feedback-chip[aria-pressed="true"]'); };
  // A new selection or figure click on the page is a click outside: an empty draft closes and the bar shows for the new anchor.
  useEffect(() => { if (state.selection && empty()) state.setDraft(null); }, [state.selection]);
  useEffect(() => {
    const element = box.current;
    const close = () => latest.current.setDraft(null);
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(); } };
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (element?.contains(target) || (target instanceof Element && target.closest('.note-bar, .flow-format-bar, .slash-page-menu, .flow-inline-panel')))) return;
      if (empty()) close();
    };
    // A click inside a framed page does not reach this document: the window loses focus to the frame instead.
    const blur = () => setTimeout(() => { if (document.activeElement?.tagName === 'IFRAME' && empty()) close(); }, 0);
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('blur', blur);
    return () => { document.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', down, true); window.removeEventListener('blur', blur); };
  }, []);
  return <div ref={box} className="note-popover" role="dialog" aria-label={draft.intent === 'feedback' ? t.pageNotes.feedbackAction : draft.intent === 'ask' ? t.pageNotes.ask : t.pageNotes.comment}
    style={place ? { top: place.top, left: place.left, width: place.width } : { top: anchor.bottom + POPOVER_GAP, left: POPOVER_EDGE, visibility: 'hidden' }}>
    <DraftCard state={state} draft={draft} focus={false} />
  </div>;
}

/** The open draft's box or pressed reason when it holds words (a typed note, or a feedback reason); null when it is empty. */
function openDraftHasWords(): HTMLElement | null {
  for (const area of document.querySelectorAll<HTMLTextAreaElement>('.note-popover textarea, .note-card--draft textarea')) if (area.value.trim()) return area;
  return document.querySelector<HTMLElement>('.note-popover .feedback-chip[aria-pressed="true"], .note-card--draft .feedback-chip[aria-pressed="true"]');
}

/** #724: per-page agent target switch (« Nouvel agent » / « Agent de la page » default vs « Créateur »), shared by comments and Ask. */
export function PageAgentSwitch({ state, compact = false }: { state: PageNotesState; compact?: boolean }) {
  const { t } = useI18n();
  const routing = state.agentRouting;
  if (isObserver() || !routing || (state.place.store !== 'page' && state.place.store !== 'artifact')) return null;
  const A = t.pageNotes.agentTarget;
  const active = Boolean(routing.pageAgentSessionId);
  return (
    <div className={`page-agent-switch${compact ? ' page-agent-switch--compact' : ''}`} role="radiogroup" aria-label={A.label} data-page-agent-switch="">
      <button
        type="button"
        role="radio"
        aria-checked={routing.mode === 'page-agent'}
        className={`page-agent-switch__btn${routing.mode === 'page-agent' ? ' is-selected' : ''}`}
        title={active ? A.pageAgentActiveHint : A.pageAgentHint}
        data-agent-mode="page-agent"
        onClick={() => void state.setAgentMode('page-agent')}
      >
        {active && <span className="page-agent-switch__dot" aria-hidden="true" />}
        {active ? A.pageAgentActive : A.pageAgent}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={routing.mode === 'creator'}
        disabled={!routing.creatorAvailable}
        className={`page-agent-switch__btn${routing.mode === 'creator' ? ' is-selected' : ''}`}
        title={routing.creatorAvailable ? A.creatorHint : A.creatorUnavailable}
        data-agent-mode="creator"
        onClick={() => void state.setAgentMode('creator')}
      >
        {A.creator}
      </button>
    </div>
  );
}

/** #724: container-scoped sticky pill shown when the right comment margin is hidden so Owner can restore it in one click. */
export function ShowCommentsPill({ state }: { state: PageNotesState }) {
  const { t } = useI18n();
  const count = state.roots.length;
  return (
    <div className="notes-show-pill-rail">
      <button
        type="button"
        className="notes-show-pill"
        data-show-comments=""
        data-guide-id="reader-comments-toggle"
        aria-label={t.pageNotes.showComments(count)}
        onClick={() => state.setCommentsHidden(false)}
      >
        <MessageSquare size={14} aria-hidden="true" />
        <span>{t.pageNotes.showComments(count)}</span>
      </button>
    </div>
  );
}

/** Starts a comment on the whole page: the margin's own button, and the entry point of a reader whose margin is hidden. */
export function CommentButton({ state, label }: { state: PageNotesState; label: string }) {
  return (
    <button type="button" data-guide-id="reader-add-comment" className="notes-margin__add" onClick={() => {
      // #483 PR 3: a draft that already holds words is kept, never replaced; the click brings it back into focus.
      const kept = state.draft && openDraftHasWords();
      if (kept) { kept.focus({ preventScroll: true }); return; }
      state.setSelection(null); state.setDraft({ selector: null, top: 0 });
    }}>
      <MessageSquarePlus size={14} aria-hidden="true" />{label}
    </button>
  );
}

/** The margin: threads next to their passage, the rest at its top. `hint` false: its words (highlight text on the page) do not fit the reader. */
export function NotesMargin({ state, stacked = false, hint = true }: { state: PageNotesState; stacked?: boolean; hint?: boolean }) {
  const { t } = useI18n();
  const { notes, tops, missing, hidden, draft } = state;
  const roots = state.roots.filter(note => !note.anchor?.video || state.place.store !== 'artifact' || note.revision !== state.place.revision);
  const replies = useMemo(() => {
    const map = new Map<string, PageNote[]>();
    for (const note of notes) if (note.replyTo) map.set(note.replyTo, [...(map.get(note.replyTo) ?? []), note]);
    return map;
  }, [notes]);
  const headRef = useRef<HTMLDivElement>(null);
  const marginRef = useRef<HTMLElement>(null);
  const latest = useRef(state); latest.current = state;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const typing = Boolean(target?.closest('textarea,input,select,[contenteditable="true"],[role="textbox"]'));
      const action = threadKey(event.key, typing, event.metaKey || event.ctrlKey || event.altKey || event.shiftKey);
      const current = latest.current;
      if (event.defaultPrevented || event.isComposing || document.querySelector('.cdock[aria-modal="true"]')) return;
      const host = marginRef.current?.closest('.pages-viewer,.ndoc-view,.notes-editor');
      if (target && target !== document.body && !host?.contains(target) && !target.closest('.thread-panel')) return;
      if (event.key === 'Escape' && current.draft && !current.draft.float && !event.defaultPrevented &&
        !document.querySelector('dialog[open], [role="dialog"]')) {
        event.preventDefault(); event.stopPropagation(); current.setDraft(null); return;
      }
      if (!action || action === 'close' || !current.roots.length) return;
      if (action === 'open') current.setActive(current.active ?? current.roots[0].id);
      else {
        const at = current.roots.findIndex(note => note.id === current.active);
        const next = current.roots[at < 0 ? action === 'next' ? 0 : current.roots.length - 1 : (at + (action === 'next' ? 1 : -1) + current.roots.length) % current.roots.length];
        current.selectThread(next.id);
        if (!current.panelOpen) document.querySelector<HTMLElement>(`[data-thread-card="${next.id}"]`)?.focus({ preventScroll: true });
      }
      event.preventDefault(); event.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);
  const [headHeight, setHeadHeight] = useState(0);
  const [heights, setHeights] = useState<Record<string, number>>({});
  useEffect(() => {
    const element = headRef.current; if (!element) return;
    return observeInFrame([element], () => setHeadHeight(Math.ceil(element.getBoundingClientRect().height)));
  }, []);
  const placed = roots.filter(note => note.anchor && tops[note.id] !== undefined && hidden[note.id] === undefined);
  const head = roots.filter(note => note.anchor?.video || !note.anchor || missing.includes(note.id) || hidden[note.id] !== undefined || (!state.reported && tops[note.id] === undefined));
  const anchored = (value: Draft | null) => Boolean(value?.selector || value?.figure);
  // #483 PR 2: a floating draft sits beside its anchor (SelectionBar), not in this margin.
  const inMargin = draft && !draft.float ? draft : null;
  // Cards keep their passage's height; a card that would overlap the one above moves down.
  const items: { key: string; top: number; node: ReactNode }[] = placed.map(note => ({ key: note.id, top: tops[note.id],
    node: <NoteThread note={note} replies={replies.get(note.id) ?? []} state={state} /> }));
  if (inMargin && anchored(inMargin)) items.push({ key: 'draft', top: inMargin.top, node: <DraftCard state={state} draft={inMargin} /> });
  items.sort((a, b) => a.top - b.top);
  let floor = headHeight;
  const positioned = items.map(item => { const top = Math.max(item.top, floor); floor = top + (heights[item.key] ?? (item.key === 'draft' ? 120 : THREAD_CARD_HEIGHT)) + GAP; return { ...item, top }; });
  const selected = state.notes.find(note => note.id === state.active && !note.replyTo);
  return (<>
    <aside ref={marginRef} className={`notes-margin${stacked ? ' notes-margin--stacked' : ''}`} aria-label={t.pageNotes.label} style={stacked ? undefined : { minHeight: floor }}>
      <div ref={headRef} className="notes-margin__head">
        {state.error && <p role="alert" className="note-composer__error">{t.pageNotes.loadFailed}</p>}
        <NoteOutboxControl />
        <div className="notes-margin__tools">
          <CommentButton state={state} label={t.pageNotes.onPage} />
          {state.resolvedCount > 0 && (
            <button type="button" className="notes-margin__toggle" onClick={() => state.setShowResolved(!state.showResolved)}>
              {state.showResolved ? t.pageNotes.hideResolved : t.pageNotes.showResolved(state.resolvedCount)}
            </button>
          )}
          <button
            type="button"
            className="notes-margin__hide"
            data-hide-comments=""
            aria-label={t.pageNotes.hideCommentsLabel}
            title={t.pageNotes.hideCommentsLabel}
            onClick={() => state.setCommentsHidden(true)}
          >
            <PanelRightClose size={14} aria-hidden="true" />
            <span>{t.pageNotes.hideComments}</span>
          </button>
        </div>
        <PageAgentSwitch state={state} />
        {inMargin && !anchored(inMargin) && <DraftCard state={state} draft={inMargin} />}
        {state.observerFeedback > 0 && <p className="notes-margin__hint" data-feedback-count={state.observerFeedback}>{t.pageNotes.feedback.observerCount(state.observerFeedback)}</p>}
        {head.length > 0 && <div className="notes-margin__list">
          {head.map(note => <div key={note.id}>
            {hidden[note.id] !== undefined && <p className="notes-margin__missing">{t.pageNotes.atState(hidden[note.id])}</p>}
            {missing.includes(note.id) && <p className="notes-margin__missing">{note.anchor?.figure?.part ? t.pageNotes.labelNotFound : state.place.store === 'source' ? t.pageNotes.passageChanged : t.pageNotes.notFound}</p>}
            <NoteThread note={note} replies={replies.get(note.id) ?? []} state={state} />
          </div>)}
        </div>}
        {hint && roots.length === 0 && !draft && <p className="notes-margin__hint">{t.pageNotes.hint}</p>}
      </div>
      {positioned.map(item => (
        <Measured key={item.key} floating={stacked && item.key === 'draft'}
          top={stacked ? item.key === 'draft' ? inMargin!.top : (state.ends[item.key] ?? tops[item.key] + 20) + 8 : item.top}
          onHeight={height => setHeights(current => current[item.key] === height ? current : { ...current, [item.key]: height })}>{item.node}</Measured>
      ))}
    </aside>
    {state.panelOpen && selected && <ThreadPanel key={selected.id} note={selected} replies={replies.get(selected.id) ?? []} state={state} margin={marginRef} />}
  </>);
}

function Measured({ top, floating = false, onHeight, children }: { top: number; floating?: boolean; onHeight: (height: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const report = useRef(onHeight); report.current = onHeight;
  useEffect(() => {
    const element = box.current; if (!element) return;
    return observeInFrame([element], () => report.current(Math.ceil(element.getBoundingClientRect().height)));
  }, []);
  return <div ref={box} className={`notes-margin__slot${floating ? ' notes-margin__slot--floating' : ''}`} style={{ top }}>{children}</div>;
}

function Composer({ placeholder, askDefault, askLabel, onSend, onCancel, autoFocus, sendLabel, draftKey, dual = false, inboxHold = false, onChangeNow, modelControl }: {
  placeholder: string; askDefault: boolean; askLabel?: string; onSend: (text: string, askAgent: boolean) => Promise<unknown>; onCancel?: () => void; autoFocus?: boolean; sendLabel: string; draftKey?: string; dual?: boolean; inboxHold?: boolean;
  /** #491: « Change it now »: sends the words as a change request, never a question. Only on a new passage comment of an agent's page or document. */
  onChangeNow?: (text: string) => Promise<unknown>;
  modelControl?: ReactNode;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [heldText, setHeldText] = useThreadDraft(draftKey ?? 'new-comment');
  const value = draftKey ? heldText : text;
  const change = draftKey ? setHeldText : setText;
  const [ask, setAsk] = useState(askDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (askAgent = ask, asChange = false) => {
    if (!value.trim() || busy) return;
    setBusy(true); setError(null);
    try {
      if (asChange && onChangeNow) await onChangeNow(value); else await onSend(value, askAgent);
      if (!draftKey || threadDrafts.read(draftKey) === value) change('');
    } catch { setError(t.pageNotes.saveFailed); } finally { setBusy(false); }
  };
  return (
    <div className="note-composer">
      <textarea value={value} maxLength={NOTE_TEXT_MAX} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} rows={2} onChange={event => change(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
      <div className="note-composer__row">
        <NoteDictation value={value} onChange={change} limit={NOTE_TEXT_MAX} disabled={busy} />
        {modelControl}
        {!dual && <label className="note-composer__ask"><input type="checkbox" checked={ask} onChange={event => setAsk(event.target.checked)} />{askLabel ?? t.pageNotes.askAgent}</label>}
        {onCancel && <button type="button" className="note-composer__cancel" onClick={onCancel}>{t.pageNotes.cancel}</button>}
        {draftKey && value && <button type="button" className="note-composer__cancel" disabled={busy} onClick={() => change('')}>{t.pageNotes.thread.clearDraft}</button>}
        {dual && inboxHold && <button type="button" className="note-composer__cancel" disabled={!value.trim() || busy} onClick={() => void send(true)}>{t.attention.page.sendNow}</button>}
        {dual && !inboxHold && <button type="button" className="note-composer__keep" disabled={!value.trim() || busy} onClick={() => void send(false)}>{t.pageNotes.keep}</button>}
        {onChangeNow && <button type="button" className="note-composer__change" disabled={!value.trim() || busy} title={t.pageNotes.change.title} onClick={() => void send(true, true)}>{t.pageNotes.change.button}</button>}
        {dual && !inboxHold
          ? <button type="button" className="note-composer__send" disabled={!value.trim() || busy} onClick={() => void send(true)}>{t.pageNotes.sendNow}</button>
          : <button type="button" className="note-composer__send" disabled={!value.trim() || busy} onClick={() => void send(dual ? false : ask)}>{dual ? t.attention.page.save : sendLabel}</button>}
      </div>
      {error && <p className="note-composer__error" role="alert">{error}</p>}
    </div>
  );
}

/** #606: quick Ask composer right under the passage; sends at once and answers inline without creating a kept thread. */
function AskComposer({ onSend, onVoice, onCancel, autoFocus, followUp = false, disabled = false }: {
  onSend: (text: string) => Promise<unknown>;
  onVoice?: (draftText: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
  followUp?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n(), A = t.pageNotes.askCard;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    if (!text.trim() || busy || disabled) return;
    setBusy(true); setError(null);
    try { await onSend(text.trim()); setText(''); } catch { setError(t.pageNotes.saveFailed); } finally { setBusy(false); }
  };
  const placeholder = followUp ? A.followUp : A.placeholder;
  return (
    <div className="note-composer ask-composer">
      <textarea value={text} rows={2} maxLength={4000} autoFocus={autoFocus} placeholder={placeholder} aria-label={placeholder} disabled={disabled}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); }
        }} />
      <div className="note-composer__row">
        <NoteDictation value={text} onChange={setText} limit={4000} disabled={busy || disabled} />
        {onVoice && (
          <button type="button" className="ask-composer__voice" data-ask-voice disabled={busy || disabled} onClick={() => onVoice(text.trim())}>
            <Mic size={13} aria-hidden="true" />
            <span>{t.locale.startsWith('fr') ? 'À l’oral' : 'Voice'}</span>
          </button>
        )}
        {onCancel && <button type="button" className="note-composer__cancel" onClick={onCancel}>{t.pageNotes.cancel}</button>}
        <button type="button" className="note-composer__send" disabled={!text.trim() || busy || disabled} onClick={() => void send()}>{A.send}</button>
      </div>
      {error && <p className="note-composer__error" role="alert">{error}</p>}
    </div>
  );
}

/** #606: active inline Ask cards anchored under their passages. Closing deletes them so nothing stays. */
function InlineAsks({ state }: { state: PageNotesState }) {
  const repliesByAsk = useMemo(() => {
    const map = new Map<string, PageNote[]>();
    for (const note of state.notes) if (note.replyTo) map.set(note.replyTo, [...(map.get(note.replyTo) ?? []), note]);
    return map;
  }, [state.notes]);
  const visible = state.asks.filter(ask => {
    const hiddenAt = state.hiddenAsks[ask.id];
    return hiddenAt === undefined || (repliesByAsk.get(ask.id)?.length ?? 0) > hiddenAt;
  });
  const dismissers = useRef(new Map<string, () => void>());
  const latest = useRef({ visible, selection: state.selection }); latest.current = { visible, selection: state.selection };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || latest.current.selection ||
        document.querySelector('dialog[open], [role="dialog"]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const card = target?.closest<HTMLElement>('[data-inline-ask]');
      if (!card && isTypingTarget(event.target)) return;
      const id = card?.dataset.inlineAsk ?? latest.current.visible.at(-1)?.id;
      const close = id && dismissers.current.get(id);
      if (!close) return;
      event.preventDefault(); event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', keydown, true);
    return () => document.removeEventListener('keydown', keydown, true);
  }, []);
  return <>{visible.map(ask => <InlineAskCard key={ask.id} note={ask} replies={repliesByAsk.get(ask.id) ?? []} state={state} dismissers={dismissers.current} />)}</>;
}

function InlineAskCard({ note, replies, state, dismissers }: { note: PageNote; replies: PageNote[]; state: PageNotesState; dismissers: Map<string, () => void> }) {
  const { t } = useI18n(), A = t.pageNotes.askCard;
  const { observer } = usePrivacy();
  const card = useRef<HTMLElement>(null);
  const [minimized, setMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [followUpSending, setFollowUpSending] = useState(false);
  const [newTurn, setNewTurn] = useState<PageNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [editRequests, setEditRequests] = useState<Record<string, string>>({});
  const [clock, setClock] = useState(Date.now);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const [clickyBusy, setClickyBusy] = useState(false);
  const [suggestedInsert, setSuggestedInsert] = useState<LeClickyAskSuggestedInsert | null>(null);
  const [insertBusy, setInsertBusy] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const autoAskedRef = useRef<Set<string>>(new Set());

  const rect = state.askRects[note.id];
  const anchorTop = state.tops[note.id] ?? rect?.top ?? (state.ends[note.id] !== undefined ? state.ends[note.id] - 24 : 16);
  const anchorBottom = state.ends[note.id] ?? rect?.bottom ?? (state.tops[note.id] !== undefined ? state.tops[note.id] + 24 : 24);
  const anchorLeft = state.lefts[note.id] ?? rect?.left ?? POPOVER_EDGE;
  const turns = newTurn && !replies.some(reply => reply.id === newTurn.id) ? [...replies, newTurn] : replies;
  const pending = pendingAskTurn(note, turns);
  const latestAnswer = [...turns].reverse().find(turn => turn.author.kind === 'agent');
  const deadline = pending ? askDeadline(pending) : null;
  const slow = deadline !== null && clock >= deadline;
  const passage = note.anchor && 'selector' in note.anchor && note.anchor.selector
    ? note.anchor.selector.exact
    : note.anchor && 'figure' in note.anchor && note.anchor.figure
      ? (note.anchor.figure.part?.text ?? note.anchor.figure.label ?? '')
      : '';
  const latestQuestion = [...turns].reverse().find(turn => turn.author.kind === 'owner')?.text ?? note.text;

  const askClickyNow = useCallback(async (targetNote: PageNote) => {
    if (observer || isObserver()) return;
    setClickyBusy(true);
    setError(null);
    try {
      const priorTurns = turns.filter(turn => turn.id !== targetNote.id);
      const history: Array<{ role: 'user' | 'assistant'; text: string }> = [
        ...(targetNote.id !== note.id ? [{ role: 'user' as const, text: note.text }] : []),
        ...priorTurns.map(turn => ({
          role: (turn.author.kind === 'owner' ? 'user' : 'assistant') as 'user' | 'assistant',
          text: turn.text,
        })),
      ];
      const anchorEl = document.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(note.id)}"]`);
      const blockHost = anchorEl?.closest<HTMLElement>('[data-block-id], [data-block]');
      const blockId = blockHost?.dataset.blockId || blockHost?.dataset.block || undefined;
      const articleEl = document.querySelector<HTMLElement>('.ndoc__article[data-artifact-id]');
      const expectedRevision =
        state.place.store === 'artifact' && articleEl?.dataset.artifactId === state.place.id
          ? articleEl.dataset.artifactRevision || undefined
          : undefined;
      const res = await api.leclickyAsk({
        question: targetNote.text,
        passage: passage || undefined,
        pageId: state.place.id,
        store: state.place.store,
        blockId,
        expectedRevision,
        pageTitle: document.title || undefined,
        noteId: targetNote.id,
        history: history.length ? history : undefined,
        element: getSelectedElementContext(),
        persistReply: true,
      });
      if (res.savedReply) setNewTurn(res.savedReply);
      if (res.conflict) {
        setError(res.answer);
        setSuggestedInsert(null);
        state.reload();
        return;
      }
      setSuggestedInsert(res.suggestedInsert ?? null);
      state.reload();

      // 100× Direct Actions: live strikethrough rewrite / citation OR automatic Google Docs margin comment!
      if ((res.action === 'rewrite' || res.action === 'add_reference') && res.appliedRewrite) {
        const fr = t.locale.startsWith('fr');
        setActionBanner(
          res.action === 'add_reference'
            ? (fr ? '✓ Référence ajoutée en barré sur le bloc' : '✓ Reference added inline (track changes)')
            : (fr ? '✓ Modifié en barré sur le paragraphe' : '✓ Rewritten inline (track changes)'),
        );
        window.setTimeout(() => {
          state.hideAsk(note.id, turns.length + 1);
          void state.dismissAsk(note.id).catch(() => undefined);
        }, 950);
        return;
      }
      if (res.action === 'delegate_comment' && res.delegateComment) {
        const saved = await state.add({ kind: 'comment', text: res.delegateComment.text, askAgent: false }, note);
        state.setActive(saved.id);
        state.hideAsk(note.id, turns.length + 1);
        void state.dismissAsk(note.id).catch(() => undefined);
        return;
      }
    } catch {
      setError(A.clickyFailed);
    } finally {
      setClickyBusy(false);
    }
  }, [observer, turns, note, passage, state, A.clickyFailed, t.locale]);

  // Native Ask is powered by Clicky: run at 0 ms on native documents (so Ask/Edit feels instant like Cursor Cmd+K)
  // or when the creator session is gone; keep a short grace window only for live external page agents.
  useEffect(() => {
    if (observer || isObserver() || !pending) return;
    if (autoAskedRef.current.has(pending.id)) return;
    const code = pending.delivery?.code;
    const instant =
      state.place.store === 'artifact' ||
      (pending.delivery?.state === 'blocked' && (code === 'PAGE_CREATOR_GONE' || code === 'NOTE_OWNER_NOT_FOUND'));
    if (instant) {
      autoAskedRef.current.add(pending.id);
      void askClickyNow(pending);
      return;
    }
    const timer = window.setTimeout(() => {
      if (autoAskedRef.current.has(pending.id)) return;
      autoAskedRef.current.add(pending.id);
      void askClickyNow(pending);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [observer, pending, askClickyNow, state.place.store]);

  useEffect(() => {
    if (deadline === null || pending?.delivery?.state === 'blocked') return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0, deadline - Date.now()) + 20);
    return () => window.clearTimeout(timer);
  }, [deadline, pending?.delivery?.state]);

  useLayoutEffect(() => {
    const el = card.current, host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return;
    const place = () => {
      const bounds = visibleBounds(host);
      const room = Math.max(0, bounds.right - bounds.left);
      const width = Math.max(220, Math.min(440, room - 2 * POPOVER_EDGE));
      setPixels(el, 'width', width);
      const height = el.offsetHeight;
      const placed = placeAnchoredBar({ top: anchorTop, bottom: anchorBottom, left: anchorLeft, right: anchorLeft }, width, height, bounds, 8);
      const top = Math.max(8, placed.top);
      setPos(prev => prev && prev.top === top && prev.left === placed.left && prev.width === width ? prev : { top, left: placed.left, width });
    };
    return observeInFrame([host, el], place);
  }, [anchorTop, anchorBottom, anchorLeft, turns.length, slow, pending?.delivery?.state, clickyBusy]);

  const act = async (action: () => Promise<unknown>, failure = t.pageNotes.saveFailed) => {
    if (busy || followUpSending) return;
    setBusy(true); setError(null);
    try { await action(); } catch { setError(failure); } finally { setBusy(false); }
  };
  // Close hides immediately (never stuck on slow network or clickyBusy), then dismisses in background.
  const close = () => {
    state.hideAsk(note.id, replies.length);
    void state.dismissAsk(note.id).catch(() => undefined);
  };
  const escape = useRef(() => {});
  escape.current = () => {
    if (pending || clickyBusy) state.hideAsk(note.id, replies.length);
    else close();
  };
  useEffect(() => {
    dismissers.set(note.id, () => escape.current());
    return () => { dismissers.delete(note.id); };
  }, [dismissers, note.id]);

  // Clicking outside the inline Ask card (or back into the framed article) hides it cleanly when follow-up is empty.
  useEffect(() => {
    const hasTypedFollowUp = () =>
      Boolean(card.current?.querySelector<HTMLTextAreaElement>('textarea')?.value.trim());
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || card.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.note-bar, .flow-format-bar, .slash-page-menu, .flow-inline-panel, .oc-hud-root, [data-openclicky-ui], [data-clicky-stage]')) return;
      if (!hasTypedFollowUp()) state.hideAsk(note.id, replies.length);
    };
    const onBlur = () => {
      setTimeout(() => {
        if (document.activeElement?.tagName === 'IFRAME' && !hasTypedFollowUp()) {
          state.hideAsk(note.id, replies.length);
        }
      }, 0);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [note.id, replies.length, state]);

  const followUp = async (text: string) => {
    setFollowUpSending(true);
    try { setNewTurn(await state.add({ kind: 'reply', text, replyTo: note.id, askAgent: true }, note)); }
    finally { setFollowUpSending(false); }
  };
  const edit = (answer: PageNote) => void act(async () => {
    const at = turns.findIndex(turn => turn.id === answer.id);
    const question = turns.slice(0, at).reverse().find(turn => turn.author.kind === 'owner')?.text ?? note.text;
    const saved = await state.add({ kind: 'comment', text: passageEditRequest(A.editInstruction, question, answer.text), change: true }, note);
    setEditRequests(current => ({ ...current, [answer.id]: saved.id }));
    state.setActive(saved.id);
  });

  const canUseClicky = !observer && !isObserver();

  return (
    <section ref={card} className={`inline-ask${minimized ? ' inline-ask--minimized' : ''}`} role="region" aria-label={A.label} data-inline-ask={note.id} tabIndex={-1}
      style={pos ? { top: pos.top, left: pos.left, width: minimized ? Math.min(pos.width, 300) : pos.width } : { top: Math.max(8, Math.round(anchorBottom + 8)), left: POPOVER_EDGE, width: 380, visibility: 'hidden' }}>
      <header className="inline-ask__head">
        <p className="inline-ask__q" onClick={() => { if (minimized) setMinimized(false); }} style={minimized ? { cursor: 'pointer' } : undefined}>
          <span className="inline-ask__badge">{t.pageNotes.ask}</span>{note.text}
        </p>
        <div className="inline-ask__head-btns">
          <button
            type="button"
            className="inline-ask__close"
            data-inline-ask-minimize
            aria-label={minimized ? (t.locale.startsWith('fr') ? 'Déplier' : 'Expand') : (t.locale.startsWith('fr') ? 'Réduire' : 'Minimize')}
            title={minimized ? (t.locale.startsWith('fr') ? 'Déplier' : 'Expand') : (t.locale.startsWith('fr') ? 'Réduire' : 'Minimize')}
            onClick={() => setMinimized(v => !v)}
          >
            <Minus size={15} aria-hidden="true" />
          </button>
          <button type="button" className="inline-ask__close" data-inline-ask-close aria-label={A.close} title={A.close} onClick={close}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      {!minimized && <div className="inline-ask__body">
        {actionBanner && (
          <p className="inline-ask__status" role="status" style={{ color: 'var(--live-ink)', fontWeight: 600 }}>
            {actionBanner}
          </p>
        )}
        {turns.map(turn => turn.author.kind === 'owner'
          ? <p key={turn.id} className="inline-ask__q inline-ask__turn"><span className="inline-ask__badge">{t.pageNotes.you}</span>{turn.text}</p>
          : <div key={turn.id} className="inline-ask__answer inline-ask__turn">
            <p className="inline-ask__meta">
              <span className={`note-entry__who thread-author__name--${turn.author.provider}`}>{turn.author.name}</span>
              {formatNoteModelLabel(turn.authorModel, turn.authorProvider ?? turn.author.provider) && (
                <span className="note-entry__model" data-note-model={turn.authorModel ?? undefined}>
                  {formatNoteModelLabel(turn.authorModel, turn.authorProvider ?? turn.author.provider)}
                </span>
              )}
            </p>
            <Markdown className="md--chat inline-ask__text" text={turn.text} />
            <div className="inline-ask__actions">
              {turn === latestAnswer && suggestedInsert && (
                <button
                  type="button"
                  disabled={busy || insertBusy}
                  style={{ color: 'var(--live-ink)', fontWeight: 600 }}
                  onClick={() => void (async () => {
                    setInsertBusy(true);
                    setError(null);
                    try {
                      await api.applyArtifactRewrite(suggestedInsert.artifactId, {
                        expectedRevision: suggestedInsert.expectedRevision,
                        blockId: suggestedInsert.blockId,
                        field: suggestedInsert.field,
                        afterText: suggestedInsert.afterText,
                        feedback: `${latestQuestion} — ${suggestedInsert.summary}`,
                      });
                      setSuggestedInsert(null);
                      state.hideAsk(note.id, replies.length);
                      void state.dismissAsk(note.id).catch(() => undefined);
                    } catch {
                      setError(t.pageNotes.saveFailed);
                    } finally {
                      setInsertBusy(false);
                    }
                  })()}
                >
                  {insertBusy
                    ? (t.locale.startsWith('fr') ? 'Application…' : 'Applying…')
                    : (t.locale.startsWith('fr') ? '+ Intégrer en barré' : '+ Insert inline')}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => void act(async () => {
                await navigator.clipboard.writeText(turn.text); setCopied(turn.id);
              }, A.copyFailed)}>{copied === turn.id ? A.copied : A.copy}</button>
              {turn === latestAnswer && <>
                <button type="button" disabled={busy || followUpSending || Boolean(pending)} onClick={() => void act(() => state.promoteAsk(note.id))}>{A.save}</button>
                <button type="button" disabled={busy || followUpSending} onClick={() => editRequests[turn.id] ? state.setActive(editRequests[turn.id]) : edit(turn)}>
                  {editRequests[turn.id] ? A.openEdit : A.edit}
                </button>
              </>}
            </div>
          </div>)}
        {clickyBusy ? (
          <p className="inline-ask__waiting" role="status">{A.clickyAnswering}</p>
        ) : pending?.delivery?.state === 'blocked' ? (
          <p className="note-entry__delivery note-entry__delivery--blocked" role="status">
            {t.pageNotes.delivery(pending.delivery.state, pending.delivery.code, pending.delivery.via, pending.delivery.owner)}
            <button type="button" className="note-entry__send" disabled={busy} onClick={() => void act(async () => {
              const updated = await api.sendPageNote(pending.id);
              if (updated.replyTo) setNewTurn(updated);
              state.reload(); noteOutboxChanged();
            }, t.pageNotes.sendFailed)}>{t.pageNotes.retry}</button>
          </p>
        ) : pending && <p className="inline-ask__waiting" role="status">{slow ? A.noAnswerYet : A.waiting}</p>}
        {canUseClicky && pending && !clickyBusy && (
          <div className="inline-ask__tools">
            <button type="button" disabled={busy} onClick={() => void askClickyNow(pending)}>
              <Sparkles size={13} aria-hidden="true" />{A.clickyInstant}
            </button>
          </div>
        )}
        {latestAnswer && <AskComposer followUp disabled={busy || clickyBusy || Boolean(pending)} onSend={followUp} />}
        {error && <p className="note-composer__error" role="alert">{error}</p>}
      </div>}
    </section>
  );
}

function DraftCard({ state, draft, focus = !draft.restored }: { state: PageNotesState; draft: Draft; focus?: boolean }) {
  const { t } = useI18n();
  const { requests } = useAttention();
  const modelSelection = useNoteModelSelection();
  const cardRef = useRef<HTMLDivElement>(null);
  // When opened in the margin (not inside a floating popover), scroll the full draft card into view so Save is reachable.
  useEffect(() => { if (focus && !draft.float) cardRef.current?.scrollIntoView({ block: 'nearest' }); }, [focus, draft.float, draft.intent]);
  const dual = state.place.store === 'page' || state.place.store === 'artifact';
  const showModelPicker = dual;
  const chosenModel = showModelPicker && modelSelection.selected ? { provider: modelSelection.selected.provider, model: modelSelection.selected.model } : {};
  const hasOpen = requests.some(request => tabOf(request) === 'owe' && linkedReaders(request).some(ref => ref.store === state.place.store && ref.id === state.place.id));
  if (draft.intent === 'ask') return <div ref={cardRef} className="note-card note-card--draft note-card--ask">
    <div className="note-card__ask-head">
      <span className="inline-ask__badge">{t.pageNotes.ask}</span>
      <PageAgentSwitch state={state} compact />
      {showModelPicker && <NoteModelSelect selection={modelSelection} />}
      <button type="button" className="inline-ask__close" data-ask-draft-close aria-label={t.pageNotes.cancel} title={t.pageNotes.cancel} onClick={() => state.setDraft(null)}>
        <X size={15} aria-hidden="true" />
      </button>
    </div>
    {draft.selector && <Quote text={draft.selector.exact} />}
    {draft.figure && <FigureQuote figure={draft.figure} />}
    <AskComposer
      onCancel={() => state.setDraft(null)}
      onVoice={!isObserver() ? (draftText) => {
        const passageText = draft.selector?.exact ?? (draft.figure ? figureLine(t, draft.figure) : '');
        state.setDraft(null);
        void askInRealtimeVoice({
          question: draftText || (passageText
            ? (t.locale.startsWith('fr') ? `Explique-moi ce passage simplement : « ${passageText.slice(0, 220)} »` : `Explain this passage briefly: "${passageText.slice(0, 220)}"`)
            : (t.locale.startsWith('fr') ? 'Explique-moi cet élément.' : 'Explain this element.')),
          passage: passageText || undefined,
          pageTitle: document.title || undefined,
          element: getSelectedElementContext(),
        });
      } : undefined}
      autoFocus={focus}
      onSend={async text => {
        const note = await state.add({ kind: 'ask', text, selector: draft.selector, figure: draft.figure ?? null, askAgent: true, ...chosenModel });
        state.rememberAskRect(note.id, draft.float);
        state.setDraft(null);
      }}
    />
  </div>;
  if (draft.intent === 'feedback') return <div ref={cardRef} className="note-card note-card--draft note-card--feedback">
    {draft.selector && <Quote text={draft.selector.exact} />}
    {draft.figure && <FigureQuote figure={draft.figure} />}
    <FeedbackComposer onCancel={() => state.setDraft(null)} autoFocus={focus}
      onSend={async (reasons, text) => { const note = await state.add({ kind: 'feedback', text, reasons, selector: draft.selector, figure: draft.figure ?? null }); state.setDraft(null); state.selectThread(note.id); }} />
  </div>;
  return (
    <div ref={cardRef} className="note-card note-card--draft">
      {draft.selector && <Quote text={draft.selector.exact} />}
      {draft.figure && <FigureQuote figure={draft.figure} />}
      <div className="note-card__controls">
        <PageAgentSwitch state={state} compact />
        {showModelPicker && <NoteModelSelect selection={modelSelection} />}
      </div>
      {/* #606: Comment offers Keep (nobody told) or Send to the agent (answers in thread). */}
      <Composer autoFocus={focus} draftKey={state.draftKey} placeholder={draft.ask && state.place.store === 'source' ? t.pageNotes.askPlaceholder : t.pageNotes.placeholder} dual={dual} inboxHold={hasOpen} askDefault={dual ? false : draft.ask ?? true}
        askLabel={state.place.store === 'source' ? t.pageNotes.askTutorBox : undefined} sendLabel={t.pageNotes.save} onCancel={() => state.setDraft(null)}
        onSend={async (text, askAgent) => {
          const note = await state.add({ kind: 'comment', text, selector: draft.selector, figure: draft.figure ?? null, askAgent, ...(askAgent ? chosenModel : {}) });
          state.setDraft(null);
          if (askAgent) state.setActive(note.id); else state.selectThread(note.id);
        }} />
    </div>
  );
}

/** #483: a figure anchor, said in words: its caption, else its kind. #538: the selected label first, when there is one. */
export const figureLine = (t: ReturnType<typeof useI18n>['t'], figure: FigureAnchor) => figure.part ? t.pageNotes.figurePart(figure.part.text, figure.label) : t.pageNotes.figure(figure.label, figure.tag);
function FigureQuote({ figure }: { figure: FigureAnchor }) {
  const { t } = useI18n();
  return <blockquote className="note-card__quote note-card__quote--figure">{figureLine(t, figure)}</blockquote>;
}

/** #483: feedback on how the output was made: short reasons (one click each) and an optional note. Nothing is sent. */
function FeedbackComposer({ onSend, onCancel, autoFocus }: { onSend: (reasons: FeedbackReason[], text: string) => Promise<unknown>; onCancel: () => void; autoFocus?: boolean }) {
  const { t } = useI18n(), F = t.pageNotes.feedback;
  const [reasons, setReasons] = useState<FeedbackReason[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = reasons.length > 0 || text.trim().length > 0;
  // Focus the first reason, as a comment draft focuses its box: the reader scrolls only when the draft is out of view.
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) group.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  const send = async () => {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    try { await onSend(reasons, text.trim()); } catch { setError(t.pageNotes.saveFailed); } finally { setBusy(false); }
  };
  return <div className="note-composer feedback-composer">
    <p className="feedback-composer__title">{F.title}</p>
    <div ref={group} className="feedback-composer__reasons" role="group" aria-label={F.reasonsLabel}>
      {FEEDBACK_REASONS.map(reason => <button key={reason} type="button" className="feedback-chip" aria-pressed={reasons.includes(reason)}
        onClick={() => setReasons(old => old.includes(reason) ? old.filter(item => item !== reason) : [...old, reason])}>{F.reasons[reason]}</button>)}
    </div>
    <textarea value={text} rows={2} maxLength={4000} placeholder={F.note} aria-label={F.note} onChange={event => setText(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
    <p className="feedback-composer__hint">{F.noAnswer}</p>
    <div className="note-composer__row">
      <NoteDictation value={text} onChange={setText} limit={4000} disabled={busy} />
      <button type="button" className="note-composer__cancel" onClick={onCancel}>{t.pageNotes.cancel}</button>
      <button type="button" className="note-composer__send" disabled={!ready || busy} title={ready ? undefined : F.needOne} onClick={() => void send()}>{F.send}</button>
    </div>
    {error && <p className="note-composer__error" role="alert">{error}</p>}
  </div>;
}

const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { timeZone: boardTimezone(), day: '2-digit', month: '2-digit' });
const clockOf = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: boardTimezone(), hour: '2-digit', minute: '2-digit' });

/**
 * #491: the quiet mark of a « Change it now » thread, at its passage: waiting for the agent, working since a time, the page
 * was updated (one click shows the new version), changed on a day (opens the fold in the thread), or not changed and why.
 * It reads the stored state, so it survives a reload. Text and controls only: nothing moves when it changes state.
 */
function ChangeMark({ note, state }: { note: PageNote; state: PageNotesState }) {
  const { t } = useI18n(), C = t.pageNotes.change;
  const change = note.change;
  if (!change || note.replyTo) return null;
  if (change.state === 'requested') return <p className="change-mark change-mark--waiting" data-change="requested" role="status">{C.waiting}</p>;
  if (change.state === 'working') return <p className="change-mark change-mark--working" data-change="working" role="status">{C.working(change.workingAt ? clockOf(change.workingAt) : '')}</p>;
  if (change.state === 'declined') return <p className="change-mark change-mark--declined" data-change="declined" role="status">{C.notChanged(change.reason ?? null)}</p>;
  const shown = changeShows(change, state.place) === 'new';
  return shown
    ? <p className="change-mark change-mark--changed" data-change="changed">
        <button type="button" onClick={event => { event.stopPropagation(); state.setActive(note.id); }}>{C.changedOn(dayOf(change.settledAt ?? change.requestedAt))}</button>
      </p>
    : <p className="change-mark change-mark--updated" data-change="updated" role="status">
        <span>{C.updated}</span>
        {!isObserver() && <button type="button" onClick={event => { event.stopPropagation(); state.showVersion(note); }}>{C.showNew}</button>}
      </p>;
}

/**
 * #491: « Changed on DD/MM after your comment »: his words, the passage as it was (text, or the figure in a static
 * <BoardCanvas>: sanitized, no scripts, no network, in the Board theme), and where it is now. The old passage was stored in the thread when he asked. An observer gets none of it.
 */
function ChangeFold({ note, state }: { note: PageNote; state: PageNotesState }) {
  const { t } = useI18n(), C = t.pageNotes.change;
  const change = note.change;
  if (!change || change.state !== 'changed') return null;
  const figure = Boolean(note.anchor?.figure) || Boolean(change.newAnchor?.figure) || Boolean(change.oldHtml);
  const now = change.newAnchor?.selector?.exact ?? null;
  return <details className="change-fold" data-change-fold open>
    <summary>{C.changedOn(dayOf(change.settledAt ?? change.requestedAt))} · {C.versions(change.fromVersion, change.toVersion ?? change.fromVersion)}</summary>
    <div className="change-fold__body">
      {note.text && <div className="change-fold__words"><p className="change-fold__label">{C.yourWords}</p><p>{note.text}</p></div>}
      <div className="change-fold__pair">
        {(change.oldText || change.oldHtml || figure) && <div className="change-fold__before"><p className="change-fold__label">{C.before}</p>
          {change.oldHtml
            ? <BoardCanvas html={change.oldHtml} mode="static" title={C.oldFigure} className="change-fold__figure" />
            : change.oldText ? <blockquote className="note-card__quote change-fold__old">{change.oldText}</blockquote>
            : <p className="change-fold__note">{C.oldFigureMissing(change.fromVersion)}</p>}
        </div>}
        <div className="change-fold__after"><p className="change-fold__label">{C.now}</p>
          {now ? <blockquote className="note-card__quote">{now}</blockquote> : <p className="change-fold__note">{figure ? C.newFigure : t.pageNotes.change.updated}</p>}
        </div>
      </div>
    </div>
  </details>;
}

/** #483: under his feedback, the settle line, or who settles it and when. */
function FeedbackLine({ note }: { note: PageNote }) {
  const { t } = useI18n(), F = t.pageNotes.feedback;
  const feedback = note.feedback;
  if (!feedback) return null;
  const settle = feedback.settle;
  if (!settle && feedback.working) return <p className="feedback-line feedback-line--working" data-feedback="working" role="status">
    {F.onIt(feedback.working.by?.kind === 'agent' ? feedback.working.by.name : F.maker, clockOf(feedback.working.at), feedback.working.text)}</p>;
  if (!settle) return <p className="feedback-line feedback-line--open">{F.waiting(F.kinds[feedback.outputKind] ?? feedback.outputKind, F.owner(feedback.owner))}</p>;
  return <p className="feedback-line feedback-line--settled">
    <strong>{settle.outcome === 'changed' ? F.changed : F.noChange}</strong> {settle.text}
    {settle.rule && <span className="feedback-line__rule"><code className="thread-reference">{settle.rule}</code>{settle.file && <> · <code className="thread-reference">{settle.file}</code></>}</span>}
    <span className="feedback-line__by">{F.settledBy(settle.by.kind === 'agent' ? settle.by.name : t.pageNotes.you, time(settle.at))}</span>
  </p>;
}

/** #483: the reasons he clicked, as small chips. */
function FeedbackReasons({ note }: { note: PageNote }) {
  const { t } = useI18n(), F = t.pageNotes.feedback;
  if (!note.feedback?.reasons.length) return null;
  return <p className="feedback-reasons">{note.feedback.reasons.map(reason => <span key={reason} className="feedback-chip feedback-chip--static">{F.reasons[reason] ?? reason}</span>)}</p>;
}

function Quote({ text }: { text: string }) {
  return <blockquote className="note-card__quote">{text.length > 160 ? `${text.slice(0, 157)}…` : text}</blockquote>;
}

/**
 * The card is shared by page margins, native documents, video notes and Notes. A short thread keeps its content height.
 * A long one stops at THREAD_CARD_HEIGHT, and its latest reply is cut at a whole line, never through a line of text.
 */
export function ThreadCard({ note, replies, state }: { note: PageNote; replies: PageNote[]; state: PageNotesState }) {
  const { t } = useI18n();
  const { observer } = usePrivacy();
  const canDelete = !observer && !isObserver();
  const [deleting, setDeleting] = useState(false);
  const [draft] = useThreadDraft(threadDraftKey(note.store, note.pageId, note.id));
  const latest = replies.at(-1);
  const open = () => state.setActive(note.id);
  const handleDelete = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!canDelete || deleting) return;
    setDeleting(true);
    try { await state.removeNote(note.id, true); }
    catch { /* delete failure handled silently; card stays visible */ }
    finally { setDeleting(false); }
  };
  const cardRef = useRef<HTMLElement>(null), latestRef = useRef<HTMLDivElement>(null), replyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = cardRef.current, box = latestRef.current, reply = replyRef.current;
    if (!card) return;
    const fit = () => {
      // Measure the whole content first, without a clamp and without the fixed height.
      card.style.height = ''; card.style.maxHeight = 'none';
      if (reply) { reply.style.webkitLineClamp = ''; reply.classList.remove('thread-card__reply--clamped'); }
      const natural = card.scrollHeight;
      card.style.maxHeight = `${THREAD_CARD_HEIGHT}px`;
      if (natural <= THREAD_CARD_HEIGHT || !box || !reply) return;
      card.style.height = `${THREAD_CARD_HEIGHT}px`;
      const lineHeight = parseFloat(getComputedStyle(reply).lineHeight) || 20;
      const room = box.clientHeight - (reply.offsetTop - box.offsetTop);
      reply.style.webkitLineClamp = String(Math.max(1, Math.floor((room + 0.5) / lineHeight)));
      reply.classList.add('thread-card__reply--clamped');
    };
    let width: number | undefined;
    return observeInFrame([card], () => {
      const next = card.getBoundingClientRect().width;
      if (width === undefined || Math.abs(next - width) >= 1) { width = next; fit(); }
    });
  }, [note.text, latest?.text, latest?.id, replies.length, Boolean(draft), Boolean(note.continuedInChat)]);
  return (
    <article ref={cardRef} id={`note-${note.id}`} data-thread-card={note.id} role="button" tabIndex={0}
      aria-label={t.pageNotes.thread.openThread(note.text || note.anchor?.selector?.exact || (note.kind === 'feedback' ? t.pageNotes.kind.feedback : t.pageNotes.kind.highlight))}
      aria-expanded={state.active === note.id && state.panelOpen} aria-controls="comment-thread-panel"
      className={`note-card thread-card${state.active === note.id ? ' note-card--active' : ''}${note.status === 'resolved' ? ' note-card--resolved' : ''}`}
      style={{ maxHeight: THREAD_CARD_HEIGHT }} onClick={open}
      onFocus={event => { if (event.target === event.currentTarget) state.selectThread(note.id); }}
      onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(); } }}>
      <AuthorLine note={note} />
      {note.kind === 'feedback' && <><p className="thread-card__kind">{t.pageNotes.kind.feedback}</p><FeedbackReasons note={note} /></>}
      {(note.kind !== 'feedback' || note.text) && (note.text
        ? <div className="thread-card__question"><Markdown text={note.text} className="md--chat md--comment-preview" /></div>
        : <p className="thread-card__question">{note.anchor?.selector?.exact || (note.anchor?.figure ? figureLine(t, note.anchor.figure) : t.pageNotes.kind.highlight)}</p>)}
      {note.kind === 'feedback' && <FeedbackLine note={note} />}
      <ChangeMark note={note} state={state} />
      {note.imported && note.imported.links.length > 0 && <ImportedLinks note={note} />}
      {note.anchor?.video && <p className="thread-card__video">{t.pageNotes.videoAt(formatTime(note.anchor.video.time))}
        {state.place.store === 'artifact' && note.revision !== state.place.revision && <a href={`?revision=${note.revision}#note-${note.id}`} onClick={event => event.stopPropagation()}> · {t.pageNotes.originalVideo}</a>}
      </p>}
      {note.kind !== 'feedback' && <div ref={latestRef} className="thread-card__latest">
        {latest && <><AuthorLine note={latest} /><div ref={replyRef} className="thread-card__reply"><Markdown text={latest.text} className="md--chat md--comment-preview" /></div></>}
      </div>}
      {note.kind !== 'feedback' ? <div className="thread-card__foot">
        <span>{t.pageNotes.thread.replies(replies.length)}</span>
        {note.kind === 'comment' && !note.askAgent && !note.batchId && replies.length === 0 && <span className="thread-card__kept">{t.pageNotes.keptShort}</span>}
        {draft && <span className="thread-card__draft">{t.pageNotes.thread.draft}</span>}
        <span className="thread-card__foot-right">
          <span className="thread-card__open">{t.pageNotes.thread.open}</span>
          {canDelete && (
            <button type="button" className="note-delete-btn thread-card__delete" data-note-delete={note.id} disabled={deleting}
              aria-label={t.pageNotes.deleteThread} title={t.pageNotes.deleteThread} onClick={event => void handleDelete(event)}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          )}
        </span>
      </div> : canDelete && <div className="thread-card__foot">
        <span className="thread-card__foot-right">
          <button type="button" className="note-delete-btn thread-card__delete" data-note-delete={note.id} disabled={deleting}
            aria-label={t.pageNotes.deleteThread} title={t.pageNotes.deleteThread} onClick={event => void handleDelete(event)}>
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </span>
      </div>}
      {note.continuedInChat && <ContinuedLink note={note} />}
      {note.status === 'resolved' && <span className="sr-only">{t.pageNotes.resolve}</span>}
    </article>
  );
}
// Timestamp comments already use this export. They open the same panel as passage comments.
export const NoteThread = ThreadCard;

/** The sources his comment connects (an imported annotation): each opens that source. */
function ImportedLinks({ note }: { note: PageNote }) {
  const { t } = useI18n();
  const reveal = useRevealPrivate(note);
  return <p className="thread-card__links">{t.pageNotes.connects} {note.imported!.links.map((link, index) => link.private && !reveal ? <span key={link.sourceId}>{index > 0 && ', '}{t.pageNotes.privateSource}</span> : <span key={link.sourceId}>{index > 0 && ', '}
    <a href={`/sources/${encodeURIComponent(link.sourceId)}`} onClick={event => { event.stopPropagation(); if (event.metaKey || event.ctrlKey) return; event.preventDefault(); navigate(`/sources/${encodeURIComponent(link.sourceId)}`); }}>{link.title ?? link.sourceId}</a>
  </span>)}</p>;
}

/** An imported note: his own words as he said them, why the sources connect, and who entered it for him. */
/** A link to a private source stays masked until he reveals private text; the Show control appears once one is masked. */
function useRevealPrivate(note: PageNote): boolean {
  const { reveal, found } = usePrivacy();
  const masked = Boolean(note.imported?.links.some(link => link.private));
  useEffect(() => { if (masked) found(); }, [masked, found]);
  return reveal;
}

function ImportedDetail({ note }: { note: PageNote }) {
  const { t } = useI18n();
  const imported = note.imported!;
  const reveal = useRevealPrivate(note);
  return <div className="note-entry__imported">
    {imported.links.map(link => link.private && !reveal ? <p key={link.sourceId} className="note-entry__connects">{t.pageNotes.connects} {t.pageNotes.privateSource}</p> : <p key={link.sourceId} className="note-entry__connects">{t.pageNotes.connects}{' '}
      <a href={`/sources/${encodeURIComponent(link.sourceId)}`} onClick={event => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); navigate(`/sources/${encodeURIComponent(link.sourceId)}`); }}>{link.title ?? link.sourceId}</a>
      {link.why ? ` · ${link.why}` : ''}</p>)}
    {imported.original && imported.original !== note.text && <details className="note-entry__original"><summary>{t.pageNotes.yourWords}</summary><p>{imported.original}</p></details>}
    <p className="note-entry__via">{t.pageNotes.enteredBy(imported.enteredBy)}</p>
  </div>;
}

function AuthorLine({ note }: { note: PageNote }) {
  const { t } = useI18n();
  const modelBadge = note.author.kind === 'agent' ? formatNoteModelLabel(note.authorModel, note.authorProvider ?? note.author.provider) : null;
  return <p className="thread-author">
    <span className={`thread-author__name${note.author.kind === 'agent' ? ` thread-author__name--${note.author.provider}` : ''}`}>
      {note.author.kind === 'owner' ? t.pageNotes.you : note.author.name}
    </span>
    <time dateTime={note.createdAt}>{time(note.createdAt)}</time>
    {modelBadge && <span className="note-entry__model" data-note-model={note.authorModel ?? undefined}>{modelBadge}</span>}
  </p>;
}

function ContinuedLink({ note }: { note: PageNote }) {
  const { t } = useI18n();
  const resource = useResource(`thread-chat-receipt:${note.id}:${note.continuedInChat?.turnId}`, (_, signal) => api.threadChatReceipt(note.id, signal));
  if (!note.continuedInChat) return null;
  const label = t.pageNotes.thread.continuedAt(new Date(note.continuedInChat.at).toLocaleTimeString('en-GB', { timeZone: boardTimezone(), hour: '2-digit', minute: '2-digit' }));
  return resource.data ? <a className="thread-continued" href={resource.data.url} onClick={event => event.stopPropagation()}>{label}</a>
    : <span className="thread-continued">{label}</span>;
}

export function ThreadPanel({ note, replies, state, margin }: {
  note: PageNote; replies: PageNote[]; state: PageNotesState; margin: { current: HTMLElement | null };
}) {
  const { t } = useI18n();
  const { observer } = usePrivacy();
  const canDelete = !observer && !isObserver();
  const modelSelection = useNoteModelSelection();
  const panel = useRef<HTMLElement>(null);
  // The second click of a double click on the card lands on the sheet that just opened over it. It must not close or resolve it.
  const openedAt = useRef(performance.now());
  const preferred = useColumnWidth('commentThread');
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [box, setBox] = useState({ right: 12, top: 48, width: 560, phone: false });
  const [error, setError] = useState<string | null>(null);
  const [continuing, setContinuing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [section, setSection] = useState('');
  const wanted = previewWidth ?? preferred;
  useLayoutEffect(() => {
    const host = margin.current?.closest<HTMLElement>('.pages-viewer,.ndoc-view,.notes-editor');
    const measure = () => {
      const rect = host?.getBoundingClientRect();
      const phone = innerWidth <= 600;
      setBox({ right: phone ? 0 : Math.max(12, innerWidth - (rect?.right ?? innerWidth) + 8),
        top: phone ? 0 : Math.max(48, Math.min(rect?.top ?? 48, innerHeight - 360)),
        width: phone ? innerWidth : Math.max(0, Math.min(wanted, innerWidth - 24, (rect?.width ?? innerWidth) - 16)), phone });
    };
    return observeInFrame(host ? [host] : [], measure);
  }, [margin, wanted]);
  useEffect(() => { panel.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const controller = new AbortController();
    api.threadChatPreview(note.id, controller.signal).then(value => setSection(value.section), () => {});
    return () => controller.abort();
  }, [note.id]);
  // A phone sheet owns focus; the page's scroll position stays untouched.
  useEffect(() => {
    if (!box.phone) return;
    const host = margin.current?.closest<HTMLElement>('.pages-viewer,.ndoc-view,.notes-editor');
    const previous = host?.inert;
    if (host) host.inert = true;
    return () => { if (host) host.inert = previous ?? false; };
  }, [box.phone, margin]);
  const close = () => {
    state.setPanelOpen(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-thread-card="${note.id}"]`)?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
        document.querySelector('dialog[open], [aria-modal="true"]:not(.thread-panel)')) return;
      event.preventDefault(); close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [note.id, state.setPanelOpen]);
  const toggle = async () => {
    setError(null);
    try { await api.setPageNoteStatus(note.id, note.status === 'resolved' ? 'open' : 'resolved'); state.reload(); noteOutboxChanged(); close(); }
    catch { setError(t.pageNotes.saveFailed); }
  };
  const deleteThread = async () => {
    if (!canDelete || deleting) return;
    setDeleting(true); setError(null);
    try { await state.removeNote(note.id, true); }
    catch { setError(t.pageNotes.saveFailed); }
    finally { setDeleting(false); }
  };
  const continueChat = async () => {
    if (continuing) return;
    setContinuing(true); setError(null);
    try {
      const draft = await api.threadChatPreview(note.id);
      state.setPanelOpen(false);
      openThreadChat(draft, () => state.setPanelOpen(true), () => { state.reload(); readerChanged(changeKind(note.store), note.pageId); });
    } catch { setError(t.pageNotes.thread.continueFailed); }
    finally { setContinuing(false); }
  };
  const entries = [note, ...replies];
  const lastEntry = entries[entries.length - 1];
  const showModelPicker = state.place.store === 'page' || state.place.store === 'artifact';
  // #483: feedback expects no answer in the thread: no reply, no chat.
  const isFeedback = note.kind === 'feedback';
  const canContinue = !isFeedback && entries.some(entry => entry.author.kind === 'agent' || entry.askAgent || entry.batchId);
  return createPortal(<section ref={panel} id="comment-thread-panel" className={`thread-panel${box.phone ? ' thread-panel--phone' : ''}`}
    role="dialog" aria-label={t.pageNotes.thread.label} aria-modal={box.phone || undefined}
    onClickCapture={event => { if (event.detail > 1 && performance.now() - openedAt.current < 600) { event.preventDefault(); event.stopPropagation(); } }}
    style={{ top: box.top, right: box.right, width: box.width, '--thread-top': `${box.top}px` } as CSSProperties}
    onKeyDown={event => {
      if (!box.phone || event.key !== 'Tab') return;
      const items = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],textarea,input,select,[tabindex="0"]');
      if (!items?.length) return;
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }}>
    {!box.phone && <ColumnResize column="commentThread" right width={box.width} min={360} max={Math.min(800, innerWidth - 24)}
      onPreview={setPreviewWidth} onCommit={value => columnStore.setWidth('commentThread', value)} />}
    <header className="thread-panel__head">
      <button type="button" aria-label={t.pageNotes.thread.back} onClick={close}><ArrowLeft size={18} aria-hidden="true" /></button>
      <h2>{t.pageNotes.thread.title}{section ? ` · ${section}` : ''}</h2>
      <button type="button" onClick={() => void toggle()}>
        {note.status === 'resolved' ? <RotateCcw size={15} aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
        {note.status === 'resolved' ? t.pageNotes.reopen : t.pageNotes.resolve}
      </button>
      {canDelete && (
        <button type="button" className="note-delete-btn" data-thread-delete={note.id} disabled={deleting}
          aria-label={t.pageNotes.deleteThread} title={t.pageNotes.deleteThread} onClick={() => void deleteThread()}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      )}
      {!box.phone && <button type="button" aria-label={t.pageNotes.close} onClick={close}><X size={18} aria-hidden="true" /></button>}
    </header>
    <div className="thread-panel__body">
      {note.anchor?.selector && <Quote text={note.anchor.selector.exact} />}
      {note.anchor?.figure && <FigureQuote figure={note.anchor.figure} />}
      <ChangeMark note={note} state={state} />
      <ChangeFold note={note} state={state} />
      {entries.map(entry => {
        const waiting = entry === lastEntry && entry.author.kind === 'owner' && entry.askAgent && note.status === 'open'
          && entry.delivery?.state !== 'blocked' && entry.delivery?.state !== 'uncertain';
        return <Entry key={entry.id} note={entry} state={state} waiting={waiting} />;
      })}
      {note.change?.state === 'declined' && <p className="change-fold__note">{t.pageNotes.change.declinedKept}</p>}
      {isFeedback && <FeedbackLine note={note} />}
      {note.continuedInChat && <ContinuedLink note={note} />}
    </div>
    {!isFeedback && <div className="thread-panel__composer">
      <Composer key={note.id} draftKey={threadDraftKey(note.store, note.pageId, note.id)} placeholder={t.pageNotes.replyPlaceholder}
        askDefault={note.askAgent || note.author.kind === 'agent' || replies.some(reply => reply.askAgent || reply.author.kind === 'agent')}
        askLabel={state.place.store === 'source' ? t.pageNotes.askTutorBox : undefined}
        modelControl={showModelPicker ? <NoteModelSelect selection={modelSelection} /> : undefined}
        sendLabel={t.pageNotes.send}
        onSend={(text, askAgent) => state.add({
          kind: 'reply', text, replyTo: note.id, askAgent,
          ...(askAgent && showModelPicker && modelSelection.selected ? { provider: modelSelection.selected.provider, model: modelSelection.selected.model } : {}),
        })} />
      {error && <p className="note-composer__error" role="alert">{error}</p>}
    </div>}
    {isFeedback ? error && <p className="note-composer__error" role="alert">{error}</p>
      : <footer className="thread-panel__footer"><span>{t.pageNotes.thread.messages(entries.length)}</span>
      <button type="button" disabled={continuing || !canContinue} title={!canContinue ? t.pageNotes.thread.continueUnavailable : undefined} onClick={() => void continueChat()}>{t.pageNotes.thread.continueInChat}</button></footer>}
  </section>, document.body);
}

export function FoldedEntryText({ text }: { text: string }) {
  const { t } = useI18n();
  const element = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false), [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = element.current; if (!node) return;
    const measure = () => {
      // Measure text lines without the clamp. Paragraph spacing and chip borders are not extra lines.
      const copy = node.cloneNode(true) as HTMLElement;
      copy.classList.remove('note-entry__text--folded');
      Object.assign(copy.style, { position: 'fixed', visibility: 'hidden', pointerEvents: 'none', top: '-100000px', left: '0',
        width: `${node.getBoundingClientRect().width}px`, maxHeight: 'none', display: 'block' });
      node.parentElement!.appendChild(copy);
      try {
        const lineHeight = parseFloat(getComputedStyle(node).lineHeight), tops: number[] = [];
        const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          const range = document.createRange(); range.selectNodeContents(text);
          for (const rect of range.getClientRects()) if (rect.height > 0 && !tops.some(top => Math.abs(top - rect.top) < lineHeight / 3)) tops.push(rect.top);
        }
        setLong(overSixLines(tops.length * lineHeight, lineHeight));
      } finally { copy.remove(); }
    };
    return observeInFrame([node], measure);
  }, [text]);
  return <div className="thread-entry-text">
    <div ref={element} className={`note-entry__text${expanded ? '' : ' note-entry__text--folded'}`}>
      {text.split(/\n{2,}/).map((paragraph, index) => <p key={index}>{referenceParts(paragraph).map((part, i) => part.reference
        ? <code key={i} className="thread-reference">{part.text}</code> : part.text)}</p>)}
    </div>
    {long && <button type="button" className="thread-show-more" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? t.pageNotes.thread.showLess : t.pageNotes.thread.showMore}</button>}
  </div>;
}

function Entry({ note, state, waiting = false }: { note: PageNote; state: PageNotesState; waiting?: boolean }) {
  const { t } = useI18n();
  const { observer } = usePrivacy();
  const canDelete = !observer && !isObserver();
  const { requests } = useAttention();
  const hasOpen = requests.some(request => tabOf(request) === 'owe' && linkedReaders(request).some(ref => ref.store === state.place.store && ref.id === state.place.id));
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = note.author.kind === 'owner';
  const modelBadge = note.author.kind === 'agent' ? formatNoteModelLabel(note.authorModel, note.authorProvider ?? note.author.provider) : null;
  const save = async () => {
    setError(null);
    try { await api.editPageNote(note.id, text); setEditing(false); state.reload(); noteOutboxChanged(); }
    catch { setError(t.pageNotes.saveFailed); }
  };
  const send = async () => {
    setSending(true); setError(null);
    try { await api.sendPageNote(note.id); state.reload(); noteOutboxChanged(); }
    catch { setError(t.pageNotes.sendFailed); }
    finally { setSending(false); }
  };
  const remove = async () => {
    if (!canDelete || deleting) return;
    setDeleting(true); setError(null);
    try { await state.removeNote(note.id, !note.replyTo); }
    catch { setError(t.pageNotes.saveFailed); }
    finally { setDeleting(false); }
  };
  const kind = note.kind === 'comment' || note.kind === 'reply' ? null : t.pageNotes.kind[note.kind];
  const deliveryProblem = note.delivery?.state === 'blocked' || note.delivery?.state === 'uncertain';
  return (
    <div className={`note-entry note-entry--${mine ? 'owner' : 'agent'}`}>
      <p className="note-entry__meta">
        <span className={`note-entry__who${note.author.kind === 'agent' ? ` thread-author__name--${note.author.provider}` : ''}`}>{mine ? t.pageNotes.you : note.author.kind === 'agent' ? note.author.name : ''}</span>
        {kind && <span className={`note-entry__kind note-entry__kind--${note.kind}`}>{kind}</span>}
        <span className="note-entry__when">{time(note.createdAt)}{note.versions.length > 0 && ` · ${t.pageNotes.edited}`}</span>
        {modelBadge && <span className="note-entry__model" data-note-model={note.authorModel ?? undefined}>{modelBadge}</span>}
        <span className="note-entry__actions">
          {mine && !editing && <button type="button" className="note-entry__edit" onClick={event => { event.stopPropagation(); setText(note.text); setEditing(true); }}>{t.pageNotes.edit}</button>}
          {canDelete && !editing && (
            <button type="button" className="note-delete-btn" data-entry-delete={note.id} disabled={deleting}
              aria-label={t.pageNotes.deleteMessage} title={t.pageNotes.deleteMessage} onClick={event => { event.stopPropagation(); void remove(); }}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          )}
        </span>
      </p>
      {editing
        ? <div className="note-composer">
            <textarea value={text} rows={2} autoFocus onChange={event => setText(event.target.value)} onClick={event => event.stopPropagation()} />
            <div className="note-composer__row">
              <button type="button" className="note-composer__cancel" onClick={() => setEditing(false)}><X size={14} aria-hidden="true" />{t.pageNotes.cancel}</button>
              <button type="button" className="note-composer__send" onClick={() => void save()}>{t.pageNotes.save}</button>
            </div>
          </div>
        : note.text && <Markdown text={note.text} className="md--chat note-entry__md" />}
      {note.kind === 'feedback' && <FeedbackReasons note={note} />}
      {note.imported && <ImportedDetail note={note} />}
      {note.links.length > 0 && <ul className="note-entry__links">{note.links.map(link => <li key={link}><a href={link} target="_blank" rel="noreferrer">{new URL(link).hostname}</a></li>)}</ul>}
      {note.askAgent && deliveryProblem && <p className={`note-entry__delivery note-entry__delivery--${note.delivery?.state}`}>
        {t.pageNotes.delivery(note.delivery?.state ?? null, note.delivery?.code ?? null, note.delivery?.via, note.delivery?.owner)}
        {mine && !note.batchId && note.delivery?.state === 'blocked' && <button type="button" className="note-entry__send" disabled={sending} onClick={event => { event.stopPropagation(); void send(); }}>{t.pageNotes.retry}</button>}
      </p>}
      {note.askAgent && !deliveryProblem && waiting && (
        <p className="note-entry__waiting" role="status">
          <Loader2 size={13} className="note-entry__spinner" aria-hidden="true" />
          <span>{t.pageNotes.waitingReply}</span>
        </p>
      )}
      {/* A comment he kept to himself can still go to the page's agent. */}
      {mine && !note.batchId && !note.askAgent && note.text && !note.imported && note.kind !== 'feedback' && (
        <p className="note-entry__delivery note-entry__delivery--kept">{hasOpen ? t.attention.page.savedWithAnswer : t.pageNotes.kept}
          <button type="button" className="note-entry__send" disabled={sending} onClick={event => { event.stopPropagation(); void send(); }}>{t.pageNotes.sendNow}</button>
        </p>
      )}
      {note.batchId && <p className="note-entry__delivery">{t.pageNotes.batched}</p>}
      {error && <p role="alert" className="note-composer__error">{error}</p>}
    </div>
  );
}
