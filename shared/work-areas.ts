/*
 * Areas sit above projects (#209): Work, Business, Personal and family, Learning, Media. Each project carries one area.
 * Its tickets and to-dos inherit it. A to-do without a project keeps its own area. Anything else is "To sort" (null).
 */
export const AREA_IDS = ['work', 'business', 'personal', 'learning', 'media'] as const;
export type AreaId = (typeof AREA_IDS)[number];
/** The filter value for items without an area. Never stored: a stored null means the same thing. */
export const TO_SORT = 'to-sort';
export type AreaFilter = AreaId | typeof TO_SORT | 'all';

export const isAreaId = (value: unknown): value is AreaId => typeof value === 'string' && (AREA_IDS as readonly string[]).includes(value);

/**
 * The old free-text to-do "domain" read as an area. English and French words. Unknown text gives null (To sort):
 * the old domain stays on the row, so nothing is lost.
 */
export function areaFromDomain(domain: string | null | undefined): AreaId | null {
  const text = (domain ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  if (!text) return null;
  if (/^(personal|perso|personnel|personnelle|private life|vie perso|vie privee|family|famille|home|maison|personal and family)$/.test(text)) return 'personal';
  if (/^(work|travail|job|boulot)$/.test(text)) return 'work';
  if (/^(business|affaires|entreprise|company|societe|admin|administratif)$/.test(text)) return 'business';
  if (/^(learning|apprendre|apprentissage|study|etudes|cours|courses)$/.test(text)) return 'learning';
  if (/^(media|medias|social|social media|reseaux|publication)$/.test(text)) return 'media';
  return null;
}

/** A configured project (config.json `projects`) with no explicit area: the learning owner is Learning, any other is Work. */
export function configProjectArea(project: { id: string; area?: string | null; noteOwner?: string }): AreaId | null {
  if (project.area === null) return null;
  if (isAreaId(project.area)) return project.area;
  return project.id === 'learning' || project.noteOwner === 'learning' ? 'learning' : 'work';
}

export interface AreaSources {
  /** Areas saved on the Board, by project id (local, GitHub or `config:<id>`). A null value is an explicit "To sort". */
  saved: Record<string, AreaId | null>;
  /** Configured projects, for their default area. */
  config: { id: string; area?: string | null; noteOwner?: string }[];
}

export const CONFIG_PROJECT = 'config:';

/** The area of one project id. A saved choice wins over the config default. Local and GitHub projects default to To sort. */
export function projectArea(projectId: string | null | undefined, sources: AreaSources): AreaId | null {
  if (!projectId) return null;
  if (Object.prototype.hasOwnProperty.call(sources.saved, projectId)) return sources.saved[projectId] ?? null;
  if (projectId.startsWith(CONFIG_PROJECT)) {
    const config = sources.config.find(project => CONFIG_PROJECT + project.id === projectId);
    return config ? configProjectArea(config) : null;
  }
  return null;
}

/** A to-do with a project inherits the project's area. Without one, its own area, then its old domain, then To sort. */
export function todoArea(row: { projectId?: string | null; area?: AreaId | null; domain?: string }, sources: AreaSources): AreaId | null {
  if (typeof row.projectId === 'string') return projectArea(row.projectId, sources);
  if (row.area !== undefined) return row.area ?? null;
  return areaFromDomain(row.domain);
}

/**
 * Marks the Board's own GitHub project (config `github.project`, by owner and number) with `mirror: true`. Its tickets
 * then keep their repository's configured Work project (area Work, chip "La Régie") instead of a new project.
 */
export function markMirrorProject<T extends { number: number; url: string }>(projects: T[] | undefined, mirror: { owner: string; project?: number } | null | undefined): (T & { mirror?: boolean })[] | undefined {
  const number = mirror?.project;
  if (!projects || !mirror || !number) return projects;
  const owner = mirror.owner.toLowerCase();
  // The config owner is `[\w-]+` (server/config.ts): safe inside a pattern.
  const own = (url: string) => new RegExp(`/(?:users|orgs)/${owner}/projects/${number}/?$`).test(url.toLowerCase());
  return projects.map(project => (project.number === number && own(project.url) ? { ...project, mirror: true } : project));
}

export const inArea = (area: AreaId | null, filter: AreaFilter) => filter === 'all' || (filter === TO_SORT ? area === null : area === filter);

/* ───────────── Readable thread titles ───────────── */

const PATH = /(?:~|\/Users\/|\/home\/|\/private\/|\/tmp\/|\/var\/|\/Volumes\/)[^\s"'`)<>]*|(?:^|\s)\/[\w.-]+\/[\w./-]+/g;
const AGORA_PROMPT = /^\s*(?:tu participes à l['’]agora|you are (?:taking part|participating) in the agora|agora\s*:)/i;
const AGORA_FILE = /agora\/(?:\d{4}-\d{2}-\d{2}-)?([a-z0-9][a-z0-9-]*?)(?:\.md)?(?=$|[\s"'`)<>.,;:])/i;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The title a thread shows, and the file paths kept for its details. Order: an agora conversation shows
 * "Agora · <subject>"; any other text loses its file paths (a path is never a title). An empty result falls back to "Thread".
 * The name Owner gave a thread is not passed here: it always wins as it is.
 */
/*
 * Board thread tags. A first line like "[MASTER_BOARD_NEWSROOM]" is written by the Board itself. Only the tags of
 * scheduled Board jobs make a thread a background job (Sol review, PR 212): the bracket shape alone proves nothing
 * ("[BUG] Fix parser" stays a conversation). The job launchers build their first line from BOARD_JOB_TAGS.
 */
export const BOARD_JOB_TAGS = { newsroom: 'MASTER_BOARD_NEWSROOM', workBrief: 'MASTER_BOARD_WORK_BRIEF' } as const;
/** Every Board tag and the human name it shows. Companion and Continue start conversations with Owner: not jobs. */
const BOARD_TAG_NAMES: Record<string, string> = {
  [BOARD_JOB_TAGS.newsroom]: 'News edition', [BOARD_JOB_TAGS.workBrief]: 'Work recall',
  MASTER_BOARD_COMPANION: 'Board assistant', MASTER_BOARD_CONTINUE: 'Continued conversation',
};
const JOB_TAG_SET = new Set<string>(Object.values(BOARD_JOB_TAGS));
const LEADING_TAG = /^\s*\[([A-Z][A-Z0-9_]{2,})\]/;
/** The first-line line a Board job writes: "[MASTER_BOARD_NEWSROOM]\n". */
export const boardJobLine = (tag: (typeof BOARD_JOB_TAGS)[keyof typeof BOARD_JOB_TAGS]) => `[${tag}]\n`;
/** The known Board job tag a thread starts with, or null. An unknown bracket tag is not a job. */
export function jobTag(raw: string | null | undefined): string | null {
  const tag = LEADING_TAG.exec(raw ?? '')?.[1];
  return tag && JOB_TAG_SET.has(tag) ? tag : null;
}
/** A known Board tag's human name ("News edition"), or null for any other text. */
export function boardTagName(raw: string | null | undefined): string | null {
  const tag = LEADING_TAG.exec(raw ?? '')?.[1];
  return tag ? BOARD_TAG_NAMES[tag] ?? null : null;
}
/** Kept for callers: the human name of a known tag, else the tag's words. */
export const jobName = (tag: string) => BOARD_TAG_NAMES[tag] ?? tag;

export function readableThreadTitle(raw: string): { title: string; paths: string[] } {
  const text = raw.trim();
  const tagName = boardTagName(text);
  if (tagName) return { title: tagName, paths: [...new Set((text.match(PATH) ?? []).map(path => path.trim()).filter(Boolean))] };
  const paths = [...new Set((text.match(PATH) ?? []).map(path => path.trim()).filter(Boolean))];
  const agoraFile = AGORA_FILE.exec(text)?.[1];
  if (AGORA_PROMPT.test(text) || (agoraFile && /agora/i.test(text.slice(0, 80)))) {
    if (agoraFile) return { title: `Agora · ${sentence(agoraFile.replace(/-/g, ' ').trim())}`, paths };
    const subject = text.replace(AGORA_PROMPT, '').replace(PATH, ' ').replace(/\s+/g, ' ').replace(/^[\s:·.-]+/, '').split(/[.!?\n]/)[0].trim();
    return { title: subject ? `Agora · ${sentence(subject.slice(0, 60))}` : 'Agora', paths };
  }
  if (!paths.length) return { title: text, paths };
  const cleaned = text.replace(PATH, ' ').replace(/\s+([,.;:])/g, '$1').replace(/\(\s*\)|«\s*»|"\s*"|`\s*`/g, ' ').replace(/\s+/g, ' ')
    .replace(/[\s:,;·-]+$/, '').trim();
  return { title: cleaned || 'Thread', paths };
}

/* ───────────── Agent names: never an id ───────────── */

/** A session or agent id, or a bare UUID: never shown as a name (#209). */
export const RAW_ID = /^(claude|codex|gemini|other):|[0-9a-f]{8}-[0-9a-f]{4}/i;
const GENERIC = /^(Claude|Codex|Agent) conversation$/;
export const providerConversation = (provider: string) => `${provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude' : provider === 'gemini' ? 'Gemini' : 'Agent'} conversation`;

/**
 * The name an agent shows. Order: the name given by Owner or the explicit title (already in `name`), the agora subject,
 * the sub-agent mission without paths, then "Working on <ticket>", then "Claude conversation" or "Codex conversation".
 * A session id or a UUID never passes.
 */
export function agentLabel(name: string | null | undefined, provider: string, ticket?: { ref?: string; number?: number | null; title?: string } | null): string {
  const title = name ? readableThreadTitle(name).title : '';
  if (title && title !== 'Thread' && !RAW_ID.test(title) && !GENERIC.test(title)) return title;
  if (ticket) {
    const ref = ticket.number !== null && ticket.number !== undefined ? `#${ticket.number}` : ticket.ref ?? ticket.title;
    if (ref && !RAW_ID.test(ref)) return `Working on ${ref}`;
  }
  return providerConversation(provider);
}
