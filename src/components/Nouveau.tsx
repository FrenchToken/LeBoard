import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Bell, Check, ChevronRight } from 'lucide-react';
import { useI18n } from '../i18n';
import { arrangeNouveau, markNouveauSeen, readNouveau, readNouveauPrefs, saveNouveauPref, useNouveau, type NouveauOrder, type NouveauScope } from '../lib/nouveau';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { isObserver } from '../lib/uiTelemetry';
import { navigate, paths } from '../router';
import { PrivateGroup } from './PrivateRows';
import { parisDayOf } from '../../shared/work-board';
import type { NouveauItem } from '../../shared/nouveau';
import '../styles/nouveau.css';

/*
 * #443 « Nouveau »: everything that arrives on the Board, behind two entries that share one store and one set of seen
 * marks: the bell at the top right of every page (a short list, without leaving the page) and the Inbox tab (the same
 * list, full height). No toast, no sound: one quiet number.
 */

export const isNouveauTab = (query: string) => {
  const params = new URLSearchParams(query);
  // The #376 Activity chip's old address opens the list that replaced it.
  return params.get('tab') === 'new' || params.get('view') === 'activity';
};
export const nouveauQuery = 'tab=new';

/**
 * The rows he marked while the list is open stay in place, greyed, until it closes: a click on « Vu » never moves the
 * row under his cursor or the rows below it.
 */
function useKeptRows() {
  const [kept, setKept] = useState<Map<string, NouveauItem>>(() => new Map());
  const keep = (items: NouveauItem[]) => setKept(old => {
    const next = new Map(old), at = new Date().toISOString();
    for (const item of items) next.set(item.id, { ...item, seenAt: item.seenAt ?? at });
    return next;
  });
  return { kept, keep, clear: () => setKept(new Map()) };
}

function when(at: string, f: ReturnType<typeof useI18n>['f']) {
  return parisDayOf(at) === parisDayOf(new Date()) ? f.clockTime(at) : f.shortDay(parisDayOf(at));
}

/** The words of a row. The morning brief and the work recall say how the run ended; a title never holds an address. */
function useRowTitle() {
  const { t } = useI18n(), z = t.today.zones;
  // « Point du matin du 17/11 : échec »: the job, its day and how it ended; never a bare date.
  return (item: NouveauItem) => (item.kind === 'brief' || item.kind === 'recall') && /^\d{4}-\d{2}-\d{2}$/.test(item.title)
    ? t.nouveau.jobTitle(item.kind, item.title, item.status ? z.status[item.status] : '')
    : item.title;
}

/** #445: the one line a trusted source's practice adds. « Ignorer » never comes back; « En faire un ticket » asks all or part, with his words. */
function PracticeLine({ item }: { item: NouveauItem }) {
  const { t } = useI18n(), N = t.nouveau;
  const practice = item.practice!, observer = isObserver();
  const [asking, setAsking] = useState(false), [words, setWords] = useState(''), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const send = (input: Parameters<typeof api.practiceDecide>[1]) => {
    setBusy(true); setFailed(false);
    void api.practiceDecide(practice.id, input).then(() => readNouveau(true), () => setFailed(true)).finally(() => setBusy(false));
  };
  return <div className="nv-practice" data-practice={practice.id}>
    <p className="nv-practice__text">{practice.weDo ? N.practiceWeDo(practice.weDo) : N.practiceNone} <a href={item.url} className="nv-practice__source" onClick={event => { event.preventDefault(); navigate(item.url); }}>{N.practiceFrom(practice.source, practice.publisher)}</a></p>
    {asking
      ? <div className="nv-practice__ask">
        <label className="nv-practice__label">{N.practiceAsk}
          <input className="nv-practice__words" value={words} placeholder={N.practiceWords} maxLength={2000} onChange={event => setWords(event.target.value)} />
        </label>
        <div className="nv-practice__actions">
          <button type="button" className="nv-practice__btn" disabled={busy || !words.trim()} onClick={() => send({ decision: 'adopted', words: words.trim() })}>{N.practiceAll}</button>
          <button type="button" className="nv-practice__btn" disabled={busy || !words.trim()} onClick={() => send({ decision: 'partly', words: words.trim() })}>{N.practicePart}</button>
          <button type="button" className="nv-practice__btn nv-practice__btn--quiet" onClick={() => setAsking(false)}>{N.practiceCancel}</button>
        </div>
      </div>
      : <div className="nv-practice__actions">
        <button type="button" className="nv-practice__btn" disabled={busy || observer} onClick={() => send({ decision: 'declined' })}>{N.practiceIgnore}</button>
        <button type="button" className="nv-practice__btn" disabled={busy || observer} onClick={() => setAsking(true)}>{N.practiceTicket}</button>
      </div>}
    {failed && <p className="nv-practice__failed" role="alert">{N.practiceFailed}</p>}
  </div>;
}

