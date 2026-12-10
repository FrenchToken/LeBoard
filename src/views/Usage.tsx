import { Select } from '../components/Select';
import { systemText } from '../i18n/system';
import { FeatureUsage } from '../components/FeatureUsage';
import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ChevronLeft, ChevronRight, Link2, RefreshCw, TriangleAlert, Waypoints } from 'lucide-react';
import type { AgentSession, Provider, UsageAgent, UsageDay, UsageDiagnosticDay, UsageLimit, UsageSnapshot } from '../../shared/contracts';
import { api } from '../api';
import { Link, navigate, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { failureText, useI18n, type Format, type Messages } from '../i18n';
import { numberFormat } from '../i18n/locale';
import { useNow, useResource, useStoredChoice, useVisibleInterval } from '../lib/hooks';
import {
  AVERAGE_DAYS, CLASSES, METRICS, addInto, buildGrid, cacheShare, cacheShareGap, cellValue, emptyTotals, formatMetric, grandTotal,
  groupKeyOf, inputTotal, isBreakdownPartial, isPartial, keepAgent, keepDay, keepDiagnostic, lastDates, limitKey, limitState, mergeCells,
  parisDate, remainingPercent, series, smoothable, unsplitInput,
  type Cell, type Grouping, type Metric, type Point, type Totals, type UsageFilter,
} from '../lib/usage';
import {
  DIAG_METRICS, ERROR_CATEGORIES, MIN_SAMPLES, buildDiagGrid, diagGap, diagSeries, diagValue, isDiagMetric, mergeDiagCells, percentile,
  type DiagCell,
} from '../lib/diagnostics';
import {
  listFlows, resolveFlow, sessionAliases, sharedSessions, type Flow, type FlowKind, type FlowResolution,
} from '../lib/flows';
import { threadTitleFor } from '../lib/links';
import { agentName } from '../lib/agents';
import { usePageFilter, usePublishPage } from '../lib/pageContext';
import { LineChart, Legend, TimeChart, type LineSeries, type TimeSeries } from '../components/UsageCharts';
import { privateTitle } from '../lib/privateName';
import { SpendBlock, SpendCostCells, SpendCostHeads, useSpend } from '../components/SpendBlock';
import { hasDollars } from '../lib/spend';
import type { SpendView } from '../../shared/usage-spend';

const RANGES = ['7', '14', '30'] as const;
type Range = (typeof RANGES)[number];
const ANY = 'all';
/** The server is asked for 30 days: moving averages and the period comparison use the days before the visible ones. */
const LOADED_DAYS = 30;
const GROUPINGS = ['model', 'provider'] as const;
const MODES = ['raw', 'avg'] as const;
type Mode = (typeof MODES)[number];
const TOP_GROUPS = 6;

const TREND_METRICS = [...METRICS, ...DIAG_METRICS, 'generationRate'] as const;
type TrendMetric = (typeof TREND_METRICS)[number];
type PercentileMetric = 'durationP50' | 'durationP90' | 'rateP50' | 'firstTokenP50' | 'firstTokenP90';
const isPercentile = (metric: TrendMetric): metric is PercentileMetric => metric === 'durationP50' || metric === 'durationP90' || metric === 'rateP50' || metric === 'firstTokenP50' || metric === 'firstTokenP90';

const PROVIDER_COLOR: Record<Provider, string> = { claude: 'var(--claude)', codex: 'var(--codex)', gemini: 'var(--gemini)', other: 'var(--ink-3)' };
const MODEL_COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)'];

/* ───────────── Scope: all work, or one work thread or task ───────────── */

interface Scoped { days: UsageDay[]; agents: UsageAgent[]; diagnostics: UsageDiagnosticDay[] }

/**
 * All work: the server's day rows. A flow: day rows rebuilt from the agent
 * rows of its sessions (one row per session, day and model), so a session is
 * counted once whatever the number of IDs or threads that name it. Global day
 * rows are never summed into a flow.
 */
function scopeUsage(usage: UsageSnapshot, flow: Flow | null, canon: (id: string) => string): Scoped {
  const diagnostics = usage.diagnostics ?? [];
  if (!flow) return { days: usage.days, agents: usage.agents, diagnostics };
  const inFlow = (id: string) => flow.sessions.has(canon(id));
  const agents = usage.agents.filter(row => inFlow(row.sessionId));
  return {
    days: agents.map(row => ({ date: row.date, provider: row.provider, model: row.model, tokens: row.tokens, discontinuities: row.discontinuities ?? 0 })),
    agents,
    diagnostics: diagnostics.filter(row => inFlow(row.sessionId)),
  };
}

function useCanon() {
  const { index } = useWorkspace();
  const known = useMemo(() => sessionAliases(index.sessions.values()), [index]);
  return useMemo(() => ({ known, canon: (id: string) => known.get(id)?.id ?? id }), [known]);
}

const modelName = (model: string | null, t: Messages) => model ?? t.usage.undeclared;

export function UsageView({ flowParam }: { flowParam: string | null }) {
  const stats = useResource('usage', (_key, signal) => api.usage(LOADED_DAYS, signal));
  useVisibleInterval(stats.refresh, 15_000);
  const now = useNow();
  const { t, f } = useI18n();
  const { snapshot: workspace, index } = useWorkspace();
  const { known, canon } = useCanon();
  const [provider, setProvider] = useState<Provider | 'all'>(ANY);
  const [model, setModel] = useState<string>(ANY);
  const [range, setRange] = useStoredChoice<Range>('master-board.usage.range', '14', RANGES);
  // A scope kind chosen while it has nothing to choose from: shown as an honest empty state.
  const [emptyKind, setEmptyKind] = useState<FlowKind | null>(null);

  const dates = useMemo(() => lastDates(Number(range), now), [range, now]);
  const usage = stats.data;
  const flows = useMemo(() => (workspace ? listFlows(workspace, index, canon, known) : { threads: [], tasks: [] }), [workspace, index, canon, known]);
  const resolution = useMemo<FlowResolution>(() => (workspace ? resolveFlow(flowParam, workspace, index, canon, known) : { state: 'all' }), [workspace, flowParam, index, canon, known]);
  const flow = resolution.state === 'flow' || resolution.state === 'unthreaded' ? resolution.flow : null;
  const scoped = useMemo(() => (usage ? scopeUsage(usage, flow, canon) : null), [usage, flow, canon]);

  const pool = [...(scoped?.days ?? []), ...(scoped?.diagnostics ?? [])];
  const providers = [...new Set(pool.map(row => row.provider))];
  // A filter chosen in another scope that this one does not have is not applied silently.
  const activeProvider = provider === ANY || providers.includes(provider) ? provider : ANY;
  const models = [...new Set(pool.filter(row => activeProvider === ANY || row.provider === activeProvider).map(row => row.model ?? ''))].sort();
  const activeModel = model === ANY || models.includes(model) ? model : ANY;
  // Only while that list is still empty: once a thread or task exists, the choice is made from the list.
  const stillEmpty = emptyKind !== null && (emptyKind === 'thread' ? flows.threads : flows.tasks).length === 0 ? emptyKind : null;
  const kind: FlowKind | 'all' = resolution.state === 'flow' || resolution.state === 'unthreaded' ? resolution.flow.kind
    : resolution.state === 'missing' ? resolution.kind ?? 'all' : stillEmpty ?? 'all';

  function chooseKind(next: FlowKind | 'all') {
    if (next === 'all') { setEmptyKind(null); navigate(paths.usage(), { replace: true }); return; }
    const list = next === 'thread' ? flows.threads : flows.tasks;
    if (list.length) { setEmptyKind(null); navigate(paths.usage(list[0].key), { replace: true }); return; }
    setEmptyKind(next);
    navigate(paths.usage(), { replace: true });
  }

  const flowEmpty = flow !== null && flow.sessions.size === 0;
  const scopeBlocked = resolution.state === 'missing' || flowEmpty || (kind !== 'all' && !flow);

  // For the assistant's page line: the filters actually applied here; smoothing, metric and grouping come from their own panels.
  usePublishPage({
    kind: 'usage', flow: flowParam,
    filters: {
      ...(activeProvider !== ANY ? { provider: activeProvider } : {}),
      ...(activeModel !== ANY ? { model: activeModel || t.usage.undeclared } : {}),
      days: Number(range),
    },
  });

  return (
    <div className="view view--scroll stats">
      <div className="stats__inner">
        <header className="stats__head">
          <div>
            <h1 className="view__title">{t.usage.title}</h1>
            <p className="view__subtitle">
              {t.usage.subtitle}
              {stats.loadedAt ? t.usage.pageRead(f.clockTime(new Date(stats.loadedAt).toISOString())) : ''}
            </p>
          </div>
          <a className="btn btn--ghost btn--sm" href="#stats-global"><ArrowDown size={13} aria-hidden="true" />{t.usage.toQuotas}</a>
          <button type="button" className="icon-btn" onClick={stats.reload} disabled={stats.loading}
            aria-label={t.usage.refresh} title={t.usage.refreshTitle}>
            <RefreshCw size={15} className={stats.loading ? 'spin' : undefined} />
          </button>
        </header>

        <FeatureUsage />

        <details className="explainer explainer--sources">
          <summary>{t.usage.sourcesTitle}</summary>
          <ul className="explainer__body explainer__list">
            <li>{t.usage.sourcesTokens}</li>
            <li>{t.usage.sourcesRuntime}</li>
            <li>{t.usage.sourcesQuotas}</li>
          </ul>
        </details>

        <ScopeBar kind={kind} flows={flows} resolution={resolution} onKind={chooseKind} />

        {!scopeBlocked && (
          <div className="stats__filters" role="group" aria-label={t.usage.filters}>
            <div className="segmented" role="radiogroup" aria-label={t.usage.providerFilter}>
              {[ANY, ...providers].map(value => (
                <button key={value} type="button" role="radio" aria-checked={activeProvider === value} className="segmented__item"
                  onClick={() => { setProvider(value as Provider | 'all'); setModel(ANY); }}>
                  {value === ANY ? t.usage.allProviders : t.usage.providerLabel[value as Provider]}
                </button>
              ))}
            </div>
            <label className="stats__select">
              <span className="sr-only">{t.usage.model}</span>
              <Select className="select" value={activeModel} onChange={event => setModel(event.target.value)}>
                <option value={ANY}>{t.usage.allModels}</option>
                {models.map(name => <option key={name || '-'} value={name}>{modelName(name || null, t)}</option>)}
              </Select>
            </label>
            <span className="toolbar__spacer" />
            <div className="segmented" role="radiogroup" aria-label={t.usage.period}>
              {RANGES.map(value => (
                <button key={value} type="button" role="radio" aria-checked={range === value} className="segmented__item" onClick={() => setRange(value)}>
                  {t.usage.days(Number(value))}
                </button>
              ))}
            </div>
          </div>
        )}

        {resolution.state === 'missing' ? <MissingFlow />
          : kind !== 'all' && !flow ? <NoFlows kind={kind} />
            : (
              <>
                {flow && workspace && <FlowCard flow={flow} resolution={resolution} scoped={scoped} canon={canon} />}
                {!flowEmpty && (usage && scoped ? (
                  flow && scoped.agents.length === 0 && scoped.diagnostics.length === 0
                    ? <p className="calm"><strong>{t.usage.flow.noUsage}</strong>{t.usage.flow.noUsageText}</p>
                    : <StatsContent usage={usage} scoped={scoped} provider={activeProvider} model={activeModel} dates={dates} now={now} flowActive={flow !== null} />
                ) : stats.error ? (
                  <div className="calm" role="alert">
                    <p>{t.usage.unavailable(failureText(stats.error, t))}</p>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={stats.reload}>{t.common.retry}</button>
                  </div>
                ) : <p className="calm" role="status">{t.usage.loading}</p>)}
              </>
            )}

        {usage && stats.error && (
          <p className="send-status send-status--warn" role="alert">{t.usage.updateFailed(failureText(stats.error, t))}</p>
        )}

        {usage && <GlobalSection usage={usage} now={now} demo={workspace?.demo ?? false} />}
        {usage && <Coverage usage={usage} />}
      </div>
    </div>
  );
}

