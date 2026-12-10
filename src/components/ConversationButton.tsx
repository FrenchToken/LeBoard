import { MessageSquareText } from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { InputRequest } from '../../shared/attention';
import { navigate, paths } from '../router';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { openQuickAnswer } from '../lib/attention';
import { useKnownPersonalAgents } from '../lib/personalAgents';
import { authorRole } from '../lib/questionCard';
import { isTaskOnly, parentConversationOf } from '../lib/roster';
import { providerName } from '../lib/sessions';
import { useUi } from '../state/ui';
import { nativeChatStore } from '../lib/nativeChat';
import { nativeReason } from '../lib/native';
import { failureText } from '../i18n';
import { openInAssistant } from './MainAgents';

/*
 * Two ways to answer a question (Owner, 26/10): fill the card, or open the
 * asking conversation and talk. The Coach and the Tutor open in the side
 * assistant. Any other agent opens in its own app, Claude or Codex, never in
 * a terminal (Owner, 26/10): the server's desktop open. A task-only subagent
 * opens through its parent. The server decides and says why when it cannot.
 */

export function ConversationButton({ request, asker, primary = false, iconOnly = false }: {
  request: InputRequest; asker: AgentSession | null; primary?: boolean; iconOnly?: boolean;
}) {
  const { t } = useI18n();
  const { notify } = useUi();
  const agents = useKnownPersonalAgents();
  const role = authorRole(request, agents);
  const { snapshot, index } = useWorkspace();
  const opener = asker && isTaskOnly(asker) ? parentConversationOf(asker, snapshot?.sessions ?? [], index.sessions) : asker;
  const label = role ? t.attention.converse.openRole(t.mainAgents.role[role])
    : opener ? t.companion.question.openIn(providerName(opener.provider, t)) : t.attention.converse.open;
  const enabled = Boolean(role || asker);
  function open() {
    if (role) { openQuickAnswer(null); openInAssistant(role); return; }
    if (!opener) { if (asker) { openQuickAnswer(null); navigate(paths.agents(asker.id)); } return; }
    const where = providerName(opener.provider, t);
    void nativeChatStore.open(opener.id, 'desktop', 'now').then(attempt => {
      if (attempt.phase === 'answered') { notify({ tone: 'success', title: m => m.nativeChat.done.shown(where) }); return; }
      const code = attempt.receipt?.code ?? null;
      const failure = attempt.failure;
      notify({
        tone: 'danger',
        title: m => attempt.phase === 'refused' ? m.nativeChat.openRefused(where) : attempt.phase === 'lost' ? m.nativeChat.openLost : m.nativeChat.openNotConfirmed(where),
        detail: m => (code ? m.nativeChat.codes[code] ?? nativeReason(code, m) : failure ? failureText(failure, m) : null) ?? '',
      });
    });
  }
  return (
    <button type="button" className={iconOnly ? 'icon-btn' : `btn ${primary ? 'btn--primary' : 'btn--secondary'} btn--sm`}
      disabled={!enabled} title={label} aria-label={iconOnly ? label : undefined} onClick={open}>
      <MessageSquareText size={14} aria-hidden="true" />{!iconOnly && label}
    </button>
  );
}
