import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Trash2, X } from 'lucide-react';
import type { CatalogueEntry } from '../../shared/catalogue';
import { api, toFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { refreshCatalogue } from '../lib/catalogue';
import { isObserver } from '../lib/uiTelemetry';
import { DELETE_UNDO_MS, useUi } from '../state/ui';
import { ActionMenu, anchorOf, type Anchor } from './ChatControls';
import '../styles/todo-menu.css';

export interface LibraryDeleteTarget {
  kind: 'page' | 'document';
  id: string;
  title: string;
}

const listeners = new Set<() => void>();
let deletionVersion = 0;

/** Notify Library, Learn, and Deleted views that a page or document was deleted or restored. */
export function notifyLibraryDeletionChanged(): void {
  deletionVersion += 1;
  refreshCatalogue();
  for (const fn of listeners) fn();
}

export function subscribeLibraryDeletion(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useLibraryDeletionVersion(): number {
  const [version, setVersion] = useState(deletionVersion);
  useEffect(() => subscribeLibraryDeletion(() => setVersion(deletionVersion)), []);
  return version;
}

export function catalogueDeleteTarget(entry: CatalogueEntry | null | undefined): LibraryDeleteTarget | null {
  if (!entry) return null;
  if (entry.store === 'page') return { kind: 'page', id: entry.id, title: entry.title };
  if (entry.store === 'artifact') return { kind: 'document', id: entry.id, title: entry.title };
  return null;
}

/**
 * #600: immediate soft delete on any HTML page or native document (Library row, tree leaf, Learn row, or reader header).
 * Mirrors useCardDelete (#598): quiet hover/focus × button (.item-delete-btn), right-click « Supprimer » / « Delete » menu,
 * and a 6 s Undo toast. Hidden in observer mode. Nothing is erased from disk.
 */
export function useLibraryItemDelete(
  target: LibraryDeleteTarget | null,
  hooks?: { onDeleted?: () => void; onRestored?: () => void },
) {
  const { t } = useI18n();
  const D = t.catalogue.deletion;
  const { notify } = useUi();
  const [busy, setBusy] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<Anchor | null>(null);
  const live = !isObserver() && target !== null;

  async function remove() {
    if (!target || busy) return;
    setBusy(true);
    try {
      if (target.kind === 'page') await api.deletePage(target.id);
      else await api.deleteArtifact(target.id);
      notifyLibraryDeletionChanged();
      hooks?.onDeleted?.();
      const snapshot = target;
      notify({
        tone: 'neutral',
        title: m => snapshot.kind === 'page' ? m.catalogue.deletion.pageDeleted : m.catalogue.deletion.documentDeleted,
        detail: m => m.catalogue.deletion.deletedDetail,
        durationMs: DELETE_UNDO_MS,
        action: {
          label: m => m.catalogue.deletion.undo,
          run: () => {
            const restoreCall = snapshot.kind === 'page' ? api.restorePage(snapshot.id) : api.restoreArtifact(snapshot.id);
            void restoreCall.then(
              () => {
                notifyLibraryDeletionChanged();
                hooks?.onRestored?.();
                notify({ tone: 'success', title: m => m.catalogue.deletion.restored });
              },
              error => {
                notify({ tone: 'danger', title: m => m.catalogue.deletion.failed, detail: m => failureText(toFailure(error), m) });
              },
            );
          },
        },
      });
    } catch (error) {
      notify({ tone: 'danger', title: m => m.catalogue.deletion.failed, detail: m => failureText(toFailure(error), m) });
    } finally {
      setBusy(false);
    }
  }

  const contextMenuProps = !live ? {} : {
    'data-deletable-card': '' as const,
    ...(menuAnchor ? { 'data-menu-open': '' as const } : {}),
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
      event.preventDefault();
      event.stopPropagation();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      setMenuAnchor(keyboard
        ? anchorOf(event.currentTarget)
        : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY });
    },
  };

  const deleteButton: ReactNode = !live ? null : (
    <button
      type="button"
      className="item-delete-btn"
      data-delete-item={target.kind}
      data-delete-id={target.id}
      aria-label={D.deleteItem(target.title)}
      title={D.delete}
      disabled={busy}
      onClick={event => { event.preventDefault(); event.stopPropagation(); void remove(); }}
    >
      <X size={14} aria-hidden="true" />
    </button>
  );

  const menuElement: ReactNode = !live || !menuAnchor ? null : (
    <ActionMenu
      anchor={menuAnchor}
      align="start"
      label={target.title}
      className="todo-menu"
      entries={[
        { kind: 'item', key: 'delete', label: D.delete, icon: <Trash2 size={14} />, danger: true, disabled: busy, onSelect: () => void remove() },
      ]}
      onClose={() => setMenuAnchor(null)}
    />
  );

  return { contextMenuProps, deleteButton, menuElement, busy, remove };
}