/** The kind label of a row: what he must do, « To read », or the plain kind. One short word group, never colour alone. */
function useKindLabel() {
  const { t } = useI18n(), N = t.nouveau;
  return (item: NouveauItem) => item.validation?.by === 'agent' ? N.validation[item.validation.state] : item.action ? N.actions[item.action] : item.kind === 'reply' ? N.actions.answer
    : item.relevance === 'read' || (item.relevance === 'you' && item.needs === 'read') ? N.toRead : N.kinds[item.kind];
}

/** One row, one line, the same columns in every view: dot · kind · title · project · time · seen. */
function Row({ item, onOpen, onSeen, chip }: { item: NouveauItem; onOpen: (item: NouveauItem) => void; onSeen: (item: NouveauItem) => void; chip: boolean }) {
  const { t, f } = useI18n(), N = t.nouveau;
  const observer = isObserver();
  const seen = !!item.seenAt;
  const title = useRowTitle()(item), kind = useKindLabel()(item);
  const you = item.relevance === 'you';
  return <li className={`nv-row${seen ? ' is-seen' : ''}${you ? ' is-you' : ''}${item.relevance === 'activity' ? ' is-activity' : ''}${item.practice ? ' nv-row--practice' : ''}${item.validation?.look ? ' nv-row--look' : ''}`}
    data-nouveau-row={item.id} data-kind={item.kind} data-relevance={item.relevance} data-seen={seen || undefined}>
    <a className="nv-row__main" href={item.url} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); onOpen(item); }}>
      <span className={`nv-row__dot${seen ? '' : item.relevance === 'activity' ? ' is-quiet' : ' is-unseen'}`} aria-hidden="true" />
      <span className={`nv-row__kind${item.action === 'job-failed' && !seen ? ' is-failed' : ''}`} data-for-you={you && !seen ? '' : undefined} data-action={item.action ?? undefined} data-validation={item.validation?.by === 'agent' ? item.validation.state : undefined} title={item.validation?.by === 'agent' ? kind : undefined}>{kind}</span>
      <span className="nv-row__title" title={title}>{title}</span>
      {chip && <span className="nv-row__project">{item.project?.label ?? N.noProject}</span>}
    </a>
    <time className="nv-row__time" dateTime={item.at}>{when(item.at, f)}</time>
    {/* Its box is always there (hover and focus show it), so nothing shifts when it appears. A seen row keeps a quiet check in the same box. */}
    {seen ? <span className="nv-row__seen is-done" aria-label={N.isSeen} title={N.isSeen}><Check size={14} aria-hidden="true" /></span>
      : <button type="button" className="nv-row__seen" disabled={observer} aria-label={N.markSeen(title)} title={N.seen} onClick={() => onSeen(item)}><Check size={14} aria-hidden="true" /></button>}
    {item.practice && <PracticeLine item={item} />}
    {/* #508 B: what he must look at, one quiet line under the row. */}
    {item.validation?.look && <p className="nv-row__look" data-look="" title={item.validation.look}>{item.validation.look}</p>}
  </li>;
}

function Switch<T extends string>({ label, value, options, onChange, name }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void; name: string }) {
  return <div className="segmented nv-switch" role="radiogroup" aria-label={label} data-switch={name}>
    {options.map(([key, text]) => <button key={key} type="button" role="radio" aria-checked={value === key} className="segmented__item" data-value={key} onClick={() => onChange(key)}>{text}</button>)}
  </div>;
}

