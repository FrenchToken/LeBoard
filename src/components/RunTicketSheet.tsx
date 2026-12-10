import { useRef, useState } from 'react';
import { ArrowUpRight, Clock, Play, X } from 'lucide-react';
import type { TicketRunExecutionMode, TicketRunInput, TicketRunRecord } from '../../shared/ticket-runs';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import { navigate } from '../router';
import { useUi } from '../state/ui';
import { Dialog } from './Dialog';
import '../styles/ticket-run.css';

export interface RunTicketDraft {
  /** Existing ticket id, OR null when creating/promoting first via `onCreateTicket`. */
  ticketId: string | null;
  title: string;
  body?: string | null;
  projectName?: string | null;
  due?: string | null;
  creatorName?: string | null;
  runMode?: TicketRunExecutionMode;
}

function openRun(run: TicketRunRecord) {
  if (run.status === 'failed') throw new Error(run.error ?? 'Dispatch failed');
  if (run.dispatchedUrl) navigate(run.dispatchedUrl);
}

/** Run from an existing ticket. Only ask for a recipient when the Board has no recorded creator. */
export function useTicketLauncher(onSent?: () => void) {
  const words = useI18n().t.workItem.runner;
  const { notify } = useUi();
  const [draft, setDraft] = useState<RunTicketDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function launch(item: RunTicketDraft) {
    if (lock.current || !item.ticketId) return;
    lock.current = true;
    setBusy(true);
    try {
      const { run } = await api.runTicket(item.ticketId, { requestId: requestId(), targetKind: 'creator' });
      openRun(run);
      onSent?.();
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'TICKET_CREATOR_UNKNOWN') {
        setDraft({ ...item, creatorName: null });
      } else {
        notify({ tone: 'danger', title: words.failed, detail: error instanceof Error ? error.message : undefined });
      }
    } finally { lock.current = false; setBusy(false); }
  }
  return { draft, setDraft, launch, busy };
}

interface RunSheetProps {
  draft: RunTicketDraft | null;
  onClose: () => void;
  onCreateTicket?: (spec: string) => Promise<{ ticketId: string; title?: string }>;
  onDispatched?: (run: TicketRunRecord) => void;
}

export function RunTicketSheet({ draft, ...props }: RunSheetProps) {
  return draft ? <RunForm key={draft.ticketId ?? draft.title} draft={draft} {...props} /> : null;
}

function RunForm({ draft, onClose, onCreateTicket, onDispatched }: Omit<RunSheetProps, 'draft'> & { draft: RunTicketDraft }) {
  const words = useI18n().t.workItem.runner;
  const targets = useResource(draft.creatorName ? null : 'ticket-run-targets:' + (draft.ticketId ?? 'new'), (_, signal) => api.ticketRunTargets(signal, draft.ticketId));
  const creatorName = draft.creatorName ?? targets.data?.creator?.name;
  const fallback = !creatorName;
  const options = [
    ...(targets.data?.t3CanOperate ? targets.data.t3Threads : []).map(t => ({ key: 'thread-' + t.id, kind: 't3-thread' as const, id: t.id, label: t.title })),
    ...(targets.data?.sessions ?? []).map(s => ({ key: 'session-' + s.id, kind: 'session' as const, id: s.id, label: s.label })),
    ...(targets.data?.roles ?? []).filter(r => r.enabled).map(r => ({ key: r.role, kind: 'role' as const, id: r.role, label: r.label })),
  ];
  const ready = !!draft.creatorName || !!targets.data;
  const [recipient, setRecipient] = useState('');
  const [message, setMessage] = useState('');
  const [override, setDelegate] = useState<boolean | undefined>();
  const delegate = override ?? ((draft.runMode ?? targets.data?.creator?.runMode) === 'subagent');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const ticketId = useRef(draft.ticketId);
  const selected = options.find(o => o.key === recipient);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current || (fallback && !selected)) return;
    setBusy(true); lock.current = true; setError('');
    try {
      if (!ticketId.current && onCreateTicket) ticketId.current = (await onCreateTicket(draft.body ?? '')).ticketId;
      if (!ticketId.current) throw new Error(words.missing);
      const input: TicketRunInput = {
        requestId: requestId(), targetKind: selected?.kind ?? 'creator', targetId: selected?.id,
        targetLabel: selected?.label, executionMode: delegate ? 'subagent' : 'direct', message,
      };
      const { run } = await api.runTicket(ticketId.current, input);
      openRun(run);
      onDispatched?.(run);
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : (words.failed)); }
    finally { lock.current = false; setBusy(false); }
  }
  return <Dialog open onClose={() => { if (!busy) onClose(); }} title={draft.title} size="sm">
    <form onSubmit={submit}>
      <div className="dialog__body form">
        {!ready && !targets.error ? <p role="status">{words.loading}</p> : fallback ? <label className="field">{words.sendTo}
          <select className="input" value={recipient} onChange={e => setRecipient(e.target.value)} required>
            <option value="">{words.choose}</option>
            {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          {targets.error && <span role="alert">{words.offline}</span>}
        </label> : <p>{words.sendTo} <strong>{creatorName}</strong></p>}
        <label className="field">{words.message}
          <textarea className="textarea" data-autofocus rows={2} maxLength={4000} value={message} onChange={e => setMessage(e.target.value)} />
        </label>
        <label><input type="checkbox" checked={delegate} onChange={e => setDelegate(e.target.checked)} /> {words.delegate}</label>
        {error && <p role="alert">{error}</p>}
      </div>
      <footer className="dialog__foot"><button type="submit" className="btn btn--primary" disabled={busy || (fallback && !selected)}>{words.send}</button></footer>
    </form>
  </Dialog>;
}

