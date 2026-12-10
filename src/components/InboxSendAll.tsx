import { decisionEvidence } from '../lib/decisionCard';
import { useCallback, useEffect, useState } from 'react';
import { isObserver } from '../lib/uiTelemetry';
import { ArrowUp, LoaderCircle } from 'lucide-react';
import type { InputRequest, AnswerRouteKind } from '../../shared/attention';
import { useAttention, useDraft, useAnswerAttempt, answerRoutes, tabOf, submitAnswerBatch, type AnswerFields } from '../lib/attention';
import { plainDraftAnswer } from '../lib/inboxSendAll';
import { usePartsDraft } from '../lib/partsDraft';
import { partComplete } from '../lib/questionDeck';
import { useNoteOutbox, noteOutboxChanged } from '../lib/useNoteOutbox';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';

type Candidate = { request: InputRequest; fields: AnswerFields; route: AnswerRouteKind };
type DraftStatus = Candidate | 'note-needed';
type Report = (id: string, value: DraftStatus | null) => void;
export function InboxSendAll() {
  const { requests } = useAttention(), { afterMutation } = useWorkspace(), { reveal } = usePrivacy();
  const outbox = useNoteOutbox();
  const { t } = useI18n(), a = t.attention.page;
  const [drafts, setDrafts] = useState<Record<string, DraftStatus | undefined>>({});
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const report = useCallback<Report>((id, value) => setDrafts(current => { const next = { ...current }; if (value) next[id] = value; else delete next[id]; return next; }), []);
  const open = requests.filter(request => tabOf(request) === 'owe' && answerRoutes(request).length && (reveal || !privateRow([request.document, request.text, request.context, request.options])));
  const statuses = open.map(request => drafts[request.id]);
  const items = statuses.filter((status): status is Candidate => Boolean(status && status !== 'note-needed'));
  const missingNotes = statuses.filter(status => status === 'note-needed').length;
  const comments = outbox.data?.items.filter(item => !item.batchId).length ?? 0;
  const send = async () => {
    if (busy || (!items.length && !comments)) return;
    setBusy(true); setFailed(false);
    try { setFailed(!await submitAnswerBatch(items.map(item => item.request.document?.decision ? { ...item, fields:{ ...item.fields, decision:decisionEvidence(item.request) } } : item), comments > 0, 4000)); void afterMutation(); noteOutboxChanged(); }
    finally { setBusy(false); }
  };
  return <>
    {open.map(request => request.document?.parts ? <PartsCandidate key={request.id} request={request} report={report} /> : <PlainCandidate key={request.id} request={request} report={report} />)}
    {(items.length > 0 || comments > 0 || missingNotes > 0 || failed || busy) && <div className="inbox-send-all" role="region" aria-label={a.sendAll}>
      <span aria-live="polite">
        {items.length || comments ? a.ready(items.length, comments) : null}
        {missingNotes > 0 && <span className="inbox-send-all__hint">{a.notesNeeded(missingNotes)}</span>}
      </span>
      <button type="button" className="btn btn--primary" disabled={busy || isObserver() || !items.length && !comments} onClick={() => void send()}>{busy ? <LoaderCircle size={16} className="spin" /> : <ArrowUp size={16} />}{busy ? a.sending : a.sendAll}</button>
      {failed && <p role="alert">{a.sendFailed}</p>}
    </div>}
  </>;
}
function useReport(request: InputRequest, fields: AnswerFields | null, report: Report, noteNeeded = false) {
  const attempt = useAnswerAttempt(request.id);
  const blocked = attempt && attempt.phase !== 'refused';
  const route = answerRoutes(request)[0]?.kind;
  const key = JSON.stringify([request.revision, request.contentHash, fields, blocked, route, noteNeeded]);
  useEffect(() => { report(request.id, !blocked && route ? fields ? { request, fields, route } : noteNeeded ? 'note-needed' : null : null); }, [key, request.id, report]);
  useEffect(() => () => report(request.id, null), [request.id, report]);
}
function PlainCandidate({ request, report }: { request: InputRequest; report: Report }) {
  const { draft, needsReview } = useDraft(request);
  const { fields, noteNeeded } = plainDraftAnswer(request, draft);
  useReport(request, needsReview ? null : fields, report, !needsReview && noteNeeded);
  return null;
}
function PartsCandidate({ request, report }: { request: InputRequest; report: Report }) {
  const state = usePartsDraft(request), parts = request.document!.parts!;
  const valid = !state.loading && !state.failed && !state.saving && state.draft?.revision === request.revision && state.draft.contentHash === request.contentHash
    && parts.every(part => partComplete(state.draft?.parts[part.id]) && (state.draft?.parts[part.id]?.text?.length ?? 0) <= 8000);
  useReport(request, valid ? { parts: parts.map(part => ({ id: part.id, ...state.draft!.parts[part.id] })) } : null, report);
  return null;
}
