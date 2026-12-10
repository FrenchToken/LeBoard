import { Pin } from 'lucide-react';
import type { AgentSession } from '../../../shared/contracts';
import { useAgentPins } from '../../lib/agentPins';
import { isPinned } from '../../lib/chats';
import { isObserver } from '../../lib/uiTelemetry';
import { useChatActions } from '../ChatActions';
import { useTeamWords } from './TeamContext';

/**
 * One pin control for the Agents page. A main agent is pinned by its directory entry (it follows the entry when its
 * conversation advances); any other conversation by its own Board preference, the pin the old list used.
 */
export function PinToggle({ mainId, session, name, className = '' }: { mainId?: string | null; session?: AgentSession | null; name: string; className?: string }) {
  const { fr } = useTeamWords(), pins = useAgentPins(), actions = useChatActions();
  if (!mainId && !session) return null;
  const pinned = mainId ? pins.isPinned(mainId) : isPinned(session!);
  const label = `${fr ? 'Épingler' : 'Pin'} ${name}`, title = `${pinned ? (fr ? 'Désépingler' : 'Unpin') : (fr ? 'Épingler' : 'Pin')} ${name}`;
  return <button type="button" className={`icon-btn pin-toggle${pinned ? ' is-pinned' : ''}${className ? ` ${className}` : ''}`} aria-pressed={pinned} aria-label={label} title={title} disabled={isObserver()}
    onClick={event => { event.preventDefault(); event.stopPropagation(); if (mainId) void pins.toggle(mainId); else void actions.togglePin(session!); }}>
    <Pin size={15} fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />
  </button>;
}
