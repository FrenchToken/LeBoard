import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { WORKSPACE_ICON_GROUPS, normalizeWorkspaceIcon } from '../../shared/workspace-templates';
import { useI18n } from '../i18n';
import type { Anchor } from './ChatControls';

interface WorkspaceIconPickerProps {
  anchor: Anchor;
  currentIcon: string | null | undefined;
  onSelect: (icon: string | null) => void;
  onClose: () => void;
}

/** Lightweight Notion-style emoji/icon picker anchored beside the clicked page icon. */
export function WorkspaceIconPicker({ anchor, currentIcon, onSelect, onClose }: WorkspaceIconPickerProps) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const boxRef = useRef<HTMLDivElement>(null);
  const [custom, setCustom] = useState(currentIcon ?? '');
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: anchor.left, top: anchor.bottom + 6 });

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const left = Math.max(pad, Math.min(anchor.left, window.innerWidth - rect.width - pad));
    const fitsBelow = anchor.bottom + 6 + rect.height <= window.innerHeight - pad;
    const top = fitsBelow ? anchor.bottom + 6 : Math.max(pad, anchor.top - rect.height - 6);
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const applyCustom = (event: React.FormEvent) => {
    event.preventDefault();
    const clean = normalizeWorkspaceIcon(custom);
    onSelect(clean);
    onClose();
  };

  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-label={fr ? 'Choisir une icône' : 'Choose an icon'}
      className="ws-icon-picker"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onClick={e => e.stopPropagation()}
    >
      <div className="ws-icon-picker__head">
        <span>{fr ? 'Icône de la page' : 'Page icon'}</span>
        {currentIcon && (
          <button
            type="button"
            className="ws-icon-picker__clear"
            onClick={() => { onSelect(null); onClose(); }}
          >
            {fr ? 'Retirer' : 'Remove'}
          </button>
        )}
        <button type="button" className="icon-btn icon-btn--sm" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}>
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <div className="ws-icon-picker__groups">
        {WORKSPACE_ICON_GROUPS.map(group => (
          <div key={group.id} className="ws-icon-picker__group">
            <div className="ws-icon-picker__group-label">{fr ? group.label.fr : group.label.en}</div>
            <div className="ws-icon-picker__grid">
              {group.icons.map(icon => (
                <button
                  key={icon}
                  type="button"
                  className={`ws-icon-picker__btn${currentIcon === icon ? ' is-current' : ''}`}
                  aria-pressed={currentIcon === icon}
                  onClick={() => { onSelect(icon); onClose(); }}
                >
                  {icon}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <form className="ws-icon-picker__custom" onSubmit={applyCustom}>
        <input
          type="text"
          value={custom}
          maxLength={16}
          placeholder={fr ? 'Emoji libre…' : 'Custom emoji…'}
          aria-label={fr ? 'Emoji personnalisé' : 'Custom emoji'}
          onChange={e => setCustom(e.target.value)}
        />
        <button type="submit" className="btn btn--sm btn--secondary">
          {fr ? 'OK' : 'Set'}
        </button>
      </form>
    </div>,
    document.body,
  );
}
