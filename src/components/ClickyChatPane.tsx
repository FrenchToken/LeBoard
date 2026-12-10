import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Layers,
  LoaderCircle,
  Mic,
  MicOff,
  MousePointerClick,
  PenTool,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  SquarePen,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { Link, navigate, useRoute } from '../router';
import { Markdown } from './Markdown';
import {
  clickySpotlightStore,
  useClickySpotlight,
  type ClickyChatActionChip,
} from '../lib/clickySpotlightStore';
import {
  getContextualClickyPrompts,
  resolveBoardRoute,
} from '../lib/clickyVoiceConfig';
import {
  choreographClickAndExplain,
  choreographNavigateTo,
  clearIframeHighlights,
  clearInlineDomRewrites,
  closeLivingPaper,
  extractVisibleMainDomContext,
  extractVisiblePageImages,
  getActiveArtifactMeta,
  getLeClickyGuide,
  getSelectedElementContext,
  highlightTextOnPage,
  openClickyWhiteNote,
  openClickyWhiteboard,
  openLivingPaper,
  scrollBoardPage,
  setClickyPenMode,
  setLivingPaperError,
  setLivingPaperLoading,
} from '../lib/leclickyBridge';
import { isObserver } from '../lib/uiTelemetry';
import type {
  ClickyVoiceModel,
  LeClickyDrawHint,
  LeClickyStreamAction,
  LivingPaperSpec,
} from '../../shared/leclicky';

