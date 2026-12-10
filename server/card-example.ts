/**
 * The smallest valid `board_ask_human` card: two buttons and the free-text answer. A refused card shape ends its error
 * with this example (server/app.ts, input-api ask). tests/card-example.test.ts checks it against the real rules.
 */
export const CARD_EXAMPLE = {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', importance: 'important',
  title: 'Which colour?', ask: 'Which colour should the test use?',
  options: [
    { id: 'blue', label: 'Blue', consequence: 'High contrast on dark surfaces.' },
    { id: 'green', label: 'Green', consequence: 'Matches live status badges.' },
  ],
  accepts: { text: true },
} as const;

export const cardExampleHint = () => `Smallest valid card: board_ask_human { requestId: <a new UUID>, document: ${JSON.stringify(CARD_EXAMPLE)} }.`;