/* ───────────── Scope bar and flow states ───────────── */

function ScopeBar({ kind, flows, resolution, onKind }: {
  kind: FlowKind | 'all';
  flows: { threads: Flow[]; tasks: Flow[] };
  resolution: FlowResolution;
  onKind: (kind: FlowKind | 'all') => void;
}) {
  const { t } = useI18n();
  const s = t.usage.scope;
  const list = kind === 'thread' ? flows.threads : kind === 'task' ? flows.tasks : [];
  const current = resolution.state === 'flow' || resolution.state === 'unthreaded' ? resolution.flow : null;
  // A task without thread is not listed; keep it selectable while it is the current scope.
  const options = current && !list.some(item => item.key === current.key) ? [current, ...list] : list;
  const label = (item: Flow) => `${item.ref ? `${item.ref} · ` : ''}${privateTitle(item.title)}${s.sessionsSuffix(item.sessions.size)}`;
  return (
    <div className="stats__scopebar" role="group" aria-label={s.label}>
      <div className="segmented" role="radiogroup" aria-label={s.label}>
        <button type="button" role="radio" aria-checked={kind === 'all'} className="segmented__item" onClick={() => onKind('all')}>{s.all}</button>
        <button type="button" role="radio" aria-checked={kind === 'thread'} className="segmented__item" onClick={() => onKind('thread')}>
          {s.threads} <span className="segmented__count">{flows.threads.length}</span>
        </button>
        <button type="button" role="radio" aria-checked={kind === 'task'} className="segmented__item" onClick={() => onKind('task')}>
          {s.tasks} <span className="segmented__count">{flows.tasks.length}</span>
        </button>
      </div>
      {kind !== 'all' && options.length > 0 && (
        <label className="stats__select stats__select--flow">
          <span className="sr-only">{kind === 'thread' ? s.thread : s.task}</span>
          <Select className="select" value={current?.key ?? ''} onChange={event => navigate(paths.usage(event.target.value), { replace: true })}>
            {!current && <option value="" disabled>—</option>}
            {options.map(item => <option key={item.key} value={item.key}>{label(item)}</option>)}
          </Select>
        </label>
      )}
      {kind === 'task' && options.length > 0 && <span className="scope">{s.tasksNote}</span>}
    </div>
  );
}

function MissingFlow() {
  const { t } = useI18n();
  return (
    <div className="calm" role="status">
      <p><strong>{t.usage.flow.missing}</strong></p>
      <p>{t.usage.flow.missingText}</p>
      <Link className="btn btn--secondary btn--sm" to={paths.usage()} replace>{t.usage.flow.backAll}</Link>
    </div>
  );
}

function NoFlows({ kind }: { kind: FlowKind }) {
  const { t } = useI18n();
  const { openDialog } = useUi();
  const s = t.usage.scope;
  return (
    <div className="calm" role="status">
      <p><strong>{kind === 'thread' ? s.noThreads : s.noTasks}</strong></p>
      <p>{kind === 'thread' ? s.noThreadsText : s.noTasksText}</p>
      {kind === 'thread'
        ? <button type="button" className="btn btn--secondary btn--sm" onClick={() => openDialog({ kind: 'thread' })}><Waypoints size={14} aria-hidden="true" />{s.newThread}</button>
        : <Link className="btn btn--secondary btn--sm" to={paths.tickets()}>{s.seeTickets}</Link>}
    </div>
  );
}

