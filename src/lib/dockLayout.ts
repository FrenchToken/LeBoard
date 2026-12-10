import { useSyncExternalStore } from 'react';

/*
 * Where the assistant sits, from the window width and the width you chose.
 * The page always keeps at least PAGE_MIN; the panel is never narrower than
 * PANEL_MIN, and what the separator reports is the width actually applied.
 *
 * - closed: a round button over the page; no column is kept for it.
 * - dock: open beside the page at full height, as in ChatGPT (Owner, 2/11): half
 *   of the central area until you drag it. When the full navigation sidebar
 *   leaves too little room, it turns to icons rather than squeezing either side.
 * - narrow (< 900): open, a full-height sheet.
 */

export const PANEL_MIN = 320;
export const PAGE_MIN = 480;
const NARROW = 900;
const COMPACT_NAV = 64;
/** Legacy defaults for callers that do not supply the applied sidebar width. */
const sidebar = (viewport: number) => (viewport <= 1180 ? 224 : 252);

export interface DockLayout {
  mode: 'closed' | 'dock' | 'narrow';
  compactNav: boolean;
  /** The side column's width, or 0. */
  column: number;
  /** The panel width applied (dock), and the largest allowed now. */
  width: number;
  max: number;
}

export const clampWidth = (value: number, max: number) => Math.round(Math.min(Math.max(value, PANEL_MIN), Math.max(PANEL_MIN, max)));

/** `preferred` null: half of the central area. `folded`: you folded the sidebar to its icons. */
export function dockLayout(viewport: number, open: boolean, preferred: number | null, folded = false, sidebarWidth = sidebar(viewport)): DockLayout {
  if (!open) return { mode: 'closed', compactNav: false, column: 0, width: 0, max: 0 };
  if (viewport < NARROW) return { mode: 'narrow', compactNav: false, column: 0, width: 0, max: 0 };
  const nav = folded ? COMPACT_NAV : sidebarWidth;
  const compactNav = viewport - nav - PAGE_MIN < PANEL_MIN;
  const central = viewport - (compactNav ? COMPACT_NAV : nav);
  const max = central - PAGE_MIN;
  const width = clampWidth(preferred ?? central / 2, max);
  return { mode: 'dock', compactNav, column: width, width, max };
}

/*
 * The Agents pages have their own chat, so the side chat leaves when you arrive
 * (Owner, 2/11). Reopened there, it stays; leaving brings back what you had.
 * The conversation and the draft live in the store: nothing is lost.
 */
export interface ChatPageState { open: boolean; keptOnChatPage: boolean; reopenAfterChatPage: boolean }
export function chatPageStep(state: ChatPageState, onChatPage: boolean): ChatPageState {
  if (onChatPage) return state.open && !state.keptOnChatPage ? { open: false, keptOnChatPage: false, reopenAfterChatPage: true } : state;
  return { open: state.open || state.reopenAfterChatPage, keptOnChatPage: false, reopenAfterChatPage: false };
}

function subscribeWidth(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}
/** The window width, updated on resize. */
export const useViewportWidth = () => useSyncExternalStore(subscribeWidth, () => window.innerWidth, () => 1280);

/**
 * A key pressed inside a dialog opened from the panel (the page capture preview)
 * belongs to that dialog. React bubbles it to the panel; preventing it there would
 * cancel the native Escape, so the modal stays open and the composer under it is inert.
 */
export function keyBelongsToDialog(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  return typeof element?.closest === 'function' && element.closest('dialog') !== null;
}
