import { InboxCardContext } from './InboxCardContext';
import { useContext, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, LoaderCircle } from 'lucide-react';
import type { InputRequest, PartInput, QuestionPart } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import { cardOrder } from '../../shared/card-order';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { answerRoutes, checkAndReplay, isRepeatClick, submitAnswer, useAnswerAttempt } from '../lib/attention';
import { usePartsDraft } from '../lib/partsDraft';
import { AttemptLine, CloseControl } from './AnswerForm';
import { InlineFormattedText } from './InlineFormattedText';
import { Markdown } from './Markdown';
import { isTypingTarget } from '../lib/hooks';
import { RecommendationReveal } from './Recommendation';
import { LivePartsContext } from './LivePartsContext';
import { deckSendPlan, partComplete } from '../lib/questionDeck';
import { isObserver } from '../lib/uiTelemetry';
import { ANSWER_LIMITS, bytesOver, charsOver, renderPartAnswers } from '../../shared/answer-limits';

export type PartHosts = Record<string, HTMLElement>;
export { partComplete };

/** A card has one form and one Send, even when its controls are placed in page steps. */
export function PartsForm({ request, onAnswered, sendTo, barHost, partHosts = {}, variant, hideRecommendations = false, deck = false }: {
  request: InputRequest; asker: AgentSession | null; variant: 'inline' | 'popup' | 'full';
  onAnswered?: (r: InputRequest) => void; sendTo?: string; destinationShown?: boolean;
  barHost?: HTMLElement | null; partHosts?: PartHosts;
  hideRecommendations?: boolean;
  /** The deck (#209): Send goes with the drafts and skips every other part, and says so. */
  deck?: boolean;
}) {
  const inbox = useContext(InboxCardContext);
  onAnswered ??= inbox?.onAnswered;
  const { t } = useI18n();
  const a = t.attention.form, p = t.attention.parts;
  const { afterMutation } = useWorkspace();
  const formId = useId();
  const state = usePartsDraft(request);
  const attempt = useAnswerAttempt(request.id);
  const parts = request.document!.parts!;
  const route = answerRoutes(request)[0];
  const draft = state.draft?.parts ?? {};
  const answered = parts.filter(part => partComplete(draft[part.id])).length;
  const plan = deckSendPlan(parts, draft);
  const tooLong = parts.some(part => charsOver(draft[part.id]?.text, ANSWER_LIMITS.card) > 0);
  // #491: the server refuses a whole answer over its byte cap; the form counts the same rendered bytes before Send.
  const bytes = bytesOver(renderPartAnswers(parts.flatMap(part => {
    const input = draft[part.id]; if (!input) return [];
    const option = part.options?.find(o => o.id === input.choice);
    return [{ id: part.id, ask: part.ask, choice: option?.id ?? null, label: option?.label ?? null, text: input.text?.trim() ?? '', skipped: input.skip === true }];
  })));
  const busy = attempt?.phase === 'undo' || attempt?.phase === 'sending' || attempt?.phase === 'checking';
  // Observer mode (?observer=1) is read-only: no option, note, Skip, Send or Dismiss sends a request.
  const observer = isObserver();
  const locked = busy || attempt?.phase === 'uncertain' || observer;
  const canSend = !locked && !state.loading && !state.failed && !state.saving && !!state.draft &&
    state.draft.revision === request.revision && state.draft.contentHash === request.contentHash && (deck ? plan.ready : answered === parts.length) && !tooLong && !bytes;
  async function send() {
    if (observer || (attempt?.phase !== 'uncertain' && !canSend)) return;
    const done = attempt?.phase === 'uncertain' ? await checkAndReplay(request.id) : await submitAnswer(request, {
      parts: deck ? plan.parts : parts.map(part => ({ id: part.id, ...draft[part.id] })),
    }, route.kind, inbox ? { away: true, undoMs: 4000 } : {});
    if (done) { void afterMutation(); onAnswered?.(done); }
  }
  if (!route) return null;
  const status = <div className="qparts__status" role="status">
    {!deck && <span>{p.progress(answered, parts.length)}</span>}
    {/* In the Inbox footer the saved state is one steady label: "Saving…" between keystrokes made the bar flicker (15 Nov). */}
    <span className="muted">{state.loading ? p.loading : state.saving && !inbox ? p.saving : state.failed ? '' : p.saved}</span>
  </div>;
  const bar = <>
    <AttemptLine request={request} onRetry={() => void send()} />
    {!inbox && status}
    <div className="qform__bar">
      {observer && <span className="qform__readonly muted" role="note">{t.workPage.readOnly}</span>}
      <CloseControl request={request} disabled={busy || observer} />
      {inbox && status}
      <span className="qform__keys" aria-hidden="true"><kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd></span>
      <button type="submit" form={formId} className="btn btn--primary btn--sm qform__send"
        disabled={observer || (attempt?.phase === 'uncertain' ? false : !canSend)} title={deck && sendTo ? t.questionCard.send(sendTo) : undefined} onClick={event => { if (isRepeatClick(event)) event.preventDefault(); }}>
        {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <ArrowUp size={14} aria-hidden="true" />}
        {attempt?.phase === 'uncertain' ? a.checkRetry : deck ? p.sendDeck(plan.drafts, plan.skips) : sendTo ? t.questionCard.send(sendTo) : a.send}
      </button>
    </div>
  </>;
  return <form id={formId} className={`qform qform--${variant} qparts`} aria-label={a.label}
    onSubmit={event => { event.preventDefault(); void send(); }} onKeyDown={event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); return; }
      if (event.metaKey || event.ctrlKey || event.altKey || locked || isTypingTarget(event.target) || !inbox?.activePart) return;
      const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
      if (!digit) return;
      const activePart = parts.find(pt => pt.id === inbox.activePart);
      if (!activePart?.options?.length) return;
      const ordered = cardOrder(`${request.id}:${activePart.id}`, activePart.options);
      const picked = ordered[digit - 1];
      if (picked) {
        event.preventDefault();
        state.update({ id: activePart.id, ...draft[activePart.id], choice: picked.id, skip: false });
      }
    }}>
    {!!state.draft?.cleared.length && <p className="qform__notice" role="status">{p.revised}</p>}
    {(inbox ? parts.filter(part => part.id === inbox.activePart) : parts).map((part, i) => {
      const node = <PartFields key={inbox ? 'active' : part.id} part={part} number={parts.indexOf(part) + 1} cardId={request.id} formId={formId}
        value={draft[part.id] ?? {}} locked={locked || state.loading || !state.draft} practice={hideRecommendations || request.document?.purpose === 'practice'}
        onChange={value => state.update({ id: part.id, ...value })} />;
      if (inbox) return <div key="active">{node}</div>;
      return partHosts[part.id] ? createPortal(node, partHosts[part.id], part.id) : node;
    })}
    {tooLong && <p className="form-error over-limit" role="alert" data-over-limit={Math.max(...parts.map(part => charsOver(draft[part.id]?.text, ANSWER_LIMITS.card)))}>{t.common.overLimit(Math.max(...parts.map(part => charsOver(draft[part.id]?.text, ANSWER_LIMITS.card))), ANSWER_LIMITS.card)}</p>}
    {bytes > 0 && !tooLong && <p className="form-error over-limit" role="alert" data-over-bytes={bytes}>{t.common.bytesOver(bytes)}</p>}
    {state.failed && <p className="form-error" role="alert">{p.failed} <button type="button" className="btn btn--ghost btn--sm" onClick={state.retry}>{p.retry}</button></p>}
    {barHost === undefined ? bar : barHost ? createPortal(bar, barHost) : null}
  </form>;
}

