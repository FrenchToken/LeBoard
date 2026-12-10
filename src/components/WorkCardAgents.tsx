import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, MessageSquare } from 'lucide-react';
import type { WorkAgent, WorkStatus } from '../../shared/work';
import type { MainAgentEntry } from '../../shared/main-agents';
import type { CharacterFamily } from '../../shared/agents-team';
import { useI18n } from '../i18n';
import { navigate, paths } from '../router';
import { privateName } from '../lib/privateName';
import { modelLabel, shownState } from '../lib/workCardAgents';
import type { AgentMark } from '../lib/workPage';
import { Floating, anchorOf, type Anchor } from './ChatControls';
import { AgentCharacter } from './agents/AgentCharacter';
import { StateMark, appearanceOf, teamState } from './WorkPro';

/*
 * #291, the owner's choice "Avatar stack + popover" (16 Nov 2026). A card shows the agents at work on its ticket as a small
 * stack, sub-agents first. A click opens a popover: each agent with its model, name, state, "via <parent>" for a sub-agent,
 * and Open chat. The popover floats above the board: it never moves the card or scrolls the window.
 */

const markOf = (status: WorkStatus): AgentMark =>
  status === 'working' ? 'working' : status === 'needs-owner' ? 'waiting' : status === 'idle' ? 'ready'
    : status === 'waiting-agent' ? 'paused' : status === 'blocked' ? 'blocked' : 'unknown';

export interface CardAgentNames {
  /** The agent's own name as the Board shows it (session name, else its declared name). */
  name: (agent: Pick<WorkAgent, 'sessionId' | 'name' | 'provider'>) => string;
  crew: MainAgentEntry[];
  family: CharacterFamily;
}

/** A main agent's list name ("Board manager") when the session is one, else its own name. */
function shortName(agent: { sessionId: string; name: string; provider: WorkAgent['provider'] }, names: CardAgentNames) {
  return names.crew.find((entry) => entry.sessionId === agent.sessionId)?.label ?? names.name(agent);
}

/** The agent's character, as on the Agents page. A sub-agent wears its parent's coat, drawn as a helper. */
function Avatar({ agent, lead, names, size = 18 }: { agent: WorkAgent; lead: WorkAgent; names: CardAgentNames; size?: number }) {
  return <AgentCharacter appearance={appearanceOf(agent, lead, names.crew)} family={names.family} state={teamState(markOf(shownState(agent).status))}
    size={agent.parent ? size - 4 : size} helper={!!agent.parent} />;
}

export function CardAgentStack({ agents, ticketTitle, names, mark }: {
  agents: WorkAgent[]; ticketTitle: string; names: CardAgentNames;
  /** The ticket's own mark: "Waiting for you" when a card of the ticket waits for him, whatever the agents do. */
  mark: AgentMark;
}) {
  const { t } = useI18n(), p = t.workPage.pro;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // A press on the button while the popover is open closes it (a pointer outside the popover): its click must not reopen it.
  const pressedOpen = useRef(false);
  function close(returnFocus: boolean) {
    setAnchor(null);
    if (returnFocus) button.current?.focus({ preventScroll: true });
  }
  // #313: what each agent declared counts, not a later turn that retired its blocker.
  const states = agents.map(shownState);
  const working = states.filter((state) => state.status === 'working').length;
  const waiting = states.filter((state) => state.status === 'needs-owner').length || (mark === 'waiting' ? 1 : 0);
  const blocked = states.filter((state) => state.status === 'blocked').length;
  const one = agents.length === 1 ? agents[0] : null;
  // An open card for him says "Waiting for you" whatever the agent does; the declared reason shows when it says the same.
  const oneMark: AgentMark = mark === 'waiting' ? 'waiting' : markOf(states[0]?.status ?? 'unknown');
  const oneReason = states[0]?.declared && markOf(states[0].status) === oneMark ? states[0].reason : null;
  const whyLine = oneReason ? p.stateWhy(p.states[oneMark], oneReason) : null;
  const shown = agents.slice(0, 3);
  // The coat of a sub-agent comes from its root: the first main agent of the ticket, else the first agent.
  const lead = agents.find((agent) => !agent.parent) ?? agents[0];
  return (
    <div className="wp-stack-row">
      <button ref={button} type="button" className={`wp-stack wp-agent${whyLine ? ' has-why' : ''}${anchor ? ' is-open' : ''}`} aria-haspopup="dialog" aria-expanded={!!anchor}
        aria-label={[p.agentsOf(agents.length, ticketTitle), whyLine].filter(Boolean).join('. ')} data-agent-stack
        onPointerDown={() => { pressedOpen.current = !!anchor; }}
        onClick={(event) => {
          event.preventDefault(); event.stopPropagation();
          const wasOpen = pressedOpen.current || !!anchor;
          pressedOpen.current = false;
          if (wasOpen) close(false); else setAnchor(anchorOf(event.currentTarget));
        }}>
        <span className="wp-chars wp-avs">{shown.map((agent) => <Avatar key={agent.sessionId} agent={agent} lead={lead} names={names} />)}
          {agents.length > shown.length && <span className="wp-av wp-av--more" aria-hidden="true">+{agents.length - shown.length}</span>}</span>
        {one
          ? <span className="wp-stack__t"><span className="wp-agent__name wp-stack__name">{privateName(names.name(one), 'agent')}</span>
            <StateMark mark={oneMark} /></span>
          // All at work: "3 working" says the count once; otherwise "3 agents · 1 working".
          : <span className="wp-stack__t">{working === agents.length
            ? <span className="wp-st wp-st--working">{p.working(working)}</span>
            : <><span>{p.agentsCount(agents.length)}</span>
              {working > 0 && <><span className="wp-sep" aria-hidden="true">·</span><span className="wp-st wp-st--working">{p.working(working)}</span></>}</>}
            {waiting > 0 && <><span className="wp-sep" aria-hidden="true">·</span><span className="wp-st wp-st--waiting">{p.waiting(waiting)}</span></>}
            {blocked > 0 && <><span className="wp-sep" aria-hidden="true">·</span><span className="wp-st wp-st--blocked">{p.blocked(blocked)}</span></>}</span>}
        <ChevronDown size={13} className="wp-stack__caret" aria-hidden="true" />
        {/* #313: why it waits, on a quiet line under the name; the popover and the title say it whole. */}
        {whyLine && <span className="wp-stack__why" title={whyLine}>{oneReason}</span>}
      </button>
      {/* A card is its own stacking context (view transitions): the popover goes to the page root, above every column. */}
      {anchor && createPortal(<AgentsPopover anchor={anchor} agents={agents} lead={lead} names={names} onClose={close} />,
        button.current?.closest('.wp-page') ?? document.body)}
    </div>
  );
}

