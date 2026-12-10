import type { QuestionOption, QuestionPart } from '../../shared/attention';

/**
 * `scroll: false` applies a choice without moving the reader (an option tap under a stacked page).
 * `center`: the deck (#153) puts the part's step in the middle of the free reader instead.
 * `outline`: the page also outlines that step (the Inbox page pane), so he sees which region the part changes.
 * `keepVisible`: with `center`, the reader moves only when the step is not already fully in view (an option click).
 */
export interface LivePartAction { partId: string; step?: string; optionId?: string; serial: number; scroll?: boolean; center?: boolean; outline?: boolean; keepVisible?: boolean }

/** A preview has no persistence or answer dependency. Ordinary options send no frame message. */
export function choiceMessage(part: QuestionPart, option: QuestionOption) {
  return option.preview?.choice === `${part.id}=${option.id}`
    ? { type: 'master-board:choice' as const, partId: part.id, optionId: option.id } : null;
}

export function postPartChoice(target: { postMessage: (message: unknown, targetOrigin: string) => void } | null | undefined, part: QuestionPart, option: QuestionOption) {
  const message = choiceMessage(part, option);
  if (message) target?.postMessage(message, '*');
}

/** Keep pinned parts in page order, with room for their controls. Missing steps follow them. */
export function placeParts(parts: QuestionPart[], tops: Record<string, number | null>, heights: Record<string, number>, activeId?: string) {
  const pinned = parts.filter(part => tops[part.id] != null).sort((a, b) => tops[a.id]! - tops[b.id]!);
  const positions: Record<string, number> = {};
  const deferred: QuestionPart[] = [];
  let end = 0;
  const put = (part: QuestionPart) => {
    positions[part.id] = Math.max(end, tops[part.id] ?? 0);
    end = positions[part.id] + (heights[part.id] ?? 0) + 24;
  };
  const active = pinned.find(part => part.id === activeId);
  // Closely spaced page controls can be nearer than a whole question's height.
  // Keep the focused question at its control; defer earlier questions that no longer fit above it.
  if (active) {
    for (const part of pinned.filter(part => tops[part.id]! < tops[active.id]!)) {
      if (Math.max(end, tops[part.id]!) + (heights[part.id] ?? 0) + 24 <= tops[active.id]!) put(part);
      else deferred.push(part);
    }
    put(active);
    for (const part of pinned.filter(part => part !== active && tops[part.id]! >= tops[active.id]!)) put(part);
  } else {
    for (const part of pinned) put(part);
  }
  for (const part of [...deferred, ...parts.filter(part => tops[part.id] == null)]) put(part);
  return { positions, height: Math.max(0, end - 24) };
}
