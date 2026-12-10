import { useId, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useI18n } from '../../i18n';
import type { ToolState } from '../../lib/chatThread';
import { ToolBadge } from './Thread';

/**
 * #471: work hidden by the « Tool calls » setting, as one quiet line: « 3 tool calls ». It opens in place and shows the
 * same rows as « Show all ». A failure or a run still going keeps its badge, so a hidden problem is never silent.
 */
export function ToolFold({ tools, messages = 0, other = 0, state, open, onToggle, children }: {
  tools: number; messages?: number; other?: number; state: ToolState; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const summary = t.reader.fold.label(tools, messages, other);
  return <div className={`tool-fold${open ? ' is-open' : ''}`} data-tool-fold={state}>
    <button type="button" className="tool-fold__head" aria-expanded={open} aria-controls={id} aria-label={t.reader.fold.open(summary)} onClick={onToggle}>
      <ChevronRight size={13} className="ract__chevron" aria-hidden="true" />
      <span className="tool-fold__summary">{summary}</span>
      {state !== 'ok' ? <ToolBadge state={state} /> : null}
    </button>
    {open ? <div className="tool-fold__rows" id={id}>{children}</div> : null}
  </div>;
}
