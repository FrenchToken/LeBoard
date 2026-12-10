import type { InputRequest } from '../../shared/attention';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { askerOf, tabOf, useAttention, answerRoutes } from '../lib/attention';
import { PrivateGuard } from '../lib/privacy';
import { linkedReaders } from '../lib/pageQuestions';
import { Link, paths } from '../router';
import { AnswerForm } from './AnswerForm';
import { AnswerReceipt, QuestionContent } from './Question';
import { AnswerDestination, useQuestionAuthor } from './AnswerDestination';

/** Reuse the native answer form and its exact revision and delivery receipt. */
export function TicketQuestions({ ticketId }: { ticketId: string }) {
  const { requests } = useAttention();
  const rows = requests.filter(
    (request) => request.ticketId === ticketId && (tabOf(request) === 'owe' || request.answer),
  );
  if (!rows.length) return null;
  return (
    <section className="work-ticket-questions">
      {rows.map((request) => (
        <PrivateGuard key={request.id} fields={[request]}>
          <TicketQuestion request={request} />
        </PrivateGuard>
      ))}
    </section>
  );
}
function TicketQuestion({ request }: { request: InputRequest }) {
  const { index } = useWorkspace(),
    { t } = useI18n();
  const asker = askerOf(request, index.sessions),
    author = useQuestionAuthor(request, asker);
  const full = linkedReaders(request).length > 0;
  return (
    <article data-ticket-question={request.id}>
      <QuestionContent
        request={request}
        asker={asker}
        bare
        headingLevel={3}
        showOptions={!answerRoutes(request).length}
      />
      {request.answer ? (
        <AnswerReceipt request={request} />
      ) : full ? (
        <Link className="btn btn--secondary" to={paths.inbox(request.id)}>
          {t.attention.quick.readFull}
        </Link>
      ) : (
        <>
          <AnswerDestination request={request} author={author} />
          <AnswerForm request={request} asker={asker} variant="inline" sendTo={author.who.to} destinationShown />
        </>
      )}
    </article>
  );
}
