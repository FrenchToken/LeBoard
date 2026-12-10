import type { InputRequest } from '../../shared/attention';
import { answerRoutes, askerOf, documentOf, isInferredClosure, tabOf, useAttention, useAnswerAttempt, useDraft } from '../lib/attention';
import { linkedReaders } from '../lib/pageQuestions';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { AnswerForm, CloseControl } from './AnswerForm';
import { AnswerReceipt, ChatAnswerReceipt, ClosedNote, QuestionContent } from './Question';
import { useQuestionAuthor } from './AnswerDestination';
import type { PartHosts } from './PartsForm';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';

/** Presentation only: the Inbox and both readers subscribe to the canonical request store. */
export function ReaderQuestion({ request, partHosts, barHost, deck }: { request: InputRequest; partHosts?: PartHosts; barHost?: HTMLElement | null; deck?: boolean }) {
  const { index } = useWorkspace();
  const asker = askerOf(request, index.sessions);
  const author = useQuestionAuthor(request, asker);
  const open = tabOf(request) === 'owe';
  const { draft, needsReview, update } = useDraft(request);
  const attempt = useAnswerAttempt(request.id);
  const locked = needsReview || attempt?.phase === 'sending' || attempt?.phase === 'checking' || attempt?.phase === 'uncertain';
  const stepPick = open && answerRoutes(request).length > 0 && documentOf(request)?.accepts.step
    ? { selected: draft.step, onPick: (step: string | null) => update({ step }), disabled: locked } : undefined;
  return <div className="page-question" id={`q-${request.id}`} tabIndex={-1}>
    <QuestionContent request={request} asker={asker} stepPick={stepPick} showOptions={!open} chosen={request.answer?.choice ?? null} headingLevel={2} />
    {request.answer ? <AnswerReceipt request={request} /> : request.chatAnswer || request.conversationAnswer ? <ChatAnswerReceipt request={request} /> : request.closed ? <ClosedNote request={request} /> : null}
    {open && <AnswerForm request={request} asker={asker} variant="full" sendTo={author.who.to} destinationShown partHosts={partHosts} {...(barHost !== undefined ? { barHost } : {})} {...(deck ? { deck } : {})} />}
    {!open && isInferredClosure(request) && <CloseControl request={request} disabled={false} />}
  </div>;
}

export function DocumentRequests({ id, request: focused }: { id: string; request?: InputRequest }) {
  const { requests } = useAttention();
  const { t } = useI18n();
  const { reveal } = usePrivacy();
  const linked = requests.filter(request => ['owe', 'answered'].includes(tabOf(request)) && linkedReaders(request).some(ref => ref.store === 'artifact' && ref.id === id)
    && (reveal || !privateRow([request.document, request.text, request.context, request.options])));
  if (focused && !linked.some(request => request.id === focused.id)) linked.push(focused);
  return linked.length ? <section className="page-questions" aria-label={t.pages.questions}>{linked.map(request => <ReaderQuestion key={request.id} request={request} />)}</section> : null;
}
