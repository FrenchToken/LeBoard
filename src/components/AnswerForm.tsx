import { DecisionComparison, CardContent } from './DecisionCard';
import { decisionEvidence, decisionPicked } from '../lib/decisionCard';
import { OptionsCompare, sideBySide } from './OptionsCompare';
import { useViewportWidth } from '../lib/dockLayout';
import { InboxCardContext } from './InboxCardContext';
import { PartsForm, type PartHosts } from './PartsForm';
import { isObserver } from '../lib/uiTelemetry';
import { CardDeck } from './CardPreview';
import { ReviewContextBanner, ReviewInlineEditor } from './ReviewCardPanel';
import { useContext, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cardOrder } from '../../shared/card-order';
import { createPortal } from 'react-dom';
import { ArrowUp, CircleSlash, LoaderCircle, RotateCcw, Send, TriangleAlert, X } from 'lucide-react';
import type { AnswerRoute, AnswerRouteKind, InputRequest } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import type { ApiFailure } from '../api';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { useI18n } from '../i18n';
import { isTypingTarget } from '../lib/hooks';
import { agentName } from '../lib/agents';
import {
  answerRoutes, attentionFailureText, calendarActionOf, checkAndReplay, dismissAttempt, dismissRequest, documentOf, isPermission, isRepeatClick, nativeOnlyReason,
  submitAnswer, undoInboxSend, useAnswerAttempt, useDraft, type AnswerFields, isInferredClosure, takeQuickPick } from '../lib/attention';
import { useSendAway } from '../lib/sendAway';
import { CardDetails, ConversationLink } from './Question';
import { InlineFormattedText } from './InlineFormattedText';
import { RecommendationReveal } from './Recommendation';
import { ANSWER_LIMITS, bytesOver, charsOver, renderPlainAnswer } from '../../shared/answer-limits';
import { AskerOpenButton, CalendarNote, CalendarOpenButton, DoneButton } from './NativeOnlyActions';

const TEXT_LIMIT = ANSWER_LIMITS.card;

/** Plain questions carry only a label; documents add the consequence, cost and recommendation. */
type OptionView = { id: string; label: string; effect?: string; consequence?: string; cost?: string; recommended?: { reason: string }; needsNote?: boolean };

/** Where the card shows its answer: `sendTo` names the author on Send; `destinationShown` drops the route line the card already states; `barHost` holds Send outside the scrolling question. */
interface Placement {
  /** Today keeps an agent's view hidden until the answer is committed. */
  hideRecommendations?: boolean;
  partHosts?: PartHosts;
  sendTo?: string;
  destinationShown?: boolean;
  /** Undefined: Send stays in the form. Null: its host is not mounted yet. */
  barHost?: HTMLElement | null;
  /** A card with parts shown as the deck (#209). */
  deck?: boolean;
}

/**
 * Answer controls for one question. Selecting never sends: Send (⌘↵) is the
 * only action that does, and the line above it names where the answer goes.
 * Permissions and questions without a qualified route get no form at all.
 */
export function AnswerForm({ request, asker, variant, onAnswered, autoFocus = false, ...placement }: {
  request: InputRequest;
  asker: AgentSession | null;
  variant: 'inline' | 'popup' | 'full';
  onAnswered?: (request: InputRequest) => void;
  autoFocus?: boolean;
} & Placement) {
  const inbox = useContext(InboxCardContext);
  onAnswered ??= inbox?.onAnswered;
  const routes = answerRoutes(request);
  if (request.answer || request.closed) return null;
  if (routes.length === 0) return <NativeOnly request={request} asker={asker} />;
  if (request.document?.parts) return <PartsForm request={request} asker={asker} variant={variant} onAnswered={onAnswered} {...placement} />;
  const form = <Form request={request} asker={asker} routes={routes} variant={variant} onAnswered={onAnswered} autoFocus={autoFocus} {...placement} />;
  const calendar = calendarActionOf(request);
  // An answerable question can also ask for calendar access: the fixed pane and Done above, the answer form unchanged below.
  // Inline, the row already shows both.
  if (!calendar || variant === 'inline') return form;
  return <>
    <div className="qnative">
      <div className="qnative__actions">
        <CalendarOpenButton request={request} action={calendar} />
        <span className="qnative__spacer" />
        <DoneButton request={request} />
      </div>
      <CalendarNote request={request} action={calendar} />
    </div>
    {form}
  </>;
}

