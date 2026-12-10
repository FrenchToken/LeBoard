import type { NativeActionReceipt } from './native-actions';
import type { CompanionProvider } from './companion';

export interface ContinueInput {
  requestId: string;
  provider: CompanionProvider;
  mode: 'native-fork' | 'context-copy';
  questionId?: string;
}

export interface ContinuationReceipt {
  requestId: string;
  sourceSessionId: string;
  provider: CompanionProvider;
  mode: 'native-fork' | 'context-copy';
  status: 'preparing' | 'ready' | 'failed' | 'uncertain';
  nativeId: string | null;
  copied: { messages: number; truncated: boolean } | null;
  contextDelivered: boolean;
  action: NativeActionReceipt | null;
  error: string | null;
  createdAt: string;
}
