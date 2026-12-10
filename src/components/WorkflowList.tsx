import { useI18n } from '../i18n';
import { useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Pencil,
  Play,
  Power,
  ShieldCheck,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { CustomWorkflow, CustomWorkflowRepairResponse, CustomWorkflowRunResponse } from '../../shared/custom-workflows';
import type { GraphRun, GraphWorkflow, WorkflowGraph, WorkflowPlace } from '../../shared/workflow-graph';
import { Link, paths } from '../router';
import { api } from '../api';
import { useResource } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';
import { openT3InSideChannel, talkToAgentWithContext } from '../lib/t3SideChannelActions';
import {
  PLACE_LABEL,
  STATUS_FILTERS,
  attentionWorkflows,
  shownStatus,
  groupWorkflows,
  matches,
  placeText,
  runSquares,
  statusGroup,
  type PlaceFilter,
  type StatusFilter,
  type WorkflowFilters,
} from '../lib/workflowGraph';
import { ProviderGlyph } from './Glyphs';
import { customWorkflowFetch } from './WorkflowBuilderDrawer';

/*
 * Natural Workflows 2.0 list: actionable rows for both system routines and custom
 * user/agent workflows, with 1-click Run now, Fix with agent (live dispatch or
 * Right Agent Chat quote handoff), live Auto-repairing chat links, and expandable logs.
 */

export const Dot = ({ status }: { status: string }) => <span className={`wg-dot wg-dot--${status}`} aria-hidden="true" />;

/** Extracts an active repair thread ID if Track 1's repair payload attaches one. */
export function activeRepairThreadOf(workflow: GraphWorkflow): { threadId: string | null; agentLabel: string | null } {
  const repair = workflow.repair as
    | (NonNullable<GraphWorkflow['repair']> & {
        repairThreadId?: string | null;
        repairAgentLabel?: string | null;
        threadId?: string | null;
      })
    | undefined;
  if (!repair) return { threadId: null, agentLabel: null };
  const threadId = repair.repairThreadId ?? repair.threadId ?? null;
  const agentLabel = repair.repairAgentLabel ?? null;
  return { threadId, agentLabel };
}

/** Opens Right Agent Chat pre-quoted with the exact workflow failure context & logs. */
export function quoteWorkflowBugToAgent(input: {
  id: string;
  title: string;
  reason?: string | null;
  logsTail?: string | null;
  suggestedFix?: string | null;
  path?: string;
}): void {
  const excerptLines = [
    `Workflow: ${input.title} (${input.id})`,
    input.reason ? `Error: ${input.reason}` : 'Status: Failing / needs repair',
    input.suggestedFix ? `Suggested fix: ${input.suggestedFix}` : null,
    input.logsTail ? `\nRecent logs:\n${input.logsTail.slice(-1400)}` : null,
  ].filter((l): l is string => Boolean(l));

  talkToAgentWithContext(
    {
      id: `workflow-bug:${input.id}`,
      kind: 'selection',
      label: `Fix workflow: ${input.title}`,
      path: input.path ?? paths.workflows(input.id),
      sourceLabel: `Workflow · ${input.title}`,
      summary: input.reason ?? 'Workflow failure dossier',
      excerpt: excerptLines.join('\n'),
    },
    {
      draft: `Please diagnose and fix the failing workflow "${input.title}" using the error and logs above, then verify it runs cleanly.`,
    },
  );
}

/** Normalizes Track 1's `GET /api/workflows/:id/logs` payload (`logTail: string[]`, `verificationCommand`, or `logsTail`). */
export function normalizeWorkflowLogsPayload(logData: {
  logTail?: string[] | string | null;
  logsTail?: string | null;
  suggestedFix?: string | null;
  verificationCommand?: string | null;
} | null | undefined): { logsTail: string | null; suggestedFix: string | null } {
  if (!logData) return { logsTail: null, suggestedFix: null };
  const logsTail = Array.isArray(logData.logTail)
    ? logData.logTail.join('\n').trim() || null
    : typeof logData.logTail === 'string' && logData.logTail.trim()
      ? logData.logTail.trim()
      : logData.logsTail?.trim() || null;
  const suggestedFix =
    logData.suggestedFix?.trim() ||
    (logData.verificationCommand?.trim() ? `Verify with: ${logData.verificationCommand.trim()}` : null);
  return { logsTail, suggestedFix };
}

/** Triggers Track 1's `POST /api/workflows/:id/dispatch-repair` or falls back smoothly to Right Agent Chat quote. */
export async function dispatchSystemWorkflowRepair(workflow: GraphWorkflow): Promise<{
  tone: 'ok' | 'warn';
  message: string;
  threadId: string | null;
}> {
  // Fetch structured logs tail best-effort for fallback quote context
  let logsTail: string | null = workflow.repair?.technical ?? null;
  let suggestedFix: string | null = null;
  try {
    const res = await fetch(`/api/workflows/${encodeURIComponent(workflow.id)}/dispatch-repair`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Master-Board-Action': 'local',
      },
      credentials: 'same-origin',
      body: JSON.stringify({ note: workflow.reason ?? undefined }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        threadId?: string | null;
        repairThreadId?: string | null;
        agentLabel?: string | null;
        repairAgentLabel?: string | null;
        message?: string;
        quotePayload?: { prompt?: string; summary?: string };
      };
      const tid = data.threadId ?? data.repairThreadId ?? null;
      const agent = data.agentLabel ?? data.repairAgentLabel ?? 'agent';
      if (tid) {
        return {
          tone: 'ok',
          message: data.message ?? `Repair handed off to ${agent}.`,
          threadId: tid,
        };
      }
      if (data.quotePayload?.prompt) {
        logsTail = data.quotePayload.prompt;
      }
    }
  } catch {
    // Fall through to quote mode seamlessly
  }

  if (!logsTail) {
    try {
      const logRes = await fetch(`/api/workflows/${encodeURIComponent(workflow.id)}/logs`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (logRes.ok) {
        const logData = (await logRes.json()) as {
          logTail?: string[] | string | null;
          logsTail?: string | null;
          suggestedFix?: string | null;
          verificationCommand?: string | null;
        };
        const normalized = normalizeWorkflowLogsPayload(logData);
        logsTail = normalized.logsTail ?? logsTail;
        suggestedFix = normalized.suggestedFix;
      }
    } catch {
      // ignore optional logs fetch error
    }
  }

  quoteWorkflowBugToAgent({
    id: workflow.id,
    title: workflow.title,
    reason: workflow.reason ?? workflow.repair?.text ?? null,
    logsTail,
    suggestedFix,
    path: paths.workflows(workflow.id),
  });

  return {
    tone: 'warn',
    message: 'Opened Agent Chat with the workflow error and logs pre-quoted.',
    threadId: null,
  };
}

export function AttentionLine({ graph }: { graph: WorkflowGraph }) {
  const list = attentionWorkflows(graph);
  // #435: one notice when the owner's private routine list is missing; only public routines are shown.
  const notice = graph.notice ? (
    <p className="wg-attention" role="status" data-testid="workflow-notice">
      <span className="wg-attention__count">{graph.notice}.</span> Only the Board&apos;s own routines are shown.
    </p>
  ) : null;
  if (!list.length)
    return (
      <>
        {notice}
        <p className="wg-attention wg-attention--none">Nothing needs attention.</p>
      </>
    );
  return (
    <>
      {notice}
      <p className="wg-attention">
        <span className="wg-attention__count">
          {list.length} workflow{list.length > 1 ? 's' : ''} need{list.length > 1 ? '' : 's'} attention:
        </span>{' '}
        {list.map((w, i) => (
          <span key={w.id}>
            {i ? ', ' : ''}
            <Link to={paths.workflows(w.id)} className="wg-textlink">
              <Dot status={shownStatus(w).status} />
              {w.title}
            </Link>
          </span>
        ))}
      </p>
    </>
  );
}

/**
 * #378: one quiet line under the title: the skills check (all from the home, or the failing names
 * with their codes). The line keeps its height while it loads, so nothing below moves.
 */
export function SkillsLine({ refresh }: { refresh: number }) {
  const skills = useResource(`skills-check:${refresh}`, (_, signal) => api.skillsCheck(refresh > 0, signal));
  const data = skills.data;
  const text = data ? data.line : skills.error ? 'Skills: the check could not be read.' : '\u00a0';
  const state = data?.state ?? (skills.error ? 'failing' : 'loading');
  return (
    <p className={`wg-skills wg-skills--${state}`} aria-live="polite" data-testid="skills-line">
      {data?.state === 'failing' ? (
        <>
          <span className="wg-skills__count">Skills: {data.failures.length} failing:</span>{' '}
          {data.failures.map((f, i) => (
            <span key={`${f.agent}:${f.name}`}>
              {i ? ', ' : ''}
              {f.name}{' '}
              <span className="wg-skills__code">
                ({f.agent}, {f.code})
              </span>
            </span>
          ))}
          .
        </>
      ) : (
        text
      )}
    </p>
  );
}

/** Filled green = worked, red = failed, amber = in part or waiting to retry, ring with a dot = running now, hollow = run seen without a recorded result, empty = no run seen. */
export function RunStrip({ runs }: { runs: GraphRun[] | undefined }) {
  const squares = runSquares(runs);
  return (
    <span className="wg-runs" role="img" aria-label={`Last ${squares.length} runs: ${squares.map((s) => s.title).join('; ')}`}>
      {squares.map((s, i) => (
        <span key={i} className={`wg-sq wg-sq--${s.kind}`} title={s.title} />
      ))}
    </span>
  );
}

export function FilterBar({
  graph,
  filters,
  onChange,
}: {
  graph: WorkflowGraph;
  filters: WorkflowFilters;
  onChange: (f: WorkflowFilters) => void;
}) {
  const count = (status: StatusFilter) => graph.workflows.filter((w) => matches(w, { status, place: filters.place })).length;
  const places = (['board', 'claude-task', 'codex', 'launchd', 'cloud'] as WorkflowPlace[]).filter((p) =>
    graph.workflows.some((w) => (w.where ?? []).includes(p)),
  );
  return (
    <div className="wg-filters">
      <StatusChips value={filters.status} count={count} onChange={(status) => onChange({ ...filters, status })} />
      {/* #152: the place filter reads as chips in view, like the status filter, not as a menu. */}
      <div className="wg-chips wg-places" role="radiogroup" aria-label="Runs on">
        <span className="wg-places__label" aria-hidden="true">
          Runs on
        </span>
        {(['all', ...places] as PlaceFilter[]).map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={filters.place === p}
            className={`wg-chip${filters.place === p ? ' is-on' : ''}`}
            onClick={() => onChange({ ...filters, place: p })}
          >
            {p === 'all' ? 'Anywhere' : PLACE_LABEL[p as WorkflowPlace]}
          </button>
        ))}
      </div>
    </div>
  );
}

