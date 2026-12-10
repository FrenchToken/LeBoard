import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronUp,
  Cpu,
  Database,
  Download,
  FileText,
  KeyRound,
  Layers,
  LoaderCircle,
  Lock,
  LogOut,
  Network,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import { BrandMark } from './Glyphs';
import { AccountSettingsDialog } from './AccountSettingsDialog';
import { authStore, describeAuthError, useAuth } from '../lib/auth';
import { api } from '../api';
import { useI18n } from '../i18n';

interface StarterTemplateCard {
  id: string;
  titleEn: string;
  titleFr: string;
  descEn: string;
  descFr: string;
}

const ONBOARDING_TEMPLATES: readonly StarterTemplateCard[] = [
  {
    id: 'product-workspace',
    titleEn: 'Product Roadmap',
    titleFr: 'Feuille de route produit',
    descEn: 'Strategy brief, milestones, and linked project tracker.',
    descFr: 'Brief stratégique, jalons et suivi de projet lié.',
  },
  {
    id: 'research-wiki',
    titleEn: 'Research & Wiki',
    titleFr: 'Recherche & Wiki',
    descEn: 'Synthesis hub connected to your knowledge graph.',
    descFr: 'Hub de synthèse relié à votre graphe de connaissances.',
  },
  {
    id: 'engineering-specs',
    titleEn: 'Engineering RFCs',
    titleFr: 'Specs & Architecture',
    descEn: 'Structured design doc template with clean decision logs.',
    descFr: 'Modèle de RFC technique avec journal de décisions.',
  },
];

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.71H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.71A5.41 5.41 0 0 1 3.69 9c0-.59.1-1.17.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.82.96 4.04l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function UserAvatar({ name, avatarUrl }: { name: string; avatarUrl: string | null }) {
  if (avatarUrl) {
    return (
      <span className="auth-avatar">
        <img src={avatarUrl} alt="" referrerPolicy="no-referrer" />
      </span>
    );
  }
  return <span className="auth-avatar" aria-hidden="true">{initialsOf(name)}</span>;
}

