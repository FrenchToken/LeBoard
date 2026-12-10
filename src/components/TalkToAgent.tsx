// Talk-to-Agent-Anywhere: 1-click context-pill button for tickets, artifacts, library items
// AND a lightweight global floating selection popover for any text highlight across La Régie.

import { useCallback, useEffect, useState } from 'react';
import { MessageSquarePlus, Quote, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import {
  askClickyWithSelection,
  quoteSelectionToChat,
  talkToAgentWithContext,
  type TicketDispatchInput,
} from '../lib/t3SideChannelActions';
import type { T3ComposerAttachment } from '../lib/t3SideChannel';
import { useWorkspaceOptional } from '../state/workspace';

const observerSafe = () => {
  try {
    return isObserver();
  } catch {
    return false;
  }
};

export function TalkToAgentButton({
  attachment,
  label,
  title,
  className = 'btn btn--ghost btn--sm',
  compact = false,
  openNewThread = false,
}: {
  attachment: T3ComposerAttachment | (() => T3ComposerAttachment);
  label?: string;
  title?: string;
  className?: string;
  compact?: boolean;
  openNewThread?: boolean;
}) {
  const { t } = useI18n();
  if (observerSafe()) return null;
  const c = t.t3chat;
  const text = label ?? c.talkToAgent;
  const tip = title ?? c.talkToAgentTitle;
  return (
    <button
      type="button"
      className={className}
      title={tip}
      aria-label={compact ? tip : undefined}
      data-t3-talk-anywhere
      onClick={event => {
        event.stopPropagation();
        const resolved = typeof attachment === 'function' ? attachment() : attachment;
        talkToAgentWithContext(resolved, { openNewThread });
      }}
    >
      <MessageSquarePlus size={14} aria-hidden="true" />
      {compact ? null : <span>{text}</span>}
    </button>
  );
}

interface FloatingSelection {
  text: string;
  top: number;
  left: number;
  workItemId: string | null;
  workItemTitle: string | null;
}

const SKIP_SELECTION_SELECTOR =
  '[data-t3-timeline], [data-t3-composer], [data-t3-selection-bar], [data-t3-global-selection-bar], input, textarea, select, [contenteditable="true"], dialog';

/**
 * Mounted once at the app shell: highlighting text on any La Régie page (ticket, Library
 * article, note, doc, briefing, course, workflow) offers crisp 1-click "Quote / Citer" (drops
 * the passage into the right chat composer with focus) and "Ask Clicky".
 */
export function GlobalTalkToAgentSelection() {
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const workspace = useWorkspaceOptional();
  const [bar, setBar] = useState<FloatingSelection | null>(null);
  const observer = observerSafe();

  const readSelection = useCallback(() => {
    if (observer || typeof window === 'undefined') {
      setBar(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setBar(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2) {
      setBar(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const nodeEl = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
    if (!nodeEl || nodeEl.closest(SKIP_SELECTION_SELECTOR)) {
      setBar(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setBar(null);
      return;
    }
    const workItemEl = nodeEl.closest<HTMLElement>('[data-work-item]');
    const workItemId = workItemEl?.getAttribute('data-work-item') ?? null;
    const workItemTitle =
      workItemEl?.querySelector<HTMLElement>('h1, h2, .doc-title')?.textContent?.trim() ?? null;
    const top = Math.max(12, rect.top - 44);
    const midX = rect.left + rect.width / 2;
    const left = Math.min(Math.max(midX, 130), Math.max(130, window.innerWidth - 130));
    setBar({ text, top, left, workItemId, workItemTitle });
  }, [observer]);

  useEffect(() => {
    if (observer) return;
    let frame = 0;
    const scheduleRead = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        readSelection();
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setBar(null);
    };
    const onScroll = () => setBar(null);
    document.addEventListener('mouseup', scheduleRead);
    document.addEventListener('keyup', scheduleRead);
    document.addEventListener('selectionchange', scheduleRead);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      document.removeEventListener('mouseup', scheduleRead);
      document.removeEventListener('keyup', scheduleRead);
      document.removeEventListener('selectionchange', scheduleRead);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [observer, readSelection]);

  if (observer || !bar) return null;
  const c = t.t3chat;

  const resolveTicketContext = (): TicketDispatchInput | null => {
    if (!bar.workItemId) return null;
    const matched = (workspace?.snapshot?.tickets ?? []).find(
      item => item.id === bar.workItemId || item.aliases?.includes(bar.workItemId!),
    );
    if (matched) {
      return {
        ticketId: matched.id,
        number: matched.number ?? null,
        title: matched.title,
        status: matched.status ?? null,
        summary: matched.body,
        body: matched.body,
        url: matched.url ?? null,
        path: `${window.location.pathname}${window.location.search}`,
        repository: matched.repository ?? null,
      };
    }
    return {
      ticketId: bar.workItemId,
      title: bar.workItemTitle || bar.workItemId,
      path: `${window.location.pathname}${window.location.search}`,
    };
  };

  const handleQuote = () => {
    const snippet = bar.text;
    const ticket = resolveTicketContext();
    setBar(null);
    window.getSelection()?.removeAllRanges();
    quoteSelectionToChat({
      text: snippet,
      pathname: window.location.pathname,
      search: window.location.search,
      documentTitle: document.title,
      ticket,
    });
  };

  const handleAskClicky = () => {
    const snippet = bar.text;
    setBar(null);
    window.getSelection()?.removeAllRanges();
    askClickyWithSelection({
      text: snippet,
      documentTitle: document.title,
    });
  };

  const quoteLabel = fr ? 'Citer' : 'Quote';
  const clickyLabel = fr ? 'Demander à Clicky' : 'Ask Clicky';

  return (
    <div
      className="t3tl__sel-bar t3tl__sel-bar--global"
      role="toolbar"
      aria-label={c.talkToAgent}
      data-t3-global-selection-bar
      style={{ top: `${bar.top}px`, left: `${bar.left}px` }}
    >
      <button
        type="button"
        className="t3tl__sel-btn t3tl__sel-btn--primary"
        data-t3-global-quote
        data-t3-global-ask
        title={fr ? 'Citer ce passage dans le chat agent' : 'Quote this passage in Agent Chat'}
        onMouseDown={event => event.preventDefault()}
        onClick={handleQuote}
      >
        <Quote size={13} aria-hidden="true" />
        <span>{quoteLabel}</span>
      </button>
      <span className="t3tl__sel-sep" aria-hidden="true" />
      <button
        type="button"
        className="t3tl__sel-btn"
        data-t3-global-clicky
        title={fr ? 'Envoyer ce passage à Hey Clicky' : 'Ask Hey Clicky about this passage'}
        onMouseDown={event => event.preventDefault()}
        onClick={handleAskClicky}
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>{clickyLabel}</span>
      </button>
    </div>
  );
}