function Form({ request, asker, routes, variant, onAnswered, autoFocus, sendTo, destinationShown = false, barHost, hideRecommendations = false }: {
  request: InputRequest;
  asker: AgentSession | null;
  routes: AnswerRoute[];
  variant: 'inline' | 'popup' | 'full';
  onAnswered?: (request: InputRequest) => void;
  autoFocus: boolean;
} & Placement) {
  const inbox = useContext(InboxCardContext);
  const { t } = useI18n();
  const { index, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const sendAway = useSendAway();
  const a = t.attention.form;
  const id = useId();
  const attempt = useAnswerAttempt(request.id);
  const { draft, needsReview, update: writeDraft, confirmReview } = useDraft(request);
  // Observer mode (?observer=1) is read-only: no draft in session storage, no answer, no dismiss.
  const observer = isObserver();
  const update: typeof writeDraft = (...args) => { if (!observer) writeDraft(...args); };
  const [routeKind, setRouteKind] = useState<AnswerRouteKind>(routes[0].kind);
  const [dropped, setDropped] = useState<{ choice: string | null; step: string | null } | null>(null);
  const [viewing, setViewing] = useState<string | null>(draft.choice);
  const [peek, setPeek] = useState<string | null>(null);
  // An option clicked on another page (Today) arrives selected, with its drawing shown.
  useEffect(() => {
    const picked = takeQuickPick(request.id);
    if (picked) { update({ choice: picked }); setViewing(picked); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.id]);
  const route = routes.find(item => item.kind === routeKind) ?? routes[0];
  const doc = documentOf(request);
  const practice = doc?.purpose === 'practice';
  const options: OptionView[] = cardOrder(request.id, doc ? (doc.options ?? []) : request.options);
  // His view first on a card he learns from: the agent's recommendation stays hidden until he asks for it (Owner, 2/11).
  // #463 (Owner, 20/11): hidden first on every card, one click shows it.
  const [showRecommendation, setShowRecommendation] = useState(false);
  const hasRecommendation = !hideRecommendations && !practice && options.some(option => option.recommended);
  // #463: in the Inbox, options that carry a consequence or a cost read as columns, one row per dimension. A phone keeps the list.
  const viewport = useViewportWidth();
  const compare = !!inbox && viewport >= 760 && sideBySide(doc, options);
  const acceptsText = doc ? doc.accepts.text : request.allowText || request.options.length === 0;
  const acceptsCode = Boolean(doc?.accepts.code);
  const acceptsStep = Boolean(doc?.accepts.step);
  const steps = (doc?.context ?? []).flatMap(block => (block.type === 'steps' && Array.isArray(block.steps) ? block.steps : []));
  const stepIndex = draft.step ? steps.findIndex(step => step.id === draft.step) : -1;
  const busy = attempt?.phase === 'undo' || attempt?.phase === 'sending' || attempt?.phase === 'checking';
  const locked = busy || attempt?.phase === 'uncertain' || observer;
  const tooLong = draft.text.length > TEXT_LIMIT || draft.code.length > TEXT_LIMIT;

  const fields: AnswerFields = {};
  if (doc?.decision) fields.decision = decisionEvidence(request);
  if (draft.choice && options.some(option => option.id === draft.choice)) fields.choice = draft.choice;
  if (acceptsStep && draft.step && stepIndex >= 0) fields.step = draft.step;
  if (acceptsText && draft.text.trim()) fields.text = draft.text.trim();
  if (acceptsCode && draft.code.trim()) fields.code = draft.code;
  const empty = !fields.choice && !fields.step && !fields.text && !fields.code;
  // #491: the server refuses a whole answer over its byte cap (ANSWER_TOO_LARGE); the form counts the same bytes first.
  const bytes = bytesOver(renderPlainAnswer({ choiceLabel: fields.choice ? options.find(option => option.id === fields.choice)?.label : null,
    stepText: fields.step ? steps.find(step => step.id === fields.step)?.text : null, text: fields.text, code: fields.code?.trim() }));
  // #610: an option that asks for words is not sent without them.
  const chosenNeedsNote = !!fields.choice && !!options.find(option => option.id === fields.choice)?.needsNote;
  const noteNeeded = chosenNeedsNote && !fields.text;
  const canSend = !locked && !needsReview && !empty && !tooLong && !bytes && !noteNeeded;

  const targetSession = route.target ? index.sessions.get(route.target) ?? null : null;
  const targetName = targetSession ? agentName(targetSession) : route.target ?? (asker ? agentName(asker) : request.asker.sessionId);

  // When the form's page closes after the answer, a toast keeps the receipt in view.
  function confirmed() {
    if (onAnswered) notify({ tone: 'success', title: tt => tt.attention.quick.sentTo(targetName) });
  }

  async function send() {
    if (observer) return;
    if (attempt?.phase === 'uncertain') {
      const done = await checkAndReplay(request.id);
      if (done) { void afterMutation(); confirmed(); onAnswered?.(done); }
      return;
    }
    if (!canSend) return;
    if (doc?.decision) fields.decision = decisionEvidence(request);
    // A form that stays on its page shows the outcome itself.
    if (!onAnswered && variant !== 'inline') {
      if (await submitAnswer(request, fields, route.kind)) void afterMutation();
      return;
    }
    // The click shows at once: the form moves on and the lists drop the card. The answer travels behind it, already stored as an attempt.
    const sending = sendAway([{ request, fields, route: route.kind, to: targetName }]);
    onAnswered?.(request);
    const [done] = await sending;
    if (done) confirmed();
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); return; }
    if (event.metaKey || event.ctrlKey || event.altKey || locked || isTypingTarget(event.target)) return;
    const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
    if (digit && options[digit - 1]) { event.preventDefault(); if (doc?.decision) decisionPicked(request); update({ choice: options[digit - 1].id }); setViewing(options[digit - 1].id); }
  }

  const sendLabel = route.kind === 'via-parent' ? a.sendViaParent(targetName) : route.kind === 'bridge' ? a.sendBridge
    : sendTo ? t.questionCard.send(sendTo) : a.send;
  // The card's own line already says where a single route goes; a choice of routes keeps its selector here.
  const showRoute = !destinationShown || routes.length > 1;
  const formId = `${id}-form`;

  const bar = (
    <>
      <AttemptLine request={request} onRetry={() => void send()} />
      <div className="qform__bar">
        {observer && <span className="qform__readonly muted" role="note">{t.workPage.readOnly}</span>}
        <CloseControl request={request} disabled={busy || observer} />
        {inbox && !observer && (draft.choice || draft.text || draft.code) && <span className="qform__saved muted" role="status">{t.attention.parts.saved}</span>}
        <span className="qform__keys" aria-hidden="true"><kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd></span>
        {attempt?.phase === 'uncertain' && !observer
          ? <button type="submit" form={formId} className="btn btn--primary btn--sm"><RotateCcw size={14} aria-hidden="true" />{a.checkRetry}</button>
          : <button type="submit" form={formId} className="btn btn--primary btn--sm qform__send" disabled={!canSend} aria-describedby={empty ? `${id}-empty` : undefined}
            title={sendLabel} onClick={event => { if (isRepeatClick(event)) event.preventDefault(); }}>
            {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : route.kind === 'via-parent' ? <Send size={14} aria-hidden="true" /> : <ArrowUp size={14} aria-hidden="true" />}
            <span className="qform__send-label">{sendLabel}</span>
          </button>}
        {empty && !locked && <span id={`${id}-empty`} className="sr-only">{a.emptyHint}</span>}
        {noteNeeded && !locked && <span className="qform__note-needed" role="status">{a.noteNeeded}</span>}
      </div>
    </>
  );
  let barSlot: ReactNode = bar;
  if (barHost !== undefined) barSlot = barHost ? createPortal(bar, barHost) : null;
  const textLabel = doc?.format === 'predict' ? a.prediction : options.length > 0 ? a.note : a.answer;

  return (
    <form id={formId} className={`qform qform--${variant}`} onSubmit={event => { event.preventDefault(); void send(); }} onKeyDown={onKeyDown}
      aria-label={a.label}>
      {needsReview && (
        <div className="qform__review" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <p>{a.review(draft.revision, request.revision)}</p>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => { if(doc?.decision && draft.choice) decisionPicked(request); setDropped(confirmReview()); }}>{a.reviewed}</button>
        </div>
      )}
      {dropped && (dropped.choice || dropped.step) && (
        <p className="qform__notice" role="status">
          {dropped.choice && a.choiceDropped}{dropped.step && ` ${a.stepDropped}`}
          <button type="button" className="icon-btn icon-btn--sm" aria-label={t.common.close} onClick={() => setDropped(null)}><X size={13} /></button>
        </p>
      )}

      {doc?.kind === "review" && doc.review && <ReviewContextBanner review={doc.review} />}
      {(() => {
        if (doc?.decision) return <><DecisionComparison request={request} options={doc.options!} chosen={draft.choice} disabled={locked || needsReview} sealed={hideRecommendations} onPick={choice => update({ choice })} />{inbox?.placesPicture && inbox.figure}</>;
        // In columns the button sits above the table (the agent's row grows below it); in a list it sits under the options with the text below it.
        const toggle = () => setShowRecommendation(on => !on);
        const reveal = hasRecommendation && !compare && <RecommendationReveal options={options} open={showRecommendation} onToggle={toggle} />;
        const list = compare ? <OptionsCompare id={id} options={options} chosen={draft.choice} locked={locked} showRecommendation={!practice && showRecommendation} onToggleRecommendation={hasRecommendation ? toggle : undefined}
          onHover={optId => inbox?.onHoverChoice?.(optId)}
          onPick={choice => { update({ choice }); setViewing(choice); }} /> : options.length > 0 && (
          <fieldset className="qopts" disabled={locked}>
            {!doc?.preview && <legend className="qcard__label">{a.choose}</legend>}
            {options.map((option, i) => {
              const detail = option;
              const checked = draft.choice === option.id;
              return (
                <label key={option.id} className={`qopts__item${checked ? ' is-checked' : ''}${viewing === option.id ? ' is-viewed' : ''}`} aria-disabled={locked || undefined}
                  onMouseEnter={() => { setPeek(option.id); inbox?.onHoverChoice?.(option.id); }}
                  onMouseLeave={() => { setPeek(null); inbox?.onHoverChoice?.(null); }}>
                  <input type="radio" name={`${id}-choice`} value={option.id} checked={checked}
                    autoFocus={autoFocus && i === 0 && !doc?.preview} data-autofocus={autoFocus && i === 0 && !doc?.preview ? true : undefined}
                    onFocus={() => { setViewing(option.id); inbox?.onHoverChoice?.(option.id); }}
                    onBlur={() => inbox?.onHoverChoice?.(null)}
                    onChange={() => { update({ choice: option.id }); setViewing(option.id); }}
                    onClick={() => { if (checked && !inbox) { update({ choice: null }); setViewing(null); } }} />
                  <span className="qopts__main">
                    <span className="qopts__label"><InlineFormattedText text={option.label} /></span>
                    {(detail?.effect || detail?.consequence) && <span className="qopts__line"><InlineFormattedText text={(detail.effect || detail.consequence)!} /></span>}
                    {detail?.cost && <span className="qopts__line qopts__line--cost">{t.attention.card.cost(detail.cost)}</span>}
                  </span>
                  {i < 9 && <kbd className="kbd" aria-hidden="true">{i + 1}</kbd>}
                </label>
              );
            })}
          </fieldset>
        );
        // #367: in the Inbox, the card places the preview scene and the content: in the right pane, or right under the options.
        if (inbox?.placesPicture) return <>{list}{reveal}{inbox.figure}{(doc?.preview || doc?.purpose === 'decision') && doc && <CardDetails doc={doc} />}</>;
        return doc?.preview && options.length > 0
          ? <><CardDeck inbox={!!inbox} preview={doc.preview} viewing={inbox ? draft.choice : peek ?? viewing} onToday={() => { setViewing(null); setPeek(null); }} options={list} />{reveal}<CardDetails doc={doc} /></>
          : <>{list}{reveal}{doc?.purpose === 'decision' && <CardDetails doc={doc} />}</>;
      })()}

      {doc?.content && !inbox?.placesPicture && <div className="inbox-free-content">
        {request.clarifications?.at(-1)?.state === 'clarified' && request.clarifications.at(-1)?.changed?.includes('content') && <aside className="inbox-added"><strong>Added after your question</strong><span>{request.clarifications.at(-1)?.text}</span></aside>}
        <CardContent blocks={doc.content} request={request} />
      </div>}
      {!inbox?.placesPicture && inbox?.figure}
      {acceptsStep && (
        <p className="qform__step">
          {stepIndex >= 0
            ? <>{a.stepChosen(stepIndex + 1, steps[stepIndex].text)}
              <button type="button" className="btn btn--ghost btn--sm" disabled={locked} onClick={() => update({ step: null })}>{a.clearStep}</button></>
            : <span className="muted">{variant === 'full' ? a.pickStepHint : a.pickStepFull}</span>}
        </p>
      )}

      {doc?.kind === "review" && doc.review && doc.review.editOptionId && draft.choice === doc.review.editOptionId && (
        <ReviewInlineEditor review={doc.review} locked={locked} onChangeText={text => update({ text })} />
      )}
      {acceptsText && !(doc?.kind === "review" && doc.review?.editOptionId && draft.choice === doc.review.editOptionId) && (
        <div className="field inbox-note">
          <label className={inbox ? 'sr-only' : 'field__label'} htmlFor={`${id}-text`}>{textLabel}{options.length > 0 && !chosenNeedsNote && <span className="field__optional"> {a.optional}</span>}</label>
          <textarea id={`${id}-text`} data-guide-id="reply-composer" className={`textarea qform__text${doc?.preview ? ' qform__text--short' : ''}`} rows={doc?.preview || inbox ? 1 : variant === 'inline' ? 2 : 4} value={draft.text}
            readOnly={locked} autoFocus={autoFocus && options.length === 0} data-autofocus={autoFocus && options.length === 0 ? true : undefined}
            onChange={event => update({ text: event.target.value })} placeholder={inbox ? (options.length > 0 && !chosenNeedsNote ? `${textLabel} ${a.optional}` : textLabel) : a.placeholder} />
        </div>
      )}

      {acceptsCode && (
        <div className="field">
          <label className="field__label" htmlFor={`${id}-code`}>{a.code}<span className="field__optional"> {a.codeHint}</span></label>
          <textarea id={`${id}-code`} className="textarea qform__code" rows={6} spellCheck={false} value={draft.code}
            readOnly={locked} onChange={event => update({ code: event.target.value })} />
        </div>
      )}

      {tooLong && <p className="form-error over-limit" role="alert" data-over-limit={Math.max(charsOver(draft.text, TEXT_LIMIT), charsOver(draft.code, TEXT_LIMIT))}>{t.common.overLimit(Math.max(charsOver(draft.text, TEXT_LIMIT), charsOver(draft.code, TEXT_LIMIT)), TEXT_LIMIT)}</p>}

      {bytes > 0 && !tooLong && <p className="form-error over-limit" role="alert" data-over-bytes={bytes}>{t.common.bytesOver(bytes)}</p>}

      {showRoute && <div className="qform__route">
        <span className="qform__route-label">{a.goesTo}</span>
        <strong>{targetName}</strong>
        <span className="muted">· {t.attention.route[route.kind]}</span>
        {routes.length > 1 && (
          <span className="segmented qform__routes" role="radiogroup" aria-label={a.routeChoice}>
            {routes.map(item => (
              <button key={item.kind} type="button" role="radio" aria-checked={item.kind === route.kind} className="segmented__item" disabled={locked}
                title={t.attention.routeHint[item.kind]} onClick={() => setRouteKind(item.kind)}>{t.attention.route[item.kind]}</button>
            ))}
          </span>
        )}
      </div>}
      {showRoute && route.kind === 'via-parent' && <p className="qform__hint">{a.viaParentHint(targetName)}</p>}

      {barSlot}
    </form>
  );
}

