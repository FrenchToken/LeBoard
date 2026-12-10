import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Without the standard header; the title is still announced. */
  bare?: boolean;
}

/**
 * Native modal dialog: focus containment, Escape and the backdrop come from the platform.
 * Children provide their own `.dialog__body` and `.dialog__foot`.
 */
export function Dialog({ open, onClose, title, description, children, size = 'md', className, bare = false }: DialogProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOnBackdrop = useRef(false);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`dialog dialog--${size}${className ? ` ${className}` : ''}`}
      aria-labelledby={bare ? undefined : titleId}
      aria-label={bare ? title : undefined}
      aria-describedby={description && !bare ? descriptionId : undefined}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onMouseDown={event => { pressedOnBackdrop.current = event.target === event.currentTarget; }}
      onClick={event => {
        if (pressedOnBackdrop.current && event.target === event.currentTarget) onClose();
        pressedOnBackdrop.current = false;
      }}
    >
      {open && (
        <div className="dialog__frame">
          {!bare && (
            <header className="dialog__head">
              <div>
                <h2 id={titleId} className="dialog__title">{title}</h2>
                {description && <p id={descriptionId} className="dialog__description">{description}</p>}
              </div>
              <button type="button" className="icon-btn" onClick={onClose} aria-label={t.common.close}>
                <X size={16} />
              </button>
            </header>
          )}
          {children}
        </div>
      )}
    </dialog>
  );
}
