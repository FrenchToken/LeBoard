import type { AnswerInput, InputRequest } from './attention';
export interface InboxSendInput { requestId: string; answers: { id: string; input: AnswerInput }[]; comments?: boolean }
export interface InboxSendResult { answers: { id: string; request?: InputRequest; error?: string; status?: number }[] }
