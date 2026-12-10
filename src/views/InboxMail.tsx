import { Select } from '../components/Select';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiFailure } from '../api';
import { DoneTabButton } from './InboxDone';
import { useI18n } from '../i18n';
import { INBOX_TABS, readInboxFilters, useAttention, writeInboxFilters } from '../lib/attention';
import { mailDocument } from '../lib/mailBody';
import { navigate, paths } from '../router';
import { ColumnLayout } from '../components/ColumnLayout';
import type { MailAccountView, MailAccountsView, MailBody, MailListItem, MailProviderKind, MailState } from '../../shared/mail';

export const isMailTab = (query: string) => new URLSearchParams(query).get('tab') === 'mail';

function useMailState() {
  const [state, setState] = useState<MailState | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () => api.mailState().then(next => { if (alive) setState(next); }, () => {});
    read();
    const timer = window.setInterval(read, 30_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  return state;
}

export function MailTabButton({ current = false, variant }: { current?: boolean; variant?: 'tab' }) {
  const { t } = useI18n();
  const count = useMailState()?.importantUnread ?? 0;
  if (variant === 'tab') return <button type="button" className="inbox-tab" data-tab="mail" aria-current={current ? 'page' : undefined} onClick={() => navigate(paths.inbox(null, 'tab=mail'), { replace: true })}>
    {t.attention.inbox.mail.tab}{count > 0 && <span className="segmented__count inbox-tab__count" aria-live="polite">{count}</span>}
  </button>;
  return (
    <button type="button" role="radio" aria-checked={current} className="segmented__item" onClick={() => navigate(paths.inbox(null, 'tab=mail'), { replace: true })}>
      {t.attention.inbox.mail.tab}{count > 0 && <span className="segmented__count" aria-live="polite">{count}</span>}
    </button>
  );
}

const when = (seconds: number) => {
  const date = new Date(seconds * 1000);
  return new Date().toDateString() === date.toDateString() ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
// A shared mail service is never one sender.
const SHARED = /(^|\.)(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|proton|protonmail|gmx|orange|free|wanadoo)\.[a-z.]+$/;
const MISMATCH = 'MAIL_ACCOUNT_MISMATCH';
const openLinkLabel = (url: string, m: { openGmail: string; openOutlook: string }) => url.startsWith('https://mail.google.com/') ? m.openGmail : m.openOutlook;

/*
 * All mail accounts in one place. Mail text stays in this component's memory: no browser storage, no address, no form
 * field the browser would keep, and no page context, so the assistant and its agents never see what is on screen.
 * `data-track-ignore` is what keeps a row's sender and subject out of the click log.
 */
/** `shell`: the Inbox header above already carries the tabs (one Inbox shell for every tab, 15 Nov). */
export function InboxMail({ shell = false }: { shell?: boolean } = {}) {
  const { t } = useI18n();
  const a = t.attention.inbox;
  const m = a.mail;
  const { counts } = useAttention();
  const owed = counts.owe + counts.practice + counts.reported;
  const [rows, setRows] = useState<MailListItem[]>([]);
  const [view, setView] = useState<MailAccountsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState<'mail' | 'accounts'>('mail');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(300);
  const [current, setCurrent] = useState<MailListItem | null>(null);

  const load = useCallback(async () => {
    try {
      const [mail, accounts] = await Promise.all([api.mailList(limit), api.mailAccounts()]);
      setRows(mail.messages); setView(accounts); setFailed(false);
      setPage(value => accounts.accounts.length ? value : 'accounts');
    } catch { setFailed(true); }
  }, [limit]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 20_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const accounts = view?.accounts ?? [];
  const emailOf = (id: string) => accounts.find(account => account.id === id)?.email ?? '';
  const visible = rows.filter(mail => filter === 'all' || mail.account === filter);
  const open = (mail: MailListItem) => {
    setCurrent(mail);
    if (mail.unread) {
      setRows(list => list.map(row => row.id === mail.id ? { ...row, unread: false } : row));
      api.mailRead(mail.id).catch(() => {});
    }
  };

  return (
    <div className="view inbox-mail" data-track-ignore data-mb-untrusted="mail">
      {!shell && <div className="inbox__bar inbox-mail__bar">
        <div className="segmented inbox__tabs" role="radiogroup" aria-label={a.tabsLabel}>
          {INBOX_TABS.map(tab => (
            <button key={tab} type="button" role="radio" aria-checked={false} className="segmented__item"
              onClick={() => navigate(paths.inbox(null, writeInboxFilters({ ...readInboxFilters(''), tab })), { replace: true })}>
              {a.tabs[tab]}{tab === 'owe' && owed > 0 && <span className="segmented__count">{owed}</span>}
            </button>
          ))}
          <DoneTabButton />
          <MailTabButton current />
        </div>
      </div>}
      {failed && !view && <p className="inbox-mail__off">{m.failed}</p>}
      {view && page === 'accounts' && <MailAccounts view={view} refresh={load} close={accounts.length ? () => setPage('mail') : null} />}
      {view && page === 'mail' && (
        <div className="mailbox">
          <header className="mailbox__bar">
            <div className="mailbox__filters" role="radiogroup" aria-label={m.accountsLabel}>
              {[{ id: 'all', email: m.all }, ...accounts].map(option => (
                <button key={option.id} type="button" role="radio" aria-checked={filter === option.id} onClick={() => setFilter(option.id)}>{option.email}</button>
              ))}
            </div>
            <button type="button" className="mailbox__manage" onClick={() => setPage('accounts')}>{m.accounts}</button>
          </header>
          <ColumnLayout column="mail" className="mailbox__panes" side={
            <nav className="mailbox__list" aria-label={m.tab}>
              {visible.map(mail => (
                <button key={mail.id} type="button" className={`mailrow${mail.unread ? ' is-unread' : ''}`} aria-current={mail.id === current?.id ? 'true' : undefined} onClick={() => open(mail)}>
                  <b>{mail.important && <i>{m.important}</i>}{mail.from}</b>
                  <span>{mail.needsReply ? `${m.replyNeeded} · ${mail.subject}` : mail.subject}</span>
                  <span>{when(mail.receivedAt)} · {emailOf(mail.account)}</span>
                  {mail.alertHeld && <span className="mailrow__held">{m.alertHeld}</span>}
                </button>
              ))}
              {rows.length >= limit && limit < 2000 && <button type="button" className="mailrow" onClick={() => setLimit(value => Math.min(2000, value + 300))}>{m.more}</button>}
              {!visible.length && <p className="mailbox__none">{accounts.some(account => account.state === 'partial') ? m.fetching : m.none}</p>}
            </nav>}>
            <section className="mailbox__reader">
              {current
                ? <MailReader key={current.id} mail={current} ai={(accounts.find(account => account.id === current.account)?.filter ?? 'none') !== 'none'} vip={view.vip} changed={load} />
                : <p className="mailbox__pick">{m.pick}</p>}
            </section>
          </ColumnLayout>
        </div>
      )}
    </div>
  );
}

function MailReader({ mail, ai, vip, changed }: { mail: MailListItem; ai: boolean; vip: string[]; changed: () => Promise<void> }) {
  const { t } = useI18n();
  const m = t.attention.inbox.mail;
  const [body, setBody] = useState<MailBody | null>(null);
  const [frame, setFrame] = useState<string | undefined>(undefined);
  const draft = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [role, setRole] = useState<'Coach' | 'Tutor'>('Coach');
  const question = useRef<HTMLInputElement>(null);
  const [answer, setAnswer] = useState<string | null>(null);

  useEffect(() => {
    let alive = true, url: string | null = null;
    api.mailBody(mail.id).then(next => {
      if (!alive) return;
      setBody(next);
      // A blob address, not srcdoc: the browser keeps srcdoc in its session files on disk. A blob lives in memory.
      url = URL.createObjectURL(new Blob([mailDocument(next)], { type: 'text/html;charset=utf-8' }));
      setFrame(url);
    }, () => {});
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [mail.id]);
  // A contenteditable, not a textarea: the browser keeps form fields in its session files. Filled once, so his edits stay through a list refresh.
  useEffect(() => { if (draft.current) draft.current.textContent = body?.draft ?? ''; }, [body?.draft]);

  const domain = mail.verifiedDomain, offerDomain = Boolean(domain && !SHARED.test(domain));
  const setVip = (entry: string, on: boolean) => { api.mailVip(entry, on).then(changed, () => {}); };
  async function copy() {
    await navigator.clipboard.writeText(draft.current?.innerText ?? '').catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }
  async function ask(event: FormEvent) {
    event.preventDefault();
    const text = question.current?.value.trim();
    if (!text) return;
    setAnswer(m.reading);
    setAnswer(await api.mailAsk(mail.id, role, text).then(reply => reply.answer, () => m.noAnswer));
  }

  return (
    <article className="mailread">
      <h1>{mail.subject}</h1>
      <p className="mailread__meta">{mail.from} → {mail.to}</p>
      {mail.alertHeld && <p className="mailread__held" role="note">{m.alertHeld}. {m.alertHeldWhy}</p>}
      <p className="mailread__sender">
        <label><input type="checkbox" autoComplete="off" checked={vip.includes(mail.address)} onChange={event => setVip(mail.address, event.target.checked)} /> {m.alertSender}</label>
        {offerDomain && <label><input type="checkbox" autoComplete="off" checked={vip.includes(domain!)} onChange={event => setVip(domain!, event.target.checked)} /> {m.alertDomain(domain!)}</label>}
        <span>{domain ? m.proof(domain) : m.noProof}</span>
      </p>
      {mail.summary && <p className="mailread__summary">{mail.summary}</p>}
      {body?.draft && (
        <section className="mailread__draft">
          <span>{m.draftLabel}</span>
          <div ref={draft} role="textbox" aria-multiline="true" aria-label={m.draftLabel} contentEditable="plaintext-only" suppressContentEditableWarning />
          <div className="mailread__actions">
            <button type="button" onClick={() => void copy()}>{copied ? m.copied : m.copy}</button>
            {mail.openUrl && <a href={mail.openUrl} target="_blank" rel="noopener noreferrer">{openLinkLabel(mail.openUrl, m)}</a>}
          </div>
        </section>
      )}
      {ai && (
        <form className="mailread__ask" autoComplete="off" onSubmit={event => void ask(event)}>
          <Select value={role} aria-label={m.agent} onChange={event => setRole(event.target.value as 'Coach' | 'Tutor')}><option value="Coach">Coach</option><option value="Tutor">Tutor</option></Select>
          <input ref={question} autoComplete="off" placeholder={m.askPlaceholder} aria-label={m.askPlaceholder} />
          <button type="submit">{m.ask}</button>
          <p className="mailread__note">{m.askNote}</p>
          {answer && <p className="mailread__answer">{answer}</p>}
        </form>
      )}
      {!body?.draft && mail.openUrl && <div className="mailread__actions"><a href={mail.openUrl} target="_blank" rel="noopener noreferrer">{openLinkLabel(mail.openUrl, m)}</a></div>}
      <iframe className="mailread__body" title={m.bodyTitle} sandbox="" referrerPolicy="no-referrer" src={frame} />
    </article>
  );
}

const STEPS: Record<MailProviderKind, { text: string; url?: string; link?: string }[]> = {
  gmail: [
    { text: 'Create a project with your Gmail account in', link: 'Google Cloud', url: 'https://console.cloud.google.com/projectcreate' },
    { text: 'Enable the', link: 'Gmail API', url: 'https://console.cloud.google.com/apis/library/gmail.googleapis.com' },
    { text: 'Choose External, then Publish app, so sign-in lasts past 7 days:', link: 'Audience', url: 'https://console.cloud.google.com/auth/audience' },
    { text: 'Create a client of type Desktop app. Paste its ID and secret below:', link: 'Clients', url: 'https://console.cloud.google.com/auth/clients/create' },
    { text: 'Sign in. Google warns that the app is not verified. It is yours: choose Advanced, then continue.' },
  ],
  outlook: [
    { text: 'Register an app for personal Microsoft accounts only. Microsoft may ask for a directory you own:', link: 'Entra app page', url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade' },
    { text: 'Add the platform Mobile and desktop with the redirect http://localhost.' },
    { text: 'Add the delegated permission Mail.Read. Paste the Application (client) ID below.' },
  ],
  microsoft365: [
    { text: 'Register a single-tenant app. Other members of your company directory can usually see its name:', link: 'Entra app page', url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade' },
    { text: 'Add the platform Mobile and desktop with the redirect http://localhost.' },
    { text: 'Add the delegated permission Mail.Read. Paste the Application (client) ID and the Directory (tenant) ID below.' },
  ],
};

function MailAccounts({ view, refresh, close }: { view: MailAccountsView; refresh: () => Promise<void>; close: (() => void) | null }) {
  const { t } = useI18n();
  const m = t.attention.inbox.mail;
  // null: a renewal whose provider is not known (an older Microsoft account). He chooses; the Board never guesses a tenant.
  const [kind, setKind] = useState<MailProviderKind | null>('gmail');
  const [note, setNote] = useState('');
  const [signIn, setSignIn] = useState<string | null>(null);
  // The address he typed, in memory only: it names the account a mismatch error asks for. Never the other one.
  const expected = useRef('');
  const address = useRef<HTMLInputElement>(null);
  const [mismatch, setMismatch] = useState(false);
  const reuse = kind !== null && view.reusable.includes(kind);
  const style = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (style.current && document.activeElement !== style.current) style.current.value = view.style; }, [view.style]);
  // The server's result replaces "Finish the sign-in in the new tab" once it arrives.
  useEffect(() => { if (view.connect.state === 'connected' || view.connect.state === 'failed') setNote(''); }, [view.connect.state]);
  const failedCode = view.connect.state === 'failed' ? view.connect.code : null;
  const mismatchNote = expected.current ? m.mismatch(expected.current) : m.mismatchNoAddress;
  const connectNote = failedCode === MISMATCH ? mismatchNote : { waiting: m.finishSignIn, connected: m.connected, failed: m.signInFailed, idle: '' }[view.connect.state];
  const effort = view.triage ? m.effort[view.triage.effort] ?? view.triage.effort : '';
  const renew = (account: MailAccountView) => {
    // The account's own kind; an older account without it: Gmail is Gmail, Microsoft waits for his choice.
    setKind(account.kind ?? (account.provider === 'gmail' ? 'gmail' : null));
    if (address.current) { address.current.value = account.email; address.current.focus(); }
    setNote(m.renewing(account.email)); setMismatch(false);
  };

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim() || undefined;
    const expectedEmail = text('expectedEmail');
    if (!expectedEmail || !kind) return;
    expected.current = expectedEmail;
    // Opened inside the click, so the browser does not block it; the address follows.
    const tab = window.open('', '_blank');
    setNote(m.opening); setSignIn(null); setMismatch(false);
    const target = event.currentTarget;
    try {
      const { url } = await api.mailConnect({ provider: kind, expectedEmail, clientId: text('clientId'), clientSecret: text('clientSecret'), tenant: text('tenant') });
      if (tab) { tab.opener = null; tab.location.href = url; } else setSignIn(url);
      setNote(m.finishSignIn);
      target.reset();
      void refresh();
    } catch (error) {
      tab?.close();
      if (error instanceof ApiFailure && error.code === MISMATCH) { setMismatch(true); setNote(''); } else setNote(m.badId);
    }
  }

  return (
    <div className="mailaccounts">
      <header><h1>{m.accounts}</h1>{close && <button type="button" onClick={close}>{m.done}</button>}</header>
      {view.triage && view.accounts.length > 0 && (
        <p className="mailaccounts__note mail-triage">{m.triage(view.triage.model, effort, view.triage.pollSeconds, view.triage.alertLimitPerDay)}</p>
      )}
      <ul>{view.accounts.map(account => <MailAccountRow key={account.id} account={account} refresh={refresh} triage={view.triage ? { model: view.triage.model, effort } : null} onRenew={renew} />)}</ul>
      {view.accounts.length > 0 && (
        <>
          <h2>{m.howYouWrite}</h2>
          <textarea ref={style} autoComplete="off" rows={2} placeholder={m.stylePlaceholder} aria-label={m.howYouWrite} onChange={event => { api.mailStyle(event.target.value).catch(() => {}); }} />
        </>
      )}
      <h2>{m.connect}</h2>
      <div className="mailaccounts__kinds" role="radiogroup" aria-label={m.provider}>
        {(['gmail', 'outlook', 'microsoft365'] as const).map(value => (
          <label key={value}><input type="radio" name="mail-kind" checked={kind === value} onChange={() => setKind(value)} /> {m.providers[value]}</label>
        ))}
      </div>
      {!kind && <p className="mail-help" role="status">{m.chooseProvider}</p>}
      {kind && !reuse && (
        <ol>
          {STEPS[kind].map(step => <li key={step.text}>{step.text}{step.url && <> <a href={step.url} target="_blank" rel="noopener noreferrer">{step.link}</a></>}</li>)}
        </ol>
      )}
      <form onSubmit={event => void connect(event)} autoComplete="off" data-mb-sight-skip>
        {reuse && <p>{m.reuse}</p>}
        <label>{m.address}<input ref={address} name="expectedEmail" type="email" required spellCheck={false} autoComplete="off" inputMode="email" className="mail-address" /></label>
        <span className="mail-help">{m.addressHelp}</span>
        {kind && !reuse && <label>{m.clientId}<input name="clientId" required spellCheck={false} autoComplete="off" /></label>}
        {!reuse && kind === 'gmail' && <label>{m.clientSecret}<input name="clientSecret" spellCheck={false} autoComplete="off" /></label>}
        {!reuse && kind === 'microsoft365' && <label>{m.tenant}<input name="tenant" required spellCheck={false} autoComplete="off" /></label>}
        <button type="submit" className="btn btn--secondary" disabled={!kind}>{m.signIn}</button>
        {mismatch || (!note && failedCode === MISMATCH)
          ? <p role="alert" className="mail-error">{mismatch ? m.mismatch(expected.current) : mismatchNote}</p>
          : <p role="status">{note || connectNote}</p>}
        {signIn && <a href={signIn} target="_blank" rel="noopener noreferrer">{m.openSignIn}</a>}
      </form>
      <p className="mailaccounts__note">{m.readOnly}</p>
    </div>
  );
}

function MailAccountRow({ account, refresh, triage, onRenew }: {
  account: MailAccountView; refresh: () => Promise<void>;
  triage: { model: string; effort: string } | null; onRenew: (account: MailAccountView) => void;
}) {
  const { t } = useI18n();
  const m = t.attention.inbox.mail;
  const [consent, setConsent] = useState(false);
  const [retry, setRetry] = useState<'idle' | 'busy' | 'asked' | 'failed'>('idle');
  const retryFilter = () => {
    setRetry('busy');
    api.mailRetryFilter(account.id).then(() => { setRetry('asked'); return refresh(); }, () => setRetry('failed'));
  };
  // A missing counter says nothing; it is never shown as zero.
  const counts = [
    account.pendingTriage ? m.pendingTriage(account.pendingTriage) : null,
    account.queuedAlerts ? m.queuedAlerts(account.queuedAlerts) : null,
    account.heldAlerts ? m.heldAlerts(account.heldAlerts) : null,
  ].filter(Boolean);
  const setFilter = (mode: 'none' | 'claude') => api.mailFilter(account.id, mode).then(refresh).then(() => setConsent(false), () => {});
  return (
    <li>
      <b>{account.email}</b>
      <span>{m.states[account.state] ?? account.state}{account.capped ? m.capped : ''}</span>
      <button type="button" title={m.aiTitle} onClick={() => account.filter !== 'none' ? void setFilter('none') : setConsent(true)}>{account.filter !== 'none' ? m.aiOn : m.aiOff}</button>
      <button type="button" title={m.removeTitle} onClick={() => { api.mailRemove(account.id).then(refresh, () => {}); }}>{m.remove}</button>
      {account.state === 'sign-in-needed' && <button type="button" className="mail-triage__retry" onClick={() => onRenew(account)}>{m.signInAgain}</button>}
      {counts.length > 0 && <p className="mail-triage__counts" title={account.queuedAlerts ? m.queuedAlertsTitle : undefined}>{counts.join(' · ')}</p>}
      {(account.failedTriage ?? 0) > 0 && (
        <p className="mail-triage__counts mail-triage__counts--fail">{m.failedTriage(account.failedTriage!)}
          <button type="button" className="mail-triage__retry" disabled={retry === 'busy'} onClick={retryFilter}>{m.retryFilter}</button>
          {retry === 'asked' && <span role="status"> {m.retryQueued}</span>}
          {retry === 'failed' && <span role="alert"> {m.retryFailed}</span>}
        </p>
      )}
      {consent && (
        <div className="mailaccounts__consent">
          <p>{triage ? m.consentModel(account.email, triage.model, triage.effort) : m.consent(account.email)}</p>
          <button type="button" onClick={() => void setFilter('claude')}>{m.allow}</button>
        </div>
      )}
    </li>
  );
}
