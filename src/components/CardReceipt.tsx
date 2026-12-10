import type { InputRequest } from '../../shared/attention';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { agentName } from '../lib/agents';
import { askerOf } from '../lib/attention';
import { receiptOf } from '../lib/questionDeck';
import { useQuestionAuthor } from './AnswerDestination';

/**
 * The top of an answered card (#153): who received the answer and when, then what the agent did with it.
 * Reading is not acting, so "Read, not acted on yet" stays until the agent settles the answer.
 */
export function CardReceipt({ request }: { request: InputRequest }) {
  const { t, f } = useI18n();
  const { index } = useWorkspace();
  const author = useQuestionAuthor(request, askerOf(request, index.sessions));
  const receipt = receiptOf(request.answer);
  if (!receipt || !request.answer) return null;
  const r = t.attention.cardReceipt;
  const target = index.sessions.get(request.answer.deliveredTo);
  const who = author.role ? author.name : target ? agentName(target) : author.name;
  const outcome = receipt.state === 'applied' ? r.applied(receipt.note) : receipt.state === 'not-needed' ? r.notNeeded(receipt.note)
    : receipt.state === 'needs-clarification' ? r.clarify(receipt.note) : receipt.state === 'read' ? r.read : null;
  return <section className={`qreceipt-line qreceipt-line--${receipt.state}`} aria-label={r.label} data-receipt={receipt.state}>
    {receipt.receivedAt
      ? <p className="qreceipt-line__head"><time dateTime={receipt.receivedAt} title={f.fullDateTime(receipt.receivedAt)}>{r.receivedBy(who, f.clockTime(receipt.receivedAt))}</time></p>
      : <><p className="qreceipt-line__head">{r.notRead}</p><p className="qreceipt-line__note">{r.notReadNote(f.clockTime(request.answer.savedAt))}</p></>}
    {outcome && <p className="qreceipt-line__outcome">{outcome}</p>}
  </section>;
}
