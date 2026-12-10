import { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, PinOff, RotateCcw, Sparkles, X, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import { isCorePage, sidebarPreferences, useSidebarPreferences, type SidebarPage, type SidebarPlacement } from '../lib/sidebarPreferences';
import {
  useWorkspaceSidebar,
  workspaceSidebar,
  type WorkspaceSectionId,
  type WorkspaceSidebarPreset,
} from '../lib/workspaceSidebar';
import { useCatalogue } from '../lib/catalogue';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { usePrivacy } from '../lib/privacy';
import { inPrivateProject } from '../lib/libraryFolders';
import { privateRow } from '../lib/todayPage';

export interface SidebarNavDescriptor {
  id: SidebarPage;
  label: string;
  icon: LucideIcon;
}

interface SidebarCustomizeDialogProps {
  open: boolean;
  onClose: () => void;
  navItems: readonly SidebarNavDescriptor[];
}

const SECTION_LABELS: Record<WorkspaceSectionId, { fr: string; en: string; hintFr: string; hintEn: string }> = {
  nav: {
    fr: 'Navigation principale',
    en: 'Primary navigation',
    hintFr: 'Aujourd’hui, Boîte de réception et tes onglets choisis.',
    hintEn: 'Today, Inbox and your chosen tabs.',
  },
  favorites: {
    fr: 'Favoris (pages épinglées)',
    en: 'Favorites (pinned pages)',
    hintFr: 'Accès direct aux pages épinglées dans la barre.',
    hintEn: 'Quick access to pages pinned in the sidebar.',
  },
  workspace: {
    fr: 'Projets & pages',
    en: 'Projects & pages',
    hintFr: 'Tes projets locaux, leurs pages imbriquées, les dépôts et les pages libres.',
    hintEn: 'Your local projects, nested pages, repos and standalone pages.',
  },
  more: {
    fr: 'Outils (tiroir repliable)',
    en: 'Tools (collapsible drawer)',
    hintFr: 'Agents, Calendrier, Apprendre, Workflows et Notes regroupés au calme.',
    hintEn: 'Agents, Calendar, Learn, Workflows and Notes neatly tucked away.',
  },
  threads: {
    fr: 'Fils de travail récents',
    en: 'Recent work threads',
    hintFr: 'Raccourcis vers les derniers fils actifs.',
    hintEn: 'Shortcuts to recent active threads.',
  },
};

export function SidebarCustomizeDialog({ open, onClose, navItems }: SidebarCustomizeDialogProps) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sidebarPrefs = useSidebarPreferences();
  const wsPrefs = useWorkspaceSidebar();
  const catalogue = useCatalogue();
  const privacy = usePrivacy();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  if (!open) return null;

  const entryByKey = new Map((catalogue.data?.entries ?? []).map(e => [e.key, e]));
  const visiblePinned = wsPrefs.pinnedPages.flatMap(key => {
    const entry = entryByKey.get(key);
    if (!entry) return [];
    if (entry.private || entry.space === 'private' || (!privacy.reveal && (inPrivateProject(entry) || privateRow([entry])))) return [];
    return [entry];
  });

  const navById = new Map(navItems.map(item => [item.id, item]));
  const orderedNav = sidebarPrefs.order.flatMap(id => {
    const item = navById.get(id);
    return item ? [item] : [];
  });

  const presets: { id: WorkspaceSidebarPreset; label: string; desc: string }[] = [
    {
      id: 'default',
      label: fr ? 'Standard (défaut)' : 'Default (all modules)',
      desc: fr ? 'Les 9 espaces principaux dans la barre ; tes pages et projets vivent dans Library.' : 'All 9 main modules directly in the sidebar; pages and projects live inside Library.',
    },
    {
      id: 'notion-fluid',
      label: fr ? 'Arborescence dans la barre' : 'Sidebar Page Tree',
      desc: fr ? 'Affiche aussi tes Projets & pages directement dans la barre gauche.' : 'Also displays your Projects and nested pages directly inside the left sidebar.',
    },
    {
      id: 'calm',
      label: fr ? 'Barre compacte (4 onglets)' : 'Compact (4 tabs)',
      desc: fr ? 'Garde Aujourd’hui, Inbox, Work et Library en haut, et replie le reste.' : 'Keeps Today, Inbox, Work and Library on top, and folds the rest.',
    },
    {
      id: 'agent-cockpit',
      label: fr ? 'Cockpit Agents' : 'Agent Cockpit',
      desc: fr ? 'Met en avant Agents, Inbox, Work, Apprendre et les fils récents.' : 'Spotlights Agents, Inbox, Work, Learn and recent threads.',
    },
  ];

  const placementLabels: Record<SidebarPlacement, string> = {
    main: fr ? 'Barre' : 'Main',
    more: fr ? 'Outils' : 'Tools',
    hidden: fr ? 'Masqué' : 'Hidden',
  };

  return (
    <dialog
      ref={dialogRef}
      className="ws-customize-dialog"
      aria-label={fr ? 'Personnaliser la barre latérale' : 'Customize sidebar'}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <header className="ws-customize__head">
        <div>
          <h2>{fr ? 'Personnaliser la barre latérale' : 'Customize sidebar'}</h2>
          <p className="ws-customize__sub">
            {fr
              ? 'Choisis ce qui vit dans ta barre : affiche ou masque Work, Notes, Calendrier, réordonne les sections et épingle tes pages.'
              : 'Choose what lives in your sidebar: show or hide Work, Notes, Calendar, reorder sections, and pin your pages.'}
          </p>
        </div>
        <button type="button" className="icon-btn" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div className="ws-customize__body">
        <section className="ws-customize__block" aria-label={fr ? 'Préréglages rapides' : 'Quick presets'}>
          <h3 className="ws-customize__title">
            <Sparkles size={14} aria-hidden="true" />
            <span>{fr ? 'Préréglages rapides' : 'Quick presets'}</span>
          </h3>
          <div className="ws-customize__presets">
            {presets.map(preset => (
              <button
                key={preset.id}
                type="button"
                className="ws-customize__preset"
                data-sidebar-preset={preset.id}
                {...observerLock(t.workPage.readOnly)}
                onClick={unlessObserver(() => workspaceSidebar.applyPreset(preset.id))}
              >
                <strong>{preset.label}</strong>
                <span>{preset.desc}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="ws-customize__block" aria-label={fr ? 'Sections de la barre' : 'Sidebar sections'}>
          <h3 className="ws-customize__title">{fr ? 'Sections de la barre' : 'Sidebar sections'}</h3>
          <ul className="ws-customize__list">
            {wsPrefs.sections.map((section, index) => {
              const meta = SECTION_LABELS[section.id];
              const isNav = section.id === 'nav';
              return (
                <li key={section.id} className="ws-customize__row" data-customize-section={section.id}>
                  <div className="ws-customize__row-info">
                    <strong>{fr ? meta.fr : meta.en}</strong>
                    <span>{fr ? meta.hintFr : meta.hintEn}</span>
                  </div>
                  <div className="ws-customize__row-controls">
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      disabled={index === 0}
                      aria-label={fr ? 'Monter la section' : 'Move section up'}
                      {...observerLock(t.workPage.readOnly)}
                      onClick={unlessObserver(() => {
                        const prev = wsPrefs.sections[index - 1];
                        if (prev) workspaceSidebar.moveSection(section.id, prev.id, 'before');
                      })}
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      disabled={index === wsPrefs.sections.length - 1}
                      aria-label={fr ? 'Descendre la section' : 'Move section down'}
                      {...observerLock(t.workPage.readOnly)}
                      onClick={unlessObserver(() => {
                        const next = wsPrefs.sections[index + 1];
                        if (next) workspaceSidebar.moveSection(section.id, next.id, 'after');
                      })}
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`btn btn--sm ${section.visible ? 'btn--secondary' : 'btn--ghost'}`}
                      disabled={isNav}
                      aria-pressed={section.visible}
                      {...observerLock(t.workPage.readOnly)}
                      onClick={unlessObserver(() => workspaceSidebar.setSectionVisible(section.id, !section.visible))}
                    >
                      {section.visible ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}
                      <span>{section.visible ? (fr ? 'Visible' : 'Shown') : (fr ? 'Masquée' : 'Hidden')}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="ws-customize__block" aria-label={fr ? 'Onglets de navigation' : 'Navigation tabs'}>
          <div className="ws-customize__block-head">
            <h3 className="ws-customize__title">{fr ? 'Onglets & vues' : 'Tabs & views'}</h3>
            <label className="ws-customize__toggle-inline">
              <input
                type="checkbox"
                checked={sidebarPrefs.tickets === 'hidden'}
                {...observerLock(t.workPage.readOnly)}
                onChange={unlessObserver(e => workspaceSidebar.setWorkAsWorkspaceView(e.target.checked))}
              />
              <span>{fr ? 'Masquer Work de la barre (utiliser des pages libres)' : 'Hide Work tab (use free workspace pages instead)'}</span>
            </label>
          </div>
          <ul className="ws-customize__list">
            {orderedNav.map(item => {
              const Icon = item.icon;
              const currentPlace = sidebarPrefs[item.id];
              const locked = isCorePage(item.id);
              return (
                <li key={item.id} className="ws-customize__row" data-customize-page={item.id}>
                  <div className="ws-customize__row-name">
                    <Icon size={15} aria-hidden="true" />
                    <span>{item.label}</span>
                    {locked && <span className="ws-customize__core-tag">{fr ? 'Cœur' : 'Core'}</span>}
                  </div>
                  <div className="ws-customize__segmented" role="group" aria-label={item.label}>
                    {(['main', 'more', 'hidden'] as const).map(place => (
                      <button
                        key={place}
                        type="button"
                        className={currentPlace === place ? 'is-on' : undefined}
                        aria-pressed={currentPlace === place}
                        disabled={locked && place !== 'main'}
                        {...observerLock(t.workPage.readOnly)}
                        onClick={unlessObserver(() => {
                          sidebarPreferences.set(item.id, place);
                          if (item.id === 'tickets') {
                            workspaceSidebar.setWorkAsWorkspaceView(place === 'hidden', false);
                          }
                        })}
                      >
                        {placementLabels[place]}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        {visiblePinned.length > 0 && (
          <section className="ws-customize__block" aria-label={fr ? 'Pages épinglées' : 'Pinned pages'}>
            <h3 className="ws-customize__title">{fr ? 'Pages épinglées' : 'Pinned pages'}</h3>
            <ul className="ws-customize__list">
              {visiblePinned.map((entry, index) => (
                <li key={entry.key} className="ws-customize__row">
                  <div className="ws-customize__row-name">
                    <span className="ws-tree__emoji" aria-hidden="true">{entry.icon || '📄'}</span>
                    <span>{entry.title}</span>
                  </div>
                  <div className="ws-customize__row-controls">
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      disabled={index === 0}
                      aria-label={fr ? 'Monter' : 'Move up'}
                      {...observerLock(t.workPage.readOnly)}
                      onClick={unlessObserver(() => {
                        const prev = visiblePinned[index - 1];
                        if (prev) workspaceSidebar.reorderPinnedPages(entry.key, prev.key, 'before');
                      })}
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      disabled={index === visiblePinned.length - 1}
                      aria-label={fr ? 'Descendre' : 'Move down'}
                      {...observerLock(t.workPage.readOnly)}
                      onClick={unlessObserver(() => {
                        const next = visiblePinned[index + 1];
                        if (next) workspaceSidebar.reorderPinnedPages(entry.key, next.key, 'after');
                      })}
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      aria-label={fr ? 'Désépingler' : 'Unpin'}
                      {...observerLock(t.workPage.readOnly)}
                      onClick={unlessObserver(() => workspaceSidebar.unpinPage(entry.key))}
                    >
                      <PinOff size={13} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <footer className="ws-customize__foot">
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          {...observerLock(t.workPage.readOnly)}
          onClick={unlessObserver(() => {
            workspaceSidebar.reset();
            sidebarPreferences.reset();
          })}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>{fr ? 'Tout réinitialiser' : 'Reset all'}</span>
        </button>
        <button type="button" className="btn btn--primary btn--sm" onClick={onClose}>
          {fr ? 'Terminé' : 'Done'}
        </button>
      </footer>
    </dialog>
  );
}
