// #530, slice 2b: the thread timeline. Messages, live thinking/reasoning, auto-expanded running
// work groups & tool outputs, « Worked for » folds, approval requests and notices.

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FileDiff,
  FileText,
  GitBranch,
  Info,
  ListChecks,
  PanelRight,
  Play,
  Quote,
  Search,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import type { Provider } from '../../shared/contracts';
import { useI18n } from '../i18n';
import { Markdown } from './Markdown';
import { navigate } from '../router';
import { parseBoardInternalPath } from '../lib/t3SideChannel';
import { openT3InSideChannel } from '../lib/t3SideChannelActions';
import { ProviderGlyph } from './Glyphs';
import { ThreadNote, ToolBadge, type ToolState } from './chat/Thread';
import {
  T3_GROUP_VISIBLE_TOOLS,
  dismissSubagentUpdate,
  restoreAllSubagentUpdates,
  setHideSubagentUpdates,
  shortDuration,
  singleGroupFolds,
  t3FoldTitle,
  t3GroupSummary,
  t3GroupTitle,
  t3ToolTitle,
  useT3SubagentPrefs,
  visibleT3Rows,
} from '../lib/t3Timeline';
import { parseT3UserMessage, shouldCollapsePrompt } from '../lib/t3MessageFormat';
import { formatShortModel } from '../lib/t3ThreadTree';
import {
  formatT3Tokens,
  type T3ApprovalRow,
  type T3ChatStatus,
  type T3MessageRow,
  type T3NoticeRow,
  type T3PlanRow,
  type T3ReasoningRow,
  type T3SubagentRow,
  type T3Timeline as T3TimelineModel,
  type T3TokenUsage,
  type T3ToolAction,
  type T3ToolRow,
  type T3TurnFold,
  type T3WorkGroup,
} from '../../shared/t3-chat';

const badgeState = (status: T3ChatStatus): ToolState =>
  status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'ok';

const ACTION_ICON: Record<T3ToolAction, typeof SquareTerminal> = {
  command: SquareTerminal,
  edit: FileText,
  read: FileText,
  search: Search,
  other: Wrench,
};

function toGlyph(raw: string | null | undefined): Provider {
  const value = (raw ?? '').toLowerCase();
  if (value.includes('claude')) return 'claude';
  if (value.includes('codex') || value.includes('openai')) return 'codex';
  if (value.includes('gemini') || value.includes('antigravity')) return 'gemini';
  return 'other';
}

function useToggleSet() {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return [open, toggle] as const;
}

/** Explicit user open/close overrides so live items can auto-open while running without fighting clicks. */
function useOverrideMap() {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const toggle = useCallback((id: string, currentOpen: boolean) => {
    setOverrides(previous => {
      const next = new Map(previous);
      next.set(id, !currentOpen);
      return next;
    });
  }, []);
  return [overrides, toggle] as const;
}

interface OpenState {
  folds: ReadonlySet<string>;
  toolOverrides: ReadonlyMap<string, boolean>;
  allTools: ReadonlySet<string>;
  toggleTool: (id: string, currentOpen: boolean) => void;
  showAll: (groupId: string) => void;
}

