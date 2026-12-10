/*
 * Conversation reader, English. Native activity (tasks, tools, runtime events)
 * is never worded as something the person wrote; its titles, statuses and
 * details are shown as the runtime recorded them.
 */

const count = new Intl.NumberFormat('en-GB');
const p = (n: number, one: string, many: string) => `${count.format(n)} ${n === 1 ? one : many}`;

export const readerEn = {
  log: 'Conversation',
  copyMessage: 'Copy the message',
  /* #321: an agent message that answers another session, not you. */
  replyTo: (name: string) => `To ${name}`,

  activity: {
    type: { task: 'Task', tool: 'Tool', system: 'Runtime' },
    count: {
      task: (n: number) => p(n, 'task update', 'task updates'),
      tool: (n: number) => p(n, 'tool call', 'tool calls'),
      system: (n: number) => p(n, 'runtime event', 'runtime events'),
    },
    runLabel: (summary: string) => `Agent activity: ${summary}`,
    latest: 'latest',
    status: 'Status',
    statusHint: 'Status as recorded by the native runtime',
    taskId: 'Task ID',
    copyTaskId: 'Copy the task ID',
    details: 'Recorded details',
    copyDetails: 'Copy the details',
    noDetails: 'No details recorded.',
    untitled: 'Runtime event',
  },

  /* #471: work folded by the « Tool calls » display setting. */
  fold: {
    label: (tools: number, messages: number, other: number) => [tools ? p(tools, 'tool call', 'tool calls') : '', messages ? p(messages, 'message', 'messages') : '', other && !tools ? p(other, 'step', 'steps') : other ? p(other, 'other step', 'other steps') : ''].filter(Boolean).join(' · '),
    open: (summary: string) => `Show the hidden work: ${summary}`,
  },

  long: {
    showAll: 'Show the whole message',
    lines: (n: number) => p(n, 'line', 'lines'),
    collapse: 'Collapse',
    cut: 'This record is longer than the board reads: its end is not shown. The native conversation holds it in full.',
  },

  edge: {
    loadOlder: 'Load earlier messages',
    loadingOlder: 'Reading earlier messages…',
    autoHint: 'Scrolling to the top loads them too.',
    emptyStretch: 'This stretch only held records the board does not display.',
    continueBack: 'Continue further back',
    start: 'Start of the conversation',
    olderFailed: (message: string) => `Earlier messages could not be read: ${message}`,
    staleTitle: 'The history changed since it was read.',
    staleText: 'Earlier pages can no longer be followed from here. Reloading starts again from the latest messages.',
    restart: 'Reload from the latest',
    limitation: {
      'bridge-window': 'The bridge only exposes a recent window of this conversation. Earlier messages remain in the native conversation.',
      'large-record': 'A record here is too large for the board to read: it is skipped or shortened. The native conversation holds it in full.',
    },
    /** Shown above the earlier items held in memory once the source has nothing older. */
    fullLoaded: 'Full history loaded',
  },

  /** Reading the whole conversation on request, from where the person reads. */
  full: {
    load: 'Load entire history',
    resume: 'Continue loading history',
    hint: 'Reads every earlier page of this conversation, compactions included. Your place stays where it is; scroll up to read it. Display only: nothing is sent to a model.',
    loading: (n: number) => (n > 0 ? `Reading the entire history… ${p(n, 'earlier record', 'earlier records')} so far` : 'Reading the entire history…'),
    stop: 'Stop',
    stopTitle: 'Stop reading. What was read stays; you can continue later.',
    failed: (message: string) => `History stopped: ${message}`,
    done: 'Full history loaded',
    doneTitle: 'Every earlier page the source holds is read. Scroll up to read it.',
    limited: 'Earliest history the source exposes loaded',
  },

  follow: {
    newMessages: (n: number) => p(n, 'new message', 'new messages'),
    latest: 'Jump to the latest',
    pending: 'Newer messages are waiting',
    showPending: 'Show the latest',
  },

  /* The header around a conversation: identity in one glance, the rest on demand. */
  shell: {
    details: 'Details',
    detailsTitle: 'Identifiers, connection, native actions and links',
    detailsLabel: 'Session details',
    connection: 'Presence and channel',
    actions: 'Native actions',
    work: 'Work',
    noWork: 'No folder, branch, thread or ticket reported.',
    reread: 'Re-read',
  },
};

export type ReaderMessages = typeof readerEn;
