import { useEffect, useRef, useState } from 'react';
import type { NightBlockGiven, NightBlockItemView, NightBlockView } from '../../shared/night-block';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { usePageView } from '../lib/pageView';
import { usePrivateRow } from '../lib/todayPrivacy';
import { isObserver } from '../lib/uiTelemetry';
import { nightCause } from '../lib/nightReview';
import { Segmented } from './System';
import { OverLimit } from './OverLimit';
import { ANSWER_LIMITS, charsOver } from '../../shared/answer-limits';
import { Link, paths } from '../router';
import { NightText } from './NightText';

/** #467: where Learn lists the evening reviews (Learn › Progress, its « Révisions du soir » section). */
export const NIGHT_LEARN = `${paths.progres()}#soir`;

type Draft = { value: string; skipped: boolean; requestId: string };
function given(item: NightBlockItemView, draft?: Draft): NightBlockGiven | null {
  if (!draft) return null;
  if (draft.skipped) return { skipped: true };
  if (!draft.value.trim()) return null;
  if (item.format !== 'choice' && item.format !== 'number' && charsOver(draft.value.trim(), ANSWER_LIMITS.night) > 0) return null;
  if (item.format === 'choice') return item.options?.some(option => option.id === draft.value) ? { choice: draft.value } : null;
  if (item.format === 'number') return Number.isFinite(Number(draft.value)) ? { value: Number(draft.value) } : null;
  return { text: draft.value.trim() };
}

const sentence = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1) + '.';

/**
 * #478 part 2: Today shows the review only when there are questions to answer (`formOnly`): the notice line (« Tonight
 * at 23:00 », a failed or empty run) left Today with the owner's yes; it is the evening's row of the list.
 */
export function NightReview({ formOnly = false }: { formOnly?: boolean } = {}) {
  const { t, f } = useI18n(), m = t.todayPage;
  const resource = useResource('night-block', (_, signal) => api.nightBlock(signal));
  useVisibleInterval(resource.refresh, 60_000);
  useEffect(() => {
    if (resource.data && window.location.hash === '#night-block') document.getElementById('night-block')?.scrollIntoView({ block: 'start' });
  }, [resource.data?.block?.id, !!resource.data]);
  const gate = usePrivateRow([resource.data]);
  if (formOnly && !resource.data?.block) return null;
  if (gate.masked) return <section id="night-block" className="night-review"><h2>{m.private}</h2></section>;
  if (!resource.data) return resource.error ? <section id="night-block" className="night-review" role="status">
    <p>{m.unavailable}</p><button type="button" className="btn btn--secondary" onClick={resource.reload}>{t.common.retry}</button>
  </section> : null;
  const { block, run, earlier, next } = resource.data;
  if (block) return <ReviewForm key={`${block.id}:${block.revision}`} initial={block} refresh={resource.reload} />;
  if (formOnly) return null;
  const tonight = next ? m.tonightAt(f.clockTime(next.scheduledAt)) : null;
  // A run of an earlier evening is never "tonight" (15/11: the 14th's failure was shown on the 15th as tonight's).
  if (!run || earlier) {
    const past = run?.outcome === 'failed' ? m.lastNight(f.shortDay(run.day), nightCause(m, run.cause)) : null;
    if (!past && !tonight) return null;
    return <section id="night-block" className="night-review night-review--notice" role="status"><h2>{tonight ? m.review : m.pastReview}</h2>
      {tonight && <p>{tonight}</p>}{past && <p className="night-review__meta">{past}</p>}</section>;
  }
  const notice = run.outcome === 'failed' ? m.failed : run.outcome === 'running' ? m.running
    : run.outcome === 'scheduled' ? m.scheduled : m.empty;
  // Why tonight's run failed, in plain words, under the generic line.
  const reason = run.outcome === 'failed' ? sentence(nightCause(m, run.cause)) : null;
  return <section id="night-block" className="night-review night-review--notice" role="status"><h2>{m.review}</h2><p>{notice}</p>
    {reason && <p className="night-review__meta">{reason}</p>}</section>;
}

