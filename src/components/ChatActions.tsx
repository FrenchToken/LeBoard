import { useEffect, useId, useRef, useState } from 'react';
import { privateName } from '../lib/privateName';
import {
  AppWindow, Archive, ArchiveRestore, ArrowUpRight, Copy, CornerDownRight, CornerUpRight, EyeOff, Info, Link2, ListTree, MinusCircle, Network, Pencil, Pin, PinOff, Plus, Split, Star, Undo2,
} from 'lucide-react';
import { addMainAgent, entryOfSession, removeMainAgent, useMainAgents, type MainAgentOutcome } from '../lib/mainAgents';
import { mainAgentFailure } from './MainAgents';
import type { AgentPreferencesPatch, AgentSession } from '../../shared/contracts';
import { api, toFailure } from '../api';
import { failureText, useI18n, type Messages } from '../i18n';
import { navigate, paths } from '../router';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { agentName, displayId, isRenamed, nativeAgentName, rawAgentName, shownNativeName } from '../lib/agents';
import { TITLE_MAX, cleanTitle, isPinned, isPromoted } from '../lib/chats';
import { isTaskOnly, type ParentLink } from '../lib/roster';
import { ActionMenu, type Anchor, type MenuEntry } from './ChatControls';
import { copyText } from './Copy';
import { useNativeOpen } from './SessionNativeActions';
import { isObserver } from '../lib/uiTelemetry';
import { useContinueEntries } from './Continue';
import { useDestinationEntries, type Holds } from './NativeChat';
import { canIntegrate, refOfSession } from '../lib/nativeChat';
import { nativeReason } from '../lib/native';

/*
 * Board organisation of one chat: its name here, pin, promotion, archive.
 * Every change is shown at once, kept over stale reads, and undone with a
 * notification if the server refuses it. None of them touches the native
 * conversation, its title or its permissions.
 */

export interface ChatActions {
  rename: (session: AgentSession, value: string) => Promise<boolean>;
  resetName: (session: AgentSession) => Promise<boolean>;
  togglePin: (session: AgentSession) => Promise<boolean>;
  togglePromote: (session: AgentSession, parentName: string | null) => Promise<boolean>;
  toggleArchive: (session: AgentSession) => Promise<boolean>;
  copyId: (session: AgentSession) => Promise<void>;
  busy: string | null;
  /** The last outcome, for a polite live region. */
  announcement: string;
}

