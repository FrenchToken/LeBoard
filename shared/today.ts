import type { InputRequest } from './attention';
import type { CalendarConnection, CalendarEvent } from './calendar';

export type TodayMatrixCell = 'decision' | 'design' | 'prediction';
export interface TodayNowItem {
  request: InputRequest;
  matrixCell: TodayMatrixCell | null;
  agentState: 'has-view' | 'unsure' | null;
  /** An explicit card estimate. Null means the card supplied no duration. */
  minutes: number | null;
  needs: 'yes-no' | 'choices' | 'prediction' | 'answer';
  choices: number;
  /** A linked page can be private even when the card's wording is neutral. */
  private: boolean;
}

export interface TodayChange {
  id: string;
  kind: 'merged-pr' | 'moved-ticket' | 'page' | 'comment' | 'morning-brief' | 'work-recall';
  at: string;
  title: string;
  url: string;
  private: boolean;
  status?: 'complete' | 'partial' | 'failed' | 'interrupted';
  count?: number;
}

export interface TodayJobResult {
  id: string;
  date: string;
  at: string;
  status: NonNullable<TodayChange['status']>;
  count: number;
  attempt?: number;
}

/** When agents worked on one ticket today: its assignments' declared working periods, clipped to the day and to now. */
export interface TodayAgentWork {
  ticketId: string;
  title: string;
  number: number | null;
  /** A private page, a private project or private words name this ticket: the strip shows "Private". */
  private: boolean;
  periods: { from: string; to: string }[];
}

export interface TodaySnapshot {
  workBoard?: ReturnType<typeof import('./work-board').todayRequests>;
  /** The strip's agent lane. Absent when the work source is not wired (tests, old servers). */
  agentWork?: TodayAgentWork[];
  // The four zones are returned and rendered in this order.
  now: { items: TodayNowItem[]; more: number; inboxUrl: string };
  /** `access`: the Apple Calendar bridge's state (#322), so an offline bridge never reads as an empty day. Absent on old servers. */
  today: { day: string; timeZone: string; events: CalendarEvent[]; available: boolean; access?: CalendarConnection };
  sinceLastVisit: TodayChange[];
  doneToday: { request: InputRequest; at: string; private: boolean }[];
  lastVisitAt: string | null;
  generatedAt: string;
  /** The bound a visit may record: `generatedAt` when every source answered, otherwise null. */
  visitThrough: string | null;
  unavailable: ('calendar' | 'pages' | 'work-board')[];
}
