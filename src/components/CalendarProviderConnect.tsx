import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { CalendarProviderAccountsView, CalendarProviderKind } from '../../shared/calendar';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useVisibleInterval } from '../lib/hooks';

/*
 * Adding a Google or Microsoft calendar account, in the calendar's side panel (where "New event" opens).
 * The address comes first: the server refuses any other signed-in account. The app details are a fold:
 * open and required when this provider is not set up yet; closed and optional when it is, for another client or tenant.
 * Sign-in itself always happens in the provider's tab.
 *
 * Privacy: the fields are uncontrolled and emptied after use, nothing goes to browser storage,
 * page sight skips this form (data-mb-sight-skip) and the click log ignores it (data-track-ignore).
 */

export interface ConnectTarget { kind: CalendarProviderKind; email: string | null }
const KINDS: CalendarProviderKind[] = ['google', 'outlook', 'microsoft365'];
const MISMATCH = 'CALENDAR_IDENTITY_MISMATCH';
const POLL_MS = 2_000;
/** Waiting for the provider tab: at most this long, then the form says the sign-in did not finish. */
const WAIT_LIMIT_MS = 5 * 60_000;

type Phase =
  | { kind: 'idle' } | { kind: 'opening' } | { kind: 'waiting'; since: number; url: string | null }
  | { kind: 'connected' } | { kind: 'failed' } | { kind: 'mismatch'; email: string };

export function CalendarProviderConnect({ target, onClose, onConnected }: {
  /** A renewal fixes the provider and the address; a new account starts empty. */
  target: ConnectTarget | null; onClose: () => void; onConnected: () => void;
}) {
  const { t } = useI18n();
  const A = t.calendar.accounts;
  const renew = Boolean(target?.email);
  const [kind, setKind] = useState<CalendarProviderKind>(target?.kind ?? 'google');
  const [view, setView] = useState<CalendarProviderAccountsView | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const expected = useRef('');
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => { api.calendarProviderAccounts().then(setView, () => {}); }, []);
  useEffect(() => { setKind(target?.kind ?? 'google'); setPhase({ kind: 'idle' }); }, [target?.kind, target?.email]);

  const reusable = view?.reusable.includes(kind) ?? false;
  const providerName = A.kind[kind];

  // While the provider tab is open: a short, bounded read every 2 s, only while this page is visible.
  const waiting = phase.kind === 'waiting';
  useVisibleInterval(() => {
    if (phase.kind !== 'waiting') return;
    if (Date.now() - phase.since > WAIT_LIMIT_MS) { setPhase({ kind: 'failed' }); return; }
    api.calendarProviderAccounts().then(next => {
      setView(next);
      if (next.connect.state === 'connected') { setPhase({ kind: 'connected' }); onConnected(); }
      else if (next.connect.state === 'failed') setPhase(next.connect.code === MISMATCH ? { kind: 'mismatch', email: expected.current } : { kind: 'failed' });
    }, () => {});
  }, POLL_MS, waiting);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim() || undefined;
    const expectedEmail = target?.email ?? text('expectedEmail') ?? '';
    if (!expectedEmail) return;
    expected.current = expectedEmail;
    // Opened inside the click, so the browser does not block it; the address follows.
    const tab = window.open('', '_blank');
    setPhase({ kind: 'opening' });
    try {
      const { url } = await api.calendarProviderConnect({
        provider: kind, expectedEmail,
        // Reused app: blank fields keep the saved one; anything typed (another organization's client or tenant) is sent.
        clientId: text('clientId'), clientSecret: kind === 'google' ? text('clientSecret') : undefined, tenant: kind === 'microsoft365' ? text('tenant') : undefined,
      });
      if (tab) { tab.opener = null; tab.location.href = url; }
      setPhase({ kind: 'waiting', since: Date.now(), url: tab ? null : url });
      // The app details are not kept on the page once sent.
      form.current?.querySelectorAll<HTMLInputElement>('input[name="clientId"], input[name="clientSecret"], input[name="tenant"]').forEach(input => { input.value = ''; });
    } catch (error) {
      tab?.close();
      setPhase(error instanceof ApiFailure && error.code === MISMATCH ? { kind: 'mismatch', email: expectedEmail } : { kind: 'failed' });
    }
  }

  const status = phase.kind === 'opening' ? A.opening : phase.kind === 'waiting' ? A.finish : phase.kind === 'connected' ? A.connected : '';
  return (
    <form ref={form} className="cal-panel cal-connect" autoComplete="off" onSubmit={event => void submit(event)} data-track-ignore data-mb-sight-skip>
      <div className="cal-panel__head">
        <span className="cal-panel__state">{A.panelLabel}</span>
        <button type="button" className="btn btn--ghost btn--icon" aria-label={t.calendar.close} onClick={onClose}><X size={16} /></button>
      </div>
      <h2 className="cal-panel__title">{renew ? A.renewTitle : A.title}</h2>
      {renew ? <p className="cal-panel__source">{providerName}</p> : (
        <div className="cal-connect__kinds" role="radiogroup" aria-label={A.kindLabel}>
          {KINDS.map(value => (
            <label key={value}><input type="radio" name="cal-kind" checked={kind === value} onChange={() => { setKind(value); setPhase({ kind: 'idle' }); }} /> {A.kind[value]}</label>
          ))}
        </div>
      )}
      <label className="cal-panel__field">{A.address}
        {renew
          ? <input type="email" value={target!.email!} readOnly spellCheck={false} autoComplete="off" />
          : <input type="email" name="expectedEmail" required spellCheck={false} autoComplete="off" inputMode="email" />}
        <span className="cal-connect__help">{A.addressHelp}</span>
      </label>
      <p className="cal-connect__readonly"><b>{A.readOnlyLead}</b> {A.readOnly}</p>
      {reusable && <p className="cal-panel__quiet">{A.reuse(providerName)}</p>}
      {/* Open and required for a first app; closed and optional when one is saved, to sign in with another client or tenant. */}
      <details key={`${kind}:${reusable}`} className="cal-connect__app" open={!reusable}>
          <summary>{A.appDetails(providerName)}</summary>
          <ol>
            {A.steps[kind].map(step => <li key={step.text}>{step.text}{step.url && <> <a href={step.url} target="_blank" rel="noopener noreferrer">{step.link}</a></>}</li>)}
          </ol>
          <label className="cal-panel__field">{A.clientId}<input name="clientId" required={!reusable} className="cal-connect__mono" spellCheck={false} autoComplete="off" /></label>
          {kind === 'google' && <label className="cal-panel__field">{A.clientSecret}<input name="clientSecret" className="cal-connect__mono" spellCheck={false} autoComplete="off" /></label>}
          {kind === 'microsoft365' && <label className="cal-panel__field">{A.tenant}<input name="tenant" required={!reusable} className="cal-connect__mono" spellCheck={false} autoComplete="off" /></label>}
      </details>
      <div className="cal-panel__actions">
        <button type="submit" className="btn btn--primary" disabled={phase.kind === 'opening' || phase.kind === 'waiting'}>{A.signIn}</button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>{t.calendar.cancel}</button>
      </div>
      {(phase.kind === 'mismatch' || phase.kind === 'failed')
        ? <p className="cal-connect__error" role="alert">{phase.kind === 'mismatch' ? A.mismatch(phase.email) : A.failed}</p>
        : <p className="cal-panel__quiet" role="status">{status || A.newOff}</p>}
      {phase.kind === 'waiting' && phase.url && <a className="cal-panel__link" href={phase.url} target="_blank" rel="noopener noreferrer">{A.openSignIn}</a>}
    </form>
  );
}
