import { useMemo, useState } from 'react';
import { privateName, privateTitle } from '../lib/privateName';
import { Check, Download, LoaderCircle, Pin, RefreshCw, TriangleAlert } from 'lucide-react';
import type { NativePin, NativePinsReceipt, NativeProvider } from '../../shared/native-chat';
import { api, toFailure, type ApiFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { useResource } from '../lib/hooks';
import { basename } from '../lib/format';
import { isPinned } from '../lib/chats';
import { chatReason, isLost } from '../lib/nativeChat';
import { resolveNative } from '../lib/native';
import { requestId } from '../lib/uuid';
import { Dialog } from './Dialog';
import { ProviderGlyph } from './Glyphs';

/*
 * Copies the pins of the Codex app and the stars of Claude desktop to the
 * board, once, when you ask. A preview first: which apps answered, what each
 * pin will become here. The import only adds: nothing is unpinned, nothing
 * unarchived, and the apps are not changed.
 */

const PROVIDERS: NativeProvider[] = ['codex', 'claude'];

type Run =
  | { phase: 'idle' }
  | { phase: 'sending'; requestId: string; providers: NativeProvider[] }
  | { phase: 'lost' | 'refused'; requestId: string; providers: NativeProvider[]; failure: ApiFailure }
  | { phase: 'done'; receipt: NativePinsReceipt };

export function NativePinsButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn--ghost btn--sm npins-button" title={t.nativeChat.pins.buttonTitle} onClick={() => setOpen(true)}>
        <Download size={13} aria-hidden="true" /><span>{t.nativeChat.pins.button}</span>
      </button>
      <NativePinsDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** The same import, opened from a menu entry instead of its own button. */
export function NativePinsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onClose={onClose} title={t.nativeChat.pins.title} description={t.nativeChat.pins.description} size="md">
      {open && <PinsImport onClose={onClose} />}
    </Dialog>
  );
}

