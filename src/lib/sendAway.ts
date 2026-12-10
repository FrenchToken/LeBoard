import type { AnswerRouteKind, InputRequest } from '../../shared/attention';
import { navigate, paths } from '../router';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { attemptOf, attentionFailureText, AWAY_LIMIT_MS, openQuickAnswer, showFailedInPopup, submitAnswer, type AnswerFields } from './attention';

export interface AwayAnswer {
  request: InputRequest;
  fields: AnswerFields;
  route: AnswerRouteKind;
  /** Who it goes to, for the toast if it fails. Null: no name is known. */
  to: string | null;
}

/**
 * Sends answers from a card that leaves the screen at the click: a popup, a row, a group. The answers start and the
 * lists drop the cards before this returns, so the caller can move on in the same tick. If one fails, or has no reply
 * in time, a toast says so and its card is back in the lists, with its retry. Resolves with each saved answer, or null.
 */
export function useSendAway() {
  const { afterMutation } = useWorkspace();
  const { notify } = useUi();

  function tell(answers: AwayAnswer[]) {
    const open = answers.flatMap(answer => { const attempt = attemptOf(answer.request.id); return attempt ? [{ answer, attempt }] : []; });
    if (open.length > 1) {
      notify({ tone: 'danger', title: m => m.attention.groups.notConfirmedCount(open.length), action: { label: m => m.common.open, run: () => navigate(paths.inbox()) } });
      return;
    }
    if (open.length === 0) return;
    const { answer: { request, to }, attempt: { phase, failure } } = open[0];
    notify({
      tone: 'danger',
      title: m => {
        const name = to ?? m.attention.quick.someAgent;
        return phase === 'refused' ? m.attention.quick.notSaved(name) : m.attention.quick.notConfirmed(name);
      },
      detail: failure ? m => attentionFailureText(failure, m) : undefined,
      action: { label: m => m.common.open, run: () => openQuickAnswer(request.id) },
    });
    showFailedInPopup(request.id);
  }

  return async function sendAway(answers: AwayAnswer[]): Promise<(InputRequest | null)[]> {
    const sends = answers.map(({ request, fields, route }) => submitAnswer(request, fields, route, { away: true, undoMs: typeof location !== 'undefined' && location.pathname.startsWith('/inbox') ? 4000 : 0 }));
    const late = setTimeout(() => tell(answers), AWAY_LIMIT_MS);
    const done = await Promise.all(sends);
    clearTimeout(late);
    if (done.some(Boolean)) void afterMutation();
    tell(answers);
    return done;
  };
}