function ReviewForm({ initial, refresh }: { initial: NightBlockView; refresh: () => void }) {
  const { t, f } = useI18n(), m = t.todayPage;
  const [saved, setSaved] = useState(initial);
  const block = initial.answered > saved.answered ? initial : saved;
  const now = useNow();
  const expired = initial.state === 'expired' || Date.parse(block.expiresAt) <= now;
  const observer = isObserver();
  const [view, setView] = usePageView('master-board:today:review', ['all', 'one'], 'all');
  const [cursor, setCursor] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const sending = useRef(false);
  const remaining = block.items.filter(item => !item.answer);
  const ready = remaining.length > 0 && remaining.every(item => given(item, drafts[item.id]));
  function draft(item: NightBlockItemView, value: string, skipped = false) {
    setDrafts(current => ({ ...current, [item.id]: { value, skipped, requestId: crypto.randomUUID() } }));
  }
  async function send() {
    if (!ready || expired || Date.parse(block.expiresAt) <= Date.now() || observer || sending.current) return;
    sending.current = true; setBusy(true); setFailed(false);
    // The server accepts one item per request. One user Send saves all remaining answers.
    // Keep each request id on failure, so retrying a lost response cannot duplicate evidence.
    try {
      for (const item of remaining) {
        const receipt = await api.nightAnswer(block.id, { requestId: drafts[item.id].requestId, itemId: item.id, answer: given(item, drafts[item.id])! });
        setSaved(receipt.block);
      }
    } catch { setFailed(true); }
    finally { sending.current = false; setBusy(false); refresh(); }
  }
  const items = view === 'all' ? block.items : block.items.slice(cursor, cursor + 1);
  // #467 (owner, 18/11 22:20): once every item is answered, the block leaves Today; one line stays, and Learn keeps it.
  if (block.state === 'complete') return <section id="night-block" className="night-review night-review--notice night-review--done" role="status">
    <p>{m.done(block.answered, block.total)} · <Link to={NIGHT_LEARN}>{m.seeInLearn}</Link></p>
  </section>;
  return <section id="night-block" className="night-review" aria-labelledby="night-review-title">
    <header className="night-review__head">
      <div><h2 id="night-review-title">{m.review}</h2><p>{m.reviewSummary(block.total, block.minutes)}</p>
        <p className="night-review__meta"><time dateTime={block.expiresAt}>{f.fullDateTime(block.expiresAt)}</time> · {m.answered(block.answered, block.total)} · <Link to={NIGHT_LEARN}>{m.seeInLearn}</Link></p></div>
      <Segmented label={m.reviewView} value={view} onChange={setView} options={[{ value: 'all', label: m.together }, { value: 'one', label: m.one }]} />
    </header>
    <div className="night-review__track" aria-hidden="true">{block.items.map(item => <span key={item.id} className={item.answer ? 'is-saved' : given(item, drafts[item.id]) ? 'is-draft' : ''} />)}</div>
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      {items.map(item => <fieldset key={item.id} className="night-review__item" data-review-item={item.id} disabled={busy || expired || observer || !!item.answer}>
        <legend><span>{block.items.indexOf(item) + 1}</span><NightText text={item.ask} />
          {/* #467: quiet and always visible, under the question: where it comes from (opened at its step), and its concept. */}
          {item.origin && <small className="night-review__from">{m.from} {item.origin.ref ? <Link to={item.origin.ref}>{item.origin.title}</Link> : <span>{item.origin.title}</span>}
            {/* A wiki entry is the concept's own page: one link says both. */}
            {item.concept?.topic && item.origin.ref?.split('#')[0] !== paths.savoir(item.concept.topic) && <> · <Link to={paths.savoir(item.concept.topic)} className="night-review__concept" title={m.conceptTitle}>{item.concept.title ?? item.concept.topic}</Link></>}
          </small>}
        </legend>
        {item.answer ? <div className="night-review__result" role="status">
          <strong>{m.result[item.answer.result]}</strong><div className="night-review__line">{m.key}: <NightText text={item.options?.find(option => option.id === item.key)?.text ?? item.key ?? ''} plain /></div>
          {item.explanation && <div className="night-review__line"><NightText text={item.explanation} /></div>}
        </div> : <div className="night-review__answer">
          {item.format === 'choice' ? <div role="group" aria-label={m.choice} className="night-review__options">
            {item.options?.map(option => <button key={option.id} type="button" aria-pressed={!drafts[item.id]?.skipped && drafts[item.id]?.value === option.id}
              onClick={() => draft(item, option.id)}><NightText text={option.text} plain /></button>)}
          </div> : <label className="night-review__field"><span className="sr-only">{item.format === 'number' ? m.number : m.text}</span>
            {item.format === 'number' ? <input type="number" step="any" inputMode="decimal" value={drafts[item.id]?.value ?? ''} onChange={event => draft(item, event.target.value)} />
              : <textarea rows={2} value={drafts[item.id]?.value ?? ''} onChange={event => draft(item, event.target.value)} />}
          </label>}
          {item.format !== 'choice' && item.format !== 'number' && <OverLimit text={drafts[item.id]?.value.trim()} max={ANSWER_LIMITS.night} />}
          <button type="button" className="night-review__skip" aria-pressed={drafts[item.id]?.skipped ?? false}
            onClick={() => draft(item, drafts[item.id]?.value ?? '', !drafts[item.id]?.skipped)}>{m.skip}</button>
        </div>}
      </fieldset>)}
      {view === 'one' && <nav className="night-review__nav" aria-label={m.reviewView}>
        <button type="button" className="btn btn--ghost" disabled={cursor === 0} onClick={() => setCursor(n => n - 1)}>{m.previous}</button>
        <span>{m.question(cursor + 1, block.total)}</span>
        <button type="button" className="btn btn--ghost" disabled={cursor >= block.items.length - 1} onClick={() => setCursor(n => n + 1)}>{m.nextQuestion}</button>
      </nav>}
      <footer className="night-review__send">
        {expired ? <p role="status">{m.expired}</p>
          : <button type="submit" className="btn btn--primary" disabled={!ready || busy || observer}>{busy ? m.sending : m.send}</button>}
        {observer && <span>{m.observer}</span>}
        {failed && <p role="alert">{m.notSaved}</p>}
      </footer>
    </form>
  </section>;
}
