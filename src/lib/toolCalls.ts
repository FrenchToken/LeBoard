import { useSyncExternalStore } from 'react';
import type { TranscriptMessage } from '../../shared/contracts';
import { TOOL_CALL_MODES, TOOL_CALLS_KEY, type ToolCallMode } from '../../shared/display-preferences';
import { displayPreferences } from './displayPreferences';
import { toolStateOf, type ToolState } from './chatThread';

/*
 * #471: how much of an agent's work a chat shows (the setting T3 Code calls tool-call visibility).
 * - showAll: every run of tool calls, as before.
 * - hideSuccessful: a run whose calls all succeeded folds to one quiet line; a failed or running run stays.
 * - hideAll: every run of tool calls folds to one quiet line.
 * - zen: your messages and the final answer of each turn. The work and the agent's messages in between fold to one
 *   quiet line per stretch.
 * A folded line opens in place and shows the rows exactly as « Show all » does.
 * The choice is a display preference: saved on the Board (one owner), read-only in observer mode.
 */

export { TOOL_CALL_MODES, type ToolCallMode };
const EVENT = 'master-board:tool-calls';

export function readToolCalls(): ToolCallMode {
  try { const value = displayPreferences.getItem(TOOL_CALLS_KEY); return TOOL_CALL_MODES.includes(value as ToolCallMode) ? value as ToolCallMode : 'showAll'; }
  catch { return 'showAll'; }
}
function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === TOOL_CALLS_KEY) listener(); };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(EVENT, listener); window.removeEventListener('storage', storage); };
}
export function setToolCalls(value: ToolCallMode) {
  try { displayPreferences.setItem(TOOL_CALLS_KEY, value); } catch { /* The current window keeps its choice. */ }
  window.dispatchEvent(new Event(EVENT));
}
export function useToolCalls(): [ToolCallMode, (mode: ToolCallMode) => void] {
  return [useSyncExternalStore(subscribe, readToolCalls, () => 'showAll'), setToolCalls];
}

/* ───────────── The rows a mode shows ───────────── */

/** The two kinds of rows of a conversation reader, as far as visibility is concerned. */
export type VisibleRow =
  | { kind: 'message'; key: string; message: TranscriptMessage }
  | { kind: 'activity'; key: string; events: TranscriptMessage[]; work?: { startedAt: string | null; finishedAt: string | null } };

/** Rows folded behind one quiet line. `tools`: tool calls; `messages`: agent messages (zen); `other`: other steps. */
export interface Folded<R> { kind: 'folded'; key: string; rows: R[]; tools: number; messages: number; other: number; state: ToolState }

const opensTurn = (row: VisibleRow) => row.kind === 'message' ? row.message.role === 'user' : Boolean(row.events[0]?.activity?.peer);
/** A compaction summary and a peer's message stand alone in every mode: they are not work. */
const standsAlone = (row: VisibleRow) => row.kind === 'activity' && row.events.some(event => event.activity?.compaction || event.activity?.peer);
const toolsIn = (row: VisibleRow) => row.kind === 'activity' ? row.events.filter(event => event.activity?.type === 'tool').length : 0;
const stateOf = (row: VisibleRow): ToolState => row.kind === 'activity'
  ? toolStateOf(row.events.map(event => event.activity?.status), Boolean(row.work && !row.work.finishedAt)) : 'ok';

/** Whether one row folds in this mode. `final`: the row is the last agent message of its turn. */
function folds(row: VisibleRow, mode: ToolCallMode, final: boolean): boolean {
  if (mode === 'showAll' || standsAlone(row)) return false;
  if (row.kind === 'message') return mode === 'zen' && row.message.role === 'assistant' && !final;
  if (mode === 'zen') return true;
  if (!toolsIn(row)) return false;
  return mode === 'hideAll' || stateOf(row) === 'ok';
}

/**
 * The rows to show for a mode. Consecutive folded rows become one `folded` row, keyed by its first row, so that a run
 * that grows keeps its key (and its open state) while a reply streams in.
 */
export function visibleRows<R extends VisibleRow>(rows: readonly R[], mode: ToolCallMode): (R | Folded<R>)[] {
  if (mode === 'showAll') return rows as R[];
  // The final answer of each turn: its last agent message.
  const finals = new Set<string>();
  let last: string | null = null;
  for (const row of rows) {
    if (opensTurn(row)) { if (last) finals.add(last); last = null; }
    else if (row.kind === 'message' && row.message.role === 'assistant') last = row.key;
  }
  if (last) finals.add(last);
  const out: (R | Folded<R>)[] = [];
  let group: Folded<R> | null = null;
  for (const row of rows) {
    if (!folds(row, mode, finals.has(row.key))) { group = null; out.push(row); continue; }
    if (!group) { group = { kind: 'folded', key: `folded:${row.key}`, rows: [], tools: 0, messages: 0, other: 0, state: 'ok' }; out.push(group); }
    group.rows.push(row);
    if (row.kind === 'message') group.messages += 1;
    else {
      const tools = toolsIn(row);
      group.tools += tools;
      group.other += row.events.length - tools;
      const state = stateOf(row);
      if (state === 'failed' || (state === 'running' && group.state === 'ok')) group.state = state;
    }
  }
  return out;
}

/** Live work of a turn (the steps of a reply running or just ended): whether it folds to one quiet line. */
export function foldsLiveWork(mode: ToolCallMode, state: ToolState, tools: number, active: boolean): boolean {
  if (active || mode === 'showAll') return false;
  if (mode === 'zen') return true;
  if (!tools) return false;
  return mode === 'hideAll' || state === 'ok';
}
