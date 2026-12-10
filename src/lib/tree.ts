/*
 * A navigation tree as plain data, shared by every reading space (Courses,
 * Apprendre, the documents kept elsewhere): see components/KnowledgeTree.
 */

export interface TreeNode {
  /** Unique in the tree. */
  id: string;
  label: string;
  /** The page this row opens. Without it the row is a heading that opens and closes its children. */
  to?: string;
  /** In the page already open: done instead of a new address (a section of the open document). `to` stays its address. */
  onGo?: () => void;
  /** `page`: the page shown; `location`: the place in it you are reading. */
  current?: 'page' | 'location';
  /** A number of questions, or of documents for a heading; words for it come from `TreeText.count`. */
  count?: number;
  /** Muted words after the label (« 4 cours », « bientôt »). */
  hint?: string;
  /** A row for something the board does not have: muted, with this note. */
  missing?: string;
  /** `group`: a heading (Collections, a domain), its children not indented. `item`: a page. `sub`: a place in a page. */
  variant?: 'group' | 'item' | 'sub';
  /** Open until the reader closes it. The branch of the current row is always opened when it becomes current. */
  open?: boolean;
  title?: string;
  children?: TreeNode[];
  /** Children read when the row opens (a document's sections), once per key. */
  load?: { key: string; read: (key: string) => Promise<TreeNode[]> };
}

/** Every row on the way to a current row, and a current page that has children: open when they become current. */
export function currentBranch(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: TreeNode[], path: string[]) => {
    for (const node of list) {
      const kids = node.children ?? [];
      if (node.current) {
        out.push(...path);
        if (node.current === 'page' && (kids.length || node.load)) out.push(node.id);
      }
      walk(kids, [...path, node.id]);
    }
  };
  walk(nodes, []);
  return [...new Set(out)];
}