/** Displays scheduled / dispatched runs on a ticket's detail view with 1-click Open / Run now / Cancel. */
export function TicketRunStrip({
  runs,
  observer,
  onChanged,
}: {
  runs: TicketRunRecord[];
  observer: boolean;
  onChanged: () => void;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';
  const { notify } = useUi();
  const [busyId, setBusyId] = useState<string | null>(null);

  const visible = runs.filter((r) => r.status !== 'cancelled').slice(0, 4);
  if (visible.length === 0) return null;

  async function runNow(run: TicketRunRecord) {
    if (busyId || observer) return;
    setBusyId(run.id);
    try {
      const res = await api.runTicketNow(run.id);
      notify({
        tone: 'success',
        title: fr ? `Lancé sur ${res.run.targetLabel}` : `Running on ${res.run.targetLabel}`,
        action: res.run.dispatchedUrl
          ? { label: fr ? 'Ouvrir l’agent' : 'Open agent', run: () => navigate(res.run.dispatchedUrl!) }
          : undefined,
      });
      onChanged();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Impossible de lancer maintenant.' : 'Could not run now.' });
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(run: TicketRunRecord) {
    if (busyId || observer) return;
    setBusyId(run.id);
    try {
      await api.cancelTicketRun(run.id);
      notify({ tone: 'neutral', title: fr ? 'Exécution annulée' : 'Scheduled run cancelled' });
      onChanged();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Annulation impossible.' : 'Could not cancel run.' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="trun-strip" data-ticket-runs>
      {visible.map((run) => {
        const busy = busyId === run.id;
        const whenText = run.scheduledFor
          ? new Date(run.scheduledFor).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
          : run.dispatchedAt
            ? new Date(run.dispatchedAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
            : '';
        return (
          <div key={run.id} className="trun-strip-row" data-ticket-run-status={run.status}>
            <div className="trun-strip-row__info">
              <span
                className={`trun-pill ${
                  run.status === 'dispatched'
                    ? 'trun-pill--ok'
                    : run.status === 'scheduled'
                      ? 'trun-pill--warn'
                      : run.status === 'failed'
                        ? 'trun-pill--warn'
                        : 'trun-pill--accent'
                }`}
              >
                {run.status === 'scheduled'
                  ? (fr ? 'Programmé' : 'Scheduled')
                  : run.status === 'dispatched'
                    ? (fr ? 'Lancé' : 'Dispatched')
                    : run.status === 'failed'
                      ? (fr ? 'Échec' : 'Failed')
                      : (fr ? 'En cours' : 'Running')}
              </span>
              <strong>{run.targetLabel}</strong>
              {run.executionMode === 'subagent' && (
                <span className="trun-pill">{fr ? 'Délégation demandée' : 'Delegation requested'}</span>
              )}
              {whenText && <span className="doc-quiet">{whenText}</span>}
              {run.error && <span className="doc-quiet">· {run.error}</span>}
            </div>
            <div className="trun-strip-row__actions">
              {run.dispatchedUrl && (
                <button
                  type="button"
                  className="trun-link-btn"
                  onClick={() => navigate(run.dispatchedUrl!)}
                >
                  {fr ? 'Ouvrir' : 'Open'} <ArrowUpRight size={13} style={{ verticalAlign: '-2px' }} />
                </button>
              )}
              {!observer && (run.status === 'scheduled' || run.status === 'failed') && (
                <>
                  <button
                    type="button"
                    className="trun-link-btn"
                    disabled={busy}
                    onClick={() => void runNow(run)}
                  >
                    {fr ? 'Lancer maintenant' : 'Run now'}
                  </button>
                  <button
                    type="button"
                    className="doc-icon"
                    disabled={busy}
                    aria-label={fr ? 'Annuler' : 'Cancel'}
                    title={fr ? 'Annuler' : 'Cancel'}
                    onClick={() => void cancel(run)}
                  >
                    <X size={14} />
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
