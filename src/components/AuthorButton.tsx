import { MessageSquareText } from 'lucide-react';
import { useI18n, failureText } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { useMainAgentFor } from '../lib/personalAgents';
import { isTaskOnly, parentConversationOf } from '../lib/roster';
import { providerName } from '../lib/sessions';
import { nativeChatStore } from '../lib/nativeChat';
import { nativeReason } from '../lib/native';
import { openInAssistant } from './MainAgents';

/*
 * Ask the agent that wrote a document or a page (Owner, 29/10): its own
 * conversation opens in its app, Claude or Codex, never a terminal. The Coach
 * and the Tutor open on their page. A task-only subagent opens through its
 * parent. `sessionId` is the board id, `provider:nativeId`.
 */
export function AuthorButton({ sessionId, provider, iconOnly = false, text }: {
  sessionId: string | null; provider: 'claude' | 'codex' | null; iconOnly?: boolean;
  /** The button's words, in place of the app it opens. */
  text?: string;
}) {
  const { t } = useI18n();
  const { notify } = useUi();
  const { snapshot, index } = useWorkspace();
  const role = useMainAgentFor(sessionId)?.role ?? null;
  if (!sessionId) return null;
  const known = index.sessions.get(sessionId) ?? null;
  const openerId = known && isTaskOnly(known) ? parentConversationOf(known, snapshot?.sessions ?? [], index.sessions)?.id ?? sessionId : sessionId;
  const where = providerName(known?.provider ?? provider ?? 'claude', t);
  const label = role ? t.attention.converse.openRole(t.mainAgents.role[role]) : t.authorButton.ask(where);
  function open(event: React.MouseEvent) {
    event.preventDefault(); event.stopPropagation();
    if (role) { openInAssistant(role); return; }
    void nativeChatStore.open(openerId, 'desktop', 'now').then(attempt => {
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
    <button type="button" className={iconOnly ? 'icon-btn' : 'btn btn--ghost btn--sm'} title={label} aria-label={iconOnly ? label : undefined} onClick={open}>
      <MessageSquareText size={14} aria-hidden="true" />{!iconOnly && (text ?? label)}
    </button>
  );
}
