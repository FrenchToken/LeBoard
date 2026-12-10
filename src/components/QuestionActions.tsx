import { ASSISTANT_PANEL } from '../lib/features';
import { useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, CornerDownRight, Ellipsis, Maximize2, MessageSquarePlus, MessagesSquare, Split } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import { navigate, paths } from '../router';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { companionStore } from '../state/companion';
import { agentName } from '../lib/agents';
import { answerRoutes, calendarActionOf, inboxReturn, openQuickAnswer, tabOf } from '../lib/attention';
import { isTaskOnly, parentConversationOf } from '../lib/roster';
import { providerName } from '../lib/sessions';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { ContinuationNote, useContinueEntries } from './Continue';
import { useNativeOpen } from './SessionNativeActions';
import type { QuestionAuthor } from './AnswerDestination';
import { ConversationButton } from './ConversationButton';

/*
 * Three actions beside a question, never inside its answer form (agora
 * 2026-10-25, ACCORD): answer it in the form; ask its author for
 * clarification, which answers nothing; ask a new question of your own.
 * Everything else about its conversation waits behind "…".
 *
 * A task-only subagent is not a conversation of its own: its parent opens,
 * named as its parent, and continuing copies the subagent's own messages.
 */

function useOpener(asker: AgentSession | null) {
  const { snapshot, index } = useWorkspace();
  const taskOnly = asker ? isTaskOnly(asker) : false;
  const parent = asker && taskOnly ? parentConversationOf(asker, snapshot?.sessions ?? [], index.sessions) : null;
  return { taskOnly, opener: asker && !taskOnly ? asker : parent };
}

/** The popup is modal: the full question page opens first, so the side assistant can be reached beside it. */
function leavePopup(request: InputRequest) {
  inboxReturn.focusId = request.id;
  openQuickAnswer(null);
  navigate(paths.inbox(request.id));
}

/** Focus a control of the side assistant once it is drawn; a text field gets its caret at the end. */
function focusSoon(selector: string, tries = 12) {
  requestAnimationFrame(() => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) { if (tries > 0) focusSoon(selector, tries - 1); return; }
    element.focus();
    if (element instanceof HTMLTextAreaElement) element.setSelectionRange(element.value.length, element.value.length);
  });
}

/** Asks the assistant about this question. From the popup, the full question page opens first: a modal would make the assistant unreachable. */
export function askAboutQuestion(request: InputRequest, fromPopup: boolean) {
  if (fromPopup) leavePopup(request);
  companionStore.askAbout({ kind: 'question', id: request.id });
}

/** A question of your own: the side assistant opens on its recipient choice. Nothing is attached and no card is created. */
export function askNewQuestion() {
  companionStore.setOpen(true);
  focusSoon('#cdock-recipient');
}

export function QuestionActions({ request, asker, author, variant, next = null, onFull }: {
  request: InputRequest;
  asker: AgentSession | null;
  author: QuestionAuthor;
  variant: 'page' | 'popup';
  /** Popup only: the next question you owe, and the full view of this one. */
  next?: InputRequest | null;
  onFull?: () => void;
}) {
  const { t } = useI18n();
  const C = t.questionCard;
  const popup = variant === 'popup';
  // Two ways to answer (Owner, 26/10): the form, or the asking conversation in its own app. A question of your own waits behind "…".
  void author;
  return (
    <div className={`qactions qactions--${variant}`} role="group" aria-label={C.actions}>
      <div className="qactions__row">
        <ConversationButton request={request} asker={asker} />
        <QuestionMore request={request} asker={asker} popup={popup} next={next} onFull={onFull} />
      </div>
      {asker && <ContinuationNote sessionId={asker.id} />}
    </div>
  );
}

interface MoreProps { request: InputRequest; popup: boolean; next: InputRequest | null; onFull?: () => void }

function QuestionMore({ asker, ...props }: MoreProps & { asker: AgentSession | null }) {
  return asker ? <AskerMore {...props} asker={asker} /> : <PlainMore {...props} />;
}

function PlainMore(props: MoreProps) {
  return <MoreButton entries={useCommonEntries(props)} />;
}

