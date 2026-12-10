import { useEffect, useId, useState } from 'react';
import { Shield } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { usePrivacy } from '../lib/privacy';
import { privateTextMatcher, type PrivateWords } from '../../shared/private-text';
import { Dialog } from './Dialog';

export function PrivateWordsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { observer } = usePrivacy();
  if (observer) return null;
  return (
    <Dialog open={open} onClose={onClose} title={t.privacy.settings}>
      {open && <Editor />}
    </Dialog>
  );
}

export function PrivateWordsSettings() {
  const { t } = useI18n();
  const { observer } = usePrivacy();
  const [open, setOpen] = useState(false);
  if (observer) return null;
  return <>
    <button type="button" className="icon-btn icon-btn--sm" aria-label={t.privacy.settings} title={t.privacy.settings} onClick={() => setOpen(true)}><Shield size={15} /></button>
    <PrivateWordsDialog open={open} onClose={() => setOpen(false)} />
  </>;
}

function Editor() {
  const id = useId();
  const { t } = useI18n();
  const P = t.privacy;
  const [draft, setDraft] = useState({ words: '', phrases: '', allow: '' });
  const [path, setPath] = useState('');
  // Read-only: the server's patterns count in the test box, and are never sent back (the save route refuses the key).
  const [patterns, setPatterns] = useState<string[]>([]);
  const [test, setTest] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'failed'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    api.privateWords(controller.signal).then(value => {
      setPath(value.path);
      setPatterns(value.rules.patterns ?? []);
      setDraft({ words: value.rules.words.join('\n'), phrases: value.rules.phrases.join('\n'), allow: value.rules.allow.join('\n') });
      setState(value.error ? 'failed' : 'ready');
    }, () => { if (!controller.signal.aborted) setState('failed'); });
    return () => controller.abort();
  }, []);
  const rules: PrivateWords = { words: [], phrases: [], allow: [] };
  for (const key of ['words', 'phrases', 'allow'] as const) rules[key] = draft[key].split('\n').map(value => value.trim()).filter(Boolean);
  const save = async () => {
    setState('saving');
    try { const saved = await api.savePrivateWords(rules); if (saved.error) throw Error('PRIVATE_WORDS_INVALID'); window.dispatchEvent(new Event('private-words-changed')); setState('saved'); }
    catch { setState('failed'); }
  };
  return <>
    <div className="dialog__body private-words">
      <p className="mono">{path}</p>
      {(['words', 'phrases', 'allow'] as const).map(key => <div key={key}><label htmlFor={`${id}-${key}`}>{P[key]}</label>
        <textarea id={`${id}-${key}`} rows={3} value={draft[key]} disabled={state === 'loading'} onChange={event => { setDraft(previous => ({ ...previous, [key]: event.target.value })); setState('ready'); }} />
      </div>)}
      <label>{P.test}<input value={test} onChange={event => setTest(event.target.value)} /></label>
      {test && <p role="status">{privateTextMatcher({ ...rules, patterns })(test) ? P.matched : P.clear}</p>}
      {state === 'saved' && <p role="status">{P.saved}</p>}
      {state === 'failed' && <p role="alert">{P.failed}</p>}
    </div>
    <div className="dialog__foot"><button type="button" className="btn btn--primary" disabled={state === 'loading' || state === 'saving' || !path} onClick={() => void save()}>{P.save}</button></div>
  </>;
}
