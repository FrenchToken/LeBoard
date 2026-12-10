import { useCallback, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';

export type ContextMenuState<T> = {
  anchor: Anchor;
  data: T;
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
}

/**
 * Reusable right-click & keyboard context menu hook built on La Régie's `ActionMenu`.
 * - Right-click opens at `(clientX, clientY)`
 * - Keyboard ContextMenu / Shift+F10 (`clientX === 0 && clientY === 0`) anchors to `currentTarget`
 * - Skips editable fields (`input`, `textarea`, `select`, `contenteditable`) so native editing menus keep working
 */
export function useContextMenu<T = unknown>() {
  const [state, setState] = useState<ContextMenuState<T> | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const openFromEvent = useCallback((event: ReactMouseEvent<HTMLElement>, data: T) => {
    if (isEditableTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    triggerRef.current = event.currentTarget;
    const isKeyboard = event.clientX === 0 && event.clientY === 0;
    const anchor: Anchor = isKeyboard
      ? anchorOf(event.currentTarget)
      : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY };
    setState({ anchor, data });
  }, []);

  const openAtElement = useCallback((element: HTMLElement, data: T) => {
    triggerRef.current = element;
    setState({ anchor: anchorOf(element), data });
  }, []);

  const close = useCallback((returnFocus = false) => {
    setState(null);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  return { state, openFromEvent, openAtElement, close };
}

export function ContextMenu({
  anchor,
  label,
  entries,
  onClose,
  className,
}: {
  anchor: Anchor | null;
  label: string;
  entries: MenuEntry[];
  onClose: (returnFocus: boolean) => void;
  className?: string;
}) {
  if (!anchor || entries.length === 0) return null;
  const menu = (
    <ActionMenu
      anchor={anchor}
      label={label}
      entries={entries}
      onClose={onClose}
      align="start"
      className={className}
    />
  );
  if (typeof document === 'undefined') return menu;
  return createPortal(menu, document.body);
}
