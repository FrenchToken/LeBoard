/*
 * Today's plan, English: the evening trial slot, the Coach and the dated
 * actions it keeps. Slot titles, file paths and commands are shown as written.
 */

const count = new Intl.NumberFormat('en-GB');
const num = (n: number) => count.format(n);

export const planEn = {
  title: 'Your day',
  unavailable: 'Your plan cannot be read right now. The trial and the Coach files stay unchanged.',
  when: {
    today: (clock: string) => `today at ${clock}`,
    tomorrow: (clock: string) => `tomorrow at ${clock}`,
    on: (day: string, clock: string) => `${day} at ${clock}`,
  },
  simple: { resume: 'Pick up your work', agents: 'Main agents', more: 'More', moreDetail: 'Work in progress, recent sessions' },
  slot: {
    today: (n: number, total: number, hour: string) => `Tonight · slot ${n} of ${total} · from ${hour}`,
    tomorrow: (n: number, total: number, hour: string) => `Tomorrow · slot ${n} of ${total} · from ${hour}`,
    later: (day: string, n: number, total: number, hour: string) => `${day} · slot ${n} of ${total} · from ${hour}`,
    file: 'File',
    check: 'Check',
    how: 'In Claude Code, type “slot start”. When you finish, type “slot done”: the check runs and its result is recorded.',
    notPrepared: 'This slot is not prepared yet.',
    howShort: 'File and check',
  },
  state: {
    toPrepare: 'Not prepared',
    prepared: 'Prepared',
    started: (at: string) => `Started at ${at}`,
    postponed: (to: string | null) => (to ? `Postponed to ${to}` : 'Postponed'),
    declined: 'Not tonight',
    passed: (at: string) => `Check passed at ${at}`,
    failed: (at: string) => `Check failed at ${at}`,
    unknown: 'Unknown: the trial records cannot be read',
    noAttempt: 'No attempt recorded',
  },
  trial: {
    label: 'Evening trial',
    count: (attempts: number, total: number) => `${num(attempts)} of ${num(total)} attempts recorded`,
    rule: (required: number, total: number, python: number) => `It continues with ${num(required)} of ${num(total)}${python > 0 ? `, including ${num(python)} in Python` : ''}.`,
    stillPossible: (left: number) => (left === 1 ? '1 slot left.' : `${num(left)} slots left.`),
    dot: (n: number, day: string, state: string) => `Slot ${n} · ${day} · ${state}`,
    reminders: (n: number) => (n === 1 ? '1 reminder shown' : `${num(n)} reminders shown`),
  },
  coach: {
    label: 'Coach',
    next: (when: string) => `next run ${when}`,
    noSchedule: 'no schedule found',
    unverified: 'last run not verified',
    last: (when: string) => `last run ${when}`,
    lastFailed: (when: string, code: number) => `last run ${when} failed (exit ${code})`,
    request: 'Active request',
    waiting: 'Waiting for your attempt',
    waitingVariant: 'Waiting for the variant',
  },
  actions: {
    label: 'Your dated actions',
    due: (when: string) => `Before ${when}`,
    open: 'Open',
    source: (source: string) => `Source: ${source}`,
    none: 'No dated action is open.',
    openLabel: (title: string) => `Open “${title}”`,
    markDone: 'Mark done',
    markDoneLabel: (title: string) => `Mark “${title}” as done`,
    reopen: 'Reopen',
    reopenLabel: (title: string) => `Reopen “${title}”`,
    saving: 'Saving…',
    noRevision: 'Cannot be changed here: its source gives no revision to check against.',
    doneGroup: (n: number) => `Done · ${num(n)}`,
    dismiss: 'Dismiss',
    conflict: 'This reminder changed in its source. Nothing was saved; the plan was reloaded. Check it, then click again.',
    notFound: 'This reminder is no longer in its source. Nothing was saved; the plan was reloaded.',
    unavailable: 'Its source cannot be changed from here. Nothing was saved.',
    busy: 'Its source file is being written. Nothing was saved: try again in a moment.',
    failed: (reason: string) => `Not confirmed. ${reason} The plan was reloaded to show what is saved.`,
  },
  incident: {
    title: 'A question could not be delivered',
    unconfirmed: 'The Board could not confirm which agent sent this question.',
    expired: 'The Board could not verify this question before the check timed out.',
    managedRun: 'The Board started a run of this role before the question was verified. Ask it again when the run ends.',
    declared: (session: string) => `Declared session ${session}, not verified`,
    tries: (n: number) => (n === 1 ? '1 try' : `${num(n)} tries`),
    untitled: 'Untitled question',
  },
};

export type PlanMessages = typeof planEn;