function useLiveElapsedMs(startedAt: string | null | undefined, active: boolean): number | null {
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  const valid = active && Number.isFinite(startMs);
  const [now, setNow] = useState(() => (valid ? Date.now() : 0));
  useEffect(() => {
    if (!valid) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [valid, startMs]);
  if (!valid) return null;
  return Math.max(0, now - startMs);
}

function tokenUsageTooltip(usage: T3TokenUsage): string {
  const parts: string[] = [];
  if (usage.inputTokens !== undefined) parts.push(`in ${formatT3Tokens(usage.inputTokens)}`);
  if (usage.outputTokens !== undefined) parts.push(`out ${formatT3Tokens(usage.outputTokens)}`);
  if (usage.cachedInputTokens !== undefined && usage.cachedInputTokens > 0) {
    parts.push(`cached ${formatT3Tokens(usage.cachedInputTokens)}`);
  }
  if (usage.reasoningTokens !== undefined && usage.reasoningTokens > 0) {
    parts.push(`reasoning ${formatT3Tokens(usage.reasoningTokens)}`);
  }
  if (usage.costUsd !== undefined && usage.costUsd > 0) {
    parts.push(`$${usage.costUsd < 0.01 ? usage.costUsd.toFixed(4) : usage.costUsd.toFixed(2)}`);
  }
  return parts.join(' · ');
}

export interface T3TimelineProps {
  timeline: T3TimelineModel;
  provider?: string | null;
  model?: string | null;
  canOperate?: boolean;
  onRespondApproval?: (requestId: string, decision: 'accept' | 'decline', feedback?: string) => Promise<void>;
  busyApprovals?: ReadonlySet<string>;
  resolvedApprovals?: ReadonlySet<string>;
  /** Jump directly to a child/sub-agent T3 thread (Studio selects in stage; Side Channel switches pane). */
  onSelectThread?: (threadId: string) => void;
  /** 1-click Approve / Implement an inline proposed plan card. */
  onApprovePlan?: (plan: T3PlanRow) => Promise<void> | void;
  /** 1-click Request changes on an inline proposed plan card. */
  onRevisePlan?: (plan: T3PlanRow) => void;
  /** Insert highlighted text as a blockquote into this thread's composer. */
  onQuoteSelection?: (text: string) => void;
  /** Send highlighted text into the right side-channel agent's composer. */
  onAskSideChannel?: (text: string) => void;
  /** Override click handling for internal La Régie links inside messages. */
  onOpenBoardLink?: (boardPath: string) => void;
}

interface SelectionPopover {
  text: string;
  top: number;
  left: number;
}

function isDelegatedUserRow(row: T3TimelineModel['rows'][number]): boolean {
  if (row.kind !== 'message' || row.role !== 'user') return false;
  return parseT3UserMessage(row.text).kind === 'delegated-task';
}

function reasoningPreviewLine(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > 140 ? `${collapsed.slice(0, 140)}…` : collapsed;
}

export const T3Timeline = memo(function T3Timeline({
  timeline,
  provider = null,
  model = null,
  canOperate = false,
  onRespondApproval,
  busyApprovals,
  resolvedApprovals,
  onSelectThread,
  onApprovePlan,
  onRevisePlan,
  onQuoteSelection,
  onAskSideChannel,
  onOpenBoardLink,
}: T3TimelineProps) {
  const { t } = useI18n();
  const c = t.t3chat;
  const listRef = useRef<HTMLOListElement>(null);
  const [selectionBar, setSelectionBar] = useState<SelectionPopover | null>(null);
  const [openFolds, toggleFold] = useToggleSet();
  const [groupOverrides, toggleGroup] = useOverrideMap();
  const [toolOverrides, toggleTool] = useOverrideMap();
  const [reasoningOverrides, toggleReasoning] = useOverrideMap();
  const [allTools, setAllTools] = useState<ReadonlySet<string>>(() => new Set());
  const subagentPrefs = useT3SubagentPrefs();

  const state: OpenState = {
    folds: openFolds,
    toolOverrides,
    allTools,
    toggleTool,
    showAll: id => setAllTools(previous => new Set(previous).add(id)),
  };

  const canQuote = Boolean(onQuoteSelection || onAskSideChannel);

  const readSelection = useCallback(() => {
    if (!canQuote) return;
    const container = listRef.current;
    const sel = window.getSelection();
    if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionBar(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2) {
      setSelectionBar(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const nodeEl = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
    if (!nodeEl || !container.contains(nodeEl)) {
      setSelectionBar(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionBar(null);
      return;
    }
    const top = Math.max(12, rect.top - 44);
    const midX = rect.left + rect.width / 2;
    const left = Math.min(Math.max(midX, 120), Math.max(120, window.innerWidth - 120));
    setSelectionBar({ text, top, left });
  }, [canQuote]);

  useEffect(() => {
    if (!canQuote) return;
    let frame = 0;
    const onSelectionChange = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        readSelection();
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectionBar(null);
    };
    const onScrollAny = () => setSelectionBar(null);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollAny, true);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollAny, true);
    };
  }, [canQuote, readSelection]);

  const handleLinkClick = useCallback(
    (event: ReactMouseEvent<HTMLOListElement>) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href');
      if (!rawHref) return;
      const boardPath = parseBoardInternalPath(rawHref, window.location.origin);
      if (!boardPath) return;
      event.preventDefault();
      if (onOpenBoardLink) {
        onOpenBoardLink(boardPath);
      } else {
        openT3InSideChannel(timeline.threadId);
        navigate(boardPath);
      }
    },
    [onOpenBoardLink, timeline.threadId],
  );

  const clearSelection = () => {
    setSelectionBar(null);
    window.getSelection()?.removeAllRanges();
  };

  const baseRows = visibleT3Rows(timeline.rows, openFolds);
  const { rows, renderEntries, hiddenDelegatedIds, totalDelegatedCount } = useMemo(() => {
    const hidden: string[] = [];
    const kept: typeof baseRows = [];
    let totalDelegated = 0;
    for (const row of baseRows) {
      if (isDelegatedUserRow(row)) {
        totalDelegated++;
        if (subagentPrefs.hideAll || subagentPrefs.dismissedIds.has(row.id)) {
          hidden.push(row.id);
          continue;
        }
      }
      kept.push(row);
    }
    type RenderEntry =
      | { kind: 'row'; row: (typeof kept)[number]; index: number }
      | { kind: 'delegated-cluster'; id: string; rows: T3MessageRow[] };
    const entries: RenderEntry[] = [];
    for (let i = 0; i < kept.length; i++) {
      const current = kept[i]!;
      if (isDelegatedUserRow(current)) {
        const chunk: T3MessageRow[] = [current as T3MessageRow];
        while (i + 1 < kept.length && isDelegatedUserRow(kept[i + 1]!)) {
          i++;
          chunk.push(kept[i]! as T3MessageRow);
        }
        if (chunk.length >= 2) {
          entries.push({ kind: 'delegated-cluster', id: `cluster:${chunk[0]!.id}`, rows: chunk });
        } else {
          entries.push({ kind: 'row', row: current, index: i });
        }
      } else {
        entries.push({ kind: 'row', row: current, index: i });
      }
    }
    return { rows: kept, renderEntries: entries, hiddenDelegatedIds: hidden, totalDelegatedCount: totalDelegated };
  }, [baseRows, subagentPrefs.hideAll, subagentPrefs.dismissedIds]);

  const single = singleGroupFolds(timeline.rows);

  const effectiveProvider = provider ?? timeline.provider ?? null;
  const effectiveModel = model ?? timeline.model ?? null;
  const liveRunElapsedMs = useLiveElapsedMs(timeline.activeRunStartedAt, timeline.working);
  const liveRunDuration = shortDuration(liveRunElapsedMs);

  // Determine whether we should show a live thinking pulse at the bottom when working
  const lastRow = rows.at(-1) ?? null;
  const hasStreamingTail =
    lastRow !== null &&
    ((lastRow.kind === 'message' && lastRow.streaming) ||
      (lastRow.kind === 'reasoning' && lastRow.streaming) ||
      (lastRow.kind === 'plan' && lastRow.status === 'streaming') ||
      (lastRow.kind === 'work-group' && lastRow.status === 'running'));
  const showLiveThinkingPulse = timeline.working && !timeline.waitingForApproval && !hasStreamingTail;

  if (!timeline.rows.length) return <p className="t3tl__empty" role="status">{t.t3chat.empty}</p>;

  return (
    <>
    {selectionBar ? (
      <div
        className="t3tl__sel-bar"
        role="toolbar"
        aria-label={c.quoteSelection}
        data-t3-selection-bar
        style={{ top: `${selectionBar.top}px`, left: `${selectionBar.left}px` }}
      >
        {onQuoteSelection ? (
          <button
            type="button"
            className="t3tl__sel-btn"
            data-t3-quote-btn
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const snippet = selectionBar.text;
              clearSelection();
              onQuoteSelection(snippet);
            }}
          >
            <Quote size={13} aria-hidden="true" />
            <span>{c.quoteSelection}</span>
          </button>
        ) : null}
        {onAskSideChannel ? (
          <button
            type="button"
            className="t3tl__sel-btn"
            data-t3-ask-side-btn
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const snippet = selectionBar.text;
              clearSelection();
              onAskSideChannel(snippet);
            }}
          >
            <PanelRight size={13} aria-hidden="true" />
            <span>{c.askSideChannel}</span>
          </button>
        ) : null}
      </div>
    ) : null}
    <ol
      ref={listRef}
      className="t3tl"
      aria-label={t.t3chat.title}
      data-t3-timeline={timeline.threadId}
      onMouseUp={readSelection}
      onKeyUp={readSelection}
      onClick={handleLinkClick}
    >
      {renderEntries.map((entry) => {
        if (entry.kind === 'delegated-cluster') {
          return (
            <li key={entry.id} className="t3tl__row t3tl__row--delegated-cluster" data-t3-row="delegated-cluster">
              <DelegatedCluster rows={entry.rows} provider={provider} model={model} />
            </li>
          );
        }
        const row = entry.row;
        const idx = entry.index;
        const prev = idx > 0 ? rows[idx - 1] : null;
        const continuedAssistant =
          row.kind === 'message' &&
          row.role === 'assistant' &&
          prev !== null &&
          prev.kind === 'message' &&
          prev.role === 'assistant';

        const inActiveRun = Boolean(timeline.working && timeline.activeRunId && row.runId === timeline.activeRunId);

        if (row.kind === 'reasoning') {
          const defaultOpen = row.streaming || inActiveRun;
          const open = reasoningOverrides.has(row.id) ? reasoningOverrides.get(row.id)! : defaultOpen;
          return (
            <li key={row.id} className="t3tl__row t3tl__row--reasoning" data-t3-row="reasoning" data-row-id={row.id}>
              <ReasoningBlock row={row} open={open} onToggle={() => toggleReasoning(row.id, open)} />
            </li>
          );
        }

        if (row.kind === 'work-group') {
          const defaultOpen = row.status === 'running';
          const open = groupOverrides.has(row.id) ? groupOverrides.get(row.id)! : defaultOpen;
          return (
            <li key={row.id} className="t3tl__row t3tl__row--work-group" data-t3-row="work-group" data-row-id={row.id}>
              <WorkGroup row={row} state={state} open={open} onToggle={() => toggleGroup(row.id, open)} />
            </li>
          );
        }

        if (row.kind === 'subagent') {
          return (
            <li key={row.id} className="t3tl__row t3tl__row--subagent" data-t3-row="subagent" data-row-id={row.id}>
              <SubagentCard
                row={row}
                onOpenThread={id => {
                  if (onSelectThread) onSelectThread(id);
                  else openT3InSideChannel(id);
                }}
              />
            </li>
          );
        }

        if (row.kind === 'plan') {
          return (
            <li key={row.id} className="t3tl__row t3tl__row--plan" data-t3-row="plan" data-row-id={row.id}>
              <PlanCard
                row={row}
                canOperate={canOperate}
                onApprove={onApprovePlan}
                onRevise={onRevisePlan}
              />
            </li>
          );
        }

        return (
          <li key={row.id} className={`t3tl__row t3tl__row--${row.kind}`} data-t3-row={row.kind} data-row-id={row.id}>
            {row.kind === 'message' ? (
              <T3Message
                row={row}
                continued={continuedAssistant}
                provider={effectiveProvider}
                model={effectiveModel}
              />
            ) : row.kind === 'turn-fold' ? (
              <TurnFold
                row={row}
                groups={groupsOf(timeline, row)}
                single={single.get(row.id) ?? null}
                state={state}
                open={openFolds.has(row.id)}
                onToggle={() => toggleFold(row.id)}
              />
            ) : row.kind === 'approval' ? (
              <Approval
                row={row}
                canOperate={canOperate}
                onRespond={onRespondApproval}
                busy={Boolean(row.requestId && busyApprovals?.has(row.requestId))}
                resolved={Boolean(row.requestId && resolvedApprovals?.has(row.requestId))}
              />
            ) : (
              <Notice row={row} />
            )}
          </li>
        );
      })}
      {showLiveThinkingPulse ? (
        <li className="t3tl__row t3tl__row--live" data-t3-row="live-thinking">
          <div className="t3tl__live-pulse" role="status" aria-live="polite">
            <span className="t3tl__live-dot" aria-hidden="true" />
            <span>{c.liveThinking}</span>
            {liveRunDuration ? (
              <span className="t3tl__live-elapsed" data-t3-live-elapsed>
                {c.duration(liveRunDuration)}
              </span>
            ) : null}
          </div>
        </li>
      ) : null}
    </ol>
    {hiddenDelegatedIds.length > 0 ? (
      <div className="t3tl__subagent-restore-wrap">
        <button
          type="button"
          className="t3tl__subagent-restore"
          data-t3-subagent-restore
          onClick={() => restoreAllSubagentUpdates(hiddenDelegatedIds)}
        >
          <Eye size={12} aria-hidden="true" />
          <span>{c.showSubagentUpdates(hiddenDelegatedIds.length)}</span>
        </button>
      </div>
    ) : totalDelegatedCount > 0 ? (
      <div className="t3tl__subagent-restore-wrap">
        <button
          type="button"
          className="t3tl__subagent-restore"
          data-t3-subagent-hide
          onClick={() => setHideSubagentUpdates(true)}
        >
          <EyeOff size={12} aria-hidden="true" />
          <span>{c.hideSubagentUpdates}</span>
        </button>
      </div>
    ) : null}
    </>
  );
});


