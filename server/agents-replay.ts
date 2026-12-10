import type { DatabaseSync } from 'node:sqlite';
import type { AgentMessage } from '../shared/contracts';
import type { InputRequest } from '../shared/attention';
import type { AgentsReplay, AgentEvent, AgentSpan, AgentWait } from '../shared/agents-team';
import { agentDisplayText } from '../shared/agents-team';
import type { NativeChatTurn } from '../shared/native-chat';
import type { PersonalAgentRun } from '../shared/personal-agents';
import type { WorkAssignment } from '../shared/work';

const LIMIT = 2000;
/** Bounded stored evidence only. Reading this projection never scans transcripts or starts work. */
export function readAgentsReplay(db: DatabaseSync, ids: Set<string>, from: string, to: string,
  cards: InputRequest[], assignments: WorkAssignment[], messages: AgentMessage[]): AgentsReplay {
  const spans: AgentSpan[] = [], events: AgentEvent[] = [], waits: AgentWait[] = [];
  let truncated = false;
  const inside = (at: string) => at >= from && at <= to;
  const table = (name: string) => Boolean(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name));
  const event = (item: AgentEvent) => { if (ids.has(item.sessionId) && inside(item.at)) events.push(item); };
  const span = (item: AgentSpan) => {
    if (ids.has(item.sessionId) && Number.isFinite(Date.parse(item.startedAt)) && Number.isFinite(Date.parse(item.endedAt)) && item.startedAt <= item.endedAt && item.startedAt <= to && item.endedAt >= from) spans.push(item);
  };
  const read = <T>(name: string, start: string, end: string): T[] => {
    if (!table(name)) return [];
    const rows = db.prepare(`SELECT payload FROM ${name} WHERE json_extract(payload,'$.${start}')<=? AND (json_extract(payload,'$.${end}') IS NULL OR json_extract(payload,'$.${end}')>=?) ORDER BY json_extract(payload,'$.${start}') DESC LIMIT ?`).all(to, from, LIMIT + 1) as { payload: string }[];
    if (rows.length > LIMIT) truncated = true;
    return rows.slice(0, LIMIT).map(row => JSON.parse(row.payload));
  };
  for (const run of read<NativeChatTurn>('native_chat_turns', 'startedAt', 'finishedAt')) {
    // An unclosed historical row is not proof that a turn ran until now.
    if (run.finishedAt) span({ id: run.id, sessionId: run.sessionId, startedAt: run.startedAt, endedAt: run.finishedAt, kind: 'turn', label: 'Recorded conversation turn', source: 'Board native turn' });
    if (run.finishedAt) event({ id: `turn:${run.id}`, sessionId: run.sessionId, at: run.finishedAt, kind: run.status === 'failed' || run.status === 'uncertain' ? 'failure' : 'finish', label: run.status === 'completed' ? 'Reply finished' : run.status === 'interrupted' ? 'Turn interrupted' : 'Turn failed or needs checking', source: 'Board native turn' });
  }
  for (const run of read<PersonalAgentRun>('personal_agent_runs', 'startedAt', 'finishedAt')) {
    if (!run.finishedAt) continue;
    const sessionId = `claude:${run.nativeId}`;
    span({ id: run.id, sessionId, startedAt: run.startedAt, endedAt: run.finishedAt, kind: 'turn', label: 'Recorded role turn', source: 'Role run' });
    event({ id: `role:${run.id}`, sessionId, at: run.finishedAt, kind: run.error && run.status !== 'completed' ? 'failure' : 'finish', label: run.status === 'completed' ? 'Reply finished' : 'Role turn ended; check its outcome', source: 'Role run' });
  }
  if (table('diagnostic_events')) {
    const rows = db.prepare('SELECT * FROM diagnostic_events WHERE at>=? AND at<=? ORDER BY at DESC LIMIT ?').all(from, to, LIMIT + 1) as { id: string; session_id: string; at: string; kind: string; duration_ms: number | null }[];
    if (rows.length > LIMIT) truncated = true;
    for (const row of rows.slice(0, LIMIT)) {
      if (row.kind === 'finish' && row.duration_ms !== null && row.duration_ms >= 0 && Number.isFinite(row.duration_ms)) {
        const start = new Date(Date.parse(row.at) - row.duration_ms).toISOString();
        // Prefer the Board turn when the provider diagnostic describes the same interval.
        if (!spans.some(s => s.sessionId === row.session_id && s.kind === 'turn' && s.startedAt <= row.at && s.endedAt >= start)) span({ id: row.id, sessionId: row.session_id, startedAt: start, endedAt: row.at, kind: 'turn', label: 'Provider-reported turn', source: 'Provider diagnostic' });
      }
      if (row.kind === 'error') event({ id: row.id, sessionId: row.session_id, at: row.at, kind: 'failure', label: 'Provider error observed; recovery may follow', source: 'Provider diagnostic' });
    }
  }
  for (const a of assignments) {
    const endedAt = a.endedAt ?? to;
    span({ id: a.id, sessionId: a.sessionId, startedAt: a.createdAt, endedAt, kind: 'declared', label: agentDisplayText(a.ticket.title, 'Assigned work'), source: 'Assignment; not measured work' });
    event({ id: `assignment:${a.id}`, sessionId: a.sessionId, at: a.createdAt, kind: 'created', label: 'Assignment started', source: 'Assignment; session creation time is not recorded' });
    if (a.endedAt) {
      if (a.endReason === 'completed') event({ id: `done:${a.id}`, sessionId: a.sessionId, at: a.endedAt, kind: 'finish', label: 'Task completed', source: 'Assignment' });
      if (a.result?.prs.length) event({ id: `pr:${a.id}`, sessionId: a.sessionId, at: a.endedAt, kind: 'pr', label: `${a.result.prs.length} pull request${a.result.prs.length === 1 ? '' : 's'} reported`, source: 'Assignment; opening time is not recorded' });
    }
  }
  if (table('work_wait_declarations')) {
    const rows = db.prepare('SELECT session_id,waits_on,started_at,ended_at FROM work_wait_declarations WHERE started_at<=? AND (ended_at IS NULL OR ended_at>=?) ORDER BY started_at DESC LIMIT ?').all(to, from, LIMIT + 1) as { session_id: string; waits_on: string | null; started_at: string; ended_at: string | null }[];
    if (rows.length > LIMIT) truncated = true;
    for (const row of rows.slice(0, LIMIT)) {
      const target = row.waits_on ? JSON.parse(row.waits_on) as { sessionId?: string } : null;
      if (target?.sessionId && ids.has(row.session_id) && ids.has(target.sessionId)) waits.push({ sessionId: row.session_id, targetId: target.sessionId, startedAt: row.started_at, endedAt: row.ended_at });
    }
  }
  for (const card of cards) {
    if (card.disposition?.deletedAt) continue;
    const base = { sessionId: card.asker.sessionId, source: 'Card record', cardId: card.id };
    event({ ...base, id: `card:${card.id}`, at: card.askedAt, kind: 'card', label: 'Card asked' });
    const answered = card.answer?.savedAt ?? card.chatAnswer?.at ?? card.conversationAnswer?.at;
    if (answered) event({ ...base, id: `answer:${card.id}`, at: answered, kind: 'answer', label: 'Answer saved' });
    if (card.answer?.collected) event({ ...base, id: `received:${card.id}`, at: card.answer.collected.at, kind: 'received', label: 'Answer retrieved by agent' });
  }
  for (const message of messages) {
    if (message.from.kind !== 'agent' || message.to.kind !== 'agent' || !ids.has(message.to.sessionId)) continue;
    event({ id: message.id, sessionId: message.from.sessionId, targetId: message.to.sessionId, at: message.createdAt, kind: 'message', label: 'Addressed message published', source: 'Board channel; publication is not retrieval' });
  }
  return { from, to, spans: spans.sort((a,b) => a.startedAt.localeCompare(b.startedAt)), events: events.sort((a,b) => a.at.localeCompare(b.at)), waits, truncated,
    coverage: ['Turn bars show recorded elapsed turns, including tools and waits. They do not measure continuous model work.',
      'Assignment spans are shown separately. External turns and messages can be missing.',
      'Session creation times are not recorded. Helpers appear at their first recorded activity; undated helpers remain visible.',
      'Pull requests are marked when reported. Answers saved and answers retrieved have separate marks.',
      'Open turn rows have no duration bar. Present activity comes from fresh observations.'] };
}
