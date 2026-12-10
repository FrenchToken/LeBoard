import { PrivateGuard, usePrivateDisplay } from '../lib/privacy';
import { privateName } from '../lib/privateName';
import { useI18n } from '../i18n';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, ExternalLink, MessageSquareText, Play, Plus, RefreshCw, RotateCw, ShieldAlert, ShieldCheck, Sparkles, Stethoscope, Wrench } from 'lucide-react';
import type { GraphRun, GraphWorkflow, WorkflowGraph } from '../../shared/workflow-graph';
import { ERROR_CATEGORY_LABEL, type WorkflowDiagnoseResponse, type WorkflowHealthEntry, type WorkflowIncident, type WorkflowRetryResponse } from '../../shared/workflow-supervisor';
import { ROUTINE_IDS, type EditableRoutineId, type RoutineDetail, type RoutineId, type RoutineRun } from '../../shared/workflow-details';
import {
  CUSTOM_WORKFLOW_TEMPLATES,
  WORKFLOW_AGENT_OPTIONS,
  type CustomWorkflow,
  type CustomWorkflowAgentId,
  type CustomWorkflowTemplate,
  type CustomWorkflowsListResponse,
} from '../../shared/custom-workflows';
import { api } from '../api';
import { Link, navigate, paths, type WorkflowTab } from '../router';
import { useResource } from '../lib/hooks';
import { usePublishPage } from '../lib/pageContext';
import { isObserver } from '../lib/uiTelemetry';
import { openT3InSideChannel } from '../lib/t3SideChannelActions';
import {
  STATUS_LABEL, shownStatus, actorText, causeText, loadGraph, dataInfo, dayText, documentKey, findWorkflow, outcomeResult, placeText, relativeTime, runWords, sharedData,
  workflowChain, workflowIO, statusGroup, attentionWorkflows, type WorkflowFilters,
} from '../lib/workflowGraph';
import { InstallBlocked } from './InstallBlocked';
import { DataMap } from './DataMap';
import { PersonalFailed, PersonalLoading } from './Personal';
import { AttentionLine, CustomWorkflowList, Dot, FilterBar, RunStrip, SkillsLine, WorkflowList, activeRepairThreadOf, dispatchSystemWorkflowRepair } from './WorkflowList';
import { TemplateIcon, WorkflowBuilderDrawer, customWorkflowFetch } from './WorkflowBuilderDrawer';
import { EDITABLE, RoutineDocumentView, RoutineReadOnlySettings, RoutineSettings, RoutineSourceList, RunRead, StageModelEditor } from './Routines';
import { openInAssistant } from './MainAgents';
import { Markdown } from './Markdown';
import { usePersonalAgents } from '../lib/personalAgents';
import { observerLock, unlessObserver } from '../lib/observerLock';

/*
 * One workflow (v5): what it is for and its status in words, its steps left to
 * right with the data between them, its runs with the document each produced,
 * then its settings, folded. No runs × steps grid: results are recorded per run,
 * not per step (Astra, 29/10).
 */

/** The graph shared by the list, the map and every workflow page (read once, 30 s cache). */
export function useWorkflowGraph() {
  const [refresh, setRefresh] = useState(0);
  const resource = useResource(`workflow-graph:${refresh}`, () => loadGraph(force => api.workflowGraph(force), refresh > 0));
  return { ...resource, refresh: () => setRefresh(n => n + 1) };
}

type StudioTab = 'all' | 'custom' | 'system' | 'attention' | 'map';

export function WorkflowGraphView({ tab, focus, only }: { tab: WorkflowTab; focus: string | null; only: string | null }) {
  const graph = useWorkflowGraph();
  if (!graph.data) return graph.error ? <PersonalFailed error={graph.error} onRetry={graph.reload} /> : <PersonalLoading />;
  return <WorkflowsHome graph={graph.data} tab={tab} focus={focus} only={only} loading={graph.loading} onRefresh={graph.refresh} />;
}

