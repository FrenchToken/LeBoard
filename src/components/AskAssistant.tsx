import { ASSISTANT_PANEL } from '../lib/features';
import { useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import type { CompanionContextRef } from '../../shared/companion';
import { useI18n } from '../i18n';
import { NEW_CHAT, companionStore, useCompanion } from '../state/companion';
import { sameSubject } from '../lib/pageContext';
import { ASSISTANT, setRecipient } from '../lib/personalAgents';

/*
 * "Ask the assistant" for a document, a course or one question: the existing
 * board assistant, with this as its subject and the composer focused. Nothing
 * is sent, no draft answer is attached and no model starts until you write and
 * send. When the assistant already has another subject, it stays until you
 * choose to switch.
 */

export function AskAssistant({ subject, label, text, title, className = 'btn btn--secondary btn--sm' }: {
  subject: CompanionContextRef; label: string; text: string; title: string; className?: string;
}) {
  if (!ASSISTANT_PANEL) return null;
  const { t } = useI18n();
  const r = t.artifacts.reader;
  const state = useCompanion();
  const draft = state.drafts[state.activeId ?? NEW_CHAT];
  const pinned = draft?.subject ?? null;
  const [asking, setAsking] = useState(false);
  const other = pinned && !sameSubject(pinned, subject) ? pinned : null;
  const pinnedLabel = other ? draft?.subjectLabel ?? `${t.companion.attach.kindTitle[other.kind]} ${other.id}` : '';

  function ask() {
    if (other) { setAsking(true); return; }
    companionStore.askAbout(subject, label);
  }

  return (
    <span className="ask-assist">
      <button type="button" className={className} title={title} aria-expanded={other ? asking : undefined} onClick={ask}>
        <MessagesSquare size={14} aria-hidden="true" />{text}
      </button>
      {asking && other && (
        <span className="ask-assist__confirm" role="group" aria-label={r.keepSubject(pinnedLabel)}>
          <span className="ask-assist__text">{r.keepSubject(pinnedLabel)}</span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setAsking(false); companionStore.askAbout(subject, label); }}>{r.switchSubject}</button>
          <button type="button" className="btn btn--ghost btn--sm" autoFocus
            onClick={() => { setAsking(false); setRecipient(ASSISTANT); companionStore.setOpen(true); companionStore.focusComposer(); }}>{r.keepIt}</button>
        </span>
      )}
    </span>
  );
}
