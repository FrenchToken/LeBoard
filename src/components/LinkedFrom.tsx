import { useEffect } from 'react';
import { ChevronRight, FileText, Folder, Lock } from 'lucide-react';
import type { LinkedFrom as LinkedFromItem } from '../../shared/work-projects';
import { useI18n } from '../i18n';
import { useStoredChoice } from '../lib/hooks';
import { projectName, privateTitle } from '../lib/privateName';
import { usePrivacy } from '../lib/privacy';
import { isObserver } from '../lib/uiTelemetry';
import { Link, paths } from '../router';
import { projectHref, useHiddenProject } from './SubProjects';
import { privateRow } from '../lib/todayPage';

/*
 * #458: « Lié depuis », Obsidian's backlinks pane, at the end of a project page and of a page: the projects and pages that
 * link here, each with how (« contient ce projet », « l'a dans ses pages », « le cite dans son plan », « y renvoie dans
 * son texte »). One counted fold; its state is remembered. A private project is « Projet privé », opened by id; a private
 * page is « Page privée » with no link (its id may be made from its title). Both show again with « Show private »; an
 * observer never receives their titles or a private page's id (server: observerLinkedFrom).
 */
export function LinkedFrom({ items, onOpen }: { items: LinkedFromItem[]; onOpen?: () => void }) {
  const L = useI18n().t.planPage.linked;
  const { reveal, found } = usePrivacy();
  const hiddenProject = useHiddenProject();
  const hidden = (item: LinkedFromItem) => item.kind === 'project' ? hiddenProject(item) : !reveal && (item.private || !item.id || privateRow([item.title]));
  const anyHidden = items.some(hidden);
  useEffect(() => { if (anyHidden) found(); }, [anyHidden, found]);
  const [state, setState] = useStoredChoice('master-board.linked-from', 'open', ['open', 'closed'] as const);
  const open = state === 'open';
  const query = isObserver() ? '?observer=1' : '';
  return (
    <section className="lf" data-linked-from="" aria-labelledby="lf-title">
      <h2 className="lf__h" id="lf-title">
        <button type="button" className="lf__toggle" aria-expanded={open} onClick={() => setState(open ? 'closed' : 'open')}>
          <ChevronRight size={16} aria-hidden="true" className="lf__chev" />{L.title}<span className="lf__n">{items.length}</span>
        </button>
      </h2>
      {open && (!items.length ? <p className="lf__none">{L.none}</p> : (
        <ul className="lf__list">
          {items.map((item, index) => {
            const masked = hidden(item);
            const title = masked ? (item.kind === 'project' ? L.privateProject : L.privatePage)
              : item.kind === 'project' ? projectName(item.title, true) : privateTitle(item.title);
            const Icon = masked ? Lock : item.kind === 'project' ? Folder : FileText;
            const label = masked && item.kind === 'page' ? <span className="lf__a lf__a--private" data-linked-private="">{title}</span>
              : <Link className="lf__a" to={item.kind === 'project' ? projectHref({ id: item.id, slug: item.slug ?? item.id }, masked) : `${paths.artifacts(item.id)}${query}`}
                onClick={() => onOpen?.()} {...(masked ? { 'data-linked-private': '' } : {})}>{title}</Link>;
            return (
              <li key={masked ? `${item.kind}:private:${index}` : `${item.kind}:${item.id}`} className="lf__row" data-linked-kind={item.kind} data-linked-why={item.why}>
                <Icon size={16} aria-hidden="true" className="lf__icon" />
                {label}
                <span className="lf__why">{item.kind === 'project' ? L.project : L.page} · {L.why[item.why]}</span>
              </li>
            );
          })}
        </ul>
      ))}
    </section>
  );
}
