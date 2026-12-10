import { useEffect, useRef, useState } from 'react';
import { VOTE_CHIP_PREVIEW_MAX, VOTE_WORD_MAX, type OutputVote as OutputVoteRecord, type OutputVoteCounts, type VoteKind, type VoteValue } from '../../shared/output-votes';
import { NoteDictation } from './NoteDictation';
import { api } from '../api';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import '../styles/output-vote.css';

export interface OutputVoteProps {
  kind: VoteKind;
  id: string;
  version: string;
  /** Compact inline layout (e.g. inside the Inbox card action strip). */
  compact?: boolean;
}

const EMPTY_COUNTS: OutputVoteCounts = { up: 0, down: 0 };

const BOTTOM_BLOCKERS = [
  '.inbox-workspace > .inbox-actions',
  '.reader-side-slot[data-mode="deck"] > .reader-side-slot__side',
];

/**
 * Scroll only as much as needed to keep the opened word field and Save button
 * inside the viewport and clear of sticky/fixed bottom bars or the assistant bubble.
 * Never scrolls window when a scrollable ancestor (e.g. desktop Inbox column) already fits it.
 */
function keepFormInView(formEl: HTMLElement) {
  const measureSafeBottom = (rect: DOMRect, containerBottom: number) => {
    let safe = Math.min(window.innerHeight, containerBottom) - 12;
    for (const sel of BOTTOM_BLOCKERS) {
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (s.display !== 'none' && s.visibility !== 'hidden' && r.height > 0 && r.width > 0
          && r.top < window.innerHeight && r.bottom >= window.innerHeight - 4) {
          safe = Math.min(safe, r.top - 12);
        }
      }
    }
    const bubble = document.querySelector<HTMLElement>('.cbubble');
    if (bubble) {
      const s = getComputedStyle(bubble);
      const r = bubble.getBoundingClientRect();
      if (s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0
        && r.top > window.innerHeight * 0.5 && rect.right > r.left - 8 && rect.left < r.right + 8) {
        safe = Math.min(safe, r.top - 12);
      }
    }
    return safe;
  };

  let node = formEl.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const s = getComputedStyle(node);
    const scrollable = (s.overflowY === 'auto' || s.overflowY === 'scroll' || s.overflowY === 'overlay')
      && node.scrollHeight > node.clientHeight + 1;
    if (scrollable) {
      const rect = formEl.getBoundingClientRect();
      const cRect = node.getBoundingClientRect();
      const safeBottom = measureSafeBottom(rect, cRect.bottom);
      const safeTop = Math.max(0, cRect.top) + 12;
      if (rect.bottom > safeBottom) node.scrollTop += Math.ceil(rect.bottom - safeBottom);
      else if (rect.top < safeTop) node.scrollTop -= Math.ceil(safeTop - rect.top);
    }
    node = node.parentElement;
  }

  const rect = formEl.getBoundingClientRect();
  const safeBottom = measureSafeBottom(rect, window.innerHeight);
  if (rect.bottom > safeBottom) window.scrollBy(0, Math.ceil(rect.bottom - safeBottom));
  else if (rect.top < 12) window.scrollBy(0, -Math.ceil(12 - rect.top));
}

/**
 * #605: 👍 / 👎 + one word (≤ 40 chars) on any output.
 * Clicking 👍 or 👎 saves at once and opens a one-word field (Enter saves).
 * Reloading shows e.g. « 👍 concret ». An observer sees counts only and cannot vote.
 */