function formatMessageTime(iso: string, locale: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  try {
    return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function formatCompactJson(value: unknown, maxChars = 420): string {
  try {
    const raw = JSON.stringify(value, null, 2);
    if (!raw) return '';
    return raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw;
  } catch {
    return '';
  }
}

function launchLivingPaperFromArgs(args: Record<string, unknown>, fallbackTitle: string): void {
  if (args.mode === 'close') {
    closeLivingPaper();
    return;
  }
  const title =
    typeof args.title === 'string' && args.title.trim()
      ? args.title.trim()
      : fallbackTitle || 'Living Paper';
  const kicker = typeof args.kicker === 'string' && args.kicker.trim() ? args.kicker.trim() : undefined;
  const directSpec = args.spec && typeof args.spec === 'object' ? (args.spec as LivingPaperSpec) : null;
  if (directSpec && (directSpec.title || directSpec.sketch || directSpec.table || directSpec.curve || directSpec.prCurve)) {
    openLivingPaper({ ...directSpec, title: directSpec.title || title, kicker: directSpec.kicker || kicker });
    return;
  }
  const rawSteps = Array.isArray(args.steps) ? args.steps : [];
  if (rawSteps.length >= 2) {
    const tones = ['blue', 'green', 'amber', 'coral'] as const;
    const nodes = rawSteps.slice(0, 5).map((s: unknown, i: number) => {
      const rec = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
      const rawTone = rec.tone;
      const tone =
        rawTone === 'blue' || rawTone === 'green' || rawTone === 'amber' || rawTone === 'coral'
          ? rawTone
          : tones[i % tones.length];
      return {
        id: `s${i + 1}`,
        label: String(rec.label ?? `Étape ${i + 1}`).trim().slice(0, 24),
        sub: typeof rec.sub === 'string' && rec.sub.trim() ? rec.sub.trim().slice(0, 34) : undefined,
        tone,
      };
    });
    const edges = nodes.slice(0, -1).map((n, i) => ({ from: n.id, to: nodes[i + 1]!.id }));
    const formulas = Array.isArray(args.formulas)
      ? args.formulas.filter((f: unknown): f is string => typeof f === 'string' && f.trim().length > 0).slice(0, 3)
      : undefined;
    openLivingPaper(
      {
        title,
        kicker: kicker || 'schéma live',
        sketch: { nodes, edges },
        formulas,
      },
      { provider: 'clicky', model: 'instant', timingMs: 0 },
    );
    return;
  }

  const goal = typeof args.goal === 'string' && args.goal.trim() ? args.goal.trim() : title;
  setLivingPaperLoading(title, kicker);
  const artifact = getActiveArtifactMeta();
  const selectedEl = getSelectedElementContext();
  void api
    .leclickyLivingPaper({
      goal,
      title,
      kicker,
      includePhotos: args.includePhotos === true,
      route: typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/',
      pageId: artifact?.pageId,
      pageTitle: artifact?.title || (typeof document !== 'undefined' ? document.title : undefined),
      pageContext: extractVisibleMainDomContext(3_600).content.slice(0, 3_600),
      pageImages: args.includePhotos === true ? extractVisiblePageImages(2) : [],
      element: selectedEl,
    })
    .then((res) => {
      openLivingPaper(res.spec, { provider: res.provider, model: res.model, timingMs: res.timingMs });
    })
    .catch((err) => {
      setLivingPaperError(err instanceof Error ? err.message : 'Échec de génération Living Paper.');
    });
}

function ToolTracePill({ chip, fr }: { chip: ClickyChatActionChip; fr: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const route = chip.route || chip.url;
  const hasDetails = Boolean(
    (chip.args && Object.keys(chip.args).length > 0) || chip.summary || chip.error || route,
  );
  const isRunning = chip.status === 'running' || chip.status === 'pending';
  const durationLabel = typeof chip.durationMs === 'number' ? `${Math.round(chip.durationMs)} ms` : null;
  const primaryText =
    route && !chip.label.includes(route)
      ? `${chip.tool} → ${route}`
      : chip.label || chip.tool;

  return (
    <div className={`clicky-trace clicky-trace--${chip.status}${expanded ? ' is-open' : ''}`}>
      <div className="clicky-trace__row">
        <button
          type="button"
          className="clicky-trace__pill"
          disabled={!hasDetails}
          aria-expanded={hasDetails ? expanded : undefined}
          title={chip.error || chip.summary || chip.tool}
          onClick={() => hasDetails && setExpanded((prev) => !prev)}
        >
          {isRunning ? (
            <LoaderCircle size={11} className="spin" aria-hidden="true" />
          ) : chip.status === 'error' ? (
            <CircleAlert size={11} aria-hidden="true" />
          ) : chip.status === 'client' ? (
            <MousePointerClick size={11} aria-hidden="true" />
          ) : (
            <Check size={11} aria-hidden="true" />
          )}
          <span className="clicky-trace__name">{primaryText}</span>
          {durationLabel && <span className="clicky-trace__ms">· {durationLabel}</span>}
          {hasDetails && (
            <span className="clicky-trace__chev" aria-hidden="true">
              {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </span>
          )}
        </button>
        {route && route.startsWith('/') && (
          <Link
            to={route}
            className="clicky-trace__jump"
            title={fr ? `Ouvrir ${route}` : `Open ${route}`}
            aria-label={fr ? `Ouvrir ${route}` : `Open ${route}`}
          >
            <ArrowUpRight size={11} aria-hidden="true" />
          </Link>
        )}
      </div>

      {expanded && hasDetails && (
        <div className="clicky-trace__detail">
          {chip.summary && <p className="clicky-trace__summary">{chip.summary}</p>}
          {chip.error && <p className="clicky-trace__err">{chip.error}</p>}
          {chip.args && Object.keys(chip.args).length > 0 && (
            <pre className="clicky-trace__args">{formatCompactJson(chip.args)}</pre>
          )}
          {route && route.startsWith('/') && (
            <Link to={route} className="clicky-trace__route-link">
              <ArrowUpRight size={11} aria-hidden="true" />
              <span>{route}</span>
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Unified streaming text + voice chat with Hey Clicky inside the side panel.
 * - Persists messages & Voice model choice (`gpt-realtime-2.1` vs `gpt-realtime-2.1-mini`) in `localStorage`.
 * - Streams live `tool_start` / `tool_result` collapsible trace pills, Markdown replies, and client UI choreography
 *   (`open_route_or_page`, `click_ui`, `highlight_text`, `living_paper`).
 * - Strictly read-only / hidden controls in observer mode.
 */
export function ClickyChatPane({
  currentPageLabel,
  focusSeq,
}: {
  currentPageLabel: string | null;
  focusSeq: number;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const routeObj = useRoute();
  const spot = useClickySpotlight();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastPrompt, setLastPrompt] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isLive = spot.voiceState !== 'disconnected' && spot.voiceState !== 'error';
  const routeNow = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';
  // `routeObj` dependency keeps contextual prompts in sync whenever SPA route changes.
  void routeObj;
  const starters = getContextualClickyPrompts(routeNow, fr);

  useEffect(() => {
    if (!observer) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [focusSeq, observer]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const lastMsg = spot.messages.at(-1);
  const lastMsgTextLen = lastMsg?.text.length ?? 0;
  const lastMsgActionsLen = lastMsg?.actions?.length ?? 0;
  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [spot.messages.length, lastMsgTextLen, lastMsgActionsLen, busy]);

  if (observer) {
    return (
      <div className="clicky-chat clicky-chat--observer" data-clicky-chat="observer">
        <div className="clicky-chat__empty">
          <p className="clicky-chat__empty-title">
            <Sparkles size={15} aria-hidden="true" />
            <span>Hey Clicky</span>
          </p>
          <p className="clicky-chat__empty-copy">
            {fr
              ? 'Mode observateur actif : le chat, la voix et les actions Clicky sont désactivés en lecture seule.'
              : 'Observer mode is active: Clicky chat, voice, and UI actions are disabled in read-only mode.'}
          </p>
        </div>
      </div>
    );
  }

  const voiceLabel =
    spot.voiceState === 'connecting'
      ? (fr ? 'Connexion…' : 'Connecting…')
      : spot.voiceState === 'listening'
        ? (fr ? 'À l’écoute…' : 'Listening…')
        : spot.voiceState === 'thinking'
          ? (fr ? 'Réfléchit…' : 'Thinking…')
          : spot.voiceState === 'speaking'
            ? (fr ? 'Parle…' : 'Speaking…')
            : spot.voiceState === 'error'
              ? (fr ? 'Micro indisponible' : 'Mic unavailable')
              : (fr ? 'Parler' : 'Voice');

  function executeClientAction(action: LeClickyStreamAction) {
    const tool = action.tool;
    const args = action.args ?? {};
    if (tool === 'click_ui' || tool === 'click_and_explain' || tool === 'click_element' || tool === 'interact_with_page') {
      const target = String(args.target ?? args.label ?? '').trim();
      const reason =
        typeof args.explain === 'string'
          ? args.explain
          : typeof args.reason === 'string'
            ? args.reason
            : undefined;
      const stepLabel = typeof args.stepLabel === 'string' ? args.stepLabel : undefined;
      const scope = args.scope === 'nav' || args.scope === 'content' ? args.scope : 'any';
      if (target) {
        void choreographClickAndExplain(target, { reason, scope, stepLabel });
      }
      return;
    }
    if (tool === 'open_route_or_page' || tool === 'open_page' || tool === 'navigate') {
      const explicitUrl = action.route || action.url;
      const rawTarget = String(args.target ?? args.query ?? args.tab ?? args.path ?? '').trim();
      const dest = explicitUrl || (rawTarget ? resolveBoardRoute(rawTarget) : null);
      if (dest) {
        const title =
          typeof action.result?.title === 'string'
            ? action.result.title
            : rawTarget || action.label;
        const reason =
          typeof args.explain === 'string'
            ? args.explain
            : typeof args.reason === 'string'
              ? args.reason
              : undefined;
        void choreographNavigateTo(dest, navigate, { title, reason });
      }
      return;
    }
    if (tool === 'highlight_text' || tool === 'highlight_text_on_page') {
      if (args.clear === true) {
        clearIframeHighlights();
        clearInlineDomRewrites();
        return;
      }
      const draw = args as unknown as LeClickyDrawHint;
      const quotes = Array.isArray(args.quotes)
        ? args.quotes.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
        : [String(draw.targetText ?? args.quote ?? '').trim()].filter(Boolean);
      quotes.slice(0, 3).forEach((quote, idx) => {
        void highlightTextOnPage(quote, {
          label: idx === 0 ? (typeof args.label === 'string' ? args.label : draw.label) : undefined,
          style: draw.style,
          color: draw.color,
          keepPrevious: idx > 0 || draw.keepPrevious === true,
        });
      });
      return;
    }
    if (tool === 'clear_marks') {
      clearIframeHighlights();
      clearInlineDomRewrites();
      return;
    }
    if (tool === 'living_paper') {
      launchLivingPaperFromArgs(args, currentPageLabel || action.label);
      return;
    }
    if (tool === 'scroll_page') {
      const target = String(args.target ?? '').trim();
      if (target) scrollBoardPage(target);
    }
  }

  function stopStreaming() {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
  }

  function startNewChat() {
    stopStreaming();
    setError(null);
    setLastPrompt(null);
    clickySpotlightStore.clearMessages();
    inputRef.current?.focus({ preventScroll: true });
  }

  async function copyMessage(id: string, text: string) {
    if (!text.trim() || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  function setVoiceModel(model: ClickyVoiceModel) {
    clickySpotlightStore.setVoiceModel(model);
  }

  function triggerQuickLivingPaper() {
    const meta = getActiveArtifactMeta();
    const title = meta?.title || currentPageLabel || (typeof document !== 'undefined' ? document.title : 'Living Paper');
    launchLivingPaperFromArgs(
      {
        mode: 'diagram',
        title,
        goal: fr
          ? `Explique visuellement les idées clés de « ${title} » avec un schéma interactif et 3 points essentiels.`
          : `Visually explain the key ideas of "${title}" with an interactive diagram and 3 key takeaways.`,
      },
      title,
    );
  }

  async function sendText(raw: string) {
    const clean = raw.trim();
    if (!clean || busy || observer) return;
    setError(null);
    setLastPrompt(clean);
    setDraft('');
    clickySpotlightStore.pushMessage({ role: 'user', text: clean, via: 'text' });

    const guide = getLeClickyGuide();
    if (guide?.guide.isConnected()) {
      setBusy(true);
      try {
        const ok = await guide.guide.sendText(clean);
        if (!ok) {
          setError(fr ? 'Impossible d’envoyer à la session vocale Clicky.' : 'Could not send to the live Clicky voice session.');
        }
      } finally {
        setBusy(false);
      }
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);

    // 0 ms optimistic assistant placeholder so the user gets immediate visual feedback
    const assistantMsg = clickySpotlightStore.pushMessage({
      role: 'assistant',
      text: '',
      via: 'text',
      streaming: true,
      statusLabel: fr ? 'Lecture du contexte…' : 'Reading context…',
      retryPrompt: clean,
      actions: [],
    });
    const handledClientActions = new Set<string>();

    const upsertAction = (chip: ClickyChatActionChip) => {
      clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => {
        const prev = msg.actions ?? [];
        const idx = prev.findIndex((a) => a.id === chip.id);
        const nextActions =
          idx === -1 ? [...prev, chip] : prev.map((a, i) => (i === idx ? { ...a, ...chip } : a));
        return { ...msg, actions: nextActions };
      });
    };

    try {
      const meta = getActiveArtifactMeta();
      const articleEl = typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('.ndoc__article[data-artifact-id]')
        : null;
      const store = meta?.pageId ? ('page' as const) : articleEl?.dataset.artifactId ? ('artifact' as const) : undefined;
      const pageId = meta?.pageId ?? articleEl?.dataset.artifactId ?? undefined;
      const expectedRevision = store === 'artifact' ? (articleEl?.dataset.artifactRevision || undefined) : undefined;
      const selectedEl = getSelectedElementContext();
      // Last 10 turns (excluding the current optimistic placeholder) so follow-ups stay grounded
      const history = clickySpotlightStore
        .getSnapshot()
        .messages.filter((m) => m.id !== assistantMsg.id && m.text.trim().length > 0)
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text }));

      const currentRoute = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';

      const finalRes = await api.leclickyAskStream(
        {
          question: clean,
          route: currentRoute,
          pageId,
          store,
          expectedRevision,
          pageTitle: meta?.title || currentPageLabel || (typeof document !== 'undefined' ? document.title : undefined),
          element: selectedEl,
          history,
          persistReply: false,
          allowActions: true,
          fastContext: true,
        },
        (ev) => {
          if (ev.type === 'status') {
            clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
              ...msg,
              statusLabel: ev.label,
            }));
            return;
          }
          if (ev.type === 'tool_start') {
            upsertAction({
              id: ev.callId,
              tool: ev.tool,
              label: ev.label || ev.tool,
              status: 'running',
              kind: ev.kind,
              args: ev.args,
            });
            return;
          }
          if (ev.type === 'tool_result') {
            const route = ev.route || ev.url;
            const prevChip = clickySpotlightStore
              .getSnapshot()
              .messages.find((m) => m.id === assistantMsg.id)
              ?.actions?.find((a) => a.id === ev.callId);
            upsertAction({
              id: ev.callId,
              tool: ev.tool,
              label: route ? `${ev.tool} → ${route}` : (prevChip?.label || ev.tool),
              status: ev.ok ? (prevChip?.kind === 'client' ? 'client' : 'done') : 'error',
              kind: prevChip?.kind,
              args: prevChip?.args,
              summary: ev.summary,
              route,
              url: route,
              durationMs: ev.durationMs,
              error: ev.error,
            });
            return;
          }
          if (ev.type === 'action') {
            const act = ev.action;
            const route = act.route || act.url;
            upsertAction({
              id: act.id,
              tool: act.tool,
              label: route && !act.label.includes(route) ? `${act.tool} → ${route}` : act.label,
              status: act.status,
              kind: act.kind,
              args: act.args,
              summary: act.summary,
              route,
              url: route,
              durationMs: act.durationMs,
              error: act.error,
            });
            if (act.status === 'client' && !handledClientActions.has(act.id)) {
              handledClientActions.add(act.id);
              executeClientAction(act);
            }
            return;
          }
          if (ev.type === 'delta') {
            clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
              ...msg,
              text: msg.text + ev.text,
              statusLabel: undefined,
            }));
            return;
          }
          if (ev.type === 'error') {
            const errMsg = ev.error || ev.message || (fr ? 'Erreur pendant la réponse de Clicky.' : 'Clicky stream error.');
            setError(errMsg);
            clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
              ...msg,
              streaming: false,
              failed: true,
              statusLabel: undefined,
              text: msg.text || (fr ? 'Réponse interrompue.' : 'Response interrupted.'),
            }));
            return;
          }
          if (ev.type === 'done') {
            const res = ev.response;
            const actionNotes: string[] = [];
            if (res.whiteboard) {
              openClickyWhiteboard(res.whiteboard);
              actionNotes.push(fr ? 'Tableau blanc ouvert' : 'Whiteboard opened');
            }
            const sources = (res.sources ?? [])
              .filter((s) => s && (s.url || s.title))
              .map((s) => ({ label: s.title || s.url || 'Source', href: s.url || '' }))
              .filter((s) => s.href);

            clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
              ...msg,
              streaming: false,
              failed: false,
              statusLabel: undefined,
              text: res.answer?.trim() || ev.text?.trim() || msg.text.trim() || (fr ? 'Fait.' : 'Done.'),
              provider: ev.provider || res.provider,
              model: ev.model || res.model,
              ttftMs: ev.ttftMs ?? undefined,
              totalMs: ev.totalMs ?? (res.timingMs || undefined),
              sources: sources.length > 0 ? sources : undefined,
              actionNote: actionNotes.length > 0 ? actionNotes.join(' · ') : msg.actionNote,
            }));
          }
        },
        controller.signal,
      );

      if (!finalRes) {
        clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
          ...msg,
          streaming: false,
          statusLabel: undefined,
          text: msg.text.trim() || (fr ? 'Fait.' : 'Done.'),
        }));
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
          ...msg,
          streaming: false,
          statusLabel: undefined,
          text: msg.text.trim() || (fr ? 'Interrompu.' : 'Stopped.'),
        }));
      } else {
        setError(fr ? 'Hey Clicky n’a pas pu répondre. Réessaie ou active la voix.' : 'Hey Clicky could not reply. Try again or start voice.');
        clickySpotlightStore.updateMessage(assistantMsg.id, (msg) => ({
          ...msg,
          streaming: false,
          failed: true,
          statusLabel: undefined,
          text: msg.text.trim() || (fr ? 'Impossible de répondre.' : 'Could not reply.'),
        }));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!event.nativeEvent.isComposing && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendText(draft);
    }
  }

  return (
    <div className="clicky-chat" data-clicky-chat="">
      <div className="clicky-chat__bar">
        <button
          type="button"
          className={`btn btn--sm ${isLive ? 'btn--primary' : 'btn--ghost'} clicky-chat__voice`}
          onClick={() => getLeClickyGuide()?.toggleVoice()}
          data-clicky-chat-voice=""
        >
          {spot.voiceState === 'error' ? <MicOff size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
          <span>{voiceLabel}</span>
        </button>

        <div
          className="clicky-chat__model-toggle"
          role="group"
          aria-label={fr ? 'Modèle vocal Clicky' : 'Clicky voice model'}
          title={
            isLive
              ? (fr ? 'S’appliquera à la prochaine session vocale' : 'Applies to the next voice session')
              : (fr ? 'Choisir Realtime 2.1 (vision+voix) ou 2.1 Mini (rapide/éco)' : 'Switch between Realtime 2.1 (vision+voice) and 2.1 Mini (fast/eco)')
          }
          data-clicky-voice-model-toggle=""
        >
          <button
            type="button"
            className={`clicky-chat__model-opt${spot.voiceModel === 'gpt-realtime-2.1' ? ' is-active' : ''}`}
            aria-pressed={spot.voiceModel === 'gpt-realtime-2.1'}
            onClick={() => setVoiceModel('gpt-realtime-2.1')}
          >
            2.1
          </button>
          <button
            type="button"
            className={`clicky-chat__model-opt${spot.voiceModel === 'gpt-realtime-2.1-mini' ? ' is-active' : ''}`}
            aria-pressed={spot.voiceModel === 'gpt-realtime-2.1-mini'}
            onClick={() => setVoiceModel('gpt-realtime-2.1-mini')}
          >
            Mini
          </button>
        </div>

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          title={fr ? 'Entourer un élément sur la page (⌥C)' : 'Circle an element on the page (⌥C)'}
          onClick={() => setClickyPenMode(true)}
        >
          <PenTool size={13} aria-hidden="true" />
          <span>{fr ? 'Entourer' : 'Circle'}</span>
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          title={fr ? 'Expliquer visuellement dans Living Paper' : 'Visual explain in Living Paper'}
          onClick={triggerQuickLivingPaper}
          data-clicky-living-paper-btn=""
        >
          <Layers size={13} aria-hidden="true" />
          <span>{fr ? 'Schéma' : 'Visual'}</span>
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--sm"
          title={fr ? 'Ouvrir la feuille blanche Clicky' : 'Open Clicky sketch board'}
          onClick={() => {
            const meta = getActiveArtifactMeta();
            openClickyWhiteNote({
              title: meta?.title ? `Note · ${meta.title}` : 'Hey Clicky',
              subtitle: fr ? 'Dessine ou écris avec Hey Clicky' : 'Draw or write with Hey Clicky',
              items: [],
            });
          }}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>{fr ? 'Tableau' : 'Board'}</span>
        </button>

        {spot.messages.length > 0 && (
          <button
            type="button"
            className="btn btn--ghost btn--sm clicky-chat__new"
            aria-label={fr ? 'Nouvelle conversation Clicky' : 'New Clicky chat'}
            title={fr ? 'Nouveau chat' : 'New chat'}
            onClick={startNewChat}
            data-clicky-new-chat=""
          >
            <SquarePen size={13} aria-hidden="true" />
            <span>{fr ? 'Nouveau' : 'New chat'}</span>
          </button>
        )}
      </div>

      <div ref={feedRef} className="clicky-chat__feed" role="log" aria-live="polite">
        {spot.messages.length === 0 ? (
          <div className="clicky-chat__empty">
            <p className="clicky-chat__empty-title">
              <Sparkles size={15} aria-hidden="true" />
              <span>Hey Clicky</span>
            </p>
            <p className="clicky-chat__empty-copy">
              {fr
                ? 'Écris ou parle ici : Clicky lit tes tâches, pages et agents en direct, pilote l’interface et dessine des schémas Living Paper.'
                : 'Type or talk here: Clicky reads your live tasks, pages, and agents, drives the UI, and draws Living Paper visuals.'}
            </p>
            {currentPageLabel && (
              <p className="clicky-chat__context">{fr ? `Page : ${currentPageLabel}` : `Page: ${currentPageLabel}`}</p>
            )}
            <div className="clicky-chat__starters" data-clicky-starters="">
              {starters.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="btn btn--ghost btn--sm clicky-chat__starter"
                  disabled={busy}
                  onClick={() => void sendText(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          spot.messages.map((msg) => {
            const timeLabel = formatMessageTime(msg.at, locale);
            return (
              <div key={msg.id} className={`clicky-chat__msg clicky-chat__msg--${msg.role}`}>
                <div className="clicky-chat__meta">
                  <span className="clicky-chat__who">{msg.role === 'user' ? (fr ? 'Vous' : 'You') : 'Hey Clicky'}</span>
                  {msg.via === 'voice' && <span className="clicky-chat__tag">{fr ? 'voix' : 'voice'}</span>}
                  {msg.streaming && <span className="clicky-chat__tag clicky-chat__tag--live">live</span>}
                  {timeLabel && (
                    <time className="clicky-chat__time" dateTime={msg.at} title={msg.at}>
                      {timeLabel}
                    </time>
                  )}
                  {msg.role === 'assistant' && !msg.streaming && msg.text.trim() && (
                    <button
                      type="button"
                      className="clicky-chat__meta-btn"
                      aria-label={fr ? 'Copier la réponse' : 'Copy response'}
                      title={copiedId === msg.id ? (fr ? 'Copié' : 'Copied') : (fr ? 'Copier' : 'Copy')}
                      onClick={() => void copyMessage(msg.id, msg.text)}
                    >
                      {copiedId === msg.id ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                    </button>
                  )}
                  {msg.role === 'assistant' && msg.failed && msg.retryPrompt && !busy && (
                    <button
                      type="button"
                      className="clicky-chat__meta-btn clicky-chat__meta-btn--retry"
                      aria-label={fr ? 'Réessayer' : 'Retry'}
                      title={fr ? 'Réessayer' : 'Retry'}
                      onClick={() => void sendText(msg.retryPrompt!)}
                    >
                      <RotateCcw size={11} aria-hidden="true" />
                      <span>{fr ? 'Réessayer' : 'Retry'}</span>
                    </button>
                  )}
                </div>

                {msg.actions && msg.actions.length > 0 && (
                  <div className="clicky-chat__traces" aria-label={fr ? 'Outils Clicky' : 'Clicky tool trace'}>
                    {msg.actions.map((act) => (
                      <ToolTracePill key={act.id} chip={act} fr={fr} />
                    ))}
                  </div>
                )}

                {(msg.text || msg.statusLabel) && (
                  <div className={`clicky-chat__bubble${msg.streaming ? ' is-streaming' : ''}${msg.failed ? ' is-failed' : ''}`}>
                    {msg.text ? (
                      msg.role === 'assistant' ? (
                        <Markdown text={msg.text} className="md--chat" stream={Boolean(msg.streaming)} />
                      ) : (
                        <p>{msg.text}</p>
                      )
                    ) : msg.statusLabel ? (
                      <p className="clicky-chat__thinking" role="status">
                        <LoaderCircle size={13} className="spin" aria-hidden="true" />
                        <span>{msg.statusLabel}</span>
                      </p>
                    ) : null}
                  </div>
                )}

                {msg.actionNote && <p className="clicky-chat__action">{msg.actionNote}</p>}
                {msg.sources && msg.sources.length > 0 && (
                  <ul className="clicky-chat__sources">
                    {msg.sources.map((src, idx) => (
                      <li key={`${src.href}-${idx}`}>
                        {src.href.startsWith('/') ? (
                          <Link to={src.href}>{src.label}</Link>
                        ) : (
                          <a href={src.href} target="_blank" rel="noreferrer">{src.label}</a>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })
        )}
      </div>

      {error && (
        <div className="clicky-chat__error-bar" role="alert">
          <span className="clicky-chat__error-text">{error}</span>
          {lastPrompt && !busy && (
            <button
              type="button"
              className="btn btn--ghost btn--sm clicky-chat__retry"
              onClick={() => void sendText(lastPrompt)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{fr ? 'Réessayer' : 'Retry'}</span>
            </button>
          )}
        </div>
      )}

      <form
        className="clicky-chat__composer"
        onSubmit={(e) => {
          e.preventDefault();
          void sendText(draft);
        }}
      >
        <textarea
          ref={inputRef}
          rows={2}
          maxLength={4000}
          value={draft}
          disabled={busy}
          placeholder={fr ? 'Écrire à Hey Clicky… (Entrée pour envoyer)' : 'Message Hey Clicky… (Enter to send)'}
          aria-label={fr ? 'Message à Hey Clicky' : 'Message Hey Clicky'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <button
            type="button"
            className="btn btn--ghost btn--sm clicky-chat__send"
            onClick={stopStreaming}
            aria-label={fr ? 'Arrêter Hey Clicky' : 'Stop Hey Clicky'}
            title={fr ? 'Arrêter' : 'Stop'}
          >
            <Square size={13} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            className="btn btn--primary btn--sm clicky-chat__send"
            disabled={!draft.trim()}
            aria-label={fr ? 'Envoyer à Hey Clicky' : 'Send to Hey Clicky'}
          >
            <Send size={14} aria-hidden="true" />
          </button>
        )}
      </form>
    </div>
  );
}
