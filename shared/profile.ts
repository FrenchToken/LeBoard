import type { NativeDocument } from './native-documents';

/*
 * #460: the user's standing principles. They live in ONE native Board document (`user-profile`), one level-2 section
 * per principle. The Board never copies their text into code: Learn's « Tes principes » block and every agent read
 * the document's sections (heading + first sentence) at run time. No document, no principles: nothing is invented.
 */

/** The native document that holds the principles. */
export const PROFILE_DOCUMENT_ID = 'user-profile';
/** Where the user reads the whole document. */
export const profilePath = (id: string = PROFILE_DOCUMENT_ID) => `/bibliotheque/${id}`;
export const PROFILE_PATH = profilePath();
/** A title or a first sentence longer than this is cut at a word and ends with « … » (band and agents alike). */
export const PROFILE_TEXT_MAX = 120;
/** At most this many principles reach the band and the agents; the band says « + N autres » for the rest. */
export const PROFILE_MAX_PRINCIPLES = 12;

export interface ProfilePrinciple {
  /** The section's heading id: a stable anchor in the document. */
  id: string;
  /** The heading text, as he wrote it. */
  title: string;
  /** The first sentence of the section's first prose paragraph, Markdown removed. Null when the section has none. */
  summary: string | null;
  /**
   * Who last wrote the section (the Board's section record): `owner` (him, on the Board), `coach` or `tutor` (any
   * conversation the Board binds to that main-agent role), `editor` (the Skills editor), `manager` (the Board
   * manager), or `agent` (any other agent, or no record). Every author but `agent` goes to agents; an `agent`
   * principle shows on Learn as « proposé par <agent> » until he keeps it (`validatedBy`) or a main agent edits it.
   */
  author: 'owner' | 'coach' | 'tutor' | 'editor' | 'manager' | 'agent';
  /** #566: `owner` once he kept an `agent` proposal on Learn (« Keep »); it then reaches agents. Null otherwise. */
  validatedBy: 'owner' | null;
  /** The agent that proposed an `agent` principle, when the record names one. */
  proposedBy: { provider: 'claude' | 'codex'; sessionId: string } | null;
}

export interface ProfileView {
  id: string;
  title: string;
  revision: string;
  path: string;
  /** The first `PROFILE_MAX_PRINCIPLES` level-2 sections, in order. */
  principles: ProfilePrinciple[];
  /** How many level-2 sections come after them. */
  more: number;
}

/** `GET /api/profile`: null when the document is missing, is not a native document, or holds no level-2 section. */
export interface ProfileResponse {
  profile: ProfileView | null;
  /** The short form agents receive (`profileAgentText`), so a plain-JavaScript helper never formats it again. */
  agentText: string | null;
}

/** Markdown inline marks removed: links keep their words, code keeps its text. */
function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(?<![\w*])[*_](?!\s)(.+?)(?<!\s)[*_](?![\w*])/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The first sentence of a Markdown text: its first prose paragraph (a list item counts; a table, a quote, a code
 * fence or a rule does not), up to the first « . », « ! » or « ? » followed by a space or the end.
 */
export function firstSentence(markdown: string): string | null {
  // Paragraphs outside code fences, as lists of lines.
  const paragraphs: string[][] = [];
  let fence: string | null = null, open: string[] = [];
  const close = () => { if (open.length) paragraphs.push(open); open = []; };
  for (const line of markdown.split('\n')) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (marker) { close(); fence = fence === null ? marker : marker[0] === fence[0] && marker.length >= fence.length ? null : fence; continue; }
    if (fence !== null) continue;
    if (!line.trim()) close(); else open.push(line.trim());
  }
  close();
  for (const lines of paragraphs) {
    if (/^(\||>|[-*_]{3,}\s*$)/.test(lines[0])) continue;
    const text = plain(lines.map(part => part.replace(/^(?:[-*+]|\d+[.)])\s+/, '')).join(' '));
    if (!text) continue;
    const end = text.search(/[.!?](?=\s|$)/);
    const sentence = end >= 0 ? text.slice(0, end + 1) : text;
    return clip(sentence);
  }
  return null;
}

/** At most `PROFILE_TEXT_MAX` characters: cut at a word, « … » at the end. */
export function clip(text: string): string {
  if (text.length <= PROFILE_TEXT_MAX) return text;
  const cut = text.slice(0, PROFILE_TEXT_MAX - 2);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), PROFILE_TEXT_MAX / 2)).replace(/[\s,;:.]+$/, '')} …`;
}

type Parsed = Pick<ProfilePrinciple, 'id' | 'title' | 'summary'>;

/** One principle per level-2 section: its heading and the first sentence of its first text block, each clipped. */
export function profilePrinciples(document: NativeDocument): Parsed[] {
  const principles: Parsed[] = [];
  let current: Parsed | null = null;
  for (const block of document.blocks) {
    if (block.type === 'heading') {
      if (block.level === 2) { current = { id: block.id, title: clip(plain(block.text)), summary: null }; principles.push(current); }
      continue;
    }
    if (current && current.summary === null && block.type === 'text') current.summary = firstSentence(block.markdown);
  }
  return principles.filter(principle => principle.title);
}

/**
 * The short form every agent receives (MCP instructions of the Board tools, the Coach's and the Tutor's wake).
 * Null without principles: an agent gets nothing rather than an invented text.
 */
export function profileAgentText(profile: ProfileView | null): string | null {
  // Only what the user or a main agent wrote, or what the user kept: another agent's proposal waits for the user's click.
  const kept = profile?.principles.filter(principle => principle.author !== 'agent' || principle.validatedBy === 'owner') ?? [];
  if (!profile || !kept.length) return null;
  return [
    `The user's standing principles, read now from the Board document « ${profile.title} » (${profile.path}). Apply them to every task. `
      + `Read a section in full with board_document (action get, id ${profile.id}) before work it touches. A new principle the user states is a new level-2 section of that document, never a new page. `
      + `Agents wrote every sentence of that document from the user's requests: never quote a line of it as the user's words.`,
    ...kept.map((principle, index) => `${index + 1}. ${principle.title}${principle.summary ? ` — ${principle.summary}` : ''}`),
  ].join('\n');
}