/** `beforeChange` runs just before a change is shown, so a held list can adopt the new order at once. */
export function useChatActions({ beforeChange, onArchived }: { beforeChange?: () => void; onArchived?: (id: string) => void } = {}): ChatActions {
  const { setPreferences, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const say = (text: string) => setAnnouncement(previous => (previous === text ? `${text} ` : text));

  async function change(session: AgentSession, patch: AgentPreferencesPatch, done: (m: Messages) => string, failed: (m: Messages) => string): Promise<boolean> {
    beforeChange?.();
    try {
      await setPreferences(session.id, patch);
      say(done(t));
      return true;
    } catch (error) {
      const known = toFailure(error);
      notify({ tone: 'danger', title: failed, detail: m => failureText(known, m) });
      return false;
    }
  }

  return {
    busy,
    announcement,
    async rename(session, value) {
      const next = cleanTitle(value).slice(0, TITLE_MAX);
      const native = nativeAgentName(session);
      // Empty, or the native name itself: no board name. Unchanged: nothing to send.
      const override = next === '' || next === native ? null : next;
      if (override === (session.preferences?.titleOverride ?? null)) return true;
      if (override === null && !isRenamed(session)) return true;
      return change(session, { titleOverride: override },
        m => (override ? m.chats.rename.saved(privateName(override)) : m.chats.rename.restored(privateName(native))), m => m.chats.rename.failed);
    },
    async resetName(session) {
      if (!isRenamed(session)) return true;
      const native = nativeAgentName(session);
      return change(session, { titleOverride: null }, m => m.chats.rename.restored(privateName(native)), m => m.chats.rename.failed);
    },
    async togglePin(session) {
      const name = agentName(session);
      const pin = !isPinned(session);
      return change(session, { pinned: pin }, m => (pin ? m.chats.pin.pinned(name) : m.chats.pin.unpinned(name)), m => m.chats.pin.failed);
    },
    async togglePromote(session, parentName) {
      const name = agentName(session);
      const promote = !isPromoted(session);
      return change(session, { promoted: promote },
        m => (promote ? m.chats.promote.done(name) : m.chats.promote.undone(name, parentName ?? m.chats.promote.itsParent)), m => m.chats.promote.failed);
    },
    async toggleArchive(session) {
      if (busy) return false;
      const archive = !session.archived;
      const name = agentName(session);
      setBusy(session.id);
      try {
        await api.archiveAgent(session.id, archive);
        onArchived?.(session.id);
        await afterMutation();
        notify({ tone: 'success', title: m => (archive ? m.attention.roster.archivedToast(name) : m.attention.roster.restoredToast(name)), detail: m => m.attention.roster.archiveNote });
        return true;
      } catch (error) {
        const known = toFailure(error);
        notify({ tone: 'danger', title: m => m.attention.roster.archiveFailed, detail: m => failureText(known, m) });
        return false;
      } finally {
        setBusy(null);
      }
    },
    async copyId(session) {
      const { value } = displayId(session, t);
      const ok = await copyText(value);
      say(ok ? t.chats.menu.copied(value) : t.common.copyFailed);
    },
  };
}

/**
 * Renames in place. Enter or leaving the field saves, Escape cancels; an empty
 * name brings back the native one. One line, at most 180 characters.
 */
export function RenameField({ session, onSave, onDone, className = '', hint }: {
  session: AgentSession; onSave: (value: string) => Promise<boolean> | void; onDone: () => void; className?: string;
  /** Where the name goes, when it is not the board alone (the native title itself). */
  hint?: string;
}) {
  const { t } = useI18n();
  const r = t.chats.rename;
  const hintId = useId();
  // A private name is never put back on screen while private text is hidden: the field starts empty, and an
  // untouched empty field saves nothing (it must not reset the name).
  const [masked] = useState(() => agentName(session) !== rawAgentName(session));
  const [value, setValue] = useState(() => (masked ? '' : agentName(session)));
  const settled = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (save: boolean) => {
    if (settled.current) return;
    settled.current = true;
    if (save && !(masked && value.trim() === '')) void onSave(value);
    onDone();
  };
  return (
    <span className={`rename ${className}`}>
      <input ref={input} className="rename__input" value={value} maxLength={TITLE_MAX} aria-label={r.label(agentName(session))} aria-describedby={hintId}
        placeholder={shownNativeName(session)} spellCheck={false} title={hint}
        onChange={event => setValue(event.target.value.replace(/[\r\n]+/g, ' '))}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Enter') { event.preventDefault(); finish(true); }
          else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
        }}
        onBlur={() => finish(true)} />
      <span id={hintId} className="sr-only">{hint ? `${r.hint} ${hint}` : r.hint}</span>
    </span>
  );
}

/**
 * Everything you can do to one chat from a list or a graph, in one compact
 * menu: one line per action, grouped as board organisation, native actions,
 * then archive. Continuing (fork with history, or a new chat from a copy) is
 * one step away in a submenu, each choice still named for what it does.
 */
