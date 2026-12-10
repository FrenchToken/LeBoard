import type { LinkedFrom, LocalProject, ProjectLink } from '../shared/work-projects';
import type { ProjectPlan } from '../shared/project-plan';
import { isCareerText } from '../shared/private-text';

/*
 * #458: « Lié depuis », Obsidian's backlinks pane. What links to a page or a project, from what the Board already
 * stores: a project's links and its Home or audit slot, a plan (NOW, its link, a shared step, a resource), a parent, and
 * the text of each page's latest version (an address `/artifacts/<id>` or `/projects/<slug>` in it). The page text is
 * read once per version (its sha256), then kept in memory: a version's HTML never changes.
 */

export interface BacklinkSources {
  projects(): LocalProject[];
  links(): ProjectLink[];
  /** The page ids a project designated as its Home and its audit. */
  slots(projectId: string): (string | null)[];
  plan(projectId: string): ProjectPlan | null;
  /**
   * Every page's latest version: id, title, sha256, and `private` by the Board's page rule (shared/catalogue.ts:
   * `isLocalOnlyPage`: career, `private: true` or private space in its facts, a link from a private local project, or
   * `localOnly`). A career word in the title makes it private too.
   */
  pages(): { id: string; title: string; sha256: string; private?: boolean }[];
  /** The Board's port: a full address counts only on the Board's own origin. Default 47831. */
  port?: number;
  /** A version's HTML by its sha256. Throws when it is gone. */
  html(sha256: string): Buffer;
}

export type BacklinkTarget = { kind: 'page'; id: string } | { kind: 'project'; id: string };

/*
 * A Board address in a page's text: a Board-relative path (`/artifacts/<id>`, `/projects/<slug|id>`) or the same path on
 * the Board's own origin (`http://127.0.0.1:<port>`, `localhost`, `[::1]`). The path must start a value: after a quote,
 * a space, `(`, `=`, `>` or the text's start. `https://example.com/artifacts/x` or `/docs/projects/y` is not the Board.
 */
const START = String.raw`(?<![^\s"'(<>=\[,;\x60])`;
const origin = (port: number) => String.raw`(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):${port})?`;
const addressRule = (port: number) => new RegExp(String.raw`${START}${origin(port)}\/(artifacts|projects)\/((?:board(?::|%3A)[0-9a-f-]{36})|[a-z0-9][a-z0-9-]{0,79})(?![a-z0-9:%-])`, 'gi');

/** The Board addresses a page's text names: `/artifacts/<id>` and `/projects/<slug or id>`. Pure, for tests. */
export function pageAddresses(html: string, port = 47831): { pages: Set<string>; projects: Set<string> } {
  const pages = new Set<string>(), projects = new Set<string>();
  for (const match of html.matchAll(addressRule(port))) {
    // A project address may carry its id (`board:<uuid>`), URL-encoded or not.
    const name = match[2].toLowerCase().replace(/^board%3a/, 'board:');
    if (match[1].toLowerCase() === 'artifacts') { if (!name.startsWith('board:')) pages.add(name); }
    else projects.add(name);
  }
  return { pages, projects };
}

const boardPath = (link: string | null | undefined) => link?.match(/^\/(artifacts|projects)\/([^/?#]+)/) ?? null;

export class BacklinkIndex {
  private texts = new Map<string, { pages: Set<string>; projects: Set<string> }>();
  constructor(private sources: BacklinkSources) {}

  private addresses(page: { sha256: string }) {
    let found = this.texts.get(page.sha256);
    if (!found) {
      try { found = pageAddresses(this.sources.html(page.sha256).toString('utf8'), this.sources.port); }
      catch { found = { pages: new Set(), projects: new Set() }; }
      this.texts.set(page.sha256, found);
    }
    return found;
  }

  /** What links to a page or a project, projects first (parent, then by title), then pages by title. Never itself. */
  linkedFrom(target: BacklinkTarget): LinkedFrom[] {
    const projects = this.sources.projects();
    const byId = new Map(projects.map(project => [project.id, project]));
    const self = target.kind === 'project' ? byId.get(target.id) ?? null : null;
    // The names this target answers to in an address.
    const names = new Set(target.kind === 'page' ? [target.id] : self ? [self.id, self.slug] : [target.id]);
    const found = new Map<string, LinkedFrom>();
    const rank = { parent: 0, link: 1, plan: 2, mention: 3 } as const;
    const add = (item: LinkedFrom) => {
      const key = `${item.kind}:${item.id}`, old = found.get(key);
      if (!old || rank[item.why] < rank[old.why]) found.set(key, item);
    };
    const project = (owner: LocalProject, why: LinkedFrom['why']) => add({ kind: 'project', id: owner.id, slug: owner.slug, title: owner.title, private: owner.private, why });

    if (self?.parentId) { const parent = byId.get(self.parentId); if (parent) project(parent, 'parent'); }
    if (target.kind === 'page') {
      for (const link of this.sources.links()) if (link.kind === 'page' && link.ref === target.id) { const owner = byId.get(link.projectId); if (owner) project(owner, 'link'); }
      for (const owner of projects) if (this.sources.slots(owner.id).includes(target.id)) project(owner, 'link');
    }
    for (const owner of projects) {
      if (owner.id === self?.id) continue;
      const plan = this.sources.plan(owner.id);
      if (!plan) continue;
      const nowPath = boardPath(plan.now?.link);
      const named = (nowPath && (target.kind === 'page' ? nowPath[1] === 'artifacts' : nowPath[1] === 'projects') && names.has(decodeURIComponent(nowPath[2])))
        || (target.kind === 'project' && !!plan.now?.sameAs && names.has(plan.now.sameAs))
        || (target.kind === 'page' && plan.resources.some(resource => resource.kind === 'page' && resource.ref === target.id));
      if (named) project(owner, 'plan');
    }
    for (const page of this.sources.pages()) {
      if (target.kind === 'page' && page.id === target.id) continue;
      const addresses = this.addresses(page);
      const hit = target.kind === 'page' ? addresses.pages.has(target.id) : [...names].some(name => addresses.projects.has(name.toLowerCase()));
      if (hit) add({ kind: 'page', id: page.id, title: page.title, private: page.private === true || isCareerText(page.title), why: 'mention' });
    }
    return [...found.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'project' ? -1 : 1) || rank[a.why] - rank[b.why] || a.title.localeCompare(b.title));
  }
}

/** A project an observer never names: `private: true`, or a career word in its title. */
export const projectHidden = (project: { private: boolean; title: string }) => project.private || isCareerText(project.title);

/**
 * #458 round 3: « Lié depuis » as an observer (`?observer=1`, its cookie) receives it. A private page keeps no title and
 * no id; a private project keeps its id (a `board:<uuid>`, it opens by it), never its title or slug.
 */
export function observerLinkedFrom(items: LinkedFrom[]): LinkedFrom[] {
  return items.map(item => {
    if (item.kind === 'page') return item.private || isCareerText(item.title) ? { kind: 'page', id: '', title: '', private: true, why: item.why } : item;
    return projectHidden(item) ? { kind: 'project', id: item.id, slug: item.id, title: '', private: true, why: item.why } : item;
  });
}
