export type AuthMode = 'local' | 'oauth';

export type ByokProvider = 'openai' | 'anthropic' | 'gemini';
export const BYOK_PROVIDERS: readonly ByokProvider[] = ['openai', 'anthropic', 'gemini'] as const;

export interface ByokKeyStatus {
  provider: ByokProvider;
  configured: boolean;
  hint: string | null;
  updatedAt: string | null;
}

export interface AccountKeysResponse {
  mode: AuthMode;
  keys: ByokKeyStatus[];
}

export interface AccountKeyTestResponse {
  ok: boolean;
  provider: ByokProvider;
  status: 'valid' | 'invalid' | 'unconfigured' | 'unreachable';
  message: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
  name: string;
  avatarUrl: string | null;
  role: 'owner' | 'member';
  isLocal: boolean;
  createdAt: string;
}

export interface AuthWorkspaceStats {
  skillsCount: number;
  hasMemory: boolean;
  hasWiki: boolean;
  hasSources: boolean;
}

export interface AuthWorkspace {
  id: string;
  slug: string;
  displayName?: string;
  status: 'provisioning' | 'ready' | 'suspended';
  boilerplateVersion: string;
  provisionedAt: string;
  stats?: AuthWorkspaceStats;
}

export interface DevAccountPreset {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  description: string;
}

export interface AuthSessionResponse {
  mode: AuthMode;
  authenticated: boolean;
  googleConfigured: boolean;
  devAuthEnabled: boolean;
  devAccounts?: DevAccountPreset[];
  user: AuthUser | null;
  workspace: AuthWorkspace | null;
  justProvisioned?: boolean;
}

export interface AuthWorkspaceProfile {
  id: string;
  email: string | null;
  name: string;
  workspaceId: string;
  workspaceSlug: string;
  workspaceDisplayName?: string;
  boilerplateVersion: string;
  provisionedAt: string;
  skills: string[];
  memoryFiles: string[];
  wikiEntries: string[];
}

export interface AuthWorkspaceResponse {
  mode: AuthMode;
  user: AuthUser;
  workspace: AuthWorkspace;
  profile: AuthWorkspaceProfile;
}

export interface WorkspaceOnboardingInput {
  workspaceName?: string;
  starterTemplates?: string[];
}

export interface WorkspaceExportBundle {
  schema: 'master-board.workspace-export/1';
  exportedAt: string;
  user: {
    id: string;
    email: string | null;
    name: string;
  };
  workspace: {
    id: string;
    slug: string;
    displayName: string;
    boilerplateVersion: string;
    provisionedAt: string;
  };
  pages: Array<Record<string, unknown>>;
  documents: Array<Record<string, unknown>>;
  projects: Array<Record<string, unknown>>;
  tasks: Array<Record<string, unknown>>;
  notes: Array<Record<string, unknown>>;
  pageNotes: Array<Record<string, unknown>>;
  wiki: Array<{ path: string; content: string }>;
  memory: Array<{ path: string; content: string }>;
}

export const AUTH_BOILERPLATE_VERSION = '1.0.0';