function AgentsPopover({ anchor, agents, lead, names, onClose }: {
  anchor: Anchor; agents: WorkAgent[]; lead: WorkAgent; names: CardAgentNames; onClose: (returnFocus: boolean) => void;
}) {
  const { t } = useI18n(), p = t.workPage.pro;
  const panel = useRef<HTMLDivElement>(null);
  // The keyboard lands on the first Open chat; nothing scrolls.
  useEffect(() => { panel.current?.querySelector<HTMLElement>('[data-open-chat]')?.focus({ preventScroll: true }); }, []);
  return (
    <Floating anchor={anchor} onClose={onClose} panelRef={panel} className="wp-pop wp-agpop" role="dialog" label={p.agentsHere} align="start">
      <h4 className="wp-pop__h">{p.agentsHere}</h4>
      <ul className="wp-agpop__list">
        {agents.map((agent) => {
          const model = modelLabel(agent.model);
          const parent = agent.parent ? shortName(agent.parent, names) : null;
          const role = agent.parent ? null : agent.role === 'coordinator' || agents.some((other) => other.parent?.sessionId === agent.sessionId) ? p.coordinates : null;
          const state = shownState(agent), mark = markOf(state.status);
          const own = names.name(agent), short = shortName(agent, names);
          // One quiet line: model, then "via <parent>" for a sub-agent, else its list name (when it differs) and its role, then its state.
          const meta = [parent ? p.via(privateName(parent, 'agent')) : short !== own ? privateName(short, 'agent') : null, role].filter(Boolean).join(' · ');
          return (
            <li key={agent.sessionId} className="wp-agpop__row" data-agent={agent.sessionId}>
              <span className="wp-agpop__av"><Avatar agent={agent} lead={lead} names={names} size={30} /></span>
              <div className="wp-agpop__text">
                <div className="wp-agpop__name" title={privateName(own, 'agent')}>{privateName(own, 'agent')}</div>
                <div className="wp-agpop__meta">
                  {model && <span className="wp-model">{model}</span>}
                  {meta && <span>{meta}</span>}
                  <StateMark mark={mark} reason={state.declared ? state.reason : null} />
                </div>
              </div>
              <a className="wp-agpop__open" href={paths.agents(agent.sessionId)} data-open-chat
                onClick={(event) => { if (event.metaKey || event.ctrlKey || event.button !== 0) return; event.preventDefault(); onClose(false); navigate(paths.agents(agent.sessionId)); }}>
                <MessageSquare size={14} aria-hidden="true" />{p.openChat}
              </a>
            </li>
          );
        })}
      </ul>
    </Floating>
  );
}
