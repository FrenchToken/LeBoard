import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ExternalLink,
  Folder,
  Globe,
  LoaderCircle,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  TriangleAlert,
  Users,
  X,
} from 'lucide-react';
import type { Provider } from '../../shared/contracts';
import type { RoomSummary } from '../../shared/rooms';
import {
  formatT3Tokens,
  type T3DispatchMode,
  type T3InteractionMode,
  type T3ModelSelection,
  type T3OverviewView,
  type T3PlanRow,
  type T3RuntimeMode,
  type T3ThreadPref,
  type T3ThreadSummary,
} from '../../shared/t3-chat';
import { ApiFailure, api } from '../api';
import { failureText, useI18n } from '../i18n';
import { Link, navigate, paths } from '../router';
import { ProviderGlyph } from './Glyphs';
import { T3Timeline } from './T3Timeline';
import { appendT3Draft, focusT3Composer, T3ChatComposer, type T3TicketDispatchPayload } from './T3ChatComposer';
import { useT3Thread } from '../lib/t3Timeline';
import { formatShortModel } from '../lib/t3ThreadTree';
import { patchT3Pref } from '../lib/t3Prefs';
import { requestId } from '../lib/uuid';
import {
  buildSideChannelLists,
  CLICKY_RECIPIENT,
  formatQuotedSnippet,
  groupRecipientId,
  NEW_AGENT_DRAFT_ID,
  NEW_AGENT_RECIPIENT,
  normalizePreviewUrl,
  pickDefaultNewAgentModel,
  pickDefaultNewAgentProject,
  t3RecipientId,
  type SideChannelThreadItem,
} from '../lib/t3SideChannel';
import {
  addT3ThreadAttachment,
  addT3ThreadAttachments,
  clearT3ThreadAttachments,
  getT3ThreadAttachments,
  removeT3ThreadAttachment,
  resolveModelSelectionForAgent,
} from '../lib/t3ContextBus';
import { useClickySpotlight } from '../lib/clickySpotlightStore';
import { groupActiveCount, groupMemberListSubtitle } from '../lib/groupCharter';
import { ASSISTANT, setRecipient } from '../lib/personalAgents';
import { isObserver } from '../lib/uiTelemetry';
import { playSound } from '../lib/uiSound';
import '../styles/t3-timeline.css';

function matchProjectIdForTicket(
  overview: T3OverviewView | null,
  ticket: T3TicketDispatchPayload['ticket'],
  fallbackProjectId: string,
): string {
  const active = (overview?.projects ?? []).filter(p => !p.archived);
  const hints = [ticket.project, ticket.repository?.split('/').pop()]
    .map(s => (s ?? '').trim().toLowerCase())
    .filter(Boolean);
  for (const hint of hints) {
    const matched = active.find(
      p => p.title.trim().toLowerCase() === hint || p.title.trim().toLowerCase().includes(hint),
    );
    if (matched) return matched.id;
  }
  return fallbackProjectId || pickDefaultNewAgentProject(active)?.id || '';
}

