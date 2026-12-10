import { useState } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { feedbackStatus, matchesFeedback } from '../lib/noteInteractions';
import { useResource } from '../lib/hooks';
import { Link, navigate, paths } from '../router';
import { figureLine } from '../components/PageNotes';
import { boardTimezone } from '../../shared/board-settings';
import type { FeedbackItem, OutputKind } from '../../shared/page-notes';
import '../styles/page-notes.css';

/*
 * #483: his feedback on how pages were made, by output kind, in the Library. Each kind shows its open and settled
 * counts; a kind opens its feedback, each with its page, its reasons, his words and the settle line. An observer sees
 * the counts only (the server sends no item).
 */
const statuses = ['all', 'open', 'reviewed'] as const;

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { timeZone: boardTimezone(), day: 'numeric', month: 'short' });

export function FeedbackLog() {
  const { t } = useI18n(), F = t.pageNotes.feedback, L = t.pageNotes.feedbackLog, fr = t.locale === 'fr';
  const data = useResource('page-feedback', (_, signal) => api.pageFeedback(signal));
  const [kind, setKind] = useState<OutputKind | null>(null);
  const [status, setStatus] = useState<(typeof statuses)[number]>('all');
  const [query, setQuery] = useState('');
  const kinds = data.data?.kinds ?? [];
  const matching = (data.data?.items ?? []).filter(item => {
    const feedback = item.note.feedback;
    if (kind && feedback?.outputKind !== kind) return false;
    const labels = feedback ? [F.kinds[feedback.outputKind], ...feedback.reasons.map(reason => F.reasons[reason])] : [];
    return matchesFeedback(item, query, labels);
  });
  const counts = { all: matching.length, open: 0, reviewed: 0 };
  for (const item of matching) counts[feedbackStatus(item)]++;
  const items = status === 'all' ? matching : matching.filter(item => feedbackStatus(item) === status);
  return <section className="view view--scroll feedback-log" data-observer={data.data?.observer ? '1' : undefined}>
    <header className="feedback-log__head"><Link to={paths.library()}>{fr ? 'Bibliothèque' : 'Library'}</Link><h1>{fr ? 'Retours sur les pages' : 'Feedback on pages'}</h1>
      <p>{fr ? 'Tes retours sur la façon dont les pages sont faites, par type de sortie. Le responsable du skill les lit avant la prochaine sortie de ce type.'
        : 'Your feedback on how pages are made, by output kind. The owner of the skill reads it before the next output of that kind.'}</p></header>
    {data.error && <p role="alert">{fr ? 'Les retours n’ont pas pu charger.' : 'The feedback could not load.'}</p>}
    {!data.data && !data.error && <p role="status">{fr ? 'Chargement…' : 'Loading…'}</p>}
    {data.data && <table className="feedback-log__kinds">
      <thead><tr><th scope="col">{fr ? 'Type de sortie' : 'Output kind'}</th><th scope="col">{fr ? 'Ouverts' : 'Open'}</th><th scope="col">{fr ? 'Traités' : 'Settled'}</th></tr></thead>
      <tbody>{kinds.map(row => <tr key={row.outputKind} data-kind={row.outputKind} aria-selected={kind === row.outputKind}>
        <th scope="row">{data.data!.observer || !(row.open + row.settled) ? F.kinds[row.outputKind]
          : <button type="button" onClick={() => setKind(kind === row.outputKind ? null : row.outputKind)}>{F.kinds[row.outputKind]}</button>}</th>
        <td data-count="open">{row.open}</td><td data-count="settled">{row.settled}</td>
      </tr>)}</tbody>
    </table>}
    {data.data && !data.data.observer && <>
      {kind && <p className="feedback-log__filter">{F.kinds[kind]} · <button type="button" onClick={() => setKind(null)}>{fr ? 'Tous les types' : 'All kinds'}</button></p>}
      <div className="feedback-log__controls">
        <div className="feedback-log__statuses" role="group" aria-label={L.status}>
          {statuses.map(value => <button key={value} type="button" aria-pressed={status === value} onClick={() => setStatus(value)}>
            {L[value]} <span className="feedback-log__count">{counts[value]}</span>
          </button>)}
        </div>
        <input type="search" aria-label={L.search} placeholder={L.search} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      {!items.length && <p role="status">{status !== 'all' || kind || query.trim() ? L.noMatches : fr ? 'Aucun retour pour l’instant.' : 'No feedback yet.'}</p>}
      <ol className="feedback-log__items">{items.map(item => <FeedbackRow key={item.note.id} item={item} />)}</ol>
    </>}
  </section>;
}

function FeedbackRow({ item }: { item: FeedbackItem }) {
  const { t } = useI18n(), F = t.pageNotes.feedback;
  const { note, page } = item, feedback = note.feedback!;
  const href = new URL(page.url).pathname + new URL(page.url).hash;
  const where = note.anchor?.selector ? `« ${note.anchor.selector.exact.slice(0, 120)}${note.anchor.selector.exact.length > 120 ? '…' : ''} »`
    : note.anchor?.figure ? figureLine(t, note.anchor.figure) : null;
  const C = t.pageNotes.change, fixed = item.fixed;
  return <li className="feedback-log__item" data-state={item.state ?? (feedback.settle ? 'settled' : 'open')}>
    <p className="feedback-log__page"><a href={href} onClick={event => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); navigate(href); }}>{page.title}</a>
      <span> · {F.kinds[feedback.outputKind]} · v{note.pageVersion} · {day(note.createdAt)}</span></p>
    {where && <blockquote className="note-card__quote">{where}</blockquote>}
    {feedback.reasons.length > 0 && <p className="feedback-reasons">{feedback.reasons.map(reason => <span key={reason} className="feedback-chip feedback-chip--static">{F.reasons[reason] ?? reason}</span>)}</p>}
    {note.text && <p className="feedback-log__words">{note.text}</p>}
    {fixed && note.change?.oldText && <p className="feedback-log__old"><span className="change-fold__label">{C.before}</span> <s>{note.change.oldText.slice(0, 200)}{note.change.oldText.length > 200 ? '…' : ''}</s></p>}
    {fixed
      ? <p className="feedback-line feedback-line--settled"><strong>{C.fixed}</strong> {C.versions(fixed.fromVersion, fixed.toVersion)}</p>
      : feedback.settle
      ? <p className="feedback-line feedback-line--settled"><strong>{feedback.settle.outcome === 'changed' ? F.changed : F.noChange}</strong> {feedback.settle.text}
        {feedback.settle.rule && <span className="feedback-line__rule"><code className="thread-reference">{feedback.settle.rule}</code>{feedback.settle.file && <> · <code className="thread-reference">{feedback.settle.file}</code></>}</span>}</p>
      : <p className="feedback-line feedback-line--open">{F.waiting(F.kinds[feedback.outputKind], F.owner(feedback.owner))}</p>}
  </li>;
}