export function StatusChips({
  value,
  count,
  onChange,
}: {
  value: StatusFilter;
  count?: (s: StatusFilter) => number;
  onChange: (s: StatusFilter) => void;
}) {
  return (
    <div className="wg-chips" role="radiogroup" aria-label="Status">
      {STATUS_FILTERS.map((f) => (
        <button
          key={f.id}
          type="button"
          role="radio"
          aria-checked={value === f.id}
          className={`wg-chip${value === f.id ? ' is-on' : ''}`}
          onClick={() => onChange(f.id)}
        >
          {f.id !== 'all' ? <Dot status={f.id === 'attention' ? 'failed' : f.id === 'works' ? 'ok' : 'unknown'} /> : null}
          {f.label}
          {count ? <span className="wg-chip__count">{count(f.id)}</span> : null}
        </button>
      ))}
    </div>
  );
}

export interface WorkflowListProps {
  graph: WorkflowGraph;
  filters: WorkflowFilters;
  /** Groups shown open: 'paused' and 'other' start closed. */
  groups: ReadonlySet<'paused' | 'other'>;
  onToggleGroup: (group: 'paused' | 'other') => void;
  onRefreshGraph?: () => void;
}

export function WorkflowList({ graph, filters, groups, onToggleGroup, onRefreshGraph }: WorkflowListProps) {
  const { t } = useI18n();
  const { main, paused, other } = groupWorkflows(graph, filters);
  if (!main.length && !paused.length && !other.length)
    return <p className="wg-empty">{graph.workflows.length ? t.routines.noMatch : t.routines.emptyStep}</p>;
  return (
    <div className="wg-list">
      <div className="wg-rowhead" aria-hidden="true">
        <span>Workflow</span>
        <span>Schedule · runs on</span>
        <span>Last 7 runs</span>
      </div>
      {main.length ? (
        <ul className="wg-rows">
          {main.map((w) => (
            <Row key={w.id} workflow={w} onRefreshGraph={onRefreshGraph} />
          ))}
        </ul>
      ) : null}
      {paused.length ? (
        <Group name="paused" title={`Paused (${paused.length})`} open={groups.has('paused')} onToggle={onToggleGroup}>
          <ul className="wg-rows">
            {paused.map((w) => (
              <Row key={w.id} workflow={w} onRefreshGraph={onRefreshGraph} />
            ))}
          </ul>
        </Group>
      ) : null}
      {other.length ? (
        <Group
          name="other"
          title={`Other jobs on this Mac (${other.length})`}
          hint="Found on this Mac; what they read and write is not described yet."
          open={groups.has('other')}
          onToggle={onToggleGroup}
        >
          <ul className="wg-rows">
            {other.map((w) => (
              <Row key={w.id} workflow={w} onRefreshGraph={onRefreshGraph} />
            ))}
          </ul>
        </Group>
      ) : null}
    </div>
  );
}

