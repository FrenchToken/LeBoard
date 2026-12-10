import type { WorkDelivery } from './work';

/** GET /api/inbox/done: explicit deliveries (board_work `deliver` or `end` with `delivered`), and his read marks by ticket. */
export interface InboxDoneSnapshot {
  deliveries: WorkDelivery[];
  /** Ticket id → the newest agent message time he has read. */
  reads: Record<string, string>;
}
