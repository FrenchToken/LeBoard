import { useEffect, useState, type KeyboardEvent } from 'react';
import { Maximize2 } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import { navigate, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { failureText, useI18n } from '../i18n';
import { isTypingTarget, useNow } from '../lib/hooks';
import { agentName } from '../lib/agents';
import {
  activityOf, answerRoutes, askerOf, densityOf, inboxReturn, openQuickAnswer, tabOf, useAttention, useQuickAnswerId, useRequestPolling,
} from '../lib/attention';
import { Dialog } from './Dialog';
import { AnswerForm } from './AnswerForm';
import { AnswerReceipt, ChatAnswerReceipt, ClosedNote, QuestionContent } from './Question';
import { QuestionActions } from './QuestionActions';
import { AnswerDestination, useQuestionAuthor } from './AnswerDestination';
import { useKnownPersonalAgents } from '../lib/personalAgents';
import { authorRole } from '../lib/questionCard';
import { linkedReaders } from '../lib/pageQuestions';

/*
 * The quick popup: enough context to answer a simple question without
 * leaving the page. A question with a trace or code to read, or that asks
 * for a step or code, is answered in its full view instead.
 *
 * The question scrolls; Send stays in the footer with the three actions
 * (answer, ask for clarification, ask a question) and one "…" for the rest,
 * so Send is on screen whatever the question's length.
 */
export function QuickAnswerHost() {
  const id = useQuickAnswerId();
  const { byId } = useAttention();
  const { index } = useWorkspace();
  const { t, f } = useI18n();
  const agents = useKnownPersonalAgents();
  const request = id ? byId.get(id) ?? null : null;
  const backed = !!request && linkedReaders(request).length > 0;
  useEffect(() => {
    if (!id || !backed) return;
    inboxReturn.focusId = id;
    openQuickAnswer(null);
    navigate(paths.inbox(id));
  }, [id, backed]);
  const asker = request ? askerOf(request, index.sessions) : null;
  // The Coach and the Tutor by their role, whatever their conversation is called.
  const role = request ? authorRole(request, agents) : null;
  const name = role ? t.mainAgents.role[role] : asker ? agentName(asker) : null;
  const now = useNow();
  // Who asks, work or study when its author declared it, and when, in one short line; the question itself is the body.
  const activity = request ? activityOf(request) : null;
  const title = `${name ?? t.attention.quick.titleUnknown}${activity ? ` · ${t.attention.activity[activity]}` : ''}${request ? ` · ${f.relativeTime(request.askedAt, now)}` : ''}`;
  if (backed) return null;
  return (
    <Dialog open={id !== null} onClose={() => openQuickAnswer(null)} size="md" className={`dialog--sheet qdialog${(request?.document?.preview || request?.document?.parts) ? ' qdialog--wide' : ''}`} title={title}>
      {id && <QuickBody key={id} id={id} />}
    </Dialog>
  );
}

function QuickBody({ id }: { id: string }) {
  const { t } = useI18n();
  const { byId } = useAttention();
  const polling = useRequestPolling(id);
  const request = byId.get(id) ?? null;
  const q = t.attention.quick;

  if (!request) {
    return (
      <div className="dialog__body">
        {polling.loading
          ? <p className="send-status" role="status">{t.common.loading}…</p>
          : <p className="qempty">{polling.error ? failureText(polling.error, t) : q.missing}</p>}
      </div>
    );
  }

  return <QuickLoaded request={request} />;
}

function QuickLoaded({ request }: { request: InputRequest }) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  const { requests } = useAttention();
  const q = t.attention.quick;
  const id = request.id;
  const asker = askerOf(request, index.sessions);
  const author = useQuestionAuthor(request, asker);
  // Where the answer form puts Send: the footer, out of the scrolling question.
  const [barHost, setBarHost] = useState<HTMLDivElement | null>(null);
  const density = densityOf(request);
  const open = tabOf(request) === 'owe';
  const fullOnly = open && density === 'full' && answerRoutes(request).length > 0;
  const owed = requests.filter(item => tabOf(item) === 'owe');
  const position = owed.findIndex(item => item.id === id);
  const next = owed.length > 1 ? owed[(position + 1) % owed.length] : null;

  function goFull() {
    inboxReturn.focusId = id;
    openQuickAnswer(null);
    navigate(paths.inbox(id));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
    if (event.key === 'f') { event.preventDefault(); goFull(); }
    else if (event.key === 'n' && next) { event.preventDefault(); openQuickAnswer(next.id); }
  }

  return (
    // A board link inside the popup (agent, parent, conversation) navigates; the popup then closes rather than cover the new page.
    <div className="qdialog__frame" onKeyDown={onKeyDown}
      onClick={event => { if (event.target instanceof Element && event.target.closest('a[href^="/"]')) openQuickAnswer(null); }}>
      <div className="dialog__body qdialog__body">
        <QuestionContent bare request={request} asker={asker} summaryOnly={density === 'full'} headingLevel={3}
          showOptions={!open || answerRoutes(request).length === 0} chosen={request.answer?.choice ?? null} />
        {!request.document?.preview && <AnswerDestination request={request} author={author} />}
        {request.answer ? <AnswerReceipt request={request} /> : request.chatAnswer || request.conversationAnswer ? <ChatAnswerReceipt request={request} /> : request.closed ? <ClosedNote request={request} /> : null}
        {fullOnly
          ? <div className="qfull-cta">
            <p>{q.fullOnly}</p>
            <button type="button" className="btn btn--primary btn--sm" data-autofocus onClick={goFull}>
              <Maximize2 size={14} aria-hidden="true" />{q.readFull}<kbd className="kbd">F</kbd>
            </button>
          </div>
          : open && <AnswerForm request={request} asker={asker} variant="popup" autoFocus
            sendTo={author.who.to} destinationShown barHost={barHost}
            onAnswered={() => openQuickAnswer(next && next.id !== request.id ? next.id : null)} />}
      </div>
      {/* Send first, then the other two actions and "…"; the header's × closes. */}
      {/* Nothing to send from here (a native-only question): no second row of actions under the first. */}
      {answerRoutes(request).length > 0 && <footer className="dialog__foot qdialog__foot">
        <div className="qdialog__answer" ref={setBarHost} />
        <QuestionActions request={request} asker={asker} author={author} variant="popup" next={next} onFull={goFull} />
      </footer>}
    </div>
  );
}
