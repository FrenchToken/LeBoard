import { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { ArtifactDetail } from '../../shared/artifacts';
import { api } from '../api';
import { useI18n } from '../i18n';
import { requestId as newIdentity } from '../lib/uuid';
import { artifactFailure, dismissOperation, retryOperation, runOperation, useOperation } from '../lib/artifacts';
import { aidLadderOf } from '../lib/nativeDocument';

interface ExplainInput { questionId: string; revision: string; expectedVersion: number; requestId: string }
export const explainOpKey = (artifactId: string, revision: string, questionId: string) => `explain:${artifactId}:${revision}:${questionId}`;

/**
 * Where a question's aids stand, in one plain line, once you have answered the
 * question as it reads now (nothing before): the next closed stage and what
 * opens it. The server decides each stage from your attempts and sends only
 * the opened aids, which the question card shows once. The solution can also
 * be opened on request, after an explicit confirmation.
 */
export function AidLadder({ detail, questionId, reload }: { detail: ArtifactDetail; questionId: string; reload: () => void }) {
  const { t } = useI18n();
  const A = t.aids;
  const artifactId = detail.artifact.id;
  const revision = detail.artifact.revision;
  const state = detail.aids?.find(aid => aid.questionId === questionId) ?? null;
  const opKey = explainOpKey(artifactId, revision, questionId);
  const op = useOperation<ExplainInput>(opKey);
  const [confirming, setConfirming] = useState(false);
  const view = aidLadderOf(detail, questionId);
  if (!state || !view) return null;
  const { next, canOpen } = view;
  const busy = op?.phase === 'sending';
  const call = (input: ExplainInput) => api.artifactExplainAid(artifactId, input);

  async function explain() {
    if (!state) return;
    const result = op?.phase === 'uncertain'
      ? await retryOperation(opKey, call)
      : await runOperation(opKey, { questionId, revision, expectedVersion: state.version, requestId: newIdentity() }, call);
    if (result) { setConfirming(false); reload(); }
  }

  const asking = confirming || op !== null;
  return (
    <div className="aidl" role="group" aria-label={A.label}>
      <p className="aidl__line">
        {next && <span className="aidl__next">{A.next(A.stage[next], A.opensAfter[next])}</span>}
        {canOpen && !asking && (
          <button type="button" className="aidl__link" onClick={() => setConfirming(true)}>{A.explain}</button>
        )}
      </p>
      {canOpen && asking && (
        <p className="aidl__confirm" role="alert">
          <span>{A.confirmText}</span>
          <button type="button" className="aidl__link aidl__link--strong" disabled={busy} onClick={() => void explain()}>
            {busy && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
            {busy ? A.opening : op?.phase === 'uncertain' ? A.retry : A.confirm}
          </button>
          {!busy && <button type="button" className="aidl__link" onClick={() => { setConfirming(false); dismissOperation(opKey); }}>{A.cancel}</button>}
          {op?.phase === 'uncertain' && <span className="aidl__warn">{A.uncertain}</span>}
          {op?.phase === 'refused' && op.failure && (
            <span className="aidl__warn"><strong>{A.refused}</strong> {artifactFailure(op.failure, t, 'record').text}</span>
          )}
        </p>
      )}
    </div>
  );
}
