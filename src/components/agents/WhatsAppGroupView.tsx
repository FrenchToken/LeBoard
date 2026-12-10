// WhatsApp-style multi-agent group conversation with Altitude · Depth · Outside Judge · Range charter,
// live T3 Code streaming replies, reply-to-message quoting, @mention autocomplete, and slide-over Group Info drawer.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  Hand,
  Layers,
  LoaderCircle,
  Menu,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scale,
  Send,
  Settings2,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { Provider } from '../../../shared/contracts';
import type {
  RoomCharter,
  RoomDetail,
  RoomMember,
  RoomMessage,
  RoomProvider,
  RoomTurnMode,
} from '../../../shared/rooms';
import type { T3OverviewView, T3ThreadPref } from '../../../shared/t3-chat';
import { api, ApiFailure, isAbort } from '../../api';
import { useI18n } from '../../i18n';
import { navigate, paths } from '../../router';
import { Markdown } from '../Markdown';
import { ProviderGlyph } from '../Glyphs';
import {
  continuesRun,
  formatDecisions,
  insertRoomMention,
  latestReads,
  mergeRoomMessages,
  moveIdBy,
  orderRowState,
  parseDecisions,
  roomMention,
} from '../../lib/rooms';
import {
  charterFilledCount,
  formatReplyPreview,
  GROUP_PRESETS,
  groupMemberListSubtitle,
  hasCharterContent,
  memberInitials,
  memberTone,
  ROLE_SUGGESTIONS,
  t3RoomSessionId,
} from '../../lib/groupCharter';
import { refreshRoomsList, upsertRoomSummary } from '../../lib/roomsStore';
import { parseBoardInternalPath } from '../../lib/t3SideChannel';
import { openGroupInSideChannel } from '../../lib/t3SideChannelActions';
import { isObserver } from '../../lib/uiTelemetry';
import '../../styles/whatsapp-groups.css';

const ACTIVE_POLL_MS = 1_200;
const IDLE_POLL_MS = 3_000;
const FOLLOW_SLACK_PX = 64;

const observerSafe = () => {
  try {
    return isObserver();
  } catch {
    return false;
  }
};

function toGlyphProvider(raw: string | null | undefined): Provider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

function toRoomProvider(raw: string | null | undefined): RoomProvider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

function t3ThreadIdFromSession(sessionId: string): string | null {
  return sessionId.startsWith('t3:') ? sessionId.slice(3) : null;
}

function formatClock(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

function formatDay(iso: string, locale: string, fr: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(d, today)) return fr ? 'Aujourd’hui' : 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(d, yesterday)) return fr ? 'Hier' : 'Yesterday';
  return d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

type DrawerTab = 'charter' | 'members' | 'group';

export interface WhatsAppGroupViewProps {
  roomId: string;
  compact?: boolean;
  overview?: T3OverviewView | null;
  prefs?: Record<string, T3ThreadPref>;
  currentPageLabel?: string | null;
  currentPagePath?: string | null;
  onOpenDrawer?: (trigger?: HTMLElement | null) => void;
  onSelectThread?: (threadId: string) => void;
}

