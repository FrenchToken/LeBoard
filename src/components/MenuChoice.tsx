import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Floating, anchorOf, type Anchor } from './ChatControls';
/** A compact system menu. The selected item and keyboard focus stay visible. */
export function MenuChoice<T extends string>({ label, value, options, onChange, className = '' }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; className?: string;
}) {
  const [anchor, setAnchor] = useState<Anchor | null>(null), trigger = useRef<HTMLButtonElement>(null);
  return <div className={`menu-choice ${className}`}>
    <button ref={trigger} type="button" className="btn btn--secondary btn--sm" aria-label={label} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
      onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>{options.find(option => option.value === value)?.label ?? value}<ChevronDown size={14} aria-hidden="true" /></button>
    {anchor && <Floating anchor={anchor} className="system-menu menu-choice__options" role="menu" label={label} align="end" onClose={focus => { setAnchor(null); if (focus) trigger.current?.focus(); }}>
      {options.map(option => <button type="button" key={option.value} role="menuitemradio" aria-checked={option.value === value} className="btn btn--ghost" autoFocus={option.value === value}
        onClick={() => { onChange(option.value); setAnchor(null); trigger.current?.focus(); }} onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault(); const all = [...event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
          const index = all.indexOf(event.currentTarget), next = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
          all[next]?.focus();
        }}>{option.label}</button>)}
    </Floating>}
  </div>;
}
