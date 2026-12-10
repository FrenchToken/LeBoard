import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronRight, ListTree } from 'lucide-react';
import type { ArtifactSummary } from '../../shared/artifacts';
import { Link } from '../router';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { outlineKey, readOutline } from '../lib/documentReads';
import type { DocSection } from '../lib/nativeDocument';
import type { ReaderHere } from '../views/NativeReader';
import { currentBranch, type TreeNode } from '../lib/tree';

export { currentBranch, type TreeNode } from '../lib/tree';

/*
 * One navigation tree, Obsidian-style, for every reading space: a course's
 * documents and their sections (Courses), Apprendre's collections, resources
 * and concepts, and the documents kept elsewhere. The tree is plain data:
 * each row is a link (or a heading that opens and closes), with an optional
 * count and muted hint; children are given, or read when the row opens.
 *
 * Every row is a link or a button. Tab enters the tree; Up and Down move
 * between visible rows, Home and End go to the first and last; Right opens a
 * row (or goes to its first child), Left closes it (or goes to its parent);
 * Enter follows the link. On a narrow page the tree folds behind a toggle
 * (the place shows `.ctree__toggle`); following a link closes the fold.
 */

export interface TreeText {
  /** The navigation's name, for assistive technology. */
  label: string;
  /** The narrow toggle's words. */
  toggle: string;
  show: (title: string) => string;
  hide: (title: string) => string;
  loading: string;
  failed: string;
  /** A row whose children turned out empty (a document without sections). */
  noChildren: string;
  count: (n: number, node: TreeNode) => string;
}

/** The deepest page shown, for the narrow toggle's line. */
function currentPage(nodes: TreeNode[]): TreeNode | null {
  let found: TreeNode | null = null;
  const walk = (list: TreeNode[]) => list.forEach(node => { if (node.current === 'page') found = node; walk(node.children ?? []); });
  walk(nodes);
  return found;
}

