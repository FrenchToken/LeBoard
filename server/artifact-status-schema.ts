import { z } from 'zod';
import { DECLARED_STATES, citedPath, parseRef } from '../shared/artifact-status';

const ref = z.string().trim().max(300).refine(value => parseRef(value) !== null, 'Use owner/repo#number or a GitHub issue or PR URL.');
const sha = z.string().regex(/^[a-f0-9]{40}$/i, 'Use a full commit SHA.');
const code = z.object({
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/), sha,
  branch: z.string().min(1).max(200).regex(/^[\w./-]+$/).optional(),
  paths: z.array(z.string().trim().min(1).max(300).refine(value => {
    const path = citedPath(value);
    return !path.startsWith('/') && !path.split('/').some(part => part === '..' || part === '.') && !/[\x00-\x1f\\]/.test(path);
  }, 'Use a repository file path, optionally followed by :line.')).min(1).max(30),
}).strict();
export const StatusInputSchema = z.object({
  tickets: z.array(ref).max(20).optional(), prs: z.array(ref).max(20).optional(),
  features: z.array(z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/), title: z.string().trim().min(1).max(160),
    anchor: z.string().regex(/^[\w.:-]{1,200}$/), state: z.enum(DECLARED_STATES).optional(),
    ticket: ref.optional(), pr: ref.optional(), code: code.optional(),
    deployment: z.object({ url: z.url({ protocol: /^https?$/ }), sha, at: z.iso.datetime({ offset: true }) }).strict().optional(),
  }).strict()).max(20).refine(rows => new Set(rows.map(row => row.id)).size === rows.length, 'Feature IDs must be unique.').optional(),
  code: z.array(code).max(4).optional(),
}).strict();