function PartFields({ part, number, cardId, formId, value, onChange, locked, practice }: {
  part: QuestionPart; number: number; cardId: string; formId: string; value: Omit<PartInput, 'id'>;
  onChange: (p: Omit<PartInput, 'id'>) => void; locked: boolean; practice: boolean;
}) {
  const { t } = useI18n();
  const inbox = useContext(InboxCardContext);
  const [revealed, setRevealed] = useState<Record<string,boolean>>({});
  const reveal = !!revealed[part.id];
  const setReveal = (value: boolean) => setRevealed(old => ({...old,[part.id]:value}));
  const live = useContext(LivePartsContext);
  const id = useId();
  const options = cardOrder(`${cardId}:${part.id}`, part.options ?? []);
  return <fieldset className="qpart" data-part={part.id} disabled={locked}
    onFocusCapture={event => {
      // Pointer choices scroll after the click, so moving a part cannot steal its mouse-up.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null) && (event.target as HTMLElement).matches(':focus-visible')) live?.focus(part);
    }}>
    <legend className="qpart__heading"><span>{number}.</span> {part.title ?? part.ask}</legend>
    {part.title && <div className="qpart__ask"><Markdown text={part.ask} /></div>}
    {options.length > 0 && <div className="qopts" role="group" aria-label={part.ask}>
      {options.map((option, idx) => <button key={option.id} type="button" className={`qopts__item${value.choice === option.id ? ' is-checked' : ''}`}
        aria-pressed={value.choice === option.id} aria-disabled={locked || undefined}
        onMouseEnter={() => inbox?.onHoverChoice?.(option.id)}
        onMouseLeave={() => inbox?.onHoverChoice?.(null)}
        onFocus={() => inbox?.onHoverChoice?.(option.id)}
        onBlur={() => inbox?.onHoverChoice?.(null)}
        onClick={() => {
          if (option.preview) live?.preview(part, option);
          else live?.focus(part);
          onChange({ ...value, choice: !inbox && value.choice === option.id ? undefined : option.id, skip: false });
        }}>
        <span className="qopts__main"><span className="qopts__label"><InlineFormattedText text={option.label} /></span>
          {(option.effect || option.consequence) && <span className="qopts__line"><InlineFormattedText text={(option.effect || option.consequence)!} /></span>}
          {option.cost && <span className="qopts__line">{t.attention.card.cost(option.cost)}</span>}
        </span>
        {idx < 9 && <kbd className="kbd" aria-hidden="true">{idx + 1}</kbd>}
      </button>)}
    </div>}
    {live && part.options?.some(option => option.preview) && <button type="button" className="qpart__show"
      onClick={() => live.preview(part, part.options?.find(option => option.id === value.choice), true)}>{t.attention.parts.showOnPage}</button>}
    {!practice && <RecommendationReveal options={options} open={reveal} onToggle={() => setReveal(!reveal)} />}
    {inbox?.activePart === part.id && inbox.figure}
    <div className="field inbox-note">
      <label className={inbox ? 'sr-only' : 'field__label'} htmlFor={id}>{options.length ? t.attention.form.note : t.attention.form.answer}</label>
      <textarea id={id} form={formId} className="textarea qform__text" rows={inbox ? 1 : 2} value={value.text ?? ''}
        placeholder={inbox ? (options.length ? `${t.attention.form.note} ${t.attention.form.optional}` : t.attention.form.answer) : undefined}
        onChange={event => onChange({ ...value, text: event.target.value, skip: false })} />
    </div>
    <button type="button" className="btn btn--ghost btn--sm qpart__skip" aria-pressed={value.skip === true}
      onClick={() => onChange(value.skip ? {} : { skip: true })}>{value.skip ? t.attention.parts.clearSkip : t.attention.parts.skip}</button>
    {value.skip && <span className="qpart__skipped">{t.attention.parts.skipped}</span>}
  </fieldset>;
}
