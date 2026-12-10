import { useEffect, useRef, useState } from 'react';
import { agentNamesRaw } from '../lib/agents';
import { usePrivateText } from '../lib/privacy';
import { navigate, paths } from '../router';
import { X } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import { cardOrder } from '../../shared/card-order';
import { useI18n } from '../i18n';
import { agentName } from '../lib/agents';
import { answerRoutes, askerOf, checkAndReplay, documentOf, isRepeatClick, newBlockers, openQuickAnswer, requestHeadline, useAnswerAttempt, useAttention } from '../lib/attention';
import { isSmallCard, smallCardTitle } from '../lib/cardGroups';
import { useSendAway } from '../lib/sendAway';
import { useWorkspace } from '../state/workspace';
import { linkedReaders } from '../lib/pageQuestions';

/** Every string a card can show, for the privacy gate: its document, text, context, options and headline. */
export const requestStrings = (request: InputRequest): unknown[] => [request.document, request.text, request.context, request.options, requestHeadline(request)];

export function isSmallRequest(request: InputRequest): boolean {
  return answerRoutes(request).length > 0 && linkedReaders(request).length === 0 && isSmallCard(documentOf(request));
}

/**
 * The answers of a small card, as buttons, in the card's own order and with no recommendation. A click takes the card
 * off the screen at once. If the answer's arrival is then unknown, the card comes back and it can be checked: the same answer, never a second one.
 */
export function SmallCardButtons({ request }: { request: InputRequest }) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  const sendAway = useSendAway();
  const G = t.attention.groups;
  const attempt = useAnswerAttempt(request.id);
  const route = answerRoutes(request)[0];
  if (attempt?.phase === 'uncertain') return (
    <span className="smallcard__buttons">
      <span className="cgroupcards__problem" role="status">{G.notConfirmed}</span>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => void checkAndReplay(request.id)}>{G.check}</button>
    </span>
  );
  const busy = attempt?.phase === 'sending' || attempt?.phase === 'checking';
  const asker = askerOf(request, index.sessions);
  return (
    <span className="smallcard__buttons">
      {attempt?.phase === 'refused' && <span className="cgroupcards__problem" role="status">{G.refused}</span>}
      {busy && <span className="cgroupcards__line" role="status">{t.attention.form.sending}</span>}
      {route && cardOrder(request.id, documentOf(request)?.options ?? []).map(option => (
        <button key={option.id} type="button" className="btn btn--secondary btn--sm" disabled={busy}
          onClick={event => { if (!isRepeatClick(event)) void sendAway([{ request, fields: { choice: option.id }, route: route.kind, to: asker ? agentName(asker) : null }]); }}>{option.label}</button>
      ))}
    </span>
  );
}

/** All a small card says. Its title shows when it adds to the question. */
export function SmallCardText({ request, className }: { request: InputRequest; className: string }) {
  const doc = documentOf(request)!, title = smallCardTitle(doc);
  return <span className={className}>{title && <strong className="smallcard__title">{title}</strong>}{doc.ask}</span>;
}

/** A small question that arrives while the Board is open: a little pop-up, answered there. Later leaves it in the Inbox. */
export function SmallQuestionPopup({ ready }: { ready: boolean }) {
  const { requests } = useAttention();
  const known = useRef<Set<string> | null>(null);
  const [waiting, setWaiting] = useState<string[]>([]);
  useEffect(() => {
    if (!ready) return;
    if (!known.current) { known.current = new Set(requests.map(request => request.id)); return; }
    const fresh = newBlockers(requests, known.current).filter(isSmallRequest).map(request => request.id);
    if (fresh.length) setWaiting(ids => [...ids, ...fresh]);
  }, [ready, requests]);
  const request = waiting.map(id => requests.find(candidate => candidate.id === id)).find((candidate): candidate is InputRequest => !!candidate && isSmallRequest(candidate));
  if (!request) return null;
  const later = () => setWaiting(ids => ids.filter(id => id !== request.id));
  return <SmallPopup request={request} later={later} />;
}

/** One arriving small card. A private one (lib/privacy) says "Private question": Answer opens it in the Inbox. */
function SmallPopup({ request, later }: { request: InputRequest; later: () => void }) {
  const { t } = useI18n();
  const S = t.attention.small;
  const { index } = useWorkspace();
  const doc = documentOf(request)!;
  const asker = askerOf(request, index.sessions);
  // Decided on raw values: the asker's own names, not the shown name (already masked when private).
  const { masked } = usePrivateText([...requestStrings(request), ...agentNamesRaw(asker), asker?.project?.name]);
  if (masked) return (
    <div className="smallcard is-private" role="dialog" aria-label={t.privacy.question} data-track-ignore>
      <span className="smallcard__ask">{t.privacy.question}</span>
      <div className="smallcard__row">
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => { later(); navigate(paths.inbox(request.id)); }}>{t.privacy.answer}</button>
      </div>
      <button type="button" className="icon-btn icon-btn--sm smallcard__close" aria-label={S.later} title={S.later} onClick={later}><X size={14} /></button>
    </div>
  );
  return (
    <div className="smallcard" role="dialog" aria-label={doc.title} data-track-ignore>
      <SmallCardText request={request} className="smallcard__ask" />
      <div className="smallcard__row">
        <SmallCardButtons request={request} />
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => { later(); openQuickAnswer(request.id); }}>{S.other}</button>
      </div>
      <button type="button" className="icon-btn icon-btn--sm smallcard__close" aria-label={S.later} title={S.later} onClick={later}><X size={14} /></button>
    </div>
  );
}
