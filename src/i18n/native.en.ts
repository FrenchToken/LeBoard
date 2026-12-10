/*
 * Native conversation actions, English. Opening never types into a terminal
 * and never adds a second writer; a fork is a new conversation, not a Git branch.
 */

import type { NativeOpenKind } from '../../shared/native-actions';

export const nativeEn = {
  open: {
    'focus-terminal': 'Show terminal',
    'show-codex': 'Show in Codex',
    'attach-background': 'Attach in iTerm2',
    'resume-terminal': 'Resume in iTerm2',
    'check-presence': 'Check again',
    unavailable: 'Can’t open',
  } as Record<NativeOpenKind, string>,
  openHint: {
    'focus-terminal': 'Brings its terminal forward on this Mac. Nothing is typed into it.',
    'show-codex': 'Its Codex window holds it: shown there, never restarted.',
    'attach-background': 'Connects to the background session. Opens a new tab when its current view cannot be identified.',
    'resume-terminal': 'Resumes this exact session ID in iTerm2, on this Mac.',
    'check-presence': 'Last presence not confirmed: re-read before opening anything.',
    unavailable: 'Opening is not available.',
  } as Record<NativeOpenKind, string>,
  fork: 'Fork',
  forkLabel: (provider: string, name: string) => `Fork into a new ${provider} conversation: ${name}`,
  forkHint: 'Fork: a new conversation from saved history, same folder. A reply still being written may be missing.',
  forkOff: (reason: string) => `Fork unavailable: ${reason}`,
  openLabel: (action: string, name: string) => `${action}: ${name}`,
  history: 'History',
  historyTitle: 'Conversation, identifiers and links on the board',
  exchanges: 'Exchanges',
  exchangesOf: (name: string) => `Project exchanges of ${name}`,
  forkedFrom: 'Forked from',
  latestFork: (when: string) => `Latest fork ${when}`,
  viewClosed: 'terminal closed; ID not confirmed',
  awaitingId: 'waiting for its ID',
  awaitingIdTitle: 'The new conversation gets its ID once the provider records it.',
  copyId: (value: string) => `Copy the full identifier ${value}`,
  checking: 'Re-reading presence…',

  /* Receipts */
  done: {
    focused: 'Terminal shown',
    opened: 'Opened in iTerm2',
    openedTmux: 'Opened in iTerm2 · tmux',
    'showed-codex': 'Shown in Codex',
    simulated: 'Demo: nothing launched',
    forkOpened: 'Fork terminal opened',
  },
  newId: (id: string) => `New conversation ${id}.`,
  newIdPending: (provider: string) => `Its ID will appear here once ${provider} records it.`,
  notConfirmed: 'Not confirmed.',
  lost: 'No answer from the board. Retrying sends the same request, so nothing can open twice.',
  refused: 'Not done.',
  retry: 'Retry',
  retryTitle: 'Sends the same request again: it cannot open twice.',
  dismiss: 'Dismiss',
  unknownCode: (code: string) => `Not available (${code}).`,

  /** Server codes, for receipts and for the reasons an action is off. */
  codes: {
    NATIVE_FOCUSED: 'Its terminal was brought forward. Nothing was typed into it.',
    NATIVE_OPENED: 'Opened in iTerm2 on this Mac. No prompt was sent.',
    NATIVE_CODEX_SHOWN: 'Shown in its Codex window. It was not restarted.',
    NATIVE_FORK_OPENED: 'New conversation opened from saved history, in the same folder. No prompt was sent.',
    NATIVE_SIMULATED: 'Demo: nothing was launched.',
    NATIVE_OWNER_UNAVAILABLE: 'Another process holds this conversation and its window can’t be reached. Nothing was opened, to avoid a second writer.',
    NATIVE_PRESENCE_UNAVAILABLE: 'Presence could not be checked just now, so nothing was opened.',
    NATIVE_TERMINAL_NOT_FOUND: 'The process is open, but its terminal window was not found.',
    NATIVE_DIRECTORY_MISSING: 'Its working folder no longer exists on this Mac.',
    NATIVE_HISTORY_UNAVAILABLE: 'There is no saved native history available for this conversation yet.',
    NATIVE_ID_MISSING: 'No native session ID is known for it.',
    NATIVE_LAUNCH_UNCERTAIN: 'The launch was not confirmed. Retrying sends the same request, so nothing can open twice.',
    NATIVE_ACTION_PENDING: 'Still being handled. Retrying sends the same request.',
    NATIVE_UNSUPPORTED: 'Not supported for this provider or surface yet.',
    NATIVE_TERMINAL_UNAVAILABLE: 'iTerm2 or tmux is not available on this Mac.',
    NATIVE_ACTIONS_MISSING: 'The server did not report what can be done with this session.',
    COORDINATION_WORKER_BUSY: 'The board assistant’s run is writing to this conversation. Read its history here, or fork it; it opens once the run ends.',
    COORDINATION_EXTERNAL_OWNER: 'This conversation is used outside the board, so the board doesn’t write to it.',
  } as Record<string, string>,
};

export type NativeMessages = typeof nativeEn;