export function WhatsAppGroupView({
  roomId,
  compact = false,
  overview = null,
  prefs = {},
  currentPageLabel = null,
  currentPagePath = null,
  onOpenDrawer,
  onSelectThread,
}: WhatsAppGroupViewProps) {
  const { locale: i18nLocale } = useI18n();
  const fr = i18nLocale === 'fr';
  const locale = fr ? 'fr-FR' : 'en-US';
  const observer = observerSafe();

  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [charterExpanded, setCharterExpanded] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('charter');

  const [draft, setDraft] = useState('');
  const [cursor, setCursor] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [replyTo, setReplyTo] = useState<RoomMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [flashSeq, setFlashSeq] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const feedRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottomRef = useRef(true);
  const lastSeqRef = useRef(0);

  const applyRoomUpdate = useCallback((next: RoomDetail, incremental: boolean) => {
    setRoom(prev => {
      if (!prev || !incremental) {
        lastSeqRef.current = next.messages.reduce((m, x) => Math.max(m, x.seq), 0);
        return next;
      }
      const merged = mergeRoomMessages(prev.messages, next.messages);
      lastSeqRef.current = merged.reduce((m, x) => Math.max(m, x.seq), 0);
      return { ...next, messages: merged };
    });
    upsertRoomSummary(next);
  }, []);

  const fetchRoom = useCallback(
    async (incremental: boolean, signal?: AbortSignal) => {
      try {
        const after = incremental && lastSeqRef.current > 0 ? lastSeqRef.current : undefined;
        const data = await api.room(roomId, signal, after);
        applyRoomUpdate(data, incremental && after !== undefined);
        setLoading(false);
        setError(null);
      } catch (err) {
        if (isAbort(err)) return;
        setLoading(false);
        setError(err instanceof ApiFailure ? err.message : fr ? 'Impossible de lire le groupe.' : 'Failed to load group.');
      }
    },
    [roomId, applyRoomUpdate, fr],
  );

  // Initial load when roomId changes
  useEffect(() => {
    lastSeqRef.current = 0;
    setRoom(null);
    setLoading(true);
    setError(null);
    setActionError(null);
    setReplyTo(null);
    stickToBottomRef.current = true;
    const controller = new AbortController();
    void fetchRoom(false, controller.signal);
    return () => controller.abort();
  }, [roomId, fetchRoom]);

  const hasActiveMember = useMemo(
    () => Boolean(room?.members.some(m => m.joinState === 'preparing' || m.turn === 'thinking')),
    [room?.members],
  );

  // Adaptive polling: fast (1.2s) while an agent is streaming/thinking, gentle (3s) when idle.
  useEffect(() => {
    if (!room) return;
    const ms = hasActiveMember ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void fetchRoom(true);
    }, ms);
    return () => window.clearInterval(id);
  }, [room, hasActiveMember, fetchRoom]);

  // Keep feed pinned to bottom when user is already at the bottom.
  const messageCount = room?.messages.length ?? 0;
  const streamingFingerprint = useMemo(
    () => (room?.members ?? []).map(m => `${m.sessionId}:${m.turn}:${m.streamingText?.length ?? 0}`).join('|'),
    [room?.members],
  );

  useEffect(() => {
    const el = feedRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messageCount, streamingFingerprint]);

  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = gap <= FOLLOW_SLACK_PX;
  }, []);

  const membersById = useMemo(() => {
    const map = new Map<string, RoomMember>();
    for (const m of room?.members ?? []) map.set(m.sessionId, m);
    return map;
  }, [room?.members]);

  const memberIndexById = useMemo(() => {
    const map = new Map<string, number>();
    (room?.members ?? []).forEach((m, idx) => map.set(m.sessionId, idx));
    return map;
  }, [room?.members]);

  const messagesBySeq = useMemo(() => {
    const map = new Map<number, RoomMessage>();
    for (const m of room?.messages ?? []) map.set(m.seq, m);
    return map;
  }, [room?.messages]);

  const readsByMessageId = useMemo(
    () =>
      latestReads(
        (room?.messages ?? []).map(m => ({
          id: m.id,
          readBy: m.wakes.filter(w => w.state === 'read' || w.state === 'done').map(w => w.sessionId),
        })),
      ),
    [room?.messages],
  );

  const readyMembers = useMemo(
    () => (room?.members ?? []).filter(m => m.joinState === 'ready'),
    [room?.members],
  );

  const thinkingMembers = useMemo(
    () => readyMembers.filter(m => m.turn === 'thinking'),
    [readyMembers],
  );

  const waitingApprovalMembers = useMemo(
    () => readyMembers.filter(m => m.turn === 'needs-input'),
    [readyMembers],
  );

  const activeMention = useMemo(() => roomMention(draft, cursor), [draft, cursor]);

  const mentionCandidates = useMemo(() => {
    if (!activeMention) return [];
    const q = activeMention.query;
    const items: Array<{ handle: string; label: string; sub: string }> = [];
    if ('all'.startsWith(q) || 'tous'.startsWith(q)) {
      items.push({
        handle: 'all',
        label: '@all',
        sub: fr ? 'Tous les agents actifs' : 'All active agents',
      });
    }
    for (const m of readyMembers) {
      if (m.muted) continue;
      if (
        !q ||
        m.handle.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        (m.role ?? '').toLowerCase().includes(q)
      ) {
        items.push({
          handle: m.handle,
          label: `@${m.handle}`,
          sub: m.role ? `${m.role} · ${m.name}` : m.name,
        });
      }
    }
    return items;
  }, [activeMention, readyMembers, fr]);

  useEffect(() => {
    setMentionIndex(0);
  }, [activeMention?.query]);

  const resizeComposer = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, []);

  useEffect(() => {
    resizeComposer();
  }, [draft, resizeComposer]);

  const completeMentionAt = useCallback(
    (handle: string) => {
      if (!activeMention) return;
      const result = insertRoomMention(draft, activeMention, handle);
      setDraft(result.text);
      setCursor(result.cursor);
      window.requestAnimationFrame(() => {
        const el = composerRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(result.cursor, result.cursor);
      });
    },
    [activeMention, draft],
  );

  const insertChipMention = useCallback((handle: string) => {
    const token = `@${handle} `;
    setDraft(prev => {
      if (prev.includes(`@${handle}`)) return prev;
      return prev.trim().length === 0 ? token : `${prev.trimEnd()} ${token}`;
    });
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      setCursor(len);
    });
  }, []);

  const attachCurrentPage = useCallback(() => {
    if (!currentPagePath) return;
    const ref = currentPageLabel ? `[${currentPageLabel}](${currentPagePath})` : currentPagePath;
    setDraft(prev => (prev.trim() ? `${prev.trimEnd()}\nContexte page : ${ref}\n` : `Contexte page : ${ref}\n`));
    window.requestAnimationFrame(() => composerRef.current?.focus());
  }, [currentPageLabel, currentPagePath]);

  const handleSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || !room || room.status !== 'open' || observer) return;
    setSending(true);
    setActionError(null);
    const quotedSeq = replyTo?.seq ?? null;
    try {
      const posted = await api.postRoom(room.id, {
        text,
        requestId: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        ...(quotedSeq !== null ? { replyToSeq: quotedSeq } : {}),
      });
      setDraft('');
      setCursor(0);
      setReplyTo(null);
      stickToBottomRef.current = true;
      setRoom(prev => {
        if (!prev) return prev;
        const merged = mergeRoomMessages(prev.messages, [posted]);
        lastSeqRef.current = merged.reduce((m, x) => Math.max(m, x.seq), 0);
        return { ...prev, messages: merged };
      });
      void fetchRoom(true);
      void refreshRoomsList();
    } catch (err) {
      setActionError(err instanceof ApiFailure ? err.message : fr ? 'Échec de l’envoi.' : 'Failed to send.');
    } finally {
      setSending(false);
    }
  }, [draft, sending, room, observer, replyTo, fetchRoom, fr]);

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionCandidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex(i => (i + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex(i => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const chosen = mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)];
        if (chosen) completeMentionAt(chosen.handle);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setCursor(0);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleSend();
    }
  };

  const runAction = useCallback(
    async (fn: () => Promise<RoomDetail>) => {
      setActionError(null);
      try {
        const updated = await fn();
        applyRoomUpdate(updated, false);
        void refreshRoomsList();
      } catch (err) {
        setActionError(err instanceof ApiFailure ? err.message : fr ? 'Action impossible.' : 'Action failed.');
      }
    },
    [applyRoomUpdate, fr],
  );

  const jumpToSeq = useCallback((seq: number) => {
    const el = document.getElementById(`wag-msg-${roomId}-${seq}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setFlashSeq(seq);
    window.setTimeout(() => setFlashSeq(prev => (prev === seq ? null : prev)), 1400);
  }, [roomId]);

  const handleBodyClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') ?? '';
    const internal = parseBoardInternalPath(href);
    if (!internal) return;
    event.preventDefault();
    navigate(internal);
  }, []);

  const openMemberThread = useCallback(
    (member: RoomMember) => {
      const tid = t3ThreadIdFromSession(member.sessionId);
      if (tid) {
        if (onSelectThread) onSelectThread(tid);
        else navigate(paths.agents(tid));
      } else {
        navigate(paths.agents(member.mainSessionId ?? member.sessionId));
      }
    },
    [onSelectThread],
  );

  const openDrawerTab = (tab: DrawerTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  if (loading && !room) {
    return (
      <div className={`wag${compact ? ' wag--compact' : ''}`}>
        <div className="wag-empty" role="status">
          <LoaderCircle size={18} className="spin" aria-hidden="true" />
          <p>{fr ? 'Ouverture du groupe…' : 'Opening group…'}</p>
        </div>
      </div>
    );
  }

  if (error && !room) {
    return (
      <div className={`wag${compact ? ' wag--compact' : ''}`}>
        <div className="wag-empty" role="alert">
          <TriangleAlert size={18} aria-hidden="true" />
          <h3>{fr ? 'Groupe indisponible' : 'Group unavailable'}</h3>
          <p>{error}</p>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => void fetchRoom(false)}>
            <RefreshCw size={13} aria-hidden="true" />
            {fr ? 'Réessayer' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  if (!room) return null;

  const isClosed = room.status !== 'open';
  const subtitle = groupMemberListSubtitle(room, fr);
  const subtitleActive = !isClosed && (thinkingMembers.length > 0 || waitingApprovalMembers.length > 0 || Boolean(room.needsYou));
  const charterCount = charterFilledCount(room.charter);
  const hasCharter = hasCharterContent(room.charter);

  return (
    <div className={`wag${compact ? ' wag--compact' : ''}`} data-whatsapp-group={room.id}>
      {/* Header */}
      <header className="wag-head">
        {onOpenDrawer ? (
          <button
            type="button"
            className="icon-btn t3studio__mobile-toggle"
            aria-label={fr ? 'Fils et groupes' : 'Threads and groups'}
            onClick={e => onOpenDrawer(e.currentTarget)}
            data-t3-mobile-toggle
          >
            <Menu size={16} aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          className="wag-head__info"
          onClick={() => setDrawerOpen(prev => !prev)}
          title={fr ? 'Infos du groupe, charte Altitude · Depth · Range et membres' : 'Group info, Altitude · Depth · Range charter, and members'}
          data-wag-info-toggle
        >
          <span className="wag-stack" aria-hidden="true">
            {room.members.slice(0, 3).map((m, idx) => (
              <span
                key={m.sessionId}
                className={`wag-avatar${compact ? ' wag-avatar--sm' : ''} wag-tone-${memberTone(m.sessionId, idx)}`}
              >
                {memberInitials(m.name)}
              </span>
            ))}
            {room.members.length === 0 ? (
              <span className={`wag-avatar${compact ? ' wag-avatar--sm' : ''} wag-tone-blue`}>
                <Users size={13} />
              </span>
            ) : null}
          </span>
          <span className="wag-head__meta">
            <span className="wag-head__title">{room.title}</span>
            <span className={`wag-head__sub${subtitleActive ? ' is-active' : ''}`}>{subtitle}</span>
          </span>
        </button>

        <div className="wag-head__actions">
          {!compact && !isClosed && !observer ? (
            <div className="wag-seg" role="radiogroup" aria-label={fr ? 'Mode de tour' : 'Turn mode'}>
              <button
                type="button"
                role="radio"
                aria-checked={room.turnMode === 'round'}
                className={`wag-seg__btn${room.turnMode === 'round' ? ' is-active' : ''}`}
                onClick={() => void runAction(() => api.setRoomMode(room.id, 'round'))}
                data-wag-mode="round"
              >
                {fr ? 'Tour par tour' : 'Round'}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={room.turnMode === 'free'}
                className={`wag-seg__btn${room.turnMode === 'free' ? ' is-active' : ''}`}
                onClick={() => void runAction(() => api.setRoomMode(room.id, 'free'))}
                data-wag-mode="free"
              >
                @Mentions
              </button>
            </div>
          ) : null}

          {!isClosed && !observer && room.turnMode === 'round' ? (
            room.pausedReason ? (
              <button
                type="button"
                className="wag-pill-btn is-active"
                onClick={() => void runAction(() => api.continueRoom(room.id))}
                title={fr ? 'Reprendre le tour par tour' : 'Resume round'}
              >
                <Play size={12} aria-hidden="true" />
                {!compact ? <span>{fr ? 'Reprendre' : 'Resume'}</span> : null}
              </button>
            ) : thinkingMembers.length > 0 ? (
              <button
                type="button"
                className="wag-pill-btn"
                onClick={() => void runAction(() => api.pauseRoom(room.id))}
                title={fr ? 'Mettre en pause après cette réponse' : 'Pause after this reply'}
              >
                <Pause size={12} aria-hidden="true" />
                {!compact ? <span>{fr ? 'Pause' : 'Pause'}</span> : null}
              </button>
            ) : (
              <button
                type="button"
                className="wag-pill-btn"
                onClick={() => void runAction(() => api.nextRoomSpeaker(room.id))}
                title={fr ? 'Passer au prochain agent de la ronde' : 'Advance to next speaker'}
              >
                <SkipForward size={12} aria-hidden="true" />
                {!compact ? <span>{fr ? 'Suivant' : 'Next'}</span> : null}
              </button>
            )
          ) : null}

          {compact ? (
            <button
              type="button"
              className="wag-pill-btn"
              onClick={() => navigate(paths.rooms(room.id))}
              title={fr ? 'Ouvrir en grand dans Agents' : 'Open full group view'}
            >
              <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className="wag-pill-btn"
              onClick={() => openGroupInSideChannel(room.id)}
              title={fr ? 'Épingler ce groupe dans le panneau latéral' : 'Dock group in side channel'}
              data-wag-dock-side
            >
              <PanelRightOpen size={13} aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            className={`wag-pill-btn${drawerOpen ? ' is-active' : ''}`}
            onClick={() => setDrawerOpen(prev => !prev)}
            aria-expanded={drawerOpen}
            title={fr ? 'Charte, membres et réglages' : 'Charter, members, and settings'}
            data-wag-drawer-btn
          >
            <Settings2 size={13} aria-hidden="true" />
            {!compact ? <span>{fr ? 'Groupe' : 'Info'}</span> : null}
          </button>
        </div>
      </header>

      {/* Altitude · Depth · Outside Judge · Range Charter Ribbon */}
      {hasCharter ? (
        <section className="wag-charter" aria-label={fr ? 'Charte Altitude · Depth · Range' : 'Altitude · Depth · Range Charter'} data-wag-charter-ribbon>
          <div className="wag-charter__summary">
            {room.charter?.altitude ? (
              <button
                type="button"
                className="wag-charter__chip"
                onClick={() => setCharterExpanded(v => !v)}
                title={room.charter.altitude}
              >
                <Compass size={12} aria-hidden="true" />
                <strong>Altitude</strong>
                <span>{room.charter.altitude}</span>
              </button>
            ) : null}
            {room.charter?.depth ? (
              <button
                type="button"
                className="wag-charter__chip"
                onClick={() => setCharterExpanded(v => !v)}
                title={room.charter.depth}
              >
                <Layers size={12} aria-hidden="true" />
                <strong>Depth</strong>
                <span>{room.charter.depth}</span>
              </button>
            ) : null}
            {room.charter?.judge ? (
              <button
                type="button"
                className="wag-charter__chip"
                onClick={() => setCharterExpanded(v => !v)}
                title={room.charter.judge}
              >
                <Scale size={12} aria-hidden="true" />
                <strong>{fr ? 'Juge' : 'Judge'}</strong>
                <span>{room.charter.judge}</span>
              </button>
            ) : null}
            {room.charter?.range ? (
              <button
                type="button"
                className="wag-charter__chip"
                onClick={() => setCharterExpanded(v => !v)}
                title={room.charter.range}
              >
                <Sparkles size={12} aria-hidden="true" />
                <strong>Range</strong>
                <span>{room.charter.range}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="wag-pill-btn"
              onClick={() => setCharterExpanded(v => !v)}
              aria-expanded={charterExpanded}
              style={{ marginLeft: 'auto', height: 24, padding: '0 8px' }}
            >
              {charterExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <span>{charterExpanded ? (fr ? 'Réduire' : 'Less') : `${charterCount}/4`}</span>
            </button>
          </div>

          {charterExpanded ? (
            <div className="wag-charter__expanded">
              {room.charter?.altitude ? (
                <div className="wag-charter__item">
                  <span className="wag-charter__label"><Compass size={11} aria-hidden="true" /> Altitude</span>
                  <p className="wag-charter__val">{room.charter.altitude}</p>
                </div>
              ) : null}
              {room.charter?.depth ? (
                <div className="wag-charter__item">
                  <span className="wag-charter__label"><Layers size={11} aria-hidden="true" /> Depth</span>
                  <p className="wag-charter__val">{room.charter.depth}</p>
                </div>
              ) : null}
              {room.charter?.judge ? (
                <div className="wag-charter__item">
                  <span className="wag-charter__label"><Scale size={11} aria-hidden="true" /> {fr ? 'Juge externe' : 'Outside Judge'}</span>
                  <p className="wag-charter__val">{room.charter.judge}</p>
                </div>
              ) : null}
              {room.charter?.range ? (
                <div className="wag-charter__item">
                  <span className="wag-charter__label"><Sparkles size={11} aria-hidden="true" /> Range</span>
                  <p className="wag-charter__val">{room.charter.range}</p>
                </div>
              ) : null}
              {!observer ? (
                <div className="wag-charter__item" style={{ justifyContent: 'flex-end', alignItems: 'flex-start' }}>
                  <button type="button" className="wag-pill-btn" onClick={() => openDrawerTab('charter')}>
                    {fr ? 'Modifier la charte' : 'Edit charter'}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Main split: Stage + optional slide-over Info Drawer */}
      <div className="wag-body">
        <div className="wag-stage">
          {actionError ? (
            <div className="wag-banner" role="alert">
              <TriangleAlert size={14} aria-hidden="true" />
              <span className="wag-banner__text">{actionError}</span>
              <button type="button" className="wag-act-btn" onClick={() => setActionError(null)} aria-label={fr ? 'Fermer' : 'Dismiss'}>
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {room.needsYou && !isClosed ? (
            <div className="wag-banner" role="status" data-wag-needs-you>
              <Hand size={14} aria-hidden="true" />
              <span className="wag-banner__text">
                <strong>@{membersById.get(room.needsYou.sessionId)?.handle ?? 'agent'}</strong>{' '}
                {fr ? 'lève la main : ' : 'needs you: '}
                {room.needsYou.question}
              </span>
              {!observer ? (
                <>
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    onClick={() => {
                      const handle = membersById.get(room.needsYou!.sessionId)?.handle;
                      if (handle) insertChipMention(handle);
                      else composerRef.current?.focus();
                    }}
                  >
                    {fr ? 'Répondre' : 'Reply'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => void runAction(() => api.continueRoom(room.id))}
                  >
                    {fr ? 'Continuer' : 'Continue'}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}

          {!room.needsYou && room.pausedReason && !isClosed ? (
            <div className="wag-banner wag-banner--muted" role="status">
              <Pause size={14} aria-hidden="true" />
              <span className="wag-banner__text">
                {room.pausedReason === 'human'
                  ? (fr ? 'Groupe en pause.' : 'Group paused.')
                  : room.pausedReason === 'member_failed'
                    ? (fr ? 'Un agent a rencontré une erreur. Vérifie les membres ou reprends.' : 'An agent hit an error. Inspect members or resume.')
                    : (fr ? 'Limite automatique atteinte — reprends quand tu veux.' : 'Auto-turn limit reached — resume when ready.')}
              </span>
              {!observer ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void runAction(() => api.continueRoom(room.id))}
                >
                  <Play size={12} aria-hidden="true" />
                  {fr ? 'Reprendre' : 'Resume'}
                </button>
              ) : null}
            </div>
          ) : null}

          {waitingApprovalMembers.length > 0 && !isClosed ? (
            <div className="wag-banner" role="status">
              <TriangleAlert size={14} aria-hidden="true" />
              <span className="wag-banner__text">
                {waitingApprovalMembers.map(m => `@${m.handle}`).join(', ')}{' '}
                {fr ? 'attend ton approbation dans son fil T3.' : 'is waiting for your approval in its T3 thread.'}
              </span>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => openMemberThread(waitingApprovalMembers[0]!)}
              >
                <ExternalLink size={12} aria-hidden="true" />
                {fr ? 'Ouvrir' : 'Open'}
              </button>
            </div>
          ) : null}

          {isClosed ? (
            <div className="wag-banner wag-banner--muted" role="status">
              <Archive size={14} aria-hidden="true" />
              <span className="wag-banner__text">
                {fr ? 'Ce groupe est clôturé (lecture seule).' : 'This group is closed (read-only).'}
              </span>
            </div>
          ) : null}

          {/* WhatsApp Message Feed */}
          <div className="wag-feed" ref={feedRef} onScroll={handleFeedScroll} onClick={handleBodyClick} data-wag-feed>
            <div className="wag-feed__inner">
              {room.messages.length === 0 && thinkingMembers.length === 0 ? (
                <div className="wag-empty">
                  <Users size={24} aria-hidden="true" />
                  <h3>{room.title}</h3>
                  <p>
                    {room.turnMode === 'round'
                      ? (fr
                          ? 'Écris le sujet : chaque agent répondra à son tour selon son rôle et la charte Altitude · Depth · Range.'
                          : 'Post a prompt: each agent will reply in turn following its role and the Altitude · Depth · Range charter.')
                      : (fr
                          ? 'Groupe libre : tape @handle ou @all pour interpeller un ou plusieurs agents comme sur WhatsApp.'
                          : 'Free group: type @handle or @all to wake one or more agents like WhatsApp.')}
                  </p>
                  {!hasCharter && !observer ? (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => openDrawerTab('charter')}>
                      <Compass size={13} aria-hidden="true" />
                      {fr ? 'Définir la charte Altitude · Depth · Range' : 'Set Altitude · Depth · Range charter'}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {room.messages.map((message, idx) => {
                const prev = idx > 0 ? room.messages[idx - 1] : undefined;
                const showDay = !prev || dayKey(prev.createdAt) !== dayKey(message.createdAt);
                const dayPill = showDay ? (
                  <div key={`day-${message.seq}`} className="wag-day">
                    {formatDay(message.createdAt, locale, fr)}
                  </div>
                ) : null;

                if (message.kind === 'notice') {
                  return (
                    <div key={message.id} style={{ display: 'contents' }}>
                      {dayPill}
                      <div className="wag-notice">{message.text}</div>
                    </div>
                  );
                }

                const isHuman = message.from.kind === 'owner';
                const senderMember = message.from.kind === 'session' ? membersById.get(message.from.sessionId) : undefined;
                const senderIndex = senderMember ? (memberIndexById.get(senderMember.sessionId) ?? 0) : 0;
                const tone = senderMember ? memberTone(senderMember.sessionId, senderIndex) : 'blue';
                const continued = !showDay && continuesRun(prev, message);
                const quoted = message.replyToSeq != null ? messagesBySeq.get(message.replyToSeq) ?? null : null;
                const quotedPreview = quoted ? formatReplyPreview(quoted, membersById, fr) : null;
                const readers = readsByMessageId.get(message.id) ?? [];
                const isActiveNeedsYou = Boolean(message.needsYou && room.needsYou?.messageId === message.id);

                return (
                  <div key={message.id} style={{ display: 'contents' }}>
                    {dayPill}
                    <div
                      id={`wag-msg-${room.id}-${message.seq}`}
                      className={`wag-row ${isHuman ? 'wag-row--human' : 'wag-row--agent'}${continued ? ' wag-row--continued' : ''}${flashSeq === message.seq ? ' is-flash' : ''}`}
                      data-wag-msg={message.seq}
                    >
                      {!isHuman ? (
                        <div className="wag-row__gutter">
                          {!continued ? (
                            <span
                              className={`wag-avatar wag-tone-${tone}`}
                              title={senderMember ? `${senderMember.name}${senderMember.role ? ` · ${senderMember.role}` : ''}` : undefined}
                            >
                              {memberInitials(senderMember?.name ?? 'A')}
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      <article className={`wag-bubble${message.needsYou ? ' wag-bubble--needs-you' : ''}`}>
                        <div className="wag-bubble__actions">
                          {!isClosed && !observer ? (
                            <button
                              type="button"
                              className="wag-act-btn"
                              title={fr ? 'Répondre en citant ce message' : 'Reply quoting this message'}
                              aria-label={fr ? 'Répondre' : 'Reply'}
                              onClick={() => {
                                setReplyTo(message);
                                composerRef.current?.focus();
                              }}
                              data-wag-reply-btn={message.seq}
                            >
                              <CornerUpLeft size={13} aria-hidden="true" />
                            </button>
                          ) : null}
                          {!isHuman && senderMember && !isClosed && !observer ? (
                            <button
                              type="button"
                              className="wag-act-btn"
                              title={`@${senderMember.handle}`}
                              aria-label={`@${senderMember.handle}`}
                              onClick={() => insertChipMention(senderMember.handle)}
                            >
                              <AtSign size={13} aria-hidden="true" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="wag-act-btn"
                            title={fr ? 'Copier' : 'Copy'}
                            aria-label={fr ? 'Copier' : 'Copy'}
                            onClick={() => {
                              void navigator.clipboard?.writeText(message.text).then(() => {
                                setCopiedId(message.id);
                                window.setTimeout(() => setCopiedId(c => (c === message.id ? null : c)), 1400);
                              });
                            }}
                          >
                            {copiedId === message.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                          </button>
                        </div>

                        {!isHuman && !continued ? (
                          <div className="wag-bubble__head">
                            {senderMember ? (
                              <button
                                type="button"
                                className={`wag-bubble__author wag-author-${tone}`}
                                style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer' }}
                                onClick={() => openMemberThread(senderMember)}
                                title={fr ? 'Ouvrir le fil de cet agent' : 'Open this agent thread'}
                              >
                                {senderMember.name}
                              </button>
                            ) : (
                              <span className="wag-bubble__author">{fr ? 'Agent' : 'Agent'}</span>
                            )}
                            {senderMember?.role ? (
                              <span className="wag-role-tag">{senderMember.role}</span>
                            ) : null}
                            {senderMember ? (
                              <span className="wag-provider-tag" title={senderMember.model ?? senderMember.provider}>
                                <ProviderGlyph provider={toGlyphProvider(senderMember.provider)} size={12} />
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {quotedPreview && message.replyToSeq != null ? (
                          <button
                            type="button"
                            className="wag-quote"
                            onClick={() => jumpToSeq(message.replyToSeq!)}
                          >
                            <span className="wag-quote__who">{quotedPreview.author}</span>
                            <span className="wag-quote__text">{quotedPreview.excerpt}</span>
                          </button>
                        ) : null}

                        <div className="wag-bubble__body">
                          <Markdown text={message.text} />
                        </div>

                        {isActiveNeedsYou && !observer && !isClosed ? (
                          <div className="wag-needs-actions">
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              onClick={() => {
                                setReplyTo(message);
                                if (senderMember) insertChipMention(senderMember.handle);
                                else composerRef.current?.focus();
                              }}
                            >
                              {fr ? 'Répondre' : 'Reply'}
                            </button>
                            <button
                              type="button"
                              className="btn btn--secondary btn--sm"
                              onClick={() => void runAction(() => api.continueRoom(room.id))}
                            >
                              {fr ? 'Continuer sans bloquer' : 'Continue round'}
                            </button>
                          </div>
                        ) : null}

                        <div className="wag-bubble__foot">
                          {readers.length > 0 ? (
                            <span title={readers.map(id => `@${membersById.get(id)?.handle ?? id}`).join(', ')}>
                              {fr ? 'Vu par' : 'Seen by'} {readers.length}
                            </span>
                          ) : null}
                          <span>{formatClock(message.createdAt, locale)}</span>
                          {isHuman ? (
                            <CheckCheck size={13} aria-label={fr ? 'Envoyé' : 'Sent'} />
                          ) : null}
                        </div>
                      </article>
                    </div>
                  </div>
                );
              })}

              {/* Live typing / streaming preview bubbles */}
              {thinkingMembers.map(member => {
                const idx = memberIndexById.get(member.sessionId) ?? 0;
                const tone = memberTone(member.sessionId, idx);
                return (
                  <div key={`typing-${member.sessionId}`} className="wag-row wag-row--agent" data-wag-typing={member.handle}>
                    <div className="wag-row__gutter">
                      <span className={`wag-avatar wag-tone-${tone}`}>{memberInitials(member.name)}</span>
                    </div>
                    <div className="wag-typing-bubble">
                      <div className="wag-typing-top">
                        <strong className={`wag-author-${tone}`}>@{member.handle}</strong>
                        {member.role ? <span className="wag-role-tag">{member.role}</span> : null}
                        <span className="wag-dots" aria-hidden="true"><i /><i /><i /></span>
                        <span>{fr ? 'répond…' : 'replying…'}</span>
                        {!observer ? (
                          <button
                            type="button"
                            className="wag-pill-btn"
                            style={{ marginLeft: 'auto', height: 24, padding: '0 8px' }}
                            onClick={() => void runAction(() => api.stopRoomMember(room.id, member.sessionId))}
                          >
                            <Square size={10} aria-hidden="true" />
                            <span>Stop</span>
                          </button>
                        ) : null}
                      </div>
                      {member.streamingText ? (
                        <div className="wag-stream-preview">{member.streamingText}</div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* WhatsApp Composer */}
          {!isClosed && !observer ? (
            <div className="wag-composer-wrap">
              <div className="wag-composer-inner">
                {/* Quick @mention chips + attach current Board page */}
                <div className="wag-mention-chips">
                  {readyMembers.length > 1 ? (
                    <button type="button" className="wag-mchip" onClick={() => insertChipMention('all')}>
                      <span>@all</span>
                    </button>
                  ) : null}
                  {readyMembers
                    .filter(m => !m.muted)
                    .map(m => (
                      <button
                        key={m.sessionId}
                        type="button"
                        className="wag-mchip"
                        onClick={() => insertChipMention(m.handle)}
                        title={m.name}
                      >
                        <ProviderGlyph provider={toGlyphProvider(m.provider)} size={11} />
                        <span>@{m.handle}</span>
                        {m.role ? <span className="wag-mchip__role">· {m.role}</span> : null}
                      </button>
                    ))}
                  {compact && currentPagePath ? (
                    <button
                      type="button"
                      className="wag-mchip"
                      onClick={attachCurrentPage}
                      title={currentPageLabel ?? currentPagePath}
                    >
                      <FileText size={11} aria-hidden="true" />
                      <span>{fr ? 'Joindre la page' : 'Attach page'}</span>
                    </button>
                  ) : null}
                </div>

                {/* Reply-to preview bar */}
                {replyTo ? (
                  <div className="wag-reply-bar" data-wag-reply-bar>
                    <div className="wag-reply-bar__body">
                      <span className="wag-reply-bar__who">
                        {formatReplyPreview(replyTo, membersById, fr).author}
                      </span>
                      <span className="wag-reply-bar__text">
                        {formatReplyPreview(replyTo, membersById, fr).excerpt}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wag-act-btn"
                      onClick={() => setReplyTo(null)}
                      aria-label={fr ? 'Annuler la citation' : 'Cancel reply'}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                {/* @mention autocomplete popup */}
                {mentionCandidates.length > 0 ? (
                  <ul className="wag-mention-menu" role="listbox" aria-label="@mentions">
                    {mentionCandidates.map((cand, idx) => (
                      <li key={cand.handle} role="option" aria-selected={idx === mentionIndex}>
                        <button
                          type="button"
                          onMouseDown={e => {
                            e.preventDefault();
                            completeMentionAt(cand.handle);
                          }}
                        >
                          <strong>{cand.label}</strong>
                          <span className="wag-mention-menu__sub">{cand.sub}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className="wag-composer">
                  <textarea
                    ref={composerRef}
                    rows={1}
                    value={draft}
                    placeholder={
                      room.turnMode === 'round'
                        ? (fr ? 'Message au groupe… (@handle pour cibler)' : 'Message the group… (@handle to target)')
                        : (fr ? 'Message au groupe… tape @handle ou @all' : 'Message the group… type @handle or @all')
                    }
                    onChange={e => {
                      setDraft(e.target.value);
                      setCursor(e.target.selectionStart ?? e.target.value.length);
                    }}
                    onClick={e => setCursor((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                    onKeyUp={e => setCursor((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                    onKeyDown={handleComposerKeyDown}
                    data-wag-composer
                  />
                  <div className="wag-composer__bar">
                    <span className="wag-composer__hint">
                      {room.turnMode === 'round'
                        ? (fr ? 'Tour par tour · Entrée pour envoyer' : 'Round · Enter to send')
                        : (fr ? '@Mentions · tape @ pour réveiller un agent' : '@Mentions · type @ to wake an agent')}
                    </span>
                    <button
                      type="button"
                      className="wag-send"
                      disabled={sending || !draft.trim()}
                      onClick={() => void handleSend()}
                      aria-label={fr ? 'Envoyer' : 'Send'}
                      data-wag-send
                    >
                      {sending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Slide-over Group Info / Charter / Members / Spawn Drawer */}
        {drawerOpen ? (
          <GroupInfoDrawer
            room={room}
            tab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={() => setDrawerOpen(false)}
            overview={overview}
            prefs={prefs}
            observer={observer}
            fr={fr}
            onRunAction={runAction}
            onOpenMemberThread={openMemberThread}
          />
        ) : null}
      </div>
    </div>
  );
}

/* ───────────── Slide-over Group Info Drawer ───────────── */

function GroupInfoDrawer({
  room,
  tab,
  onTabChange,
  onClose,
  overview,
  prefs,
  observer,
  fr,
  onRunAction,
  onOpenMemberThread,
}: {
  room: RoomDetail;
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  overview: T3OverviewView | null;
  prefs: Record<string, T3ThreadPref>;
  observer: boolean;
  fr: boolean;
  onRunAction: (fn: () => Promise<RoomDetail>) => Promise<void>;
  onOpenMemberThread: (member: RoomMember) => void;
}) {
  const isClosed = room.status !== 'open';

  // Charter + Decisions state
  const [altitude, setAltitude] = useState(room.charter?.altitude ?? room.goal ?? '');
  const [depth, setDepth] = useState(room.charter?.depth ?? '');
  const [judge, setJudge] = useState(room.charter?.judge ?? '');
  const [range, setRange] = useState(room.charter?.range ?? '');
  const [decisionsText, setDecisionsText] = useState(formatDecisions(room.decisions));
  const [decisionsBaseRev, setDecisionsBaseRev] = useState(room.decisionsRevision);
  const [savingCharter, setSavingCharter] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Sync charter inputs when switching rooms
  useEffect(() => {
    setAltitude(room.charter?.altitude ?? room.goal ?? '');
    setDepth(room.charter?.depth ?? '');
    setJudge(room.charter?.judge ?? '');
    setRange(room.charter?.range ?? '');
    setDecisionsText(formatDecisions(room.decisions));
    setDecisionsBaseRev(room.decisionsRevision);
  }, [room.id]);

  // Add existing T3 agent state
  const [addSearch, setAddSearch] = useState('');
  const [addRole, setAddRole] = useState('');
  const [addingId, setAddingId] = useState<string | null>(null);

  // Spawn new T3 specialist state
  const [spawnOpen, setSpawnOpen] = useState(false);
  const [spawnProjectId, setSpawnProjectId] = useState(() => overview?.projects[0]?.id ?? '');
  const [spawnName, setSpawnName] = useState('');
  const [spawnRole, setSpawnRole] = useState('');
  const [spawnModelKey, setSpawnModelKey] = useState('');
  const [spawning, setSpawning] = useState(false);

  // Inline member role draft
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>({});

  // Close group state
  const [conclusions, setConclusions] = useState('');
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (!spawnProjectId && overview?.projects[0]?.id) {
      setSpawnProjectId(overview.projects[0].id);
    }
  }, [overview?.projects, spawnProjectId]);

  const existingMemberIds = useMemo(
    () => new Set(room.members.map(m => m.sessionId)),
    [room.members],
  );

  const addableThreads = useMemo(() => {
    const q = addSearch.trim().toLowerCase();
    return (overview?.threads ?? [])
      .filter(t => !t.archived && !prefs[t.id]?.archived && !existingMemberIds.has(t3RoomSessionId(t.id)))
      .map(t => ({
        thread: t,
        title: prefs[t.id]?.customTitle?.trim() || t.title?.trim() || t.id,
        pinned: Boolean(prefs[t.id]?.pinned || prefs[t.id]?.projectMode),
      }))
      .filter(
        item =>
          !q ||
          item.title.toLowerCase().includes(q) ||
          (item.thread.projectName ?? '').toLowerCase().includes(q) ||
          (item.thread.provider ?? '').toLowerCase().includes(q),
      )
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return Date.parse(b.thread.updatedAt ?? '') - Date.parse(a.thread.updatedAt ?? '');
      })
      .slice(0, 15);
  }, [overview?.threads, prefs, existingMemberIds, addSearch]);

  const enabledProviders = useMemo(
    () => (overview?.providers ?? []).filter(p => p.enabled && p.models.length > 0),
    [overview?.providers],
  );

  const saveCharterAndDecisions = async () => {
    if (observer || savingCharter) return;
    setSavingCharter(true);
    setSavedNotice(false);
    try {
      const charterPayload: RoomCharter = {
        altitude: altitude.trim() || null,
        depth: depth.trim() || null,
        judge: judge.trim() || null,
        range: range.trim() || null,
      };
      await onRunAction(() => api.setRoomCharter(room.id, charterPayload));
      const parsedDecisions = parseDecisions(decisionsText);
      if (JSON.stringify(parsedDecisions) !== JSON.stringify(room.decisions)) {
        await onRunAction(async () => {
          const updated = await api.setRoomDecisions(room.id, {
            decisions: parsedDecisions,
            revision: decisionsBaseRev,
          });
          setDecisionsBaseRev(updated.decisionsRevision);
          return updated;
        });
      }
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1600);
    } finally {
      setSavingCharter(false);
    }
  };

  const handleAddExisting = async (item: { thread: NonNullable<T3OverviewView['threads']>[number]; title: string }) => {
    if (observer || addingId) return;
    setAddingId(item.thread.id);
    try {
      await onRunAction(() =>
        api.addRoomMember(room.id, t3RoomSessionId(item.thread.id), undefined, {
          name: item.title,
          role: addRole.trim() || null,
          provider: toRoomProvider(item.thread.provider),
          model: item.thread.model ?? null,
        }),
      );
      setAddRole('');
    } finally {
      setAddingId(null);
    }
  };

  const handleSpawnSpecialist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (observer || spawning || !spawnProjectId) return;
    setSpawning(true);
    try {
      const [provider, model] = spawnModelKey ? spawnModelKey.split('::') : [undefined, undefined];
      await onRunAction(() =>
        api.spawnRoomMember(room.id, {
          projectId: spawnProjectId,
          title: spawnName.trim() || spawnRole.trim() || (fr ? 'Spécialiste' : 'Specialist'),
          role: spawnRole.trim() || null,
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
        }),
      );
      setSpawnName('');
      setSpawnRole('');
      setSpawnOpen(false);
    } finally {
      setSpawning(false);
    }
  };

  const handleCloseRoom = async () => {
    if (observer || closing || isClosed) return;
    setClosing(true);
    try {
      await onRunAction(() =>
        api.closeRoom(room.id, {
          conclusion: conclusions.trim() || (fr ? 'Groupe clôturé.' : 'Group closed.'),
          requestId: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `close-${Date.now()}`,
        }),
      );
    } finally {
      setClosing(false);
    }
  };

  const orderedIds = room.members.map(m => m.sessionId);

  return (
    <aside className="wag-drawer" aria-label={fr ? 'Infos du groupe' : 'Group info'} data-wag-drawer>
      <div className="wag-drawer__head">
        <h3>{fr ? 'Infos du groupe' : 'Group info'}</h3>
        <button type="button" className="wag-act-btn" onClick={onClose} aria-label={fr ? 'Fermer' : 'Close'}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="wag-drawer__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'charter'}
          className={`wag-drawer__tab${tab === 'charter' ? ' is-active' : ''}`}
          onClick={() => onTabChange('charter')}
          data-wag-tab="charter"
        >
          {fr ? 'Charte' : 'Charter'}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'members'}
          className={`wag-drawer__tab${tab === 'members' ? ' is-active' : ''}`}
          onClick={() => onTabChange('members')}
          data-wag-tab="members"
        >
          {fr ? `Membres (${room.members.length})` : `Members (${room.members.length})`}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'group'}
          className={`wag-drawer__tab${tab === 'group' ? ' is-active' : ''}`}
          onClick={() => onTabChange('group')}
          data-wag-tab="group"
        >
          {fr ? 'Réglages' : 'Settings'}
        </button>
      </div>

      <div className="wag-drawer__body">
        {tab === 'charter' ? (
          <>
            {!observer && !isClosed ? (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {GROUP_PRESETS.filter(p => p.id !== 'custom').map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    className="wag-mchip"
                    onClick={() => {
                      const src = fr ? preset.charterFr : preset.charterEn;
                      setAltitude(src.altitude ?? '');
                      setDepth(src.depth ?? '');
                      setJudge(src.judge ?? '');
                      setRange(src.range ?? '');
                    }}
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>{fr ? preset.labelFr : preset.labelEn}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="wag-field">
              <label htmlFor="wag-c-altitude"><Compass size={12} aria-hidden="true" /> Altitude</label>
              <textarea
                id="wag-c-altitude"
                rows={2}
                disabled={observer || isClosed}
                value={altitude}
                placeholder={fr ? 'Le vrai résultat visé au-delà de la tâche…' : 'The real outcome beyond the literal task…'}
                onChange={e => setAltitude(e.target.value)}
              />
            </div>

            <div className="wag-field">
              <label htmlFor="wag-c-depth"><Layers size={12} aria-hidden="true" /> Depth</label>
              <textarea
                id="wag-c-depth"
                rows={2}
                disabled={observer || isClosed}
                value={depth}
                placeholder={fr ? 'Sources brutes, fichiers, logs exacts à lire…' : 'Raw files, logs, exact commands to inspect…'}
                onChange={e => setDepth(e.target.value)}
              />
            </div>

            <div className="wag-field">
              <label htmlFor="wag-c-judge"><Scale size={12} aria-hidden="true" /> {fr ? 'Juge externe' : 'Outside Judge'}</label>
              <textarea
                id="wag-c-judge"
                rows={2}
                disabled={observer || isClosed}
                value={judge}
                placeholder={fr ? 'Tests, contrôle négatif (known-bad), rendu réel…' : 'Tests, known-bad control, live render…'}
                onChange={e => setJudge(e.target.value)}
              />
            </div>

            <div className="wag-field">
              <label htmlFor="wag-c-range"><Sparkles size={12} aria-hidden="true" /> Range</label>
              <textarea
                id="wag-c-range"
                rows={2}
                disabled={observer || isClosed}
                value={range}
                placeholder={fr ? 'Rôles complémentaires de l’équipe…' : 'Complementary roles across the crew…'}
                onChange={e => setRange(e.target.value)}
              />
            </div>

            <div className="wag-field">
              <label htmlFor="wag-c-decisions">{fr ? 'Décisions actées (une par ligne)' : 'Agreed decisions (one per line)'}</label>
              <textarea
                id="wag-c-decisions"
                rows={3}
                disabled={observer || isClosed}
                value={decisionsText}
                placeholder={fr ? '– Utiliser SQLite comme source de vérité\n– Vérifier à 1440px et 390px' : '– Use SQLite as source of truth'}
                onChange={e => setDecisionsText(e.target.value)}
              />
            </div>

            {!observer && !isClosed ? (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={savingCharter}
                onClick={() => void saveCharterAndDecisions()}
                data-wag-save-charter
              >
                {savingCharter ? (
                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                ) : savedNotice ? (
                  <Check size={13} aria-hidden="true" />
                ) : null}
                <span>{savedNotice ? (fr ? 'Enregistré' : 'Saved') : (fr ? 'Enregistrer la charte' : 'Save charter')}</span>
              </button>
            ) : null}
          </>
        ) : null}

        {tab === 'members' ? (
          <>
            <datalist id="wag-drawer-role-list">
              {ROLE_SUGGESTIONS.map(r => <option key={r} value={r} />)}
            </datalist>

            {room.members.map((member, idx) => {
              const row = orderRowState(member, room, fr);
              const tone = memberTone(member.sessionId, idx);
              const roleVal = roleDrafts[member.sessionId] ?? (member.role ?? '');
              const roleDirty = roleVal.trim() !== (member.role ?? '').trim();

              return (
                <div key={member.sessionId} className="wag-member-card" data-wag-member={member.handle}>
                  <div className="wag-member-card__top">
                    <span className={`wag-avatar wag-avatar--sm wag-tone-${tone}`}>
                      {memberInitials(member.name)}
                    </span>
                    <div className="wag-member-card__name">
                      <strong>{member.name}</strong>
                      <span>
                        @{member.handle} · {row.label}
                        {member.model ? ` · ${member.model}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wag-act-btn"
                      title={fr ? 'Ouvrir le fil de l’agent' : 'Open agent thread'}
                      onClick={() => onOpenMemberThread(member)}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </button>
                  </div>

                  {!observer && !isClosed ? (
                    <>
                      <div className="wag-member-card__controls">
                        <input
                          type="text"
                          list="wag-drawer-role-list"
                          value={roleVal}
                          placeholder={fr ? 'Rôle (ex: Builder, Skeptic, Judge)' : 'Role (e.g. Builder, Skeptic, Judge)'}
                          style={{
                            flex: 1,
                            minWidth: 120,
                            padding: '4px 8px',
                            border: '1px solid var(--line)',
                            borderRadius: 'var(--r-control)',
                            background: 'var(--bg)',
                            color: 'var(--ink)',
                            fontSize: 12,
                          }}
                          onChange={e => setRoleDrafts(prev => ({ ...prev, [member.sessionId]: e.target.value }))}
                          onBlur={() => {
                            if (roleDirty) {
                              void onRunAction(() =>
                                api.setRoomMember(room.id, member.sessionId, { role: roleVal.trim() || null }),
                              );
                            }
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && roleDirty) {
                              e.preventDefault();
                              void onRunAction(() =>
                                api.setRoomMember(room.id, member.sessionId, { role: roleVal.trim() || null }),
                              );
                            }
                          }}
                        />
                        {roleDirty ? (
                          <button
                            type="button"
                            className="wag-pill-btn is-active"
                            style={{ height: 26, padding: '0 8px' }}
                            onClick={() =>
                              void onRunAction(() =>
                                api.setRoomMember(room.id, member.sessionId, { role: roleVal.trim() || null }),
                              )
                            }
                          >
                            <Check size={11} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>

                      <div className="wag-member-card__controls">
                        <button
                          type="button"
                          className="wag-act-btn"
                          disabled={idx === 0}
                          title={fr ? 'Monter dans l’ordre de parole' : 'Move earlier in order'}
                          onClick={() => void onRunAction(() => api.setRoomOrder(room.id, moveIdBy(orderedIds, member.sessionId, -1)))}
                        >
                          <ArrowUp size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="wag-act-btn"
                          disabled={idx === room.members.length - 1}
                          title={fr ? 'Descendre dans l’ordre de parole' : 'Move later in order'}
                          onClick={() => void onRunAction(() => api.setRoomOrder(room.id, moveIdBy(orderedIds, member.sessionId, 1)))}
                        >
                          <ArrowDown size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="wag-act-btn"
                          title={member.muted ? (fr ? 'Réactiver' : 'Unmute') : (fr ? 'Mettre en sourdine' : 'Mute')}
                          onClick={() =>
                            void onRunAction(() => api.setRoomMember(room.id, member.sessionId, { muted: !member.muted }))
                          }
                        >
                          {member.muted ? <VolumeX size={13} aria-hidden="true" /> : <Volume2 size={13} aria-hidden="true" />}
                        </button>
                        {member.turn === 'thinking' ? (
                          <button
                            type="button"
                            className="wag-act-btn"
                            title="Stop"
                            onClick={() => void onRunAction(() => api.stopRoomMember(room.id, member.sessionId))}
                          >
                            <Square size={12} aria-hidden="true" />
                          </button>
                        ) : null}
                        {member.turn === 'failed' || member.turn === 'not-delivered' ? (
                          <button
                            type="button"
                            className="wag-act-btn"
                            title={fr ? 'Réessayer' : 'Retry'}
                            onClick={() => void onRunAction(() => api.retryRoomMember(room.id, member.sessionId))}
                          >
                            <RefreshCw size={12} aria-hidden="true" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="wag-act-btn"
                          style={{ marginLeft: 'auto' }}
                          title={fr ? 'Retirer du groupe' : 'Remove from group'}
                          onClick={() => void onRunAction(() => api.removeRoomMember(room.id, member.sessionId))}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
              );
            })}

            {!observer && !isClosed && overview?.engine.state === 'connected' ? (
              <>
                {/* Add existing T3 agent */}
                <div className="wag-field" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                  <label>{fr ? 'Ajouter un agent T3 existant' : 'Add existing T3 agent'}</label>
                  <input
                    type="text"
                    value={addSearch}
                    placeholder={fr ? 'Filtrer par nom, projet ou provider…' : 'Filter by name, project, or provider…'}
                    onChange={e => setAddSearch(e.target.value)}
                  />
                  <input
                    type="text"
                    list="wag-drawer-role-list"
                    value={addRole}
                    placeholder={fr ? 'Rôle optionnel (ex: Outside Judge)' : 'Optional role (e.g. Outside Judge)'}
                    onChange={e => setAddRole(e.target.value)}
                  />
                  <div className="wag-picker-list" style={{ maxHeight: 160 }}>
                    {addableThreads.length === 0 ? (
                      <p style={{ margin: 6, fontSize: 12, color: 'var(--ink-3)' }}>
                        {fr ? 'Aucun autre fil T3 trouvé.' : 'No other T3 threads found.'}
                      </p>
                    ) : (
                      addableThreads.map(item => (
                        <button
                          key={item.thread.id}
                          type="button"
                          className="wag-picker-row"
                          disabled={addingId === item.thread.id}
                          onClick={() => void handleAddExisting(item)}
                        >
                          <ProviderGlyph provider={toGlyphProvider(item.thread.provider)} size={13} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.title}
                          </span>
                          <Plus size={13} style={{ marginLeft: 'auto', flex: 'none' }} aria-hidden="true" />
                        </button>
                      ))
                    )}
                  </div>
                </div>

                {/* Spawn a brand-new T3 specialist directly into this group */}
                <div className="wag-field" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => setSpawnOpen(v => !v)}
                    data-wag-spawn-toggle
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>{fr ? 'Lancer un nouveau spécialiste T3' : 'Spawn new T3 specialist'}</span>
                  </button>

                  {spawnOpen ? (
                    <form onSubmit={e => void handleSpawnSpecialist(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                      <select value={spawnProjectId} onChange={e => setSpawnProjectId(e.target.value)} required>
                        {(overview?.projects ?? []).map(p => (
                          <option key={p.id} value={p.id}>{p.title}</option>
                        ))}
                      </select>
                      {enabledProviders.length > 0 ? (
                        <select value={spawnModelKey} onChange={e => setSpawnModelKey(e.target.value)}>
                          <option value="">{fr ? 'Modèle par défaut du projet' : 'Project default model'}</option>
                          {enabledProviders.map(prov => (
                            <optgroup key={prov.id} label={prov.label}>
                              {prov.models.map(m => (
                                <option key={`${prov.id}::${m.slug}`} value={`${prov.id}::${m.slug}`}>{m.name}</option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      ) : null}
                      <input
                        type="text"
                        value={spawnName}
                        placeholder={fr ? 'Nom du spécialiste (ex: Juge QA)' : 'Specialist name (e.g. QA Judge)'}
                        onChange={e => setSpawnName(e.target.value)}
                      />
                      <input
                        type="text"
                        list="wag-drawer-role-list"
                        value={spawnRole}
                        placeholder={fr ? 'Rôle (ex: Outside Judge)' : 'Role (e.g. Outside Judge)'}
                        onChange={e => setSpawnRole(e.target.value)}
                      />
                      <button type="submit" className="btn btn--primary btn--sm" disabled={spawning || !spawnProjectId}>
                        {spawning ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
                        <span>{fr ? 'Créer et ajouter au groupe' : 'Create & add to group'}</span>
                      </button>
                    </form>
                  ) : null}
                </div>
              </>
            ) : null}
          </>
        ) : null}

        {tab === 'group' ? (
          <>
            {!observer && !isClosed ? (
              <div className="wag-field">
                <label>{fr ? 'Mode d’orchestration' : 'Orchestration mode'}</label>
                <div className="wag-seg" role="radiogroup" style={{ alignSelf: 'flex-start' }}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={room.turnMode === 'round'}
                    className={`wag-seg__btn${room.turnMode === 'round' ? ' is-active' : ''}`}
                    onClick={() => void onRunAction(() => api.setRoomMode(room.id, 'round'))}
                  >
                    {fr ? 'Tour par tour' : 'Round'}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={room.turnMode === 'free'}
                    className={`wag-seg__btn${room.turnMode === 'free' ? ' is-active' : ''}`}
                    onClick={() => void onRunAction(() => api.setRoomMode(room.id, 'free'))}
                  >
                    @Mentions
                  </button>
                </div>
              </div>
            ) : null}

            <details style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                {fr ? 'Transparence : contexte envoyé aux agents' : 'Transparency: prompt sent to agents'}
              </summary>
              <p style={{ marginTop: 6, lineHeight: 1.5 }}>
                {fr
                  ? 'À chaque tour, chaque agent T3 reçoit uniquement les nouveaux messages du groupe (avec citations [replying to #N]), son rôle individuel, la liste des membres, la charte Altitude · Depth · Outside Judge · Range, et les décisions actées. Il peut lever la main avec [NEEDS_YOU: raison] pour te demander de trancher.'
                  : 'On each turn, each T3 agent receives only new group messages (with [replying to #N] quotes), its individual role lens, the member roster, the Altitude · Depth · Outside Judge · Range charter, and agreed decisions. It can raise its hand with [NEEDS_YOU: reason] to ask you to decide.'}
              </p>
            </details>

            {!observer && !isClosed ? (
              <div className="wag-field" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                <label htmlFor="wag-close-conclusions">{fr ? 'Clôturer le groupe' : 'Close group'}</label>
                <textarea
                  id="wag-close-conclusions"
                  rows={3}
                  value={conclusions}
                  placeholder={fr ? 'Conclusions finales (optionnel)…' : 'Final conclusions (optional)…'}
                  onChange={e => setConclusions(e.target.value)}
                />
                <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-3)' }}>
                  {fr ? 'La conclusion est transmise automatiquement aux fils T3 des membres actifs.' : 'The conclusion is automatically delivered to active members’ T3 threads.'}
                </p>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={closing}
                  onClick={() => void handleCloseRoom()}
                >
                  <Archive size={13} aria-hidden="true" />
                  <span>{closing ? (fr ? 'Clôture…' : 'Closing…') : (fr ? 'Clôturer le groupe' : 'Close group')}</span>
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </aside>
  );
}
