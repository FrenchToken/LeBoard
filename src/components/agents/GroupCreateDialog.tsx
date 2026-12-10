import '../../styles/whatsapp-groups.css';
// WhatsApp-style "New Agent Group" dialog with T3 Code thread picker and
// Altitude · Depth · Outside Judge · Range crew presets.

import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Compass, LoaderCircle, Search, Users, X } from 'lucide-react';
import type { Provider } from '../../../shared/contracts';
import type { RoomCharter, RoomDetail, RoomProvider, RoomTurnMode } from '../../../shared/rooms';
import type { T3ThreadPref, T3ThreadSummary } from '../../../shared/t3-chat';
import { api, ApiFailure } from '../../api';
import { useI18n } from '../../i18n';
import { Dialog } from '../Dialog';
import { ProviderGlyph } from '../Glyphs';
import { GROUP_PRESETS, ROLE_SUGGESTIONS, t3RoomSessionId, type GroupPreset } from '../../lib/groupCharter';
import { upsertRoomSummary } from '../../lib/roomsStore';

function toGlyphProvider(raw: string | null | undefined): Provider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

function toRoomProvider(raw: string | null | undefined): RoomProvider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

interface SelectedMember {
  thread: T3ThreadSummary;
  title: string;
  role: string;
}

export function GroupCreateDialog({
  open,
  threads,
  prefs,
  initialThreadId = null,
  onClose,
  onCreated,
}: {
  open: boolean;
  threads: readonly T3ThreadSummary[];
  prefs: Record<string, T3ThreadPref>;
  initialThreadId?: string | null;
  onClose: () => void;
  onCreated: (room: RoomDetail) => void;
}) {
  const { locale } = useI18n();
  const fr = locale === 'fr';

  const [presetId, setPresetId] = useState<GroupPreset['id']>('depth-judge');
  const initialPreset = GROUP_PRESETS.find(p => p.id === 'depth-judge')!;
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<RoomTurnMode>(initialPreset.defaultMode);
  const [showCharter, setShowCharter] = useState(true);
  const [charter, setCharter] = useState<RoomCharter>(() => (fr ? { ...initialPreset.charterFr } : { ...initialPreset.charterEn }));
  const [firstMessage, setFirstMessage] = useState('');
  const [query, setQuery] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const availableThreads = useMemo(() => {
    return threads
      .filter(t => !t.archived && !prefs[t.id]?.archived)
      .map(t => {
        const pref = prefs[t.id];
        const effectiveTitle = pref?.customTitle?.trim() || t.title?.trim() || t.id;
        const isPinned = Boolean(pref?.pinned || pref?.projectMode);
        return { thread: t, title: effectiveTitle, isPinned };
      })
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return Date.parse(b.thread.updatedAt ?? '') - Date.parse(a.thread.updatedAt ?? '');
      });
  }, [threads, prefs]);

  const [selected, setSelected] = useState<SelectedMember[]>(() => {
    if (!initialThreadId) return [];
    const match = availableThreads.find(item => item.thread.id === initialThreadId);
    if (!match) return [];
    return [{ thread: match.thread, title: match.title, role: initialPreset.suggestedRoles[0] ?? '' }];
  });

  const selectedIds = useMemo(() => new Set(selected.map(s => s.thread.id)), [selected]);

  const filteredThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return availableThreads.slice(0, 30);
    return availableThreads
      .filter(
        item =>
          item.title.toLowerCase().includes(q) ||
          (item.thread.projectName ?? '').toLowerCase().includes(q) ||
          (item.thread.provider ?? '').toLowerCase().includes(q) ||
          (item.thread.model ?? '').toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [availableThreads, query]);

  const applyPreset = (preset: GroupPreset) => {
    setPresetId(preset.id);
    setMode(preset.defaultMode);
    setCharter(fr ? { ...preset.charterFr } : { ...preset.charterEn });
    setShowCharter(preset.id !== 'custom');
    setSelected(prev =>
      prev.map((member, idx) => ({
        ...member,
        role: preset.suggestedRoles[idx] ?? member.role,
      })),
    );
  };

  const toggleThread = (item: { thread: T3ThreadSummary; title: string }) => {
    setSelected(prev => {
      if (prev.some(s => s.thread.id === item.thread.id)) {
        return prev.filter(s => s.thread.id !== item.thread.id);
      }
      const preset = GROUP_PRESETS.find(p => p.id === presetId);
      const suggested = preset?.suggestedRoles[prev.length] ?? '';
      return [...prev, { thread: item.thread, title: item.title, role: suggested }];
    });
  };

  const updateRole = (threadId: string, role: string) => {
    setSelected(prev => prev.map(s => (s.thread.id === threadId ? { ...s, role } : s)));
  };

  const submit = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(fr ? 'Donne un nom au groupe.' : 'Give the group a name.');
      return;
    }
    if (selected.length === 0) {
      setError(fr ? 'Choisis au moins un agent T3.' : 'Pick at least one T3 agent.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const cleanCharter =
        charter.altitude?.trim() || charter.depth?.trim() || charter.judge?.trim() || charter.range?.trim()
          ? {
              altitude: charter.altitude?.trim() || null,
              depth: charter.depth?.trim() || null,
              judge: charter.judge?.trim() || null,
              range: charter.range?.trim() || null,
            }
          : undefined;
      const room = await api.createRoom({
        title: trimmedTitle,
        mode,
        goal: cleanCharter?.altitude ?? null,
        charter: cleanCharter,
        ...(firstMessage.trim() ? { firstMessage: firstMessage.trim() } : {}),
        members: selected.map(s => ({
          sessionId: t3RoomSessionId(s.thread.id),
          join: 'direct',
          name: s.title,
          role: s.role.trim() || null,
          provider: toRoomProvider(s.thread.provider),
          model: s.thread.model ?? null,
        })),
        requestId: crypto.randomUUID(),
      });
      upsertRoomSummary(room);
      onCreated(room);
    } catch (err) {
      setError(
        err instanceof ApiFailure
          ? err.message
          : fr
            ? 'Impossible de créer le groupe. Réessaie.'
            : 'Could not create the group. Try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <Dialog
      open={open}
      title={fr ? 'Nouveau groupe d’agents' : 'New agent group'}
      onClose={onClose}
      className="wag-create-dialog"
    >
      <div className="dialog__body wag-create-grid">
        <div className="wag-field">
          <label>{fr ? 'Modèle d’équipe (Range)' : 'Crew preset (Range)'}</label>
          <div className="wag-preset-grid">
            {GROUP_PRESETS.map(preset => (
              <button
                key={preset.id}
                type="button"
                className={`wag-preset${presetId === preset.id ? ' is-selected' : ''}`}
                onClick={() => applyPreset(preset)}
              >
                <strong>{fr ? preset.labelFr : preset.labelEn}</strong>
                <span>{fr ? preset.subtitleFr : preset.subtitleEn}</span>
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'end' }}>
          <div className="wag-field">
            <label htmlFor="wag-create-title">{fr ? 'Nom du groupe' : 'Group name'}</label>
            <input
              id="wag-create-title"
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder={fr ? 'ex. Refonte Agents, Audit PR, Stratégie Produit…' : 'e.g. Agents War Room, PR Audit, Product Strategy…'}
              autoFocus
            />
          </div>
          <div className="wag-field">
            <label>{fr ? 'Tours de parole' : 'Speaking mode'}</label>
            <div className="wag-seg" role="group" aria-label={fr ? 'Mode de parole' : 'Turn mode'}>
              <button type="button" className={`wag-seg__btn${mode === 'round' ? ' is-active' : ''}`} onClick={() => setMode('round')}>
                {fr ? 'Tour par tour' : 'Round'}
              </button>
              <button type="button" className={`wag-seg__btn${mode === 'free' ? ' is-active' : ''}`} onClick={() => setMode('free')}>
                @Mentions
              </button>
            </div>
          </div>
        </div>

        <div className="wag-field">
          <button
            type="button"
            className="wag-pill-btn"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setShowCharter(v => !v)}
          >
            {showCharter ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Compass size={14} />
            {fr ? 'Charte Altitude · Depth · Juge · Range' : 'Altitude · Depth · Judge · Range charter'}
          </button>
          {showCharter ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 6 }}>
              <div className="wag-field">
                <label htmlFor="wag-c-alt">{fr ? 'Altitude (Outcome)' : 'Altitude (Outcome)'}</label>
                <textarea
                  id="wag-c-alt"
                  value={charter.altitude ?? ''}
                  onChange={e => setCharter(c => ({ ...c, altitude: e.target.value }))}
                  placeholder={fr ? 'Quel vrai résultat vise-t-on au-dessus de la tâche ?' : 'What real outcome above the literal task?'}
                />
              </div>
              <div className="wag-field">
                <label htmlFor="wag-c-depth">{fr ? 'Depth (Sources brutes)' : 'Depth (Raw sources)'}</label>
                <textarea
                  id="wag-c-depth"
                  value={charter.depth ?? ''}
                  onChange={e => setCharter(c => ({ ...c, depth: e.target.value }))}
                  placeholder={fr ? 'Fichiers bruts, données ou méthodes expertes à utiliser' : 'Raw files, data, or expert methods to start from'}
                />
              </div>
              <div className="wag-field">
                <label htmlFor="wag-c-judge">{fr ? 'Juge externe (Verification)' : 'Outside Judge (Verification)'}</label>
                <textarea
                  id="wag-c-judge"
                  value={charter.judge ?? ''}
                  onChange={e => setCharter(c => ({ ...c, judge: e.target.value }))}
                  placeholder={fr ? 'Qu’est-ce qui prouve le résultat hors des agents ?' : 'What outside check proves the result?'}
                />
              </div>
              <div className="wag-field">
                <label htmlFor="wag-c-range">{fr ? 'Range (Règles d’équipe)' : 'Range (Crew lenses)'}</label>
                <textarea
                  id="wag-c-range"
                  value={charter.range ?? ''}
                  onChange={e => setCharter(c => ({ ...c, range: e.target.value }))}
                  placeholder={fr ? 'Rôles croisés, verbes concrets de chaque membre' : 'Cross-disciplinary lenses & concrete verbs'}
                />
              </div>
            </div>
          ) : null}
        </div>

        <div className="wag-field">
          <label>
            <Users size={13} />
            {fr ? `Membres T3 (${selected.length} sélectionné${selected.length > 1 ? 's' : ''})` : `T3 Members (${selected.length} selected)`}
          </label>
          {selected.length > 0 ? (
            <div className="wag-selected-members">
              {selected.map(item => (
                <div key={item.thread.id} className="wag-selected-chip">
                  <ProviderGlyph provider={toGlyphProvider(item.thread.provider)} size={14} />
                  <span className="wag-selected-chip__name">{item.title}</span>
                  <input
                    type="text"
                    list="wag-role-suggestions"
                    value={item.role}
                    onChange={e => updateRole(item.thread.id, e.target.value)}
                    placeholder={fr ? 'Rôle (ex. Skeptic)' : 'Role (e.g. Skeptic)'}
                    aria-label={fr ? `Rôle pour ${item.title}` : `Role for ${item.title}`}
                  />
                  <button
                    type="button"
                    className="wag-act-btn"
                    onClick={() => toggleThread({ thread: item.thread, title: item.title })}
                    aria-label={fr ? `Retirer ${item.title}` : `Remove ${item.title}`}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              <datalist id="wag-role-suggestions">
                {ROLE_SUGGESTIONS.map(r => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </div>
          ) : null}

          <div style={{ position: 'relative', marginTop: 4 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ink-3)', pointerEvents: 'none' }} />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={fr ? 'Filtrer les agents T3 par nom, projet ou modèle…' : 'Search T3 agents by name, project, or model…'}
              style={{ paddingLeft: 30 }}
            />
          </div>

          <div className="wag-picker-list" role="listbox" aria-multiselectable="true">
            {filteredThreads.length === 0 ? (
              <p style={{ margin: 8, fontSize: 13, color: 'var(--ink-3)' }}>
                {fr ? 'Aucun agent T3 trouvé.' : 'No T3 agents found.'}
              </p>
            ) : (
              filteredThreads.map(item => {
                const picked = selectedIds.has(item.thread.id);
                return (
                  <button
                    key={item.thread.id}
                    type="button"
                    role="option"
                    aria-selected={picked}
                    className={`wag-picker-row${picked ? ' is-selected' : ''}`}
                    onClick={() => toggleThread(item)}
                  >
                    <ProviderGlyph provider={toGlyphProvider(item.thread.provider)} size={14} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
                    {item.isPinned ? <span className="wag-role-tag">{fr ? 'Épinglé' : 'Pinned'}</span> : null}
                    <span className="wag-picker-row__meta">{item.thread.projectName ?? item.thread.provider ?? ''}</span>
                    {picked ? <Check size={14} style={{ color: 'var(--accent)', flex: 'none' }} /> : null}
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="wag-field">
          <label htmlFor="wag-first-msg">{fr ? 'Premier message (optionnel)' : 'Opening message (optional)'}</label>
          <textarea
            id="wag-first-msg"
            value={firstMessage}
            onChange={e => setFirstMessage(e.target.value)}
            placeholder={
              mode === 'round'
                ? fr
                  ? 'Lance la discussion : le premier agent de la liste répondra en premier.'
                  : 'Kick off the conversation: the first agent in order will reply first.'
                : fr
                  ? 'Tape @all ou @handle pour réveiller les agents dès l’ouverture.'
                  : 'Type @all or @handle to wake agents on launch.'
            }
          />
        </div>

        {error ? <p role="alert" style={{ margin: 0, color: 'var(--danger, #dc2626)', fontSize: 13 }}>{error}</p> : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={submitting}>
            {fr ? 'Annuler' : 'Cancel'}
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void submit()} disabled={submitting || selected.length === 0 || !title.trim()}>
            {submitting ? <LoaderCircle size={14} className="spin" /> : null}
            {fr ? 'Créer le groupe' : 'Create group'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
