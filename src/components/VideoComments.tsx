import { useState } from 'react';
import type { VideoNoteAnchor } from '../../shared/page-notes';
import { clock } from '../../shared/video-timing';
import { useI18n } from '../i18n';
import type { PageNotesState } from './PageNotes';
import { NoteThread } from './PageNotes';

/** Kept and sent comments share one timestamp thread. A correction never rewrites its original anchor. */
export function VideoComments({ state, blockId, duration, onSeek, draft, onClose }: {
  state: PageNotesState; blockId: string; duration: number | null; onSeek: (time: number) => void;
  draft: VideoNoteAnchor | null; onClose: () => void;
}) {
  const { t } = useI18n();
  const notes = state.roots.filter(note => note.anchor?.video?.blockId === blockId && state.place.store === 'artifact' && note.revision === state.place.revision);
  const lanes: number[] = [];
  const marks = [...notes].sort((a,b) => a.anchor!.video!.time-b.anchor!.video!.time).map(note => {
    const left=duration?Math.min(100,note.anchor!.video!.time/duration*100):0;
    let lane=lanes.findIndex(previous=>left-previous>=20);
    if(lane<0)lane=lanes.length;
    lanes[lane]=left;
    return {note,left,lane};
  });
  return <div className="video-comments" data-note-skip>
    {notes.length > 0 && <div className="video-comments__timeline" role="group" aria-label={t.pageNotes.timeline} style={{ height: Math.max(40, lanes.length * 34) }}>
      {marks.map(({note,left,lane}) => <button key={note.id} type="button" className="video-comments__mark"
        style={{ left: `${left}%`, bottom: lane * 34 - 15 }}
        aria-label={t.pageNotes.videoAt(clock(note.anchor!.video!.time))} title={t.pageNotes.videoAt(clock(note.anchor!.video!.time))}
        onClick={() => { onSeek(note.anchor!.video!.time); state.setActive(note.id); }}>{clock(note.anchor!.video!.time)}</button>)}
    </div>}
    {draft && <VideoComposer key={`${draft.time}-${draft.src}`} state={state} draft={draft} onClose={onClose} />}
    {notes.map(note => <section key={note.id} className="video-comments__thread">
      {note.anchor?.video?.correctionRound && <p className="video-comments__correction">{t.pageNotes.correctionAt(note.anchor.video.correctionRound, clock(note.anchor.video.time))}</p>}
      <NoteThread note={note} replies={state.notes.filter(reply => reply.replyTo === note.id)} state={state} />
    </section>)}
  </div>;
}

function VideoComposer({ state, draft, onClose }: { state: PageNotesState; draft: VideoNoteAnchor; onClose: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const save = async (askAgent: boolean) => {
    if (busy || !text.trim()) return;
    setBusy(true); setError(false);
    try { const note = await state.add({ kind: 'comment', text, video: draft, askAgent }); state.setActive(note.id); onClose(); }
    catch { setError(true); } finally { setBusy(false); }
  };
  return <div className="note-card note-card--draft video-comments__composer">
    <p>{t.pageNotes.commentAt(clock(draft.time))}</p>
    {draft.frame ? <img src={draft.frame} alt={t.pageNotes.videoAt(clock(draft.time))} className="video-comments__frame" /> : <p className="muted">{t.pageNotes.frameUnavailable}</p>}
    <div className="note-composer">
      <textarea autoFocus rows={3} placeholder={t.pageNotes.placeholder} aria-label={t.pageNotes.placeholder} value={text} onChange={e => setText(e.target.value)} />
      <div className="note-composer__row">
        <button className="note-composer__cancel" type="button" disabled={busy} onClick={onClose}>{t.pageNotes.cancel}</button>
        <button type="button" className="note-composer__cancel" disabled={busy || !text.trim()} onClick={() => void save(false)}>{t.pageNotes.keepLater}</button>
        <button type="button" className="note-composer__send" disabled={busy || !text.trim()} onClick={() => void save(true)}>{t.pageNotes.sendComment}</button>
      </div>
      {error && <p role="alert">{t.pageNotes.saveFailed}</p>}
    </div>
  </div>;
}