export function AttemptLine({ request, onRetry }: { request: InputRequest; onRetry: () => void }) {
  const { t } = useI18n();
  const attempt = useAnswerAttempt(request.id);
  const a = t.attention.form;
  if (!attempt) return null;
  if (attempt.phase === 'undo') return <p className="send-status" role="status">{t.locale === 'fr' ? 'Envoi en attente' : 'Ready to send'} · <button type="button" className="btn btn--ghost" onClick={() => undoInboxSend(request.id)}>Undo</button></p>;
  if (attempt.phase === 'sending') return <p className="send-status" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{a.sending}</p>;
  if (attempt.phase === 'checking') return <p className="send-status" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{a.checking}</p>;
  const failure = attempt.failure;
  if (attempt.phase === 'uncertain') {
    return (
      <div className="send-status send-status--warn" role="alert">
        <TriangleAlert size={14} aria-hidden="true" />
        <span>{a.uncertain}{failure ? ` ${attentionFailureText(failure, t)}` : ''}</span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>{a.checkRetry}</button>
      </div>
    );
  }
  return (
    <div className="send-status send-status--warn" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{failure ? attentionFailureText(failure, t) : a.refused}</span>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => dismissAttempt(request.id)}>{t.common.close}</button>
    </div>
  );
}

/**
 * Closing without answering. Two steps, because it is final: the waiting
 * tool receives `dismissed`, never an answer. A native prompt stays open in
 * its own app, and the line says so.
 */