function Group({
  name,
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  name: 'paused' | 'other';
  title: string;
  hint?: string;
  open: boolean;
  onToggle: (g: 'paused' | 'other') => void;
  children: ReactNode;
}) {
  return (
    <section className="wg-group">
      <button type="button" className="wg-group__head" aria-expanded={open} onClick={() => onToggle(name)}>
        {open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
        {title}
      </button>
      {open ? (
        <>
          {hint ? <p className="wg-group__hint">{hint}</p> : null}
          {children}
        </>
      ) : null}
    </section>
  );
}

function Row({ workflow, onRefreshGraph }: { workflow: GraphWorkflow; onRefreshGraph?: () => void }) {
  const { locale, t } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const [busy, setBusy] = useState<'run' | 'fix' | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string; threadId?: string | null } | null>(null);
  const [liveRepairThread, setLiveRepairThread] = useState<string | null>(null);

  const shown = shownStatus(workflow, t.routines);
  const attention = statusGroup(workflow.status) === 'attention';
  const isPartial = workflow.runs?.[0]?.result === 'partial';
  const needsFix = attention || shown.attention || isPartial || workflow.status === 'failed' || workflow.status === 'missing';
  const off = workflow.enabled === false && workflow.status === 'not-built';
  const repairInfo = activeRepairThreadOf(workflow);
  const activeThreadId = liveRepairThread ?? repairInfo.threadId;
  const isRepairingLive = Boolean(
    activeThreadId || (workflow.repair?.active === true && workflow.repair?.worker?.state === 'started'),
  );

  // Replace stale "No repair is running." text with actionable wording when a repair thread is live or ready to dispatch
  const displayReason =
    isRepairingLive && activeThreadId
      ? fr
        ? `Auto-réparation en cours avec ${repairInfo.agentLabel ?? 'un agent'}.`
        : `Auto-repairing with ${repairInfo.agentLabel ?? 'agent'}.`
      : shown.reason;

  async function handleRunNow() {
    if (observer || busy) return;
    setBusy('run');
    setFeedback(null);
    try {
      const res = await fetch(`/api/workflows/${encodeURIComponent(workflow.id)}/run`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Master-Board-Action': 'local',
        },
        credentials: 'same-origin',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as { outcome?: string; message?: string };
        setFeedback({ tone: 'ok', text: data.outcome ?? data.message ?? (fr ? 'Exécution lancée.' : 'Run triggered.') });
        onRefreshGraph?.();
      } else {
        const retry = await api.workflowRetry(workflow.id);
        setFeedback({ tone: retry.ok ? 'ok' : 'warn', text: retry.outcome });
        onRefreshGraph?.();
      }
    } catch (error) {
      try {
        const retry = await api.workflowRetry(workflow.id);
        setFeedback({ tone: retry.ok ? 'ok' : 'warn', text: retry.outcome });
        onRefreshGraph?.();
      } catch (err2) {
        setFeedback({
          tone: 'err',
          text: err2 instanceof Error ? err2.message : error instanceof Error ? error.message : 'Run failed.',
        });
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleFixWithAgent() {
    if (observer || busy) return;
    setBusy('fix');
    setFeedback(null);
    try {
      const result = await dispatchSystemWorkflowRepair(workflow);
      if (result.threadId) {
        setLiveRepairThread(result.threadId);
      }
      setFeedback({ tone: result.tone, text: result.message, threadId: result.threadId });
      onRefreshGraph?.();
    } catch (error) {
      setFeedback({ tone: 'err', text: error instanceof Error ? error.message : 'Could not dispatch repair agent.' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="wg-row wfs-row" data-status={shown.status} data-workflow-id={workflow.id}>
      <div className="wfs-row__bar">
        <Link to={paths.workflows(workflow.id)} className="wfs-row__lead">
          <span className="wg-row__main">
            <span className="wg-row__line">
              <span className={`wg-row__state wg-state wg-state--${shown.status}`}>
                <Dot status={shown.status} />
                {isRepairingLive ? (fr ? 'Auto-réparation' : 'Auto-repairing') : shown.label}
              </span>
              <span className="wg-row__title">{workflow.title}</span>
            </span>
            <span className="wg-row__purpose">{workflow.purpose}</span>
            {(attention || off || isPartial) && displayReason ? <span className="wg-row__reason">{displayReason}</span> : null}
          </span>
          <span className="wg-row__when">
            <span>{workflow.trigger ?? 'No schedule read'}</span>
            <span className="wg-row__where">{placeText(workflow)}</span>
          </span>
          <RunStrip runs={workflow.runs} />
        </Link>

        <div className="wfs-row__actions">
          {isRepairingLive && activeThreadId ? (
            <button
              type="button"
              className="wfs-act--repair-live"
              data-testid={`workflow-open-repair-${workflow.id}`}
              onClick={() => openT3InSideChannel(activeThreadId)}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {fr ? 'Auto-réparation → Ouvrir le chat' : 'Auto-repairing → Open chat'}
            </button>
          ) : null}

          {!observer && needsFix ? (
            <button
              type="button"
              className="wfs-act wfs-act--fix"
              data-testid={`workflow-fix-btn-${workflow.id}`}
              disabled={busy !== null}
              onClick={() => void handleFixWithAgent()}
            >
              <Wrench size={13} aria-hidden="true" />
              {busy === 'fix' ? (fr ? 'Envoi…' : 'Sending…') : fr ? 'Corriger avec un agent' : 'Fix with agent'}
            </button>
          ) : null}

          {!observer ? (
            <button
              type="button"
              className="wfs-act"
              data-testid={`workflow-run-btn-${workflow.id}`}
              disabled={busy !== null}
              onClick={() => void handleRunNow()}
            >
              <Play size={13} aria-hidden="true" />
              {busy === 'run' ? (fr ? 'En cours…' : 'Running…') : fr ? 'Lancer' : 'Run now'}
            </button>
          ) : null}

          <Link to={paths.workflows(workflow.id)} className="wfs-act wfs-act--icon" aria-label={`Open ${workflow.title}`}>
            <ChevronRight size={15} aria-hidden="true" />
          </Link>
        </div>
      </div>

      {feedback && (
        <div className={`wfs-row__feedback wfs-row__feedback--${feedback.tone}`} role="status">
          <span>{feedback.text}</span>
          {feedback.threadId && (
            <button
              type="button"
              className="wfs-act"
              onClick={() => openT3InSideChannel(feedback.threadId!)}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {fr ? 'Ouvrir le chat' : 'Open chat'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/* ---------- Custom Workflows List ---------- */

function customStatusToGraph(status: CustomWorkflow['status']): { dot: string; labelEn: string; labelFr: string } {
  switch (status) {
    case 'ok':
      return { dot: 'ok', labelEn: 'Works', labelFr: 'Actif' };
    case 'running':
      return { dot: 'waiting', labelEn: 'Running', labelFr: 'En cours' };
    case 'repairing':
      return { dot: 'waiting', labelEn: 'Auto-repairing', labelFr: 'Auto-réparation' };
    case 'failed':
      return { dot: 'failed', labelEn: 'Failed', labelFr: 'En erreur' };
    case 'paused':
      return { dot: 'paused', labelEn: 'Paused', labelFr: 'En pause' };
    case 'idle':
    default:
      return { dot: 'scheduled', labelEn: 'Ready', labelFr: 'Prêt' };
  }
}

export function CustomWorkflowList({
  workflows,
  onEdit,
  onChanged,
}: {
  workflows: CustomWorkflow[];
  onEdit: (workflow: CustomWorkflow) => void;
  onChanged: () => void;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openLogsId, setOpenLogsId] = useState<string | null>(null);
  const [feedbackById, setFeedbackById] = useState<
    Record<string, { tone: 'ok' | 'warn' | 'err'; text: string; threadId?: string | null }>
  >({});

  if (workflows.length === 0) {
    return (
      <p className="wg-empty" data-testid="custom-workflows-empty">
        {fr
          ? 'Aucun workflow personnalisé pour l’instant. Clique sur « + Nouveau workflow » ou choisis un modèle ci-dessus.'
          : 'No custom workflows yet. Click “+ New Workflow” or launch one of the templates above.'}
      </p>
    );
  }

  async function handleRun(wf: CustomWorkflow) {
    if (observer || busyId) return;
    setBusyId(`run:${wf.id}`);
    try {
      const res = await customWorkflowFetch<CustomWorkflowRunResponse>(
        `/api/custom-workflows/${encodeURIComponent(wf.id)}/run`,
        { method: 'POST', body: { trigger: 'manual' } },
      );
      setFeedbackById((prev) => ({
        ...prev,
        [wf.id]: {
          tone: res.run.status === 'ok' ? 'ok' : res.repair?.mode === 'dispatched' ? 'warn' : 'err',
          text:
            res.repair?.message ??
            res.run.summary ??
            (res.run.status === 'ok'
              ? fr ? 'Workflow exécuté.' : 'Workflow executed.'
              : res.run.errorMessage ?? 'Run failed.'),
          threadId: res.repair?.threadId ?? res.run.threadId,
        },
      }));
      onChanged();
    } catch (error) {
      setFeedbackById((prev) => ({
        ...prev,
        [wf.id]: { tone: 'err', text: error instanceof Error ? error.message : 'Run failed.' },
      }));
    } finally {
      setBusyId(null);
    }
  }

  async function handleFix(wf: CustomWorkflow) {
    if (observer || busyId) return;
    setBusyId(`fix:${wf.id}`);
    try {
      const res = await customWorkflowFetch<CustomWorkflowRepairResponse>(
        `/api/custom-workflows/${encodeURIComponent(wf.id)}/repair`,
        { method: 'POST', body: {} },
      );
      if (res.mode === 'quoted') {
        quoteWorkflowBugToAgent({
          id: wf.id,
          title: wf.title,
          reason: wf.lastError ?? res.quotePayload.summary,
          logsTail: res.quotePayload.prompt,
          path: res.quotePayload.path,
        });
      }
      setFeedbackById((prev) => ({
        ...prev,
        [wf.id]: {
          tone: res.mode === 'dispatched' ? 'ok' : 'warn',
          text: res.message,
          threadId: res.threadId,
        },
      }));
      onChanged();
    } catch (error) {
      quoteWorkflowBugToAgent({
        id: wf.id,
        title: wf.title,
        reason: wf.lastError ?? (error instanceof Error ? error.message : 'Workflow failed'),
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(wf: CustomWorkflow) {
    if (observer || busyId) return;
    setBusyId(`toggle:${wf.id}`);
    try {
      await customWorkflowFetch<CustomWorkflow>(`/api/custom-workflows/${encodeURIComponent(wf.id)}`, {
        method: 'PATCH',
        body: { enabled: !wf.enabled },
      });
      onChanged();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(wf: CustomWorkflow) {
    if (observer || busyId) return;
    setBusyId(`del:${wf.id}`);
    try {
      await customWorkflowFetch<{ ok: boolean }>(`/api/custom-workflows/${encodeURIComponent(wf.id)}`, {
        method: 'DELETE',
      });
      onChanged();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <ul className="wg-rows" data-testid="custom-workflows-list">
      {workflows.map((wf) => {
        const st = customStatusToGraph(wf.status);
        const runsAsGraph: GraphRun[] = wf.recentRuns.map((r) => ({
          at: r.finishedAt ?? r.startedAt,
          result: r.status === 'ok' ? 'ok' : r.status === 'failed' ? 'failed' : r.status === 'running' ? 'running' : 'waiting',
          document: false,
          id: r.id,
        }));
        const latestRun = wf.recentRuns[0] ?? null;
        const fb = feedbackById[wf.id];
        const logsOpen = openLogsId === wf.id;

        return (
          <li key={wf.id} className="wfs-row" data-custom-workflow-id={wf.id} data-status={st.dot}>
            <div className="wfs-row__bar">
              <div className="wfs-row__lead">
                <span className="wg-row__main">
                  <span className="wg-row__line">
                    <span className={`wg-row__state wg-state wg-state--${st.dot}`}>
                      <Dot status={st.dot} />
                      {fr ? st.labelFr : st.labelEn}
                    </span>
                    <span className="wg-row__title">{wf.title}</span>
                  </span>
                  <span className="wg-row__purpose">{wf.purpose}</span>
                  {wf.lastError && wf.status === 'failed' ? (
                    <span className="wg-row__reason">{wf.lastError}</span>
                  ) : null}
                  <div className="wfs-meta-chips">
                    <span className="wfs-pill">
                      <ProviderGlyph provider={wf.provider} size={12} />
                      {wf.agentLabel}
                    </span>
                    {wf.autoRepairOnError && (
                      <span className="wfs-pill wfs-pill--live">
                        <ShieldCheck size={12} aria-hidden="true" />
                        {fr ? 'Auto-debug' : 'Auto-debug ON'}
                      </span>
                    )}
                    {wf.sources.slice(0, 3).map((src) => (
                      <span key={src.value} className="wfs-pill">
                        {src.label}
                      </span>
                    ))}
                  </div>
                </span>
                <span className="wg-row__when">
                  <span>{wf.schedule.summary}</span>
                  <span className="wg-row__where">{wf.enabled ? (fr ? 'Actif' : 'Enabled') : fr ? 'En pause' : 'Paused'}</span>
                </span>
                <RunStrip runs={runsAsGraph} />
              </div>

              <div className="wfs-row__actions">
                {wf.activeRepairThreadId ? (
                  <button
                    type="button"
                    className="wfs-act--repair-live"
                    onClick={() => openT3InSideChannel(wf.activeRepairThreadId!)}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    {fr
                      ? `Auto-réparation (${wf.activeRepairAgentLabel ?? 'Agent'}) → Chat`
                      : `Auto-repairing (${wf.activeRepairAgentLabel ?? 'Agent'}) → Open chat`}
                  </button>
                ) : null}

                {!observer && wf.status === 'failed' ? (
                  <button
                    type="button"
                    className="wfs-act wfs-act--fix"
                    data-testid={`custom-wf-fix-${wf.id}`}
                    disabled={busyId !== null}
                    onClick={() => void handleFix(wf)}
                  >
                    <Wrench size={13} aria-hidden="true" />
                    {busyId === `fix:${wf.id}` ? (fr ? 'Envoi…' : 'Sending…') : fr ? 'Corriger avec un agent' : 'Fix with agent'}
                  </button>
                ) : null}

                {!observer ? (
                  <button
                    type="button"
                    className="wfs-act"
                    data-testid={`custom-wf-run-${wf.id}`}
                    disabled={busyId !== null}
                    onClick={() => void handleRun(wf)}
                  >
                    <Play size={13} aria-hidden="true" />
                    {busyId === `run:${wf.id}` ? (fr ? 'En cours…' : 'Running…') : fr ? 'Lancer' : 'Run now'}
                  </button>
                ) : null}

                {latestRun ? (
                  <button
                    type="button"
                    className="wfs-act wfs-act--icon"
                    aria-expanded={logsOpen}
                    title={fr ? 'Logs de la dernière exécution' : 'Recent run logs'}
                    onClick={() => setOpenLogsId(logsOpen ? null : wf.id)}
                  >
                    <Terminal size={14} aria-hidden="true" />
                  </button>
                ) : null}

                {!observer ? (
                  <>
                    <button
                      type="button"
                      className="wfs-act wfs-act--icon"
                      title={fr ? 'Modifier' : 'Edit'}
                      aria-label={fr ? `Modifier ${wf.title}` : `Edit ${wf.title}`}
                      onClick={() => onEdit(wf)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wfs-act wfs-act--icon"
                      title={wf.enabled ? (fr ? 'Mettre en pause' : 'Pause') : fr ? 'Activer' : 'Enable'}
                      aria-label={wf.enabled ? `Pause ${wf.title}` : `Enable ${wf.title}`}
                      disabled={busyId !== null}
                      onClick={() => void handleToggle(wf)}
                    >
                      <Power size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wfs-act wfs-act--icon wfs-act--danger"
                      title={fr ? 'Supprimer' : 'Delete'}
                      aria-label={fr ? `Supprimer ${wf.title}` : `Delete ${wf.title}`}
                      disabled={busyId !== null}
                      onClick={() => void handleDelete(wf)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            {fb && (
              <div className={`wfs-row__feedback wfs-row__feedback--${fb.tone}`} role="status">
                <span>{fb.text}</span>
                {fb.threadId && (
                  <button type="button" className="wfs-act" onClick={() => openT3InSideChannel(fb.threadId!)}>
                    <ExternalLink size={13} aria-hidden="true" />
                    {fr ? 'Ouvrir le chat' : 'Open chat'}
                  </button>
                )}
              </div>
            )}

            {logsOpen && latestRun && (
              <div className="wfs-row__logs">
                <strong>
                  {fr ? 'Dernier run' : 'Latest run'} · {latestRun.status}
                  {latestRun.durationMs ? ` · ${latestRun.durationMs} ms` : ''}
                </strong>
                {latestRun.summary && <p style={{ margin: '4px 0 0' }}>{latestRun.summary}</p>}
                {(latestRun.logsTail || latestRun.outputPreview || latestRun.errorMessage) && (
                  <pre>{latestRun.logsTail ?? latestRun.outputPreview ?? latestRun.errorMessage}</pre>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