/**
 * #508 the list. Badge and title count only what is for him. « Unseen » (default) lists unseen rows; « All » adds the seen
 * ones of the last 30 days after them. « Time » is one list, « Project » one group per project. Agent activity is one
 * folded line at the bottom; opening it marks nothing. `onLeave` runs before a row opens (the bell closes).
 */
export function NouveauList({ variant, onLeave }: { variant: 'bell' | 'page'; onLeave?: () => void }) {
  const { t } = useI18n(), N = t.nouveau;
  const privacy = usePrivacy();
  const { data, failed } = useNouveau();
  const { kept, keep } = useKeptRows();
  const [prefs, setPrefs] = useState(readNouveauPrefs);
  const [activityOpen, setActivityOpen] = useState(false);
  const observer = isObserver();
  const view = useMemo(() => {
    if (!data) return null;
    // The live rows, the seen ones, and what he marked while the panel is open (a marked row keeps its place, dimmed).
    const rows = new Map<string, NouveauItem>([...data.items, ...data.seen, ...kept.values()].map(item => [item.id, item]));
    for (const item of kept.values()) rows.set(item.id, item);
    return arrangeNouveau([...rows.values()], new Set(kept.keys()), prefs.scope,
      item => item.private && !privacy.reveal || !privacy.reveal && privateRow([item.title, item.project?.label]));
  }, [data, kept, prefs.scope, privacy.reveal]);
  if (!data || !view) return <p className="nv-note" role="status">{failed ? N.failed : N.loading}</p>;
  const open = (item: NouveauItem) => {
    if (!item.seenAt) { keep([item]); markNouveauSeen({ ids: [item.id] }); }
    onLeave?.();
    // A merged PR opens on GitHub, in a new tab; everything else opens on the Board.
    if (/^https?:/.test(item.url)) window.open(item.url, '_blank', 'noopener');
    else if (item.url) navigate(item.url + (observer && !item.url.includes('?') ? '?observer=1' : ''));
  };
  const seen = (item: NouveauItem) => { keep([item]); markNouveauSeen({ ids: [item.id] }); };
  const all = () => {
    keep([...data.items, ...kept.values()].filter(item => !item.seenAt));
    markNouveauSeen({ all: true });
  };
  const set = (key: 'scope' | 'order', value: NouveauScope | NouveauOrder) => { saveNouveauPref(key, value); setPrefs(old => ({ ...old, [key]: value })); };
  const unseen = data.unseen;
  const byTime = prefs.order === 'time';
  // The unfolded line counts what is new in the view: in « Unseen », rows he just marked stay listed but no longer count.
  const activityCount = view.activity.filter(item => prefs.scope === 'all' || !item.seenAt).length;
  const showActivity = view.activity.length > 0 && (activityCount > 0 || activityOpen);
  const empty = !view.rows.length && !view.hidden;
  const youRows = view.rows.filter(item => item.relevance === 'you' && (!item.seenAt || kept.has(item.id))).length;
  const withLabel = byTime && youRows > 0 && view.rows.some(item => item.relevance === 'read' && (!item.seenAt || kept.has(item.id)));
  const firstYou = withLabel ? view.rows.find(item => item.relevance === 'you')?.id : undefined;
  const firstRead = withLabel ? view.rows.find(item => item.relevance === 'read' && (!item.seenAt || kept.has(item.id)))?.id : undefined;
  const line = (item: NouveauItem) => <Row key={item.id} item={item} onOpen={open} onSeen={seen} chip={byTime || item.relevance === 'activity'} />;
  return <div className={`nv nv--${variant}`} data-nouveau={variant} data-scope={prefs.scope} data-order={prefs.order}>
    <div className="nv__bar">
      <h2 className="nv__title">{N.title} <span data-nouveau-count="">{unseen}</span></h2>
      {/* Both switches and the button are always in the bar, so its height never changes. */}
      <div className="nv__controls">
        <Switch name="scope" label={N.scope.label} value={prefs.scope} options={[['unseen', N.scope.unseen], ['all', N.scope.all]]} onChange={value => set('scope', value)} />
        <Switch name="order" label={N.order.label} value={prefs.order} options={[['time', N.order.time], ['project', N.order.project]]} onChange={value => set('order', value)} />
      </div>
      <button type="button" className="btn btn--secondary btn--sm nv__all" data-mark-all="" disabled={observer || !data.unseenAll} onClick={all}>{N.markAll}</button>
    </div>
    <div className="nv__body">
      {empty && <p className="nv-note nv-note--empty">{N.empty}</p>}
      {byTime && view.rows.length > 0 && <ul className="nv-group__rows nv-list" data-list="time">
        {view.rows.map(item => <Fragment key={item.id}>
          {item.id === firstYou && <li className="nv-label" aria-hidden="true">{N.forYouTitle}</li>}
          {item.id === firstRead && <li className="nv-label" aria-hidden="true">{N.toRead}</li>}
          {line(item)}
        </Fragment>)}
      </ul>}
      {!byTime && view.groups.map(group => <section key={group.key || 'none'} className="nv-group" data-project={group.key || 'none'} aria-label={group.label ?? N.noProject}>
        <h3 className="nv-group__head"><span className="nv-group__name">{group.label ?? N.noProject}</span>{group.unseen > 0 && <span className="nv-group__count">{group.unseen}</span>}</h3>
        {group.sections.map(part => <div key={part.section} className="nv-section" data-section={part.section}>
          <h4 className="nv-section__head">{N.sections[part.section]}</h4>
          <ul className="nv-group__rows">{part.items.map(line)}</ul>
        </div>)}
      </section>)}
      {view.hidden > 0 && <div className="nv-private"><PrivateGroup count={view.hidden} /></div>}
      {showActivity && <div className="nv-activity" data-activity="">
        <button type="button" className="nv__fold" aria-expanded={activityOpen} data-fold="activity" onClick={() => setActivityOpen(!activityOpen)}>
          <ChevronRight size={15} aria-hidden="true" style={{ transform: activityOpen ? 'rotate(90deg)' : undefined }} />{N.activity(activityCount)}
        </button>
        {activityOpen && <ul className="nv-group__rows" data-group="activity">{view.activity.map(item => <Row key={item.id} item={item} onOpen={open} onSeen={seen} chip />)}</ul>}
      </div>}
    </div>
    {variant === 'bell' && <a className="nv__inbox" href={paths.inbox(null, nouveauQuery)}
      onClick={event => { event.preventDefault(); onLeave?.(); navigate(paths.inbox(null, nouveauQuery)); }}>{N.openInbox}</a>}
  </div>;
}

