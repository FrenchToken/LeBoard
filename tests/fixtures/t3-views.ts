// Thread views for the read-only T3 timeline screen (#530, slice 2b): the bench and the tests draw the screen from
// these, through a fake route, never from a live T3 Code or the live data folder.
// - `realView`: the real T3 Code 0.1.3 recording (`t3-real-0.1.3.json`), up to its approval request.
// - `syntheticView`: the synthetic settled turn (`t3-engine-turn.ts`): a « Worked for » fold, a failed command.
// - `streamingViews`: the synthetic turn cut after each streamed assistant text, then settled.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { projectT3Timeline, reduceT3Stream, type T3ThreadStreamItem } from '../../server/t3-engine';
import type { T3ThreadView } from '../../shared/t3-chat';
import { THREAD_ID as SYNTHETIC_THREAD_ID, recordedTurn } from './t3-engine-turn';

interface Frame { dir: 'in' | 'out'; frame: { _tag: string; id?: string; requestId?: string; tag?: string; values?: unknown[]; payload?: { threadId?: string } } }

function realStream(): { threadId: string; items: T3ThreadStreamItem[] } {
  const recording = JSON.parse(readFileSync(resolve(import.meta.dirname, 't3-real-0.1.3.json'), 'utf8')) as { frames: Frame[] };
  const subscribe = recording.frames.find(entry => entry.dir === 'out' && entry.frame.tag === 'orchestration.subscribeThread')!;
  const items = recording.frames
    .filter(entry => entry.dir === 'in' && entry.frame._tag === 'Chunk' && entry.frame.requestId === subscribe.frame.id)
    .flatMap(entry => entry.frame.values as T3ThreadStreamItem[]);
  return { threadId: subscribe.frame.payload!.threadId!, items };
}

const connected = (threadId: string, items: T3ThreadStreamItem[]): T3ThreadView =>
  ({ threadId, engine: { state: 'connected' }, timeline: projectT3Timeline(reduceT3Stream(threadId, items)) });

export const REAL_THREAD_ID = realStream().threadId;
export { SYNTHETIC_THREAD_ID };

export function realView(): T3ThreadView {
  const { threadId, items } = realStream();
  return connected(threadId, items);
}

export function syntheticView(): T3ThreadView {
  return connected(SYNTHETIC_THREAD_ID, recordedTurn());
}

/** One view per streamed assistant text (`message.updated` with `streaming: true`), then the settled turn. */
export function streamingViews(): T3ThreadView[] {
  const items = recordedTurn();
  const cuts = items.flatMap((item, index) => {
    const event = item.kind === 'event' ? (item as { event: { type: string; payload: { streaming?: boolean } } }).event : null;
    return event?.type === 'message.updated' && event.payload.streaming === true ? [index + 1] : [];
  });
  return [...cuts.map(cut => connected(SYNTHETIC_THREAD_ID, items.slice(0, cut))), syntheticView()];
}
