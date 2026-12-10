import { useId, useRef, useState } from 'react';
import { Check, ExternalLink, LoaderCircle, Plus, Send, ShieldAlert, Square, Terminal, X } from 'lucide-react';
import type { T3ApprovalRow, T3OverviewView, T3ThreadSummary, T3WorkGroup } from '../../../shared/t3-chat';
import { formatT3Duration } from '../../../shared/t3-chat';
import type { TeamNode } from '../../../shared/agents-team';
import { api } from '../../api';
import { Link, paths } from '../../router';
import { useResource, useVisibleInterval } from '../../lib/hooks';
import { isObserver } from '../../lib/uiTelemetry';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { useI18n } from '../../i18n';
import { groupT3ThreadsByProject, isHelperActive } from '../../lib/missionControl';
import { useT3Thread } from '../../lib/t3Timeline';
import { Dialog } from '../Dialog';
import { useTeamWords } from './TeamContext';

export function useT3MissionOverview() {
  const res = useResource('mc-t3-overview', (_key, signal) => api.t3Overview(false, signal));
  useVisibleInterval(() => { void res.refresh(); }, 15_000);
  return res;
}

function providerLabel(provider: string | null): string | null {
  if (!provider) return null;
  const low = provider.toLowerCase();
  if (low.includes('claude')) return 'Claude';
  if (low.includes('codex') || low.includes('openai')) return 'Codex';
  if (low.includes('gemini') || low.includes('antigravity')) return 'Gemini';
  return provider;
}

/**
 * Top telemetry bar for Mission Control: displays real evidenced counts only
 * (managers active, helpers working, Board decisions waiting, T3 threads/approvals)
 * plus an honest "New thread" launcher when T3 allows orchestration operations.
 */
export function MissionControlBar({
  mains,
  allNodes,
  overview,
  onCreated,
}: {
  mains: readonly TeamNode[];
  allNodes: readonly TeamNode[];
  overview: T3OverviewView | null;
  onCreated: () => void;
}) {
  const { fr } = useTeamWords();
  const observer = isObserver();
  const [newOpen, setNewOpen] = useState(false);

  const activeManagers = mains.filter(n => n.presence.state === 'working').length;
  const activeHelpers = allNodes.filter(n => !n.mainId && isHelperActive(n)).length;
  const openDecisions = new Set(mains.flatMap(n => n.familyCardIds)).size;
  const liveT3 = overview?.engine.state === 'connected'
    ? overview.threads.filter(t => !t.archived && (t.working || t.status === 'working'))
    : [];
  const t3Approvals = overview?.engine.state === 'connected'
    ? overview.threads.filter(t => !t.archived && t.waitingForApproval).length
    : 0;
  const canLaunch = Boolean(!observer && overview?.engine.state === 'connected' && overview.canOperate && overview.projects.length > 0);

  return (
    <section className="mc-bar" aria-label={fr ? 'Télémétrie de contrôle' : 'Mission control telemetry'}>
      <div className="mc-bar__stats">
        <span className={`mc-stat${activeManagers > 0 ? ' is-live' : ''}`}>
          <span className="mc-stat__dot" aria-hidden="true" />
          <strong>{activeManagers}</strong> {fr ? (activeManagers === 1 ? 'manager actif' : 'managers actifs') : (activeManagers === 1 ? 'manager active' : 'managers active')}
        </span>
        {activeHelpers > 0 && (
          <span className="mc-stat is-live">
            <span className="mc-stat__dot" aria-hidden="true" />
            <strong>{activeHelpers}</strong> {fr ? (activeHelpers === 1 ? 'sous-agent actif' : 'sous-agents actifs') : (activeHelpers === 1 ? 'sub-agent active' : 'sub-agents active')}
          </span>
        )}
        {openDecisions > 0 && (
          <Link className="mc-stat mc-stat--decision" to={paths.inbox()}>
            <strong>{openDecisions}</strong> {fr ? (openDecisions === 1 ? 'décision Board' : 'décisions Board') : (openDecisions === 1 ? 'Board decision' : 'Board decisions')}
          </Link>
        )}
        {liveT3.length > 0 && (
          <span className="mc-stat is-live">
            <Terminal size={14} aria-hidden="true" />
            <strong>{liveT3.length}</strong> {fr ? (liveT3.length === 1 ? 'fil T3 actif' : 'fils T3 actifs') : (liveT3.length === 1 ? 'T3 thread running' : 'T3 threads running')}
          </span>
        )}
        {t3Approvals > 0 && (
          <span className="mc-stat mc-stat--approval">
            <ShieldAlert size={14} aria-hidden="true" />
            <strong>{t3Approvals}</strong> {fr ? (t3Approvals === 1 ? 'fil en attente d’approbation' : 'fils en attente d’approbation') : (t3Approvals === 1 ? 'thread awaiting approval' : 'threads awaiting approval')}
          </span>
        )}
      </div>
      {canLaunch && overview && (
        <button type="button" className="btn btn--secondary btn--sm mc-bar__launch" onClick={() => setNewOpen(true)}>
          <Plus size={14} aria-hidden="true" />
          {fr ? 'Nouveau fil' : 'New thread'}
        </button>
      )}
      {newOpen && canLaunch && overview && (
        <NewT3ThreadDialog
          overview={overview}
          onClose={() => setNewOpen(false)}
          onCreated={() => { setNewOpen(false); onCreated(); }}
        />
      )}
    </section>
  );
}

