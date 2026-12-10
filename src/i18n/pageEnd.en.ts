/* The end of a page or a document: Read, understood or not, and a last comment (shared/page-record.ts). */
const deliveryEn = (state: 'queued' | 'delivered' | 'uncertain' | 'blocked' | null): string =>
  state === null ? 'Sending to the agent…'
  : state === 'blocked' ? 'Not sent. Open the agent\'s chat and ask there.'
  : state === 'uncertain' ? 'Delivery is not confirmed. Check the agent\'s chat.'
  : state === 'queued' ? 'Queued for the agent. It will send when the chat is free.'
  : 'Sent to the agent. It answers in its chat.';

export const pageEndEn = {
  label: 'End of the page',
  title: 'End of the page',
  markRead: 'Mark read',
  read: 'Read',
  readTitle: 'You finished reading this version',
  question: 'Did you understand it?',
  understood: 'Understood well',
  notUnderstood: 'Not understood well',
  oneSentence: 'Say it in one sentence (optional)',
  whereLine: 'Or say where, in a few words (optional)',
  save: 'Save',
  saved: 'Saved',
  edit: 'Edit',
  whereAsk: 'Where did you lose it?',
  pickStart: 'Click the passage',
  pickAgain: 'Choose another passage',
  pickBar: 'Scroll to the passage where you lost it, and click it.',
  pickCancel: 'Cancel',
  lostHere: 'You lost it here',
  comment: 'A last comment on this page',
  commentPlaceholder: 'Anything to add, ask or correct',
  sendNow: 'Send to the agent',
  keep: 'Keep here',
  keptNote: 'Kept here; the agent has not seen it.',
  sentNote: 'Your comment is in the notes beside the page.',
  keptPageNote: 'Kept in the notes beside the page; the agent has not seen it.',
  delivery: deliveryEn,
  ratedOn: (version: string, when: string) => `Saved for version ${version}, ${when}.`,
  olderRating: (value: string, version: string) => `You said “${value}” on version ${version}. This version is new.`,
  provisional: 'This rating is a provisional signal. It does not prove learning.',
  failed: 'Not saved. Try again.',
  loadFailed: 'Earlier ratings and comments could not load. Reload the page.',
  voteGroup: 'Rate this output',
  voteUp: 'Good',
  voteDown: 'Not good',
  voteWord: 'Why? (examples, precision, visuals… Enter to save, Shift+Enter for newline)',
  voteWordLabel: 'Detailed feedback on this output',
  voteClear: 'Clear',
  voteCounts: (up: number, down: number) => `${up} good, ${down} not good`,
};
