import { useEffect, useMemo, useState } from 'react';
import {
  GraduationCap,
  History,
  Play,
  Plus,
  Radar,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  CUSTOM_WORKFLOW_TEMPLATES,
  WORKFLOW_AGENT_OPTIONS,
  formatScheduleSummary,
  normalizeTimeOfDay,
  parseNaturalWorkflowPrompt,
  type CustomWorkflow,
  type CustomWorkflowAgentId,
  type CustomWorkflowCadence,
  type CustomWorkflowCategory,
  type CustomWorkflowCreateInput,
  type CustomWorkflowSource,
  type CustomWorkflowTemplate,
} from '../../shared/custom-workflows';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import { ProviderGlyph } from './Glyphs';

export function TemplateIcon({ icon, size = 16 }: { icon: CustomWorkflowTemplate['icon']; size?: number }) {
  switch (icon) {
    case 'radar':
      return <Radar size={size} aria-hidden="true" />;
    case 'zap':
      return <Zap size={size} aria-hidden="true" />;
    case 'history':
      return <History size={size} aria-hidden="true" />;
    case 'graduation-cap':
      return <GraduationCap size={size} aria-hidden="true" />;
    case 'sparkles':
    default:
      return <Sparkles size={size} aria-hidden="true" />;
  }
}

const CADENCE_OPTIONS: ReadonlyArray<{ id: CustomWorkflowCadence; en: string; fr: string }> = [
  { id: 'daily', en: 'Daily', fr: 'Chaque jour' },
  { id: 'every_45m', en: 'Every 45m', fr: 'Toutes les 45 min' },
  { id: 'every_30m', en: 'Every 30m', fr: 'Toutes les 30 min' },
  { id: 'hourly', en: 'Hourly', fr: 'Chaque heure' },
  { id: 'weekdays', en: 'Weekdays', fr: 'Jours ouvrés' },
  { id: 'weekly', en: 'Weekly', fr: 'Hebdomadaire' },
  { id: 'manual', en: 'Manual', fr: 'À la demande' },
];

const WEEKDAYS = [
  { value: 1, en: 'Monday', fr: 'Lundi' },
  { value: 2, en: 'Tuesday', fr: 'Mardi' },
  { value: 3, en: 'Wednesday', fr: 'Mercredi' },
  { value: 4, en: 'Thursday', fr: 'Jeudi' },
  { value: 5, en: 'Friday', fr: 'Vendredi' },
  { value: 6, en: 'Saturday', fr: 'Samedi' },
  { value: 0, en: 'Sunday', fr: 'Dimanche' },
] as const;

