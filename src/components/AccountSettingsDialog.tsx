import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  KeyRound,
  LoaderCircle,
  Lock,
  LogOut,
  Plug,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { AccountKeyTestResponse, ByokKeyStatus, ByokProvider } from '../../shared/auth';
import { api } from '../api';
import { authStore, useAuth } from '../lib/auth';
import { useI18n } from '../i18n';
import { McpConnectorsPanel } from './McpConnectorsPanel';

interface ProviderMeta {
  id: ByokProvider;
  label: string;
  placeholder: string;
  descEn: string;
  descFr: string;
}

const PROVIDERS: readonly ProviderMeta[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    placeholder: 'sk-proj-...',
    descEn: 'Powers Clicky voice, realtime sessions, GPT reasoning & diagrams.',
    descFr: 'Alimente la voix Clicky, les sessions temps réel, GPT et les schémas.',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    placeholder: 'sk-ant-api03-...',
    descEn: 'Claude models for long-form synthesis, review & deep writing.',
    descFr: 'Modèles Claude pour la synthèse longue, la relecture et l’écriture.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    placeholder: 'AIza...',
    descEn: 'Fast multimodal analysis and large-context research synthesis.',
    descFr: 'Analyse multimodale rapide et synthèse sur grand contexte.',
  },
];

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function AccountSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const auth = useAuth();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');

  const [keys, setKeys] = useState<ByokKeyStatus[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [drafts, setDrafts] = useState<Record<ByokProvider, string>>({ openai: '', anthropic: '', gemini: '' });
  const [busyProvider, setBusyProvider] = useState<ByokProvider | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<ByokProvider, AccountKeyTestResponse>>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [activeTab, setActiveTab] = useState<'account' | 'mcp'>('account');

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingKeys(true);
    setError(null);
    setNotice(null);
    if (!auth.workspaceProfile) void authStore.loadWorkspaceProfile();
    void api.accountKeys()
      .then(res => {
        if (active) setKeys(res.keys);
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load AI keys.');
      })
      .finally(() => {
        if (active) setLoadingKeys(false);
      });
    return () => { active = false; };
  }, [open, auth.workspaceProfile]);

  if (!open || !auth.session?.user) return null;

  const { user, workspace } = auth.session;
  const profile = auth.workspaceProfile?.profile;
  const skillsCount = profile?.skills.length ?? workspace?.stats?.skillsCount ?? 0;
  const workspaceTitle = workspace?.displayName || profile?.workspaceDisplayName || workspace?.slug || 'Personal';

  const statusFor = (provider: ByokProvider): ByokKeyStatus =>
    keys.find(item => item.provider === provider) ?? { provider, configured: false, hint: null, updatedAt: null };

  const handleSaveKey = async (event: FormEvent, provider: ByokProvider) => {
    event.preventDefault();
    const raw = drafts[provider].trim();
    if (!raw) return;
    setBusyProvider(provider);
    setError(null);
    setNotice(null);
    try {
      const res = await api.saveAccountKey(provider, raw);
      setKeys(res.keys);
      setDrafts(prev => ({ ...prev, [provider]: '' }));
      setTestResults(prev => ({ ...prev, [provider]: undefined }));
      setNotice(fr ? `Clé ${provider} chiffrée et enregistrée.` : `${provider} key encrypted and saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save key.');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleDeleteKey = async (provider: ByokProvider) => {
    setBusyProvider(provider);
    setError(null);
    setNotice(null);
    try {
      const res = await api.deleteAccountKey(provider);
      setKeys(res.keys);
      setTestResults(prev => ({ ...prev, [provider]: undefined }));
      setNotice(fr ? `Clé ${provider} supprimée.` : `${provider} key removed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove key.');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleTestKey = async (provider: ByokProvider) => {
    setBusyProvider(provider);
    setError(null);
    setNotice(null);
    try {
      const res = await api.testAccountKey(provider);
      setTestResults(prev => ({ ...prev, [provider]: res }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not test key.');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const res = await fetch(api.accountExportUrl(), {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(fr ? 'Échec de l’export de l’espace.' : 'Could not export workspace.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `master-board-${workspace?.slug ?? 'workspace'}-export.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(fr ? 'Export JSON téléchargé.' : 'Workspace JSON export downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="acct-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`acct-dialog${activeTab === 'mcp' ? ' acct-dialog--wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="acct-dialog-title"
      >
        <header className="acct-header">
          <div>
            <h2 id="acct-dialog-title" className="acct-title">
              {fr ? 'Compte & Espace privé' : 'Account & Private Workspace'}
            </h2>
            <p className="acct-sub">
              {fr
                ? 'Gérez votre base isolée, vos clés IA chiffrées (BYOK), vos connecteurs MCP et vos exports.'
                : 'Manage your isolated database, encrypted BYOK AI keys, MCP connectors, and data export.'}
            </p>
          </div>
          <button
            type="button"
            className="acct-close"
            onClick={onClose}
            aria-label={fr ? 'Fermer' : 'Close'}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <nav className="acct-tabs" role="tablist" aria-label={fr ? 'Sections du compte' : 'Account sections'}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'account'}
            className={`acct-tab${activeTab === 'account' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('account')}
          >
            <KeyRound size={14} aria-hidden="true" />
            <span>{fr ? 'Compte & Clés IA' : 'Account & AI Keys'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'mcp'}
            className={`acct-tab${activeTab === 'mcp' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('mcp')}
          >
            <Plug size={14} aria-hidden="true" />
            <span>{fr ? 'Connecteurs (MCP)' : 'Connectors (MCP)'}</span>
          </button>
        </nav>

        <div className="acct-body">
          {activeTab === 'mcp' ? (
            <McpConnectorsPanel compact />
          ) : (
            <>
          {error && (
            <div className="auth-error" role="alert">
              <TriangleAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="acct-notice" role="status">
              <CheckCircle2 size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span>{notice}</span>
            </div>
          )}

          {/* Profile & isolated workspace overview */}
          <section className="acct-section" aria-label={fr ? 'Profil et base isolée' : 'Profile and workspace'}>
            <div className="acct-profile-card">
              <span className="auth-avatar auth-avatar--lg">
                {user.avatarUrl
                  ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" />
                  : initialsOf(user.name)}
              </span>
              <div className="acct-profile-meta">
                <div className="acct-profile-name">{user.name}</div>
                {user.email && <div className="acct-profile-email">{user.email}</div>}
                <div className="acct-stats-row">
                  <span className="acct-stat-pill">
                    <Database size={12} aria-hidden="true" />
                    <span>{workspaceTitle}</span>
                  </span>
                  <span className="acct-stat-pill">
                    <ShieldCheck size={12} aria-hidden="true" />
                    <span>{fr ? 'SQLite isolé' : 'Isolated SQLite'}</span>
                  </span>
                  <span className="acct-stat-pill">
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{skillsCount} {fr ? 'skills' : 'skills'}</span>
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* BYOK AI Keys */}
          <section className="acct-section" aria-labelledby="acct-byok-heading">
            <div className="acct-section-head">
              <div className="acct-section-title-row">
                <KeyRound size={15} className="acct-section-icon" aria-hidden="true" />
                <h3 id="acct-byok-heading" className="acct-section-title">
                  {fr ? 'Clés IA personnelles (BYOK)' : 'Personal AI Keys (BYOK)'}
                </h3>
              </div>
              <span className="acct-enc-badge">
                <Lock size={11} aria-hidden="true" />
                <span>AES-256-GCM</span>
              </span>
            </div>
            <p className="acct-section-desc">
              {fr
                ? 'Chiffrées au repos dans votre coffre isolé. Vos clés en clair ne sont jamais renvoyées au navigateur ni partagées.'
                : 'Encrypted at rest inside your private tenant vault. Plaintext keys are never returned to the browser or shared.'}
            </p>

            {loadingKeys ? (
              <div className="acct-loading">
                <LoaderCircle size={15} className="spin" aria-hidden="true" />
                <span>{fr ? 'Chargement du coffre…' : 'Loading key vault…'}</span>
              </div>
            ) : (
              <div className="acct-keys-list">
                {PROVIDERS.map(provider => {
                  const status = statusFor(provider.id);
                  const isBusy = busyProvider === provider.id;
                  const testResult = testResults[provider.id];
                  return (
                    <div key={provider.id} className="acct-key-card">
                      <div className="acct-key-top">
                        <div>
                          <div className="acct-key-name">{provider.label}</div>
                          <div className="acct-key-desc">{fr ? provider.descFr : provider.descEn}</div>
                        </div>
                        <span className={`acct-key-status ${status.configured ? 'is-set' : ''}`}>
                          {status.configured
                            ? (status.hint ?? (fr ? 'Configurée' : 'Configured'))
                            : (fr ? 'Non définie' : 'Not set')}
                        </span>
                      </div>

                      <form className="acct-key-form" onSubmit={e => void handleSaveKey(e, provider.id)}>
                        <input
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          className="acct-key-input"
                          placeholder={status.configured ? (fr ? 'Remplacer la clé…' : 'Replace existing key…') : provider.placeholder}
                          value={drafts[provider.id]}
                          onChange={e => setDrafts(prev => ({ ...prev, [provider.id]: e.target.value }))}
                          aria-label={`${provider.label} API key`}
                        />
                        <button
                          type="submit"
                          className="acct-btn acct-btn--primary"
                          disabled={isBusy || drafts[provider.id].trim().length < 8}
                        >
                          {isBusy ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : null}
                          <span>{fr ? 'Enregistrer' : 'Save'}</span>
                        </button>
                        {status.configured && (
                          <>
                            <button
                              type="button"
                              className="acct-btn"
                              disabled={isBusy}
                              onClick={() => void handleTestKey(provider.id)}
                            >
                              {fr ? 'Tester' : 'Test'}
                            </button>
                            <button
                              type="button"
                              className="acct-btn acct-btn--danger"
                              disabled={isBusy}
                              onClick={() => void handleDeleteKey(provider.id)}
                              aria-label={fr ? `Supprimer la clé ${provider.label}` : `Remove ${provider.label} key`}
                              title={fr ? 'Supprimer' : 'Remove'}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </form>

                      {testResult && (
                        <div className={`acct-test-feedback ${testResult.ok ? 'is-ok' : 'is-bad'}`}>
                          {testResult.ok
                            ? <CheckCircle2 size={13} aria-hidden="true" />
                            : <TriangleAlert size={13} aria-hidden="true" />}
                          <span>{testResult.message}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Data portability & Sign out */}
          <section className="acct-section acct-section--footer">
            <div className="acct-export-row">
              <div>
                <div className="acct-key-name">{fr ? 'Exporter mon espace' : 'Export Workspace'}</div>
                <div className="acct-key-desc">
                  {fr
                    ? 'Téléchargez toutes vos pages, documents, projets, tâches, notes et wiki en JSON portable (sans clés API).'
                    : 'Download all your pages, native docs, projects, tasks, notes, and wiki as portable JSON (no API keys).'}
                </div>
              </div>
              <button
                type="button"
                className="acct-btn"
                disabled={exporting}
                onClick={() => void handleExport()}
              >
                {exporting
                  ? <LoaderCircle size={14} className="spin" aria-hidden="true" />
                  : <Download size={14} aria-hidden="true" />}
                <span>{fr ? 'Exporter (.json)' : 'Export (.json)'}</span>
              </button>
            </div>

            <div className="acct-signout-row">
              <span className="acct-signout-note">
                {fr
                  ? `Session active · ${workspace?.slug ?? 'espace personnel'}`
                  : `Active session · ${workspace?.slug ?? 'personal space'}`}
              </span>
              <button
                type="button"
                className="acct-btn acct-btn--danger"
                onClick={() => {
                  onClose();
                  void authStore.logout();
                }}
              >
                <LogOut size={14} aria-hidden="true" />
                <span>{fr ? 'Se déconnecter' : 'Sign out'}</span>
              </button>
            </div>
          </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
