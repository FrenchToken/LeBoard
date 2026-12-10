import { linkStateOf, type LinkState } from '../shared/artifact-status';
import type { StatusReader } from './artifact-status';
import { runJson } from './commands';

/** Same authenticated gh reader as the Tickets source; it never edits GitHub. */
export type Graph = (query: string) => Promise<any>;
export const ghGraph: Graph = async query => {
  try { return await runJson('gh', ['api', 'graphql', '-f', `query=${query}`]); }
  catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === 'string') {
      try { const value = JSON.parse(stdout); if (value?.data) return value; } catch { /* Keep the command failure. */ }
    }
    throw error;
  }
};
const quote = JSON.stringify;
const name = /^[\w.-]+$/;
const oid = (value: any): string | null => typeof value?.oid === 'string' && /^[a-f0-9]{40}$/i.test(value.oid) ? value.oid : null;

export function githubStatusReader(graph: Graph): StatusReader {
  return {
    async links(targets) {
      const result: LinkState[] = [];
      const groups = new Map<string, typeof targets>();
      for (const target of targets) {
        if (!name.test(target.owner) || !name.test(target.repo) || !Number.isSafeInteger(target.number) || target.number < 1) continue;
        const key = `${target.owner}/${target.repo}`;
        groups.set(key, [...(groups.get(key) ?? []), target]);
      }
      for (const rows of groups.values()) {
        for (let start = 0; start < rows.length; start += 40) {
          const batch = rows.slice(start, start + 40), first = batch[0];
          const fields = '__typename ... on Issue{title url state stateReason} ... on PullRequest{title url state isDraft merged mergedAt mergeCommit{oid}}';
          const query = `query{repository(owner:${quote(first.owner)},name:${quote(first.repo)}){${batch.map((target, i) => `n${i}:issueOrPullRequest(number:${target.number}){${fields}}`).join(' ')}}}`;
          try {
            const response = await graph(query), repository = response?.data?.repository;
            for (const [i, target] of batch.entries()) {
              const node = repository?.[`n${i}`], state = linkStateOf(node);
              const failed = response?.errors?.some((error: any) => !Array.isArray(error.path) || error.path.length < 2 || error.path[1] === `n${i}`);
              result.push({ ref: target.ref, kind: state?.kind ?? null, state: failed ? null : state?.state ?? null,
                title: typeof node?.title === 'string' ? node.title : '', url: target.url,
                mergeCommit: oid(node?.mergeCommit), mergedAt: typeof node?.mergedAt === 'string' ? node.mergedAt : null,
                checkedAt: null, error: failed || !state ? 'GitHub could not read this link.' : null });
            }
          } catch {
            result.push(...batch.map(target => ({ ref: target.ref, kind: null, title: '', url: target.url,
              state: null, mergeCommit: null, mergedAt: null, checkedAt: null, error: 'GitHub could not read this link.' })));
          }
        }
      }
      return result;
    },
    async code(check) {
      const unknown = { ...check, head: null, state: 'unknown' as const, changed: [], checkedAt: null, error: 'GitHub could not compare the cited files.' };
      const [owner, repo] = check.repository.split('/');
      if (!name.test(owner) || !name.test(repo) || !check.paths.length) return unknown;
      const ref = check.branch ? `refs/heads/${check.branch}` : 'HEAD';
      const head = check.branch ? `head:ref(qualifiedName:${quote(ref)}){target{oid}}` : 'head:defaultBranchRef{target{oid}}';
      // Resolve both commits first. The second query uses their immutable IDs, avoiding a moving-branch race.
      const resolved = await graph(`query{repository(owner:${quote(owner)},name:${quote(repo)}){${head} at:object(expression:${quote(check.sha)}){__typename oid}}}`);
      const repository = resolved?.data?.repository, current = oid(repository?.head?.target), cited = oid(repository?.at);
      if (resolved?.errors?.length || !current || cited?.toLowerCase() !== check.sha.toLowerCase() || repository?.at?.__typename !== 'Commit') return unknown;
      const response = await graph(`query{repository(owner:${quote(owner)},name:${quote(repo)}){${check.paths.map((path, i) =>
        `a${i}:object(expression:${quote(`${cited}:${path}`)}){__typename oid} b${i}:object(expression:${quote(`${current}:${path}`)}){__typename oid}`).join(' ')}}}`);
      const files = response?.data?.repository;
      // A missing file at either revision is unknown. It can never establish "unchanged".
      if (response?.errors?.length || !files || check.paths.some((_, i) => !oid(files[`a${i}`]) || !oid(files[`b${i}`]) || files[`a${i}`].__typename !== 'Blob' || files[`b${i}`].__typename !== 'Blob')) return { ...unknown, head: current };
      const changed = check.paths.filter((_, i) => files[`a${i}`].oid !== files[`b${i}`].oid);
      return { ...check, head: current, state: changed.length ? 'changed' : 'same', changed, checkedAt: null, error: null };
    },
  };
}
