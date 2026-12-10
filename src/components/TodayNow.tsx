import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, RotateCcw } from 'lucide-react';
import type { CalendarSnapshot } from '../../shared/calendar';
import type { LearningSnapshot, TodayAction, TodayActionReceipt } from '../../shared/personal';
import type { RepairIncident } from '../../shared/workflow-repair';
import { api, type TodayVerdictRow } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { Link } from '../router';
import { firstSentence } from '../lib/cardGroups';
import { withReceipts } from '../lib/plan';
import { isObserver } from '../lib/uiTelemetry';
import { coachPlan, doneToday, emptyPlanReason, formatMinutes, titleWithoutTime, type PlanEntry } from '../lib/todayPage';
import { usePrivateRow } from '../lib/todayPrivacy';
import type { Resource } from '../lib/hooks';

/*
 * « For you now »: what the Coach asks of him today, numbered, one action per row. The first row is the next thing
 * to do, so it is larger and carries the page's one primary button. Done writes to the Coach's own file (or the
 * Board calendar item) against the revision it was read at; agree / disagree tell the Coach, as before.
 * A private topic is confidential: a row that names it reads "Private action" with its time and its buttons.
 * "Show private" reveals them and this browser remembers it (mb.today.showPrivate); an observer never sees them.
 * The same click reveals private proposals and a private Coach message lower on the page.
 */

type Receipts = Record<string, { receipt: TodayActionReceipt; at: number }>;

export function usePlan(learning: Resource<LearningSnapshot>, calendar: CalendarSnapshot | null, day: string, receipts: Receipts) {
  // A saved receipt shows until a read made after it lands; that read is the source's word.
  const live: Record<string, TodayActionReceipt> = {};
  for (const [id, { receipt, at }] of Object.entries(receipts)) if (learning.loadedAt === null || learning.loadedAt <= at) live[id] = receipt;
  const actions = learning.data ? withReceipts(learning.data.today, live) : null;
  return { plan: coachPlan(actions, calendar?.events, day), done: doneToday(actions, day) };
}

export function ForYouNow({ plan, done, day, learning, repairs, privacy, onSaved, onCalendarChanged, onReceipt }: {
  plan: PlanEntry[]; done: TodayAction[]; day: string; learning: Resource<LearningSnapshot>; repairs: RepairIncident[] | null;
  /** `any`: a row of the page is private; `clicked`: his remembered reveal. The gate itself is lib/todayPrivacy. */
  privacy: { any: boolean; clicked: boolean; toggle: () => void };
  onSaved: () => void; onCalendarChanged: () => void; onReceipt: (id: string, receipt: TodayActionReceipt) => void;
}) {
  const { t } = useI18n();
  const V = t.today.v2;
  const verdicts = useResource(`today:verdicts:${day}`, (_, signal) => api.todayVerdicts(day, signal));
  const byId = new Map((verdicts.data?.verdicts ?? []).map(row => [row.itemId, row]));
  const readOnly = isObserver();
  let empty: string | null = null;
  if (!plan.length) {
    if (!learning.data) empty = learning.error ? V.coachUnreadable : V.reading;
    else {
      const reason = emptyPlanReason(repairs);
      empty = reason === 'coach-with-manager' ? V.coachWithManager : reason === 'coach-broken' ? V.coachBroken : V.coachNothing;
    }
  }
  return (
    <section className="tv2__now" aria-labelledby="h-now">
      <h2 id="h-now" className="tv2__h1">{V.forYou}<span className="tv2__by">{V.fromCoach}</span>
        {privacy.any && !readOnly && (
          <button type="button" className="tv2__textbtn tv2__reveal" aria-pressed={privacy.clicked} onClick={privacy.toggle}>{privacy.clicked ? V.hidePrivate : V.showPrivate}</button>
        )}
      </h2>
      {empty ? <p className="tv2__empty">{empty}</p> : (
        <ol className="tv2__plan">
          {plan.map((entry, index) => (
            <PlanRow key={entry.key} entry={entry} n={index + 1} first={index === 0} day={day} readOnly={readOnly}
              verdict={byId.get(entry.verdictId) ?? null} onVerdict={verdicts.reload} onSaved={onSaved} onCalendarChanged={onCalendarChanged} onReceipt={onReceipt} />
          ))}
        </ol>
      )}
      {done.length > 0 && (
        <details className="tv2__done">
          <summary>{V.doneToday(done.length)}</summary>
          <ul>{done.map(action => <DoneRow key={action.id} action={action} readOnly={readOnly} onSaved={onSaved} onReceipt={onReceipt} />)}</ul>
        </details>
      )}
    </section>
  );
}

function OpenLink({ link, primary, label }: { link: string; primary: boolean; label: string }) {
  const className = `btn ${primary ? 'btn--primary' : 'btn--secondary'} btn--sm`;
  if (link.startsWith('/')) return <Link to={link} className={className}>{label}</Link>;
  return <a href={link} target="_blank" rel="noreferrer" className={className}>{label}<ArrowUpRight size={14} aria-hidden="true" /></a>;
}

