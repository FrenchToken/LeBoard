import type { ReactNode } from 'react';
import type { InputRequest } from '../../shared/attention';
import type { ReaderReference } from '../lib/pageQuestions';
import { useAttentionPolling } from '../lib/attention';
import { ArtifactPageReader, type PageChrome } from '../components/ArtifactPageReader';
import { DocumentRequests, ReaderQuestion } from '../components/ReaderQuestions';
import { ArtifactsView } from './Artifacts';

export type { PageChrome };

/** The existing readers, with the same answers and notes, inside either navigation shell. */
export function ArtifactReader({ target, strip, request, onVersionChange, silent = false, unseen = false }: {
  target: ReaderReference; strip: (chrome: PageChrome | null) => ReactNode; request?: InputRequest;
  onVersionChange?: (version: number) => void; silent?: boolean;
  /** Opened by the Board, not by him (the Inbox's first card): it counts as neither read nor opened. */
  unseen?: boolean;
}) {
  useAttentionPolling();
  if (target.store === 'page') return <ArtifactPageReader id={target.id} version={target.version} step={target.step} request={request} strip={strip} onVersionChange={onVersionChange} unseen={unseen} variant={request ? 'inbox' : 'artifact'} />;
  return <>{strip(null)}<ArtifactsView id={target.id} query={target.query} silent={silent} unseen={unseen} variant={request ? 'inbox' : 'artifact'} anchor={target.step}
    after={<DocumentRequests id={target.id} request={request} />} missing={request && <section className="page-questions"><ReaderQuestion request={request} /></section>} /></>;
}
