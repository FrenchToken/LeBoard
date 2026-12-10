/*
 * A question card, English: its three actions (answer, ask the author for
 * clarification, ask a new question) and the one line that says where the
 * answer goes and how far it got. The line states receipts only.
 */

/** One recipient, in each grammatical place a sentence needs it. */
export interface Who { to: string; by: string; of: string; subject: string }

const agent = (name: string): Who => ({ to: `to ${name}`, by: `by ${name}`, of: `of ${name}`, subject: name });

export const questionCardEn = {
  actions: 'What you can do with this question',
  role: {
    coach: { to: 'to the Coach', by: 'by the Coach', of: 'of the Coach', subject: 'The Coach' },
    tutor: { to: 'to the Tutor', by: 'by the Tutor', of: 'of the Tutor', subject: 'The Tutor' },
    editor: { to: 'to the Skills editor', by: 'by the Skills editor', of: 'of the Skills editor', subject: 'The Skills editor' },
  } as Record<'coach' | 'tutor' | 'editor', Who>,
  agent,
  send: (to: string) => `Send ${to}`,
  clarify: 'Ask for clarification',
  clarifyRole: (who: Who) => `Write ${who.to} in the assistant. This card stays open and keeps your draft.`,
  clarifyAgent: (name: string) => `Opens the conversation of ${name}. This card stays open and keeps your draft.`,
  clarifyUnknown: 'The conversation that asked is not loaded.',
  /** Put in the message to the Coach or the Tutor, editable: the exact question it is about. */
  clarifyDraft: (title: string, id: string) => `About your question “${title}” (${id}): `,
  ask: 'Ask a question',
  askTitle: 'A new question to the assistant, the Coach or the Tutor. You choose who at the top of the assistant.',
  line: {
    wakes: (to: string) => `Your answer goes ${to}. It is woken as soon as you send.`,
    waits: (to: string) => `Your answer goes ${to}. It is not running now: your answer waits for it.`,
    checks: (to: string) => `Your answer goes ${to}. The agent gets it the next time it checks.`,
    sendsToChat: (to: string) => `Sending saves your answer on the Board and sends it ${to} in its chat.`,
    bridge: (to: string) => `Your answer goes ${to} through the bridge.`,
    viaParent: (to: string, asker: string) => `Your answer goes ${to}, which relays it to ${asker}.`,
    read: (by: string) => `Read ${by}.`,
    queued: (who: Who) => `Saved. A wake request is queued ${who.to}. Read not confirmed.`,
    running: (who: Who) => `Saved. ${who.subject} is starting a turn; not read yet.`,
    done: (who: Who) => `Saved. ${who.subject} ran a turn, but no read is confirmed.`,
    uncertain: (who: Who) => `Saved. The wakeup ${who.of} needs a check.`,
    notRead: (who: Who) => `Saved. ${who.subject} has not read it yet.`,
    /* The send into the asking agent's chat. Queued or sent is not read: only the read line says that. */
    chatSending: (who: Who) => `Saved. Sending it to the chat ${who.of}…`,
    chatQueued: (who: Who) => `Saved. Queued in the chat ${who.of}. Read not confirmed.`,
    chatWaitsDesktop: (who: Who) => `Saved. It waits for Claude Desktop to finish its turn in the chat ${who.of}. The Board waits up to ten minutes. This card shows the delivery state.`,
    chatWaits: (who: Who) => `Saved. It waits for the chat ${who.of} to be free, and goes by itself.`,
    chatDelivered: (who: Who) => `Saved. Sent to the chat ${who.of}. Read not confirmed.`,
    chatBlocked: (who: Who) => `Saved. Could not send it to the chat ${who.of}: open that chat to pass it on.`,
    chatUncertain: (who: Who) => `Saved. Sending to the chat ${who.of} is unconfirmed: check that chat, do not send again.`,
    chatOpenInDesktop: (who: Who) => `Not delivered: ${who.subject} is open in Claude Desktop. Retry, or copy your answer and paste it there.`,
    chatRelayed: (who: Who) => `Saved. Relayed by hand to the chat ${who.of}. Read not confirmed.`,
    chatWaitExpired: (who: Who) => `Not delivered: the chat ${who.of} stayed busy in Claude Desktop, so the Board stopped waiting. Copy your answer to give it there yourself.`,
    chatPasteAmbiguous: (who: Who) => `Attribution not confirmed: a paste of your answer is in the chat ${who.of}, but it cannot be tied to this card. Copy your answer and paste it with this card's question.`,
    chatIdentity: (who: Who) => `Not delivered: chat identity not confirmed for ${who.subject}. The Board sends nothing; copy your answer to give it yourself.`,
    chatUnavailable: (who: Who) => `Not delivered: the chat ${who.of} can no longer be read, so the Board cannot send it there. Copy your answer to give it another way.`,
  },
  /** #425: the receipt's summary and the part buttons say the same state as the line. */
  delivery: { saved: 'Saved', queued: 'Queued', sent: 'Sent', read: 'Read', 'not-delivered': 'Not delivered' } as Record<'saved' | 'queued' | 'sent' | 'read' | 'not-delivered', string>,
  seeReceived: 'see what the agent received',
  seeSaved: 'see your saved answer',
  /** Under « Not delivered » after the Desktop wait expired: main's queue may still send it with the chat's next message. */
  mayStillGo: 'It may still go with the chat’s next message; this card will then say Sent.',
  retry: 'Retry',
  retrying: 'Retrying…',
  retryFailed: 'Retry failed. Your answer is still saved.',
  copyAnswer: 'Copy answer',
  copyAnswerLabel: 'Copy your exact answer',
};

export type QuestionCardMessages = typeof questionCardEn;