function PinsImport({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const p = t.nativeChat.pins;
  const { index, snapshot, afterMutation } = useWorkspace();
  const preview = useResource('native-pins', (_, signal) => api.nativePins(signal));
  const [excluded, setExcluded] = useState<NativeProvider[]>([]);
  const [run, setRun] = useState<Run>({ phase: 'idle' });
  const data = preview.data;
  const sources = data?.sources ?? [];
  const available = PROVIDERS.filter(provider => sources.some(source => source.provider === provider && source.available));
  const chosen = available.filter(provider => !excluded.includes(provider));
  const sessions = snapshot?.sessions ?? [];

  /** What each pin becomes here, from the board's own list: already pinned, archived (left as is), to pin, or not listed yet. */
  const rows = useMemo(() => (data?.pins ?? []).map(pin => {
    const { session } = resolveNative(index.sessions, sessions, pin.provider, pin.nativeId);
    const state = !session ? 'notListed' as const : isPinned(session) ? 'already' as const : session.archived ? 'archived' as const : 'willPin' as const;
    return { pin, state };
  }), [data, index.sessions, sessions]);

  async function start(again?: { requestId: string; providers: NativeProvider[] }) {
    if (run.phase === 'sending') return;
    // A lost answer is retried as the same import; anything else is a new one.
    const id = again ? again.requestId : requestId();
    const providers = again ? again.providers : chosen;
    if (!providers.length) return;
    setRun({ phase: 'sending', requestId: id, providers });
    try {
      const receipt = await api.importNativePins(id, providers.length === PROVIDERS.length ? undefined : providers);
      setRun({ phase: 'done', receipt });
      void afterMutation();
    } catch (error) {
      const failure = toFailure(error);
      setRun({ phase: isLost(failure, error) ? 'lost' : 'refused', requestId: id, providers, failure });
    }
  }

  if (run.phase === 'done') return <Result receipt={run.receipt} onClose={onClose} />;

  const sending = run.phase === 'sending';
  const pending = run.phase === 'lost' ? run : null;
  return (
    <>
      <div className="dialog__body npins">
        {preview.loading && !data ? (
          <p className="nchat-wait" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{p.loading}</p>
        ) : !data ? (
          <div className="nchat-note nchat-note--warn" role="alert">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>{p.readFailed} {preview.error ? failureText(preview.error, t) : ''}</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={preview.reload}><RefreshCw size={12} aria-hidden="true" />{p.retry}</button>
          </div>
        ) : <>
          <ul className="npins__sources">
            {PROVIDERS.map(provider => {
              const source = sources.find(item => item.provider === provider);
              const on = source?.available === true;
              return (
                <li key={provider} className={on ? undefined : 'is-off'}>
                  <label className="npins__source">
                    <input type="checkbox" disabled={!on || sending || pending !== null} checked={on && !excluded.includes(provider)} aria-label={p.include(p.source[provider])}
                      onChange={event => setExcluded(previous => (event.target.checked ? previous.filter(item => item !== provider) : [...previous, provider]))} />
                    <ProviderGlyph provider={provider} size={14} />
                    <span className="npins__name">{p.source[provider]}</span>
                    <span className="npins__count">{source?.available ? p.count[provider](source.count) : p.unavailable}</span>
                  </label>
                  {!on && source?.reason && <p className="npins__reason">{chatReason(source.reason, t)}</p>}
                </li>
              );
            })}
          </ul>
          {rows.length === 0 ? <p className="muted">{p.none}</p> : (
            <ul className="npins__list" aria-label={p.title}>
              {rows.map(({ pin, state }) => <PinRow key={pin.id} pin={pin} state={state} included={chosen.includes(pin.provider)} />)}
            </ul>
          )}
        </>}
        {run.phase === 'refused' && (
          <p className="nchat-note nchat-note--warn is-refused" role="alert"><TriangleAlert size={13} aria-hidden="true" /><span>{p.refused} {chatReason(run.failure.code, t) ?? failureText(run.failure, t)}</span></p>
        )}
        {pending && <p className="nchat-note nchat-note--warn" role="alert"><TriangleAlert size={13} aria-hidden="true" /><span>{p.lost}</span></p>}
      </div>
      <footer className="dialog__foot">
        <button type="button" className="btn btn--ghost" onClick={onClose}>{p.cancel}</button>
        {pending ? (
          <button type="button" className="btn btn--primary" onClick={() => void start(pending)}><RefreshCw size={14} aria-hidden="true" />{p.retry}</button>
        ) : (
          <button type="button" className="btn btn--primary" disabled={!data || sending || chosen.length === 0 || rows.length === 0} aria-busy={sending || undefined}
            title={data && chosen.length === 0 ? p.noneSelected : undefined} onClick={() => void start()}>
            {sending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}{sending ? p.importing : p.import}
          </button>
        )}
      </footer>
    </>
  );
}

function PinRow({ pin, state, included }: { pin: NativePin; state: 'already' | 'archived' | 'willPin' | 'notListed'; included: boolean }) {
  const { t } = useI18n();
  const p = t.nativeChat.pins;
  return (
    <li className={`npins__pin${included ? '' : ' is-excluded'}`}>
      <ProviderGlyph provider={pin.provider} size={13} />
      <span className="npins__title" title={pin.nativeId}>{pin.title ? privateTitle(pin.title, 'conversation') : pin.nativeId}</span>
      {pin.directory && <span className="npins__dir mono" title={privateName(pin.directory)}>{privateName(basename(pin.directory) ?? "")}</span>}
      <span className={`npins__state npins__state--${state}`}>{p[state]}</span>
    </li>
  );
}

function Result({ receipt, onClose }: { receipt: NativePinsReceipt; onClose: () => void }) {
  const { t } = useI18n();
  const p = t.nativeChat.pins;
  const missing = receipt.sources.filter(source => !source.available);
  return (
    <>
      <div className="dialog__body npins" role="status">
        <p className="npins__result"><Check size={15} aria-hidden="true" /><strong>{p.result(receipt.imported.length)}</strong></p>
        <ul className="npins__summary">
          {receipt.alreadyPinned.length > 0 && <li>{p.resultAlready(receipt.alreadyPinned.length)}</li>}
          {receipt.skippedArchived.length > 0 && <li>{p.resultArchived(receipt.skippedArchived.length)}</li>}
          {missing.map(source => <li key={source.provider} className="muted">{p.source[source.provider]} · {p.unavailable}{source.reason ? ` · ${chatReason(source.reason, t)}` : ''}</li>)}
        </ul>
      </div>
      <footer className="dialog__foot">
        <button type="button" className="btn btn--primary" data-autofocus onClick={onClose}>{p.close}</button>
      </footer>
    </>
  );
}