export function KnowledgeTree({ nodes, text, root, empty, className, folded = false, onNavigate }: {
  nodes: TreeNode[]; text: TreeText;
  /** Behind its toggle, whatever the page's width (the place decides: a narrow page, the assistant open). */
  folded?: boolean;
  /** A first row above everything (a course's title). */
  root?: { label: string; to: string; current: boolean };
  /** Said when there is no row at all. */
  empty?: string;
  className?: string;
  onNavigate?: () => void;
}) {
  const panelId = useId();
  const nav = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const branch = useMemo(() => currentBranch(nodes), [nodes]);
  const branchKey = branch.join('\n');
  // The reader's own choices; a row without one follows its default.
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  // A row that becomes current opens its branch, whatever was chosen before.
  useEffect(() => {
    if (!branch.length) return;
    setChosen(previous => {
      if (branch.every(id => previous.get(id) !== false)) return previous;
      const next = new Map(previous);
      branch.forEach(id => next.delete(id));
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchKey]);
  const defaults = useMemo(() => {
    const out = new Set(branch);
    const walk = (list: TreeNode[]) => list.forEach(node => { if (node.open) out.add(node.id); walk(node.children ?? []); });
    walk(nodes);
    return out;
  }, [nodes, branch]);
  const isOpen = (id: string) => chosen.get(id) ?? defaults.has(id);
  const setNode = (id: string, value: boolean) => setChosen(previous => new Map(previous).set(id, value));

  // The current row stays in view in a long tree, when it changes.
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[data-tree-item][aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [branchKey]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && open) { setOpen(false); nav.current?.querySelector<HTMLElement>('.ctree__toggle')?.focus(); return; }
    const target = event.target as HTMLElement;
    if (!target.matches('[data-tree-item]') || !nav.current) return;
    const items = [...nav.current.querySelectorAll<HTMLElement>('[data-tree-item]')].filter(item => item.getClientRects().length > 0);
    const index = items.indexOf(target);
    const focus = (item: HTMLElement | null | undefined) => { if (item) { event.preventDefault(); item.focus(); } };
    const id = target.dataset.treeNode;
    switch (event.key) {
      case 'ArrowDown': focus(items[index + 1]); break;
      case 'ArrowUp': focus(items[index - 1]); break;
      case 'Home': focus(items[0]); break;
      case 'End': focus(items[items.length - 1]); break;
      case 'ArrowRight':
        if (id && !isOpen(id)) { event.preventDefault(); setNode(id, true); } else if (id) focus(items[index + 1]);
        break;
      case 'ArrowLeft':
        if (id && isOpen(id)) { event.preventDefault(); setNode(id, false); } else if (target.dataset.treeParent) {
          focus(nav.current.querySelector<HTMLElement>(`[data-tree-node="${CSS.escape(target.dataset.treeParent)}"]`));
        }
        break;
      default:
    }
  }

  const went = () => { setOpen(false); onNavigate?.(); };
  const here = currentPage(nodes);
  return (
    <nav ref={nav} className={`ctree${folded ? ' ctree--folded' : ''}${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`} aria-label={text.label} onKeyDown={onKeyDown}>
      <button type="button" className="ctree__toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>
        <ListTree size={16} aria-hidden="true" />
        <span className="ctree__toggle-text">{text.toggle}</span>
        {here && <span className="ctree__toggle-here">{here.label}</span>}
        <ChevronRight size={15} className="ctree__toggle-chev" aria-hidden="true" />
      </button>
      <div id={panelId} className="ctree__panel">
        {root && (
          <Link to={root.to} className={`ctree__root${root.current ? ' is-current' : ''}`} aria-current={root.current ? 'page' : undefined} data-tree-item="" onClick={went}>
            {root.label}
          </Link>
        )}
        {nodes.length === 0
          ? empty && <p className="ctree__note">{empty}</p>
          : <Rows nodes={nodes} parent={null} grouped text={text} isOpen={isOpen} setNode={setNode} onGo={went} />}
      </div>
    </nav>
  );
}

interface RowsProps {
  nodes: TreeNode[]; parent: TreeNode | null; grouped: boolean; text: TreeText;
  isOpen: (id: string) => boolean; setNode: (id: string, value: boolean) => void; onGo: () => void; id?: string;
}

/** A list of rows: under a heading at the same indent, under a page indented on a hairline. */
function Rows({ nodes, parent, grouped, text, isOpen, setNode, onGo, id }: RowsProps) {
  return (
    <ul id={id} className={grouped ? 'ctree__docs' : 'ctree__sections'}>
      {nodes.map(node => <Row key={node.id} node={node} parent={parent} text={text} isOpen={isOpen} setNode={setNode} onGo={onGo} />)}
    </ul>
  );
}

function Row({ node, parent, text, isOpen, setNode, onGo }: { node: TreeNode; parent: TreeNode | null } & Omit<RowsProps, 'nodes' | 'parent' | 'grouped'>) {
  const listId = useId();
  const variant = node.variant ?? (parent && parent.variant !== 'group' ? 'sub' : 'item');
  const expandable = Boolean(node.children?.length || node.load);
  const open = expandable && isOpen(node.id);
  const toggle = () => setNode(node.id, !open);
  const rowClass = variant === 'group' ? 'ctree__group' : variant === 'sub' ? 'ctree__section' : 'ctree__link';
  const counted = node.count !== undefined && node.count > 0;
  const body = (
    <>
      <span className="ctree__text">{node.label}{node.hint && <span className="ctree__hint"><span aria-hidden="true"> · </span>{node.hint}</span>}</span>
      {counted && <Count n={node.count ?? 0} words={text.count(node.count ?? 0, node)} />}
    </>
  );

  if (node.missing) {
    return (
      <li className="ctree__doc is-missing">
        <span className="ctree__row"><span className="ctree__twist" aria-hidden="true" /><span className={rowClass}><span className="ctree__text">{node.label}</span></span></span>
        <span className="ctree__note">{node.missing}</span>
      </li>
    );
  }

  const current = node.current === 'page' ? 'page' : node.current === 'location' ? 'location' : undefined;
  return (
    <li className={`ctree__doc ctree__doc--${variant}${node.current ? ' is-current' : ''}`}>
      <span className="ctree__row">
        {expandable
          ? (
            <button type="button" className="ctree__twist" aria-expanded={open} aria-controls={open ? listId : undefined}
              aria-label={open ? text.hide(node.label) : text.show(node.label)} title={open ? text.hide(node.label) : text.show(node.label)} onClick={toggle}>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )
          : variant !== 'sub' && <span className="ctree__twist" aria-hidden="true" />}
        {node.to
          ? (
            <Link to={node.to} className={`${rowClass}${node.current ? ' is-current' : ''}`} aria-current={current} title={node.title}
              data-tree-item="" data-tree-node={expandable ? node.id : undefined} data-tree-parent={parent?.id}
              onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                if (node.onGo && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); node.onGo(); }
                onGo();
              }}>
              {body}
            </Link>
          )
          : expandable
            ? (
              <button type="button" className={rowClass} aria-expanded={open} aria-controls={open ? listId : undefined} title={node.title}
                data-tree-item="" data-tree-node={node.id} data-tree-parent={parent?.id} onClick={toggle}>
                {body}
              </button>
            )
            // A heading with nothing under it yet: said, not offered.
            : <span className={`${rowClass} is-static`} title={node.title}>{body}</span>}
      </span>
      {open && (node.children?.length
        ? <Rows id={listId} nodes={node.children} parent={node} grouped={variant === 'group'} text={text} isOpen={isOpen} setNode={setNode} onGo={onGo} />
        : node.load && <Loaded id={listId} node={node} grouped={variant === 'group'} text={text} isOpen={isOpen} setNode={setNode} onGo={onGo} />)}
    </li>
  );
}

