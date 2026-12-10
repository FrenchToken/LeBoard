import type { MessageBoard } from '../../shared/contracts';
import { api } from '../api';
import { useResource, useVisibleInterval, type Resource } from '../lib/hooks';

const BOARD_POLL_MS = 10_000;

/**
 * The whole board is re-read on each poll: delivery states of older messages
 * change after publication. Reads never overlap (`refresh` skips while loading).
 */
export function useBoard(enabled = true): Resource<MessageBoard> {
  const board = useResource(enabled ? 'board' : null, (_key, signal) => api.board(signal));
  useVisibleInterval(board.refresh, BOARD_POLL_MS, enabled);
  return board;
}