function PlanRow({ entry, n, first, day, readOnly, verdict, onVerdict, onSaved, onCalendarChanged, onReceipt }: {
  entry: PlanEntry; n: number; first: boolean; day: string; readOnly: boolean; verdict: TodayVerdictRow | null;
  onVerdict: () => void; onSaved: () => void; onCalendarChanged: () => void; onReceipt: (id: string, receipt: TodayActionReceipt) => void;
}) {
  const { t, f } = useI18n();
  const V = t.today.v2, B = t.today.brief;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState('');
  const canDone = !readOnly && (entry.kind === 'action' ? !!entry.action.revision : entry.event.editableFields.includes('state'));
  async function done() {
    setBusy(true); setFailed(false);
    try {
      if (entry.kind === 'action') {
        const receipt = await api.todayAction(entry.action.id, { state: 'done', expectedRevision: entry.action.revision! });
        onReceipt(entry.action.id, receipt); onSaved();
      } else {
        await api.calendarUpdate(entry.event.id, { requestId: crypto.randomUUID(), expectedRevision: entry.event.revision, changes: { state: 'done' } });
        onCalendarChanged();
      }
    } catch { setFailed(true); onSaved(); }
    finally { setBusy(false); }
  }
  async function send(choice: 'agree' | 'disagree', words?: string) {
    setBusy(true); setFailed(false);
    try { await api.todayVerdict({ day, itemId: entry.verdictId, title: entry.title.slice(0, 400), verdict: choice, ...(words?.trim() ? { note: words.trim() } : {}) }); setWriting(false); setNote(''); onVerdict(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const ignored = entry.kind === 'action' && entry.action.linkIgnored;
  // One gate: every string the row can show, its saved note and its link included.
  // His typed draft is a field of the row too: a draft that names the private topic makes the row private.
  const { masked } = usePrivateRow([entry.title, entry.detail, entry.link, entry.kind === 'action' ? entry.action.title : entry.event.title, verdict?.note, verdict?.title, note]);
  // A masked row never shows its note form: Hide private (or a private draft while hidden) closes it.
  // The draft stays in this component's memory only, never shown while hidden; Disagree after a reveal brings it back.
  useEffect(() => { if (masked) setWriting(false); }, [masked]);
  const shown = masked ? { title: null, detail: null } : { title: entry.title, detail: entry.detail };
  const link = masked ? null : entry.link;
  return (
    <li className={`tv2__item${first ? ' tv2__item--first' : ''}${verdict?.verdict === 'disagree' ? ' is-disagreed' : ''}${shown.title === null ? ' is-private' : ''}`}>
      <span className="tv2__n" aria-hidden="true">{n}</span>
      <div className="tv2__main">
        <p className="tv2__title">{shown.title ?? V.privateAction}</p>
        <p className="tv2__meta">
          {entry.minutes !== null && <span>{formatMinutes(entry.minutes)}</span>}
          {entry.start && <span>{f.clockTime(entry.start)}</span>}
          {verdict && <span>{verdict.verdict === 'agree' ? B.youAgree : B.youDisagree}{verdict.note && !masked ? `: ${verdict.note}` : ''}</span>}
        </p>
        {shown.detail && first && <p className="tv2__why">{firstSentence(shown.detail, 220)}</p>}
        {ignored && <p className="tv2__note">{V.linkDropped}</p>}
        {writing && !masked && (
          <form className="tv2__form" onSubmit={submit => { submit.preventDefault(); void send('disagree', note); }}>
            <input autoFocus value={note} maxLength={1000} placeholder={B.whyPlaceholder} aria-label={B.whyPlaceholder} onChange={change => setNote(change.target.value)} />
            <button type="submit" className="btn btn--secondary btn--sm" disabled={busy}>{B.sendToCoach}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setWriting(false)}>{B.cancel}</button>
          </form>
        )}
        {failed && <p className="tv2__note tv2__note--warn" role="status">{B.notSaved}</p>}
        {masked && note.trim() && <p className="tv2__note">{V.draftHidden}</p>}
        {!readOnly && !(writing && !masked) && !(masked && note.trim()) && (
          <p className="tv2__verdict">
            {verdict?.verdict !== 'agree' && <button type="button" className="tv2__textbtn" disabled={busy} onClick={() => void send('agree')}>{B.agree}</button>}
            {verdict?.verdict !== 'disagree' && <button type="button" className="tv2__textbtn" disabled={busy} onClick={() => setWriting(true)}>{B.disagree}</button>}
          </p>
        )}
      </div>
      <div className="tv2__act">
        {link
          ? <OpenLink link={link} primary={first} label={V.open} />
          : canDone && <button type="button" className={`btn ${first ? 'btn--primary' : 'btn--secondary'} btn--sm`} disabled={busy} onClick={() => void done()}><Check size={14} aria-hidden="true" />{V.done}</button>}
        {link && canDone && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void done()}>{V.done}</button>}
        {readOnly && <span className="tv2__ro" title={V.readOnly}>{V.readOnly}</span>}
      </div>
    </li>
  );
}

function DoneRow({ action, readOnly, onSaved, onReceipt }: { action: TodayAction; readOnly: boolean; onSaved: () => void; onReceipt: (id: string, receipt: TodayActionReceipt) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const { masked } = usePrivateRow([action.title, action.detail, action.link]);
  async function reopen() {
    setBusy(true);
    try { onReceipt(action.id, await api.todayAction(action.id, { state: 'open', expectedRevision: action.revision! })); }
    catch { /* The reload brings the source's current state. */ }
    finally { setBusy(false); onSaved(); }
  }
  return (
    <li className="tv2__done-row">
      <span>{masked ? t.today.v2.privateAction : titleWithoutTime(action.title)}</span>
      {!readOnly && action.revision && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void reopen()}><RotateCcw size={13} aria-hidden="true" />{t.today.v2.reopen}</button>}
    </li>
  );
}
