import { useSyncExternalStore } from 'react';
import type { AuthSessionResponse, AuthWorkspaceResponse, WorkspaceOnboardingInput } from '../../shared/auth';
import { api, clearApiReadCache, onAuthExpired } from '../api';

export function describeAuthError(codeOrMessage: string | null, fr: boolean): string | null {
  if (!codeOrMessage) return null;
  const map: Record<string, { en: string; fr: string }> = {
    OAUTH_PROVIDER_ERROR: {
      en: 'Google sign-in was cancelled. You can try again whenever you are ready.',
      fr: 'La connexion Google a été annulée. Vous pouvez réessayer quand vous voulez.',
    },
    OAUTH_PARAMS_MISSING: {
      en: 'Google sign-in returned an incomplete response. Please try again.',
      fr: 'La réponse Google est incomplète. Veuillez réessayer.',
    },
    OAUTH_STATE_MISMATCH: {
      en: 'Your sign-in session expired or did not match. Please start again.',
      fr: 'Votre session de connexion a expiré ou ne correspond pas. Veuillez recommencer.',
    },
    OAUTH_STATE_INVALID: {
      en: 'This sign-in link has expired or was already used. Please sign in again.',
      fr: 'Ce lien de connexion a expiré ou a déjà été utilisé. Veuillez vous reconnecter.',
    },
    OAUTH_TOKEN_EXCHANGE_FAILED: {
      en: 'Could not complete sign-in with Google right now. Please try again in a moment.',
      fr: 'Impossible de finaliser la connexion avec Google pour le moment. Réessayez dans un instant.',
    },
    OAUTH_TOKEN_INVALID: {
      en: 'Google did not return a valid access token. Please try again.',
      fr: 'Google n’a pas renvoyé de jeton valide. Veuillez réessayer.',
    },
    OAUTH_ID_TOKEN_INVALID: {
      en: 'Could not verify your Google identity token. Please try again.',
      fr: 'Impossible de vérifier votre jeton d’identité Google. Veuillez réessayer.',
    },
    OAUTH_NONCE_MISMATCH: {
      en: 'Security verification failed during sign-in. Please try again.',
      fr: 'La vérification de sécurité a échoué pendant la connexion. Veuillez réessayer.',
    },
    OAUTH_AUDIENCE_MISMATCH: {
      en: 'This Google sign-in token was not issued for this workspace server.',
      fr: 'Ce jeton Google n’est pas destiné à ce serveur.',
    },
    OAUTH_USERINFO_FAILED: {
      en: 'Could not read your Google profile. Please try again.',
      fr: 'Impossible de lire votre profil Google. Veuillez réessayer.',
    },
    OAUTH_PROFILE_INVALID: {
      en: 'Your Google account did not share a required email address.',
      fr: 'Votre compte Google n’a pas transmis d’adresse e-mail valide.',
    },
    OAUTH_SUBJECT_MISMATCH: {
      en: 'Google identity verification failed. Please try signing in again.',
      fr: 'La vérification de l’identité Google a échoué. Veuillez réessayer.',
    },
    OAUTH_EMAIL_UNVERIFIED: {
      en: 'Please verify your email address with Google before signing in.',
      fr: 'Veuillez vérifier votre adresse e-mail auprès de Google avant de vous connecter.',
    },
    AUTH_PROVIDER_CONFLICT: {
      en: 'This email address is already registered using a different sign-in method.',
      fr: 'Cette adresse e-mail est déjà associée à une autre méthode de connexion.',
    },
    AUTH_ACCOUNT_CONFLICT: {
      en: 'This email address is already linked to another workspace account.',
      fr: 'Cette adresse e-mail est déjà liée à un autre compte.',
    },
    AUTH_PROVIDER_NOT_CONFIGURED: {
      en: 'Google sign-in is not yet enabled on this server.',
      fr: 'La connexion Google n’est pas encore activée sur ce serveur.',
    },
    OAUTH_PROVISION_FAILED: {
      en: 'Could not prepare your workspace right now. Please try again.',
      fr: 'Impossible de préparer votre espace pour le moment. Veuillez réessayer.',
    },
  };
  const entry = map[codeOrMessage];
  if (entry) return fr ? entry.fr : entry.en;
  return codeOrMessage;
}

export interface AuthState {
  ready: boolean;
  loading: boolean;
  session: AuthSessionResponse | null;
  workspaceProfile: AuthWorkspaceResponse | null;
  showBootstrap: boolean;
  error: string | null;
}

const DEFAULT_LOCAL_SESSION: AuthSessionResponse = {
  mode: 'local',
  authenticated: true,
  googleConfigured: false,
  devAuthEnabled: false,
  user: {
    id: 'local-owner',
    email: null,
    name: 'Local Owner',
    avatarUrl: null,
    role: 'owner',
    isLocal: true,
    createdAt: new Date(0).toISOString(),
  },
  workspace: {
    id: 'local',
    slug: 'local',
    status: 'ready',
    boilerplateVersion: '1.0.0',
    provisionedAt: new Date(0).toISOString(),
  },
};

function hasWelcomeQuery(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('welcome') === '1';
  } catch {
    return false;
  }
}

function readAuthErrorQuery(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return new URLSearchParams(window.location.search).get('authError');
  } catch {
    return null;
  }
}

function clearAuthQueryParams() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of ['welcome', 'authError']) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // Ignore history API restrictions in embedded contexts.
  }
}

class AuthStore {
  private state: AuthState = {
    ready: false,
    loading: false,
    session: null,
    workspaceProfile: null,
    showBootstrap: false,
    error: readAuthErrorQuery(),
  };
  private listeners = new Set<() => void>();
  private inflight: Promise<AuthSessionResponse> | null = null;

