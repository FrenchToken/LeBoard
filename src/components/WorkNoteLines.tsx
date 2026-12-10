import { useState } from 'react';
import type { Note } from '../../shared/notes';
import { api } from '../api';
import { useResource } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import { isObserver } from '../lib/uiTelemetry';
import { Link, paths } from '../router';
import '../styles/work-board.css';
import { useI18n } from '../i18n';

/** Source text remains in the editor. The server stores a separate, durable line link. */
export function WorkNoteLines({ note, flush, collapsed = false }: { note: Note; flush: () => Promise<Note | null>; collapsed?: boolean }) {
  const { t } = useI18n();
  const resource = useResource(`note-work:${note.id}:${note.revision}`, (_, signal) => api.workBoard({}, signal));
  const [failure, setFailure] = useState(false), [busy, setBusy] = useState(false);
  async function make(line: number) {
    if (busy || isObserver()) return; setBusy(true); setFailure(false);
    try {
      const saved = await flush(); if (!saved) return;
      await api.workBoardTodo({ action: 'note-line', requestId: requestId(), noteId: saved.id, expectedRevision: saved.revision, line });
      resource.reload();
    } catch { setFailure(true); } finally { setBusy(false); }
  }
  // Owner, 7 Nov: the note's lines copied under the editor were noise. Only lines already linked to a to-do show,
  // as one quiet line each; a line becomes a to-do by typing "- [ ]" in the note.
  const linked = (resource.data?.rows ?? []).filter(row => row.noteLine?.noteId === note.id);
  void make;
  if (!linked.length && !failure) return null;
  const rows = <>
    {linked.map(row => <div className="work-note-line" key={row.id}><span>{row.title}</span>
      <Link to={paths.workBoard()}>{row.kind === 'agent' ? `Assigned to ${row.owner?.name ?? 'agent'}` : row.state === 'done' ? 'Done' : 'On the work board'}</Link></div>)}
    {failure && <p role="alert">Could not create this to-do. Save the note and try again.</p>}
  </>;
  return <section className="work-note-lines" aria-label={t.notes.linkedTodos(linked.length)}>
    {collapsed ? <details><summary>{t.notes.linkedTodos(linked.length)}</summary>{rows}</details> : rows}
  </section>;
}
