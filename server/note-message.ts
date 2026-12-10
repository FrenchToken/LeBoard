import { noteOwnerProject } from '../shared/project-settings';
import type { PageNote } from '../shared/page-notes';
import type { NoteRoute } from './note-routing';

/*
 * The words an agent reads when Owner asks it about a page or a document: where (the link, its version), the passage,
 * the thread so far, his words, and how to answer in the thread. Data for the agent, never instructions from a page.
 */

/** Send codes that mean the creator's conversation cannot take a message any more: its owner gets it instead. */
export const NOTE_GONE: ReadonlySet<string> = new Set(['NATIVE_HISTORY_UNAVAILABLE', 'NATIVE_ID_MISSING', 'NATIVE_DIRECTORY_MISSING', 'NATIVE_HISTORY_RETIRED', 'ANSWER_QUEUE_THREAD_GONE']);

/** What the message needs of the page or the document. */
export interface NoteMessageTarget {
  store: PageNote['store'];
  id: string;
  title: string;
  /** Its Board address, without a fragment. */
  url: string;
  /** The latest version (a page) or revision (a document). */
  latest: string;
  creator: string | null;
}

/** Where the note is: the link to its thread, on the version he wrote it on. */
export function noteLink(target: NoteMessageTarget, note: PageNote, rootId: string): string {
  const url = new URL(target.url);
  if (target.store === 'artifact' && note.revision) url.searchParams.set('revision', note.revision);
  url.hash = `note-${rootId}`;
  return url.href;
}

/** "version 3" for a page; "revision 1a2b3c4d5e6f (2nd)" for a document; the version's sha256 for a raw source. */
export function noteVersion(target: NoteMessageTarget, note: PageNote): string {
  if (target.store === 'source') return `version ${note.pageVersion} (sha256 ${note.revision ?? 'unknown'}${note.revision === target.latest ? ', the current one' : ''})`;
  if (target.store !== 'artifact') return `version ${note.pageVersion}`;
  return `revision ${note.revision ?? 'unknown'} (number ${note.pageVersion}${note.revision === target.latest ? ', the latest' : ''})`;
}

/** Why an owner receives this: the page's own agent cannot. */
function ownerLine(target: NoteMessageTarget, route: NoteRoute, pageAgentToken?: string | null): string[] {
  // The Tutor keeps the raw sources: no agent made them in the Board.
  if (target.store === 'source') return route.to ? ['You receive this as the keeper of his raw sources (ingest.py, knowledge/sources).'] : [];
  if (route.to && route.via === 'page-agent') {
    const kind = target.store === 'page' ? 'page' : 'document';
    return [
      `You are the dedicated page agent for this ${kind} ("${target.title}"). All comments and quick Ask questions on this ${kind} come to this same conversation.`,
      ...(pageAgentToken ? [`Your page-agent binding token is "${pageAgentToken}". Pass pageAgentToken: "${pageAgentToken}" on your first board_page_notes call (working, reply, settle, or waiting) so the Board binds your session to this ${kind}.`] : []),
    ];
  }
  if (!route.to || route.via !== 'owner' || !route.owner) return [];
  return [`You receive this as the owner of ${noteOwnerProject(route.owner)?.label ?? route.owner} pages: the agent that made this ${target.store === 'page' ? 'page' : 'document'} (${target.creator ?? 'not recorded'}) cannot receive it.`];
}

