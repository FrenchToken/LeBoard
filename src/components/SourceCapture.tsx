import { useEffect, useState, type FormEvent } from 'react';
import { LoaderCircle } from 'lucide-react';
import { api, toFailure } from '../api';
import { navigate, paths } from '../router';
import { Dialog } from './Dialog';
import '../styles/sources.css';

 

const FAILURES: Record<string, string> = {
  SOURCE_URL_INVALID: 'This is not a web address. Paste a link that starts with https://.',
  SOURCE_URL_NOT_PUBLIC: 'Only public web pages can be added. This address is on this Mac or a local network.',
  SOURCE_PAGE_LOGIN: 'This page needs a login, so the Board cannot read it.',
  SOURCE_PAGE_TYPE: 'This link is a file, not a web page. Save it with the Tutor instead.',
  SOURCE_PAGE_TOO_LARGE: 'This page is larger than 5 MB.',
  SOURCE_PAGE_EMPTY: 'This page has no readable text.',
  SOURCE_PAGE_TIMEOUT: 'The page did not answer within 20 seconds. Try again.',
  SOURCE_PAGE_UNAVAILABLE: 'The page could not be opened. Check the link.',
  SOURCE_INGEST_MISSING: 'The learning repository has no ingest.py, so nothing was saved.',
  SOURCE_INGEST_INVALID: 'ingest.py refused this page. Nothing was saved.',
  SOURCE_INGEST_BOARD_FAILED: 'The source is saved, but its Tutor page is not registered yet. The Tutor finishes it with ingest.py sync.',
  SOURCE_INGEST_FAILED: 'ingest.py did not finish. Nothing new may be saved; try again.',
  OBSERVER_READ_ONLY: 'Observer mode cannot add a source.',
};

export const looksLikeLink = (text: string) => /^https?:\/\/\S+\.\S+/i.test(text.trim());

export function SourceCaptureDialog({ request, onClose }: { request: { url?: string } | null; onClose: () => void }) {
  return (
    <Dialog open={request !== null} onClose={onClose} title="Add a source" size="md" className="srcadd">
      {request && <CaptureForm initial={request.url ?? ''} onClose={onClose} />}
    </Dialog>
  );
}

function CaptureForm({ initial, onClose }: { initial: string; onClose: () => void }) {
  const [url, setUrl] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setUrl(initial); }, [initial]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || !looksLikeLink(url)) { setError(FAILURES.SOURCE_URL_INVALID); return; }
    setPending(true); setError(null);
    try {
      const receipt = await api.captureSource(url.trim());
      onClose();
      navigate(paths.source(receipt.id));
    } catch (failure) {
      const known = toFailure(failure);
      setError(FAILURES[known.code] ?? 'The source could not be added. Try again.');
    } finally { setPending(false); }
  };
  return (
    <form className="srcadd__form" onSubmit={event => void submit(event)}>
      <div className="dialog__body">
        <input data-autofocus type="url" inputMode="url" aria-label="Link to the source" placeholder="Paste a link to a public page" value={url}
          onChange={event => { setUrl(event.target.value); setError(null); }} disabled={pending} />
        <p className="srcadd__hint">Also from ⌘K: “Add source”. The Board reads the page itself, so pages behind a login are not added.</p>
        {error && <p className="srcadd__error" role="alert">{error}</p>}
      </div>
      <div className="dialog__foot">
        <button type="button" className="btn btn--ghost" onClick={onClose} disabled={pending}>Cancel</button>
        <button type="submit" className="btn btn--primary" disabled={pending || !url.trim()}>
          {pending && <LoaderCircle size={14} className="spin" aria-hidden="true" />}{pending ? 'Reading the page…' : 'Add source'}
        </button>
      </div>
    </form>
  );
}
