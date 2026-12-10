export function isLinkedWorktree(paths: { gitDir?: string | null; commonDir?: string | null }): boolean;
export const WORKTREE_REFUSAL: string;
export function checkoutIsLinkedWorktree(root: string): boolean;
export function refuseInLinkedWorktree(root: string): void;