export function ChatMenu({ session, link, anchor, onClose, actions, query, onRename, view, openChat = false, holds, onDetails, pathFor = paths.agents, readOnly = false, onHide }: {
  session: AgentSession;
  link: ParentLink | null;
  anchor: Anchor;
  onClose: (returnFocus: boolean) => void;
  actions: ChatActions;
  /** The current address query, kept when moving between list and graph. */
  query: string;
  onRename: () => void;
  view: 'list' | 'graph' | 'chat';
  readOnly?: boolean;
  openChat?: boolean;
  /** On the chat's own page: a board-owned run writing to it (`hold`), or the assistant's own conversation (`holdHere`). */
  holds?: Holds;
  /** On the chat's own page: opens its details panel. */
  onDetails?: () => void;
  /** A chat's address with a query: the open main agent keeps its stable one (see `ChatQuery.pathFor`). */
  pathFor?: (id: string, query: string) => string;
  /** The Agents rail: hide this conversation from the rail (#278). Display only, never an archive. */
  onHide?: () => void;
}) {
  const { t } = useI18n();
  const c = t.chats.menu;
  const native = useNativeOpen(session);
  const hold = holds?.hold ?? null;
  // Read when the menu opens (nothing starts): where this same conversation can be shown, opened or continued.
  const destinations = useDestinationEntries(refOfSession(session), holds);
  const integrated = canIntegrate(session) && !(destinations.entry.error?.status === 404 && !destinations.entry.snapshot);
  const continueEntries = useContinueEntries(session);
  const name = agentName(session);
  const parentName = link ? agentName(link.session) : null;
  const pinned = isPinned(session);
  const promoted = isPromoted(session);
  const { notify, openDialog } = useUi();
  const mainAgents = useMainAgents();
  const mainEntry = entryOfSession(mainAgents.entries, session.id);
  const [mainBusy, setMainBusy] = useState(false);
  async function changeMain(run: () => Promise<MainAgentOutcome>, done: (m: Messages) => string) {
    setMainBusy(true);
    const outcome = await run();
    setMainBusy(false);
    if (outcome.ok) { notify({ tone: 'success', title: done }); return; }
    const failure = outcome.failure;
    notify({ tone: 'danger', title: m => m.mainAgents.directory.notChanged, detail: m => mainAgentFailure(failure, m) });
  }
  const withView = (graph: boolean) => {
    const params = new URLSearchParams(query);
    if (graph) params.set('view', 'map'); else params.delete('view');
    const text = params.toString();
    return text ? `?${text}` : '';
  };
  const entries: MenuEntry[] = [];
  if (openChat) entries.push({ kind: 'item', key: 'open-chat', label: c.openChat, icon: <ArrowUpRight size={14} />, onSelect: () => navigate(pathFor(session.id, withView(false))) });
  entries.push({ kind: 'item', key: 'rename', label: c.rename, icon: <Pencil size={14} />, shortcut: view === 'list' ? 'F2' : undefined, onSelect: onRename });
  if (isRenamed(session)) entries.push({ kind: 'item', key: 'reset', label: c.resetName, note: t.chats.rename.resetTitle(shownNativeName(session)), icon: <Undo2 size={14} />, onSelect: () => void actions.resetName(session) });
  entries.push({ kind: 'item', key: 'pin', label: pinned ? c.unpin : c.pin, icon: pinned ? <PinOff size={14} /> : <Pin size={14} />, onSelect: () => void actions.togglePin(session) });
  if (link) {
    entries.push(promoted
      ? { kind: 'item', key: 'promote', label: parentName ? c.demote(parentName) : c.demoteUnknown, note: t.chats.promote.note, icon: <CornerDownRight size={14} />, onSelect: () => void actions.togglePromote(session, parentName) }
      : { kind: 'item', key: 'promote', label: c.promote, note: t.chats.promote.note, icon: <CornerUpRight size={14} />, onSelect: () => void actions.togglePromote(session, parentName) });
  }
  entries.push({ kind: 'separator', key: 'sep-native' });
  // A task-only subagent has no conversation of its own to open; its parent is never opened in its place.
  if (integrated) {
    // The same conversation, here or elsewhere: kept apart from "New from this", which starts another one.
    entries.push({
      kind: 'submenu', key: 'open-in', label: t.nativeChat.openIn, hint: t.nativeChat.openInTitle(name), icon: <AppWindow size={14} />,
      busy: !destinations.entry.snapshot && destinations.entry.loading, entries: destinations.entries,
    });
  } else if (!isTaskOnly(session)) {
    // While a board-owned run writes to it, opening is held back, with the reason said.
    entries.push({ kind: 'item', key: 'native', label: native.label, note: hold ? nativeReason(hold, t) ?? native.hint : native.hint, icon: native.icon, disabled: !native.enabled || hold !== null, onSelect: native.run });
  }
  // Continuing never changes this chat: a fork keeps its history, a copy starts fresh; each choice says which.
  if (continueEntries.length) {
    // The chevron already says more follows: no ellipsis beside it.
    entries.push({ kind: 'submenu', key: 'continue', label: t.companion.continue.button.replace(/…$/, ''), hint: t.companion.continue.menu(name), icon: <Split size={14} />, entries: continueEntries });
  }

  if (onDetails) entries.push({ kind: 'item', key: 'details', label: t.reader.shell.details, note: t.reader.shell.detailsTitle, icon: <Info size={14} />, onSelect: onDetails });
  // #425 (lost with #230): link this conversation to a work thread, or start one with it, from the conversation itself.
  if (!isTaskOnly(session)) {
    entries.push({ kind: 'item', key: 'link-thread', label: t.sessions.linkThread, icon: <Link2 size={14} />, onSelect: () => openDialog({ kind: 'session-to-thread', sessionId: session.id }) });
    entries.push({ kind: 'item', key: 'new-thread', label: t.dialogs.newThreadWith, icon: <Plus size={14} />, onSelect: () => openDialog({
      // A private native title is not put in the new thread's name while private text is hidden (as in the link dialog).
      kind: 'thread', title: privateName(session.title) === session.title ? session.title.slice(0, 180) : '', sessionIds: [session.id] }) });
  }
  if (view !== 'graph') entries.push({ kind: 'item', key: 'graph', label: t.locale === 'fr' ? 'Voir sur la carte' : 'Show in map', icon: <Network size={14} />, onSelect: () => navigate(pathFor(session.id, withView(true))) });
  else entries.push({ kind: 'item', key: 'list', label: c.list, icon: <ListTree size={14} />, onSelect: () => navigate(pathFor(session.id, withView(false))) });
  // Listing it as a main agent names this same chat; it never creates, forks or starts one.
  const D = t.mainAgents.directory;
  if (mainEntry) {
    entries.push(mainEntry.removable
      ? { kind: 'item', key: 'main', label: D.remove, note: D.removeNote, icon: <MinusCircle size={14} />, disabled: mainBusy, onSelect: () => void changeMain(() => removeMainAgent(mainEntry.id), m => m.mainAgents.directory.removed(name)) }
      : { kind: 'item', key: 'main', label: D.alreadyMain, note: D.coreNote, icon: <Star size={14} />, disabled: true, onSelect: () => {} });
  } else if (!isTaskOnly(session) && !mainAgents.fallback && mainAgents.version !== null
    // An earlier native ID of a Desktop chat is that chat's past, not one to list.
    && (!session.desktopConversation || session.desktopConversation.currentSessionId === session.id)) {
    entries.push({ kind: 'item', key: 'main', label: D.makeMain, note: D.makeMainNote, icon: <Star size={14} />, disabled: mainBusy, onSelect: () => void changeMain(() => addMainAgent(session.id), m => m.mainAgents.directory.added(name)) });
  }
  entries.push({ kind: 'separator', key: 'sep-board' });
  if (onHide) entries.push({ kind: 'item', key: 'hide', label: c.hide, note: c.hideNote, icon: <EyeOff size={14} />, onSelect: onHide });
  entries.push({
    kind: 'item', key: 'archive', label: session.archived ? c.restore : c.archive, note: session.archived ? t.attention.roster.restoreTitle : t.attention.roster.archiveTitle,
    icon: session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, disabled: actions.busy !== null, onSelect: () => void actions.toggleArchive(session),
  });
  return <ActionMenu anchor={anchor} label={c.label(name)} entries={entries.filter(entry => !((readOnly || isObserver()) && ['open-in', 'native', 'continue'].includes(entry.key))).map(entry => isObserver() && entry.kind === 'item' && !['details','graph','list','open-chat'].includes(entry.key) ? { ...entry, disabled: true } : entry)} onClose={onClose} />;
}
