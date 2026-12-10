/*
 * Question aids, English: hint 1, hint 2, then the worked solution, opened
 * one at a time by the server from your attempts.
 */

export const aidsEn = {
  label: 'Help for this question',
  stage: { hint1: 'Hint 1', hint2: 'Hint 2', solution: 'Solution' },
  opensAfter: {
    hint1: 'opens if your answer gets Partial or Try again',
    hint2: 'opens if your next answer still gets Partial or Try again',
    solution: 'opens after both hints, or when you ask',
  },
  next: (stage: string, when: string) => `${stage}: ${when}.`,
  explain: 'Show the solution now',
  confirmText: 'Your next answer to this question will count as helped. Open the solution?',
  confirm: 'Open the solution',
  opening: 'Opening…',
  retry: 'Try again',
  cancel: 'Cancel',
  uncertain: 'The board did not confirm. Try again: the same request cannot open anything twice.',
  refused: 'The solution did not open.',
};

export type AidsMessages = typeof aidsEn;