async function dispatchTicketFromSideChannel(args: {
  payload: T3TicketDispatchPayload;
  activeThreadId?: string | null;
  overview: T3OverviewView | null;
  fallbackProjectId: string;
  defaultModel: T3ModelSelection | null;
  noProjectsMessage: string;
  onRefreshOverview: () => void;
  onFollowActive?: () => void;
}): Promise<void> {
  const {
    payload,
    activeThreadId = null,
    overview,
    fallbackProjectId,
    defaultModel,
    noProjectsMessage,
    onRefreshOverview,
    onFollowActive,
  } = args;
  const liveThreads = (overview?.threads ?? []).filter(t => !t.archived);
  const providers = overview?.providers ?? [];

  // When an existing agent thread is active in the right chat, send straight to that thread
  // using whatever model the user selected in the chat composer.
  if (activeThreadId && liveThreads.some(t => t.id === activeThreadId)) {
    await api.t3SendMessage(activeThreadId, {
      text: payload.composedPrompt,
      modelSelection: payload.modelSelection,
      dispatchMode: payload.dispatchMode,
      ...(payload.targetRunId ? { targetRunId: payload.targetRunId } : {}),
      ...(payload.runtimeMode ? { runtimeMode: payload.runtimeMode } : {}),
      ...(payload.interactionMode ? { interactionMode: payload.interactionMode } : {}),
    });
    playSound('tick');
    setRecipient(t3RecipientId(activeThreadId));
    onFollowActive?.();
    onRefreshOverview();
    return;
  }

  if (payload.mode === 'creator') {
    const creatorThreadId = payload.ticket.creatorAgent?.threadId;
    if (creatorThreadId && liveThreads.some(t => t.id === creatorThreadId)) {
      await api.t3SendMessage(creatorThreadId, {
        text: payload.composedPrompt,
        modelSelection: payload.modelSelection,
        dispatchMode: payload.dispatchMode,
        ...(payload.targetRunId ? { targetRunId: payload.targetRunId } : {}),
        ...(payload.runtimeMode ? { runtimeMode: payload.runtimeMode } : {}),
        ...(payload.interactionMode ? { interactionMode: payload.interactionMode } : {}),
      });
      playSound('tick');
      setRecipient(t3RecipientId(creatorThreadId));
      onFollowActive?.();
      onRefreshOverview();
      return;
    }
    if (payload.ticket.ticketId) {
      try {
        const { run } = await api.runTicket(payload.ticket.ticketId, {
          requestId: requestId(),
          targetKind: 'creator',
          executionMode: payload.ticket.creatorAgent?.runMode ?? 'direct',
          message: payload.optionalNote || payload.composedPrompt,
        });
        if (run.status !== 'failed') {
          playSound('tick');
          onRefreshOverview();
          if (run.dispatchedUrl) {
            const m = /^\/agents\/([^/?#]+)/u.exec(run.dispatchedUrl);
            if (m?.[1] && liveThreads.some(t => t.id === decodeURIComponent(m[1]!))) {
              setRecipient(t3RecipientId(decodeURIComponent(m[1]!)));
            } else {
              navigate(run.dispatchedUrl);
            }
          }
          return;
        }
      } catch (err) {
        if (!(err instanceof ApiFailure && (err.code === 'TICKET_CREATOR_UNKNOWN' || err.status === 404))) {
          throw err;
        }
      }
    }
  }

  if (payload.mode === 'recommended') {
    const recThreadId = payload.ticket.recommendedAgent?.threadId;
    if (recThreadId && liveThreads.some(t => t.id === recThreadId)) {
      await api.t3SendMessage(recThreadId, {
        text: payload.composedPrompt,
        modelSelection: payload.modelSelection,
        dispatchMode: payload.dispatchMode,
        ...(payload.targetRunId ? { targetRunId: payload.targetRunId } : {}),
        ...(payload.runtimeMode ? { runtimeMode: payload.runtimeMode } : {}),
        ...(payload.interactionMode ? { interactionMode: payload.interactionMode } : {}),
      });
      playSound('tick');
      setRecipient(t3RecipientId(recThreadId));
      onFollowActive?.();
      onRefreshOverview();
      return;
    }
  }

  const projectId = matchProjectIdForTicket(overview, payload.ticket, fallbackProjectId);
  if (!projectId) {
    const missingErr = new Error(noProjectsMessage);
    missingErr.name = 'T3ComposerMessageError';
    throw missingErr;
  }

  const inferredModel =
    payload.mode === 'recommended'
      ? resolveModelSelectionForAgent(payload.ticket.recommendedAgent, providers)
      : payload.mode === 'creator'
        ? resolveModelSelectionForAgent(payload.ticket.creatorAgent, providers)
        : undefined;
  const modelSelection = payload.modelSelection ?? inferredModel ?? defaultModel ?? undefined;

  const created = await api.t3CreateThread({
    projectId,
    prompt: payload.composedPrompt,
    runtimeMode: payload.runtimeMode ?? 'full-access',
    interactionMode: payload.interactionMode ?? 'default',
    ...(modelSelection ? { modelSelection } : {}),
  });
  playSound('tick');
  setRecipient(t3RecipientId(created.threadId));
  onFollowActive?.();
  onRefreshOverview();
}

const FOLLOW_SLACK_PX = 48;

const observerSafe = () => {
  try {
    return isObserver();
  } catch {
    return false;
  }
};

function toProviderGlyph(raw: string | null | undefined): Provider {
  const value = (raw ?? '').toLowerCase();
  if (value.includes('claude')) return 'claude';
  if (value.includes('codex') || value.includes('openai')) return 'codex';
  if (value.includes('gemini') || value.includes('antigravity')) return 'gemini';
  return 'other';
}

export function T3SideChannelPicker({
  activeThreadId,
  activeRoomId = null,
  isClicky = false,
  isNewAgent = false,
  isAssistant,
  threads,
  rooms = [],
  prefs,
  loading,
  connected,
  onOpenNewGroup,
  onOpenNewThread,
}: {
  activeThreadId: string | null;
  activeRoomId?: string | null;
  isClicky?: boolean;
  isNewAgent?: boolean;
  isAssistant: boolean;
  threads: readonly T3ThreadSummary[];
  rooms?: readonly RoomSummary[];
  prefs: Record<string, T3ThreadPref>;
  loading: boolean;
  connected: boolean;
  onOpenNewGroup?: () => void;
  onOpenNewThread?: () => void;
}) {
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const c = t.t3chat;
  const observer = observerSafe();
  const spot = useClickySpotlight();
  const clickyVoiceLive = spot.voiceState !== 'disconnected' && spot.voiceState !== 'error';
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [focusIndex, setFocusIndex] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const lists = useMemo(
    () => buildSideChannelLists({ threads, prefs, query }),
    [threads, prefs, query],
  );

  const activeItem = activeThreadId ? lists.byId.get(activeThreadId) ?? null : null;
  const activeRoom = activeRoomId ? rooms.find(r => r.id === activeRoomId) ?? null : null;
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const openRooms = rooms.filter(r => r.status === 'open' || r.id === activeRoomId);
    if (!q) return openRooms.slice(0, 8);
    return rooms
      .filter(
        r =>
          r.title.toLowerCase().includes(q) ||
          r.members.some(m => m.name.toLowerCase().includes(q) || m.handle.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [rooms, query, activeRoomId]);

  const flatRows = useMemo<SideChannelThreadItem[]>(
    () => (query.trim() ? lists.matches : [...lists.pinned, ...lists.recent]),
    [query, lists.matches, lists.pinned, lists.recent],
  );

  useEffect(() => {
    if (!open) return;
    setFocusIndex(0);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    setFocusIndex(0);
  }, [query]);

  const selectThread = useCallback((threadId: string) => {
    setRecipient(t3RecipientId(threadId));
    playSound('tick');
    setOpen(false);
    setQuery('');
  }, []);

  const selectGroup = useCallback((roomId: string) => {
    setRecipient(groupRecipientId(roomId));
    playSound('tick');
    setOpen(false);
    setQuery('');
  }, []);

  const selectClicky = useCallback(() => {
    setRecipient(CLICKY_RECIPIENT);
    playSound('tick');
    setOpen(false);
    setQuery('');
  }, []);

  const selectNewAgent = useCallback(() => {
    setOpen(false);
    setQuery('');
    // Preserve any quoted ticket attached to the active thread so switching to "+ New agent"
    // lets the user pick any model and launch the same ticket in 1 click.
    if (activeThreadId) {
      const quotedTicket = getT3ThreadAttachments(activeThreadId).find(item => item.kind === 'ticket');
      if (quotedTicket) {
        for (const existing of getT3ThreadAttachments(NEW_AGENT_DRAFT_ID)) {
          if (existing.kind === 'ticket' && existing.id !== quotedTicket.id) {
            removeT3ThreadAttachment(NEW_AGENT_DRAFT_ID, existing.id);
          }
        }
        addT3ThreadAttachment(NEW_AGENT_DRAFT_ID, quotedTicket);
      }
    }
    if (onOpenNewThread) {
      onOpenNewThread();
      return;
    }
    setRecipient(NEW_AGENT_RECIPIENT);
    playSound('tick');
    window.requestAnimationFrame(() => focusT3Composer(NEW_AGENT_DRAFT_ID));
  }, [activeThreadId, onOpenNewThread]);

  const selectAssistant = useCallback(() => {
    setRecipient(ASSISTANT);
    playSound('tick');
    setOpen(false);
    setQuery('');
  }, []);

  const togglePin = useCallback(
    (item: SideChannelThreadItem) => {
      if (observer) return;
      void patchT3Pref({ threadId: item.thread.id, pinned: !item.isPinned });
      playSound('tap');
    },
    [observer],
  );

  const clickyMatchesQuery = !query.trim() || /clicky|hey|voix|voice|page/i.test(query.trim());

  const triggerLabel = isClicky
    ? 'Hey Clicky'
    : isNewAgent
      ? c.sideChannelNewThread
      : isAssistant
        ? t.mainAgents.directory.assistantOption
        : activeRoom
          ? activeRoom.title
          : activeItem
            ? activeItem.effectiveTitle
            : loading
              ? t.common.loading
              : connected
                ? c.agentsTitle
                : c.offlineStatus;

  const renderRow = (item: SideChannelThreadItem, flatIdx: number) => {
    const selected = !isAssistant && !isClicky && !isNewAgent && item.thread.id === activeThreadId;
    const focused = flatIdx === focusIndex;
    const shortModel = item.thread.model ? formatShortModel(item.thread.model) : null;
    return (
      <div
        key={item.thread.id}
        id={`${listId}-${flatIdx}`}
        role="option"
        aria-selected={selected}
        className={`t3side-picker__row${selected ? ' is-selected' : ''}${focused ? ' is-focused' : ''}`}
        onMouseEnter={() => setFocusIndex(flatIdx)}
      >
        <button
          type="button"
          className="t3side-picker__row-main"
          onClick={() => selectThread(item.thread.id)}
          data-t3-side-option={item.thread.id}
        >
          <span className="t3side-picker__glyph">
            <ProviderGlyph provider={toProviderGlyph(item.thread.provider)} size={13} />
          </span>
          <span className="t3side-picker__copy">
            <span className="t3side-picker__title">
              {item.thread.working ? <span className="t3side-picker__dot is-live" aria-hidden="true" /> : null}
              {item.thread.waitingForApproval ? <span className="t3side-picker__dot is-warn" aria-hidden="true" /> : null}
              <span className="t3side-picker__title-text">{item.effectiveTitle}</span>
            </span>
            {item.thread.projectName || shortModel ? (
              <span className="t3side-picker__sub-row">
                {item.thread.projectName ? <span className="t3side-picker__sub">{item.thread.projectName}</span> : null}
                {shortModel ? <span className="t3side-picker__model-pill">{shortModel}</span> : null}
              </span>
            ) : null}
          </span>
          {selected ? <Check size={13} className="t3side-picker__check" aria-hidden="true" /> : null}
        </button>
        {!observer ? (
          <button
            type="button"
            className={`t3side-picker__pin${item.isPinned ? ' is-pinned' : ''}`}
            aria-label={item.isPinned ? c.unpin : c.pin}
            title={item.isPinned ? c.unpin : c.pin}
            data-t3-side-pin={item.thread.id}
            onClick={event => {
              event.stopPropagation();
              togglePin(item);
            }}
          >
            {item.isPinned ? <Pin size={12} aria-hidden="true" /> : <PinOff size={12} aria-hidden="true" />}
          </button>
        ) : null}
      </div>
    );
  };

  const renderGroupsSection = () =>
    filteredGroups.length > 0 ? (
      <div className="t3side-picker__group" data-t3-side-groups>
        <div className="t3side-picker__group-head">
          <span>{c.sideChannelGroups}</span>
          <span className="t3side-picker__count">{filteredGroups.length}</span>
        </div>
        {filteredGroups.map(room => {
          const selected = !isAssistant && !isClicky && !isNewAgent && room.id === activeRoomId;
          const live = groupActiveCount(room) > 0 || Boolean(room.needsYou);
          return (
            <div
              key={room.id}
              role="option"
              aria-selected={selected}
              className={`t3side-picker__row${selected ? ' is-selected' : ''}`}
            >
              <button
                type="button"
                className="t3side-picker__row-main"
                onClick={() => selectGroup(room.id)}
                data-t3-side-group={room.id}
              >
                <span className="t3side-picker__glyph">
                  <Users size={13} aria-hidden="true" />
                </span>
                <span className="t3side-picker__copy">
                  <span className="t3side-picker__title">
                    {live ? <span className="t3side-picker__dot is-live" aria-hidden="true" /> : null}
                    <span className="t3side-picker__title-text">{room.title}</span>
                  </span>
                  <span className="t3side-picker__sub">{groupMemberListSubtitle(room, fr)}</span>
                </span>
                {selected ? <Check size={13} className="t3side-picker__check" aria-hidden="true" /> : null}
              </button>
            </div>
          );
        })}
      </div>
    ) : null;

  return (
    <div ref={wrapRef} className="t3side-picker">
      <button
        type="button"
        className={`t3side-picker__trigger${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={c.sideChannelPick}
        title={triggerLabel}
        data-t3-side-picker
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="t3side-picker__trigger-glyph" aria-hidden="true">
          {isClicky ? (
            <Sparkles size={14} />
          ) : isNewAgent ? (
            <Plus size={14} />
          ) : isAssistant ? (
            <Bot size={14} />
          ) : activeRoom ? (
            <Users size={14} />
          ) : (
            <ProviderGlyph provider={toProviderGlyph(activeItem?.thread.provider)} size={14} />
          )}
        </span>
        {((isClicky && clickyVoiceLive) ||
          (activeItem?.thread.working && !isAssistant && !isClicky && !isNewAgent) ||
          (activeRoom && !isClicky && !isNewAgent && (groupActiveCount(activeRoom) > 0 || Boolean(activeRoom.needsYou)))) ? (
          <span className="t3side-picker__dot is-live" aria-hidden="true" />
        ) : null}
        <span className="t3side-picker__trigger-label">{triggerLabel}</span>
        <ChevronDown size={13} className="t3side-picker__chev" aria-hidden="true" />
      </button>

      {open ? (
        <div className="t3side-picker__menu" data-t3-side-menu>
          <div className="t3side-picker__search">
            <Search size={13} aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              placeholder={c.sideChannelSearch}
              aria-label={c.sideChannelSearch}
              data-t3-side-search
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'ArrowDown' && flatRows.length > 0) {
                  event.preventDefault();
                  setFocusIndex(i => (i + 1) % flatRows.length);
                } else if (event.key === 'ArrowUp' && flatRows.length > 0) {
                  event.preventDefault();
                  setFocusIndex(i => (i - 1 + flatRows.length) % flatRows.length);
                } else if (event.key === 'Enter' && flatRows.length > 0 && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  const chosen = flatRows[Math.min(focusIndex, flatRows.length - 1)];
                  if (chosen) selectThread(chosen.thread.id);
                }
              }}
            />
            {query ? (
              <button
                type="button"
                className="t3side-picker__clear"
                aria-label={c.cancel}
                onClick={() => setQuery('')}
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {!observer && (connected || onOpenNewGroup) ? (
            <div className="t3side-picker__quick" data-t3-side-quick-actions>
              {connected ? (
                <button
                  type="button"
                  className={`t3side-picker__quick-btn is-primary${isNewAgent ? ' is-selected' : ''}`}
                  onClick={selectNewAgent}
                  data-t3-side-new-agent=""
                  data-t3-side-new-thread=""
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>{c.sideChannelNewThread}</span>
                </button>
              ) : null}
              {onOpenNewGroup ? (
                <button
                  type="button"
                  className="t3side-picker__quick-btn"
                  onClick={() => {
                    setOpen(false);
                    setQuery('');
                    onOpenNewGroup();
                  }}
                  data-t3-side-new-group
                >
                  <Users size={13} aria-hidden="true" />
                  <span>{c.sideChannelNewGroup}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <div id={listId} className="t3side-picker__list" role="listbox" aria-label={c.sideChannelPick}>
            {clickyMatchesQuery ? (
              <div className="t3side-picker__group" data-t3-side-clicky-group>
                <div
                  role="option"
                  aria-selected={isClicky}
                  className={`t3side-picker__row${isClicky ? ' is-selected' : ''}`}
                >
                  <button
                    type="button"
                    className="t3side-picker__row-main"
                    onClick={selectClicky}
                    data-t3-side-clicky=""
                  >
                    <span className="t3side-picker__glyph">
                      <Sparkles size={13} aria-hidden="true" />
                    </span>
                    <span className="t3side-picker__copy">
                      <span className="t3side-picker__title">
                        {clickyVoiceLive ? <span className="t3side-picker__dot is-live" aria-hidden="true" /> : null}
                        <span className="t3side-picker__title-text">Hey Clicky</span>
                      </span>
                      <span className="t3side-picker__sub">
                        {fr ? 'Voix & texte · voit et annote la page' : 'Voice & text · sees and annotates the page'}
                      </span>
                    </span>
                    {isClicky ? <Check size={13} className="t3side-picker__check" aria-hidden="true" /> : null}
                  </button>
                </div>
              </div>
            ) : null}

            {query.trim() ? (
              <>
                {lists.matches.length > 0 ? (
                  <div className="t3side-picker__group">
                    <div className="t3side-picker__group-head">
                      <span>{c.agentsTitle}</span>
                      <span className="t3side-picker__count">{lists.matches.length}</span>
                    </div>
                    {lists.matches.map((item, idx) => renderRow(item, idx))}
                  </div>
                ) : null}
                {renderGroupsSection()}
                {lists.matches.length === 0 && filteredGroups.length === 0 && !clickyMatchesQuery ? (
                  <p className="t3side-picker__empty">{c.noThreads}</p>
                ) : null}
              </>
            ) : (
              <>
                {lists.pinned.length > 0 ? (
                  <div className="t3side-picker__group" data-t3-side-pinned>
                    <div className="t3side-picker__group-head">
                      <span>{c.pinnedSection}</span>
                      <span className="t3side-picker__count">{lists.pinned.length}</span>
                    </div>
                    {lists.pinned.map((item, idx) => renderRow(item, idx))}
                  </div>
                ) : null}

                {lists.recent.length > 0 ? (
                  <div className="t3side-picker__group" data-t3-side-recent>
                    <div className="t3side-picker__group-head">
                      <span>{c.sideChannelRecent}</span>
                      <span className="t3side-picker__count">{lists.recent.length}</span>
                    </div>
                    {lists.recent.map((item, idx) => renderRow(item, lists.pinned.length + idx))}
                  </div>
                ) : null}

                {renderGroupsSection()}

                {lists.pinned.length === 0 && lists.recent.length === 0 && filteredGroups.length === 0 ? (
                  <p className="t3side-picker__empty">
                    {loading ? t.common.loading : c.noThreadsYet}
                  </p>
                ) : null}
              </>
            )}
          </div>

          <div className="t3side-picker__foot">
            <button
              type="button"
              className={`t3side-picker__assistant${isAssistant ? ' is-selected' : ''}`}
              onClick={selectAssistant}
              data-t3-side-assistant
            >
              <Bot size={13} aria-hidden="true" />
              <span>{t.mainAgents.directory.assistantOption}</span>
              {isAssistant ? <Check size={13} className="t3side-picker__check" aria-hidden="true" /> : null}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Instant 1-click New Agent pane in the right chat panel:
 * zero intermediate modal or blocking project form — pick a live provider/model right in the
 * composer (defaulting automatically to a smart model & workspace), type your message and hit
 * Enter to create the live agent thread and start streaming immediately.
 */
export const NewAgentSidePane = memo(function NewAgentSidePane({
  overview,
  reconnecting,
  onRefreshOverview,
  onReconnect,
}: {
  overview: T3OverviewView | null;
  reconnecting: boolean;
  onRefreshOverview: () => void;
  onReconnect: () => Promise<void>;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const observer = observerSafe();

  const activeProjects = useMemo(
    () => (overview?.projects ?? []).filter(p => !p.archived),
    [overview?.projects],
  );
  const defaultProject = useMemo(
    () => pickDefaultNewAgentProject(activeProjects),
    [activeProjects],
  );
  const [selectedProjectId, setSelectedProjectId] = useState('');

  const effectiveProject = useMemo(
    () => activeProjects.find(p => p.id === selectedProjectId) ?? defaultProject,
    [activeProjects, selectedProjectId, defaultProject],
  );
  const defaultModel = useMemo(
    () => pickDefaultNewAgentModel(overview?.providers ?? [], effectiveProject),
    [overview?.providers, effectiveProject],
  );

  const connected = overview?.engine.state === 'connected';
  const canOperate = Boolean(connected && overview?.canOperate && !observer);

  useEffect(() => {
    if (canOperate) {
      window.requestAnimationFrame(() => focusT3Composer(NEW_AGENT_DRAFT_ID));
    }
  }, [canOperate]);

  const handleCreateAndSend = useCallback(
    async (
      text: string,
      options: {
        modelSelection?: T3ModelSelection;
        dispatchMode: T3DispatchMode;
        targetRunId?: string;
        runtimeMode?: T3RuntimeMode;
        interactionMode?: T3InteractionMode;
      },
    ) => {
      if (observer || !canOperate) return;
      const projectId = effectiveProject?.id ?? '';
      if (!projectId) {
        const missingErr = new Error(c.noProjects);
        missingErr.name = 'T3ComposerMessageError';
        throw missingErr;
      }
      const modelSelection = options.modelSelection ?? defaultModel ?? undefined;
      const created = await api.t3CreateThread({
        projectId,
        prompt: text,
        runtimeMode: options.runtimeMode ?? 'full-access',
        interactionMode: options.interactionMode ?? 'default',
        ...(modelSelection ? { modelSelection } : {}),
      });
      playSound('tick');
      setRecipient(t3RecipientId(created.threadId));
      onRefreshOverview();
    },
    [observer, canOperate, effectiveProject?.id, defaultModel, c.noProjects, onRefreshOverview],
  );

  const handleDispatchTicket = useCallback(
    async (payload: T3TicketDispatchPayload) => {
      if (observer || !canOperate) return;
      await dispatchTicketFromSideChannel({
        payload,
        overview,
        fallbackProjectId: effectiveProject?.id ?? '',
        defaultModel,
        noProjectsMessage: c.noProjects,
        onRefreshOverview,
      });
    },
    [observer, canOperate, overview, effectiveProject?.id, defaultModel, c.noProjects, onRefreshOverview],
  );

  return (
    <div className="t3side t3side--new-agent" data-t3-side-new-pane="">
      {activeProjects.length > 0 ? (
        <div className="t3side-new__bar">
          <label className="t3side-new__project" title={c.projectLabel}>
            <Folder size={12} aria-hidden="true" />
            {activeProjects.length > 1 && !observer ? (
              <select
                className="t3side-new__project-select"
                value={effectiveProject?.id ?? ''}
                aria-label={c.projectLabel}
                data-t3-new-project-select
                onChange={event => {
                  setSelectedProjectId(event.target.value);
                }}
              >
                {activeProjects.map(project => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            ) : (
              <span className="t3side-new__project-name">{effectiveProject?.title}</span>
            )}
          </label>
        </div>
      ) : null}

      <div className="t3side-new__canvas">
        <div className="t3side-new__hero">
          <span className="t3side-new__icon" aria-hidden="true">
            {defaultModel ? (
              <ProviderGlyph provider={toProviderGlyph(defaultModel.provider)} size={20} />
            ) : (
              <Bot size={20} />
            )}
          </span>
          <p className="t3side-new__title">{c.sideChannelNewTitle}</p>
          <p className="t3side-new__sub">{c.newAgentSubtitle}</p>
          {observer ? <p className="t3side-new__note">{c.observerReadOnlyNote}</p> : null}
        </div>
      </div>

      {!observer && overview ? (
        <div className="t3side__foot">
          <T3ChatComposer
            threadId={NEW_AGENT_DRAFT_ID}
            canOperate={canOperate}
            working={false}
            providers={overview.providers}
            currentProvider={defaultModel?.provider ?? null}
            currentModel={defaultModel?.model ?? null}
            currentRuntimeMode="full-access"
            currentInteractionMode="default"
            placeholder={c.newAgentPlaceholder}
            sendFailedText={c.createFailed}
            reconnecting={reconnecting}
            onSend={handleCreateAndSend}
            onDispatchTicket={handleDispatchTicket}
            onReconnect={onReconnect}
          />
        </div>
      ) : null}
    </div>
  );
});

export const T3SideChannelPane = memo(function T3SideChannelPane({
  threadId,
  overview,
  prefs,
  reconnecting,
  onRefreshOverview,
  onReconnect,
}: {
  threadId: string;
  overview: T3OverviewView | null;
  prefs: Record<string, T3ThreadPref>;
  reconnecting: boolean;
  onRefreshOverview: () => void;
  onReconnect: () => Promise<void>;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const observer = observerSafe();
  const { read, retry } = useT3Thread(threadId);
  const view = read.status === 'ready' ? read.view : null;
  const timeline = view?.timeline ?? null;

  const summary = useMemo(
    () => overview?.threads.find(item => item.id === threadId) ?? null,
    [overview?.threads, threadId],
  );
  const pref = prefs[threadId] ?? null;
  const isPinned = Boolean(pref?.pinned || pref?.projectMode);
  const connected = overview?.engine.state === 'connected';
  const canOperate = Boolean(connected && overview?.canOperate && !observer);

  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [busyApprovals, setBusyApprovals] = useState<ReadonlySet<string>>(() => new Set());
  const [resolvedApprovals, setResolvedApprovals] = useState<ReadonlySet<string>>(() => new Set());
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewInput, setPreviewInput] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);

  const handlePreviewSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const normalized = normalizePreviewUrl(previewInput);
    if (!normalized) return;
    setPreviewUrl(normalized);
    setPreviewInput(normalized);
    setPreviewNonce(n => n + 1);
  };

  useEffect(() => {
    following.current = true;
    setShowJump(false);
  }, [threadId]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [timeline]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
    following.current = atBottom;
    setShowJump(!atBottom);
  };

  const jumpToBottom = () => {
    const el = scroller.current;
    if (!el) return;
    following.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const handleSend = useCallback(
    async (
      text: string,
      options: {
        modelSelection?: T3ModelSelection;
        dispatchMode: T3DispatchMode;
        targetRunId?: string;
        runtimeMode?: T3RuntimeMode;
        interactionMode?: T3InteractionMode;
      },
    ) => {
      await api.t3SendMessage(threadId, {
        text,
        modelSelection: options.modelSelection,
        dispatchMode: options.dispatchMode,
        ...(options.targetRunId ? { targetRunId: options.targetRunId } : {}),
        ...(options.runtimeMode ? { runtimeMode: options.runtimeMode } : {}),
        ...(options.interactionMode ? { interactionMode: options.interactionMode } : {}),
      });
      following.current = true;
      setShowJump(false);
      onRefreshOverview();
    },
    [threadId, onRefreshOverview],
  );

  const handleDispatchTicket = useCallback(
    async (payload: T3TicketDispatchPayload) => {
      if (observer || !canOperate) return;
      const defaultProj = pickDefaultNewAgentProject(overview?.projects ?? []);
      const defaultModel = pickDefaultNewAgentModel(overview?.providers ?? [], defaultProj);
      await dispatchTicketFromSideChannel({
        payload,
        activeThreadId: threadId,
        overview,
        fallbackProjectId: summary?.projectId ?? defaultProj?.id ?? '',
        defaultModel,
        noProjectsMessage: c.noProjects,
        onRefreshOverview,
        onFollowActive: () => {
          following.current = true;
          setShowJump(false);
        },
      });
    },
    [observer, canOperate, threadId, overview, summary?.projectId, c.noProjects, onRefreshOverview],
  );

  const handleStop = useCallback(async () => {
    await api.t3StopThread(threadId);
    onRefreshOverview();
  }, [threadId, onRefreshOverview]);

  const handleApproval = useCallback(
    async (requestId: string, decision: 'accept' | 'decline', feedback?: string) => {
      setBusyApprovals(prev => new Set(prev).add(requestId));
      try {
        await api.t3RespondApproval(threadId, requestId, { decision, ...(feedback ? { feedback } : {}) });
        setResolvedApprovals(prev => new Set(prev).add(requestId));
        onRefreshOverview();
      } finally {
        setBusyApprovals(prev => {
          const next = new Set(prev);
          next.delete(requestId);
          return next;
        });
      }
    },
    [threadId, onRefreshOverview],
  );

  const handleApprovePlan = useCallback(
    async (plan: T3PlanRow) => {
      const prompt = plan.title
        ? `Approved. Proceed to implement the proposed plan: ${plan.title}.`
        : 'Approved. Proceed to implement the proposed plan.';
      await api.t3SendMessage(threadId, {
        text: prompt,
        dispatchMode: 'start_immediately',
        interactionMode: 'default',
      });
      following.current = true;
      onRefreshOverview();
    },
    [threadId, onRefreshOverview],
  );

  const handleRevisePlan = useCallback(
    (plan: T3PlanRow) => {
      appendT3Draft(threadId, formatQuotedSnippet(plan.title || plan.text.slice(0, 240), c.proposedPlan));
      focusT3Composer(threadId);
    },
    [threadId, c.proposedPlan],
  );

  const projectName = timeline?.projectName ?? summary?.projectName ?? null;
  const modelName = summary?.model ? formatShortModel(summary.model) : null;
  const working = Boolean(timeline?.working ?? summary?.working);
  const down = view && view.engine.state === 'not-connected' ? view.engine : null;

  return (
    <div className="t3side" data-t3-side-thread={threadId}>
      <div className="t3side__meta">
        <div className="t3side__meta-left">
          {projectName ? <span className="t3side__pill">{projectName}</span> : null}
          {modelName ? (
            <span className="t3side__model">
              <ProviderGlyph provider={toProviderGlyph(summary?.provider)} size={12} />
              <span>{modelName}</span>
            </span>
          ) : null}
          {timeline?.usage?.totalTokens ? (
            <span className="t3side__pill" data-t3-side-tokens>
              {c.tokensShort(formatT3Tokens(timeline.usage.totalTokens))}
            </span>
          ) : null}
          {working ? (
            <span className="t3side__working">
              <i aria-hidden="true" />
              {c.working}
            </span>
          ) : null}
        </div>
        <div className="t3side__meta-actions">
          <button
            type="button"
            className={`t3side__meta-btn${previewOpen ? ' is-active' : ''}`}
            aria-pressed={previewOpen}
            title={c.webPreviewToggle}
            aria-label={c.webPreviewToggle}
            data-t3-side-preview-toggle
            onClick={() => setPreviewOpen(open => !open)}
          >
            <Globe size={12} aria-hidden="true" />
          </button>
          {!observer ? (
            <button
              type="button"
              className={`t3side__meta-btn${isPinned ? ' is-active' : ''}`}
              aria-pressed={isPinned}
              title={isPinned ? c.unpin : c.pin}
              aria-label={isPinned ? c.unpin : c.pin}
              data-t3-side-pin-active
              onClick={() => {
                void patchT3Pref({ threadId, pinned: !isPinned });
                playSound('tap');
              }}
            >
              <Pin size={12} aria-hidden="true" />
            </button>
          ) : null}
          <Link
            to={paths.agents(threadId)}
            className="t3side__meta-btn"
            title={c.sideChannelFullPage}
            aria-label={c.sideChannelFullPage}
            data-t3-side-fullpage
          >
            <ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        </div>
      </div>

      {previewOpen ? (
        <section className="t3side__preview" aria-label={c.webPreviewToggle} data-t3-side-preview>
          <form className="t3side__preview-bar" onSubmit={handlePreviewSubmit}>
            <Globe size={12} className="t3side__preview-icon" aria-hidden="true" />
            <input
              type="text"
              className="t3side__preview-input"
              value={previewInput}
              placeholder={c.webPreviewPlaceholder}
              aria-label={c.webPreviewPlaceholder}
              data-t3-side-preview-input
              onChange={event => setPreviewInput(event.target.value)}
            />
            <button type="submit" className="t3side__preview-go">
              {c.webPreviewGo}
            </button>
            {previewUrl ? (
              <>
                <button
                  type="button"
                  className="t3side__meta-btn"
                  title={c.webPreviewReload}
                  aria-label={c.webPreviewReload}
                  onClick={() => setPreviewNonce(n => n + 1)}
                >
                  <RefreshCw size={11} aria-hidden="true" />
                </button>
                <a
                  href={previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="t3side__meta-btn"
                  title={c.webPreviewOpenTab}
                  aria-label={c.webPreviewOpenTab}
                >
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              </>
            ) : null}
            <button
              type="button"
              className="t3side__meta-btn"
              title={c.webPreviewClose}
              aria-label={c.webPreviewClose}
              onClick={() => setPreviewOpen(false)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </form>
          {previewUrl ? (
            <iframe
              key={`${previewUrl}::${previewNonce}`}
              src={previewUrl}
              title={previewUrl}
              className="t3side__preview-frame"
              sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
            />
          ) : (
            <p className="t3side__preview-empty">{c.webPreviewEmpty}</p>
          )}
        </section>
      ) : null}

      <div className="t3side__body">
        <div className="t3side__scroll" ref={scroller} onScroll={onScroll}>
          {read.status === 'loading' ? (
            <p className="t3view__wait" role="status">
              <LoaderCircle size={14} className="spin" aria-hidden="true" />
              {c.loading}
            </p>
          ) : read.status === 'failed' ? (
            <div className="t3view__state is-failed" role="alert">
              <p className="t3view__state-title">
                <TriangleAlert size={15} aria-hidden="true" />
                {c.readFailed}
              </p>
              {read.error instanceof ApiFailure ? <p className="t3view__state-text">{failureText(read.error, t)}</p> : null}
              <button type="button" className="btn btn--secondary btn--sm" onClick={retry}>
                <RefreshCw size={13} aria-hidden="true" />
                {c.retry}
              </button>
            </div>
          ) : down ? (
            <div className="t3view__state" role="status">
              <p className="t3view__state-title">
                <TriangleAlert size={15} aria-hidden="true" />
                {c.sideChannelOfflineTitle}
              </p>
              <p className="t3view__state-text">{c.reason[down.reason]}</p>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={reconnecting}
                onClick={() => void onReconnect()}
              >
                <RefreshCw size={13} className={reconnecting ? 'spin' : undefined} aria-hidden="true" />
                {reconnecting ? c.reconnecting : c.reconnect}
              </button>
            </div>
          ) : timeline ? (
            <T3Timeline
              timeline={timeline}
              provider={summary?.provider ?? null}
              model={summary?.model ?? null}
              canOperate={canOperate}
              busyApprovals={busyApprovals}
              resolvedApprovals={resolvedApprovals}
              onRespondApproval={handleApproval}
              onSelectThread={id => setRecipient(t3RecipientId(id))}
              onApprovePlan={canOperate ? handleApprovePlan : undefined}
              onRevisePlan={canOperate ? handleRevisePlan : undefined}
              onQuoteSelection={
                canOperate
                  ? snippet => {
                      appendT3Draft(threadId, formatQuotedSnippet(snippet));
                      focusT3Composer(threadId);
                    }
                  : undefined
              }
              onOpenBoardLink={boardPath => {
                navigate(boardPath);
              }}
            />
          ) : (
            <p className="t3view__wait">{c.empty}</p>
          )}
        </div>

        {showJump ? (
          <button
            type="button"
            className="t3studio__jump t3side__jump"
            onClick={jumpToBottom}
            data-t3-side-jump
          >
            <ArrowDown size={13} aria-hidden="true" />
            {c.jumpToLatest}
          </button>
        ) : null}
      </div>

      {!observer && overview ? (
        <div className="t3side__foot">
          <T3ChatComposer
            threadId={threadId}
            canOperate={canOperate}
            working={working}
            activeRunId={timeline?.activeRunId ?? null}
            providers={overview.providers}
            currentProvider={summary?.provider ?? timeline?.provider ?? null}
            currentModel={summary?.model ?? timeline?.model ?? null}
            currentModelOptions={summary?.modelOptions}
            currentRuntimeMode={summary?.runtimeMode ?? timeline?.runtimeMode ?? null}
            currentInteractionMode={summary?.interactionMode ?? timeline?.interactionMode ?? null}
            reconnecting={reconnecting}
            onSend={handleSend}
            onDispatchTicket={handleDispatchTicket}
            onStop={handleStop}
            onReconnect={onReconnect}
            onLaunchNewWithContext={
              canOperate && (overview?.projects.length ?? 0) > 0
                ? items => {
                    clearT3ThreadAttachments(threadId);
                    addT3ThreadAttachments(NEW_AGENT_DRAFT_ID, items);
                    setRecipient(NEW_AGENT_RECIPIENT);
                    playSound('tick');
                    window.requestAnimationFrame(() => focusT3Composer(NEW_AGENT_DRAFT_ID));
                  }
                : undefined
            }
          />
        </div>
      ) : null}
    </div>
  );
});

export function T3SideChannelOffline({
  reconnecting,
  onReconnect,
}: {
  reconnecting: boolean;
  onReconnect: () => Promise<void>;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  return (
    <div className="t3side__offline" role="status">
      <div className="t3view__state">
        <p className="t3view__state-title">
          <TriangleAlert size={15} aria-hidden="true" />
          {c.sideChannelOfflineTitle}
        </p>
        <p className="t3view__state-text">{c.sideChannelOfflineBody}</p>
        <div className="t3studio__offline-actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={reconnecting}
            onClick={() => void onReconnect()}
          >
            <RefreshCw size={13} className={reconnecting ? 'spin' : undefined} aria-hidden="true" />
            {reconnecting ? c.reconnecting : c.reconnect}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setRecipient(ASSISTANT)}
          >
            <Bot size={13} aria-hidden="true" />
            {t.mainAgents.directory.assistantOption}
          </button>
        </div>
      </div>
    </div>
  );
}