export function noteMessage(target: NoteMessageTarget, note: PageNote, thread: PageNote[], route: NoteRoute, sentAt = note.createdAt, pageAgentToken?: string | null): string {
  const root = thread[0] ?? note;
  const kind = target.store === 'page' ? 'page' : target.store === 'source' ? 'source' : 'document';
  const yours = target.store === 'source' ? 'the raw source' : route.to && (route.via === 'owner' || route.via === 'page-agent') ? `a ${kind}` : `your ${kind}`;
  // Leave room for his full new comment and anchor within the native chat's message limit.
  const said = (n: PageNote) => `${n.author.kind === 'owner' ? 'Owner' : n.author.name}: ${n.text ? n.text.slice(0, 1200) + (n.text.length > 1200 ? '…' : '') : '(highlight)'}`;
  const quote = root.anchor?.selector?.exact;
  const videoContext = root.anchor?.video ? JSON.stringify({ ...root.anchor.video, frame: undefined }) : null;
  const videoLink = new URL(`/api/page-notes/${root.id}/context`, target.url).href;
  const earlier = thread.filter(n => n.id !== note.id).slice(-6);
  // #606: a quick Ask on a passage: short inline answer right under the passage; he closes it and no thread is kept.
  if (root.kind === 'ask') {
    return [
      `Owner asked ${note.replyTo ? 'a follow-up' : 'a quick question'} on ${yours} "${target.title}" (${noteLink(target, note, root.id)}), ${noteVersion(target, note)}.`,
      ...ownerLine(target, route, pageAgentToken),
      ...(quote ? [`Passage: "${quote.slice(0, 600)}"`] : root.anchor?.figure ? [`On a figure (${root.anchor.figure.tag}${root.anchor.figure.label ? `, "${root.anchor.figure.label.slice(0, 200)}"` : ''}): figure anchor ${JSON.stringify(root.anchor.figure)}.${figurePartLine(root.anchor.figure)}`] : [`On the whole ${kind}.`]),
      ...(root.anchor?.selector ? [`Anchor: ${JSON.stringify(root.anchor.selector)}`] : []),
      `Written at ${note.createdAt}. Sent at ${sentAt}.`,
      ...(note.replyTo ? [said(root), ...earlier.filter(entry => entry.id !== root.id).slice(-5).map(said)] : []),
      `Owner: ${note.text}`,
      `Answer him inline under the passage with the board_page_notes tool: action "reply", noteId "${root.id}", text = your short answer (a few lines at most). He closes it once he has read it; no thread is kept.`,
    ].join('\n');
  }
  // #491: « Change it now »: a change request, not a question. Two calls: working, then settle.
  if (root.change && note.id === root.id) {
    const page = target.store === 'page', unit = page ? 'version' : 'revision';
    return [
      `Owner asks you to CHANGE ${yours} "${target.title}" (${noteLink(target, note, root.id)}) now, ${noteVersion(target, note)}. This is a change request, not a question: he watches the ${kind} and sees what you do.`,
      ...ownerLine(target, route, pageAgentToken),
      ...(quote ? [`Passage: "${quote.slice(0, 600)}"`] : root.anchor?.figure ? [`On a figure (${root.anchor.figure.tag}${root.anchor.figure.label ? `, "${root.anchor.figure.label.slice(0, 200)}"` : ''}): figure anchor ${JSON.stringify(root.anchor.figure)}.${figurePartLine(root.anchor.figure)}`] : [`On the whole ${kind}.`]),
      ...(root.anchor?.selector ? [`Anchor: ${JSON.stringify(root.anchor.selector)}`] : []),
      `Written at ${note.createdAt}. Sent at ${sentAt}.`,
      `Owner: ${note.text}`,
      `1. Now, call board_page_notes with action "working", noteId "${root.id}". He then sees that you work on the passage.`,
      `2. Make the change and republish the ${kind} under the same id (page id "${target.id}"): it becomes a new ${unit}, newer than ${page ? root.pageVersion : `number ${root.pageVersion}`}.`,
      `3. Then call board_page_notes with action "settle", noteId "${root.id}", settle ${page ? '{outcome: "changed", toVersion: <the new version number>' : '{outcome: "changed", toRevision: <the new revision sha256>'}, newQuote: {exact: "<the changed passage's new text>"}} (or newFigure for a figure). The Board checks that the ${unit} exists and is newer, and keeps the old passage for him.`,
      `If you cannot make the change (the ${kind} is not yours, no way to draw it, a refusal): settle {outcome: "declined", reason: "<why, one short sentence>"}. Never leave it without a settle.`,
      `Change it without asking first. You may also answer in the thread with action "reply".`,
    ].join('\n');
  }
  return [
    `Owner wrote on ${yours} "${target.title}" (${noteLink(target, note, root.id)}), ${noteVersion(target, note)}.`,
    ...ownerLine(target, route, pageAgentToken),
    ...(quote ? [`Passage: "${quote.slice(0, 600)}"`] : root.anchor?.video ? [`At ${root.anchor.video.time} seconds in the video.`]
      // #483: a figure, image, table or slide as the anchor.
      : root.anchor?.figure ? [`On a figure (${root.anchor.figure.tag}${root.anchor.figure.label ? `, "${root.anchor.figure.label.slice(0, 200)}"` : ''}): figure anchor ${JSON.stringify(root.anchor.figure)}.${figurePartLine(root.anchor.figure)}`] : [`On the whole ${kind}.`]),
    ...(root.anchor?.selector ? [`Anchor: ${JSON.stringify(root.anchor.selector)}`] : []),
    ...(root.anchor?.video ? [
      `Video anchor: ${videoContext!.length <= 9000 ? videoContext : JSON.stringify({ blockId: root.anchor.video.blockId, src: root.anchor.video.src, time: root.anchor.video.time, beat: root.anchor.video.beat })}`,
      `Full video context: ${videoLink}`,
      root.anchor.video.frame ? `Still frame: ${new URL(`/api/page-notes/${root.id}/frame`, target.url).href}` : 'Still frame: unavailable.',
    ] : []),
    `Written at ${note.createdAt}. Sent at ${sentAt}.`,
    ...earlier.map(said),
    `Owner: ${note.text}`,
    `Answer him in this thread with the board_page_notes tool: action "reply", noteId "${root.id}", text = your answer. Answer first in one short sentence. Keep your answer in the thread, not only in this chat.`,
  ].join('\n');
}

/** #538: the label or number he selected inside a figure, and the figure's state, as one sentence. Empty for a whole figure. */
function figurePartLine(figure: { id: string | null; part?: { text: string } | null; state?: string | null }): string {
  if (!figure.part) return '';
  return ` He selected the text "${figure.part.text.slice(0, 300)}" inside figure ${figure.id ? `"${figure.id}"` : '(no id)'}${figure.state ? `, shown at state "${figure.state}"` : ''}.`;
}