export function CloseControl({ request, disabled }: { request: InputRequest; disabled: boolean }) {
  const { t } = useI18n();
  const { afterMutation } = useWorkspace();
  const [stage, setStage] = useState<'idle' | 'confirm' | 'closing'>('idle');
  const [error, setError] = useState<ApiFailure | null>(null);
  const c = t.attention.close;
  // With a calendar action, Done above is the one close: the same local close, never two buttons for it.
  if (isPermission(request) || (request.closed && !isInferredClosure(request)) || request.answer || calendarActionOf(request)) return null;
  async function close() {
    setStage('closing'); setError(null);
    const result = await dismissRequest(request);
    if (result.ok) { void afterMutation(); setStage('idle'); return; }
    setError(result.failure);
    setStage('confirm');
  }
  const hint = request.origin === 'board-tool' ? c.hintTool : request.origin === 'native' ? c.hintNative : c.hintReported;
  if (stage === 'idle') {
    return <button type="button" className="btn btn--ghost btn--sm qform__close" disabled={disabled} onClick={() => setStage('confirm')}>
      <CircleSlash size={13} aria-hidden="true" />{c.action}
    </button>;
  }
  return (
    <span className="qclose" role="group" aria-label={c.action}>
      <span className="qclose__text">{hint}</span>
      <button type="button" className="btn btn--secondary btn--sm" disabled={stage === 'closing'} onClick={() => void close()}>
        {stage === 'closing' && <LoaderCircle size={13} className="spin" aria-hidden="true" />}{c.confirm}
      </button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setStage('idle'); setError(null); }}>{c.keep}</button>
      {error && <span className="qclose__error" role="alert">{attentionFailureText(error, t)}</span>}
    </span>
  );
}

/**
 * No composer: act where the request asks (the calendar settings pane it
 * names, else the conversation that asked), then say Done. Nothing here
 * answers or approves.
 */
function NativeOnly({ request, asker }: { request: InputRequest; asker: AgentSession | null }) {
  const { t } = useI18n();
  const calendar = calendarActionOf(request);
  return (
    <div className="qnative" title={nativeOnlyReason(request, t)}>
      <div className="qnative__actions">
        {calendar ? <CalendarOpenButton request={request} action={calendar} primary /> : asker && <AskerOpenButton asker={asker} />}
        <ConversationLink asker={asker} />
        <span className="qnative__spacer" />
        <DoneButton request={request} />
      </div>
      {calendar && <CalendarNote request={request} action={calendar} />}
    </div>
  );
}
