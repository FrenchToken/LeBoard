/*
 * The native terminal view, English. It mirrors the provider's own CLI in its
 * shared tmux pane: the same session iTerm shows, never a second model process
 * and never a fork. Closing the view never stops the agent. What the CLI shows
 * (its own permission prompts, its history as it loads it) is shown as is.
 */

export const terminalEn = {
  region: (provider: string, name: string) => `${provider} terminal of ${name}`,
  checking: 'Checking this session’s terminal…',
  checkFailed: 'Couldn’t check the terminal.',
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  shared: 'Same session as iTerm. Leaving this tab keeps the agent running.',
  size: (cols: number, rows: number) => `${cols}×${rows}`,
  leaveHint: 'F6 leaves the terminal',
  loadFailed: 'The terminal couldn’t be loaded.',

  resume: {
    title: 'This session isn’t running',
    text: (provider: string) => `Resume this same ${provider} session in a shared terminal: no fork, no new conversation. It loads its history itself, and any permission prompt is the CLI’s own, answered by you. It can then be opened in iTerm too.`,
    button: 'Resume in terminal',
    busy: 'Resuming…',
  },

  unavailable: {
    title: 'The terminal can’t be shown here',
    readable: 'Read the conversation',
  },

  /**
   * The server's reasons, keyed as `reasonKey` reads them: `TERMINAL_` dropped,
   * other prefixes kept (`NATIVE_ID_MISSING` → `native-id-missing`).
   */
  /** The desktop-owned reason, with the session's own app named (never a fixed provider). */
  desktopOwnedBy: (app: string) => `The ${app} app holds this session. A desktop session can’t be embedded here: show it in ${app}.`,
  reasons: {
    // Capability and opening.
    'not-shared': 'This CLI runs in a terminal that isn’t shared through tmux, so it can’t be shown here. It keeps running there: open it where it runs.',
    'desktop-owned': 'Its desktop app holds this session. A desktop session can’t be embedded here: show it in that app.',
    'native-presence-unavailable': 'Whether this session is running can’t be confirmed right now, so no terminal is attached.',
    'native-owner-unavailable': 'The process holding this session can’t be identified, so no terminal is attached to it.',
    'native-id-missing': 'This session’s exact native ID isn’t known, so no terminal can be matched to it.',
    unavailable: 'The shared terminal isn’t available on this Mac right now.',
    demo: 'Demo: there is no real terminal to show.',
    starting: 'The shared terminal is still starting. Check again in a moment.',
    'view-limit': 'Too many terminal views are open. Close one in another tab, then check again.',
    'coordination-worker-busy': 'The board assistant’s run is writing to this agent right now, so no second writer is attached. Read its history in Conversation; its terminal opens once the run ends.',
    // Closing, input and commands.
    closed: 'The terminal closed.',
    'attach-timeout': 'The terminal didn’t answer in time.',
    'output-limit': 'This view fell too far behind the terminal’s output and was closed. Reconnect to see the current screen.',
    'view-expired': 'This view expired after a pause.',
    'owner-changed': 'Another process now holds this session, so this view was closed.',
    'input-order': 'Keystrokes arrived out of order.',
    'request-conflict': 'This request conflicts with an earlier one that had the same identity.',
    'command-failed': 'The terminal command failed.',
  } as Record<string, string>,
  unknownReason: (code: string) => `The terminal reported a problem (${code}).`,

  closed: {
    title: 'Terminal view closed',
    reconnect: 'Reconnect',
    agentKept: 'The agent wasn’t interrupted.',
  },

  input: {
    pending: 'Sending keystrokes…',
    uncertain: 'Keystrokes not confirmed. Resending the same ones…',
    stalled: 'Keystrokes still not confirmed. Nothing new is sent until they are.',
    retry: 'Retry',
    conflict: 'Keystrokes arrived out of order. Reconnect to keep typing.',
    refused: 'Keystrokes refused.',
  },
};

export type TerminalMessages = typeof terminalEn;
