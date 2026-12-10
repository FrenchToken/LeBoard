import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Mic, Square } from 'lucide-react';
import { useI18n } from '../i18n';
import { appendDictation, dictationLocale, speechRecognition } from '../lib/voiceDictation';

export function NoteDictation({ value, onChange, limit, disabled, flushRef }: {
  value: string; onChange: (text: string) => void; limit: number; disabled: boolean;
  flushRef?: MutableRefObject<(() => Promise<string>) | null>;
}) {
  const { locale, t } = useI18n(), D = t.pageNotes.dictation;
  const SpeechRecognition = speechRecognition();
  const recognition = useRef<InstanceType<NonNullable<typeof SpeechRecognition>> | null>(null);
  const current = useRef({ value, onChange, disabled });
  current.current = { value, onChange, disabled };
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const stoppingRef = useRef(false);
  const flushingRef = useRef(false);
  const endWaitersRef = useRef<Array<() => void>>([]);
  const [recording, setRecording] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = () => {
      const speech = recognition.current;
      if (!speech) return Promise.resolve(latestValueRef.current);
      flushingRef.current = true;
      return new Promise<string>(resolve => {
        let done = false;
        const settle = () => {
          if (done) return;
          done = true;
          flushingRef.current = false;
          window.clearTimeout(timer);
          resolve(latestValueRef.current);
        };
        const timer = window.setTimeout(settle, 800);
        endWaitersRef.current.push(settle);
        if (!stoppingRef.current) {
          stoppingRef.current = true;
          setStopping(true);
          try { speech.stop(); } catch { settle(); }
        }
      });
    };
    return () => { flushRef.current = null; };
  }, [flushRef]);
  useEffect(() => () => {
    const speech = recognition.current;
    if (speech) {
      speech.onresult = speech.onerror = speech.onend = null;
      speech.abort();
      recognition.current = null;
    }
    stoppingRef.current = false;
    flushingRef.current = false;
    for (const resolve of endWaitersRef.current.splice(0)) resolve();
  }, []);
  if (!SpeechRecognition) return null;
  const toggle = () => {
    if (recognition.current) {
      stoppingRef.current = true;
      setStopping(true);
      recognition.current.stop();
      return;
    }
    setError(false);
    const finish = () => {
      recognition.current = null;
      stoppingRef.current = false;
      setRecording(false);
      setStopping(false);
      for (const resolve of endWaitersRef.current.splice(0)) resolve();
    };
    try {
      const speech = new SpeechRecognition();
      recognition.current = speech;
      stoppingRef.current = false;
      speech.lang = dictationLocale(locale, navigator.languages);
      speech.onresult = event => {
        const words = Array.from(event.results, result => result[0]?.transcript ?? '').join(' ');
        const draft = current.current;
        if (!draft.disabled || flushingRef.current) {
          const next = appendDictation(latestValueRef.current, words, limit);
          latestValueRef.current = next;
          draft.onChange(next);
        }
      };
      speech.onerror = event => { if (event.error !== 'aborted') setError(true); };
      speech.onend = finish;
      speech.start();
      setRecording(true);
    } catch { finish(); setError(true); }
  };
  const label = recording ? D.stop : D.start;
  const Icon = recording ? Square : Mic;
  return <>
    <button type="button" className="note-dictation" aria-label={label} title={label} aria-pressed={recording}
      disabled={disabled || stopping} onClick={toggle}><Icon size={16} aria-hidden="true" /></button>
    <span role="status" className="note-dictation__status">{error ? D.failed : recording ? D.listening : ''}</span>
  </>;
}