function DelegatedCluster({
  rows,
  provider,
  model,
}: {
  rows: readonly T3MessageRow[];
  provider: string | null;
  model: string | null;
}) {
  const { t, f } = useI18n();
  const c = t.t3chat;
  const [open, setOpen] = useState(false);
  const last = rows.at(-1)!;
  const lastParsed = parseT3UserMessage(last.text);
  const lastTitle = lastParsed.kind === 'delegated-task' ? lastParsed.title : '';
  return (
    <div className={`t3tl__delegated t3tl__delegated--cluster${open ? ' is-open' : ''}`} data-t3-delegated-cluster>
      <div className="t3tl__delegated-bar">
        <button
          type="button"
          className="t3tl__delegated-head"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          <ChevronRight size={14} className="t3tl__chev" aria-hidden="true" />
          <GitBranch size={13} className="t3tl__delegated-icon" aria-hidden="true" />
          <span className="t3tl__delegated-kicker">{c.subagentCluster(rows.length)}</span>
          {lastTitle ? (
            <span className="t3tl__delegated-title" title={lastTitle}>
              {lastTitle}
            </span>
          ) : null}
          {last.createdAt ? (
            <time className="t3tl__delegated-time" dateTime={last.createdAt} title={f.fullDateTime(last.createdAt)}>
              {f.clockTime(last.createdAt)}
            </time>
          ) : null}
        </button>
        <div className="t3tl__delegated-actions">
          <button
            type="button"
            className="t3tl__delegated-act"
            title={c.hideSubagentUpdates}
            aria-label={c.hideSubagentUpdates}
            data-t3-delegated-hide-all
            onClick={() => setHideSubagentUpdates(true)}
          >
            <EyeOff size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
      {open ? (
        <div className="t3tl__delegated-cluster-list">
          {rows.map(row => (
            <T3Message key={row.id} row={row} continued={false} provider={provider} model={model} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ReasoningBlock({
  row,
  open,
  onToggle,
}: {
  row: T3ReasoningRow;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const id = useId();
  const liveMs = useLiveElapsedMs(row.startedAt, row.streaming);
  const duration = shortDuration(row.streaming ? liveMs : row.durationMs);
  const label = row.streaming
    ? duration
      ? `${c.thinking} · ${c.duration(duration)}`
      : c.thinking
    : c.thought(duration ? c.duration(duration) : null);
  const preview = !open ? (row.title ?? reasoningPreviewLine(row.text)) : row.title ?? '';
  return (
    <div
      className={`t3tl__reasoning${open ? ' is-open' : ''}${row.streaming ? ' is-streaming' : ''}`}
      data-t3-reasoning={row.id}
      data-streaming={row.streaming ? '1' : undefined}
    >
      <button
        type="button"
        className="t3tl__reasoning-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      >
        <ChevronRight size={14} className="t3tl__chev" aria-hidden="true" />
        {row.streaming ? (
          <span className="t3tl__live-dot" aria-hidden="true" />
        ) : (
          <Brain size={13} className="t3tl__reasoning-icon" aria-hidden="true" />
        )}
        <span className="t3tl__reasoning-label">{label}</span>
        {preview ? <span className="t3tl__reasoning-preview">{preview}</span> : null}
      </button>
      {open && row.text.trim().length > 0 ? (
        <div className="t3tl__reasoning-body" id={id} data-t3-reasoning-body={row.id}>
          <Markdown text={row.text} className="md--reading md--chat" stream={row.streaming} />
        </div>
      ) : null}
    </div>
  );
}

function SubagentCard({
  row,
  onOpenThread,
}: {
  row: T3SubagentRow;
  onOpenThread: (threadId: string) => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const [open, setOpen] = useState(false);
  const liveMs = useLiveElapsedMs(row.startedAt, row.status === 'running');
  const duration = shortDuration(row.status === 'running' ? liveMs : row.durationMs);
  const kicker =
    row.relationship === 'fork'
      ? c.subagentFork
      : row.relationship === 'handoff'
        ? c.subagentHandoff
        : c.addSubagent;
  const modelText = row.model ? formatShortModel(row.model) : null;
  return (
    <div
      className={`t3tl__subagent is-${row.status}${open ? ' is-open' : ''}`}
      data-t3-subagent={row.id}
      data-child-thread={row.childThreadId ?? undefined}
    >
      <div className="t3tl__subagent-bar">
        <button
          type="button"
          className="t3tl__subagent-head"
          aria-expanded={row.prompt ? open : undefined}
          onClick={() => {
            if (row.prompt) setOpen(v => !v);
            else if (row.childThreadId) onOpenThread(row.childThreadId);
          }}
        >
          {row.prompt ? <ChevronRight size={13} className="t3tl__chev" aria-hidden="true" /> : null}
          {row.status === 'running' ? (
            <span className="t3tl__live-dot" aria-hidden="true" />
          ) : (
            <GitBranch size={13} className="t3tl__subagent-icon" aria-hidden="true" />
          )}
          <span className="t3tl__subagent-kicker">{kicker}</span>
          <span className="t3tl__subagent-title" title={row.title}>{row.title}</span>
          {modelText ? (
            <span className="t3tl__meta-badge" data-t3-subagent-model>
              <ProviderGlyph provider={toGlyph(row.provider)} size={11} />
              <span>{modelText}</span>
            </span>
          ) : null}
          {duration ? <span className="t3tl__meta-time">{c.duration(duration)}</span> : null}
          <ToolBadge state={badgeState(row.status)} />
        </button>
        {row.childThreadId ? (
          <button
            type="button"
            className="t3tl__subagent-jump"
            data-t3-subagent-jump={row.childThreadId}
            onClick={() => onOpenThread(row.childThreadId!)}
          >
            <span>{c.subagentJump}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {open && row.prompt ? (
        <div className="t3tl__subagent-body">
          <Markdown text={row.prompt} className="md--reading md--chat" />
        </div>
      ) : null}
    </div>
  );
}

function PlanCard({
  row,
  canOperate,
  onApprove,
  onRevise,
}: {
  row: T3PlanRow;
  canOperate: boolean;
  onApprove?: (plan: T3PlanRow) => Promise<void> | void;
  onRevise?: (plan: T3PlanRow) => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [approvedLocal, setApprovedLocal] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const effectiveStatus = approvedLocal ? 'approved' : row.status;
  const heading =
    effectiveStatus === 'streaming'
      ? c.planStreaming
      : effectiveStatus === 'approved'
        ? c.planApproved
        : effectiveStatus === 'rejected'
          ? c.planRejected
          : row.title || c.proposedPlan;
  const showActions = canOperate && row.actionable && !approvedLocal && effectiveStatus === 'proposed' && Boolean(onApprove || onRevise);

  const handleApprove = async () => {
    if (!onApprove || busy) return;
    setBusy(true);
    setApproveError(null);
    try {
      await onApprove(row);
      setApprovedLocal(true);
    } catch (err) {
      setApproveError(err instanceof Error && err.message ? err.message : c.readFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={`t3tl__plan is-${effectiveStatus}`}
      data-t3-plan={row.id}
      data-plan-status={effectiveStatus}
      aria-label={heading}
    >
      <header className="t3tl__plan-head">
        <button
          type="button"
          className="t3tl__plan-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(v => !v)}
        >
          <ChevronRight size={14} className="t3tl__chev" aria-hidden="true" />
          {effectiveStatus === 'streaming' ? (
            <span className="t3tl__live-dot" aria-hidden="true" />
          ) : (
            <ListChecks size={14} className="t3tl__plan-icon" aria-hidden="true" />
          )}
          <span className="t3tl__plan-title">{heading}</span>
        </button>
        <div className="t3tl__plan-head-right">
          {row.text ? <InlineCopyButton value={row.text} label={c.copy} copiedLabel={c.copied} /> : null}
        </div>
      </header>
      {!collapsed && row.text ? (
        <div className="t3tl__plan-body">
          <Markdown text={row.text} className="md--reading md--chat" stream={effectiveStatus === 'streaming'} />
        </div>
      ) : null}
      {approveError ? (
        <p className="t3tl__plan-error" role="alert">{approveError}</p>
      ) : null}
      {showActions ? (
        <footer className="t3tl__plan-actions" data-t3-plan-actions={row.id}>
          {onApprove ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={busy}
              data-t3-plan-approve={row.id}
              onClick={() => void handleApprove()}
            >
              <Play size={12} aria-hidden="true" />
              <span>{c.implementPlan}</span>
            </button>
          ) : null}
          {onRevise ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={busy}
              data-t3-plan-revise={row.id}
              onClick={() => onRevise(row)}
            >
              <span>{c.revisePlan}</span>
            </button>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

function DiffPreview({ diff }: { diff: string }) {
  const lines = diff.split('\n');
  return (
    <pre className="t3tl__diff" data-t3-diff>
      {lines.map((line, index) => {
        const cls = line.startsWith('+++') || line.startsWith('---')
          ? 't3tl__diff-line is-meta'
          : line.startsWith('@@')
            ? 't3tl__diff-line is-hunk'
            : line.startsWith('+')
              ? 't3tl__diff-line is-add'
              : line.startsWith('-')
                ? 't3tl__diff-line is-del'
                : 't3tl__diff-line';
        return (
          <span key={index} className={cls}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

function InlineCopyButton({ value, label, copiedLabel }: { value: string; label: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="t3tl__msg-copy"
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        }, () => undefined);
      }}
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    </button>
  );
}

/** A message rendered in Claude Code Desktop style: calm left-aligned prompt card for user turns,
 * compact dismissible disclosure for T3 delegated-task updates, and borderless prose for assistant replies. */
const T3Message = memo(function T3Message({
  row,
  continued,
  provider,
  model,
}: {
  row: T3MessageRow;
  continued: boolean;
  provider: string | null;
  model: string | null;
}) {
  const { t, f } = useI18n();
  const c = t.t3chat;
  const [expanded, setExpanded] = useState(false);

  if (row.role === 'system') {
    return (
      <ThreadNote icon={<Info size={14} />} className="t3tl__system">
        {row.text}
      </ThreadNote>
    );
  }

  if (row.role === 'user') {
    const parsed = parseT3UserMessage(row.text);

    if (parsed.kind === 'delegated-task' || parsed.kind === 'system-event') {
      const isDelegated = parsed.kind === 'delegated-task';
      const status = isDelegated ? parsed.status : 'info';
      return (
        <div
          className={`t3tl__delegated${expanded ? ' is-open' : ''} is-${status}`}
          data-t3-delegated={row.id}
          data-t3-message={row.id}
        >
          <div className="t3tl__delegated-bar">
            <button
              type="button"
              className="t3tl__delegated-head"
              aria-expanded={expanded}
              onClick={() => setExpanded(open => !open)}
            >
              <ChevronRight size={14} className="t3tl__chev" aria-hidden="true" />
              {isDelegated ? (
                <GitBranch size={13} className="t3tl__delegated-icon" aria-hidden="true" />
              ) : (
                <Info size={13} className="t3tl__delegated-icon" aria-hidden="true" />
              )}
              <span className="t3tl__delegated-kicker">
                {isDelegated ? c.delegatedTask : c.systemEvent}
              </span>
              <span className="t3tl__delegated-title" title={parsed.title}>
                {parsed.title}
              </span>
              {isDelegated ? (
                <span className={`t3tl__delegated-pill is-${status}`}>{status}</span>
              ) : null}
              {row.createdAt ? (
                <time className="t3tl__delegated-time" dateTime={row.createdAt} title={f.fullDateTime(row.createdAt)}>
                  {f.clockTime(row.createdAt)}
                </time>
              ) : null}
            </button>
            {isDelegated ? (
              <div className="t3tl__delegated-actions">
                <button
                  type="button"
                  className="t3tl__delegated-act"
                  title={c.hideSubagentUpdates}
                  aria-label={c.hideSubagentUpdates}
                  data-t3-delegated-hide-all
                  onClick={() => setHideSubagentUpdates(true)}
                >
                  <EyeOff size={12} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="t3tl__delegated-act"
                  title={c.dismissSubagent}
                  aria-label={c.dismissSubagent}
                  data-t3-delegated-dismiss={row.id}
                  onClick={() => dismissSubagentUpdate(row.id)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
          {expanded ? (
            <div className="t3tl__delegated-body">
              <Markdown text={parsed.body} className="md--reading md--chat" />
            </div>
          ) : null}
        </div>
      );
    }

    const collapsible = shouldCollapsePrompt(parsed.text);
    const clamped = collapsible && !expanded;

    return (
      <article className="t3tl__user" data-t3-message={row.id} data-t3-user-prompt>
        <div className={`t3tl__user-card${clamped ? ' is-clamped' : ''}`}>
          <div className="t3tl__user-body msg__body">
            <Markdown text={parsed.text} className="md--reading md--chat" />
          </div>
          {collapsible ? (
            <button
              type="button"
              className="t3tl__user-more"
              aria-expanded={expanded}
              onClick={() => setExpanded(open => !open)}
            >
              <ChevronDown size={13} className={expanded ? 'is-rotated' : undefined} aria-hidden="true" />
              <span>{expanded ? c.collapsePrompt : c.showFullPrompt}</span>
            </button>
          ) : null}
        </div>
        <footer className="t3tl__user-foot">
          {row.createdAt ? (
            <time className="t3tl__msg-time" dateTime={row.createdAt} title={f.fullDateTime(row.createdAt)}>
              {f.clockTime(row.createdAt)}
            </time>
          ) : null}
          <InlineCopyButton value={parsed.text} label={c.copy} copiedLabel={c.copied} />
        </footer>
      </article>
    );
  }

  const rowProvider = row.provider ?? provider;
  const rowModel = row.model ?? model;
  const authorLabel = rowModel ? formatShortModel(rowModel) : rowProvider ? rowProvider : c.agent;
  const glyph = toGlyph(rowProvider);
  const replyDuration = shortDuration(row.durationMs ?? null);
  const totalTokens = row.usage?.totalTokens;
  const usageTip = row.usage ? tokenUsageTooltip(row.usage) : '';

  return (
    <article
      className={`t3tl__reply${continued ? ' is-continued' : ''}${row.streaming ? ' is-streaming' : ''}`}
      data-t3-message={row.id}
      data-streaming={row.streaming ? '1' : undefined}
    >
      {!continued ? (
        <header className="t3tl__reply-head">
          <span className="t3tl__reply-who">
            <ProviderGlyph provider={glyph} size={13} />
            <span>{authorLabel}</span>
          </span>
          {row.streaming ? (
            <span className="t3tl__writing" role="status">
              <i aria-hidden="true" />
              {c.writing}
            </span>
          ) : null}
          {!row.streaming && replyDuration ? (
            <span className="t3tl__meta-badge" data-t3-msg-duration>
              <Clock size={11} aria-hidden="true" />
              <span>{c.duration(replyDuration)}</span>
            </span>
          ) : null}
          {!row.streaming && typeof totalTokens === 'number' && totalTokens > 0 ? (
            <span className="t3tl__meta-badge" title={usageTip || undefined} data-t3-msg-tokens>
              <span>{c.tokensShort(formatT3Tokens(totalTokens))}</span>
            </span>
          ) : null}
          <span className="t3tl__reply-right">
            {row.createdAt ? (
              <time className="t3tl__msg-time" dateTime={row.createdAt} title={f.fullDateTime(row.createdAt)}>
                {f.clockTime(row.createdAt)}
              </time>
            ) : null}
            <InlineCopyButton value={row.text} label={c.copy} copiedLabel={c.copied} />
          </span>
        </header>
      ) : null}
      <div className="t3tl__reply-body msg__body">
        <Markdown
          text={row.text}
          className={`md--reading md--chat${row.streaming ? ' is-streaming' : ''}`}
          stream={row.streaming}
        />
      </div>
      {continued ? (
        <div className="t3tl__reply-hover">
          <InlineCopyButton value={row.text} label={c.copy} copiedLabel={c.copied} />
        </div>
      ) : null}
    </article>
  );
});

const groupsOf = (timeline: T3TimelineModel, fold: T3TurnFold) => {
  const ids = new Set(fold.rowIds);
  return timeline.rows.filter((row): row is T3WorkGroup => row.kind === 'work-group' && ids.has(row.id));
};

function TurnFold({
  row,
  groups,
  single,
  state,
  open,
  onToggle,
}: {
  row: T3TurnFold;
  groups: T3WorkGroup[];
  single: T3WorkGroup | null;
  state: OpenState;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const id = useId();
  const label = t3FoldTitle(row, c);
  const summary = groups.length === 1 ? t3GroupSummary(groups[0]!, c) : null;
  const failed = groups.some(group => group.status === 'failed' || group.failedCount > 0);
  return (
    <div className={`t3tl__foldbox${open ? ' is-open' : ''}`} data-t3-fold-box={row.id}>
      <button
        type="button"
        className="t3tl__fold"
        data-t3-fold={row.id}
        aria-expanded={open}
        aria-controls={single ? id : undefined}
        aria-label={(open ? c.close : c.open)(summary ? `${label} · ${summary}` : label)}
        onClick={onToggle}
      >
        <ChevronRight size={14} className="t3tl__chev" aria-hidden="true" />
        <span className="t3tl__fold-label" title={label}>{label}</span>
        {summary ? <span className="t3tl__fold-summary" title={summary}>· {summary}</span> : null}
        {row.status === 'done' ? <ToolBadge state={failed ? 'failed' : 'ok'} /> : null}
      </button>
      {single && open ? <ToolList id={id} group={single} state={state} /> : null}
    </div>
  );
}

function WorkGroup({
  row,
  state,
  open,
  onToggle,
}: {
  row: T3WorkGroup;
  state: OpenState;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const id = useId();
  const duration = shortDuration(row.durationMs);
  const label = t3GroupTitle(row, c);
  const summary = t3GroupSummary(row, c);
  const showSummary = row.tools.length > 1 && summary && summary !== label;
  return (
    <div className={`t3tl__group${open ? ' is-open' : ''}${row.status === 'running' ? ' is-running' : ''}`} data-t3-group={row.id} data-status={row.status}>
      <button
        type="button"
        className="t3tl__group-head"
        aria-expanded={open}
        aria-controls={id}
        aria-label={(open ? c.close : c.open)(label)}
        onClick={onToggle}
      >
        <ChevronRight size={14} className="t3tl__chev" aria-hidden="true" />
        <span className="t3tl__group-label" title={label}>{label}</span>
        {showSummary ? <span className="t3tl__group-summary" title={summary}>{summary}</span> : null}
        {duration ? <span className="t3tl__group-time">{c.duration(duration)}</span> : null}
        <ToolBadge state={badgeState(row.status)} />
      </button>
      {open ? <ToolList id={id} group={row} state={state} /> : null}
    </div>
  );
}

function ToolList({ id, group, state }: { id: string; group: T3WorkGroup; state: OpenState }) {
  const { t } = useI18n();
  const shown = state.allTools.has(group.id) ? group.tools : group.tools.slice(0, T3_GROUP_VISIBLE_TOOLS);
  const hiddenCount = group.tools.length - shown.length;
  return (
    <ul className="t3tl__tools" id={id} data-t3-tools={group.id}>
      {shown.map(tool => {
        const defaultOpen = tool.status === 'running' && Boolean(tool.command || tool.outputTail || tool.diffPreview);
        const open = state.toolOverrides.has(tool.id) ? state.toolOverrides.get(tool.id)! : defaultOpen;
        return (
          <ToolRow
            key={tool.id}
            tool={tool}
            open={open}
            onToggle={() => state.toggleTool(tool.id, open)}
          />
        );
      })}
      {hiddenCount > 0 ? (
        <li>
          <button type="button" className="t3tl__more" onClick={() => state.showAll(group.id)}>
            {t.t3chat.more(hiddenCount)}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

function ToolRow({ tool, open, onToggle }: { tool: T3ToolRow; open: boolean; onToggle: () => void }) {
  const { t, f } = useI18n();
  const c = t.t3chat;
  const id = useId();
  const [copied, setCopied] = useState(false);
  const Icon = tool.diffPreview ? FileDiff : (ACTION_ICON[tool.action] ?? Wrench);
  const title = t3ToolTitle(tool, c);
  const detail = tool.purpose ?? tool.command;
  const liveMs = useLiveElapsedMs(tool.startedAt, tool.status === 'running');
  const toolDuration = shortDuration(tool.status === 'running' ? liveMs : (tool.durationMs ?? null));
  const hasDiffStats =
    (typeof tool.additions === 'number' && tool.additions > 0) ||
    (typeof tool.deletions === 'number' && tool.deletions > 0);
  const copyText = [
    tool.command ? `${tool.action === 'command' ? '$ ' : ''}${tool.command}` : null,
    tool.diffPreview ?? null,
    tool.outputTail ?? null,
  ]
    .filter(Boolean)
    .join('\n');
  const copyOut = () => {
    if (!copyText) return;
    void navigator.clipboard?.writeText(copyText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }, () => undefined);
  };
  return (
    <li className={`t3tl__tool is-${tool.status}`} data-t3-tool={tool.id} data-status={tool.status}>
      <button type="button" className="t3tl__tool-head" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        {tool.status === 'running' ? (
          <span className="t3tl__live-dot t3tl__tool-dot" aria-hidden="true" />
        ) : (
          <Icon size={14} className="t3tl__tool-icon" aria-hidden="true" />
        )}
        <span className="t3tl__tool-label" title={title}>{title}</span>
        {detail ? (
          <span className="t3tl__tool-detail" title={detail}>
            {detail}
          </span>
        ) : (
          <span className="t3tl__tool-detail" />
        )}
        <span className="t3tl__tool-meta">
          {hasDiffStats ? (
            <span className="t3tl__diff-stats" data-t3-diff-stats>
              {typeof tool.additions === 'number' && tool.additions > 0 ? (
                <span className="t3tl__diff-add">+{tool.additions}</span>
              ) : null}
              {typeof tool.deletions === 'number' && tool.deletions > 0 ? (
                <span className="t3tl__diff-del">−{tool.deletions}</span>
              ) : null}
            </span>
          ) : null}
          {toolDuration ? (
            <span className="t3tl__tool-dur">{c.duration(toolDuration)}</span>
          ) : tool.startedAt ? (
            <time className="t3tl__tool-time" dateTime={tool.startedAt} title={f.fullDateTime(tool.startedAt)}>
              {f.clockTime(tool.startedAt)}
            </time>
          ) : null}
        </span>
      </button>
      {open ? (
        <div className={`t3tl__out${tool.status === 'running' ? ' is-live' : ''}`} id={id} data-t3-output={tool.id}>
          <div className="t3tl__out-bar">
            {tool.status === 'running' ? (
              <span className="t3tl__out-live-tag">
                <span className="t3tl__live-dot" aria-hidden="true" />
                {c.liveOutput}
              </span>
            ) : tool.diffPreview ? (
              <span className="t3tl__out-tag">
                <FileDiff size={12} aria-hidden="true" />
                {c.fileDiffLabel}
              </span>
            ) : <span />}
            {copyText ? (
              <button
                type="button"
                className="t3tl__copy"
                onClick={copyOut}
                aria-label={copied ? c.copied : c.copy}
              >
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{copied ? c.copied : c.copy}</span>
              </button>
            ) : null}
          </div>
          {tool.command ? (
            <pre className="t3tl__cmd">
              <span aria-hidden="true">{tool.action === 'command' ? '$ ' : '› '}</span>
              {tool.command}
            </pre>
          ) : null}
          {tool.diffPreview ? <DiffPreview diff={tool.diffPreview} /> : null}
          {tool.outputTail ? (
            <pre className="t3tl__tail">{tool.outputTail}</pre>
          ) : tool.diffPreview || tool.status === 'running' ? null : (
            <p className="t3tl__out-note">{tool.outputOmitted ? c.outputOmitted : c.noOutput}</p>
          )}
          {tool.exitCode !== null ? (
            <p className={`t3tl__out-note${tool.exitCode !== 0 ? ' is-failed' : ''}`}>
              {c.exitCode(tool.exitCode)}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Approval({
  row,
  canOperate,
  onRespond,
  busy,
  resolved,
}: {
  row: T3ApprovalRow;
  canOperate: boolean;
  onRespond?: (requestId: string, decision: 'accept' | 'decline', feedback?: string) => Promise<void>;
  busy: boolean;
  resolved: boolean;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const [feedback, setFeedback] = useState<'sent' | 'failed' | null>(null);
  const [note, setNote] = useState('');
  const canAnswer = row.waiting && canOperate && Boolean(row.requestId) && Boolean(onRespond);

  const act = async (decision: 'accept' | 'decline') => {
    if (!row.requestId || !onRespond || busy || resolved) return;
    setFeedback(null);
    try {
      await onRespond(row.requestId, decision, note.trim() || undefined);
      setFeedback('sent');
    } catch {
      setFeedback('failed');
    }
  };

  return (
    <div
      className={`t3tl__approval${row.waiting ? ' is-waiting' : ''}`}
      data-t3-approval={row.id}
      role={row.waiting ? 'status' : undefined}
    >
      <ShieldQuestion size={16} className="t3tl__approval-icon" aria-hidden="true" />
      <div className="t3tl__approval-body">
        <div className="t3tl__approval-head">
          <p className="t3tl__approval-title">{row.waiting ? c.waitingApproval : c.approvalAsked}</p>
          {row.requestKind ? <span className="t3tl__meta-badge">{row.requestKind}</span> : null}
        </div>
        {row.prompt ? <p className="t3tl__approval-prompt">{row.prompt}</p> : null}
        {row.command ? (
          <pre className="t3tl__cmd">
            <span aria-hidden="true">$ </span>
            {row.command}
          </pre>
        ) : null}
        {canAnswer ? (
          <div className="t3tl__approval-controls" data-t3-approval-actions={row.requestId}>
            <input
              type="text"
              className="t3tl__approval-input"
              value={note}
              disabled={busy || resolved}
              placeholder={c.approvalFeedbackPlaceholder}
              aria-label={c.approvalFeedbackPlaceholder}
              onChange={event => setNote(event.target.value)}
            />
            <div className="t3tl__approval-actions">
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy || resolved}
                onClick={() => void act('accept')}
                data-t3-approve={row.requestId}
              >
                <ShieldCheck size={13} aria-hidden="true" />
                {c.approve}
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={busy || resolved}
                onClick={() => void act('decline')}
                data-t3-decline={row.requestId}
              >
                <ShieldX size={13} aria-hidden="true" />
                {c.decline}
              </button>
              {resolved || feedback === 'sent' ? (
                <span className="t3tl__approval-note">{c.approvalSent}</span>
              ) : null}
              {feedback === 'failed' ? (
                <span className="t3tl__approval-note is-failed">{c.approvalFailed}</span>
              ) : null}
            </div>
          </div>
        ) : row.waiting ? (
          <p className="t3tl__approval-hint">{c.approvalHint}</p>
        ) : null}
      </div>
    </div>
  );
}

function Notice({ row }: { row: T3NoticeRow }) {
  return (
    <ThreadNote
      icon={row.level === 'info' ? <Info size={14} /> : <TriangleAlert size={14} />}
      className={`t3tl__notice is-${row.level}`}
    >
      {row.text}
    </ThreadNote>
  );
}