/** The bell: top right of every page. One quiet number; a click opens the short list beside it. Esc and an outside click close it. */
export function NouveauBell() {
  const { t } = useI18n(), N = t.nouveau;
  const { data } = useNouveau();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const count = data?.unseen ?? 0;
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); root.current?.querySelector<HTMLButtonElement>('.nv-bell__button')?.focus(); } };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);
  return <div className="nv-bell" ref={root} data-nouveau-bell="">
    <button type="button" className={`nv-bell__button${count ? ' has-count' : ''}`} data-guide-id="nouveau-bell" aria-expanded={open} aria-haspopup="dialog" aria-label={N.bell(count)} title={N.title}
      onClick={() => setOpen(!open)}>
      <Bell size={16} aria-hidden="true" />{count > 0 && <span className="nv-bell__count" data-nouveau-count="">{count}</span>}
    </button>
    {open && <div className="nv-bell__panel" role="dialog" aria-label={N.title}><NouveauList variant="bell" onLeave={() => setOpen(false)} /></div>}
  </div>;
}

/** The Inbox tab, right after « You owe »: the same count as the bell. */
export function NouveauTabButton({ current }: { current: boolean }) {
  const { t } = useI18n();
  const count = useNouveau().data?.unseen ?? 0;
  return <button type="button" className="inbox-tab" data-tab="new" aria-current={current ? 'page' : undefined} onClick={() => navigate(paths.inbox(null, nouveauQuery), { replace: true })}>
    {t.nouveau.title}{count > 0 && <span className="segmented__count inbox-tab__count" aria-live="polite">{count}</span>}
  </button>;
}
