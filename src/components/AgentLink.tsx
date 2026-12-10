import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import { navigate, paths } from '../router';

/**
 * #374: an agent's name as a link to its conversation on this Board (the work item's Agents row, « Agents on this
 * item » and the ticket thread share it). `target` comes from `agentChatTarget`: a sub-agent opens its own transcript
 * view; a finished agent opens the same way. Observer mode keeps the flag. With no target, the name stays text.
 */
export function AgentLink({ target, name, className, children }: { target: string | null; name: string; className: string; children: ReactNode }) {
  const w = useI18n().t.workItem;
  if (!target) return <span className={className}>{children}</span>;
  const href = paths.agents(target, isObserver() ? '?observer=1' : undefined);
  return (
    <a className={`${className} doc-agent-link`} href={href} aria-label={w.openChat(name)} data-agent-link={target}
      onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault(); navigate(href);
      }}>{children}</a>
  );
}
