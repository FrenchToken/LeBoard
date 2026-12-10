import type { AgentsReplay, TeamNode, TeamState } from '../../shared/agents-team';

export interface ReplayNode { node: TeamNode; state: TeamState; elapsedMs: number; visible: boolean; cards: number }
/** Union of recorded turns. Overlapping provider and Board records never double the ring. */
export function recordedDuration(replay: AgentsReplay, sessionId: string, at: number): number {
  const intervals = replay.spans.filter(s => s.sessionId === sessionId && s.kind === 'turn').map(s => [Math.max(Date.parse(replay.from), Date.parse(s.startedAt)), Math.min(at, Date.parse(s.endedAt))])
    .filter(([start, end]) => end > start).sort((a,b) => a[0] - b[0]);
  let total = 0, end = -Infinity;
  for (const [start, finish] of intervals) { total += Math.max(0, finish - Math.max(start, end)); end = Math.max(end, finish); }
  return total;
}
export function replayFrame(nodes: TeamNode[], replay: AgentsReplay, at: number, live: boolean): ReplayNode[] {
  return nodes.map(node => {
    const spans = replay.spans.filter(s => s.sessionId === node.sessionId), events = replay.events.filter(e => e.sessionId === node.sessionId);
    const before = events.filter(e => Date.parse(e.at) <= at);
    const first = Math.min(...spans.map(s => Date.parse(s.startedAt)), ...events.map(e => Date.parse(e.at)));
    const active = spans.some(s => s.kind === 'turn' && Date.parse(s.startedAt) <= at && Date.parse(s.endedAt) > at);
    const asked = new Set(before.filter(e => e.kind === 'card').map(e => e.cardId));
    before.filter(e => e.kind === 'answer').forEach(e => asked.delete(e.cardId));
    let state: TeamState = 'ready';
    const last = before.filter(e => e.kind === 'failure' || e.kind === 'finish' || e.kind === 'created').at(-1);
    if (last?.kind === 'failure') state = 'failed';
    if (last?.kind === 'finish' && last.source === 'Assignment') state = 'finished';
    if (active) state = 'working'; else if (asked.size) state = 'waiting';
    return { node, state: live ? node.presence.state : state, elapsedMs: recordedDuration(replay, node.sessionId, at), visible: live || Boolean(node.mainId) || !Number.isFinite(first) || first <= at, cards: live ? node.cardIds.length : asked.size };
  });
}
