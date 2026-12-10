import { useEffect } from 'react';
import { ASSISTANT_PANEL } from './features';
import { companionStore } from '../state/companion';

/*
 * The chat's keys, wherever you are. Option with a letter, read by its key position: on a Mac, Option+N writes a dead
 * key, so `event.key` says nothing. Option+↑ and Option+↓ (previous and next chat) belong to the chat list.
 */
export const isChatKey = (event: KeyboardEvent) => event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.defaultPrevented && !event.isComposing && !document.querySelector('dialog[open]');

export function useChatKeys() {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!isChatKey(event)) return;
      if (event.code === 'KeyL') {
        // The box of the chat on this page; on a page with none, the assistant's.
        const box = document.querySelector<HTMLTextAreaElement>('.nchat-composer textarea, .convo__foot textarea');
        if (box) { event.preventDefault(); box.focus(); box.setSelectionRange(box.value.length, box.value.length); return; }
        if (ASSISTANT_PANEL) { event.preventDefault(); companionStore.setOpen(true); companionStore.focusComposer(); }
      } else if (event.code === 'KeyN' && ASSISTANT_PANEL) {
        event.preventDefault();
        companionStore.startNewChat();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
