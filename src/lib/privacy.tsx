import { PrivateGroup } from '../components/PrivateRows';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { privateRow, revealPrivate, storedReveal, storeReveal } from './todayPage';
import { isObserver } from './uiTelemetry';
import { onPrivateNameSeen, setNameObserver, setNameReveal } from './privateName';
import { api } from '../api';
import { setPrivateWords } from '../../shared/private-text';
import { useI18n } from '../i18n';

/*
 * A private topic is confidential. One "Show private" choice for the whole Board (3/11): remembered by this
 * browser (mb.showPrivate), masked when unset, never read nor revealed for an observer (`?observer=1`).
 * Global surfaces (the arriving-card pop-up, notifications, the assistant's context chips, the main agents in the
 * sidebar) ask usePrivateText on every page. Today's rows ask usePrivateRow inside its scope (lib/todayPrivacy).
 * The one rule is privateRow (lib/todayPage) over shared/private-text.ts.
 */

export interface Privacy {
  revision: string;
  /** Private words show now: his remembered choice, and never for an observer. */
  reveal: boolean;
  /** His remembered choice, for the Show/Hide control. */
  clicked: boolean;
  observer: boolean;
  /** Something private was masked on this page load: the Show control can appear. */
  any: boolean;
  found: () => void;
  toggle: () => void;
}

/** localStorage, or null where the browser refuses it (a private window, blocked site data). */
function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

const MASKED: Privacy = { revision: '', reveal: false, clicked: false, observer: false, any: false, found: () => undefined, toggle: () => undefined };
const Context = createContext<Privacy | null>(null);

export function PrivacyBootstrap({ children }: { children: ReactNode }) {
  const [rulesVersion, setRulesVersion] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let busy = false;
    const read = async () => {
      if (busy) return;
      busy = true;
      try {
        const value = await api.privateWords();
        if (!alive) return;
        if (value.error) throw Error('PRIVATE_WORDS_INVALID');
        setPrivateWords(value.rules);
        setRulesVersion(JSON.stringify(value.rules));
        setFailed(false);
      } catch { if (alive) setFailed(true); }
      finally { busy = false; }
    };
    void read();
    const timer = window.setInterval(() => void read(), 30_000);
    window.addEventListener('focus', read);
    window.addEventListener('private-words-changed', read);
    return () => { alive = false; clearInterval(timer); window.removeEventListener('focus', read); window.removeEventListener('private-words-changed', read); };
  }, []);
  if (rulesVersion === null) return <PrivacyUnavailable failed={failed} />;
  return <>{failed && <PrivacyUnavailable failed />}<PrivacyProvider revision={rulesVersion}>{children}</PrivacyProvider></>;
}

export function PrivacyProvider({ children, revision = '' }: { children: ReactNode; revision?: string }) {
  const [observer] = useState(isObserver);
  const [clicked, setClicked] = useState(() => storedReveal(browserStorage(), observer));
  const [any, setAny] = useState(false);
  const found = useCallback(() => setAny(true), []);
  // A masked name anywhere (sidebar, lists, pop-ups) is the same signal as a masked row, as React state.
  useEffect(() => onPrivateNameSeen(found), [found]);
  const toggle = useCallback(() => {
    const next = !clicked;
    storeReveal(browserStorage(), next, observer);
    setClicked(next);
  }, [clicked, observer]);
  const reveal = revealPrivate(clicked, observer);
  // The name resolvers read the same choice (lib/privateName); set before the app renders with it.
  setNameReveal(reveal);
  setNameObserver(observer);
  const value = useMemo<Privacy>(() => ({ revision, reveal, clicked, observer, any: any || clicked, found, toggle }),
    [reveal, clicked, observer, any, found, toggle, revision]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function PrivacyUnavailable({ failed }: { failed: boolean }) {
  const { t } = useI18n();
  return <p role="status">{failed ? t.privacy.unavailable : t.common.loading}</p>;
}

/** The Board's privacy state. Without a provider (a test, an isolated component): masked, never revealed. */
export function usePrivacy(): Privacy {
  return useContext(Context) ?? MASKED;
}

/** A global surface: masked on every page when any of its strings names the private topic, until his reveal. */
export function usePrivateText(fields: unknown[]): { masked: boolean; private: boolean } {
  const { reveal, found } = usePrivacy();
  const isPrivate = privateRow(fields);
  useEffect(() => { if (isPrivate) found(); }, [isPrivate, found]);
  return { private: isPrivate, masked: isPrivate && !reveal };
}

/** A name (an agent, a conversation) on a global surface: the placeholder while it names the private topic and is hidden. */
export function usePrivateName(raw: string, placeholder: string): string {
  return usePrivateText([raw]).masked ? placeholder : raw;
}

/** Many names at once, for a list built in one component (a select menu): true where a name is masked. */
export function usePrivateLabels(raws: string[]): boolean[] {
  const { reveal, found } = usePrivacy();
  const flags = raws.map(raw => privateRow([raw]));
  const anyPrivate = flags.some(Boolean);
  useEffect(() => { if (anyPrivate) found(); }, [anyPrivate, found]);
  return flags.map(flag => flag && !reveal);
}

/**
 * A worker the assistant started, as the assistant's team shows it: when its name, task or latest reply names the job
 * search and is hidden, its name and task read as private and its reply preview is left out.
 */
export function usePrivateAgent<A extends { name: string; task: string; reply: string | null }>(agent: A, labels: { agent: string; content: string }): A {
  const { masked } = usePrivateText([agent.name, agent.task, agent.reply]);
  return masked ? { ...agent, name: labels.agent, task: labels.content, reply: null } : agent;
}

/** Whether private text shows now. A memo whose output holds a gated name or label lists it in its dependencies. */
export function useReveal(): boolean {
  return usePrivacy().reveal;
}

/** Read-only view data only. Never send this projection back as an editable record. */
export function usePrivateDisplay<T>(raw: T): T {
  const privacy = usePrivacy();
  const { t } = useI18n();
  const projected = useMemo(() => {
    let masked = false;
    const visit = (value: unknown): unknown => {
      if (typeof value === 'string' && privateRow([value])) { masked = true; return t.privacy.label; }
      if (Array.isArray(value)) return value.map(visit);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
      return value;
    };
    return { value: privacy.reveal ? raw : visit(raw) as T, masked };
  }, [raw, privacy, t.privacy.label]);
  useEffect(() => { if (projected.masked) privacy.found(); }, [projected.masked, privacy.found]);
  return projected.value;
}

/** A complete row, including links, attributes and controls, stays out of the DOM until revealed. */
export function PrivateGuard({ fields, children }: { fields: unknown[]; children: ReactNode }) {
  const { masked } = usePrivateText(fields);
  return masked ? <PrivateGroup count={1} as="span" /> : children;
}

/** Invalidates memoized names when a local rule changes, without remounting drafts. */
export const usePrivacyRevision = () => usePrivacy().revision;
