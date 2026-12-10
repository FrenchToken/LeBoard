import { useId, useMemo, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import type { LibraryTreeView } from '../../shared/library';
import { api } from '../api';
import { Link, paths } from '../router';
import { useI18n, type Messages } from '../i18n';
import { dateFormat } from '../i18n/locale';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { resolveTopicId } from '../lib/libraryTree';
import { usePrivateDisplay } from '../lib/privacy';
import { INLINE_CONCEPTS, SCORE_MAX, boardRef, countsLine, filledSegments, roundCell, type RoundCell } from '../lib/mockRounds';

/*
 * #526: Learn's « Mock rounds » tab. One row per round, newest first, read from `GET /api/mock-rounds`: the date and the
 * start time (the data has no end time), the round's name, each score as the Tutor wrote it (name, n/4, four segments;
 * never an average), the weak points in the Tutor's words, the concepts not passed (links to their topic pages), the
 * counts of questions, and the debrief page. A private round, for an observer, shows only its date and its counts.
 * The page frame (title and count line) holds its place in every state. From 700px a table; under it, one block per round.
 */

const REFRESH_MS = 60_000;

export function MockRoundsMain({ tree }: { tree: LibraryTreeView | null }) {
  const { t } = useI18n();
  const M = t.apprendre.mock;
  const rounds = useResource('apprendre:mock-rounds', (_, signal) => api.mockRounds(signal));
  useVisibleInterval(rounds.refresh, REFRESH_MS);
  const list = rounds.data?.rounds ?? null;
  const rawCells = useMemo(() => list?.map(roundCell) ?? null, [list]);
  // Round names, gaps and concept ids go through the board-wide private-words display, like every other Learn list.
  const cells = usePrivateDisplay(rawCells);
  const lead = cells === null ? (rounds.error ? M.failed : M.loading) : cells.length === 0 ? M.none : M.count(cells.length);
  return (
    <div className="view view--scroll apage-view">
      <div className="apage apage--wide mr">
        <header className="apage__head">
          <h1 className="apage__title">{M.title}</h1>
          <p className="apage__lead" role="status">{lead}</p>
        </header>
        {cells === null
          ? rounds.error && (
            <div className="mr__state" role="alert">
              <button type="button" className="btn btn--secondary btn--sm" onClick={rounds.reload}><RefreshCw size={14} aria-hidden="true" />{M.retry}</button>
            </div>
          )
          : cells.length === 0
            ? <p className="mr__state">{M.empty}</p>
            : <RoundsTable cells={cells} tree={tree} />}
      </div>
    </div>
  );
}

function RoundsTable({ cells, tree }: { cells: RoundCell[]; tree: LibraryTreeView | null }) {
  const { t } = useI18n();
  const C = t.apprendre.mock.columns;
  return (
    <table className="mr__table">
      <thead>
        <tr><th scope="col">{C.date}</th><th scope="col">{C.round}</th><th scope="col">{C.scores}</th><th scope="col">{C.weak}</th></tr>
      </thead>
      <tbody>
        {cells.map((cell, index) => <RoundRow key={`${cell.at}|${index}`} cell={cell} tree={tree} />)}
      </tbody>
    </table>
  );
}

/** A concept id, as the topic it now opens and its title; an id the tree does not know shows as the id, without a link. */
function topicOf(tree: LibraryTreeView | null, id: string): { id: string; title: string; known: boolean } {
  const resolved = tree?.tree ? resolveTopicId(tree, id) : null;
  const topic = resolved ? tree!.tree!.topics.find(item => item.id === resolved) : null;
  return topic ? { id: topic.id, title: topic.title, known: true } : { id, title: id, known: false };
}

function RoundRow({ cell, tree }: { cell: RoundCell; tree: LibraryTreeView | null }) {
  const { t, locale, f } = useI18n();
  const M = t.apprendre.mock;
  const at = new Date(cell.at);
  const day = Number.isNaN(at.getTime()) ? '' : dateFormat(locale, { day: 'numeric', month: 'short' }).format(at);
  const ref = boardRef(cell.ref);
  const line = countsLine(cell.counts, { colon: M.colon, questions: M.questions, passed: M.passed, partial: M.partial, failed: M.failedWord });
  const [open, setOpen] = useState(false);
  const subId = useId();
  const many = cell.notPassed.length > INLINE_CONCEPTS;
  return (
    <>
    <tr className={`mr__row${cell.masked ? ' is-masked' : ''}${many && open ? ' is-open' : ''}`}>
      <td className="mr__date" data-label={M.columns.date}>
        <strong>{day}</strong>
        <span title={f.fullDateTime(cell.at)}>{f.clockTime(cell.at)}</span>
      </td>
      <td className="mr__round" data-label={M.columns.round}>{cell.masked ? M.privateRound : cell.name}</td>
      <td className="mr__scores" data-label={M.columns.scores}>
        {cell.masked ? null : cell.hasSummary
          ? (
            <ul className="mr__score-list">
              {cell.scores.map(score => <ScoreLine key={score.name} name={score.name} score={score.score} t={t} />)}
            </ul>
          )
          : <p className="mr__quiet">{M.noSummary}</p>}
      </td>
      <td className="mr__weak" data-label={M.columns.weak}>
        {cell.gaps.map((gap, index) => <p key={index} className="mr__gap">{gap}</p>)}
        {cell.notPassed.length > 0 && <NotPassed ids={cell.notPassed} tree={tree} open={open} onToggle={() => setOpen(value => !value)} controls={subId} />}
        {line && <p className="mr__quiet mr__counts">{line}</p>}
        {cell.secondAgreed !== null && <p className="mr__quiet">{cell.secondAgreed ? M.secondAgreed : M.secondDisagreed}</p>}
        {ref && <p className="mr__debrief"><Link to={ref} className="mr__link mr__link--strong">{M.debrief}</Link></p>}
      </td>
    </tr>
    {many && open && (
      <tr className="mr__sub" id={subId}>
        <td colSpan={4}><ul className="mr__sub-list">{conceptLinks(cell.notPassed, tree).map((link, index) => <li key={index}>{link}</li>)}</ul></td>
      </tr>
    )}
    </>
  );
}

function ScoreLine({ name, score, t }: { name: string; score: number; t: Messages }) {
  const filled = filledSegments(score);
  return (
    <li className="mr__score" aria-label={t.apprendre.mock.score(name, score, SCORE_MAX)}>
      <span className="mr__score-name">{name}</span>
      <span className="mr__score-n" aria-hidden="true">{score}/{SCORE_MAX}</span>
      <span className="mr__bar" aria-hidden="true">
        {Array.from({ length: SCORE_MAX }, (_, i) => <span key={i} className={`mr__seg${i < filled ? ' is-on' : ''}`} />)}
      </span>
    </li>
  );
}

function conceptLinks(ids: string[], tree: LibraryTreeView | null) {
  return ids.map((id, index) => {
    const topic = topicOf(tree, id);
    return topic.known ? <Link key={`${index}:${id}`} to={paths.savoir(topic.id)} className="mr__link">{topic.title}</Link> : <span key={`${index}:${id}`}>{topic.title}</span>;
  });
}

/**
 * The concepts not passed. One or two: inline. More: one line with the count, known at once from the data, as a button; the list
 * opens under the round, across the table (a sub-row of the round), so nothing in the round's own cells moves.
 */
function NotPassed({ ids, tree, open, onToggle, controls }: { ids: string[]; tree: LibraryTreeView | null; open: boolean; onToggle: () => void; controls: string }) {
  const { t } = useI18n();
  const M = t.apprendre.mock;
  if (ids.length <= INLINE_CONCEPTS) {
    return <p className="mr__gap mr__not-passed">{M.notPassed}{' '}{conceptLinks(ids, tree).map((link, index) => <span key={index}>{index > 0 && ', '}{link}</span>)}</p>;
  }
  return (
    <p className="mr__fold mr__not-passed">
      <button type="button" className="mr__fold-toggle" aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}>
        <ChevronRight size={16} aria-hidden="true" />{M.notPassedCount(ids.length)}
      </button>
    </p>
  );
}
