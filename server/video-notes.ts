import type { ArtifactStore } from './artifacts';
import { PageNotesError } from './page-notes';
import type { VideoBeat, VideoNoteAnchor } from '../shared/page-notes';
import { parseVtt } from '../shared/video-timing';

/** Read only JSON timing data, never execute an original page's scripts. */
export function timingOf(html: string): VideoBeat[] {
  const script = /<script\b(?=[^>]*\sid\s*=\s*["']timing["'])[^>]*>([\s\S]*?)<\/script\s*>/i.exec(html);
  if (!script || script[1].length > 512 * 1024) return [];
  try {
    const parsed = JSON.parse(script[1]);
    const rows = Array.isArray(parsed) ? parsed : parsed.beats;
    if (!Array.isArray(rows) || rows.length > 5000) return [];
    const beats: VideoBeat[] = rows.map(row => ({ id: row.id, chapter: row.chapter ?? null, start: row.start, speech_end: row.speech_end, end: row.end }));
    if (beats.some((b, i) => typeof b.id !== 'string' || !b.id || b.id.length > 200 || (b.chapter !== null && (typeof b.chapter !== 'string' || b.chapter.length > 200))
      || ![b.start, b.speech_end, b.end].every(Number.isFinite) || b.start < 0 || b.speech_end < b.start || b.end < b.speech_end || b.end <= b.start
      || (i > 0 && b.start < beats[i - 1].end))) return [];
    return beats;
  } catch { return []; }
}

/** All context comes from the exact saved bundle; no client-supplied beat, scene or captions survive. */
export function videoAnchor(store: ArtifactStore, id: string, revision: string, input: VideoNoteAnchor): VideoNoteAnchor {
  const detail = store.detail(id, revision), row = store.revision(id, revision);
  const block = detail.document?.blocks.find(b => b.type === 'video' && b.id === input.blockId);
  if (!block || block.type !== 'video' || block.src !== input.src) throw new PageNotesError('NOTE_VIDEO_NOT_FOUND', 400);
  if (!row.files.some(file => file.path === block.src)) throw new PageNotesError('NOTE_VIDEO_NOT_FOUND', 400);
  const read = (path: string, max: number) => {
    const file = row.files.find(f => f.path === path);
    if (!file || file.size > max) return '';
    try { return store.content(id, revision, path).bytes.toString('utf8'); } catch { return ''; }
  };
  const entry = detail.document?.source?.entry ?? row.manifest.entry;
  const beats = entry ? timingOf(read(entry, 2 * 1024 * 1024)) : [];
  // The authored duration wins. Older recordings can supply their browser's measured duration.
  const duration = block.duration ?? (beats.length ? beats[beats.length - 1].end : input.duration);
  if (!Number.isFinite(input.time) || input.time < 0 || !duration || input.time > duration) throw new PageNotesError('NOTE_VIDEO_TIME_INVALID', 400);
  const at = beats.findIndex(b => b.start <= input.time && input.time < b.end);
  const beat = beats[at] ?? null;
  const track = block.captions.find(c => c.default) ?? block.captions[0];
  const cues = track ? parseVtt(read(track.src, 512 * 1024)) ?? [] : [];
  const inBeat = (b: VideoBeat | undefined) => b ? cues.filter(c => c.start < b.end && c.end > b.start) : [];
  const scene = [...(block.scenes ?? [])].reverse().find(s => s.start <= input.time && (s.end === undefined || input.time < s.end));
  return {
    blockId: block.id, src: block.src, time: input.time, duration, frame: input.frame ?? null,
    beat, captions: beat ? { before: inBeat(beats[at - 1]), current: inBeat(beat), after: inBeat(beats[at + 1]) }
      : { before: [], current: cues.filter(c => c.start <= input.time && input.time < c.end), after: [] },
    scene: scene ? { id: scene.id, title: scene.title } : null,
    ...(input.correctionRound ? { correctionRound: input.correctionRound } : {}),
  };
}
