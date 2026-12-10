import { isCareerText } from '../../shared/private-text';

/*
 * The name gate (3/11). Agent, session and conversation names are resolved in many places (agentName, mainAgentName,
 * partyName, work rows, team receipts). Each resolver returns privateName(name): the placeholder while the name names
 * the private topic and private text is hidden. The reveal is the Board's one choice, written here by PrivacyProvider
 * (lib/privacy) before the app renders; an observer is never revealed. The App root re-renders on a change.
 */

let reveal = false;
let observer = false;
let seen = false;
let labels = { conversation: 'Private conversation', agent: 'Private agent', untitled: 'Private' };

/** Written by PrivacyProvider only. */
export function setNameReveal(value: boolean) { reveal = value; }
/** Written by PrivacyProvider only: an observer (`?observer=1`, a shared screen) sees every private name masked. */
export function setNameObserver(value: boolean) { observer = value; }
/** Written by the App root with the current language. */
export function setPrivateNameLabels(next: typeof labels) { labels = next; }
export const privateLabel = () => labels.untitled;
/** Whether a private name was masked since the page loaded. */
export const privateNameSeen = () => seen;
const listeners = new Set<() => void>();
/**
 * Called once a name is first masked, after the render that masked it (a microtask: never a state change during a
 * render). PrivacyProvider turns it into React state, so the Show/Hide private control appears at once.
 */
export function onPrivateNameSeen(listener: () => void): () => void {
  listeners.add(listener);
  if (seen) queueMicrotask(listener);
  return () => { listeners.delete(listener); };
}

/** A resolved name, or the placeholder while it names the private topic and private text is hidden. */
export function privateName(name: string, kind: 'conversation' | 'agent' | 'untitled' = 'conversation'): string {
  // #441: an observer's server already replaced the private name with its placeholder: show the label of its kind.
  if (name !== '[Private content]' && (reveal || !isCareerText(name))) return name;
  if (!seen) { seen = true; queueMicrotask(() => listeners.forEach(listener => listener())); }
  return labels[kind];
}

/**
 * A value that is already a placeholder: a name the gate masked before it reached a privacy decision. Decisions take raw
 * values (agentNameRaw, mainAgentNameRaw, useWorkRaw); this keeps one that receives a masked name from going blind.
 */
export const isPrivatePlaceholder = (value: string) => value === labels.conversation || value === labels.agent || value === labels.untitled
  || value === 'Private conversation' || value === 'Private agent' || value === '[Private content]';

/**
 * A work thread's or a pin's title (#425): « Private » while it names the private topic and private text is hidden. An
 * observer's server already sends such a title as « [Private content] »; it reads as the same placeholder.
 */
export const privateTitle = (title: string, kind: 'conversation' | 'untitled' = 'untitled') => isPrivatePlaceholder(title) ? labels[kind] : privateName(title, kind);

/** The same, for a name that may be missing. */
export const privateNameOrNull = (name: string | null | undefined, kind: 'conversation' | 'agent' = 'conversation') => (name ? privateName(name, kind) : name ?? null);

 
export function projectName(title: string, local: boolean): string {
  return local && !observer ? title : privateName(title);
}

/** Whether a local project's title skips the private-row collapse in this view (never for an observer). */
export const ownProjectShown = (local: boolean) => local && !observer;