/** Children read when their row opens; the reading is said, and a failure too. */
function Loaded({ node, grouped, text, isOpen, setNode, onGo, id }: { node: TreeNode; grouped: boolean } & Omit<RowsProps, 'nodes' | 'parent' | 'grouped'>) {
  const load = node.load!;
  const resource = useResource(load.key, (key: string) => load.read(key));
  if (!resource.data) return <ul id={id} className={grouped ? 'ctree__docs' : 'ctree__sections'}><li className="ctree__note" role="status">{resource.error ? text.failed : text.loading}</li></ul>;
  if (resource.data.length === 0) return <ul id={id} className={grouped ? 'ctree__docs' : 'ctree__sections'}><li className="ctree__note">{text.noChildren}</li></ul>;
  return <Rows id={id} nodes={resource.data} parent={node} grouped={grouped} text={text} isOpen={isOpen} setNode={setNode} onGo={onGo} />;
}

/** A count: the figure on screen, the words for a screen reader and on hover. */
function Count({ n, words }: { n: number; words: string }) {
  return <span className="ctree__count" title={words}><span aria-hidden="true">{n}</span><span className="sr-only">, {words}</span></span>;
}

/* ───────────── Documents and their sections, as rows ───────────── */

/**
 * A document's sections as tree rows: each opens the document at its
 * heading. `here`: the open document, where a section is a scroll away and
 * the one you are reading is marked.
 */
export function sectionNodes(docId: string, link: string, sections: DocSection[], here?: ReaderHere): TreeNode[] {
  return sections.map(section => ({
    id: `${docId}#${section.id}`, label: section.text, to: `${link}#${section.anchor}`, variant: 'sub' as const,
    count: section.questions || undefined,
    current: here?.section === section.id ? 'location' as const : undefined,
    onGo: here ? () => here.go(section.id) : undefined,
  }));
}

/** A document's row: its sections read when it opens, or given live by the reader when it is the one open. */
export function documentNode(input: {
  id: string; artifact: ArtifactSummary | null; title: string; link: string; attempts: number; current: boolean; here?: ReaderHere; missing: string;
  /** The row's own ID when the same document can be listed twice in one tree. */
  key?: string;
}): TreeNode {
  const { id, artifact, title, link, attempts, current, here } = input;
  const key = input.key ?? id;
  if (!artifact) return { id: key, label: id, missing: input.missing };
  return {
    id: key, label: title, to: link, variant: 'item', count: artifact.questionCount || undefined, current: current ? 'page' : undefined, title: artifact.title,
    ...(current && here
      ? { children: sectionNodes(key, link, here.sections, here) }
      : { load: { key: outlineKey(artifact, attempts), read: (outline: string) => readOutline(outline).then(read => sectionNodes(key, link, read.sections)) } }),
  };
}
