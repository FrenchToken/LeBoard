import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';

type Props = Omit<ComponentProps<'select'>, 'onChange' | 'onKeyDown' | 'ref' | 'multiple' | 'size'> & {
  onChange?: (event: { target: { value: string }; currentTarget: { value: string } }) => void;
};
type Option = { value: string; label: string; disabled: boolean; group?: string };
function text(node: ReactNode): string {
  return Children.toArray(node).map(child => isValidElement<{ children?: ReactNode }>(child) ? text(child.props.children) : String(child)).join('');
}
function optionsOf(children: ReactNode, group?: string, disabled = false): Option[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<{ children?: ReactNode; value?: string | number; label?: string; disabled?: boolean }>(child)) return [];
    if (child.type === Fragment || child.type === 'optgroup') return optionsOf(child.props.children, child.props.label ?? group, disabled || !!child.props.disabled);
    const label = child.props.label ?? text(child.props.children);
    return [{ value: String(child.props.value ?? label), label, disabled: disabled || !!child.props.disabled, group }];
  });
}

/** One select-only combobox. Arrow keys explore; Enter/Tab commit; Escape preserves the value. */
export function Select({ children, value, defaultValue, onChange, className = '', disabled, id, name, title, style, autoFocus, tabIndex,
  'aria-label': ariaLabel, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy, ...rest }: Props) {
  const attributes = Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith('data-') || key.startsWith('aria-')));
  const uid = useId(), listId = `${uid}-list`;
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null);
  const [local, setLocal] = useState(String(defaultValue ?? ''));
  const options = optionsOf(children);
  const chosen = String(value ?? local);
  const selected = Math.max(0, options.findIndex(option => option.value === chosen));
  const [open, setOpen] = useState(false), [active, setActive] = useState(selected);
  const [label, setLabel] = useState('');
  const pointerOpen = useRef(false);
  const typed = useRef({ text: '', at: 0 });
  useLayoutEffect(() => {
    const button = trigger.current;
    const source = button?.closest('label') ?? (id ? document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(id)}"]`) : null);
    const copy = source?.cloneNode(true) as HTMLElement | undefined;
    copy?.querySelectorAll('.system-select').forEach(node => node.remove());
    setLabel(copy?.textContent?.trim() ?? '');
  }, [id, children, selected]);
  const close = () => { popup.current?.hidePopover(); setOpen(false); };
  const commit = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    setLocal(option.value);
    if (option.value !== chosen) onChange?.({ target: { value: option.value }, currentTarget: { value: option.value } });
    close();
  };
  const show = () => {
    if (disabled || !options.length) return;
    setActive(selected); setOpen(true); popup.current?.showPopover();
  };
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const button = trigger.current, menu = popup.current;
      if (!button || !menu) return;
      const box = button.getBoundingClientRect();
      const available = Math.max(80, Math.max(innerHeight - box.bottom, box.top) - 16);
      menu.style.maxHeight = `${Math.min(320, available)}px`;
      menu.style.width = `${Math.max(box.width, Math.min(220, innerWidth - 16))}px`;
      menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${box.bottom + menu.offsetHeight + 8 <= innerHeight ? box.bottom + 4 : Math.max(8, box.top - menu.offsetHeight - 4)}px`;
    };
    position(); window.addEventListener('resize', position); window.addEventListener('scroll', position, true);
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [open]);
  useEffect(() => { if (open) document.getElementById(`${uid}-${active}`)?.scrollIntoView({ block: 'nearest' }); }, [open, active, uid]);
  useEffect(() => { if (disabled) { popup.current?.hidePopover(); setOpen(false); } }, [disabled]);
  function move(direction: number, from: number) {
    let next = from;
    do { next += direction; } while (next >= 0 && next < options.length && options[next].disabled);
    if (next >= 0 && next < options.length) setActive(next);
  }
  return <span className="system-select">
    {name && <input type="hidden" name={name} value={options[selected]?.value ?? ''} disabled={disabled} />}
    <button {...attributes} ref={trigger} id={id} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
      aria-activedescendant={open ? `${uid}-${active}` : undefined} aria-label={ariaLabel || (!labelledBy ? label || title : undefined)} aria-labelledby={labelledBy} aria-describedby={describedBy}
      className={`system-select__trigger ${className}`} style={style} disabled={disabled} title={title} autoFocus={autoFocus} tabIndex={tabIndex}
      data-autofocus={(rest as Record<string, unknown>)['data-autofocus']} onPointerDown={() => { pointerOpen.current = open; }} onClick={event => { if (event.detail && pointerOpen.current) close(); else if (open) close(); else show(); }}
      onBlur={() => { if (open) close(); }} onKeyDown={event => {
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); return; }
        if (event.key === 'Tab') { if (open) commit(active); return; }
        if (event.key === 'Enter' || (event.key === ' ' && (!typed.current.text || Date.now() - typed.current.at > 700))) { event.preventDefault(); event.stopPropagation(); if (open) commit(active); else show(); return; }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
          if (!open) show();
          if (event.key === 'Home') move(1, -1);
          else if (event.key === 'End') move(-1, options.length);
          else if (open) move(event.key === 'ArrowDown' ? 1 : -1, active);
          return;
        }
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault(); event.stopPropagation();
          const now = Date.now(), char = event.key.toLocaleLowerCase();
          const previous = now - typed.current.at < 700 ? typed.current.text : '';
          const query = previous && [...previous].every(c => c === char) ? char : previous + char;
          typed.current = { text: query, at: now };
          if (!open) show();
          const start = query.length === 1 ? (open ? active : selected) + 1 : 0;
          const indices = options.map((_, i) => (i + start) % options.length);
          const found = indices.find(i => !options[i].disabled && options[i].label.toLocaleLowerCase().startsWith(query));
          if (found !== undefined) setActive(found);
        }
      }}><span>{options[selected]?.label ?? '—'}</span><ChevronDown size={14} aria-hidden="true" /></button>
    <div ref={popup} id={listId} popover="auto" role="listbox" aria-label={ariaLabel || label || title} className="system-select__menu system-menu"
      onToggle={event => { const next = event.newState === 'open'; setOpen(next); if (!next) typed.current = { text: '', at: 0 }; }}
      onMouseDown={event => event.preventDefault()}>
      {options.map((option, index) => <Fragment key={`${index}:${option.value}`}>
        {option.group && option.group !== options[index - 1]?.group && <div className="system-select__group" role="presentation">{option.group}</div>}
        <div id={`${uid}-${index}`} role="option" aria-selected={chosen === option.value} aria-disabled={option.disabled || undefined}
          className={`system-select__option${active === index ? ' is-active' : ''}`} onPointerMove={() => { if (!option.disabled) setActive(index); }}
          onClick={event => { event.preventDefault(); event.stopPropagation(); commit(index); trigger.current?.focus(); }}>
          <span>{option.label}</span>{chosen === option.value && <Check size={14} aria-hidden="true" />}
        </div>
      </Fragment>)}
    </div>
  </span>;
}