export function OutputVote({ kind, id, version, compact = false }: OutputVoteProps) {
  const { t } = useI18n();
  const E = t.pageEnd;
  const observerClient = isObserver();
  const [observerServer, setObserverServer] = useState(false);
  const observer = observerClient || observerServer;
  const [vote, setVote] = useState<OutputVoteRecord | null>(null);
  const [counts, setCounts] = useState<OutputVoteCounts>(EMPTY_COUNTS);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const upBtnRef = useRef<HTMLButtonElement>(null);
  const downBtnRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const restoreFocusRef = useRef<VoteValue | null>(null);
  const pendingVoteRef = useRef<VoteValue | null>(null);
  const inFlightRef = useRef<Promise<unknown> | null>(null);
  const savingRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const flushDictationRef = useRef<(() => Promise<string>) | null>(null);
  const keyRef = useRef(`${kind}|${id}|${version}`);
  keyRef.current = `${kind}|${id}|${version}`;

  useEffect(() => {
    const controller = new AbortController();
    setVote(null);
    setCounts(EMPTY_COUNTS);
    setEditing(false);
    setDraft('');
    setError(false);
    restoreFocusRef.current = null;
    pendingVoteRef.current = null;
    inFlightRef.current = null;
    savingRef.current = false;
    void api.votes({ kind, id, version }, controller.signal)
      .then(res => {
        if (controller.signal.aborted) return;
        setObserverServer(res.observer);
        setCounts(res.counts);
        setVote(res.vote);
        setDraft(res.vote?.word ?? '');
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [kind, id, version]);

  useEffect(() => {
    if (editing) {
      if (inputRef.current && !formRef.current?.contains(document.activeElement)) {
        inputRef.current.focus({ preventScroll: true });
      }
      return;
    }
    if (!busy && restoreFocusRef.current) {
      const target = restoreFocusRef.current === 'down' ? downBtnRef.current : upBtnRef.current;
      restoreFocusRef.current = null;
      target?.focus({ preventScroll: true });
    }
  }, [editing, busy]);

  useEffect(() => {
    if (!editing) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      if (formRef.current) keepFormInView(formRef.current);
      raf2 = requestAnimationFrame(() => {
        if (formRef.current) keepFormInView(formRef.current);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [editing, Boolean(vote)]);

  if (observer) {
    return (
      <div className={`ovote ovote--observer${compact ? ' ovote--compact' : ''}`} role="group" aria-label={E.voteGroup}
        data-ovote-kind={kind} data-ovote-id={id} data-ovote-version={version}>
        <span className="ovote__counts" aria-label={E.voteCounts(counts.up, counts.down)}>
          <span data-vote-count="up">👍 {counts.up}</span>
          <span data-vote-count="down">👎 {counts.down}</span>
        </span>
      </div>
    );
  }

  const persist = async (nextVote: VoteValue | null, nextWord: string) => {
    const expectedKey = `${kind}|${id}|${version}`;
    setBusy(true);
    setError(false);
    const req = api.voteOutput({ kind, id, version, vote: nextVote, word: nextWord.trim().slice(0, VOTE_WORD_MAX) });
    inFlightRef.current = req;
    try {
      const res = await req;
      if (keyRef.current !== expectedKey) return null;
      setObserverServer(res.observer);
      setCounts(res.counts);
      setVote(res.vote);
      return res;
    } catch {
      if (keyRef.current === expectedKey) setError(true);
      return null;
    } finally {
      if (inFlightRef.current === req) inFlightRef.current = null;
      if (keyRef.current === expectedKey) {
        if (!savingRef.current) pendingVoteRef.current = null;
        setBusy(false);
      }
    }
  };

  const pick = async (value: VoteValue) => {
    if (busy) return;
    if (vote?.vote === value) {
      if (editing) {
        restoreFocusRef.current = value;
        setEditing(false);
        return;
      }
      setDraft(vote.word);
      setEditing(true);
      return;
    }
    pendingVoteRef.current = value;
    setDraft('');
    setEditing(true);
    await persist(value, '');
  };

  const saveWord = async () => {
    if (savingRef.current) return;
    const expectedKey = `${kind}|${id}|${version}`;
    const activeVote = pendingVoteRef.current ?? vote?.vote;
    if (!activeVote) return;
    savingRef.current = true;
    try {
      if (flushDictationRef.current) {
        const flushed = await flushDictationRef.current();
        if (keyRef.current !== expectedKey) return;
        draftRef.current = flushed;
        setDraft(flushed);
      }
      if (inFlightRef.current) await inFlightRef.current.catch(() => undefined);
      if (keyRef.current !== expectedKey) return;
      const res = await persist(activeVote, draftRef.current);
      if (res) {
        restoreFocusRef.current = res.vote?.vote ?? activeVote;
        setDraft(res.vote?.word ?? '');
        setEditing(false);
      }
    } finally {
      savingRef.current = false;
      pendingVoteRef.current = null;
    }
  };

  const clearVote = async () => {
    if (busy || savingRef.current) return;
    const res = await persist(null, '');
    if (res) {
      restoreFocusRef.current = 'up';
      setDraft('');
      setEditing(false);
    }
  };

  const labelOf = (value: VoteValue) => {
    const thumb = value === 'up' ? '👍' : '👎';
    if (vote?.vote === value && vote.word && !editing) {
      const singleLine = vote.word.replace(/\s+/g, ' ').trim();
      const preview = singleLine.length > VOTE_CHIP_PREVIEW_MAX
        ? `${singleLine.slice(0, VOTE_CHIP_PREVIEW_MAX - 1).trimEnd()}…`
        : singleLine;
      return `${thumb} ${preview}`;
    }
    return thumb;
  };

  return (
    <div className={`ovote${compact ? ' ovote--compact' : ''}`} role="group" aria-label={E.voteGroup}
      data-ovote-kind={kind} data-ovote-id={id} data-ovote-version={version}>
      <button ref={upBtnRef} type="button" className={`ovote__btn${vote?.vote === 'up' ? ' is-on' : ''}`}
        data-vote="up" aria-pressed={vote?.vote === 'up'} aria-label={vote?.vote === 'up' && vote.word ? `${E.voteUp}: ${vote.word}` : E.voteUp}
        title={vote?.vote === 'up' && vote.word ? vote.word : undefined}
        disabled={busy} onClick={() => void pick('up')}>
        <span className="ovote__word">{labelOf('up')}</span>
      </button>
      <button ref={downBtnRef} type="button" className={`ovote__btn${vote?.vote === 'down' ? ' is-on' : ''}`}
        data-vote="down" aria-pressed={vote?.vote === 'down'} aria-label={vote?.vote === 'down' && vote.word ? `${E.voteDown}: ${vote.word}` : E.voteDown}
        title={vote?.vote === 'down' && vote.word ? vote.word : undefined}
        disabled={busy} onClick={() => void pick('down')}>
        <span className="ovote__word">{labelOf('down')}</span>
      </button>
      {editing && (
        <form ref={formRef} className="ovote__form"
          onSubmit={event => { event.preventDefault(); void saveWord(); }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              restoreFocusRef.current = pendingVoteRef.current ?? vote?.vote ?? 'up';
              setEditing(false);
            }
          }}>
          <textarea
            ref={inputRef}
            className="ovote__input"
            rows={draft.includes('\n') || draft.length > 90 ? 3 : 2}
            value={draft}
            maxLength={VOTE_WORD_MAX}
            placeholder={E.voteWord}
            aria-label={E.voteWordLabel}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void saveWord();
              }
            }}
          />
          <div className="ovote__form-actions">
            <button type="submit" className="ovote__save" disabled={busy && !pendingVoteRef.current}>{E.save}</button>
            {vote && <button type="button" className="ovote__clear" disabled={busy} onClick={() => void clearVote()}>{E.voteClear}</button>}
            <NoteDictation value={draft} onChange={setDraft} limit={VOTE_WORD_MAX} disabled={busy} flushRef={flushDictationRef} />
            {draft.length > 200 && (
              <span className="ovote__counter" aria-live="polite">{draft.length}/{VOTE_WORD_MAX}</span>
            )}
          </div>
        </form>
      )}
      {error && <p className="ovote__error" role="alert">{E.failed}</p>}
    </div>
  );
}