export function WorkflowsHome({
  graph: rawGraph,
  tab,
  focus,
  only,
  loading,
  onRefresh,
}: {
  graph: WorkflowGraph;
  tab: WorkflowTab;
  focus: string | null;
  only: string | null;
  loading: boolean;
  onRefresh: () => void;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const graph = usePrivateDisplay(rawGraph);

  const [skillsRefresh, setSkillsRefresh] = useState(0);
  const [customRefresh, setCustomRefresh] = useState(0);
  const [studioTab, setStudioTab] = useState<StudioTab>(tab === 'map' ? 'map' : 'all');
  const [filters, setFilters] = useState<WorkflowFilters>({ status: 'all', place: 'all' });
  const [groups, setGroups] = useState<Set<'paused' | 'other'>>(() => new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingWorkflow, setEditingWorkflow] = useState<CustomWorkflow | null>(null);
  const [initialTemplate, setInitialTemplate] = useState<CustomWorkflowTemplate | null>(null);

  const health = useResource(`workflow-health:all:${skillsRefresh}`, (_, signal) => api.workflowHealth(undefined, signal));
  const customResource = useResource<CustomWorkflowsListResponse | null>(
    `custom-workflows:${customRefresh}`,
    async (_, signal) => {
      try {
        return await customWorkflowFetch<CustomWorkflowsListResponse>('/api/custom-workflows', { signal });
      } catch {
        return null;
      }
    },
  );

  const toggleGroup = useCallback(
    (g: 'paused' | 'other') =>
      setGroups((prev) => {
        const next = new Set(prev);
        if (next.has(g)) next.delete(g);
        else next.add(g);
        return next;
      }),
    [],
  );

  const activeTab: StudioTab = tab === 'map' ? 'map' : studioTab === 'map' ? 'all' : studioTab;
  const customWorkflows = customResource.data?.workflows ?? [];
  const templates = customResource.data?.templates ?? CUSTOM_WORKFLOW_TEMPLATES;

  const metrics = useMemo(() => {
    const sysAttention = attentionWorkflows(graph);
    const sysRepairing = graph.workflows.filter((w) => {
      const thread = activeRepairThreadOf(w).threadId;
      return Boolean(thread || (w.repair?.active === true && w.repair?.worker?.state === 'started'));
    });
    const sysHealthy = graph.workflows.filter((w) => {
      const s = shownStatus(w).status;
      return s === 'ok' || s === 'scheduled';
    });

    const customHealthy = customWorkflows.filter((w) => w.enabled && (w.status === 'ok' || w.status === 'idle')).length;
    const customRepairing = customWorkflows.filter((w) => w.status === 'repairing').length;
    const customAttention = customWorkflows.filter((w) => w.status === 'failed').length;

    return {
      healthy: sysHealthy.length + customHealthy,
      repairing: sysRepairing.length + customRepairing,
      needsAttention: sysAttention.length + customAttention,
      custom: customWorkflows.length,
    };
  }, [graph, customWorkflows]);

  const observed = new Date(graph.observedAt);
  const described = graph.workflows.filter((w) => w.described).length;

  function selectTab(next: StudioTab) {
    setStudioTab(next);
    if (next === 'map') {
      navigate(paths.workflowGraph({ tab: 'map', focus, only }), { replace: true });
    } else if (tab === 'map') {
      navigate(paths.workflowGraph(), { replace: true });
    }
    if (next === 'attention') {
      setFilters((prev) => ({ ...prev, status: 'attention' }));
    } else if (filters.status === 'attention') {
      setFilters((prev) => ({ ...prev, status: 'all' }));
    }
  }

  function openNewWorkflow(tpl: CustomWorkflowTemplate | null = null) {
    if (observer) return;
    setEditingWorkflow(null);
    setInitialTemplate(tpl);
    setDrawerOpen(true);
  }

  function openEditWorkflow(wf: CustomWorkflow) {
    if (observer) return;
    setInitialTemplate(null);
    setEditingWorkflow(wf);
    setDrawerOpen(true);
  }

  function handleRefreshAll() {
    onRefresh();
    setSkillsRefresh((n) => n + 1);
    setCustomRefresh((n) => n + 1);
  }

  const failingCustom = customWorkflows.filter((w) => w.status === 'failed' || w.status === 'repairing');

  return (
    <div className="wg-page" data-testid="workflows-studio">
      <header className="wfs-head" data-guide-id="workflows-header">
        <div className="wfs-head__copy">
          <h1 className="wg-title">Workflows</h1>
          <p className="wg-sub">
            {described} workflows, {customWorkflows.length} custom, and {graph.workflows.length - described} other jobs. Status read at{' '}
            {observed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
          </p>
          <SkillsLine refresh={skillsRefresh} />
        </div>
        <div className="wfs-head__actions">
          <button
            type="button"
            data-guide-id="workflows-refresh"
            className="btn btn--secondary btn--sm"
            onClick={handleRefreshAll}
            disabled={loading}
          >
            <RefreshCw size={14} aria-hidden="true" className={loading ? 'spin' : ''} />
            {fr ? 'Actualiser' : 'Refresh'}
          </button>
          {!observer && (
            <button
              type="button"
              className="wfs-btn-primary"
              data-testid="new-workflow-btn"
              onClick={() => openNewWorkflow(null)}
            >
              <Plus size={15} aria-hidden="true" />
              {fr ? 'Nouveau workflow' : 'New Workflow'}
            </button>
          )}
        </div>
      </header>

      <InstallBlocked />

      <section className="wfs-metrics" aria-label={fr ? 'Santé des workflows' : 'Workflow health metrics'} data-testid="workflow-health-metrics">
        <button
          type="button"
          className={`wfs-metric wfs-metric--ok${activeTab === 'system' && filters.status === 'works' ? ' is-active' : ''}`}
          onClick={() => {
            setStudioTab('system');
            if (tab === 'map') navigate(paths.workflowGraph(), { replace: true });
            setFilters({ status: 'works', place: 'all' });
          }}
        >
          <span className="wfs-metric__top">
            <ShieldCheck size={14} aria-hidden="true" />
            {fr ? 'Sains' : 'Healthy'}
          </span>
          <span className="wfs-metric__val">{metrics.healthy}</span>
        </button>

        <button
          type="button"
          className="wfs-metric wfs-metric--repair"
          onClick={() => selectTab('attention')}
        >
          <span className="wfs-metric__top">
            <Wrench size={14} aria-hidden="true" />
            {fr ? 'Auto-réparation' : 'Auto-repairing'}
          </span>
          <span className="wfs-metric__val">{metrics.repairing}</span>
        </button>

        <button
          type="button"
          className={`wfs-metric wfs-metric--danger${activeTab === 'attention' ? ' is-active' : ''}`}
          onClick={() => selectTab('attention')}
        >
          <span className="wfs-metric__top">
            <ShieldAlert size={14} aria-hidden="true" />
            {fr ? 'À corriger' : 'Needs attention'}
          </span>
          <span className="wfs-metric__val">{metrics.needsAttention}</span>
        </button>

        <button
          type="button"
          className={`wfs-metric wfs-metric--custom${activeTab === 'custom' ? ' is-active' : ''}`}
          onClick={() => selectTab('custom')}
        >
          <span className="wfs-metric__top">
            <Sparkles size={14} aria-hidden="true" />
            {fr ? 'Personnalisés' : 'Custom'}
          </span>
          <span className="wfs-metric__val">{metrics.custom}</span>
        </button>
      </section>

      <nav className="wfs-tabs" aria-label="Workflows views">
        <button
          type="button"
          data-guide-id="workflows-tab-list"
          className={`wfs-tab${activeTab === 'all' ? ' is-on' : ''}`}
          aria-current={activeTab === 'all' ? 'page' : undefined}
          onClick={() => selectTab('all')}
        >
          {fr ? 'Tous' : 'All'}
          <span className="wfs-tab__badge">{graph.workflows.length + customWorkflows.length}</span>
        </button>
        <button
          type="button"
          data-testid="workflows-tab-custom"
          className={`wfs-tab${activeTab === 'custom' ? ' is-on' : ''}`}
          aria-current={activeTab === 'custom' ? 'page' : undefined}
          onClick={() => selectTab('custom')}
        >
          {fr ? 'Personnalisés & Modèles' : 'Custom & Templates'}
          <span className="wfs-tab__badge">{customWorkflows.length}</span>
        </button>
        <button
          type="button"
          data-testid="workflows-tab-system"
          className={`wfs-tab${activeTab === 'system' ? ' is-on' : ''}`}
          aria-current={activeTab === 'system' ? 'page' : undefined}
          onClick={() => selectTab('system')}
        >
          {fr ? 'Routines système' : 'System Routines'}
          <span className="wfs-tab__badge">{graph.workflows.length}</span>
        </button>
        <button
          type="button"
          data-testid="workflows-tab-attention"
          className={`wfs-tab${activeTab === 'attention' ? ' is-on' : ''}`}
          aria-current={activeTab === 'attention' ? 'page' : undefined}
          onClick={() => selectTab('attention')}
        >
          {fr ? 'À corriger' : 'Needs Attention'}
          <span className={`wfs-tab__badge${metrics.needsAttention > 0 ? ' wfs-tab__badge--danger' : ''}`}>
            {metrics.needsAttention}
          </span>
        </button>
        <Link
          to={paths.workflowGraph({ tab: 'map' })}
          replace
          data-guide-id="workflows-tab-map"
          className={`wfs-tab${activeTab === 'map' ? ' is-on' : ''}`}
          aria-current={activeTab === 'map' ? 'page' : undefined}
        >
          {fr ? 'Carte des données' : 'Data Map'}
        </Link>
      </nav>

      <main className="wg-main">
        <AttentionLine graph={graph} />

        {health.data &&
        (health.data.summary.openIncidents > 0 ||
          health.data.summary.overallSuccessRate !== null ||
          health.data.summary.staleLocksReaped > 0) ? (
          <section className="wg-health-bar" aria-label="Workflow supervisor health" data-testid="workflow-health-bar">
            <div className="wg-health-bar__stats">
              {health.data.summary.overallSuccessRate !== null ? (
                <span>
                  <strong>{health.data.summary.overallSuccessRate}%</strong> success rate
                </span>
              ) : null}
              {health.data.summary.avgMttrMs !== null ? (
                <span>
                  <strong>
                    {health.data.summary.avgMttrMs < 60_000
                      ? `${Math.max(1, Math.round(health.data.summary.avgMttrMs / 1000))}s`
                      : `${Math.round(health.data.summary.avgMttrMs / 60_000)}m`}
                  </strong>{' '}
                  avg MTTR
                </span>
              ) : null}
              <span>
                <strong>{health.data.summary.activeLocks}</strong> active lease{health.data.summary.activeLocks === 1 ? '' : 's'}
              </span>
              {health.data.summary.staleLocksReaped > 0 ? (
                <span>
                  <strong>{health.data.summary.staleLocksReaped}</strong> stale lock
                  {health.data.summary.staleLocksReaped === 1 ? '' : 's'} auto-reaped
                </span>
              ) : null}
              {health.data.summary.openIncidents > 0 ? (
                <span className="wg-health-bar__alert">
                  <ShieldAlert size={14} aria-hidden="true" />
                  <strong>{health.data.summary.openIncidents}</strong> active incident
                  {health.data.summary.openIncidents === 1 ? '' : 's'}
                </span>
              ) : null}
            </div>
            {health.data.incidents
              .filter((i) => i.status !== 'resolved' && i.status !== 'fallback_succeeded')
              .slice(0, 3)
              .map((inc) => (
                <div key={inc.id} className="wg-health-bar__inc">
                  <span className={`wp-cat wp-cat--${inc.category}`}>{ERROR_CATEGORY_LABEL[inc.category]}</span>
                  <Link to={paths.workflows(inc.workflowId)} className="wg-textlink">
                    {inc.workflowId}
                  </Link>
                  <span className="wg-health-bar__msg">{inc.blockerNotice ?? inc.errorMessage}</span>
                </div>
              ))}
          </section>
        ) : null}

        {activeTab === 'map' ? (
          <DataMap
            graph={graph}
            focus={focus}
            only={only}
            onFocus={(id) => navigate(paths.workflowGraph({ tab: 'map', focus: id, only }), { replace: true })}
            onOnly={(id) => navigate(paths.workflowGraph({ tab: 'map', focus: id, only: id }), { replace: true })}
          />
        ) : activeTab === 'custom' ? (
          <>
            <div className="wfs-section-head">
              <h2>{fr ? 'Modèles prêts à l’emploi' : '1-Click Templates'}</h2>
              <p>
                {fr
                  ? 'Choisis un modèle, ajuste ton agent, et active l’auto-debug en un clic.'
                  : 'Pick a template, pick your agent, and enable auto-debug in one click.'}
              </p>
            </div>
            <div className="wfs-templates-grid" data-testid="workflow-templates-grid">
              {templates.map((tpl) => (
                <article key={tpl.id} className="wfs-tpl-card">
                  <div className="wfs-tpl-card__head">
                    <span className="wfs-tpl-card__icon">
                      <TemplateIcon icon={tpl.icon} size={16} />
                    </span>
                    <span className="wfs-pill">{fr ? tpl.cadenceLabel.fr : tpl.cadenceLabel.en}</span>
                  </div>
                  <h3 className="wfs-tpl-card__title">{fr ? tpl.title.fr : tpl.title.en}</h3>
                  <p className="wfs-tpl-card__desc">{fr ? tpl.purpose.fr : tpl.purpose.en}</p>
                  <div className="wfs-tpl-card__foot">
                    <span className="wfs-pill wfs-pill--live">
                      <ShieldCheck size={12} aria-hidden="true" />
                      {fr ? 'Auto-debug ON' : 'Auto-debug ON'}
                    </span>
                    {!observer && (
                      <button
                        type="button"
                        className="wfs-act"
                        data-testid={`use-template-${tpl.id}`}
                        onClick={() => openNewWorkflow(tpl)}
                      >
                        <Plus size={13} aria-hidden="true" />
                        {fr ? 'Utiliser' : 'Use template'}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>

            <div className="wfs-section-head">
              <h2>{fr ? 'Tes workflows personnalisés' : 'Your Custom Workflows'}</h2>
              <p>
                {customWorkflows.length} {fr ? 'enregistrés' : 'saved'}
              </p>
            </div>
            <CustomWorkflowList
              workflows={customWorkflows}
              onEdit={openEditWorkflow}
              onChanged={() => setCustomRefresh((n) => n + 1)}
            />
          </>
        ) : (
          <>
            {activeTab === 'all' && customWorkflows.length > 0 && (
              <section style={{ marginBottom: 20 }} aria-label={fr ? 'Workflows personnalisés' : 'Custom workflows'}>
                <div className="wfs-section-head">
                  <h2>{fr ? 'Workflows personnalisés' : 'Custom Workflows'}</h2>
                  <button type="button" className="wg-textlink" onClick={() => selectTab('custom')}>
                    {fr ? 'Voir les 5 modèles' : 'Browse 5 templates'}
                  </button>
                </div>
                <CustomWorkflowList
                  workflows={customWorkflows}
                  onEdit={openEditWorkflow}
                  onChanged={() => setCustomRefresh((n) => n + 1)}
                />
              </section>
            )}

            {activeTab === 'attention' && failingCustom.length > 0 && (
              <section style={{ marginBottom: 20 }} aria-label={fr ? 'Workflows personnalisés à corriger' : 'Custom workflows needing attention'}>
                <div className="wfs-section-head">
                  <h2>{fr ? 'Workflows personnalisés à corriger' : 'Custom workflows needing attention'}</h2>
                </div>
                <CustomWorkflowList
                  workflows={failingCustom}
                  onEdit={openEditWorkflow}
                  onChanged={() => setCustomRefresh((n) => n + 1)}
                />
              </section>
            )}

            {activeTab !== 'attention' && <FilterBar graph={graph} filters={filters} onChange={setFilters} />}

            <WorkflowList
              graph={graph}
              filters={activeTab === 'attention' ? { status: 'attention', place: 'all' } : filters}
              groups={groups}
              onToggleGroup={toggleGroup}
              onRefreshGraph={handleRefreshAll}
            />

            <details className="wg-coverage" open={graph.registryErrors.length > 0}>
              <summary>
                {graph.coverage[0]}
                {graph.registryErrors.length
                  ? ` ${graph.registryErrors.length} workflow file${graph.registryErrors.length > 1 ? 's' : ''} not read.`
                  : ''}
              </summary>
              {graph.coverage.slice(1).map((c) => (
                <p key={c}>{c}</p>
              ))}
              {graph.registryErrors.map((e) => (
                <p key={e} className="wg-coverage__error">
                  Workflow file not read: {e}
                </p>
              ))}
            </details>
          </>
        )}
      </main>

      <WorkflowBuilderDrawer
        open={drawerOpen}
        editing={editingWorkflow}
        initialTemplate={initialTemplate}
        onClose={() => {
          setDrawerOpen(false);
          setEditingWorkflow(null);
          setInitialTemplate(null);
        }}
        onSaved={() => {
          setCustomRefresh((n) => n + 1);
          onRefresh();
        }}
      />
    </div>
  );
}

export function WorkflowPageView({ id, document }: { id: string; document: string | null }) {
  const graph = useWorkflowGraph();
  if (!graph.data) return graph.error ? <PersonalFailed error={graph.error} onRetry={graph.reload} /> : <PersonalLoading />;
  const workflow = findWorkflow(graph.data, id);
  if (!workflow) return (
    <div className="wg-page"><div className="wp">
      <Link to={paths.workflowGraph()} className="wp-back"><ArrowLeft size={14} aria-hidden="true" />All workflows</Link>
      <p className="wg-empty">No workflow called “{id}” was found.</p>
    </div></div>
  );
  return <PrivateGuard fields={[workflow]}><WorkflowPage graph={graph.data} workflow={workflow} document={document} onRefreshGraph={graph.refresh} /></PrivateGuard>;
}

const isRoutine = (id: string | null): id is RoutineId => !!id && (ROUTINE_IDS as readonly string[]).includes(id);

export function WorkflowPage({ graph, workflow, document, detail: given, onRefreshGraph }: { graph: WorkflowGraph; workflow: GraphWorkflow; document: string | null; detail?: RoutineDetail | null; onRefreshGraph?: () => void }) {
  const { locale, t } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const [actionBusy, setActionBusy] = useState<'run' | 'fix' | null>(null);
  const [actionNotice, setActionNotice] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string; threadId?: string | null } | null>(null);
  const [liveThreadId, setLiveThreadId] = useState<string | null>(null);
  const routineId = isRoutine(workflow.routineId) ? workflow.routineId : null;
  // Per-workflow detail (runs with documents, settings) is read only here, never for the list.
  const loaded = useResource(routineId && given === undefined ? `routine:${routineId}` : null, (_, signal) => api.routineDetail(routineId!, signal));
  const rawDetail = given !== undefined ? given : loaded.data;
  const detail = rawDetail?.text ? { ...rawDetail, ...rawDetail.text[locale] } : rawDetail;
  usePublishPage({ kind: 'workflows', workflowId: workflow.id }, workflow.title);
  const shown = shownStatus(workflow, t.routines), showReason = workflow.reason && workflow.status !== 'ok';
  const needsFix = statusGroup(workflow.status) === 'attention' || shown.attention || workflow.runs?.[0]?.result === 'partial' || workflow.status === 'failed' || workflow.status === 'missing';
  const repairInfo = activeRepairThreadOf(workflow);
  const activeThreadId = liveThreadId ?? repairInfo.threadId;
  // A role is named by the registry, or by the routine found on this machine.
  const role = [workflow.id, workflow.routineId].find((id): id is 'coach' | 'tutor' => id === 'coach' || id === 'tutor') ?? null;

  async function handleRunNow() {
    if (observer || actionBusy) return;
    setActionBusy('run');
    setActionNotice(null);
    try {
      const res = await fetch(`/api/workflows/${encodeURIComponent(workflow.id)}/run`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
        credentials: 'same-origin',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as { outcome?: string; message?: string };
        setActionNotice({ tone: 'ok', text: data.outcome ?? data.message ?? (fr ? 'Exécution lancée.' : 'Run triggered.') });
        onRefreshGraph?.();
      } else {
        const retry = await api.workflowRetry(workflow.id);
        setActionNotice({ tone: retry.ok ? 'ok' : 'warn', text: retry.outcome });
        onRefreshGraph?.();
      }
    } catch (error) {
      setActionNotice({ tone: 'err', text: error instanceof Error ? error.message : 'Run failed.' });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleFixWithAgent() {
    if (observer || actionBusy) return;
    setActionBusy('fix');
    setActionNotice(null);
    try {
      const result = await dispatchSystemWorkflowRepair(workflow);
      if (result.threadId) setLiveThreadId(result.threadId);
      setActionNotice({ tone: result.tone, text: result.message, threadId: result.threadId });
      onRefreshGraph?.();
    } catch (error) {
      setActionNotice({ tone: 'err', text: error instanceof Error ? error.message : 'Could not dispatch repair agent.' });
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <div className="wg-page">
      <div className="wp">
        <Link to={paths.workflowGraph()} className="wp-back"><ArrowLeft size={14} aria-hidden="true" />All workflows</Link>
        <header className="wp-head">
          <h1 className="wg-title">{workflow.title}</h1>
          <p className="wp-purpose">{workflow.purpose}</p>
          <dl className="wp-facts">
            <div><dt>Status</dt><dd><span className={`wg-state wg-state--${shown.status}`}><Dot status={shown.status} />{activeThreadId ? (fr ? 'Auto-réparation' : 'Auto-repairing') : shown.label}</span>
              {workflow.repair ? <span className="wp-reason">{shown.reason}</span> : null}
              {/* #610: when he must act, only the plain sentence and the hand-off state show; the raw cause is folded for agents. */}
              {workflow.repair?.state === 'needs-owner' ? <>
                {workflow.repair.cardId ? <Link to={paths.inbox(workflow.repair.cardId)} className="wg-textlink wp-card-link">{t.routines.openCard}</Link> : null}
                {workflow.repair.technical ? <details className="wp-technical"><summary>{t.routines.technicalDetails}</summary><pre>{workflow.repair.technical}</pre></details> : null}
              </> : <>
                {workflow.repair && workflow.repair.text !== shown.reason ? <span className="wp-reason">{workflow.repair.text}</span> : null}
                {showReason ? <span className="wp-reason">{workflow.repair ? 'Failure: ' : ''}{workflow.reason}</span> : null}
              </>}
              {workflow.enabled === false && workflow.status === 'not-built' ? <span className="wp-reason">{shown.reason}</span> : null}</dd></div>
            <div><dt>When</dt><dd>{workflow.trigger ?? 'No schedule read'}</dd></div>
            <div><dt>Runs on</dt><dd>{placeText(workflow)}</dd></div>
            <div><dt>Last 7 runs</dt><dd><RunStrip runs={workflow.runs} /></dd></div>
          </dl>
          <div className="wp-studio-bar">
            {activeThreadId ? (
              <button type="button" className="wfs-act--repair-live" onClick={() => openT3InSideChannel(activeThreadId)}>
                <ExternalLink size={13} aria-hidden="true" />
                {fr ? `Auto-réparation (${repairInfo.agentLabel ?? 'Agent'}) → Ouvrir le chat` : `Auto-repairing (${repairInfo.agentLabel ?? 'Agent'}) → Open chat`}
              </button>
            ) : null}
            {!observer && needsFix ? (
              <button type="button" className="wfs-act wfs-act--fix" data-testid="workflow-page-fix-btn" disabled={actionBusy !== null} onClick={() => void handleFixWithAgent()}>
                <Wrench size={14} aria-hidden="true" />
                {actionBusy === 'fix' ? (fr ? 'Envoi à l’agent…' : 'Dispatching…') : fr ? 'Corriger avec un agent' : 'Fix with agent'}
              </button>
            ) : null}
            {!observer ? (
              <button type="button" className="wfs-act" data-testid="workflow-page-run-btn" disabled={actionBusy !== null} onClick={() => void handleRunNow()}>
                <Play size={14} aria-hidden="true" />
                {actionBusy === 'run' ? (fr ? 'Lancement…' : 'Running…') : fr ? 'Lancer maintenant' : 'Run now'}
              </button>
            ) : null}
            {role
              ? <button type="button" className="btn btn--secondary btn--sm" onClick={() => openInAssistant(role)}><MessageSquareText size={14} aria-hidden="true" />Talk to the {workflow.title}</button> : null}
          </div>
          {actionNotice ? (
            <div className={`wfs-row__feedback wfs-row__feedback--${actionNotice.tone}`} style={{ margin: '10px 0 0' }} role="status">
              <span>{actionNotice.text}</span>
              {actionNotice.threadId ? (
                <button type="button" className="wfs-act" onClick={() => openT3InSideChannel(actionNotice.threadId!)}>
                  <ExternalLink size={13} aria-hidden="true" />{fr ? 'Ouvrir le chat' : 'Open chat'}
                </button>
              ) : null}
            </div>
          ) : null}
        </header>
        <Steps graph={graph} workflow={workflow} />
        <SupervisorHealthPanel workflow={workflow} onRefreshGraph={onRefreshGraph} />
        {role ? <WakeDecisions role={role} /> : null}
        <PrivateGuard fields={[detail]}><Runs workflow={workflow} routineId={routineId} detail={detail ?? null} loading={!!routineId && !detail && loaded.loading} document={document} /></PrivateGuard>
        <PrivateGuard fields={[detail]}><Settings workflow={workflow} models={[...new Set(graph.steps.filter(st => st.workflowId === workflow.id && st.model).map(st => st.model!))]} routineId={routineId} detail={detail ?? null} onChanged={loaded.reload} /></PrivateGuard>
      </div>
    </div>
  );
}

function formatMttr(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms < 1_000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

/**
 * Live persisted supervisor health, active lock lease, incidents, and 1-click Auto-diagnose / Retry.
 * Read-only diagnosis never mutates main; incidents carry structured bundles & receipts.
 */
function SupervisorHealthPanel({ workflow, onRefreshGraph }: { workflow: GraphWorkflow; onRefreshGraph?: () => void }) {
  const { locale, t } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const [reloadTick, setReloadTick] = useState(0);
  const health = useResource(`workflow-health:${workflow.id}:${reloadTick}`, (_, signal) =>
    api.workflowHealth({ workflowId: workflow.id }, signal),
  );
  const [busy, setBusy] = useState<'diagnose' | 'retry' | 'autorepair' | string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [lastDiag, setLastDiag] = useState<WorkflowDiagnoseResponse | null>(null);
  const [autoRepair, setAutoRepair] = useState(true);
  const [repairAgentId, setRepairAgentId] = useState<CustomWorkflowAgentId>('claude-opus');

  const handleToggleAutoRepair = async (nextEnabled: boolean, nextAgent: CustomWorkflowAgentId) => {
    if (observer || busy) return;
    setAutoRepair(nextEnabled);
    setRepairAgentId(nextAgent);
    setBusy('autorepair');
    try {
      const opt = WORKFLOW_AGENT_OPTIONS.find((a) => a.id === nextAgent);
      await fetch(`/api/workflows/${encodeURIComponent(workflow.id)}/auto-repair`, {
        method: 'PATCH',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
        credentials: 'same-origin',
        body: JSON.stringify({
          enabled: nextEnabled,
          provider: opt?.t3Provider ?? opt?.provider ?? 'claude',
          model: opt?.model ?? 'claude-opus-5-5',
        }),
      });
      setNotice({
        tone: 'ok',
        text: nextEnabled
          ? fr ? `Auto-debug activé (${opt?.label ?? 'Agent'}).` : `Auto-debug enabled (${opt?.label ?? 'Agent'}).`
          : fr ? 'Auto-debug désactivé pour ce workflow.' : 'Auto-debug paused for this workflow.',
      });
    } catch {
      // keep local preference smoothly even if Track 1 route isn't mounted yet
    } finally {
      setBusy(null);
    }
  };

  const entry: WorkflowHealthEntry | null = health.data?.workflows.find(w => w.workflowId === workflow.id) ?? health.data?.workflows[0] ?? null;
  const incidents: WorkflowIncident[] = entry?.recentIncidents ?? health.data?.incidents ?? [];

  const handleDiagnose = async () => {
    setBusy('diagnose');
    setNotice(null);
    try {
      const res = await api.workflowDiagnose(workflow.id, workflow.reason && workflow.status !== 'ok' ? { reason: workflow.reason } : undefined);
      setLastDiag(res);
      setNotice({
        tone: res.staleLocksReaped > 0 ? 'warn' : 'ok',
        text: `${res.receipt.summary}${res.staleLocksReaped > 0 ? ` Reaped ${res.staleLocksReaped} stale lock(s).` : ''}`,
      });
      setReloadTick(n => n + 1);
      onRefreshGraph?.();
    } catch (error) {
      setNotice({ tone: 'err', text: error instanceof Error ? error.message : 'Auto-diagnose failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleRetry = async () => {
    setBusy('retry');
    setNotice(null);
    try {
      const res: WorkflowRetryResponse = await api.workflowRetry(workflow.id);
      setNotice({
        tone: res.ok ? 'ok' : 'warn',
        text: `${res.reapedStaleLock ? 'Reaped stale lock. ' : ''}${res.outcome}`,
      });
      setReloadTick(n => n + 1);
      onRefreshGraph?.();
    } catch (error) {
      setNotice({ tone: 'err', text: error instanceof Error ? error.message : 'Retry failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleResolve = async (incidentId: string) => {
    setBusy(incidentId);
    setNotice(null);
    try {
      await api.workflowResolveIncident(incidentId);
      setNotice({ tone: 'ok', text: 'Incident marked resolved.' });
      setReloadTick(n => n + 1);
      onRefreshGraph?.();
    } catch (error) {
      setNotice({ tone: 'err', text: error instanceof Error ? error.message : 'Could not resolve incident.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="wp-section wp-health" aria-label="Self-healing & reliability">
      <div className="wp-health__head">
        <h2 className="wp-h">Reliability &amp; self-healing</h2>
        <div className="wp-health__actions">
          <button type="button" className="btn btn--secondary btn--sm" {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(handleDiagnose)} disabled={busy !== null} data-testid="workflow-diagnose-btn">
            <Stethoscope size={14} aria-hidden="true" />{busy === 'diagnose' ? 'Diagnosing…' : 'Auto-diagnose'}
          </button>
          <button type="button" className="btn btn--primary btn--sm" {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(handleRetry)} disabled={busy !== null} data-testid="workflow-retry-btn">
            <RotateCw size={14} aria-hidden="true" className={busy === 'retry' ? 'spin' : ''} />{busy === 'retry' ? 'Retrying…' : 'Retry now'}
          </button>
        </div>
      </div>

      {notice ? <p className={`wp-health__notice wp-health__notice--${notice.tone}`} role="status">{notice.text}</p> : null}

      {!observer ? (
        <div className="wp-autorepair-inline" data-testid="workflow-page-autorepair">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 550 }}>
            <ShieldCheck size={15} aria-hidden="true" />
            {fr ? 'Auto-debug automatique dès qu’un bug survient' : 'Auto-debug on bug (hand off errors + logs to agent)'}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {autoRepair && (
              <select
                aria-label={fr ? 'Agent de réparation' : 'Repair agent'}
                value={repairAgentId}
                onChange={(e) => void handleToggleAutoRepair(autoRepair, e.target.value as CustomWorkflowAgentId)}
                style={{ padding: '4px 8px', borderRadius: 'var(--r-sm)', border: '1px solid var(--line-2)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13 }}
              >
                {WORKFLOW_AGENT_OPTIONS.filter((a) => a.role === null).map((opt) => (
                  <option key={opt.id} value={opt.id}>{opt.label}</option>
                ))}
              </select>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={autoRepair}
              className={`wfs-switch${autoRepair ? ' is-on' : ''}`}
              disabled={busy !== null}
              onClick={() => void handleToggleAutoRepair(!autoRepair, repairAgentId)}
              aria-label={fr ? 'Basculer l’auto-debug' : 'Toggle auto-debug'}
            >
              <span className="wfs-switch__knob" />
            </button>
          </span>
        </div>
      ) : null}

      {entry ? (
        <dl className="wp-health__metrics">
          <div><dt>Success rate</dt><dd>{entry.successRate !== null ? `${entry.successRate}%` : '—'}{entry.totalRuns > 0 ? <span className="wp-health__sub"> ({entry.succeededRuns + entry.recoveredRuns}/{entry.totalRuns})</span> : null}</dd></div>
          <div><dt>MTTR</dt><dd>{formatMttr(entry.mttrMs)}</dd></div>
          <div><dt>Active lease</dt><dd>{entry.activeLock ? (entry.activeLock.stale ? 'Stale (pending reap)' : `Held · PID ${entry.activeLock.ownerPid}`) : 'Free'}</dd></div>
          <div><dt>Stale locks reaped</dt><dd>{entry.staleLocksReaped}</dd></div>
        </dl>
      ) : null}

      <PrivateGuard fields={[incidents, lastDiag]}>
        {lastDiag && !incidents.some(i => i.repairReceipt?.id === lastDiag.receipt.id) ? (
          <div className="wp-incident wp-incident--receipt">
            <div className="wp-incident__head">
              <span className="wp-cat">Diagnostic receipt</span>
              <span className="wp-incident__meta">{lastDiag.receipt.mode} · {lastDiag.receipt.engine}</span>
            </div>
            <p className="wp-incident__msg">{lastDiag.receipt.summary}</p>
            <p className="wp-incident__fix">Next step: {lastDiag.receipt.suggestedPatchPlan}</p>
          </div>
        ) : null}

        {incidents.length > 0 ? (
          <ul className="wp-incidents">
            {incidents.map(inc => {
              const open = inc.status !== 'resolved' && inc.status !== 'fallback_succeeded';
              return (
                <li key={inc.id} className={`wp-incident wp-incident--${inc.status}`}>
                  <div className="wp-incident__head">
                    <span className={`wp-cat wp-cat--${inc.category}`}>{ERROR_CATEGORY_LABEL[inc.category]}</span>
                    <span className="wp-incident__code">{inc.errorCode}</span>
                    <span className="wp-incident__meta">{inc.status.replace('_', ' ')} · {relativeTime(inc.updatedAt)}{inc.mttrMs !== null ? ` · MTTR ${formatMttr(inc.mttrMs)}` : ''}</span>
                    {open ? (
                      <button type="button" className="btn btn--ghost btn--sm wp-incident__resolve" {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(() => void handleResolve(inc.id))} disabled={busy !== null}>
                        <CheckCircle2 size={13} aria-hidden="true" />Resolve
                      </button>
                    ) : null}
                  </div>
                  {inc.blockerNotice ? (
                    <p className="wp-incident__blocker"><ShieldAlert size={14} aria-hidden="true" />{inc.blockerNotice}</p>
                  ) : (
                    <p className="wp-incident__msg">{inc.errorMessage}</p>
                  )}
                  {inc.fallbackProvider ? (
                    <p className="wp-incident__fallback">Recovered via fallback: {inc.fallbackProvider}{inc.fallbackModel ? ` (${inc.fallbackModel})` : ''}</p>
                  ) : null}
                  <details className="wp-technical">
                    <summary>Diagnostic bundle &amp; repair receipt ({inc.diagnosticBundle.stage})</summary>
                    <pre>{JSON.stringify({
                      stage: inc.diagnosticBundle.stage,
                      command: inc.diagnosticBundle.command,
                      inputFingerprint: inc.diagnosticBundle.inputFingerprint,
                      suggestedFix: inc.diagnosticBundle.suggestedFix,
                      stderrTail: inc.diagnosticBundle.stderrTail,
                      repairReceipt: inc.repairReceipt,
                    }, null, 2)}</pre>
                  </details>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="wp-quiet">No supervisor incidents recorded for this workflow.</p>
        )}
      </PrivateGuard>
    </section>
  );
}

/** Why it woke, or did not: each signal of the last 24 hours, with the reason the triage agent gave. */
function WakeDecisions({ role }: { role: 'coach' | 'tutor' }) {
  const { agents } = usePersonalAgents();
  const recent = agents?.find(item => item.role === role)?.filter?.recent ?? [];
  return (
    <section className="wp-section" aria-label="Wake decisions">
      <h2 className="wp-h">Wake decisions</h2>
      {recent.length ? (
        <ul className="wp-wakes">
          {recent.map((row, index) => (
            <li key={`${row.at}${index}`} className="wp-wake">
              <span className="wp-wake__when">{relativeTime(row.at)}</span>
              <span className={`wp-wake__verdict${row.wake ? ' is-wake' : ''}`}>{row.wake ? 'Woke' : 'Skipped'}</span>
              <span className="wp-wake__why">{privateName(row.reason)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="wp-quiet">No signal in the last 24 hours.</p>}
      <p className="wp-hint">A copy of this agent with no conversation reads each signal and decides. It tells you nothing and changes no plan.</p>
    </section>
  );
}

function Pill({ graph, name, shared }: { graph: WorkflowGraph; name: string; shared: Set<string> }) {
  const info = dataInfo(graph, name);
  const tip = [info.what, info.example ? `Example: ${info.example}` : ''].filter(Boolean).join('\n') || undefined;
  return shared.has(info.label)
    ? <Link to={paths.workflowGraph({ tab: 'map', focus: 'data:' + info.label })} className="wg-pill wg-pill--shared" title={tip}>{info.label}</Link>
    : <span className="wg-pill" title={tip}>{info.label}</span>;
}

function Steps({ graph, workflow }: { graph: WorkflowGraph; workflow: GraphWorkflow }) {
  const items = workflowChain(graph, workflow.id), io = workflowIO(graph, workflow.id);
  const names = [...io.uses, ...io.makes, ...items.flatMap(item => item.kind === 'data' ? item.names : [])];
  return <PrivateGuard fields={[items, names.map(name => dataInfo(graph, name))]}><StepsContent graph={graph} workflow={workflow} /></PrivateGuard>;
}

function StepsContent({ graph, workflow }: { graph: WorkflowGraph; workflow: GraphWorkflow }) {
  const { t } = useI18n();
  const items = workflowChain(graph, workflow.id), io = workflowIO(graph, workflow.id);
  const shared = new Set(sharedData(graph).map(d => d.label));
  const pills = (names: string[]) => names.map(n => <Pill key={n} graph={graph} name={n} shared={shared} />);
  let index = 0;
  return (
    <section className="wp-section" aria-label="Steps">
      <h2 className="wp-h">Steps</h2>
      {io.uses.length ? <p className="wp-io"><span className="wp-io__label">Starts from</span>{pills(io.uses)}</p> : null}
      <ol className="wp-chain">
        {items.map((item, i) => item.kind === 'step' ? (
          <li key={item.step.id} className="wp-step" data-status={item.step.status}>
            <span className="wp-step__n">{++index}</span>
            <span className="wp-step__title">{item.step.title}</span>
            <span className="wp-step__who">{actorText(item.step.actor)}{item.step.status === 'not-built' ? ` · ${workflow.enabled === false ? t.routines.offByDefault : 'not built yet'}` : ''}</span>
            {item.step.does && item.step.does !== workflow.purpose ? <span className="wp-step__does">{item.step.does}</span> : null}
          </li>
        ) : (
          <li key={`d${i}`} className="wp-flow" aria-label={item.names.length ? `passes ${item.names.map(n => dataInfo(graph, n).label).join(', ')}` : 'then'}>
            <ArrowRight size={16} aria-hidden="true" className="wp-flow__arrow" />
            {item.names.length ? <span className="wp-flow__pills">{pills(item.names)}</span> : null}
          </li>
        ))}
      </ol>
      {io.makes.length ? <p className="wp-io"><span className="wp-io__label">Produces</span>{pills(io.makes)}</p> : null}
      <p className="wp-hint">Hover a data name to read what it is. A name with a solid border is shared with other workflows: click it to see them on the data map.</p>
    </section>
  );
}

/** A document the address names (`?document=`) that no listed run produced, e.g. a Reader batch: shown on its own. */
export function strayDocument(rows: { documentId: string | null }[], document: string | null): string | null {
  return document && !rows.some(r => r.documentId === document) ? document : null;
}

/** One document by its key, read through the routine's document API; a hidden or private one is "not available". */
export function DocumentPanel({ routineId, documentId }: { routineId: RoutineId; documentId: string }) {
  const doc = useResource(`routine-doc:${routineId}:${documentId}`, (_, signal) => api.routineDocument(routineId, documentId, signal));
  return <DocumentPanelView doc={doc.data} failed={!!doc.error} />;
}
export function DocumentPanelView({ doc, failed }: { doc: { title: string; markdown: string; redacted: boolean; truncated: boolean } | null; failed: boolean }) {
  return (
    <PrivateGuard fields={[doc]}><section className="wp-doc" aria-label={doc?.title ?? 'Document'}>
      {doc ? <>
        <h3 className="wp-h3">{doc.title}</h3>
        <Markdown text={doc.markdown} className="md" />
        {doc.redacted || doc.truncated ? <p className="wp-quiet">Some parts are hidden or cut.</p> : null}
      </> : <p className="wp-quiet">{failed ? 'This document is not available.' : 'Reading the document…'}</p>}
    </section></PrivateGuard>
  );
}

/** The open run: the one clicked, else the one whose document the address names (`?document=`), else none. */
export function openRunId(rows: { id: string; documentId: string | null }[], chosen: string | null | undefined, document: string | null): string | null {
  if (chosen !== undefined) return chosen;
  return document ? rows.find(r => r.documentId === document)?.id ?? null : null;
}

interface RunRow { id: string; at: string | null; run: GraphRun; cause: string | null; minutes: number | null; documentId: string | null; raw: RoutineRun | null }

function Runs({ workflow, routineId, detail, loading, document }: { workflow: GraphWorkflow; routineId: RoutineId | null; detail: RoutineDetail | null; loading: boolean; document: string | null }) {
  const rows: RunRow[] = detail
    ? detail.runs.map(r => {
      const documentId = documentKey(r.output?.href);
      const at = r.finishedAt ?? r.startedAt ?? r.id.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
      return { id: r.id, at, run: { at, result: outcomeResult(r.outcome), document: documentId !== null }, cause: causeText(r.cause),
        minutes: r.startedAt && r.finishedAt ? Math.max(1, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 60_000)) : null, documentId, raw: r };
    })
    : workflow.runs.map((run, i) => ({ id: String(i), at: run.at, run, cause: null, minutes: null, documentId: null, raw: null }));
  // `undefined`: no click yet, so the run named by `?document=` is open, even when the runs arrive after the first render.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  useEffect(() => { setChosen(undefined); }, [document]);
  const open = openRunId(rows, chosen, document);
  const setOpen = setChosen;
  const labels = new Map((detail?.sources.items ?? []).map(s => [s.id, s.label]));
  return (
    <section className="wp-section" aria-label="Runs">
      <h2 className="wp-h">Runs</h2>
      {routineId && detail && strayDocument(rows, document) ? <DocumentPanel routineId={routineId} documentId={document!} /> : null}
      {loading ? <p className="wp-quiet">Reading the runs…</p> : rows.length === 0 ? <p className="wp-quiet">No run seen yet.</p> : (
        <ul className="wp-runs">
          {rows.map(r => {
            const result = r.run.result, isOpen = open === r.id, openable = !!routineId && (r.documentId !== null || r.raw?.read != null);
            const rel = r.at && r.at.length > 10 ? relativeTime(r.at) : null;
            return (
              <li key={r.id} className={`wp-run${isOpen ? ' is-open' : ''}`}>
                <div className="wp-run__row">
                  <span className={`wg-sq wg-sq--${result === 'ok' ? 'ok' : result === 'failed' ? 'failed' : result === 'unrecorded' ? 'hollow' : result === 'running' ? 'running' : 'amber'}`} aria-hidden="true" />
                  <span className="wp-run__when" title={r.at ?? undefined}>{dayText(r.at)}{rel ? <span className="wp-run__rel"> · {rel}</span> : null}</span>
                  <span className="wp-run__result">{runWords(r.run)}{r.minutes ? ` · ${r.minutes} min` : ''}</span>
                  {openable ? <button type="button" className="btn btn--ghost btn--sm wp-run__open" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)}>
                    {r.documentId ? 'Open document' : 'What it read'}<ChevronRight size={14} aria-hidden="true" className="wp-run__chev" /></button> : null}
                </div>
                {r.cause && result !== 'ok' ? <p className="wp-run__cause">{r.cause}</p> : null}
                {isOpen && routineId ? <div className="wp-run__detail">
                  {r.raw?.read ? <RunRead read={r.raw.read} labels={labels} /> : null}
                  {r.documentId ? <RoutineDocumentView id={routineId} documentId={r.documentId} /> : null}
                </div> : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Settings({ workflow, models, routineId, detail, onChanged }: { workflow: GraphWorkflow; models: string[]; routineId: RoutineId | null; detail: RoutineDetail | null; onChanged: () => void }) {
  const editableStages = routineId && EDITABLE.includes(routineId as EditableRoutineId) ? (detail?.stages ?? []).filter(s => s.settings.editable) : [];
  return (
    <details className="wp-section wp-settings">
      <summary className="wp-h">Settings</summary>
      <dl className="wp-facts">
        <div><dt>Schedule</dt><dd>{workflow.trigger ?? 'No schedule read'}{detail?.schedule.nextAt ? ` · next ${dayText(detail.schedule.nextAt)}` : ''}</dd></div>
        {models.length ? <div><dt>Models</dt><dd>{models.join(', ')}</dd></div> : null}
      </dl>
      {!routineId ? <p className="wp-quiet">This workflow is not a Board routine: change it where it lives ({placeText(workflow)}).</p> : !detail ? <p className="wp-quiet">Reading the settings…</p> : <>
        {detail.settings.registryId ? <RoutineSettings id={detail.settings.registryId} /> : null}
        {editableStages.length ? <div className="wp-stages">{editableStages.map(stage => (
          <Fragment key={stage.id}>
            <h3 className="wp-h3">{stage.title}</h3>
            <StageModelEditor routineId={routineId as EditableRoutineId} stageId={stage.id} onChanged={onChanged} />
          </Fragment>
        ))}</div> : null}
        {!detail.settings.registryId && !editableStages.length ? <RoutineReadOnlySettings detail={detail} /> : null}
        {detail.sources.items.length || detail.sources.editable ? (
          <details className="wp-sources">
            <summary>Sources it reads ({detail.sources.items.length})</summary>
            <RoutineSourceList id={routineId} sources={detail.sources} onChange={onChanged} />
          </details>
        ) : null}
      </>}
    </details>
  );
}
