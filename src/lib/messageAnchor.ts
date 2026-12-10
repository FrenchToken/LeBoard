/** The anchor of one message in a full chat. The reader scrolls to it and marks it (ConversationReader). */
export const messageHash = (id: string) => `#message-${encodeURIComponent(id)}`;
export const messageOfHash = (hash: string) => { const match = /^#message-(.+)$/.exec(hash); try { return match ? decodeURIComponent(match[1]) : null; } catch { return null; } };