  constructor() {
    onAuthExpired(() => {
      if (this.state.session?.mode === 'oauth' && this.state.session.authenticated) {
        void this.refresh();
      }
    });
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): AuthState => this.state;

  private emit(patch: Partial<AuthState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async hydrate(): Promise<AuthSessionResponse> {
    if (this.state.ready && this.state.session) return this.state.session;
    return this.refresh();
  }

  async refresh(): Promise<AuthSessionResponse> {
    if (this.inflight) return this.inflight;
    this.emit({ loading: true });
    const job = (async () => {
      try {
        const res = await fetch('/api/auth/session', {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (!res.ok) {
          // Graceful fallback to local mode only if endpoint is absent (404); otherwise report error.
          if (res.status === 404) {
            this.emit({ ready: true, loading: false, session: DEFAULT_LOCAL_SESSION, error: null });
            return DEFAULT_LOCAL_SESSION;
          }
          throw new Error(`Session check failed (${res.status}).`);
        }
        const session = (await res.json()) as AuthSessionResponse;
        const welcome = session.mode === 'oauth' && session.authenticated && (Boolean(session.justProvisioned) || hasWelcomeQuery());
        this.emit({
          ready: true,
          loading: false,
          session,
          showBootstrap: welcome || this.state.showBootstrap && session.authenticated,
          error: session.authenticated ? null : this.state.error,
        });
        if (session.mode === 'oauth' && session.authenticated) {
          void this.loadWorkspaceProfile();
        }
        return session;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to reach auth service.';
        this.emit({ ready: true, loading: false, error: message });
        return this.state.session ?? DEFAULT_LOCAL_SESSION;
      } finally {
        this.inflight = null;
      }
    })();
    this.inflight = job;
    return job;
  }

  async loadWorkspaceProfile(): Promise<AuthWorkspaceResponse | null> {
    try {
      const res = await fetch('/api/auth/workspace', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const profile = (await res.json()) as AuthWorkspaceResponse;
      this.emit({ workspaceProfile: profile });
      return profile;
    } catch {
      return null;
    }
  }

  async devLogin(input: { accountId?: string; email?: string; name?: string }): Promise<boolean> {
    this.emit({ loading: true, error: null });
    try {
      const res = await fetch('/api/auth/dev-login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Master-Board-Action': 'local',
        },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        newlyProvisioned?: boolean;
        user?: AuthSessionResponse['user'];
        workspace?: AuthSessionResponse['workspace'];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        this.emit({ loading: false, error: data.error ?? 'Dev sign-in failed.' });
        return false;
      }
      clearApiReadCache();
      clearAuthQueryParams();
      const prev = this.state.session;
      const nextSession: AuthSessionResponse = {
        mode: 'oauth',
        authenticated: true,
        googleConfigured: prev?.googleConfigured ?? false,
        devAuthEnabled: prev?.devAuthEnabled ?? true,
        devAccounts: prev?.devAccounts,
        user: data.user ?? null,
        workspace: data.workspace ?? null,
        justProvisioned: Boolean(data.newlyProvisioned),
      };
      this.emit({
        ready: true,
        loading: false,
        session: nextSession,
        workspaceProfile: null,
        showBootstrap: Boolean(data.newlyProvisioned),
        error: null,
      });
      void this.loadWorkspaceProfile();
      return true;
    } catch (error) {
      this.emit({ loading: false, error: error instanceof Error ? error.message : 'Dev sign-in failed.' });
      return false;
    }
  }

  async switchDevAccount(accountId: string): Promise<void> {
    const ok = await this.devLogin({ accountId });
    if (ok && typeof window !== 'undefined') {
      // Full reload guarantees every view & client cache re-hydrates cleanly for the newly selected tenant.
      if (!this.state.showBootstrap) window.location.reload();
    }
  }

  async logout(): Promise<void> {
    this.emit({ loading: true, error: null });
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Master-Board-Action': 'local',
        },
        body: '{}',
      });
    } finally {
      clearApiReadCache();
      clearAuthQueryParams();
      const prev = this.state.session;
      this.emit({
        ready: true,
        loading: false,
        workspaceProfile: null,
        showBootstrap: false,
        session: prev
          ? { ...prev, authenticated: false, user: null, workspace: null, justProvisioned: false }
          : null,
      });
    }
  }

  async completeOnboarding(input: WorkspaceOnboardingInput): Promise<boolean> {
    this.emit({ loading: true, error: null });
    try {
      const hasChanges = Boolean(input.workspaceName?.trim()) || Boolean(input.starterTemplates && input.starterTemplates.length > 0);
      if (hasChanges) {
        const res = await api.updateWorkspaceOnboarding(input);
        const prev = this.state.session;
        if (prev) {
          this.emit({
            session: { ...prev, workspace: res.workspace, justProvisioned: false },
            workspaceProfile: prev.user
              ? { mode: prev.mode, user: prev.user, workspace: res.workspace, profile: res.profile }
              : this.state.workspaceProfile,
          });
        }
      }
      clearAuthQueryParams();
      this.emit({ loading: false, showBootstrap: false });
      return true;
    } catch (error) {
      this.emit({ loading: false, error: error instanceof Error ? error.message : 'Could not update workspace.' });
      return false;
    }
  }

  dismissBootstrap() {
    clearAuthQueryParams();
    this.emit({ showBootstrap: false });
  }
}

export const authStore = new AuthStore();

export function useAuth(): AuthState {
  return useSyncExternalStore(authStore.subscribe, authStore.getSnapshot, authStore.getSnapshot);
}
