import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { BookOpen, FilePlus2, Folder, Hash, Link2, StickyNote } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { ensureCatalogue, refreshCatalogue } from '../lib/catalogue';
import { localWikilinkSuggestions, referencesVersion, subscribeReferences } from '../lib/references';
import { formatWikilinkInsert, WIKILINK_REGEX_SOURCE, type WikilinkSuggestion } from '../../shared/wikilinks';
import { WikilinkChip } from './Markdown';
import { navigate } from '../router';
import '../styles/slash-page-menu.css';

interface TextareaTrigger {
  from: number;
  to: number;
  query: string;
}

function detectTextareaWikilink(value: string, cursor: number): TextareaTrigger | null {
  const before = value.slice(0, cursor);
  const m = /\[\[([^\[\]\n]{0,80})$/.exec(before);
  if (!m) return null;
  return { from: cursor - m[0].length, to: cursor, query: m[1].trim() };
}

/**
 * Lightweight Obsidian `[[` fuzzy autocomplete popup attached to a plain `<textarea>` (e.g. Notes editor).
 */
export function WikilinkTextareaMenu({
  textarea,
  value,
  onChange,
  excludeKey,
  enabled = true,
}: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (nextValue: string, nextCursor: number) => void;
  excludeKey?: string | null;
  enabled?: boolean;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const [trigger, setTrigger] = useState<TextareaTrigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [remote, setRemote] = useState<WikilinkSuggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<TextareaTrigger | null>(null);
  triggerRef.current = trigger;

  useEffect(() => {
    if (!enabled) {
      setTrigger(null);
      return;
    }
    const el = textarea.current;
    if (!el) return;
    const scan = () => {
      if (document.activeElement !== el || el.selectionStart !== el.selectionEnd) {
        setTrigger(null);
        return;
      }
      setTrigger(detectTextareaWikilink(el.value, el.selectionStart));
    };
    const onBlur = () => {
      window.setTimeout(() => {
        if (document.activeElement !== el) setTrigger(null);
      }, 150);
    };
    el.addEventListener('input', scan);
    el.addEventListener('keyup', scan);
    el.addEventListener('click', scan);
    el.addEventListener('blur', onBlur);
    scan();
    return () => {
      el.removeEventListener('input', scan);
      el.removeEventListener('keyup', scan);
      el.removeEventListener('click', scan);
      el.removeEventListener('blur', onBlur);
    };
  }, [textarea, enabled, value]);

  useEffect(() => {
    if (!trigger) {
      setRemote(null);
      return;
    }
    ensureCatalogue();
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .wikilinkSuggest(trigger.query, { exclude: excludeKey ?? null, limit: 8 })
        .then(res => {
          if (!ctrl.signal.aborted) setRemote(res.suggestions);
        })
        .catch(() => undefined);
    }, 65);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [trigger?.query, excludeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = useMemo(() => {
    if (!trigger) return [];
    const base = remote ?? localWikilinkSuggestions(trigger.query, excludeKey ?? null, 8);
    const out: ({ kind: 'link'; item: WikilinkSuggestion } | { kind: 'create'; title: string })[] = base.map(item => ({
      kind: 'link',
      item,
    }));
    const q = trigger.query.trim();
    if (q.length >= 2 && !base.some(b => b.title.toLowerCase() === q.toLowerCase())) {
      out.push({ kind: 'create', title: q });
    }
    return out;
  }, [trigger, remote, excludeKey]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trigger?.query]);

  const choose = useCallback(
    async (entry: { kind: 'link'; item: WikilinkSuggestion } | { kind: 'create'; title: string }, openAfter = false) => {
      const cur = triggerRef.current;
      const el = textarea.current;
      if (!cur || !el || busy) return;
      if (entry.kind === 'link') {
        const inserted = `${entry.item.insertText} `;
        const next = el.value.slice(0, cur.from) + inserted + el.value.slice(cur.to);
        onChange(next, cur.from + inserted.length);
        setTrigger(null);
        if (openAfter) navigate(entry.item.url);
        return;
      }
      setBusy(true);
      try {
        const created = await api.createLibraryPage({ title: entry.title, lang: fr ? 'fr' : 'en' });
        refreshCatalogue();
        const inserted = `${formatWikilinkInsert({ kind: 'document', rawId: created.id, title: created.title })} `;
        const next = el.value.slice(0, cur.from) + inserted + el.value.slice(cur.to);
        onChange(next, cur.from + inserted.length);
        setTrigger(null);
        if (openAfter) navigate(created.url);
      } finally {
        setBusy(false);
      }
    },
    [textarea, busy, onChange, fr],
  );

  useEffect(() => {
    const el = textarea.current;
    if (!el || !trigger || !items.length) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!triggerRef.current) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(i => (i + 1) % items.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(i => (i - 1 + items.length) % items.length);
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        const picked = items[activeIndex] ?? items[0];
        if (picked) void choose(picked, event.shiftKey);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setTrigger(null);
      }
    };
    el.addEventListener('keydown', onKeyDown, true);
    return () => el.removeEventListener('keydown', onKeyDown, true);
  }, [textarea, trigger, items, activeIndex, choose]);

  if (!trigger || !items.length || !textarea.current) return null;
  const rect = textarea.current.getBoundingClientRect();
  const left = Math.max(12, Math.min(rect.left + 12, window.innerWidth - 336));
  const top = Math.max(12, Math.min(rect.top + 36, window.innerHeight - 280));

  const iconFor = (kind: WikilinkSuggestion['kind']) => {
    switch (kind) {
      case 'wiki':
      case 'source':
        return <BookOpen size={14} />;
      case 'project':
        return <Folder size={14} />;
      case 'ticket':
        return <Hash size={14} />;
      case 'note':
        return <StickyNote size={14} />;
      default:
        return <Link2 size={14} />;
    }
  };

  return (
    <div
      className="slash-page-menu"
      role="listbox"
      aria-label={fr ? '[[ · Lier une page ou un concept' : '[[ · Link a page or concept'}
      style={{ left, top }}
      onMouseDown={e => e.preventDefault()}
    >
      <div className="slash-page-menu__head">
        <span>{fr ? '[[ · Wikilink Obsidian' : '[[ · Obsidian Wikilink'}</span>
        <kbd>↵</kbd>
      </div>
      <ul className="slash-page-menu__list">
        {items.map((entry, idx) => (
          <li key={entry.kind === 'create' ? `create:${entry.title}` : entry.item.key}>
            <button
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              disabled={busy}
              className={`slash-page-menu__item${idx === activeIndex ? ' is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => void choose(entry, false)}
            >
              <span className="slash-page-menu__icon" aria-hidden="true">
                {entry.kind === 'create' ? <FilePlus2 size={14} /> : iconFor(entry.item.kind)}
              </span>
              <span className="slash-page-menu__body">
                <span className="slash-page-menu__title">
                  {entry.kind === 'create'
                    ? fr
                      ? `Créer « ${entry.title} »`
                      : `Create "${entry.title}"`
                    : entry.item.title}
                </span>
                <span className="slash-page-menu__sub">
                  {entry.kind === 'create'
                    ? fr
                      ? 'Nouvelle page Bibliothèque'
                      : 'New Library page'
                    : entry.item.subtitle || entry.item.kind}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const INLINE_WIKILINK_RE = new RegExp(WIKILINK_REGEX_SOURCE, 'g');

/**
 * Renders plain text with inline clickable `[[wikilink]]` chips (used in Notes reading mode).
 */
export function WikilinkPlainText({ text }: { text: string }) {
  const hasWiki = text.includes('[[');
  useSyncExternalStore(subscribeReferences, () => (hasWiki ? referencesVersion() : 0), () => 0);
  useEffect(() => {
    if (hasWiki) ensureCatalogue();
  }, [hasWiki]);

  if (!hasWiki) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let idx = 0;
  for (const m of text.matchAll(INLINE_WIKILINK_RE)) {
    const start = m.index ?? 0;
    if (start > cursor) parts.push(<Fragment key={`t${idx++}`}>{text.slice(cursor, start)}</Fragment>);
    parts.push(
      <WikilinkChip
        key={`w${idx++}`}
        target={m[1].trim()}
        heading={m[2]?.trim() || null}
        alias={m[3]?.trim() || null}
        repository={null}
      />,
    );
    cursor = start + m[0].length;
  }
  if (cursor < text.length) parts.push(<Fragment key={`t${idx++}`}>{text.slice(cursor)}</Fragment>);
  return <>{parts}</>;
}
