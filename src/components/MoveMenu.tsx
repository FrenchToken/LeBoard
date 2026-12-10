import { systemText } from '../i18n/system';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronsUpDown, LoaderCircle, MoveRight, X } from 'lucide-react';
import type { Ticket } from '../../shared/contracts';
import { useMoves } from '../state/moves';
import { moveKey } from '../lib/tickets';
import { useI18n } from '../i18n';
import { StatusGlyph } from './Glyphs';

/**
 * After a move settles the card may have been remounted in another column, which
 * drops focus to the page. Give it back to the same ticket's control, preferring
 * the variant that started the move, but only if focus was lost: if the user
 * moved to another control while waiting, leave it there.
 */
function restoreFocus(key: string, ticketId: string, variant: 'compact' | 'field') {
  window.requestAnimationFrame(() => window.setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const trigger = CSS.escape(key);
    const target = document.querySelector<HTMLElement>(`[data-move-trigger="${trigger}"][data-move-variant="${variant}"]`)
      ?? document.querySelector<HTMLElement>(`[data-move-trigger="${trigger}"]`)
      ?? document.querySelector<HTMLElement>(`[data-ticket="${CSS.escape(ticketId)}"]`);
    target?.focus();
  }, 0));
}

/** Block-nearest scrolling restricted to this menu; focus must never scroll the page or the board. */
function focusMenuItem(menu: HTMLUListElement | null, item: HTMLButtonElement | undefined) {
  if (!menu || !item) return;
  item.focus({ preventScroll: true });
  const box = menu.getBoundingClientRect(), row = item.getBoundingClientRect();
  const top = box.top + menu.clientTop, bottom = top + menu.clientHeight;
  if (row.top < top) menu.scrollTop += row.top - top;
  else if (row.bottom > bottom) menu.scrollTop += row.bottom - bottom;
}

/** The card stays in its column; this line says what is pending or why it did not move. */
export function MoveNotice({ ticket }: { ticket: Ticket }) {
  const { moves, dismiss } = useMoves();
  const { t } = useI18n();
  const key = moveKey(ticket);
  const state = moves.get(key);
  if (!state) return null;
  if (state.phase === 'pending') {
    return <p className="move-note" role="status"><LoaderCircle size={12} className="spin" aria-hidden="true" />{t.moves.pendingTo(state.to)}</p>;
  }
  return (
    <p className={`move-note move-note--${state.outcome === 'uncertain' ? 'warn' : 'danger'}`} role="status">
      <span><strong>{state.outcome ? t.moves.outcome[state.outcome] : t.moves.unconfirmed}.</strong> {state.explain?.(t)}</span>
      <button type="button" className="icon-btn icon-btn--sm move-note__close" aria-label={t.moves.hide} onClick={() => dismiss(key)}>
        <X size={12} />
      </button>
    </p>
  );
}

/**
 * Keyboard-first status menu. The ticket keeps its current status on screen
 * until the server confirms the move by re-reading the source.
 */
export function MoveMenu({ ticket, order, variant = 'compact' }: { ticket: Ticket; order: string[]; variant?: 'compact' | 'field' }) {
  const { moves, move } = useMoves();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const menuId = useId();
  const key = moveKey(ticket);
  const state = moves.get(key);
  const pending = state?.phase === 'pending';
  const blocked = ticket.movable === false;
  const choices = order.includes(ticket.status) ? order : [...order, ticket.status];

  // A card's transform and the board's scroll container must not cover or clip its menu.
  // The styled popover uses the top layer, like Select, while keeping its DOM and keyboard ownership here.
  useLayoutEffect(() => {
    const menu = listRef.current, button = buttonRef.current;
    if (!open || !menu || !button) return;
    menu.showPopover();
    const position = () => {
      const box = button.getBoundingClientRect(), margin = 8;
      const above = Math.max(0, box.top - margin - 4);
      const below = Math.max(0, window.innerHeight - box.bottom - margin - 4);
      menu.style.maxHeight = `${Math.min(320, Math.max(above, below))}px`;
      menu.style.width = `${Math.min(window.innerWidth - margin * 2, Math.max(200, variant === 'field' ? box.width : 0))}px`;
      const preferred = variant === 'field' ? box.left : box.right - menu.offsetWidth;
      menu.style.left = `${Math.max(margin, Math.min(preferred, window.innerWidth - menu.offsetWidth - margin))}px`;
      menu.style.top = `${menu.offsetHeight <= below ? box.bottom + 4 : Math.max(margin, box.top - menu.offsetHeight - 4)}px`;
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      if (menu.matches(':popover-open')) menu.hidePopover();
    };
  }, [open, variant]);

  useEffect(() => {
    if (!open) return;
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
    const current = [...(items ?? [])].find(item => item.getAttribute('aria-checked') === 'true');
    focusMenuItem(listRef.current, current ?? items?.[0]);
    function onPointer(event: PointerEvent) {
      const target = event.target as Node;
      if (!listRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  function close(focusButton: boolean) {
    setOpen(false);
    if (focusButton) buttonRef.current?.focus();
  }

  async function choose(status: string) {
    close(true);
    if (status === ticket.status) return;
    await move(ticket, status);
    restoreFocus(key, ticket.id, variant);
  }

  function onListKey(event: KeyboardEvent<HTMLUListElement>) {
    const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (next: number) => focusMenuItem(listRef.current, items[(next + items.length) % items.length]);
    if (event.key === 'ArrowDown') { event.preventDefault(); focus(index + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focus(index - 1); }
    else if (event.key === 'Home') { event.preventDefault(); focus(0); }
    else if (event.key === 'End') { event.preventDefault(); focus(items.length - 1); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'Tab') close(false);
  }

  // While pending the trigger uses aria-disabled, not disabled: a disabled button would drop focus to the page.
  const label = pending ? t.moves.pendingLabel(state?.to ?? '') : t.moves.triggerLabel(ticket.status);

  return (
    <div className={`move move--${variant}`}>
      <button
        ref={buttonRef}
        type="button"
        className={variant === 'field' ? 'move__field' : 'icon-btn icon-btn--sm move__trigger'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={variant === 'compact' ? label : undefined}
        title={blocked ? systemText(ticket.moveReason, t.locale) ?? t.moves.cannotMove : label}
        data-move-trigger={key}
        data-move-variant={variant}
        disabled={blocked}
        aria-disabled={pending || undefined}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          if (!pending) setOpen(value => !value);
        }}
        onKeyDown={event => { if (event.key === 'ArrowDown' && !open && !pending) { event.preventDefault(); setOpen(true); } }}
      >
        {variant === 'field' ? (
          <>
            <StatusGlyph status={ticket.status} order={order} />
            <span>{ticket.status}</span>
            {pending
              ? <span className="move__pending"><LoaderCircle size={13} className="spin" aria-hidden="true" />{t.moves.pendingShort(state?.to ?? '')}</span>
              : <ChevronsUpDown size={14} aria-hidden="true" />}
          </>
        ) : pending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <MoveRight size={14} aria-hidden="true" />}
      </button>
      {open && (
        <ul ref={listRef} id={menuId} popover="manual" role="menu" className="move__menu" aria-label={t.moves.menu} onKeyDown={onListKey}>
          {choices.map(status => {
            const current = status === ticket.status;
            return (
              <li key={status} role="none">
                <button type="button" role="menuitemradio" aria-checked={current} className="move__item"
                  onClick={event => { event.preventDefault(); event.stopPropagation(); void choose(status); }}>
                  <StatusGlyph status={status} order={order} />
                  <span className="move__name">{status}</span>
                  {current && <Check size={13} aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