/**
 * Gates the workspace in `oauth` mode behind a flagship SaaS sign-in screen and 1-step workspace onboarding.
 * In `local` mode (`MB_AUTH_MODE=local`, the default on 127.0.0.1), renders children directly with zero chrome.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth();

  useEffect(() => {
    if (!auth.ready && !auth.loading) {
      void authStore.hydrate();
    }
  }, [auth.ready, auth.loading]);

  // Default single-user local mode: completely invisible and zero-friction.
  if (auth.session?.mode === 'local') {
    return <>{children}</>;
  }

  if (!auth.ready) {
    return (
      <div className="auth-screen" role="status" aria-live="polite">
        <p className="inline-icon muted">
          <LoaderCircle size={15} className="spin" aria-hidden="true" />
          <span>Loading workspace…</span>
        </p>
      </div>
    );
  }

  if (!auth.session) {
    return <SessionErrorScreen />;
  }

  if (!auth.session.authenticated) {
    return <SignInScreen />;
  }

  if (auth.showBootstrap) {
    return <BootstrapScreen />;
  }

  return <>{children}</>;
}

function SessionErrorScreen() {
  const auth = useAuth();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');

  return (
    <div className="auth-screen">
      <section className="auth-card" aria-labelledby="auth-error-title" role="alert">
        <div className="auth-brand">
          <BrandMark size={32} lit={false} />
          <div>
            <h1 id="auth-error-title" className="auth-brand__title">LeBoard</h1>
            <p className="auth-brand__sub">
              {fr
                ? 'Impossible de vérifier votre session pour le moment.'
                : 'Could not check your session right now.'}
            </p>
          </div>
        </div>

        <div className="auth-error">
          <TriangleAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{describeAuthError(auth.error, fr) ?? (fr ? 'Le service d’authentification ne répond pas.' : 'The authentication service is unavailable.')}</span>
        </div>

        <button
          type="button"
          className="auth-primary-btn"
          disabled={auth.loading}
          onClick={() => void authStore.refresh()}
        >
          <RefreshCw size={15} className={auth.loading ? 'spin' : undefined} aria-hidden="true" />
          <span>{fr ? 'Réessayer' : 'Retry'}</span>
        </button>
      </section>
    </div>
  );
}

function SignInScreen() {
  const auth = useAuth();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const session = auth.session!;
  const [customEmail, setCustomEmail] = useState('');
  const [customName, setCustomName] = useState('');
  const [devExpanded, setDevExpanded] = useState(!session.googleConfigured);
  const errorText = describeAuthError(auth.error, fr);

  const handleGoogleSignIn = () => {
    const redirectTo = typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/';
    const safeRedirect = redirectTo.startsWith('/') && !redirectTo.startsWith('//') ? redirectTo : '/';
    window.location.assign(`/api/auth/google/start?redirectTo=${encodeURIComponent(safeRedirect)}`);
  };

  const handleCustomDevSubmit = (event: FormEvent) => {
    event.preventDefault();
    const email = customEmail.trim();
    if (!email) return;
    void authStore.devLogin({ email, name: customName.trim() || undefined });
  };

  return (
    <div className="auth-screen auth-screen--split">
      <div className="auth-split">
        {/* Left editorial hero + subtle product architecture preview */}
        <section className="auth-hero" aria-labelledby="auth-hero-headline">
          <div className="auth-hero__top">
            <span className="auth-hero__brand">
              <BrandMark size={26} lit={true} />
              <span className="auth-hero__wordmark">LeBoard</span>
            </span>
            <span className="auth-hero__badge">
              <Lock size={11} aria-hidden="true" />
              <span>{fr ? 'Base privée isolée' : 'Private Isolated Cloud'}</span>
            </span>
          </div>

          <h1 id="auth-hero-headline" className="auth-hero__headline">
            {fr
              ? 'Votre espace natif IA, dans votre propre base privée.'
              : 'Your AI-native workspace, in your own private database.'}
          </h1>

          <p className="auth-hero__lead">
            {fr
              ? 'Bibliothèque éditoriale, graphe de connaissances Obsidian, voix et agents autonomes — strictement cloisonnés sur votre base SQLite dédiée.'
              : 'Notion-grade library, Obsidian knowledge graph, voice & autonomous agents — in your own private database.'}
          </p>

          <div className="auth-highlights" aria-label={fr ? 'Capacités incluses' : 'Core capabilities'}>
            <div className="auth-highlight">
              <span className="auth-highlight__icon"><Database size={15} aria-hidden="true" /></span>
              <div>
                <div className="auth-highlight__title">{fr ? 'Isolation SQLite par compte' : 'Dedicated SQLite per account'}</div>
                <div className="auth-highlight__desc">
                  {fr
                    ? 'Pages, projets, tâches, mémoire et wiki vivent dans votre propre dossier cloisonné.'
                    : 'Pages, projects, tasks, memory, and wiki live in your own private vault.'}
                </div>
              </div>
            </div>
            <div className="auth-highlight">
              <span className="auth-highlight__icon"><Network size={15} aria-hidden="true" /></span>
              <div>
                <div className="auth-highlight__title">{fr ? 'Bibliothèque & Graphe reliés' : 'Connected Library & Graph'}</div>
                <div className="auth-highlight__desc">
                  {fr
                    ? 'Documents natifs, liens [[wikilinks]] bidirectionnels et sources toujours synchronisées.'
                    : 'Native documents, bidirectional [[wikilinks]], and captured sources in one calm view.'}
                </div>
              </div>
            </div>
            <div className="auth-highlight">
              <span className="auth-highlight__icon"><KeyRound size={15} aria-hidden="true" /></span>
              <div>
                <div className="auth-highlight__title">{fr ? 'Clés IA chiffrées (BYOK)' : 'Encrypted BYOK AI Keys'}</div>
                <div className="auth-highlight__desc">
                  {fr
                    ? 'Connectez OpenAI, Anthropic ou Gemini (AES-256-GCM). Export complet JSON en un clic.'
                    : 'Bring OpenAI, Anthropic, or Gemini with AES-256-GCM storage and 1-click JSON export.'}
                </div>
              </div>
            </div>
          </div>

          {/* Subtle editorial product preview card */}
          <div className="auth-preview" aria-hidden="true">
            <div className="auth-preview__chrome">
              <span className="auth-preview__dots"><i /><i /><i /></span>
              <span className="auth-preview__path">Library › Product Strategy</span>
              <span className="auth-preview__pill">
                <ShieldCheck size={11} />
                <span>board.sqlite</span>
              </span>
            </div>
            <div className="auth-preview__grid">
              <div className="auth-preview__rail">
                <div className="auth-preview__rail-item is-active"><FileText size={11} /><span>Q4 Architecture</span></div>
                <div className="auth-preview__rail-item"><BookOpen size={11} /><span>Research Graph</span></div>
                <div className="auth-preview__rail-item"><Layers size={11} /><span>Roadmap · Work</span></div>
                <div className="auth-preview__rail-item"><Cpu size={11} /><span>Clicky · Voice</span></div>
              </div>
              <div className="auth-preview__canvas">
                <div className="auth-preview__doc-title">Private Knowledge OS</div>
                <div className="auth-preview__doc-line" />
                <div className="auth-preview__doc-line is-short" />
                <div className="auth-preview__chips">
                  <span className="auth-preview__chip">[[memory-graph]]</span>
                  <span className="auth-preview__chip">[[tenant-vault]]</span>
                  <span className="auth-preview__chip is-accent">AES-256-GCM</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Right elevated sign-in card */}
        <section className="auth-card auth-card--signin" aria-labelledby="auth-signin-title">
          <div className="auth-card__head">
            <h2 id="auth-signin-title" className="auth-card__title">
              {fr ? 'Accéder à votre espace' : 'Sign in to your workspace'}
            </h2>
            <p className="auth-card__sub">
              {fr
                ? 'Connectez-vous avec Google pour ouvrir ou provisionner votre espace privé en quelques secondes.'
                : 'Continue with Google to open or provision your isolated private workspace in seconds.'}
            </p>
          </div>

          {errorText && (
            <div className="auth-error" role="alert">
              <TriangleAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{errorText}</span>
            </div>
          )}

          <div className="auth-cta-stack">
            <button
              type="button"
              className="auth-google-btn"
              disabled={!session.googleConfigured || auth.loading}
              onClick={handleGoogleSignIn}
            >
              <GoogleMark />
              <span>{fr ? 'Continuer avec Google' : 'Continue with Google'}</span>
            </button>

            {!session.googleConfigured && (
              <p className="auth-notice">
                {fr
                  ? 'La connexion Google est en cours de configuration par l’administrateur de cet espace.'
                  : 'Google Sign-In is being configured by your workspace administrator.'}
              </p>
            )}
          </div>

          <div className="auth-trust-strip">
            <span>
              <ShieldCheck size={13} aria-hidden="true" />
              {fr ? 'Identité Google vérifiée · Cookie HttpOnly signé' : 'Verified Google identity · Signed HttpOnly session'}
            </span>
          </div>

          {session.devAuthEnabled && session.devAccounts && session.devAccounts.length > 0 && (
            <div className="auth-dev-zone">
              <button
                type="button"
                className="auth-dev-toggle"
                aria-expanded={devExpanded}
                onClick={() => setDevExpanded(v => !v)}
              >
                <span>{fr ? 'Comptes de démonstration locaux' : 'Local preview accounts'}</span>
                <ChevronUp size={13} className={devExpanded ? undefined : 'is-flipped'} aria-hidden="true" />
              </button>

              {devExpanded && (
                <>
                  <div className="auth-dev-list">
                    {session.devAccounts.map(account => (
                      <button
                        key={account.id}
                        type="button"
                        className="auth-dev-btn"
                        disabled={auth.loading}
                        onClick={() => void authStore.devLogin({ accountId: account.id })}
                      >
                        <UserAvatar name={account.name} avatarUrl={account.avatarUrl} />
                        <span className="auth-dev-btn__info">
                          <span className="auth-dev-btn__name">{account.name}</span>
                          <span className="auth-dev-btn__desc">{account.email} · {account.description}</span>
                        </span>
                        <ArrowRight size={14} className="muted" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                  <form className="auth-dev-form" onSubmit={handleCustomDevSubmit}>
                    <input
                      type="email"
                      className="auth-dev-input"
                      placeholder={fr ? 'autre@example.test' : 'custom@example.test'}
                      value={customEmail}
                      onChange={event => setCustomEmail(event.target.value)}
                      aria-label={fr ? 'Adresse e-mail de test' : 'Custom preview email'}
                      required
                    />
                    <input
                      type="text"
                      className="auth-dev-input"
                      placeholder={fr ? 'Nom (optionnel)' : 'Name (optional)'}
                      value={customName}
                      onChange={event => setCustomName(event.target.value)}
                      aria-label={fr ? 'Nom de test' : 'Custom preview name'}
                    />
                    <button type="submit" className="btn btn--secondary btn--sm" disabled={auth.loading || !customEmail.trim()}>
                      {fr ? 'Ouvrir' : 'Sign in'}
                    </button>
                  </form>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function BootstrapScreen() {
  const auth = useAuth();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const user = auth.session?.user;
  const workspace = auth.session?.workspace;
  const profile = auth.workspaceProfile?.profile;

  const defaultName = workspace?.displayName
    || (user?.name ? (fr ? `Espace de ${user.name.split(' ')[0]}` : `${user.name.split(' ')[0]}'s Workspace`) : 'My Workspace');

  const [workspaceName, setWorkspaceName] = useState(defaultName);
  const [selectedTemplates, setSelectedTemplates] = useState<string[]>(['product-workspace', 'research-wiki']);

  useEffect(() => {
    if (!profile) void authStore.loadWorkspaceProfile();
  }, [profile]);

  const toggleTemplate = (id: string) => {
    setSelectedTemplates(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  };

  const handleComplete = (event: FormEvent) => {
    event.preventDefault();
    void authStore.completeOnboarding({
      workspaceName: workspaceName.trim() || undefined,
      starterTemplates: selectedTemplates,
    });
  };

  const skillsCount = profile?.skills.length ?? workspace?.stats?.skillsCount ?? 4;

  return (
    <div className="auth-screen">
      <section className="auth-card auth-card--bootstrap" aria-labelledby="auth-bootstrap-title">
        <div className="auth-brand">
          <BrandMark size={32} lit={true} />
          <div>
            <h1 id="auth-bootstrap-title" className="auth-brand__title">
              {fr
                ? `Bienvenue, ${user?.name?.split(' ')[0] ?? ''}`
                : `Welcome, ${user?.name?.split(' ')[0] ?? ''}`}
            </h1>
            <p className="auth-brand__sub">
              {fr
                ? 'Votre base privée SQLite est prête. Personnalisez votre espace en une étape.'
                : 'Your isolated SQLite database is provisioned. Tailor your space in one step.'}
            </p>
          </div>
        </div>

        {auth.error && (
          <div className="auth-error" role="alert">
            <TriangleAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{describeAuthError(auth.error, fr)}</span>
          </div>
        )}

        <form className="auth-onboard-form" onSubmit={handleComplete}>
          <label className="auth-field">
            <span className="auth-field__label">
              {fr ? 'Nom de votre espace' : 'Workspace name'}
            </span>
            <input
              type="text"
              className="auth-field__input"
              maxLength={80}
              value={workspaceName}
              onChange={event => setWorkspaceName(event.target.value)}
              placeholder={fr ? 'Mon espace personnel' : 'My Private Workspace'}
            />
          </label>

          <div className="auth-field">
            <span className="auth-field__label">
              {fr ? 'Modèles de démarrage (optionnel)' : 'Starter templates (optional)'}
            </span>
            <div className="auth-tpl-grid">
              {ONBOARDING_TEMPLATES.map(tpl => {
                const active = selectedTemplates.includes(tpl.id);
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className={`auth-tpl-card ${active ? 'is-selected' : ''}`}
                    aria-pressed={active}
                    onClick={() => toggleTemplate(tpl.id)}
                  >
                    <div className="auth-tpl-card__top">
                      <span className="auth-tpl-card__title">{fr ? tpl.titleFr : tpl.titleEn}</span>
                      <span className="auth-tpl-card__check" aria-hidden="true">
                        {active ? <Check size={12} /> : null}
                      </span>
                    </div>
                    <span className="auth-tpl-card__desc">{fr ? tpl.descFr : tpl.descEn}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="auth-provision-summary" role="list">
            <span className="auth-provision-pill" role="listitem">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{fr ? 'SQLite isolé' : 'Isolated SQLite'}</span>
            </span>
            <span className="auth-provision-pill" role="listitem">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{fr ? 'Mémoire & Wiki prêts' : 'Memory & Wiki ready'}</span>
            </span>
            <span className="auth-provision-pill" role="listitem">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{skillsCount} {fr ? 'skills inclus' : 'starter skills'}</span>
            </span>
          </div>

          <div className="auth-onboard-actions">
            <button
              type="submit"
              className="auth-primary-btn"
              disabled={auth.loading}
            >
              {auth.loading ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}
              <span>{fr ? 'Ouvrir mon espace' : 'Enter my workspace'}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="auth-ghost-btn"
              disabled={auth.loading}
              onClick={() => authStore.dismissBootstrap()}
            >
              {fr ? 'Passer cette étape' : 'Skip for now'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

/**
 * Compact workspace & account switcher placed in the sidebar footer.
 * Renders nothing in `local` mode so the single-user Mac UI stays untouched.
 */
export function AuthUserMenu({ compact = false }: { compact?: boolean }) {
  const auth = useAuth();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!auth.session || auth.session.mode !== 'oauth' || !auth.session.authenticated || !auth.session.user) {
    return null;
  }

  const { user, workspace, devAuthEnabled, devAccounts } = auth.session;
  const profile = auth.workspaceProfile?.profile;
  const skillsCount = profile?.skills.length ?? workspace?.stats?.skillsCount ?? 0;
  const workspaceLabel = workspace?.displayName || profile?.workspaceDisplayName || workspace?.slug || 'personal';

  return (
    <>
      <div className="auth-menu" ref={rootRef}>
        {open && (
          <div className="auth-menu__popover" role="dialog" aria-label={fr ? 'Compte et espace' : 'Account and workspace'}>
            <div className="auth-menu__head">
              <span className="auth-menu__name">{user.name}</span>
              {user.email && <span className="auth-menu__email">{user.email}</span>}
            </div>

            <div className="auth-menu__stats">
              <span className="auth-menu__pill">
                <ShieldCheck size={12} aria-hidden="true" />
                <span>{workspaceLabel}</span>
              </span>
              <span className="auth-menu__pill">
                <Sparkles size={12} aria-hidden="true" />
                <span>{skillsCount} skills</span>
              </span>
            </div>

            <button
              type="button"
              className="auth-menu__action"
              onClick={() => {
                setOpen(false);
                setSettingsOpen(true);
              }}
            >
              <Settings size={14} aria-hidden="true" />
              <span>{fr ? 'Compte & Clés IA' : 'Account & AI Keys'}</span>
            </button>

            <a
              className="auth-menu__action"
              href={api.accountExportUrl()}
              download={`master-board-${workspace?.slug ?? 'workspace'}-export.json`}
              onClick={() => setOpen(false)}
            >
              <Download size={14} aria-hidden="true" />
              <span>{fr ? 'Exporter mon espace' : 'Export workspace'}</span>
            </a>

            {devAuthEnabled && devAccounts && devAccounts.length > 0 && (
              <>
                <span className="auth-menu__section-label">
                  {fr ? 'Changer de compte local' : 'Switch preview account'}
                </span>
                {devAccounts
                  .filter(account => account.email !== user.email)
                  .map(account => (
                    <button
                      key={account.id}
                      type="button"
                      className="auth-menu__action"
                      onClick={() => {
                        setOpen(false);
                        void authStore.switchDevAccount(account.id);
                      }}
                    >
                      <UserRound size={14} aria-hidden="true" />
                      <span>{account.name}</span>
                    </button>
                  ))}
              </>
            )}

            <button
              type="button"
              className="auth-menu__action auth-menu__action--danger"
              onClick={() => {
                setOpen(false);
                void authStore.logout();
              }}
            >
              <LogOut size={14} aria-hidden="true" />
              <span>{fr ? 'Se déconnecter' : 'Sign out'}</span>
            </button>
          </div>
        )}

        <button
          type="button"
          className="auth-menu__trigger"
          aria-expanded={open}
          title={user.email ? `${user.name} (${user.email})` : user.name}
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next && !profile) void authStore.loadWorkspaceProfile();
          }}
        >
          <UserAvatar name={user.name} avatarUrl={user.avatarUrl} />
          {!compact && (
            <>
              <span className="auth-menu__meta">
                <span className="auth-menu__name">{user.name}</span>
                <span className="auth-menu__slug">{workspaceLabel}</span>
              </span>
              <ChevronUp size={13} className="muted" aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      <AccountSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  );
}
