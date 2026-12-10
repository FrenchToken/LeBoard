import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useI18n } from '../i18n';
import { toggleFolded, useFolded, type FoldableColumn } from '../lib/columns';

/**
 * Folds or unfolds one column, in place: the same button, the same spot, either way.
 * `controls`: the id of the column it folds, when that column is in the page.
 */
export function FoldButton({ column, controls, shortcut, shortcutLabel = shortcut, className = '', folded: appliedFolded, disabled = false, onToggle }: {
  column: FoldableColumn; controls?: string; shortcut?: string; shortcutLabel?: string; className?: string; folded?: boolean; disabled?: boolean;
  /** Replaces the saved fold choice, e.g. to open a column over the page when it has no room beside it. */
  onToggle?: () => void;
}) {
  const { t } = useI18n();
  const choice = useFolded(column);
  const folded = appliedFolded ?? choice;
  const F = t.nav.fold;
  const label = column === 'sidebar' ? (folded ? F.showSidebar : F.hideSidebar) : (folded ? F.showColumn : F.hideColumn);
  const Icon = folded ? PanelLeftOpen : PanelLeftClose;
  return (
    <button type="button" className={`icon-btn fold-btn ${className}`.trim()} data-fold-column={column} data-guide-id={column === 'sidebar' ? 'sidebar-collapse' : `fold-${column}`} aria-expanded={!folded} aria-controls={controls} disabled={disabled}
      aria-label={label} aria-keyshortcuts={shortcut} title={disabled ? F.widen : shortcutLabel ? `${label} (${shortcutLabel})` : label} onClick={() => onToggle ? onToggle() : toggleFolded(column)}>
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}
