import { Select } from './Select';
import { PrivateGuard } from '../lib/privacy';
import { ownerName } from '../../shared/board-settings';
import { useId, useState } from 'react';
import { providerOfModel, type ModelEffort, type ModelId } from '../../shared/model-settings';
import type { WorkflowId, WorkflowSettingsEntry } from '../../shared/workflow-settings';
import type { EditableRoutineId, RoutineDetail as RoutineDetailData, RoutineId, RoutineRead, RoutineSource, RoutineSources, RoutineStageModel } from '../../shared/workflow-details';
import { api } from '../api';
import { Link } from '../router';
import { useI18n } from '../i18n';
import { useNow, useResource } from '../lib/hooks';
import { modelLabel } from '../lib/models';
import { refreshPersonalAgents } from '../lib/personalAgents';
import { requestId as newIdentity } from '../lib/uuid';
import { Markdown } from './Markdown';

/*
 * The settings and run pieces of a Board routine, used by each workflow's page
 * (Workflows v5): model and effort, budget or daily caps, per-step models, the
 * morning brief's sources, what a run read and the document it produced.
 */

export const EDITABLE: EditableRoutineId[] = ['morning-brief', 'work-recall', 'evening-course'];

/** The step's model and effort, written where the pipeline reads them; applies from the next run. */
export function StageModelEditor({ routineId, stageId, onChanged }: { routineId: EditableRoutineId; stageId: string; onChanged: () => void }) {
  const { t } = useI18n();
  const R = t.routines;
  const settings = useResource(`stage-settings:${routineId}`, (_, signal) => api.stageSettings(routineId, signal));
  const [note, setNote] = useState<string | null>(null);
  const entry = settings.data;
  const capability = entry?.capabilities.find(item => item.stageId === stageId) ?? null;
  const current = entry?.stages[stageId] ?? null;
  if (!entry || !capability || !current) return null;
  if (!capability.editable) return <p className="routine-page__quiet">{capability.reason}</p>;
  async function save(change: Partial<RoutineStageModel>) {
    if (!entry || !current) return;
    try {
      await api.updateStageSettings(routineId, { requestId: newIdentity(), expectedVersion: entry.version, reason: `Changed by ${ownerName()} in Routines`,
        stages: { ...entry.stages, [stageId]: { ...current, ...change, ...(change.model ? { provider: providerOfModel(change.model) } : {}) } } });
      setNote(R.saved); settings.reload(); onChanged();
    } catch { setNote(R.notSaved); settings.reload(); }
  }
  return (
    <div className="routine-page__row stage-panel__settings">
      <label>{R.model}
        <Select value={current.model} onChange={event => void save({ model: event.target.value as ModelId })}>
          {capability.models.map(model => <option key={model} value={model}>{modelLabel(model)}</option>)}
        </Select>
      </label>
      <label>{R.effort}
        <Select value={current.effort} onChange={event => void save({ effort: event.target.value as ModelEffort })}>
          {capability.efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
        </Select>
      </label>
      {note && <span className="routine-page__note" role="status">{note}</span>}
    </div>
  );
}

/** What the run actually read: links to open, conversations to reopen, batches. Never conversation text. */
export function RunRead({ read, labels }: { read: RoutineRead; labels: Map<string, string> }) {
  const { t } = useI18n();
  const R = t.routines;
  return (
    <section className="run-read" aria-label={R.whatItRead}>
      <h3>{R.whatItRead}</h3>
      {read.kind === 'sources' && read.sources.map(source => (
        <details key={source.id} className="run-read__source" open={read.sources.length <= 3}>
          <summary>
            {source.url ? <a href={source.url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>{labels.get(source.id) ?? labels.get(source.title) ?? source.title}</a> : labels.get(source.id) ?? labels.get(source.title) ?? source.title}
            <span className="run-read__meta">{R.sourceState(source.state)} · {R.items(source.items.length)}</span>
          </summary>
          <ul>
            {source.items.map(item => (
              <li key={item.url}>
                <a href={item.url} target="_blank" rel="noreferrer">{item.title ?? hostOf(item.url)}</a>
                {item.state === 'retained' && <span className="run-read__kept">{R.retained}</span>}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {read.kind === 'conversations' && <ul className="run-read__list">
        {read.conversations.map(item => <li key={item.sessionId}><Link to={item.href}>{item.title}</Link>
          {item.state !== 'read' && <span className="run-read__meta"> · {R.sourceState(item.state)}</span>}</li>)}
      </ul>}
      {read.kind === 'batches' && <ul className="run-read__list">
        {read.batches.map(item => <li key={item.id}><Link to={item.href}>{R.batch(item.observations)}</Link><span className="run-read__meta"> · {R.sourceState(item.state)}</span></li>)}
      </ul>}
      {read.kind === 'documents' && <ul className="run-read__list">
        {read.documents.map(item => <li key={item.id}><Link to={item.href}>{item.title}</Link></li>)}
      </ul>}
    </section>
  );
}

export function RoutineDocumentView({ id, documentId }: { id: RoutineId; documentId: string }) {
  const { t } = useI18n();
  const doc = useResource(`routine-doc:${id}:${documentId}`, (_, signal) => api.routineDocument(id, documentId, signal));
  if (!doc.data) return <p className="routine-page__quiet">{doc.error ? t.routines.unavailable : t.routines.loading}</p>;
  return (
    <PrivateGuard fields={[doc.data]}><article className="routine-doc">
      <h3>{doc.data.title}</h3>
      <Markdown text={doc.data.markdown} className="md" />
      {(doc.data.redacted || doc.data.truncated) && <p className="routine-page__quiet">{t.routines.masked}</p>}
    </article></PrivateGuard>
  );
}

const GROUPS = ['releases', 'papers', 'engineering', 'clinical', 'analysis', 'community'] as const;
export function RoutineSourceList({ id, sources, onChange }: { id: RoutineId; sources: RoutineSources; onChange: () => void }) {
  const { t, f } = useI18n();
  const R = t.routines;
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', url: '', group: 'engineering' as typeof GROUPS[number] });
  const [note, setNote] = useState<string | null>(null);
  const editable = id === 'morning-brief' && sources.editable && sources.version !== null;
  async function run(work: () => Promise<unknown>, done: string) {
    try { await work(); setNote(done); onChange(); }
    catch (error) { setNote((error as { code?: string }).code === 'NEWS_SOURCE_VERSION_CONFLICT' ? R.conflict : R.notSaved); onChange(); }
  }
  const remove = (source: RoutineSource) => run(() => api.briefSourceRemove({ requestId: newIdentity(), expectedVersion: sources.version!, sourceId: source.id, reason: `Removed by ${ownerName()} in Routines` }), R.sourceRemoved(source.label));
  const resume = (source: RoutineSource) => run(() => api.briefSourceResume({ requestId: newIdentity(), expectedVersion: sources.version!, sourceId: source.id, reason: `Resumed by ${ownerName()} in Routines` }), R.sourceResumed(source.label));
  const add = () => run(async () => {
    await api.briefSourceAdd({ requestId: newIdentity(), expectedVersion: sources.version!, reason: `Added by ${ownerName()} in Routines`,
      source: { name: form.name.trim(), url: form.url.trim(), group: form.group, kind: form.group === 'community' ? 'community' : form.group === 'analysis' ? 'analysis' : 'primary' } });
    setForm({ name: '', url: '', group: form.group }); setAdding(false);
  }, R.sourceAdded(form.name.trim()));
  return (
    <div className="routine-sources">
      {!editable && sources.reason && <p className="routine-page__quiet">{sources.reason}</p>}
      <ul className="routine-sources__list">
        {sources.items.map(source => (
          <li key={source.id} className="routine-source">
            <span className="routine-source__main">
              {source.url
                ? <a className="routine-source__name" href={source.url} target="_blank" rel="noreferrer">{source.label}</a>
                : <span className="routine-source__name">{source.label}</span>}
              {source.url && <span className="routine-source__url">{hostOf(source.url)}</span>}
              {source.suspended && (
                <span className="routine-source__suspended">{R.suspendedLine(source.suspended.reason)}
                  {editable && <> · <button type="button" className="routine-source__resume" onClick={() => void resume(source)}>{R.resume}</button></>}
                </span>
              )}
            </span>
            <span className="routine-source__state">{R.sourceState(source.state)}{source.checkedAt ? ` · ${f.relativeTime(source.checkedAt, now)}` : ''}</span>
            {editable && source.removable && <button type="button" className="btn btn--ghost btn--sm" onClick={() => void remove(source)}>{R.remove}</button>}
          </li>
        ))}
      </ul>
      {editable && (adding
        ? <form className="routine-sources__add" onSubmit={event => { event.preventDefault(); void add(); }}>
            <label>{R.sourceName}<input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} required /></label>
            <label>{R.sourceUrl}<input type="url" value={form.url} placeholder="https://" onChange={event => setForm({ ...form, url: event.target.value })} required /></label>
            <label>{R.sourceGroup}
              <Select value={form.group} onChange={event => setForm({ ...form, group: event.target.value as typeof GROUPS[number] })}>
                {GROUPS.map(group => <option key={group} value={group}>{R.group[group]}</option>)}
              </Select>
            </label>
            <div className="routine-sources__buttons">
              <button type="submit" className="btn btn--primary btn--sm">{R.add}</button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAdding(false)}>{R.cancel}</button>
            </div>
          </form>
        : <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAdding(true)}>{R.addSource}</button>)}
      {note && <p className="routine-page__note" role="status">{note}</p>}
      {editable && <SourceHistory version={sources.version!} onChange={onChange} />}
    </div>
  );
}

function SourceHistory({ version, onChange }: { version: number; onChange: () => void }) {
  const { t, f } = useI18n();
  const R = t.routines;
  const now = useNow();
  const [open, setOpen] = useState(false);
  const history = useResource(open ? `brief-sources-history:${version}` : null, (_, signal) => api.briefSourceHistory(signal));
  async function rollback(target: number) {
    try { await api.briefSourceRollback({ requestId: newIdentity(), expectedVersion: version, targetVersion: target, reason: `Rolled back by ${ownerName()} in Routines` }); }
    finally { onChange(); }
  }
  return (
    <details className="routine-sources__history" onToggle={event => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary>{R.history}</summary>
      <ul>
        {(history.data?.changes ?? []).slice().reverse().map(change => (
          <li key={change.id}>
            <span>{R.change[change.action]} · v{change.version} · {f.relativeTime(change.at, now)}</span>
            {change.version < version && change.action !== 'seed' && <button type="button" className="btn btn--ghost btn--sm" onClick={() => void rollback(change.version)}>{R.rollback}</button>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function RoutineReadOnlySettings({ detail }: { detail: RoutineDetailData | null }) {
  const { t } = useI18n();
  const R = t.routines;
  if (!detail) return null;
  return (
    <section className="routine-page__settings" aria-label={R.settings}>
      <ul className="routine-exec">
        {detail.execution.map(stage => (
          <li key={stage.stage}><span className="routine-exec__stage">{stage.stage}</span>
            <span>{[stage.provider === 'claude' ? 'Claude Code' : stage.provider === 'codex' ? 'Codex' : null, stage.model ? modelLabel(stage.model as ModelId) : null, stage.effort].filter(Boolean).join(' · ') || R.unknown}</span></li>
        ))}
      </ul>
      {detail.settings.reason && <p className="routine-page__quiet">{detail.settings.reason}</p>}
    </section>
  );
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** Model, effort and on/off from the board's settings registry; applies from the next run. */
export function RoutineSettings({ id }: { id: WorkflowId }) {
  const { t } = useI18n();
  const R = t.routines;
  const resource = useResource('workflow-settings', (_, signal) => api.workflowSettings(signal));
  const [note, setNote] = useState<string | null>(null);
  const entry: WorkflowSettingsEntry | undefined = resource.data?.entries.find(item => item.id === id);
  if (!entry) return null;
  async function save(change: Partial<{ model: ModelId; effort: ModelEffort | null; enabled: boolean }>) {
    if (!entry) return;
    try {
      const result = await api.updateWorkflowSettings(id, { requestId: newIdentity(), expectedVersion: entry.version, settings: withProvider({ ...entry.settings, ...change }), reason: `Changed by ${ownerName()} in Routines` });
      setNote(result.status === 'applied' ? R.saved : R.confirm);
      resource.reload();
      void refreshPersonalAgents();
    } catch { setNote(R.notSaved); }
  }
  const { settings, capabilities } = entry;
  return (
    <section className="routine-page__settings" aria-label={R.settings}>
      <div className="routine-page__row">
        <label>{R.model}
          <Select value={settings.model} onChange={event => void save({ model: event.target.value as ModelId })}>
            {capabilities.models.map(model => <option key={model} value={model}>{modelLabel(model)}</option>)}
          </Select>
        </label>
        <label>{R.effort}
          <Select value={settings.effort ?? ''} onChange={event => void save({ effort: (event.target.value || null) as ModelEffort | null })}>
            {capabilities.nativeEffort && <option value="">{R.defaultEffort}</option>}
            {capabilities.efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
          </Select>
        </label>
        {settings.limits.kind === 'claude' && <label className="routine-page__toggle">
          <input type="checkbox" checked={settings.enabled} onChange={event => void save({ enabled: event.target.checked })} />{R.enabled}
        </label>}
      </div>
      {settings.limits.kind !== 'claude' && <CodexLimits entry={entry} onSave={change => void save(change)} />}
      {settings.limits.kind === 'claude' && <ClaudeBudget key={entry.version} entry={entry} onSave={change => void save(change)} />}
      {note && <p className="routine-page__note" role="status">{note}</p>}
    </section>
  );
}

/**
 * A Claude role (Coach, Tutor): its daily budget as the CLI reports it; raising it asks for a confirmation.
 * The Tutor also chooses its turn-limit policy. "No Board turn limits" (native) is saved only by your Save:
 * never preselected, never written on render. Saving it keeps every other setting (the per-turn numbers stay
 * stored for a return) and clears the daily cap, as the native policy requires.
 */
function ClaudeBudget({ entry, onSave }: { entry: WorkflowSettingsEntry; onSave: (change: Partial<WorkflowSettingsEntry['settings']>) => void }) {
  const { t } = useI18n();
  const R = t.routines;
  const policyId = useId();
  const limits = entry.settings.limits.kind === 'claude' ? entry.settings.limits : null;
  const saved = limits?.policy ?? 'bounded';
  const [policy, setPolicy] = useState<'bounded' | 'native'>(saved);
  const [budget, setBudget] = useState<number | ''>(limits?.maxBudgetPerDay ?? '');
  if (!limits) return null;
  // Offered for the Tutor, the one role this policy applies to; a role already on it still shows it.
  const choosable = entry.id === 'tutor' || saved === 'native';
  const native = policy === 'native';
  const value = budget === '' ? null : budget;
  const changed = policy !== saved || (!native && value !== limits.maxBudgetPerDay);
  function submit() {
    if (!limits || !changed) return;
    if (!choosable) { onSave({ limits: { ...limits, maxBudgetPerDay: value } }); return; }
    onSave({ limits: native ? { ...limits, policy: 'native', maxBudgetPerDay: null } : { ...limits, policy: 'bounded', maxBudgetPerDay: value } });
  }
  return (
    <form className="routine-page__row routine-limits" onSubmit={event => { event.preventDefault(); submit(); }}>
      {choosable && (
        <fieldset className="routine-policy" aria-describedby={`${policyId}-hint`}>
          <legend>{R.limitPolicy}</legend>
          <div className="segmented" role="radiogroup" aria-label={R.limitPolicy}>
            {(['bounded', 'native'] as const).map(option => (
              <button key={option} type="button" role="radio" aria-checked={policy === option} className="segmented__item" onClick={() => setPolicy(option)}>
                {option === 'native' ? R.policyNative : R.policyBounded}
              </button>
            ))}
          </div>
          <p id={`${policyId}-hint`} className="routine-page__quiet routine-limits__hint">
            {native ? R.policyNativeHint : R.policyBoundedHint}{native && saved !== 'native' ? ` ${R.policyKept}` : ''}
          </p>
        </fieldset>
      )}
      {!native && <label>{R.budgetPerDay}<input type="number" min={1} max={500} value={budget} placeholder={R.noBudget}
        onChange={event => setBudget(event.target.value === '' ? '' : Number(event.target.value))} /></label>}
      <button type="submit" className="btn btn--primary btn--sm" disabled={!changed}>{R.saveLimits}</button>
    </form>
  );
}

/** The Reader's model picks its runtime (15/11): a Claude model keeps the caps as `calls`, a Codex model as `codex`. */
function withProvider(settings: WorkflowSettingsEntry['settings']): WorkflowSettingsEntry['settings'] {
  if (settings.limits.kind === 'claude') return settings;
  const provider = providerOfModel(settings.model);
  return { ...settings, provider, limits: { ...settings.limits, kind: provider === 'codex' ? 'codex' : 'calls' } };
}

/**
 * The Reader: on/off and its daily caps, sent together so one
 * change asks for one confirmation. It runs on a subscription: the caps are
 * calls and tokens, not money.
 */
function CodexLimits({ entry, onSave }: { entry: WorkflowSettingsEntry; onSave: (change: Partial<WorkflowSettingsEntry['settings']>) => void }) {
  const { t } = useI18n();
  const R = t.routines;
  const limits = entry.settings.limits.kind !== 'claude' ? entry.settings.limits : null;
  const [enabled, setEnabled] = useState(entry.settings.enabled);
  const [calls, setCalls] = useState(limits?.maxCallsPerDay ?? 8);
  const [tokens, setTokens] = useState(limits?.maxTokensPerDay ?? 100_000);
  if (!limits) return null;
  const changed = enabled !== entry.settings.enabled || calls !== limits.maxCallsPerDay || tokens !== limits.maxTokensPerDay;
  return (
    <form className="routine-page__row routine-limits" onSubmit={event => { event.preventDefault(); onSave({ enabled, limits: { ...limits, maxCallsPerDay: calls, maxTokensPerDay: tokens } }); }}>
      <label className="routine-page__toggle"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />{R.enabled}</label>
      <label>{R.callsPerDay}<input type="number" min={1} max={1000} value={calls} onChange={event => setCalls(Number(event.target.value))} /></label>
      <label>{R.tokensPerDay}<input type="number" min={1000} step={1000} max={20_000_000} value={tokens} onChange={event => setTokens(Number(event.target.value))} /></label>
      <button type="submit" className="btn btn--primary btn--sm" disabled={!changed}>{R.saveLimits}</button>
      <p className="routine-page__quiet routine-limits__hint">{R.limitsHint}</p>
    </form>
  );
}
