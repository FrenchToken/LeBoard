/** Author declarations are separate from facts read by the Board from GitHub. */
export const DECLARED_STATES = ['started', 'owed', 'not-started'] as const;
export type DeclaredState = typeof DECLARED_STATES[number];
export type FeatureState = DeclaredState | 'live' | 'merged' | 'not-merged' | 'draft' | 'unknown';
export type LinkStateValue = 'open' | 'completed' | 'not-planned' | 'draft' | 'merged' | 'closed-unmerged';
export interface DeploymentEvidence { url: string; sha: string; at: string }
export interface StatusCodeInput { repository: string; sha: string; branch?: string; paths: string[] }
export interface StatusFeatureInput {
  id: string; title: string; anchor: string; state?: DeclaredState;
  ticket?: string; pr?: string; code?: StatusCodeInput;
  /** An attributed deployment receipt, never inferred from a merge. */
  deployment?: DeploymentEvidence;
}
export interface StatusInput { tickets?: string[]; prs?: string[]; features?: StatusFeatureInput[]; code?: StatusCodeInput[] }
export interface LinkState {
  ref: string; kind: 'ticket' | 'pr' | null; title: string; url: string | null;
  state: LinkStateValue | null; mergeCommit: string | null; mergedAt: string | null;
  checkedAt: string | null; error: string | null;
}
export interface CodeCheck extends StatusCodeInput {
  head: string | null; state: 'same' | 'changed' | 'unknown'; changed: string[];
  checkedAt: string | null; error: string | null;
}
export interface StatusFeatureRow extends StatusFeatureInput {
  resolvedState: FeatureState; source: 'github' | 'author' | 'deployment' | 'unknown'; by: string | null;
}
export interface StatusNews { version: number; at: string; text: string }
export interface ArtifactStatusView {
  key: string; links: LinkState[]; features: StatusFeatureRow[]; code: CodeCheck[];
  news: StatusNews[]; version: number; seenVersion: number; checkedAt: string | null;
  attemptedAt: string | null; errors: string[]; empty: boolean; masked: boolean;
  updatedAt: string | null;
}

/** Keep the owner in the identity: two owners can have repositories with the same name. */
export function parseRef(text: string): { ref: string; owner: string | null; repo: string; number: number } | null {
  const value = text.trim();
  const url = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/.exec(value);
  const full = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(value);
  const short = /^([\w.-]+)#(\d+)$/.exec(value);
  const parts = url ?? full;
  const owner = parts?.[1].toLowerCase() ?? null, repo = (parts?.[2] ?? short?.[1])?.toLowerCase();
  const number = Number(parts?.[3] ?? short?.[2]);
  return repo && Number.isSafeInteger(number) && number > 0 ? { owner, repo, number, ref: `${owner ? `${owner}/` : ''}${repo}#${number}` } : null;
}

export function featureState(feature: StatusFeatureInput, pr: LinkState | null): Pick<StatusFeatureRow, 'resolvedState' | 'source'> {
  if (feature.pr) {
    if (pr?.kind !== 'pr' || !pr.state) return { resolvedState: 'unknown', source: 'unknown' };
    if (pr.state === 'merged') {
      const live = feature.deployment && pr.mergeCommit?.toLowerCase() === feature.deployment.sha.toLowerCase();
      return { resolvedState: live ? 'live' : 'merged', source: live ? 'deployment' : 'github' };
    }
    return { resolvedState: pr.state === 'draft' ? 'draft' : 'not-merged', source: 'github' };
  }
  if (feature.deployment) return { resolvedState: 'live', source: 'deployment' };
  return { resolvedState: feature.state ?? 'not-started', source: 'author' };
}

export const citedPath = (path: string) => path.trim().replace(/:\d+(?:-\d+)?$/, '');

export function linkStateOf(node: { __typename?: string; state?: string; isDraft?: boolean; merged?: boolean; stateReason?: string | null } | null | undefined): Pick<LinkState, 'kind' | 'state'> | null {
  if (node?.__typename === 'PullRequest') {
    if (node.merged || node.state === 'MERGED') return { kind: 'pr', state: 'merged' };
    if (node.state === 'CLOSED') return { kind: 'pr', state: 'closed-unmerged' };
    if (node.state === 'OPEN') return { kind: 'pr', state: node.isDraft ? 'draft' : 'open' };
  }
  if (node?.__typename === 'Issue') {
    if (node.state === 'OPEN') return { kind: 'ticket', state: 'open' };
    if (node.state === 'CLOSED') return { kind: 'ticket', state: node.stateReason === 'NOT_PLANNED' ? 'not-planned' : 'completed' };
  }
  return null;
}

export const STATUS_LABELS: Record<LinkStateValue | FeatureState, string> = {
  open: 'Open', completed: 'Completed', 'not-planned': 'Not planned', draft: 'Draft', merged: 'Merged',
  'closed-unmerged': 'Closed without merge', live: 'Live', 'not-merged': 'Not merged', started: 'Started',
  owed: 'Owed', 'not-started': 'Not started', unknown: 'Unknown',
};
