import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import { answerRoutes, canStartAnswer, checkAndReplay, documentOf, isRepeatClick, useAnswerAttempt, useAnswerFailed } from '../lib/attention';
import { BULK_CHOICE, groupItemLine, groupItemName, groupOptions, needsHisFix, type CardGroupKey } from '../lib/cardGroups';
import { useSendAway, type AwayAnswer } from '../lib/sendAway';

/**
 * Several cards of one kind as one row. Open it to see each one and answer them one by one, or all at once. A click
 * takes the answered cards off the screen at once. A card whose answer fails comes back, and its group opens by itself so it can be seen.
 */
export function CardGroupRow({ group, requests, query }: { group: CardGroupKey; requests: InputRequest[]; query?: string }) {
  const { t } = useI18n();
  const G = t.attention.groups;
  const sendAway = useSendAway();
  const [sure, setSure] = useState(false);
  const failed = useAnswerFailed(requests.map(request => request.id));
  // When all its cards leave, the group unmounts: one that comes back has failed, and it starts open.
  const [open, setOpen] = useState(failed);
  useEffect(() => { if (failed) setOpen(true); }, [failed]);
  const answerOf = (request: InputRequest, choice: string): AwayAnswer[] => {
    const route = answerRoutes(request)[0];
    return route ? [{ request, fields: { choice }, route: route.kind, to: groupItemName(request, documentOf(request), group) }] : [];
  };
  // A card whose answer is on its way or unknown is not counted: its own row checks it, with the same answer.
  const answerable = requests.filter(request => canStartAnswer(request.id) && answerRoutes(request).length > 0 && documentOf(request)?.options?.some(option => option.id === BULK_CHOICE[group]));
  function all() {
    setSure(false);
    void sendAway(answerable.flatMap(request => answerOf(request, BULK_CHOICE[group])));
  }
  return (
    <details className="cgroupcards" data-group={group} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cgroupcards__head">
        <ChevronRight size={15} aria-hidden="true" className="cgroupcards__chev" />
        <span className="cgroupcards__title">{G.title[group](requests.length)}</span>
        <span className="cgroupcards__meta">{G.source[group]}</span>
      </summary>
      <div className="cgroupcards__body">
        {answerable.length > 1 && (
          <p className="cgroupcards__bulk">
            {sure
              ? <><button type="button" className="btn btn--primary btn--sm" onClick={all}>{G.bulkSure[group](answerable.length)}</button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setSure(false)}>{G.notNow}</button></>
              : <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSure(true)}>{G.bulk[group](answerable.length)}</button>}
          </p>
        )}
        <ul className="cgroupcards__list">
          {[...requests].sort((a, b) => Number(needsHisFix(documentOf(b))) - Number(needsHisFix(documentOf(a)))).map(request => <GroupItem key={request.id} request={request} group={group} query={query} answer={choice => void sendAway(answerOf(request, choice))} />)}
        </ul>
      </div>
    </details>
  );
}

/** One card of a group. When an answer's arrival is unknown, it says so here and can be checked: the same answer, never a second one. */
function GroupItem({ request, group, query, answer }: { request: InputRequest; group: CardGroupKey; query?: string; answer: (choice: string) => void }) {
  const { t } = useI18n();
  const G = t.attention.groups;
  const attempt = useAnswerAttempt(request.id);
  const doc = documentOf(request);
  const line = groupItemLine(doc, group);
  const unknown = attempt?.phase === 'uncertain';
  const refused = attempt?.phase === 'refused';
  const busy = attempt?.phase === 'sending' || attempt?.phase === 'checking';
  return (
    <li className="cgroupcards__item">
      <span className="cgroupcards__main">
        <span className="cgroupcards__name">{groupItemName(request, doc, group)}</span>
        {line && <span className="cgroupcards__line">{line}</span>}
        {unknown && <span className="cgroupcards__problem" role="status">{G.notConfirmed}</span>}
        {refused && <span className="cgroupcards__problem" role="status">{G.refused}</span>}
        {busy && <span className="cgroupcards__line" role="status">{t.attention.form.sending}</span>}
      </span>
      <span className="cgroupcards__actions">
        {unknown
          ? <button type="button" className="btn btn--secondary btn--sm" onClick={() => void checkAndReplay(request.id)}>{G.check}</button>
          : answerRoutes(request).length > 0 && groupOptions(request, doc).map(option => (
            <button key={option.id} type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={event => { if (!isRepeatClick(event)) answer(option.id); }}>{option.label}</button>
          ))}
        <Link className="btn btn--ghost btn--sm" to={paths.inbox(request.id, query)}>{G.details}</Link>
      </span>
    </li>
  );
}