/** Opening, continuing and reading the conversation behind the question. */
function AskerMore({ asker, ...props }: MoreProps & { asker: AgentSession }) {
  const { t } = useI18n();
  const q = t.companion.question;
  const { request, popup } = props;
  const { taskOnly, opener } = useOpener(asker);
  // Hooks run for a session either way; the open entry is offered only for a conversation that can be opened.
  const native = useNativeOpen(opener ?? asker);
  const continueEntries = useContinueEntries(asker, request.id);
  const common = useCommonEntries(props);
  // When an answer can only be given in the native app, the form already offers that button; it is not repeated here.
  // A calendar action's form opens its settings pane instead, so the conversation stays here.
  const nativeInForm = tabOf(request) === 'owe' && answerRoutes(request).length === 0 && !calendarActionOf(request);
  const go = (session: AgentSession) => { if (popup) openQuickAnswer(null); navigate(paths.agents(session.id)); };
  const entries: MenuEntry[] = [];
  if (opener && !nativeInForm) {
    entries.push({
      kind: 'item', key: 'open', label: native.enabled ? (taskOnly ? q.openParentIn(providerName(opener.provider, t)) : q.openIn(providerName(opener.provider, t))) : native.label,
      detail: taskOnly ? q.parentNote : undefined, hint: native.hint, icon: native.icon, disabled: !native.enabled, onSelect: native.run,
    });
  }
  if (taskOnly && !opener) entries.push({ kind: 'item', key: 'no-parent', label: q.noParent, icon: <CornerDownRight size={14} />, disabled: true, onSelect: () => undefined });
  // The question travels with the request: the copy must carry it even when it only exists in a tool call.
  if (continueEntries.length) entries.push({ kind: 'submenu', key: 'continue', label: t.companion.continue.button, icon: <Split size={14} />, entries: continueEntries });
  entries.push({ kind: 'item', key: 'conversation', label: t.attention.native.openConversation, icon: <ArrowUpRight size={14} />, onSelect: () => go(asker) });
  if (taskOnly && opener) {
    entries.push({ kind: 'item', key: 'parent', label: t.attention.native.parentConversation(agentName(opener)), note: t.attention.native.parentTitle,
      icon: <CornerDownRight size={14} />, onSelect: () => go(opener) });
  }
  return <MoreButton entries={[...entries, ...common]} />;
}

/** Explaining it in the assistant, its full view and the next question: there with or without a known asker. */
function useCommonEntries({ request, popup, next, onFull }: MoreProps): MenuEntry[] {
  const { t } = useI18n();
  const q = t.companion.question;
  const quick = t.attention.quick;
  if (!ASSISTANT_PANEL) {
    const own: MenuEntry[] = [];
    if (popup && onFull) own.push({ kind: 'item', key: 'full', label: quick.fullView, icon: <Maximize2 size={14} />, shortcut: 'F', onSelect: onFull });
    if (popup && next) own.push({ kind: 'item', key: 'next', label: quick.next, note: quick.nextTitle, icon: <ArrowRight size={14} />, shortcut: 'N', onSelect: () => openQuickAnswer(next.id) });
    return own.length ? [{ kind: 'separator', key: 'sep-board' }, ...own] : [];
  }
  const entries: MenuEntry[] = [
    { kind: 'separator', key: 'sep-board' },
    { kind: 'item', key: 'explain', label: q.ask, note: q.askTitle, icon: <MessagesSquare size={14} />, onSelect: () => askAboutQuestion(request, popup) },
    { kind: 'item', key: 'new', label: t.questionCard.ask, note: t.questionCard.askTitle, icon: <MessageSquarePlus size={14} />,
      onSelect: () => { if (popup) leavePopup(request); askNewQuestion(); } },
  ];
  if (popup && onFull) entries.push({ kind: 'item', key: 'full', label: quick.fullView, icon: <Maximize2 size={14} />, shortcut: 'F', onSelect: onFull });
  if (popup && next) entries.push({ kind: 'item', key: 'next', label: quick.next, note: quick.nextTitle, icon: <ArrowRight size={14} />, shortcut: 'N', onSelect: () => openQuickAnswer(next.id) });
  return entries;
}

