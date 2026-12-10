import { ExternalLink, MessageSquareText } from 'lucide-react';
import type { CalendarEvent } from '../../shared/calendar';
import type { PersonalRole } from '../../shared/personal-agents';
import { Link } from '../router';
import { useI18n } from '../i18n';
import { askBlock, askRole, itemLink } from '../lib/calendarItem';
import { causeText } from '../lib/workflowGraph';
import { usePersonalAgents } from '../lib/personalAgents';
import { openInAssistant } from './MainAgents';

 
export function ItemContext({ event, body = true }: { event: CalendarEvent; /** #446: false when the panel shows the notes and « Ouvrir » itself. */ body?: boolean }) {
  const { t, f } = useI18n();
  const C = t.calendar;
  const link = itemLink(event.routine?.outputUrl ?? event.link);
  return <>
    {event.routine && <dl className="cal-routine-facts">
      <dt>{t.todayPage.outcome}</dt><dd>{t.todayPage.routineOutcome[event.routine.outcome]}</dd>
      {event.routine.scheduledAt && <><dt>{t.todayPage.scheduledAt}</dt><dd><time dateTime={event.routine.scheduledAt}>{f.fullDateTime(event.routine.scheduledAt)}</time></dd></>}
      {event.routine.startedAt && <><dt>{t.todayPage.startedAt}</dt><dd>{f.fullDateTime(event.routine.startedAt)}</dd></>}
      {event.routine.finishedAt && <><dt>{t.todayPage.finishedAt}</dt><dd>{f.fullDateTime(event.routine.finishedAt)}</dd></>}
      {event.routine.cause && <><dt>{t.todayPage.cause}</dt><dd>{causeText(event.routine.cause) ?? event.routine.cause}</dd></>}
    </dl>}
    {body && event.detail && <p className="cal-panel__detail">{event.detail}</p>}
    {body && link && (link.internal
      ? <Link to={link.href} className="cal-panel__link"><ExternalLink size={14} aria-hidden="true" />{event.routine ? t.todayPage.output : link.label}</Link>
      : <a className="cal-panel__link" href={link.href} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />{event.routine ? t.todayPage.output : link.label}</a>)}
    <p className="cal-panel__provenance">{event.provenance.label}</p>
    {event.createdBy && <p className="cal-panel__line">{C.createdByLine(C.createdBy[event.createdBy])}</p>}
  </>;
}

/** Opens the role's chat with `text` ready in its composer. Nothing is sent; a draft you already typed stays. */
export function askAbout(role: PersonalRole, text: string) {
  openInAssistant(role, text);
  focusComposerSoon(role);
}
function focusComposerSoon(role: PersonalRole, tries = 60) {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    const field = document.querySelector(`textarea[data-role-compose="${role}"]`);
    if (!(field instanceof HTMLTextAreaElement)) { if (tries > 0) focusComposerSoon(role, tries - 1); return; }
    field.focus(); field.setSelectionRange(field.value.length, field.value.length);
  });
}

/** Ask the agent that created the item, about this item. Disabled, with the reason, when its chat cannot take a message. */
export function AskCreator({ event, when }: { event: CalendarEvent; when: string }) {
  const { t } = useI18n();
  const C = t.calendar;
  const { agents, failed } = usePersonalAgents();
  const role = askRole(event);
  if (!role) return null;
  const block = askBlock(agents, failed, role);
  return (
    <div className="cal-panel__ask">
      <button type="button" className="btn btn--secondary btn--sm" disabled={block !== null} aria-describedby={block ? 'cal-ask-reason' : undefined}
        onClick={() => askAbout(role, C.askDraft(event.title, when))}>
        <MessageSquareText size={14} aria-hidden="true" />{C.askRole(t.mainAgents.role[role])}</button>
      {block && <p id="cal-ask-reason" className="cal-panel__quiet">{C.askBlocked[block]}</p>}
    </div>
  );
}
