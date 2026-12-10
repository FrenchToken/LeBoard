// Shared types and curated catalog for La Régie's MCP Connectors Hub.

export type McpTransport = 'http' | 'stdio';
export type McpConnectorStatus = 'untested' | 'connected' | 'error';

export interface McpDiscoveredTool {
  name: string;
  description: string;
  inputSchemaSummary?: string;
}

export interface McpServerInfo {
  name: string;
  version?: string;
  protocolVersion?: string;
}

export interface McpHeaderMask {
  name: string;
  hint: string;
  secret: boolean;
}

export interface McpConnector {
  id: string;
  name: string;
  slug: string;
  presetId: string | null;
  description: string;
  transport: McpTransport;
  enabled: boolean;
  url: string | null;
  headers: McpHeaderMask[];
  command: string | null;
  args: string[];
  envKeys: string[];
  status: McpConnectorStatus;
  latencyMs: number | null;
  serverInfo: McpServerInfo | null;
  tools: McpDiscoveredTool[];
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpHeaderInput {
  name: string;
  value: string;
}

export interface McpConnectorCreateInput {
  name: string;
  presetId?: string | null;
  description?: string;
  transport: McpTransport;
  enabled?: boolean;
  url?: string | null;
  headers?: McpHeaderInput[];
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
}

export interface McpConnectorUpdateInput {
  name?: string;
  description?: string;
  transport?: McpTransport;
  enabled?: boolean;
  url?: string | null;
  /** When provided, updates or adds these headers (empty value deletes that header). Omit to preserve existing encrypted headers. */
  headers?: McpHeaderInput[];
  /** Header names to explicitly remove from the encrypted vault. */
  removeHeaders?: string[];
  command?: string | null;
  args?: string[];
  /** When provided, updates or adds these env vars (empty value deletes that var). Omit to preserve existing encrypted env. */
  env?: Record<string, string>;
  /** Env variable names to explicitly remove. */
  removeEnvKeys?: string[];
}

export type McpCatalogCategory = 'code' | 'docs' | 'comms' | 'data' | 'browser' | 'custom';

export interface McpCatalogPreset {
  id: string;
  name: string;
  category: McpCatalogCategory;
  description: string;
  descriptionFr: string;
  transport: McpTransport;
  localOnly?: boolean;
  defaultUrl?: string;
  defaultCommand?: string;
  defaultArgs?: string[];
  authHeader?: string;
  authPrefix?: string;
  authPlaceholder?: string;
  envPlaceholderKeys?: string[];
}

export const MCP_CONNECTOR_CATALOG: readonly McpCatalogPreset[] = [
  {
    id: 'github',
    name: 'GitHub',
    category: 'code',
    description: 'Repositories, pull requests, issues, code search, and CI checks.',
    descriptionFr: 'Dépôts, pull requests, issues, recherche de code et statuts CI.',
    transport: 'http',
    defaultUrl: 'https://api.githubcopilot.com/mcp/',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'ghp_...',
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'code',
    description: 'Issues, cycles, roadmaps, and project triage via Linear MCP.',
    descriptionFr: 'Tickets, cycles, feuilles de route et triage via Linear MCP.',
    transport: 'http',
    defaultUrl: 'https://mcp.linear.app/sse',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'lin_api_...',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'docs',
    description: 'Search, read, and update Notion pages and databases.',
    descriptionFr: 'Rechercher, lire et mettre à jour vos pages et bases Notion.',
    transport: 'http',
    defaultUrl: 'https://mcp.notion.com/mcp',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'ntn_...',
  },
  {
    id: 'google-drive',
    name: 'Google Drive / Docs',
    category: 'docs',
    description: 'Read docs, sheets, slides, and shared workspace files.',
    descriptionFr: 'Lire vos documents, feuilles, slides et fichiers partagés.',
    transport: 'http',
    defaultUrl: 'https://mcp.googleapis.com/drive/mcp',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'ya29...',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'comms',
    description: 'Channels, thread history, and team search through Slack MCP.',
    descriptionFr: 'Canaux, historiques de fils et recherche d’équipe via Slack MCP.',
    transport: 'http',
    defaultUrl: 'https://mcp.slack.com/mcp',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'xoxb-...',
  },
  {
    id: 'figma',
    name: 'Figma',
    category: 'docs',
    description: 'Inspect design frames, tokens, components, and Dev Mode specs.',
    descriptionFr: 'Inspecter maquettes, tokens, composants et specs Dev Mode.',
    transport: 'http',
    defaultUrl: 'https://mcp.figma.com/mcp',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'figd_...',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    category: 'code',
    description: 'Triage production errors, stack traces, releases, and root causes.',
    descriptionFr: 'Analyser erreurs production, stack traces, releases et causes racines.',
    transport: 'http',
    defaultUrl: 'https://mcp.sentry.dev/mcp',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'sntrys_...',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'data',
    description: 'Inspect schemas, migrations, logs, and run SQL safely on Supabase.',
    descriptionFr: 'Inspecter schémas, migrations, logs et exécuter du SQL sur Supabase.',
    transport: 'http',
    defaultUrl: 'https://mcp.supabase.com/mcp',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'sbp_...',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'data',
    description: 'Inspect customers, subscriptions, invoices, and payment events.',
    descriptionFr: 'Consulter clients, abonnements, factures et événements de paiement.',
    transport: 'http',
    defaultUrl: 'https://mcp.stripe.com',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'rk_live_...',
  },
  {
    id: 'postgres',
    name: 'Postgres (read-only)',
    category: 'data',
    description: 'Inspect schemas and run read-only SQL queries on a local database.',
    descriptionFr: 'Inspecter les schémas et exécuter des requêtes SQL en lecture seule.',
    transport: 'stdio',
    localOnly: true,
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://readonly@localhost:5432/postgres'],
  },
  {
    id: 'playwright',
    name: 'Playwright',
    category: 'browser',
    description: 'Drive a local browser to inspect screens, DOM, and flows.',
    descriptionFr: 'Piloter un navigateur local pour inspecter écrans, DOM et parcours.',
    transport: 'stdio',
    localOnly: true,
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@playwright/mcp@latest'],
  },
  {
    id: 'filesystem',
    name: 'Local Filesystem',
    category: 'browser',
    description: 'Expose a chosen local folder to MCP-compatible agents over stdio.',
    descriptionFr: 'Exposer un dossier local choisi aux agents MCP en stdio.',
    transport: 'stdio',
    localOnly: true,
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
  },
  {
    id: 'custom-http',
    name: 'Custom HTTP/SSE MCP',
    category: 'custom',
    description: 'Connect any remote Streamable HTTP or SSE MCP server with custom headers.',
    descriptionFr: 'Connecter n’importe quel serveur MCP HTTP / SSE avec en-têtes personnalisés.',
    transport: 'http',
    defaultUrl: 'https://',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    authPlaceholder: 'Bearer token or API key',
  },
  {
    id: 'custom-stdio',
    name: 'Custom Local Stdio MCP',
    category: 'custom',
    description: 'Launch a local MCP server process over stdin/stdout (single-user local mode only).',
    descriptionFr: 'Lancer un serveur MCP local en stdio (mode local mono-utilisateur uniquement).',
    transport: 'stdio',
    localOnly: true,
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'your-mcp-server'],
  },
];

export type McpExportClientId = 'claude-code' | 'claude-desktop' | 'codex' | 'cursor' | 'antigravity';

export interface McpBoardToolSummary {
  name: string;
  description: string;
  managedOnly: boolean;
  readOnly: boolean;
  category: string;
}

export interface McpExportSnippet {
  id: McpExportClientId;
  label: string;
  filename: string;
  format: 'json' | 'toml' | 'shell';
  content: string;
  note: string;
}

export interface McpExportConfigResponse {
  serverName: string;
  toolsVersion: string;
  isTenant: boolean;
  stdioAllowed: boolean;
  boardOrigin: string;
  toolCount: number;
  tools: McpBoardToolSummary[];
  snippets: McpExportSnippet[];
}

export interface McpConnectorsListResponse {
  connectors: McpConnector[];
  catalog: McpCatalogPreset[];
  isTenant: boolean;
  stdioAllowed: boolean;
  encryptionActive: boolean;
}

export interface McpConnectorTestResponse {
  ok: boolean;
  connector: McpConnector;
  latencyMs: number;
  toolCount: number;
  error: string | null;
}
