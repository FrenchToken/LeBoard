import { useRef, useState } from 'react';
import { CircleCheck, CircleDashed, CornerDownRight, RotateCw, TriangleAlert } from 'lucide-react';
import { api } from '../api';
import { CopyButton } from './Copy';
import type { InputRequest } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import type { PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import type { Who } from '../i18n/questionCard.en';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { agentName } from '../lib/agents';
import { answerRoutes, putRequest } from '../lib/attention';
import { usePersonalAgents } from '../lib/personalAgents';
import { authorRole, chatDeliveryOf, deliveryOf, destinationOf, formatAskerBadge, NOT_DELIVERED, roleTakesWakeup, type AskerProvider, type Delivery } from '../lib/questionCard';

/** Who asked a card: the Coach or the Tutor by identity, else the agent by name. Read once per open card. */
export interface QuestionAuthor {
  role: PersonalRole | null;
  agent: PersonalAgentSnapshot | null;
  /** The author, in each place a sentence needs it. */
  who: Who;
  name: string;
  /** Clean display badge label (never a raw provider:uuid string). */
  badge: string;
  provider: AskerProvider;
}

export function useQuestionAuthor(request: InputRequest, asker: AgentSession | null): QuestionAuthor {
  const { t } = useI18n();
  const { agents } = usePersonalAgents();
  const role = authorRole(request, agents);
  const agent = role ? agents?.find(item => item.role === role) ?? null : null;
  const displayRole = role ?? request.asker.role ?? null;
  const roleLabel = displayRole ? t.mainAgents.role[displayRole] : null;
  const badgeInfo = formatAskerBadge(request, asker, asker ? agentName(asker) : null, roleLabel);
  const name = role ? t.mainAgents.role[role] : badgeInfo.label;
  return {
    role,
    agent,
    name,
    badge: badgeInfo.label,
    provider: badgeInfo.provider,
    who: role ? t.questionCard.role[role] : t.questionCard.agent(name),
  };
}

/** A saved answer the asking chat never received: the card says so plainly instead of « Sent » (#425). */
export function answerDelivery(request: InputRequest, author: QuestionAuthor): Delivery | null {
  return request.answer ? deliveryOf(destinationOf(request, author.role, roleTakesWakeup(author.agent))) : null;
}

/** One line under the question: where the answer goes, then how far it got. No box, no promise beyond the receipts. */
export function AnswerDestination({ request, author }: { request: InputRequest; author: QuestionAuthor }) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  const L = t.questionCard.line;
  const key = destinationOf(request, author.role, roleTakesWakeup(author.agent));
  if (!key) return null;
  const answer = request.answer;
  // Before sending: the route's target. After: the exact chat the message went to, else the session the answer was delivered to (a parent relays for its subagent).
  const targetId = answer ? chatDeliveryOf(answer)?.target ?? answer.deliveredTo : answerRoutes(request)[0]?.target ?? null;
  const target = targetId ? index.sessions.get(targetId) ?? null : null;
  const relayed = key === 'viaParent' || answer?.route === 'via-parent';
  const who = author.role && !relayed ? author.who : t.questionCard.agent(target ? agentName(target) : targetId ?? author.name);
  const text = key === 'viaParent' ? L.viaParent(who.to, author.name)
    : key === 'wakes' || key === 'waits' || key === 'checks' || key === 'sendsToChat' || key === 'bridge' ? L[key](who.to)
    : key === 'read' ? L.read(who.by)
    : L[key](who);
  const after = answer !== null;
  const icon = key === 'read' ? <CircleCheck size={15} aria-hidden="true" />
    : key === 'uncertain' || key === 'chatUncertain' || NOT_DELIVERED.has(key) ? <TriangleAlert size={15} aria-hidden="true" />
    : after ? <CircleDashed size={15} aria-hidden="true" />
    : <CornerDownRight size={15} aria-hidden="true" />;
  const line = <p className={`qdest qdest--${key}`} role={after ? 'status' : undefined}>{icon}<span>{text}</span></p>;
  // Not delivered: his answer stays one click from the agent, by a retry or by his own paste.
  if (answer && NOT_DELIVERED.has(key)) {
    // Retry only where the server can act on it (Desktop holds the chat); Copy always.
    return <div className="qdest-stuck" data-answer-not-delivered>{line}
      {key === 'chatWaitExpired' && <p className="qdest-stuck__note">{t.questionCard.mayStillGo}</p>}
      <NotDeliveredActions request={request} retry={key === 'chatOpenInDesktop'} /></div>;
  }
  return line;
}

/** Retry sends the same saved answer again (the server looks in the chat first); Copy gives his exact words. */
function NotDeliveredActions({ request, retry }: { request: InputRequest; retry: boolean }) {
  const { t } = useI18n();
  const C = t.questionCard;
  const answer = request.answer!;
  const [phase, setPhase] = useState<'idle' | 'sending' | 'failed'>('idle');
  const button = useRef<HTMLButtonElement>(null);
  const onRetry = async () => {
    if (phase === 'sending') return;
    setPhase('sending');
    try { putRequest(await api.retryAnswerDelivery(request.id, answer.requestId)); setPhase('idle'); }
    // The request failed: the alarm stays, the line says so, and focus stays on Retry for another try (#425).
    catch { setPhase('failed'); button.current?.focus({ preventScroll: true }); }
  };
  return <div className="qdest-stuck__actions">
    {/* aria-disabled, not disabled: a disabled button drops the keyboard focus while the request runs. */}
    {retry && <button ref={button} type="button" className="btn btn--ghost btn--sm" onClick={() => void onRetry()} aria-disabled={phase === 'sending' || undefined} data-answer-retry>
      <RotateCw size={14} aria-hidden="true" /><span>{phase === 'sending' ? C.retrying : C.retry}</span>
    </button>}
    <CopyButton value={answer.rendered} label={C.copyAnswerLabel} text={C.copyAnswer} />
    {phase === 'failed' && <span className="qdest-stuck__error" role="alert">{C.retryFailed}</span>}
  </div>;
}
