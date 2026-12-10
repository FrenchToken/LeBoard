/** An offer is not a receipt. The same envelope can later carry other kinds of chat context. */
export interface InTurnOffer {
  offerId: string;
  at: string;
  /** The native Claude session UUID. */
  sessionId: string;
  transcriptPath: string;
  previousCode: string | null;
}

export interface InTurnItem {
  kind: 'answer' | 'chat';
  offerId: string;
}