/** What the flow covers, how its usage is attributed, and an honest empty state when it covers nothing. */
function FlowCard({ flow, resolution, scoped, canon }: { flow: Flow; resolution: FlowResolution; scoped: Scoped | null; canon: (id: string) => string }) {
  const { snapshot, index } = useWorkspace();
  const { openDialog } = useUi();
  const { t } = useI18n();
  const w = t.usage.flow;
  if (!snapshot) return null;
  const withUsage = new Set([...(scoped?.agents ?? []), ...(scoped?.diagnostics ?? [])].map(row => canon(row.sessionId))).size;
  const shared = sharedSessions(flow, snapshot, canon);
  const threads = flow.threadIds.flatMap(id => index.threads.get(id) ?? []);
  const facts = [
    w.linked(flow.sessions.size),
    scoped ? w.withUsage(withUsage) : null,
    flow.unknown.length ? w.unknown(flow.unknown.length) : null,
    flow.kind === 'task' && threads.length ? w.via(threads.length) : null,
  ].filter(Boolean).join(' · ');

  let empty: ReactNode = null;
  if (resolution.state === 'unthreaded') {
    const ticket = resolution.ticket;
    empty = (
      <div className="flowcard__empty">
        <p><strong>{w.unthreaded}</strong> {w.unthreadedText}</p>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => openDialog({ kind: 'thread', title: threadTitleFor(ticket, (snapshot.repositories?.length ?? 0) > 1), ticketIds: [ticket.id] })}>
          <Waypoints size={14} aria-hidden="true" />{w.openWorkThread}
        </button>
      </div>
    );
  } else if (flow.sessions.size === 0) {
    empty = (
      <div className="flowcard__empty">
        <p><strong>{flow.kind === 'thread' ? w.emptyThread : w.emptyTask}</strong> {flow.kind === 'thread' ? w.emptyThreadText : w.emptyTaskText}</p>
        <div className="flowcard__actions">
          {threads.map(thread => (
            <button key={thread.id} type="button" className="btn btn--secondary btn--sm" onClick={() => openDialog({ kind: 'thread-add-session', threadId: thread.id })}>
              <Link2 size={14} aria-hidden="true" />{flow.kind === 'thread' ? w.linkSession : `${w.linkSession} · ${privateTitle(thread.title)}`}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <section className="flowcard" aria-labelledby="flow-title">
      <div className="flowcard__head">
        <p className="eyebrow">{flow.kind === 'thread' ? t.usage.scope.thread : t.usage.scope.task}</p>
        <h2 id="flow-title" className="flowcard__title">{flow.ref && <span className="ref">{flow.ref}</span>}{privateTitle(flow.title)}</h2>
        <Link className="btn btn--ghost btn--sm" to={flow.kind === 'thread' ? paths.threads(flow.id) : paths.tickets(flow.id)}>
          {flow.kind === 'thread' ? w.openThread : w.openTask}
        </Link>
      </div>
      {resolution.state !== 'unthreaded' && <p className="flowcard__facts" title={flow.unknown.length ? flow.unknown.join('\n') : undefined}>{facts}</p>}
      {empty ?? (
        <p className="flowcard__note">
          {w.attribution}{shared > 0 && <> {w.shared(shared)}</>}
        </p>
      )}
    </section>
  );
}

/* ───────────── Scoped content ───────────── */

function StatsContent({ usage, scoped, provider, model, dates, now, flowActive }: {
  usage: UsageSnapshot; scoped: Scoped; provider: Provider | 'all'; model: string; dates: string[]; now: number; flowActive: boolean;
}) {
  const { canon } = useCanon();
  const { t, f } = useI18n();
  const [picked, setPicked] = useState<string | null>(null);
  // Shared by the curves and the class profile, so both always show the same smoothing.
  const [mode, setMode] = useStoredChoice<Mode>('master-board.usage.mode', 'raw', MODES);
  usePageFilter('mode', mode);
  const allDates = useMemo(() => lastDates(LOADED_DAYS, now), [now]);
  const filter: UsageFilter = { provider, model, dates: new Set(dates) };
  const wide: UsageFilter = { provider, model, dates: new Set(allDates) };
  const days = scoped.days.filter(day => keepDay(day, filter));
  const agents = scoped.agents.filter(row => keepAgent(row, filter));
  const diagnostics = scoped.diagnostics.filter(row => keepDiagnostic(row, filter));
  const wideDays = scoped.days.filter(day => keepDay(day, wide));
  const wideAgents = scoped.agents.filter(row => keepAgent(row, wide));
  const wideDiagnostics = scoped.diagnostics.filter(row => keepDiagnostic(row, wide));
  const today = parisDate(now);
  // A day outside the current period no longer applies.
  const selectedDay = picked && filter.dates.has(picked) ? picked : null;
  const scope = selectedDay ? t.usage.scopeBar.thatDay : t.usage.scopeBar.period;
  const detailDays = selectedDay ? days.filter(day => day.date === selectedDay) : days;
  const agentRows = selectedDay ? agents.filter(row => row.date === selectedDay) : agents;
  const diagRows = selectedDay ? diagnostics.filter(row => row.date === selectedDay) : diagnostics;
  const select = (date: string | null) => setPicked(date === selectedDay ? null : date);
  const position = selectedDay ? dates.indexOf(selectedDay) : -1;
  const b = t.usage.scopeBar;
  // #555: dollars from T3 Code for the whole Board; a work thread or task scope shows no spend.
  const daySpend = useSpend(flowActive ? null : dates.length, 'day');

  if (flowActive && wideDays.length === 0 && wideDiagnostics.length === 0) {
    return <p className="calm" role="status">{t.usage.flow.nothingFiltered}</p>;
  }

  return (
    <>
      <Trends days={wideDays} agents={wideAgents} diagnostics={wideDiagnostics} allDates={allDates} dates={dates} canon={canon}
        selected={selectedDay} onSelect={select} mode={mode} setMode={setMode} runtimeAvailable={usage.diagnostics !== undefined} />

      <div className="stats__summary">
        <Figure title={t.usage.summary.today} days={days.filter(day => day.date === today)} agents={agents.filter(row => row.date === today)} canon={canon} />
        <Figure title={t.usage.summary.lastDays(dates.length)} days={days} agents={agents} canon={canon} />
      </div>

      {!flowActive && <SpendBlock days={dates.length} daySpend={daySpend} filtered={provider !== ANY || model !== ANY} />}

      <div className="stats__scope" role="status">
        {selectedDay ? (
          <>
            <p><strong>{b.detail(f.longDay(selectedDay))}</strong>{b.detailRest}</p>
            <span className="stats__stepper">
              <button type="button" className="btn btn--ghost btn--sm" disabled={position <= 0} onClick={() => setPicked(dates[position - 1])}>
                <ChevronLeft size={14} aria-hidden="true" />{b.previous}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" disabled={position >= dates.length - 1} onClick={() => setPicked(dates[position + 1])}>
                {b.next}<ChevronRight size={14} aria-hidden="true" />
              </button>
            </span>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setPicked(null)}>{b.back(dates.length)}</button>
          </>
        ) : (
          <p>{b.hint(dates.length)}</p>
        )}
      </div>

      <div className="stats__tables">
        <ByModel days={detailDays} agents={agentRows} canon={canon} scope={scope} spend={flowActive ? null : daySpend.data} daySelected={selectedDay !== null} />
        <RuntimeByModel rows={diagRows} canon={canon} scope={scope} available={usage.diagnostics !== undefined} />
        <ByAgent rows={agentRows} now={now} scope={scope} />
      </div>

      <ClassProfile days={wideDays} allDates={allDates} dates={dates} mode={mode} />
      <CacheExplainer />
    </>
  );
}

function sum(rows: { tokens: UsageDay['tokens'] }[]): Totals {
  return rows.reduce((totals, row) => addInto(totals, row.tokens), emptyTotals());
}

/* ───────────── Summary ───────────── */

function Figure({ title, days, agents, canon }: { title: string; days: UsageDay[]; agents: UsageAgent[]; canon: (id: string) => string }) {
  const { t, f, locale } = useI18n();
  const s = t.usage.summary;
  const totals = sum(days);
  const input = inputTotal(totals);
  const share = cacheShare(totals);
  const unsplit = unsplitInput(totals);
  const sessions = new Set(agents.map(row => canon(row.sessionId))).size;
  const models = new Set(days.map(day => `${day.provider}|${day.model ?? ''}`)).size;
  const part = (field: 'cacheWrite' | 'inputUncached', label: string, absent: string) =>
    totals[field].value === null ? absent : `${f.tokens(totals[field].value)} ${label}${totals[field].missing > 0 ? s.partialTag : ''}`;
  return (
    <section className="figure">
      <h2 className="figure__title">{title}</h2>
      {days.length === 0 ? <p className="muted">{s.none}</p> : (
        <>
          <p className="figure__value" title={f.exact(totals.output.value)}>
            {f.tokens(totals.output.value)} <span className="figure__unit">{s.output}</span>
            {totals.output.missing > 0 && <span className="tag" title={s.outputMissing}>{s.observedSubtotal}</span>}
          </p>
          <div className="figure__input">
            <p>
              <span className="muted">{s.inputTotal}{input.partial ? s.subtotal : ''}</span>
              <b title={f.exact(input.value)}>{f.tokens(input.value)}</b>
            </p>
            <InputBar totals={totals} />
            <p className="figure__note">
              {share === null
                ? <>{s.cacheGap(cacheShareGap(totals, locale) ?? s.notComputable)}</>
                : <><b>{f.share(share)}</b>{s.cacheShare} · {part('cacheWrite', s.written, s.writeMissing)} · {part('inputUncached', s.uncached, s.uncachedUnknown)}</>}
            </p>
            {unsplit !== null && <p className="figure__note figure__note--warn">{s.unsplit(f.tokens(unsplit))}</p>}
            {unsplit === null && input.partial && isBreakdownPartial(totals) && <p className="figure__note figure__note--warn">{s.bothPartial}</p>}
          </div>
          <p className="figure__note">{s.sessionsModels(sessions, models)}</p>
        </>
      )}
    </section>
  );
}

/**
 * Input only, so output is not lost under the cache. The three known classes,
 * plus a hatched "not broken down" part when the reported total exceeds them.
 */
function InputBar({ totals }: { totals: Totals }) {
  const parts: { key: string; className: string; value: number }[] = (['inputUncached', 'cacheWrite', 'cacheRead'] as const)
    .map(field => ({ key: field, className: `u-${field}`, value: totals[field].value ?? 0 }));
  const unsplit = unsplitInput(totals);
  if (unsplit !== null) parts.splice(2, 0, { key: 'unsplit', className: 'u-unsplit', value: unsplit });
  const total = parts.reduce((acc, item) => acc + item.value, 0);
  return (
    <div className="proportion" aria-hidden="true">
      {total > 0 && parts.map(item => item.value > 0 ? <span key={item.key} className={item.className} style={{ flexGrow: item.value }} /> : null)}
    </div>
  );
}

/* ───────────── Model trends ───────────── */

interface Group {
  key: string; label: string; detail: string | null; color: string;
  tokens: Map<string, Cell> | undefined; diag: Map<string, DiagCell> | undefined;
}

function buildGroups(days: UsageDay[], agents: UsageAgent[], diagnostics: UsageDiagnosticDay[], grouping: Grouping, canon: (id: string) => string,
  dates: string[], allDates: string[], t: Messages): Group[] {
  const tokenGrid = buildGrid(days, agents, grouping, canon);
  const diagGrid = buildDiagGrid(diagnostics, grouping, canon);
  const visible = new Set(dates);
  const keys = new Set([...tokenGrid.keys(), ...diagGrid.keys()]);
  // Rank by observed volume on the visible days, whatever the measure: colours stay put when the measure changes.
  const ranked = [...keys].map(key => {
    const tokens = tokenGrid.get(key), diag = diagGrid.get(key);
    const sample = days.find(row => groupKeyOf(row, grouping) === key) ?? agents.find(row => groupKeyOf(row, grouping) === key)
      ?? diagnostics.find(row => groupKeyOf(row, grouping) === key);
    const weight = [...(tokens?.entries() ?? [])].filter(([date]) => visible.has(date)).reduce((acc, [, cell]) => acc + (grandTotal(cell.totals) ?? 0), 0);
    const turns = [...(diag?.entries() ?? [])].filter(([date]) => visible.has(date)).reduce((acc, [, cell]) => acc + cell.turns, 0);
    return { key, tokens, diag, weight, turns, provider: sample?.provider ?? 'other' as Provider, model: sample?.model ?? null };
  }).sort((a, b) => b.weight - a.weight || b.turns - a.turns || a.key.localeCompare(b.key));
  if (grouping === 'provider') {
    return ranked.map(item => ({ key: item.key, label: t.usage.providerLabel[item.provider], detail: null, color: PROVIDER_COLOR[item.provider], tokens: item.tokens, diag: item.diag }));
  }
  const head = ranked.slice(0, TOP_GROUPS).map((item, i) => ({
    key: item.key, label: modelName(item.model, t), detail: t.usage.providerLabel[item.provider], color: MODEL_COLORS[i], tokens: item.tokens, diag: item.diag,
  }));
  const rest = ranked.slice(TOP_GROUPS);
  if (!rest.length) return head;
  const tokens = new Map<string, Cell>();
  const diag = new Map<string, DiagCell>();
  for (const date of allDates) {
    const cell = mergeCells(rest.map(item => item.tokens?.get(date)));
    if (cell) tokens.set(date, cell);
    const diagCell = mergeDiagCells(rest.map(item => item.diag?.get(date)));
    if (diagCell) diag.set(date, diagCell);
  }
  return [...head, { key: 'rest', label: t.trends.otherModels(rest.length), detail: null, color: 'var(--ink-4)', tokens, diag }];
}

/** Value formatting per measure, shared by the axis, the tooltip, the table and the comparison. */
function metricFormat(metric: TrendMetric, f: Format, locale: Messages['locale']) {
  return (value: number | null): string => {
    if (value === null) return '—';
    if (metric === 'durationP50' || metric === 'durationP90' || metric.startsWith('firstToken')) return f.duration(value);
    if (metric === 'generationRate') return 'N/A';
    if (metric === 'rateP50') return `${f.rate(value)} /s`;
    if (isDiagMetric(metric)) return f.decimal(value);
    return formatMetric(metric, value, locale);
  };
}

/** The sample behind a point, in words: turns behind a count, turns or intervals behind a percentile. */
function sampleText(metric: TrendMetric, point: Point, t: Messages, f: Format): string | null {
  if (point.n === undefined || !isDiagMetric(metric)) return null;
  const n = f.number(point.n);
  if (metric === 'rateP50') return t.trends.ratesN(n);
  if (isPercentile(metric)) return t.trends.durationsN(n);
  return t.trends.turnsN(n);
}

function Trends({ days, agents, diagnostics, allDates, dates, canon, selected, onSelect, mode, setMode, runtimeAvailable }: {
  days: UsageDay[]; agents: UsageAgent[]; diagnostics: UsageDiagnosticDay[]; allDates: string[]; dates: string[]; canon: (id: string) => string;
  selected: string | null; onSelect: (date: string) => void; mode: Mode; setMode: (mode: Mode) => void; runtimeAvailable: boolean;
}) {
  const { t, f, locale } = useI18n();
  const [metric, setMetric] = useStoredChoice<TrendMetric>('master-board.usage.metric', 'output', TREND_METRICS);
  // A new key: model is the default grouping of this view, whatever was stored before.
  const [grouping, setGrouping] = useStoredChoice<Grouping>('master-board.usage.trend-grouping', 'model', GROUPINGS);
  usePageFilter('metric', metric);
  usePageFilter('grouping', grouping);
  const runtime = isDiagMetric(metric);
  const tr = t.trends;

  const groups = useMemo(() => buildGroups(days, agents, diagnostics, grouping, canon, dates, allDates, t),
    [days, agents, diagnostics, grouping, canon, dates, allDates, t]);

  const offset = allDates.length - dates.length;
  const format = metricFormat(metric, f, locale);
  const nativeMissing = (group: Group, index: number) => {
    if (!metric.startsWith('firstToken')) return false;
    const end = offset + index;
    const window = mode === 'raw' ? [allDates[end]] : allDates.slice(Math.max(0, end - AVERAGE_DAYS + 1), end + 1);
    const cells = window.map(date => group.diag?.get(date)).filter((cell): cell is DiagCell => cell !== undefined);
    return cells.length > 0 && cells.every(cell => cell.firstTokens.total === 0);
  };
  const lines: LineSeries[] = groups.map(group => ({
    key: group.key,
    label: group.detail ? `${group.label} · ${group.detail}` : group.label,
    color: group.color,
    points: (metric === 'generationRate' ? allDates.map(()=>null) : isDiagMetric(metric) ? diagSeries(group.diag, allDates, metric, mode) : series(group.tokens, allDates, metric, mode)).slice(offset),
    sample: runtime ? (point: Point) => sampleText(metric, point, t, f) : undefined,
    notes: runtime ? dates.map((date, index) => {
      if (nativeMissing(group, index)) return tr.nativeMissing;
      if (mode !== 'raw') return null;
      const gap = isDiagMetric(metric) ? diagGap(group.diag?.get(date), metric) : null;
      return gap ? (gap.few ? tr.tooFew(f.number(gap.n)) : tr.noValues(f.number(gap.n))) : null;
    }) : undefined,
  }));
  const turnsOf = (group: Group) => dates.reduce((acc, date) => acc + (group.diag?.get(date)?.turns ?? 0), 0);
  const breaks = dates.map(date => !runtime && groups.some(group => (group.tokens?.get(date)?.breaks ?? 0) > 0));
  const anyPoint = lines.some(line => line.points.some(Boolean));
  const selectedIndex = selected ? dates.indexOf(selected) : null;
  const averaged = metric !== 'generationRate' && mode === 'avg' && (runtime || smoothable(metric as Metric));
  const metricLabel = tr.metric[metric];
  const describe = (index: number) => tr.describe(f.longDay(dates[index]), lines.map(line => {
    const point = line.points[index];
    const n = point?.n !== undefined && runtime ? tr.sampleDescribe(f.number(point.n)) : '';
    return `${line.label} ${point ? format(point.value) : tr.noCounter}${point?.observed !== undefined ? tr.averageDescribe(point.observed) : ''}${n}`;
  }).join(', '), `${breaks[index] ? tr.breakDescribe : ''}${selected === dates[index] ? tr.selectedDescribe : ''}`);

  let empty: string;
  if (runtime && !runtimeAvailable) empty = tr.runtimeMissing;
  else if (isPercentile(metric)) {
    const most = Math.max(0, ...groups.flatMap(group => dates.map(date => percentile(group.diag?.get(date), metric).n)));
    empty = most > 0 ? tr.fewSamples(most, MIN_SAMPLES[metric]) : metric.startsWith('firstToken') ? tr.nativeMissing : tr.emptyRuntime;
  } else if (runtime) empty = tr.emptyRuntime;
  else empty = metric === 'cacheShare' ? tr.emptyCache : averaged ? tr.emptyAvg : tr.empty;

  return (
    <section className="stats__section stats__section--lead" aria-labelledby="stats-trends">
      <div className="block__head">
        <h2 id="stats-trends" className="block__title block__title--lead">{tr.title}</h2>
        <p className="scope">{tr.scope}</p>
      </div>
      <div className="evo__controls">
        <label className="evo__field">
          <span>{tr.measure}</span>
          <Select className="select" value={metric} onChange={event => setMetric(event.target.value as TrendMetric)}>
            <optgroup label={tr.groupTokens}>
              {METRICS.map(value => <option key={value} value={value}>{tr.metric[value]}</option>)}
            </optgroup>
            <optgroup label={tr.groupRuntime}>
              {DIAG_METRICS.filter(value=>!value.startsWith('firstToken')).map(value => <option key={value} value={value}>{tr.metric[value]}</option>)}
            </optgroup>
            <optgroup label={tr.groupNative}>
              {(['firstTokenP50','firstTokenP90','generationRate'] as const).map(value=><option key={value} value={value}>{tr.metric[value]}</option>)}
            </optgroup>
          </Select>
        </label>
        <div className="segmented" role="radiogroup" aria-label={tr.groupBy}>
          <button type="button" role="radio" aria-checked={grouping === 'model'} className="segmented__item" onClick={() => setGrouping('model')}>{tr.byModel}</button>
          <button type="button" role="radio" aria-checked={grouping === 'provider'} className="segmented__item" onClick={() => setGrouping('provider')}>{tr.byProvider}</button>
        </div>
        <div className="segmented" role="radiogroup" aria-label={tr.smoothing}>
          <button type="button" role="radio" aria-checked={mode === 'raw'} disabled={metric === 'generationRate'} className="segmented__item" onClick={() => setMode('raw')}>{tr.raw}</button>
          <button type="button" role="radio" aria-checked={mode === 'avg'} disabled={metric === 'generationRate'} className="segmented__item" onClick={() => setMode('avg')}
            title={runtime || smoothable(metric as Metric) ? tr.avgTitle : tr.avgSessionsTitle}>{tr.avg(AVERAGE_DAYS)}</button>
        </div>
      </div>
      <p className="evo__note">
        <strong>{metricLabel}</strong> · {tr.unit[metric]}. {tr.note[metric]}
        {averaged && tr.avgNote(AVERAGE_DAYS)}
        {metric !== 'generationRate' && mode === 'avg' && !runtime && !smoothable(metric as Metric) && tr.avgSessions}
      </p>
      <p className="evo__note evo__note--caveat">{tr.caveat}</p>
      <div className="evo__chart">
        {metric === 'generationRate' ? <div className="calm" role="status"><p><strong>{tr.generationTitle}</strong></p><p>{tr.generationText}</p><div className="flowcard__actions"><button className="btn btn--secondary btn--sm" onClick={()=>setMetric('firstTokenP50')}>{tr.nativeAlternative}</button><button className="btn btn--ghost btn--sm" onClick={()=>setMetric('rateP50')}>{tr.workflowAlternative}</button></div></div> : anyPoint ? (
          <LineChart title={tr.chartTitle(metricLabel, dates.length)}
            labels={dates.map(f.shortDay)} longLabels={dates.map(f.longDay)} series={lines} format={format}
            yMax={metric === 'cacheShare' ? 1 : undefined} selected={selectedIndex !== null && selectedIndex >= 0 ? selectedIndex : null}
            onSelect={index => onSelect(dates[index])} describe={describe} marks={breaks}
            footnote={index => breaks[index] ? <p className="chart__tipnote">{tr.breakTip}</p> : null} />
        ) : <p className="calm">{empty}</p>}
        <Legend items={lines.map((line, i) => ({
          key: line.key, label: line.label, color: line.color,
          note: metric.startsWith('firstToken') && !dates.some(date => (groups[i].diag?.get(date)?.firstTokens.total ?? 0) > 0)
            ? tr.nativeMissing : runtime ? tr.legendTurns(f.number(turnsOf(groups[i]))) : undefined,
        }))} />
        {runtime && isPercentile(metric) && <p className="footnote footnote--flush">{tr.sampleNote}</p>}
      </div>
      {metric !== 'generationRate' && <details className="evo__table">
        <summary>{tr.table}</summary>
        <div className="utable-wrap">
          <table className="utable">
            <caption className="sr-only">{tr.tableCaption(metricLabel, tr.groupingWord[grouping], averaged)}</caption>
            <thead><tr><th scope="col">{tr.day}</th>{lines.map(line => <th key={line.key} scope="col">{line.label}</th>)}</tr></thead>
            <tbody>
              {dates.map((date, index) => (
                <tr key={date} className={date === selected ? 'is-selected' : undefined}>
                  <th scope="row">{f.longDay(date)}{breaks[index] && <span className="tag tag--warn" title={tr.breakTitle}>⚠︎</span>}</th>
                  {lines.map((line, i) => <td key={line.key}><PointText point={line.points[index]} unreported={nativeMissing(groups[i], index)} note={line.notes?.[index] ?? null} format={format} showN={runtime} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="footnote footnote--flush">{tr.tableNote}</p>
      </details>}
      {metric !== 'generationRate' && !(runtime && !runtimeAvailable) && <ComparePeriods groups={groups} metric={metric} allDates={allDates} format={format} />}
    </section>
  );
}

function PointText({ point, note, format, showN, unreported }: { point: Point | null; note: string | null; format: (value: number | null) => string; showN: boolean; unreported?: boolean }) {
  const { t, f } = useI18n();
  if (!point) return note ? <span className="muted">{unreported ? 'N/A' : '—'} <span className="utable__sub">{note}</span></span> : <span className="muted">—</span>;
  return (
    <>
      {format(point.value)}
      {point.observed !== undefined && <span className="utable__sub"> {t.charts.average(point.observed)}</span>}
      {showN && point.n !== undefined && <span className="utable__sub"> · {t.trends.n(f.number(point.n))}</span>}
      {point.partial && <span className="utable__sub"> {t.charts.partial}</span>}
      {point.sampled && <span className="utable__sub" title={t.charts.sampled}> ≈</span>}
    </>
  );
}

/* ───────────── Period comparison ───────────── */

const COMPARE_DAYS = 7;
const MIN_MEASURED_DAYS = 3;
const MIN_COMPARE_SAMPLES = 30;

interface WindowStat { value: number | null; measured: number; n: number; sessions: number; turns: number }

function windowStat(group: Group, dates: string[], metric: TrendMetric): WindowStat {
  if(metric==='generationRate')return {value:null,measured:0,n:0,sessions:0,turns:0};
  const tokenCells = dates.map(date => group.tokens?.get(date)).filter((cell): cell is Cell => cell !== undefined);
  const diagCells = dates.map(date => group.diag?.get(date)).filter((cell): cell is DiagCell => cell !== undefined && cell.rows > 0);
  const sessions = new Set<string>();
  tokenCells.forEach(cell => cell.sessions.forEach(id => sessions.add(id)));
  diagCells.forEach(cell => cell.sessions.forEach(id => sessions.add(id)));
  const turns = diagCells.reduce((acc, cell) => acc + cell.turns, 0);
  const base = { sessions: sessions.size, turns };
  if (isDiagMetric(metric)) {
    if (isPercentile(metric)) {
      const result = percentile(mergeDiagCells(diagCells), metric);
      const measured = diagCells.filter(cell => (metric === 'rateP50' ? cell.rates : metric.startsWith('firstToken') ? cell.firstTokens : cell.durations).total > 0).length;
      return { ...base, value: result.value, measured, n: result.n };
    }
    const values = diagCells.map(cell => diagValue(cell, metric)?.value ?? 0);
    return { ...base, value: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, measured: values.length, n: turns };
  }
  if (metric === 'cacheShare') {
    const withRows = tokenCells.filter(cell => cell.dayRows > 0);
    const merged = mergeCells(withRows);
    return { ...base, value: merged ? cacheShare(merged.totals) : null, measured: withRows.length, n: 0 };
  }
  const points = tokenCells.map(cell => cellValue(cell, metric)).filter((point): point is Point => point !== null);
  return { ...base, value: points.length ? points.reduce((a, b) => a + b.value, 0) / points.length : null, measured: points.length, n: 0 };
}

/**
 * Last 7 full days (yesterday back) against the 7 before, per group. A row is
 * compared only when both periods have enough measured days, or enough
 * samples for a percentile; otherwise it says what is missing.
 */
function ComparePeriods({ groups, metric, allDates, format }: { groups: Group[]; metric: TrendMetric; allDates: string[]; format: (value: number | null) => string }) {
  const { t, f, locale } = useI18n();
  const c = t.compare;
  const recentDates = allDates.slice(-1 - COMPARE_DAYS, -1);
  const previousDates = allDates.slice(-1 - 2 * COMPARE_DAYS, -1 - COMPARE_DAYS);
  if (previousDates.length < COMPARE_DAYS) return null;
  const percentileMetric = isPercentile(metric);
  const signed = numberFormat(locale, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' });
  const points = numberFormat(locale, { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
  const rows = groups.map(group => ({ group, previous: windowStat(group, previousDates, metric), recent: windowStat(group, recentDates, metric) }))
    .filter(row => row.previous.measured > 0 || row.recent.measured > 0);
  if (!rows.length) return null;
  const method = percentileMetric ? c.pooled : metric === 'cacheShare' ? c.ratio : c.perDay;
  let comparable = 0;

  const body = rows.map(({ group, previous, recent }) => {
    const label = group.detail ? `${group.label} · ${group.detail}` : group.label;
    let reason: string | null = null;
    if (percentileMetric) {
      if (previous.n < MIN_COMPARE_SAMPLES || recent.n < MIN_COMPARE_SAMPLES || previous.value === null || recent.value === null) {
        reason = c.notEnoughSamples(f.number(previous.n), f.number(recent.n), MIN_COMPARE_SAMPLES);
      }
    } else if (previous.measured < MIN_MEASURED_DAYS || recent.measured < MIN_MEASURED_DAYS || previous.value === null || recent.value === null) {
      reason = c.notEnoughDays(previous.measured, recent.measured, MIN_MEASURED_DAYS);
    }
    const context = [
      c.days(previous.measured) + ' → ' + c.days(recent.measured),
      c.sessions(previous.sessions, recent.sessions),
      isDiagMetric(metric) ? (percentileMetric ? c.samples(f.number(previous.n), f.number(recent.n)) : c.turns(f.number(previous.turns), f.number(recent.turns))) : null,
    ].filter(Boolean).join(' · ');
    if (reason) {
      return (
        <tr key={group.key}>
          <th scope="row"><span className="utable__model" style={{ color: group.color }}>●</span> {label}</th>
          <td colSpan={3} className="utable__reason">{reason}</td>
          <td className="utable__context">{context}</td>
        </tr>
      );
    }
    comparable += 1;
    const before = previous.value as number, after = recent.value as number;
    const change = metric === 'cacheShare'
      ? c.points(points.format((after - before) * 100))
      : before === 0 ? (after === 0 ? signed.format(0) : c.noBase) : signed.format((after - before) / before);
    return (
      <tr key={group.key}>
        <th scope="row"><span className="utable__model" style={{ color: group.color }}>●</span> {label}</th>
        <td>{format(before)}</td>
        <td>{format(after)}</td>
        <td className="utable__total">{change}</td>
        <td className="utable__context">{context}</td>
      </tr>
    );
  });

  return (
    <div className="compare">
      <h3 className="compare__title">{c.title}</h3>
      <p className="evo__note">{c.windows} · {method}. {c.explain}</p>
      <div className="utable-wrap">
        <table className="utable">
          <caption className="sr-only">{c.caption(t.trends.metric[metric])}</caption>
          <thead><tr><th scope="col">{c.group}</th><th scope="col">{c.previous}</th><th scope="col">{c.recent}</th><th scope="col">{c.change}</th><th scope="col">{c.context}</th></tr></thead>
          <tbody>{body}</tbody>
        </table>
      </div>
      {comparable === 0 && <p className="footnote footnote--flush">{c.none}</p>}
    </div>
  );
}

/* ───────────── Tables ───────────── */

export function ByModel({ days, agents, canon, scope, spend = null, daySelected = false }: {
  days: UsageDay[]; agents: UsageAgent[]; canon: (id: string) => string; scope: string; spend?: SpendView | null; daySelected?: boolean;
}) {
  const { t, f, locale } = useI18n();
  const m = t.usage.byModel;
  // #555: Cost and Price source only when T3 sent dollars; otherwise the table is exactly as before.
  const priced = hasDollars(spend);
  const groups = new Map<string, { provider: Provider; model: string | null; rows: UsageDay[]; sessions: Set<string> }>();
  for (const day of days) {
    const key = `${day.provider}|${day.model ?? ''}`;
    const group = groups.get(key) ?? { provider: day.provider, model: day.model, rows: [], sessions: new Set<string>() };
    group.rows.push(day);
    groups.set(key, group);
  }
  for (const row of agents) groups.get(`${row.provider}|${row.model ?? ''}`)?.sessions.add(canon(row.sessionId));
  const list = [...groups.entries()].map(([key, group]) => ({ key, ...group, totals: sum(group.rows) }))
    .sort((a, b) => (grandTotal(b.totals) ?? 0) - (grandTotal(a.totals) ?? 0));
  return (
    <section className="stats__section" aria-labelledby="stats-models">
      <h2 id="stats-models" className="block__title">{m.title}</h2>
      {list.length === 0 ? <p className="muted">{m.none(scope)}</p> : (
        <div className="utable-wrap">
          <table className={priced ? "utable utable--dense" : "utable"}>
            <thead>
              <tr>
                <th scope="col">{m.model}</th>
                {priced && <SpendCostHeads daySelected={daySelected} />}
                <th scope="col">{m.output}</th>
                <th scope="col" title={m.inputTitle}>{m.input}</th>
                {(['inputUncached', 'cacheRead', 'cacheWrite'] as const).map(field => <th key={field} scope="col">{t.usage.classes[field]}</th>)}
                <th scope="col" title={m.shareTitle}>{m.share}</th>
                <th scope="col" title={m.sessionsTitle}>{m.sessions}</th>
                <th scope="col">{m.total}</th>
              </tr>
            </thead>
            <tbody>
              {list.map(item => (
                <tr key={item.key}>
                  <th scope="row"><span className="utable__model">{modelName(item.model, t)}</span><span className="utable__provider">{t.usage.providerLabel[item.provider]}</span></th>
                  {priced && <SpendCostCells spend={spend} provider={item.provider} model={item.model} daySelected={daySelected} />}
                  <td title={f.exact(item.totals.output.value)}>{f.tokens(item.totals.output.value)}{item.totals.output.missing > 0 && <span className="utable__sub">{m.partial}</span>}</td>
                  <td title={f.exact(item.totals.inputTotal.value)}>{f.tokens(item.totals.inputTotal.value)}{item.totals.inputTotal.missing > 0 && <span className="utable__sub">{m.partial}</span>}</td>
                  {(['inputUncached', 'cacheRead', 'cacheWrite'] as const).map(field => (
                    <td key={field} title={f.exact(item.totals[field].value)}>{f.tokens(item.totals[field].value)}{item.totals[field].value !== null && item.totals[field].missing > 0 && <span className="utable__sub">{m.partial}</span>}</td>
                  ))}
                  <td title={cacheShareGap(item.totals, locale) ?? undefined}>{f.share(cacheShare(item.totals))}</td>
                  <td>{item.sessions.size || '—'}</td>
                  <td className="utable__total">{f.tokens(grandTotal(item.totals))}{isPartial(item.totals) && <span className="utable__sub">{m.partial}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="footnote footnote--flush">{m.note}</p>
      {priced && daySelected && <p className="footnote footnote--flush">{t.spend.costDayNote}</p>}
    </section>
  );
}

/** Runtime observations per declared model for the detail period. Counts only; nothing is divided into a rate of failure. */
function RuntimeByModel({ rows, canon, scope, available }: { rows: UsageDiagnosticDay[]; canon: (id: string) => string; scope: string; available: boolean }) {
  const { t, f } = useI18n();
  const r = t.runtime;
  const list = useMemo(() => {
    const grid = buildDiagGrid(rows, 'model', canon);
    return [...grid.entries()].map(([key, byDate]) => {
      const sample = rows.find(row => groupKeyOf(row, 'model') === key);
      return { key, provider: sample?.provider ?? 'other' as Provider, model: sample?.model ?? null, cell: mergeDiagCells([...byDate.values()]) as DiagCell };
    }).sort((a, b) => b.cell.turns - a.cell.turns || b.cell.errors - a.cell.errors);
  }, [rows, canon]);
  const pct = (cell: DiagCell, metric: PercentileMetric, fmt: (value: number) => string) => {
    const result = percentile(cell, metric);
    if (result.value !== null) return <>{fmt(result.value)}<span className="utable__sub"> · {t.trends.n(f.number(result.n))}{result.capped ? ' ≈' : ''}</span></>;
    if (result.n > 0) return <span className="muted">— <span className="utable__sub">{result.few ? t.trends.tooFew(f.number(result.n)) : t.trends.noValues(f.number(result.n))}</span></span>;
    return <span className="muted">—</span>;
  };
  return (
    <section className="stats__section" aria-labelledby="stats-runtime">
      <h2 id="stats-runtime" className="block__title">{r.title}</h2>
      {!available ? <p className="muted">{t.usage.coverage.runtimeMissing}</p> : list.length === 0 ? <p className="muted">{r.none(scope)}</p> : (
        <div className="utable-wrap">
          <table className="utable">
            <thead>
              <tr>
                <th scope="col">{r.model}</th>
                <th scope="col">{r.turns}</th>
                <th scope="col">{r.errors}</th>
                <th scope="col">{r.retries}</th>
                <th scope="col">{r.interruptions}</th>
                <th scope="col">{r.p50}</th>
                <th scope="col">{r.p90}</th>
                <th scope="col">{r.firstToken}</th>
                <th scope="col" title={r.rateTitle}>{r.rate}</th>
                <th scope="col">{r.categories}</th>
              </tr>
            </thead>
            <tbody>
              {list.map(({ key, provider, model, cell }) => {
                const categories = ERROR_CATEGORIES.filter(category => cell.categories[category] > 0)
                  .map(category => `${r.category[category]} ${f.number(cell.categories[category])}`).join(' · ');
                return (
                  <tr key={key}>
                    <th scope="row"><span className="utable__model">{modelName(model, t)}</span><span className="utable__provider">{t.usage.providerLabel[provider]}</span></th>
                    <td>{f.number(cell.turns)}</td>
                    <td>{f.number(cell.errors)}</td>
                    <td>{f.number(cell.retries)}</td>
                    <td>{f.number(cell.interruptions)}</td>
                    <td>{pct(cell, 'durationP50', f.duration)}</td>
                    <td>{pct(cell, 'durationP90', f.duration)}</td>
                    <td>{cell.firstTokens.total ? pct(cell,'firstTokenP50',f.duration) : <span className="muted">{r.firstTokenMissing}</span>}</td>
                    <td>{pct(cell, 'rateP50', value => `${f.rate(value)} /s`)}</td>
                    <td className="utable__context">{categories || r.noCategory}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="footnote footnote--flush">{r.note}</p>
    </section>
  );
}

function ByAgent({ rows, now, scope }: { rows: UsageAgent[]; now: number; scope: string }) {
  const { known } = useCanon();
  const { t, f } = useI18n();
  const a = t.usage.byAgent;
  const groups = new Map<string, { session: AgentSession | null; items: UsageAgent[] }>();
  for (const row of rows) {
    const session = known.get(row.sessionId) ?? null;
    const key = session?.id ?? row.sessionId;
    const group = groups.get(key) ?? { session, items: [] };
    group.items.push(row);
    groups.set(key, group);
  }
  const list = [...groups.entries()].map(([sessionId, { session, items }]) => {
    const latest = items.reduce((x, y) => (Date.parse(y.lastObservedAt) > Date.parse(x.lastObservedAt) ? y : x));
    return { sessionId, session, provider: latest.provider, latest, totals: sum(items), models: [...new Set(items.map(item => modelName(item.model, t)))] };
  }).sort((x, y) => (grandTotal(y.totals) ?? 0) - (grandTotal(x.totals) ?? 0));

  return (
    <section className="stats__section" aria-labelledby="stats-agents">
      <h2 id="stats-agents" className="block__title">{a.title}</h2>
      {list.length === 0 ? <p className="muted">{a.none(scope)}</p> : (
        <div className="utable-wrap">
          <table className="utable">
            <thead><tr><th scope="col">{a.agent}</th><th scope="col">{a.output}</th><th scope="col">{a.share}</th><th scope="col">{a.total}</th><th scope="col">{a.rate}</th><th scope="col">{a.last}</th></tr></thead>
            <tbody>
              {list.map(item => {
                const session = item.session;
                return (
                  <tr key={item.sessionId}>
                    <th scope="row">
                      {session
                        ? <Link className="utable__model utable__link" to={paths.agents(session.id)}>{agentName(session)}</Link>
                        : <span className="utable__model" title={item.sessionId}>{a.outside}</span>}
                      <span className="utable__provider">{t.usage.providerLabel[item.provider]} · {item.models.join(', ')}</span>
                    </th>
                    <td>{f.tokens(item.totals.output.value)}</td>
                    <td title={cacheShareGap(item.totals, t.locale) ?? undefined}>{f.share(cacheShare(item.totals))}</td>
                    <td className="utable__total">{f.tokens(grandTotal(item.totals))}</td>
                    <td title={a.rateTitle}>{item.latest.outputPerSecond === null ? '—' : a.rateValue(f.rate(item.latest.outputPerSecond), f.window(item.latest.windowSeconds))}</td>
                    <td title={f.fullDateTime(item.latest.lastObservedAt)}>{f.relativeTime(item.latest.lastObservedAt, now)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Each class on its own scale, so the cache volume cannot flatten the others. */
function ClassProfile({ days, allDates, dates, mode }: { days: UsageDay[]; allDates: string[]; dates: string[]; mode: Mode }) {
  const { t, f } = useI18n();
  const p = t.usage.profile;
  const byDate = useMemo(() => buildGrid(days, [], 'all', id => id).get('all'), [days]);
  const offset = allDates.length - dates.length;
  const visibleTotals = sum(days.filter(day => dates.includes(day.date)));
  // A share of the total is shown only when both the total and the class are complete.
  const total = isPartial(visibleTotals) ? null : grandTotal(visibleTotals);
  const unsplit = unsplitInput(visibleTotals);
  if (!byDate) return null;
  return (
    <section className="stats__section" aria-labelledby="stats-profile">
      <div className="block__head">
        <h2 id="stats-profile" className="block__title">{p.title}</h2>
        <p className="scope">{p.scope}</p>
      </div>
      {isBreakdownPartial(visibleTotals) && (
        <p className="evo__note evo__note--warn">{p.partial}{unsplit !== null ? p.unsplit(f.tokens(unsplit)) : '.'}</p>
      )}
      <div className="profile">
        {CLASSES.map(field => {
          const points = series(byDate, allDates, field, mode).slice(offset);
          const peak = Math.max(0, ...points.map(point => point?.value ?? 0));
          const value = visibleTotals[field].value;
          const label = t.usage.classes[field];
          return (
            <figure key={field} className="profile__item">
              <figcaption>
                <span className={`swatch u-${field}`} aria-hidden="true" />{label}
                <b title={f.exact(value)}>{f.tokens(value)}</b>
              </figcaption>
              <LineChart compact height={64} title={p.chart(label, f.tokens(peak))}
                labels={dates.map(f.shortDay)} longLabels={dates.map(f.longDay)} format={f.tokens}
                series={[{ key: field, label, color: `var(--u-${field})`, points }]} />
              <p className="profile__meta">
                {value === null ? p.notReported : total && visibleTotals[field].missing === 0 ? p.shareOf(f.share(value / total)) : p.subtotal}
                {' · '}{p.peak(f.tokens(peak))}
              </p>
            </figure>
          );
        })}
      </div>
    </section>
  );
}

function CacheExplainer() {
  const { t } = useI18n();
  const c = t.usage.cache;
  return (
    <details className="explainer">
      <summary>{c.title}</summary>
      <div className="explainer__body">
        <p>{c.p1Start}<b>{c.p1Input}</b>{c.p1Mid}<b>{c.p1Read}</b>{c.p1Mid2}<b>{c.p1Write}</b>{c.p1Mid3}<b>{c.p1Uncached}</b>{c.p1End}</p>
        <ul className="explainer__example" aria-label={c.example}>
          <li><span className="swatch u-cacheRead" aria-hidden="true" />{c.read}</li>
          <li><span className="swatch u-cacheWrite" aria-hidden="true" />{c.write}</li>
          <li><span className="swatch u-inputUncached" aria-hidden="true" />{c.uncached}</li>
        </ul>
        <p>{c.p2}<b>{c.p2Value}</b>{c.p2End}</p>
        <p><b>{c.p3Strong}</b>{c.p3}<b>{c.p3Unsplit}</b>{c.p3End}</p>
        <p><b>{c.p4Codex}</b>{c.p4a}<b>{c.p4Claude}</b>{c.p4b}</p>
        <p className="muted">{c.p5}</p>
      </div>
    </details>
  );
}

/* ───────────── Global: account quotas, presence, measured rate ───────────── */

function GlobalSection({ usage, now, demo }: { usage: UsageSnapshot; now: number; demo: boolean }) {
  const { t } = useI18n();
  return (
    <section className="stats__global" aria-labelledby="stats-global">
      <div className="stats__divider">
        <h2 id="stats-global" className="block__title block__title--lead">{t.usage.global.title}</h2>
        <p className="scope">{t.usage.global.text}</p>
      </div>
      <LimitList limits={usage.limits} now={now} demo={demo} />
      <LimitTrail history={usage.limitHistory} now={now} demo={demo} />
      <PresenceDay history={usage.presenceHistory} now={now} />
      <Rhythm rhythm={usage.rhythm} />
    </section>
  );
}

function DemoTag() {
  const { t } = useI18n();
  return <span className="tag tag--warn limit__demo" title={t.usage.limits.demoTitle}>{t.usage.limits.demo}</span>;
}

function LimitList({ limits, now, demo }: { limits: UsageLimit[]; now: number; demo: boolean }) {
  const { t } = useI18n();
  const l = t.usage.limits;
  const sorted = [...limits].sort((a, b) => Number(b.source === 'account') - Number(a.source === 'account'));
  return (
    <section className="stats__section" aria-labelledby="stats-limits">
      <div className="block__head">
        <h3 id="stats-limits" className="block__title">{l.title}</h3>
        <p className="scope">{t.usage.global.scope}</p>
      </div>
      {sorted.length === 0 ? <p className="calm">{l.none}</p> : (
        <ul className="limits">{sorted.map(limit => <LimitCard key={limitKey(limit)} limit={limit} now={now} demo={demo} />)}</ul>
      )}
      <p className="footnote footnote--flush">{l.note}</p>
    </section>
  );
}

function LimitCard({ limit, now, demo }: { limit: UsageLimit; now: number; demo: boolean }) {
  const { t, f } = useI18n();
  const l = t.usage.limits;
  const state = limitState(limit, now);
  const { duration, bucket } = f.parseLimitWindow(systemText(limit.window, t.locale));
  const window = duration ?? limit.window;
  const provider = t.usage.providerLabel[limit.provider];
  const name = (
    <p className="limit__name">
      <strong>{provider}</strong> · {l.window(window)}
      {duration && bucket && <span className="limit__bucket" title={l.bucket}>{bucket}</span>}
      {demo && <DemoTag />}
    </p>
  );
  if (limit.availability === 'unavailable' || limit.usedPercent === null) {
    return (
      <li className="limit limit--none">
        {name}
        <p className="limit__percent limit__percent--none">{l.unavailable}</p>
        <p className="limit__meta">{systemText(limit.reason, t.locale) ?? l.noSource}{l.noEstimate}</p>
        {limit.refreshError && <p className="limit__seen limit__seen--error"><TriangleAlert size={12} aria-hidden="true" />{systemText(limit.refreshError, t.locale)}</p>}
      </li>
    );
  }
  const used = limit.usedPercent;
  const left = remainingPercent(used);
  const until = f.until(limit.resetsAt, now);
  const tone = left <= 10 ? ' is-high' : left <= 30 ? ' is-mid' : '';
  return (
    <li className={`limit limit--${state}`}>
      {name}
      <p className="limit__percent">{f.share(Math.round(left) / 100)} <span className="limit__unit">{l.left}</span></p>
      <div className={`meter meter--left${tone}${state === 'live' ? '' : ' is-stale'}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left)}
        aria-valuetext={l.meterText(Math.round(left), Math.round(used))} aria-label={l.meterLabel(provider, f.limitWindow(systemText(limit.window, t.locale)))}>
        <span style={{ width: `${left}%` }} />
      </div>
      <p className="limit__meta">
        {l.used(Math.round(used))}{used > 100 || used < 0 ? l.outOfRange : ''}
        {until && <>{l.reset}<span title={f.fullDateTime(limit.resetsAt)}>{until}</span></>}
      </p>
      <LimitSource limit={limit} state={state} now={now} />
    </li>
  );
}

/** Where the value comes from and how fresh it is; the refresh period is the server's (`refreshEveryMs`). */
function LimitSource({ limit, state, now }: { limit: UsageLimit; state: ReturnType<typeof limitState>; now: number }) {
  const { t, f } = useI18n();
  const l = t.usage.limits;
  const at = <time dateTime={limit.observedAt ?? undefined} title={f.fullDateTime(limit.observedAt)}>{f.clockSeconds(limit.observedAt)}</time>;
  const ago = f.relativeTime(limit.observedAt, now);
  if (state === 'error') {
    return <p className="limit__seen limit__seen--error"><TriangleAlert size={12} aria-hidden="true" /><span>{l.errorStart} {systemText(limit.refreshError, t.locale)}. {l.errorAt} {at} ({ago}){l.errorEnd}</span></p>;
  }
  if (state === 'journal') {
    return <p className="limit__seen limit__seen--aging">{l.journal} {at} ({ago}){l.journalEnd}</p>;
  }
  if (state === 'aging') {
    return <p className="limit__seen limit__seen--aging">{l.aging} {at} ({ago}){l.agingEnd}</p>;
  }
  const minutes = Math.round((limit.refreshEveryMs ?? 60_000) / 60_000);
  return <p className="limit__seen limit__seen--live"><i aria-hidden="true" />{l.live} {at}{minutes === 1 ? l.everyMinute : l.everyMinutes(minutes)}</p>;
}

/* Remaining share, one curve per source. */
function LimitTrail({ history, now, demo }: { history: UsageLimit[]; now: number; demo: boolean }) {
  const { t, f } = useI18n();
  const l = t.usage.limits;
  const groups = new Map<string, UsageLimit[]>();
  for (const point of history) {
    if (point.usedPercent === null || !point.observedAt || !Number.isFinite(Date.parse(point.observedAt))) continue;
    groups.set(limitKey(point), [...(groups.get(limitKey(point)) ?? []), point]);
  }
  if (groups.size === 0) return null;
  return (
    <section className="stats__section" aria-labelledby="stats-trail">
      <div className="block__head">
        <h3 id="stats-trail" className="block__title">{l.trailTitle}</h3>
        <p className="scope">{t.usage.global.scope}</p>
      </div>
      <div className="trails">
        {[...groups.entries()].map(([key, points]) => {
          const sorted = [...points].sort((a, b) => Date.parse(a.observedAt ?? '') - Date.parse(b.observedAt ?? ''));
          const first = sorted[0];
          const account = first.source === 'account';
          const from = Date.parse(first.observedAt ?? '');
          const latest = sorted[sorted.length - 1];
          return (
            <figure key={key} className="trail">
              <figcaption>
                <strong>{t.usage.providerLabel[first.provider]}</strong> · {f.limitWindow(first.window)} · <span className="muted">{account ? l.fromAccount : l.fromJournal}</span>
                {demo && <DemoTag />}
              </figcaption>
              <TimeChart title={l.trailChart(sorted.length, Math.round(remainingPercent(latest.usedPercent ?? 0)))}
                from={from} to={Math.max(now, from + 60_000)} height={120} yMax={100} format={value => f.share(Math.round(value) / 100)}
                maxGap={account ? 5 * 60_000 : 0}
                series={[{ key, label: l.leftSeries, color: account ? 'var(--ink-2)' : 'var(--ink-3)', points: sorted.map(point => ({ at: Date.parse(point.observedAt ?? ''), value: remainingPercent(point.usedPercent ?? 0) })) }]} />
              <p className="trail__note">{account ? l.trailAccount : l.trailJournal}</p>
            </figure>
          );
        })}
      </div>
    </section>
  );
}

const MIN_READINGS = 10;
const PRESENCE_GAP = 150_000;

function PresenceDay({ history, now }: { history: UsageSnapshot['presenceHistory']; now: number }) {
  const { t, f } = useI18n();
  const p = t.usage.presence;
  const from = now - 24 * 3_600_000;
  const points = useMemo(() => (history ?? []).map(point => ({ ...point, time: Date.parse(point.at) }))
    .filter(point => Number.isFinite(point.time) && point.time >= from && point.time <= now + 60_000)
    .sort((a, b) => a.time - b.time), [history, from, now]);
  const providers = [...new Set(points.map(point => point.provider))];
  const start = points[0]?.time ?? null;
  const drawable = providers.filter(provider => points.filter(point => point.provider === provider && point.interactive !== null).length >= MIN_READINGS);
  const lines: TimeSeries[] = drawable.flatMap(provider => {
    const own = points.filter(point => point.provider === provider);
    const name = t.usage.providerLabel[provider];
    const result: TimeSeries[] = [{ key: `${provider}-i`, label: `${name} · ${p.interactive}`, color: PROVIDER_COLOR[provider], points: own.map(point => ({ at: point.time, value: point.interactive })) }];
    if (own.some(point => point.background !== null && point.background > 0)) {
      result.push({ key: `${provider}-b`, label: `${name} · ${p.background}`, color: PROVIDER_COLOR[provider], dashed: true, points: own.map(point => ({ at: point.time, value: point.background })) });
    }
    return result;
  });
  const last = (provider: Provider) => [...points].reverse().find(point => point.provider === provider);

  return (
    <section className="stats__section" aria-labelledby="stats-presence">
      <div className="block__head">
        <h3 id="stats-presence" className="block__title">{p.title}</h3>
        <p className="scope">{t.usage.global.scope}</p>
      </div>
      <p className="evo__note">
        {p.note}
        {start !== null && p.since(f.clockTime(new Date(start).toISOString()))}
      </p>
      {lines.length ? (
        <div className="evo__chart">
          <TimeChart title={p.chart(drawable.map(provider => p.lastReading(t.usage.providerLabel[provider], String(last(provider)?.interactive ?? p.unknown))).join(', '))}
            from={from} to={now} series={lines} maxGap={PRESENCE_GAP} step format={value => f.decimal(Math.round(value * 10) / 10)} minTop={4} />
          <Legend items={lines.map(line => ({ key: line.key, label: line.label, color: line.color, dashed: line.dashed }))} />
          <p className="footnote footnote--flush">{p.gap}</p>
        </div>
      ) : (
        <p className="calm">{points.length === 0 ? p.none : p.few(points.length, MIN_READINGS)}</p>
      )}
      {points.length > 0 && <PresenceTable points={points} providers={providers} />}
    </section>
  );
}

function PresenceTable({ points, providers }: { points: { time: number; provider: Provider; interactive: number | null; background: number | null }[]; providers: Provider[] }) {
  const { t, f } = useI18n();
  const p = t.usage.presence;
  const hours = new Map<number, typeof points>();
  for (const point of points) {
    const hour = new Date(point.time);
    hour.setMinutes(0, 0, 0);
    hours.set(hour.getTime(), [...(hours.get(hour.getTime()) ?? []), point]);
  }
  const cell = (list: typeof points, provider: Provider) => {
    const values = list.filter(point => point.provider === provider && point.interactive !== null).map(point => point.interactive as number);
    if (!values.length) return <span className="muted">{p.noReading}</span>;
    const min = Math.min(...values), max = Math.max(...values);
    return <>{min === max ? min : `${min}–${max}`}<span className="utable__sub">{p.readings(values.length)}</span></>;
  };
  return (
    <details className="evo__table">
      <summary>{p.table}</summary>
      <div className="utable-wrap">
        <table className="utable">
          <caption className="sr-only">{p.tableCaption}</caption>
          <thead><tr><th scope="col">{p.hour}</th>{providers.map(provider => <th key={provider} scope="col">{t.usage.providerLabel[provider]} · {p.interactive}</th>)}</tr></thead>
          <tbody>
            {[...hours.entries()].sort((a, b) => b[0] - a[0]).map(([hour, list]) => (
              <tr key={hour}>
                <th scope="row">{f.clockTime(new Date(hour).toISOString())}</th>
                {providers.map(provider => <td key={provider}>{cell(list, provider)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Rhythm({ rhythm }: { rhythm: UsageSnapshot['rhythm'] }) {
  const { t, f } = useI18n();
  const r = t.usage.rhythm;
  const window = f.window(rhythm.windowSeconds);
  return (
    <section className="figure figure--rhythm" aria-labelledby="stats-rhythm">
      <h3 id="stats-rhythm" className="figure__title">{r.title}</h3>
      <p className="scope">{t.usage.global.scope}</p>
      {rhythm.outputPerSecond === null ? (
        <p className="muted">{r.none(window)}</p>
      ) : (
        <p className="figure__value">
          {f.rate(rhythm.outputPerSecond)} <span className="figure__unit">{r.unit}</span>
        </p>
      )}
      <p className="figure__note">{r.note(window, f.clockTime(rhythm.from), f.clockTime(rhythm.to))}</p>
    </section>
  );
}

/* ───────────── Coverage ───────────── */

function Coverage({ usage }: { usage: UsageSnapshot }) {
  const { t } = useI18n();
  const c = t.usage.coverage;
  const diag = usage.diagnosticCoverage;
  return (
    <section className="stats__section" aria-labelledby="stats-coverage">
      <h2 id="stats-coverage" className="block__title">{c.title}</h2>
      {/* Server coverage lines are system sentences without codes yet: shown as written. */}
      {usage.coverage.length ? (
        <ul className="coverage">{usage.coverage.map(line => <li key={line}>{systemText(line, t.locale)}</li>)}</ul>
      ) : <p className="muted">{c.none}</p>}
      {usage.diagnostics === undefined ? <p className="footnote footnote--flush">{c.runtimeMissing}</p> : diag && (
        <p className="footnote footnote--flush">
          {c.runtime(diag.files)}{diag.pending > 0 && c.pending(diag.pending)}{diag.skipped > 0 && c.skipped(diag.skipped)} {c.cap(diag.sampleCap)}
        </p>
      )}
      <p className="footnote footnote--flush">{c.note}</p>
    </section>
  );
}
