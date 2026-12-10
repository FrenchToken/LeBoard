import { useRef, useState } from 'react';
import { Ellipsis, Eye, RotateCcw, Shield, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import { sidebarPreferences, type SidebarPage } from '../lib/sidebarPreferences';
import { workspaceSidebar } from '../lib/workspaceSidebar';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';

export function SidebarActions({
  hidden,
  onCustomize,
  onPrivateWords,
}: {
  hidden: { id: SidebarPage; label: string; icon: LucideIcon }[];
  onCustomize?: () => void;
  onPrivateWords?: () => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const N = t.nav.arrange;
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const entries: MenuEntry[] = [];
  if (onCustomize) {
    entries.push({
      kind: 'item',
      key: 'customize',
      label: fr ? 'Personnaliser la barre…' : 'Customize sidebar…',
      icon: <SlidersHorizontal size={14} />,
      onSelect: onCustomize,
    });
  }
  if (onPrivateWords) {
    entries.push({
      kind: 'item',
      key: 'private-words',
      label: t.privacy.settings,
      icon: <Shield size={14} />,
      onSelect: onPrivateWords,
    });
  }
  if (hidden.length) entries.push({ kind: 'submenu', key: 'hidden', label: N.hiddenPages, icon: <Eye size={14} />, entries: hidden.map(({ id, label, icon: Icon }) => ({
    kind: 'item', key: id, label, icon: <Icon size={14} />, onSelect: () => sidebarPreferences.move(id, 'main'),
  })) });
  if (entries.length) entries.push({ kind: 'separator', key: 'sep' });
  entries.push({
    kind: 'item',
    key: 'reset',
    label: N.reset,
    icon: <RotateCcw size={14} />,
    onSelect: () => {
      sidebarPreferences.reset();
      workspaceSidebar.reset();
    },
  });
  return <>
    <button ref={button} type="button" data-sidebar-actions data-guide-id="sidebar-customize" className="icon-btn icon-btn--sm sidebar__actions" aria-label={N.actions} title={N.actions}
      aria-haspopup="menu" aria-expanded={anchor !== null} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
      <Ellipsis size={16} aria-hidden="true" />
    </button>
    {anchor && <ActionMenu anchor={anchor} label={N.actions} entries={entries} align="start" onClose={focus => { setAnchor(null); if (focus) button.current?.focus({ preventScroll: true }); }} />}
  </>;
}