function MoreButton({ entries }: { entries: MenuEntry[] }) {
  const { t } = useI18n();
  const q = t.companion.question;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // A leading separator has nothing to separate.
  const shown = entries[0]?.kind === 'separator' ? entries.slice(1) : entries;
  return (
    <>
      <button ref={button} type="button" className="btn btn--ghost btn--sm qactions__more" aria-haspopup="menu" aria-expanded={anchor !== null} aria-label={q.more} title={q.more}
        onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}
        // Escape with the menu open closes the menu only, not the question popup around it.
        onKeyDown={event => { if (event.key === 'Escape' && anchor) { event.preventDefault(); event.stopPropagation(); setAnchor(null); } }}>
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      {anchor && <ActionMenu anchor={anchor} label={q.more} entries={shown} align="start"
        onClose={focus => { setAnchor(null); if (focus) button.current?.focus(); }} />}
    </>
  );
}

/** No separator first, last or twice in a row. */
function tidy(entries: MenuEntry[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'separator' && (!out.length || out[out.length - 1].kind === 'separator')) continue;
    out.push(entry);
  }
  while (out.length && out[out.length - 1].kind === 'separator') out.pop();
  return out;
}

/**
 * The same actions from an Inbox row, in one menu so the row stays light.
 * `lead`: the row's own first lines (its full view); `tail`: refuse and delete, last.
 */
export function QuestionRowMenu({ request, asker, lead = [], tail = [] }: {
  request: InputRequest; asker: AgentSession | null; lead?: MenuEntry[]; tail?: MenuEntry[];
}) {
  const { t } = useI18n();
  const q = t.companion.question;
  const ask: MenuEntry = { kind: 'item', key: 'ask', label: q.ask, note: q.askTitle, icon: <MessagesSquare size={14} />, onSelect: () => askAboutQuestion(request, false) };
  if (!asker) return <RowMenuButton entries={ASSISTANT_PANEL ? [...lead, { kind: 'separator', key: 'sep-lead' }, ask, { kind: 'separator', key: 'sep-tail' }, ...tail] : [...lead, { kind: 'separator', key: 'sep-tail' }, ...tail]} />;
  return <RowMenu request={request} asker={asker} ask={ask} lead={lead} tail={tail} />;
}

function RowMenu({ request, asker, ask, lead, tail }: { request: InputRequest; asker: AgentSession; ask: MenuEntry; lead: MenuEntry[]; tail: MenuEntry[] }) {
  const { t } = useI18n();
  const q = t.companion.question;
  const { taskOnly, opener } = useOpener(asker);
  // Hooks run for a session either way; the open entry is offered only for a conversation that can be opened.
  const native = useNativeOpen(opener ?? asker);
  const continueEntries = useContinueEntries(asker, request.id);
  const entries: MenuEntry[] = [...lead, { kind: 'separator', key: 'sep-lead' }, ask];
  if (opener) {
    entries.push({
      kind: 'item', key: 'open', label: native.enabled ? (taskOnly ? q.openParentIn(providerName(opener.provider, t)) : q.openIn(providerName(opener.provider, t))) : native.label,
      detail: taskOnly ? q.parentNote : undefined, hint: native.hint, icon: native.icon, disabled: !native.enabled, onSelect: native.run,
    });
  }
  entries.push({ kind: 'item', key: 'read', label: q.read, icon: <ArrowUpRight size={14} />, onSelect: () => navigate(paths.agents(asker.id)) });
  if (continueEntries.length) entries.push({ kind: 'submenu', key: 'continue', label: t.companion.continue.button, icon: <Split size={14} />, entries: continueEntries });
  return <RowMenuButton entries={[...entries, { kind: 'separator', key: 'sep-tail' }, ...tail]} />;
}

function RowMenuButton({ entries }: { entries: MenuEntry[] }) {
  const { t } = useI18n();
  const q = t.companion.question;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" className="icon-btn qrow__more" aria-haspopup="menu" aria-expanded={anchor !== null} aria-label={q.more} title={q.more}
        onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      {anchor && <ActionMenu anchor={anchor} label={q.more} entries={tidy(entries)} onClose={focus => { setAnchor(null); if (focus) button.current?.focus(); }} />}
    </>
  );
}