function NewT3ThreadDialog({
  overview,
  onClose,
  onCreated,
}: {
  overview: T3OverviewView;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { fr } = useTeamWords();
  const { t } = useI18n();
  const privacy = usePrivacy();
  const [projectId, setProjectId] = useState(overview.projects[0]?.id ?? '');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectInputId = useId();
  const promptInputId = useId();

  const canSubmit = Boolean(!isObserver() && overview.canOperate && overview.projects.some(p => p.id === projectId));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || !prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.t3CreateThread({ projectId, prompt: prompt.trim() });
      onCreated();
    } catch {
      setError(fr ? 'Impossible de lancer le fil.' : 'Could not start the thread.');
      setBusy(false);
    }
  }

  return (
    <Dialog open title={fr ? 'Nouveau fil T3' : 'New T3 thread'} onClose={onClose}>
      <form className="dialog__body mc-new-thread" onSubmit={e => void submit(e)}>
        <p className="mc-new-thread__note">
          {fr
            ? 'Lance un nouveau fil racine dans le projet choisi (pas un sous-agent rattaché).'
            : 'Starts a new top-level thread at the chosen project root.'}
        </p>
        <label htmlFor={projectInputId}>{fr ? 'Projet' : 'Project'}</label>
        <select id={projectInputId} value={projectId} onChange={e => setProjectId(e.target.value)} disabled={busy}>
          {overview.projects.map(p => <option key={p.id} value={p.id}>{!privacy.reveal && privateRow([p.title]) ? t.privacy.conversation : p.title}</option>)}
        </select>
        <label htmlFor={promptInputId}>{fr ? 'Consigne' : 'Prompt'}</label>
        <textarea id={promptInputId} rows={3} value={prompt} onChange={e => setPrompt(e.target.value)} disabled={busy}
          placeholder={fr ? 'Que doit faire ce fil ?' : 'What should this thread do?'} />
        {error && <p className="mc-error" role="alert">{error}</p>}
        <div className="dialog__actions">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>{fr ? 'Annuler' : 'Cancel'}</button>
          <button type="submit" className="btn btn--primary" disabled={busy || !canSubmit || !prompt.trim()}>
            {busy ? (fr ? 'Lancement…' : 'Starting…') : (fr ? 'Lancer le fil' : 'Start thread')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Project-grouped T3 threads + inline selected-thread inspector.
 * Observer mode receives an empty overview from the server and renders nothing private.
 */
export function MissionControlT3Section({
  overview,
  onRefresh,
}: {
  overview: T3OverviewView | null;
  onRefresh: () => void;
}) {
  const { fr } = useTeamWords();
  const { t } = useI18n();
  const privacy = usePrivacy();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const groups = groupT3ThreadsByProject(overview, {
    unassignedLabel: fr ? 'Sans projet' : 'Unassigned project',
    maskedLabel: t.privacy.conversation,
    isPrivate: fields => !privacy.reveal && privateRow([...fields]),
  });

  if (groups.length === 0) return null;

  const selectedEntry = selectedId
    ? groups.flatMap(g => g.threads.map(item => ({ ...item, projectTitle: g.projectTitle }))).find(x => x.thread.id === selectedId) ?? null
    : null;

  return (
    <section className="mc-t3" aria-label={fr ? 'Fils T3 par projet' : 'T3 threads by project'}>
      <div className="mc-t3__head">
        <h2>{fr ? 'Orchestration T3 par projet' : 'T3 orchestration by project'}</h2>
        <Link className="mc-t3__studio" to={paths.t3Studio()}>
          {fr ? 'Ouvrir T3 Studio' : 'Open T3 Studio'}
          <ExternalLink size={14} aria-hidden="true" />
        </Link>
      </div>
      <div className="mc-t3__groups">
        {groups.map(group => (
          <div key={group.projectId ?? '__unassigned__'} className="mc-t3-group">
            <div className="mc-t3-group__head">
              <h3>{group.projectTitle}</h3>
              <span className="mc-t3-group__count">
                {group.threads.length} {fr ? (group.threads.length === 1 ? 'fil' : 'fils') : (group.threads.length === 1 ? 'thread' : 'threads')}
              </span>
            </div>
            <ul className="mc-t3-list">
              {group.threads.map(({ thread, displayTitle }) => {
                const prov = providerLabel(thread.provider);
                const selected = selectedId === thread.id;
                return (
                  <li key={thread.id}>
                    <button
                      type="button"
                      className={`mc-t3-row${selected ? ' is-selected' : ''}`}
                      aria-expanded={selected}
                      onClick={() => setSelectedId(selected ? null : thread.id)}
                    >
                      <span className={`mc-led mc-led--${thread.status}`} aria-hidden="true" />
                      <span className="mc-t3-row__title">{displayTitle}</span>
                      {prov && <span className="mc-chip">{prov}{thread.model ? ` · ${thread.model}` : ''}</span>}
                      {thread.waitingForApproval && (
                        <span className="mc-chip mc-chip--approval">
                          {fr ? 'Approbation runtime' : 'Runtime approval'}
                        </span>
                      )}
                      <span className="mc-t3-row__state">
                        {thread.status === 'working'
                          ? (fr ? 'Actif' : 'Running')
                          : thread.status === 'waiting'
                            ? (fr ? 'En attente' : 'Waiting')
                            : thread.status === 'error'
                              ? (fr ? 'Erreur' : 'Error')
                              : (fr ? 'Repos' : 'Idle')}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {selectedEntry && (
        <T3ThreadInspector
          key={selectedEntry.thread.id}
          thread={selectedEntry.thread}
          displayTitle={selectedEntry.displayTitle}
          projectTitle={selectedEntry.projectTitle}
          masked={selectedEntry.masked}
          canOperate={Boolean(overview?.canOperate && !isObserver())}
          onClose={() => setSelectedId(null)}
          onMutated={onRefresh}
        />
      )}
    </section>
  );
}

function T3ThreadInspector({
  thread,
  displayTitle,
  projectTitle,
  masked,
  canOperate,
  onClose,
  onMutated,
}: {
  thread: T3ThreadSummary;
  displayTitle: string;
  projectTitle: string;
  masked: boolean;
  canOperate: boolean;
  onClose: () => void;
  onMutated: () => void;
}) {
  const { fr } = useTeamWords();
  const { t } = useI18n();
  const privacy = usePrivacy();
  const { read } = useT3Thread(thread.id);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loading = read.status === 'loading';
  const timeline = read.status === 'ready' ? read.view.timeline : null;
  const waitingApprovals = (timeline?.rows ?? []).filter(
    (row): row is T3ApprovalRow => row.kind === 'approval' && row.waiting,
  );
  const workGroups = (timeline?.rows ?? []).filter((row): row is T3WorkGroup => row.kind === 'work-group').slice(-3);
  const working = timeline?.working ?? thread.working;
  const prov = providerLabel(thread.provider);

  async function sendSteer(event: React.FormEvent) {
    event.preventDefault();
    if (!canOperate || !draft.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.t3SendMessage(thread.id, {
        text: draft.trim(),
        dispatchMode: working ? 'steer_active' : 'start_immediately',
        targetRunId: working && timeline?.activeRunId ? timeline.activeRunId : undefined,
      });
      setDraft('');
      setNotice(working ? (fr ? 'Instruction envoyée au run actif.' : 'Steer sent to active run.') : (fr ? 'Message envoyé.' : 'Message sent.'));
      onMutated();
      inputRef.current?.focus();
    } catch {
      setNotice(fr ? 'Envoi refusé.' : 'Send failed.');
    } finally {
      setBusy(false);
    }
  }

  async function respondApproval(approval: T3ApprovalRow, decision: 'accept' | 'decline', approvalMasked: boolean) {
    if (!canOperate || approvalMasked || !approval.requestId || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.t3RespondApproval(thread.id, approval.requestId, { decision });
      setNotice(decision === 'accept' ? (fr ? 'Approbation envoyée.' : 'Approval sent.') : (fr ? 'Demande refusée.' : 'Request declined.'));
      onMutated();
    } catch {
      setNotice(fr ? 'Impossible de répondre à cette approbation.' : 'Could not answer approval.');
    } finally {
      setBusy(false);
    }
  }

  async function stopRun() {
    if (!canOperate || busy) return;
    setBusy(true);
    try {
      await api.t3StopThread(thread.id);
      setNotice(fr ? 'Arrêt demandé.' : 'Stop requested.');
      onMutated();
    } catch {
      setNotice(fr ? 'Arrêt refusé.' : 'Stop failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="mc-inspector" aria-label={`${fr ? 'Inspecteur du fil' : 'Thread inspector'} · ${displayTitle}`}>
      <div className="mc-inspector__head">
        <div>
          <p className="mc-inspector__eyebrow">{projectTitle}{prov ? ` · ${prov}` : ''}{thread.model ? ` · ${thread.model}` : ''}</p>
          <h3>{displayTitle}</h3>
        </div>
        <div className="mc-inspector__actions">
          {working && canOperate && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void stopRun()} disabled={busy}>
              <Square size={14} aria-hidden="true" />
              {fr ? 'Arrêter' : 'Stop'}
            </button>
          )}
          <Link className="btn btn--ghost btn--sm" to={paths.t3Thread(thread.id)}>
            {fr ? 'Ouvrir' : 'Open'}
            <ExternalLink size={14} aria-hidden="true" />
          </Link>
          <button type="button" className="icon-btn icon-btn--sm" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {loading ? (
        <p className="mc-inspector__status" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{fr ? 'Lecture du fil…' : 'Reading thread…'}</p>
      ) : masked ? (
        <p className="mc-inspector__status">{fr ? 'Détails masqués en mode privé.' : 'Details hidden while private mode is active.'}</p>
      ) : (
        <>
          {waitingApprovals.length > 0 && (
            <div className="mc-inspector__approvals">
              {waitingApprovals.map(approval => {
                const approvalMasked = !privacy.reveal && privateRow([approval.prompt, approval.command, approval.text]);
                const disabled = !canOperate || approvalMasked || !approval.requestId || busy;
                return (
                  <div key={approval.id} className="mc-approval-card" role="alert">
                    <p className="mc-approval-card__text">{approvalMasked ? t.privacy.content : (approval.prompt || approval.command || approval.text)}</p>
                    <div className="mc-approval-card__btns">
                      <button type="button" className="btn btn--primary btn--sm" disabled={disabled}
                        onClick={() => void respondApproval(approval, 'accept', approvalMasked)}>
                        <Check size={14} aria-hidden="true" />{fr ? 'Approuver' : 'Approve'}
                      </button>
                      <button type="button" className="btn btn--ghost btn--sm" disabled={disabled}
                        onClick={() => void respondApproval(approval, 'decline', approvalMasked)}>
                        {fr ? 'Refuser' : 'Decline'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {workGroups.length > 0 && (
            <ul className="mc-inspector__work">
              {workGroups.map(group => (
                <li key={group.id}>
                  <span>{!privacy.reveal && privateRow([group.label, group.summary]) ? t.privacy.content : group.label}</span>
                  <span className="mc-inspector__dur">{group.durationMs !== null ? formatT3Duration(group.durationMs) : (fr ? 'Non mesuré' : 'Not measured')}</span>
                </li>
              ))}
            </ul>
          )}

          <form className="mc-inspector__compose" onSubmit={e => void sendSteer(e)}>
            <label className="sr-only" htmlFor={`mc-steer-${thread.id}`}>
              {fr ? `Écrire à ${displayTitle}` : `Write to ${displayTitle}`}
            </label>
            <input
              ref={inputRef}
              id={`mc-steer-${thread.id}`}
              type="text"
              value={draft}
              disabled={!canOperate || busy}
              placeholder={working
                ? (fr ? `Guider ${displayTitle}…` : `Steer ${displayTitle}…`)
                : (fr ? `Message à ${displayTitle}…` : `Message ${displayTitle}…`)}
              onChange={e => setDraft(e.target.value)}
            />
            <button type="submit" className="btn btn--secondary btn--sm" disabled={!canOperate || busy || !draft.trim()}>
              <Send size={14} aria-hidden="true" />
              {working ? (fr ? 'Guider' : 'Steer') : (fr ? 'Envoyer' : 'Send')}
            </button>
          </form>
          {notice && <p className="mc-inspector__status" role="status">{notice}</p>}
        </>
      )}
    </aside>
  );
}