export async function customWorkflowFetch<T>(
  path: string,
  opts: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = opts.method ?? 'GET';
  if (method !== 'GET' && isObserver()) {
    throw new Error('Observer mode is read-only.');
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-Master-Board-Action'] = 'local';
  }
  const res = await fetch(path, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
    signal: opts.signal,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  if (!res.ok) {
    const msg = typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export interface WorkflowBuilderDrawerProps {
  open: boolean;
  editing: CustomWorkflow | null;
  initialTemplate?: CustomWorkflowTemplate | null;
  onClose: () => void;
  onSaved: (workflow: CustomWorkflow, opts?: { ran?: boolean }) => void;
}

export function WorkflowBuilderDrawer({
  open,
  editing,
  initialTemplate = null,
  onClose,
  onSaved,
}: WorkflowBuilderDrawerProps) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();

  const [nlInput, setNlInput] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [category, setCategory] = useState<CustomWorkflowCategory>('intelligence');
  const [cadence, setCadence] = useState<CustomWorkflowCadence>('daily');
  const [timeOfDay, setTimeOfDay] = useState('08:00');
  const [dayOfWeek, setDayOfWeek] = useState<number>(1);
  const [agentId, setAgentId] = useState<CustomWorkflowAgentId>('claude-sonnet');
  const [sources, setSources] = useState<CustomWorkflowSource[]>([]);
  const [sourceDraft, setSourceDraft] = useState('');
  const [prompt, setPrompt] = useState('');
  const [autoRepairOnError, setAutoRepairOnError] = useState(true);
  const [repairAgentId, setRepairAgentId] = useState<CustomWorkflowAgentId>('claude-opus');
  const [saving, setSaving] = useState<'save' | 'run' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live instant parse preview as the user types a natural sentence
  const parsedPreview = useMemo(
    () => (nlInput.trim().length >= 4 ? parseNaturalWorkflowPrompt(nlInput) : null),
    [nlInput],
  );

  // Hydrate form whenever drawer opens or editing target / initial template changes
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(null);
    setSourceDraft('');
    if (editing) {
      setNlInput('');
      setSelectedTemplateId(editing.templateId);
      setTitle(editing.title);
      setPurpose(editing.purpose);
      setCategory(editing.category);
      setCadence(editing.schedule.cadence);
      setTimeOfDay(normalizeTimeOfDay(editing.schedule.timeOfDay, '08:00'));
      setDayOfWeek(editing.schedule.dayOfWeek ?? 1);
      setAgentId(editing.agentId);
      setSources(editing.sources);
      setPrompt(editing.prompt);
      setAutoRepairOnError(editing.autoRepairOnError);
      setRepairAgentId(editing.repairAgentId);
      return;
    }
    if (initialTemplate) {
      setNlInput('');
      setSelectedTemplateId(initialTemplate.id);
      setTitle(fr ? initialTemplate.title.fr : initialTemplate.title.en);
      setPurpose(fr ? initialTemplate.purpose.fr : initialTemplate.purpose.en);
      setCategory(initialTemplate.category);
      setCadence(initialTemplate.schedule.cadence);
      setTimeOfDay(normalizeTimeOfDay(initialTemplate.schedule.timeOfDay, '08:00'));
      setDayOfWeek(initialTemplate.schedule.dayOfWeek ?? 1);
      setAgentId(initialTemplate.agentId);
      setSources([...initialTemplate.sources]);
      setPrompt(fr ? initialTemplate.prompt.fr : initialTemplate.prompt.en);
      setAutoRepairOnError(initialTemplate.autoRepairOnError);
      setRepairAgentId(initialTemplate.repairAgentId);
      return;
    }
    setNlInput('');
    setSelectedTemplateId(null);
    setTitle('');
    setPurpose('');
    setCategory('intelligence');
    setCadence('daily');
    setTimeOfDay('08:00');
    setDayOfWeek(1);
    setAgentId('claude-sonnet');
    setSources([]);
    setPrompt('');
    setAutoRepairOnError(true);
    setRepairAgentId('claude-opus');
  }, [open, editing, initialTemplate, fr]);

  // Escape closes drawer (Board UI Design Principle 8)
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const scheduleSummary = useMemo(
    () => formatScheduleSummary(cadence, timeOfDay, dayOfWeek),
    [cadence, timeOfDay, dayOfWeek],
  );

  if (!open || observer) return null;

  function applyTemplate(tpl: CustomWorkflowTemplate) {
    setSelectedTemplateId(tpl.id);
    setTitle(fr ? tpl.title.fr : tpl.title.en);
    setPurpose(fr ? tpl.purpose.fr : tpl.purpose.en);
    setCategory(tpl.category);
    setCadence(tpl.schedule.cadence);
    setTimeOfDay(normalizeTimeOfDay(tpl.schedule.timeOfDay, '08:00'));
    setDayOfWeek(tpl.schedule.dayOfWeek ?? 1);
    setAgentId(tpl.agentId);
    setSources([...tpl.sources]);
    setPrompt(fr ? tpl.prompt.fr : tpl.prompt.en);
    setAutoRepairOnError(tpl.autoRepairOnError);
    setRepairAgentId(tpl.repairAgentId);
    setError(null);
  }

  function applyNaturalDraft() {
    if (!nlInput.trim()) return;
    const draft = parseNaturalWorkflowPrompt(nlInput);
    setSelectedTemplateId(null);
    setTitle(draft.title);
    setPurpose(draft.purpose);
    setCategory(draft.category);
    setCadence(draft.schedule.cadence);
    setTimeOfDay(draft.schedule.timeOfDay);
    if (draft.schedule.dayOfWeek !== undefined) setDayOfWeek(draft.schedule.dayOfWeek);
    setAgentId(draft.agentId);
    setRepairAgentId(draft.repairAgentId);
    setAutoRepairOnError(draft.autoRepairOnError);
    setSources(draft.sources);
    setPrompt(draft.prompt);
    setError(null);
  }

  function addSource() {
    const raw = sourceDraft.trim();
    if (!raw) return;
    let src: CustomWorkflowSource;
    if (/^https?:\/\//i.test(raw)) {
      let host = raw;
      try {
        host = new URL(raw).hostname.replace(/^www\./, '');
      } catch {
        // keep raw
      }
      src = { kind: 'url', label: host, value: raw };
    } else if (/^r\/[a-z0-9_]+$/i.test(raw)) {
      src = { kind: 'reddit', label: raw, value: `reddit:${raw.slice(2)}` };
    } else {
      src = { kind: 'custom', label: raw, value: raw };
    }
    if (!sources.some((s) => s.value.toLowerCase() === src.value.toLowerCase())) {
      setSources([...sources, src]);
    }
    setSourceDraft('');
  }

  function removeSource(value: string) {
    setSources(sources.filter((s) => s.value !== value));
  }

  async function submit(runImmediately: boolean) {
    // If user typed in the NL quick bar and clicked Create right away, parse it automatically.
    let finalTitle = title.trim();
    let finalPrompt = prompt.trim();
    let finalPurpose = purpose.trim();
    let finalCadence = cadence;
    let finalTime = timeOfDay;
    let finalDay = dayOfWeek;
    let finalAgent = agentId;
    let finalSources = sources;
    let finalCategory = category;

    if ((!finalTitle || !finalPrompt) && nlInput.trim()) {
      const draft = parseNaturalWorkflowPrompt(nlInput);
      if (!finalTitle) finalTitle = draft.title;
      if (!finalPrompt) finalPrompt = draft.prompt;
      if (!finalPurpose) finalPurpose = draft.purpose;
      if (finalSources.length === 0) finalSources = draft.sources;
      finalCadence = draft.schedule.cadence;
      finalTime = draft.schedule.timeOfDay;
      if (draft.schedule.dayOfWeek !== undefined) finalDay = draft.schedule.dayOfWeek;
      finalAgent = draft.agentId;
      finalCategory = draft.category;
    }

    if (!finalTitle) {
      setError(fr ? 'Donne un titre ou décris ton workflow ci-dessus.' : 'Enter a title or describe your workflow above.');
      return;
    }
    if (!finalPrompt) {
      setError(fr ? 'Ajoute les instructions de l’agent.' : 'Add instructions for the agent.');
      return;
    }

    setSaving(runImmediately ? 'run' : 'save');
    setError(null);
    try {
      const payload: CustomWorkflowCreateInput = {
        title: finalTitle,
        purpose: finalPurpose || finalPrompt.slice(0, 140),
        category: finalCategory,
        templateId: selectedTemplateId,
        prompt: finalPrompt,
        sources: finalSources,
        schedule: {
          cadence: finalCadence,
          timeOfDay: finalTime,
          ...(finalCadence === 'weekly' ? { dayOfWeek: finalDay } : {}),
        },
        agentId: finalAgent,
        enabled: editing ? editing.enabled : true,
        autoRepairOnError,
        repairAgentId,
      };

      const saved = editing
        ? await customWorkflowFetch<CustomWorkflow>(`/api/custom-workflows/${encodeURIComponent(editing.id)}`, {
            method: 'PATCH',
            body: {
              title: payload.title,
              purpose: payload.purpose,
              category: payload.category,
              prompt: payload.prompt,
              sources: payload.sources,
              schedule: payload.schedule,
              agentId: payload.agentId,
              autoRepairOnError: payload.autoRepairOnError,
              repairAgentId: payload.repairAgentId,
            },
          })
        : await customWorkflowFetch<CustomWorkflow>('/api/custom-workflows', {
            method: 'POST',
            body: payload,
          });

      if (runImmediately) {
        const res = await customWorkflowFetch<{ workflow: CustomWorkflow }>(
          `/api/custom-workflows/${encodeURIComponent(saved.id)}/run`,
          { method: 'POST', body: { trigger: 'manual' } },
        );
        onSaved(res.workflow, { ran: true });
      } else {
        onSaved(saved, { ran: false });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : fr ? 'Impossible d’enregistrer le workflow.' : 'Could not save workflow.');
    } finally {
      setSaving(null);
    }
  }

  const needsTime = cadence === 'daily' || cadence === 'weekdays' || cadence === 'weekly';

  return (
    <div
      className="wfs-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wfs-drawer-title"
      data-testid="workflow-builder-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="wfs-drawer">
        <header className="wfs-drawer__head">
          <div>
            <h2 id="wfs-drawer-title">
              {editing
                ? fr ? 'Modifier le workflow' : 'Edit workflow'
                : fr ? 'Nouveau workflow' : 'New workflow'}
            </h2>
            <p>
              {fr
                ? 'Décris ce que tu veux en langage naturel ou pars d’un modèle.'
                : 'Describe what you want in plain language or start from a template.'}
            </p>
          </div>
          <button
            type="button"
            className="wfs-act wfs-act--icon"
            onClick={onClose}
            aria-label={fr ? 'Fermer' : 'Close'}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="wfs-drawer__body">
          {/* 1. Natural Language Quick-Create Bar */}
          {!editing && (
            <section className="wfs-nl-box" aria-label={fr ? 'Création en langage naturel' : 'Natural language quick-create'}>
              <label htmlFor="wfs-nl-input" className="wfs-nl-box__label">
                <Wand2 size={15} aria-hidden="true" />
                {fr ? 'Décris ton workflow en une phrase' : 'Describe your workflow in one sentence'}
              </label>
              <div className="wfs-nl-box__row">
                <textarea
                  id="wfs-nl-input"
                  data-testid="workflow-nl-input"
                  value={nlInput}
                  onChange={(e) => setNlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      applyNaturalDraft();
                    }
                  }}
                  placeholder={
                    fr
                      ? 'Ex : Chaque matin à 8h résume HN, Product Hunt et les papiers HF avec des insights lancement produit'
                      : 'e.g. Every morning at 8am summarize HN, Product Hunt and HF papers with product launch insights'
                  }
                />
                <button
                  type="button"
                  className="wfs-act"
                  data-testid="workflow-nl-apply"
                  onClick={applyNaturalDraft}
                  disabled={!nlInput.trim()}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  {fr ? 'Remplir' : 'Auto-fill'}
                </button>
              </div>
              {parsedPreview && (
                <div className="wfs-nl-hints" data-testid="workflow-nl-preview">
                  <span className="wfs-pill wfs-pill--accent">{parsedPreview.schedule.summary}</span>
                  {parsedPreview.matchedHints.map((hint) => (
                    <span key={hint} className="wfs-pill">
                      {hint}
                    </span>
                  ))}
                  {parsedPreview.autoRepairOnError && (
                    <span className="wfs-pill wfs-pill--live">
                      <ShieldCheck size={12} aria-hidden="true" />
                      {fr ? 'Auto-debug actif' : 'Auto-debug ON'}
                    </span>
                  )}
                </div>
              )}
            </section>
          )}

          {/* 2. 5 1-Click Templates */}
          {!editing && (
            <div className="wfs-field">
              <span className="wfs-field__label">
                {fr ? 'Ou choisis un modèle prêt à l’emploi' : 'Or pick a 1-click template'}
              </span>
              <div className="wfs-tpl-strip" data-testid="workflow-template-strip">
                {CUSTOM_WORKFLOW_TEMPLATES.map((tpl) => {
                  const active = selectedTemplateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      className={`wfs-tpl-chip${active ? ' is-on' : ''}`}
                      data-template-id={tpl.id}
                      onClick={() => applyTemplate(tpl)}
                    >
                      <span className="wfs-tpl-chip__top">
                        <TemplateIcon icon={tpl.icon} size={14} />
                        <span>{fr ? tpl.title.fr : tpl.title.en}</span>
                      </span>
                      <span className="wfs-tpl-chip__sub">{fr ? tpl.cadenceLabel.fr : tpl.cadenceLabel.en}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Name & Purpose */}
          <div className="wfs-field">
            <label htmlFor="wfs-title" className="wfs-field__label">
              {fr ? 'Nom du workflow' : 'Workflow name'}
            </label>
            <input
              id="wfs-title"
              type="text"
              data-testid="workflow-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={fr ? 'Radar Produit & IA du matin' : 'Morning Product & AI Radar'}
            />
          </div>

          {/* 4. Natural Cadence Picker */}
          <div className="wfs-field">
            <span className="wfs-field__label">{fr ? 'Fréquence' : 'Schedule'}</span>
            <div className="wfs-cadence-row" role="radiogroup" aria-label={fr ? 'Fréquence' : 'Schedule'}>
              {CADENCE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={cadence === opt.id}
                  className={`wfs-cadence-pill${cadence === opt.id ? ' is-on' : ''}`}
                  onClick={() => setCadence(opt.id)}
                >
                  {fr ? opt.fr : opt.en}
                </button>
              ))}
            </div>
            {needsTime && (
              <div className="wfs-schedule-extra">
                {cadence === 'weekly' && (
                  <select
                    aria-label={fr ? 'Jour de la semaine' : 'Day of week'}
                    value={dayOfWeek}
                    onChange={(e) => setDayOfWeek(Number(e.target.value))}
                  >
                    {WEEKDAYS.map((d) => (
                      <option key={d.value} value={d.value}>
                        {fr ? d.fr : d.en}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="time"
                  aria-label={fr ? 'Heure d’exécution' : 'Run time'}
                  value={timeOfDay}
                  onChange={(e) => setTimeOfDay(e.target.value)}
                />
                <span className="wfs-field__hint">{scheduleSummary}</span>
              </div>
            )}
          </div>

          {/* 5. Natural Agent Picker */}
          <div className="wfs-field">
            <span className="wfs-field__label">{fr ? 'Agent qui exécute le workflow' : 'Agent running this workflow'}</span>
            <div className="wfs-agent-grid" role="radiogroup" aria-label={fr ? 'Choisir l’agent' : 'Select agent'}>
              {WORKFLOW_AGENT_OPTIONS.map((opt) => {
                const active = agentId === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-agent-option={opt.id}
                    className={`wfs-agent-card${active ? ' is-on' : ''}`}
                    onClick={() => setAgentId(opt.id)}
                  >
                    <span className="wfs-agent-card__head">
                      <ProviderGlyph provider={opt.provider} size={15} />
                      <span>{opt.label}</span>
                    </span>
                    <span className="wfs-agent-card__badge">{opt.badge}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6. Sources */}
          <div className="wfs-field">
            <span className="wfs-field__label">{fr ? 'Sources à consulter' : 'Sources to read'}</span>
            {sources.length > 0 && (
              <div className="wfs-sources-list">
                {sources.map((src) => (
                  <span key={src.value} className="wfs-source-tag">
                    <span>{src.label}</span>
                    <button
                      type="button"
                      onClick={() => removeSource(src.value)}
                      aria-label={fr ? `Retirer ${src.label}` : `Remove ${src.label}`}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="wfs-source-add">
              <input
                type="text"
                value={sourceDraft}
                onChange={(e) => setSourceDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addSource();
                  }
                }}
                placeholder={fr ? 'Ajouter une URL, r/subreddit, RSS ou source…' : 'Add URL, r/subreddit, RSS feed, or source…'}
              />
              <button type="button" className="wfs-act" onClick={addSource} disabled={!sourceDraft.trim()}>
                <Plus size={14} aria-hidden="true" />
                {fr ? 'Ajouter' : 'Add'}
              </button>
            </div>
          </div>

          {/* 7. Instructions / Prompt */}
          <div className="wfs-field">
            <label htmlFor="wfs-prompt" className="wfs-field__label">
              {fr ? 'Instructions pour l’agent' : 'Instructions for the agent'}
            </label>
            <textarea
              id="wfs-prompt"
              data-testid="workflow-prompt-input"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                fr
                  ? 'Explique ce que l’agent doit lire, analyser et te livrer…'
                  : 'Explain what the agent should inspect, synthesize, and deliver…'
              }
            />
          </div>

          {/* 8. Auto-Debug on Bug Switch */}
          <div className="wfs-autorepair-box" data-testid="workflow-autorepair-box">
            <div
              className="wfs-toggle-row"
              onClick={() => setAutoRepairOnError((v) => !v)}
            >
              <div className="wfs-toggle-row__copy">
                <span className="wfs-toggle-row__title">
                  <ShieldCheck size={15} aria-hidden="true" />
                  {fr ? 'Auto-debug dès qu’un bug survient' : 'Auto-debug on bug'}
                </span>
                <span className="wfs-toggle-row__desc">
                  {fr
                    ? 'Si ce workflow échoue, confie immédiatement l’erreur et les logs à un agent pour diagnostiquer et corriger.'
                    : 'When this workflow fails, immediately hand the error + logs to an agent to diagnose & fix.'}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoRepairOnError}
                data-testid="workflow-autorepair-switch"
                className={`wfs-switch${autoRepairOnError ? ' is-on' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setAutoRepairOnError((v) => !v);
                }}
                aria-label={fr ? 'Activer l’auto-debug en cas de bug' : 'Toggle auto-debug on bug'}
              >
                <span className="wfs-switch__knob" />
              </button>
            </div>

            {autoRepairOnError && (
              <div className="wfs-field">
                <label htmlFor="wfs-repair-agent" className="wfs-field__hint">
                  {fr ? 'Agent chargé de réparer ce workflow' : 'Preferred repair agent'}
                </label>
                <select
                  id="wfs-repair-agent"
                  value={repairAgentId}
                  onChange={(e) => setRepairAgentId(e.target.value as CustomWorkflowAgentId)}
                >
                  {WORKFLOW_AGENT_OPTIONS.filter((a) => a.role === null).map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label} — {opt.badge}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {error && (
            <p className="wfs-row__feedback wfs-row__feedback--err" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="wfs-drawer__foot">
          <button type="button" className="wfs-act" onClick={onClose} disabled={saving !== null}>
            {fr ? 'Annuler' : 'Cancel'}
          </button>
          <div className="wfs-drawer__foot-right">
            <button
              type="button"
              className="wfs-act"
              data-testid="workflow-save-btn"
              onClick={() => void submit(false)}
              disabled={saving !== null}
            >
              {saving === 'save'
                ? fr ? 'Enregistrement…' : 'Saving…'
                : editing
                  ? fr ? 'Enregistrer' : 'Save changes'
                  : fr ? 'Créer le workflow' : 'Create workflow'}
            </button>
            <button
              type="button"
              className="wfs-btn-primary"
              data-testid="workflow-save-run-btn"
              onClick={() => void submit(true)}
              disabled={saving !== null}
            >
              <Play size={14} aria-hidden="true" />
              {saving === 'run'
                ? fr ? 'Lancement…' : 'Running…'
                : editing
                  ? fr ? 'Enregistrer & lancer' : 'Save & run now'
                  : fr ? 'Créer & lancer' : 'Create & run now'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
