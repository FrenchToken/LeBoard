import { z } from 'zod';

const pages = ['today', 'tickets', 'inbox', 'notes', 'library', 'apprendre', 'calendar', 'agents', 'workBoard', 'artifacts', 'workflowGraph', 'briefing', 'workBrief', 'threads', 'exchanges', 'usage'] as const;
const workspaceSections = ['nav', 'favorites', 'workspace', 'more', 'threads'] as const;
const columns = ['tags', 'needs', 'from', 'kind', 'project', 'origin', 'lifetime', 'ticket', 'pr', 'updated', 'created', 'opened'] as const;
/** #471: how much of an agent's work a chat shows (T3 Code's tool-call visibility). */
export const TOOL_CALL_MODES = ['showAll', 'hideSuccessful', 'hideAll', 'zen'] as const;
export type ToolCallMode = (typeof TOOL_CALL_MODES)[number];
export const TOOL_CALLS_KEY = 'master-board.chat.tool-calls';
const json = (schema: z.ZodType) => z.string().max(8192).refine(value => {
  try { return schema.safeParse(JSON.parse(value)).success; } catch { return false; }
}, 'Invalid display choice.');

/** Only presentation choices cross browsers. Drafts, filters and private content stay outside this allowlist. */
export const DisplayValuesSchema = z.object({
  'master-board.theme': z.enum(['system', 'light', 'dark']).nullable().optional(),
  'master-board:shape': z.enum(['square', 'sharp', 'soft']).nullable().optional(),
  'master-board:sidebar:v1': json(z.object({
    version: z.literal(1),
    knowledge: z.boolean().optional(),
    cleanMore: z.boolean().optional(),
    calmV2: z.boolean().optional(),
    placements: z.partialRecord(z.enum(pages), z.enum(['main', 'more', 'hidden'])),
    order: z.array(z.enum(pages)).max(pages.length).optional(),
  }).strict()).nullable().optional(),
  /** Pillar 1: Notion-like sidebar customization (pinned favorites, collapsible/reorderable sections, expanded page & project tree). */
  'master-board:workspace-sidebar:v1': json(z.object({
    version: z.literal(1),
    pinnedPages: z.array(z.string().regex(/^(page|artifact):[^\s]{1,200}$/)).max(64).optional(),
    sections: z.array(z.object({
      id: z.enum(workspaceSections),
      visible: z.boolean(),
      collapsed: z.boolean().optional(),
    }).strict()).max(workspaceSections.length).optional(),
    expandedPages: z.array(z.string().regex(/^(page|artifact):[^\s]{1,200}$/)).max(120).optional(),
    expandedProjects: z.array(z.string().regex(/^[a-zA-Z0-9:_-]{1,120}$/)).max(64).optional(),
    showSystemProjects: z.boolean().optional(),
    showUnfiledPages: z.boolean().optional(),
    workAsWorkspaceView: z.boolean().optional(),
    sidebarWorkspaceV2: z.boolean().optional(),
  }).strict()).nullable().optional(),
  /** #478 part 2: « List » and « Agenda ». The older views (`timeline`, `column`, `panes`) stay readable; Today shows List for them. */
  'master-board:today:view': z.enum(['list', 'agenda', 'timeline', 'column', 'panes']).nullable().optional(),
  /** #478 part 2: the « Earlier » fold of Today's list, open or closed. */
  'master-board:today:earlier': z.enum(['open', 'closed']).nullable().optional(),
  'master-board:inbox-view': z.enum(['card', 'list']).nullable().optional(),
  'master-board.work.view': z.enum(['board', 'agents', 'list', 'todos', 'overview']).nullable().optional(),
  /** #209: List is the default view again; the old key kept the Board choice of the previous page. */
  'master-board.work.view.v2': z.enum(['board', 'agents', 'list', 'todos', 'overview']).nullable().optional(),
  'master-board.work.density': z.enum(['comfortable', 'compact']).nullable().optional(),
  'master-board.work.done': z.enum(['hidden', 'shown']).nullable().optional(),
  'master-board.work.rows': z.enum(['flat', 'project']).nullable().optional(),
  'master-board.work.todos-layout': z.enum(['list', 'board']).nullable().optional(),
  'master-board:library:display': json(z.object({
    v: z.union([z.literal(2), z.literal(3)]).optional(), mode: z.enum(['tree', 'table', 'groups']).optional(), treeView: z.enum(['project', 'agent', 'courses', 'deep-dives', 'kind']).optional(), columns: z.array(z.enum(columns)).max(columns.length).optional(),
    sort: z.enum(['title', ...columns]).optional(), dir: z.enum(['asc', 'desc']).optional(),
    group: z.enum(['kind', 'project', 'origin']).optional(), leave: z.enum(['week', 'answered', 'manual']).optional(),
    widths: z.partialRecord(z.enum(['title', ...columns]), z.number().min(70).max(800)).optional(),
  }).strict()).nullable().optional(),
  [TOOL_CALLS_KEY]: z.enum(TOOL_CALL_MODES).nullable().optional(),
  'master-board:notes-display': json(z.object({
    width: z.enum(['narrow', 'medium', 'wide']).optional(), list: z.enum(['previews', 'titles']).optional(),
  }).strict()).nullable().optional(),
}).strict();

export type DisplayValues = z.infer<typeof DisplayValuesSchema>;
export type DisplayKey = keyof DisplayValues;
export const DISPLAY_KEYS = Object.keys(DisplayValuesSchema.shape) as DisplayKey[];
export const isDisplayKey = (key: string): key is DisplayKey => Object.hasOwn(DisplayValuesSchema.shape, key);
export const DisplaySnapshotSchema = z.object({ values: DisplayValuesSchema.nullable() }).strict();
export type DisplaySnapshot = z.infer<typeof DisplaySnapshotSchema>;
export const DisplayUpdateSchema = z.object({
  values: DisplayValuesSchema,
  /** An atomic first-run import. It never overwrites an initialized Board, even with an empty import. */
  initialize: z.boolean().optional(),
}).strict();
