import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';

/**
 * #491: his own answer, whole. The box keeps its height (it scrolls); a double-click on the text, or the text button, opens it in place
 * and « Show less » closes it. The button shows only when the text is taller than the box.
 */
export function ExpandableAnswer({ children, className = '' }: { children: ReactNode; className?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false), [cut, setCut] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = box.current; if (!node) return;
    const measure = () => setCut(open || node.scrollHeight > node.clientHeight + 1);
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    watch?.observe(node);
    return () => watch?.disconnect();
  });
  return <div className={`answer-whole ${open ? 'is-open' : ''} ${className}`.trim()}>
    <div ref={box} className="answer-whole__text" onDoubleClick={() => { if (cut) setOpen(value => !value); }}>{children}</div>
    {cut && <button type="button" className="answer-whole__toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? t.common.showLessAnswer : t.common.showFullAnswer}</button>}
  </div>;
}
