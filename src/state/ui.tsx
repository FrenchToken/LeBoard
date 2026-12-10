import { createContext, useEffect, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Text } from '../i18n';

export type DialogRequest =
  | { kind: 'task' }
  | { kind: 'thread'; title?: string; ticketIds?: string[]; sessionIds?: string[]; suggestedSessionIds?: string[] }
  | { kind: 'session-to-thread'; sessionId: string }
  | { kind: 'thread-add-session'; threadId: string }
  /** Add a raw source by its link (#157); `url` when he pasted one in ⌘K. */
  | { kind: 'source'; url?: string };

/** Interface wording is passed as a function of the dictionary; user data (titles) as plain strings. */
export interface Toast {
  id: number;
  tone: 'neutral' | 'success' | 'danger';
  title: Text;
  detail?: Text;
  /** One reversible follow-up (Undo). The toast stays longer so it can be reached. */
  action?: { label: Text; run: () => void };
  /** Explicit auto-dismiss window in ms (e.g. 6 s for delete undo). */
  durationMs?: number;
}

/** #598: undo window for deleting an Inbox card or a task. */
export const DELETE_UNDO_MS = 6_000;

interface Ui {
  dialog: DialogRequest | null;
  openDialog: (request: DialogRequest) => void;
  closeDialog: () => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  toasts: Toast[];
  notify: (toast: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
}

const UiContext = createContext<Ui | null>(null);

export function UiProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts(list => list.filter(toast => toast.id !== id));
  }, []);

  const notify = useCallback((toast: Omit<Toast, 'id'>) => {
    const id = nextId.current++;
    setToasts(list => [...list.slice(-3), { ...toast, id }]);
    timers.current.set(id, window.setTimeout(() => dismiss(id), toast.durationMs ?? (toast.tone === 'danger' || toast.action ? 9_000 : 5_000)));
  }, [dismiss]);

  // A store outside React (the hidden assistant panel's routing) says why nothing opened.
  useEffect(() => {
    const onNotice = () => notify({ tone: 'neutral', title: m => m.companion.team.noConversationYet });
    window.addEventListener('master-board:no-conversation', onNotice);
    return () => window.removeEventListener('master-board:no-conversation', onNotice);
  }, [notify]);

  const value = useMemo<Ui>(() => ({
    dialog,
    openDialog: request => { setPaletteOpen(false); setDialog(request); },
    closeDialog: () => setDialog(null),
    paletteOpen,
    setPaletteOpen,
    toasts,
    notify,
    dismiss,
  }), [dialog, paletteOpen, toasts, notify, dismiss]);

  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

export function useUi(): Ui {
  const value = useContext(UiContext);
  if (!value) throw new Error('useUi must be used inside UiProvider.');
  return value;
}
